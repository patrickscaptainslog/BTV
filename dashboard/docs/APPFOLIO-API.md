# AppFolio Reports API — integration notes

Hard-won knowledge from building this dashboard (June–September 2026), verified
against the live NeighbourGood database. Read this before touching
`lib/appfolio.ts` or starting a new integration — it will save you the same
finicking.

## The basics

- **Endpoint**: `POST https://{APPFOLIO_DATABASE}.appfolio.com/api/v2/reports/{report_name}.json`
- **Auth**: HTTP Basic — `{APPFOLIO_CLIENT_ID}:{APPFOLIO_CLIENT_SECRET}`.
  Server-side only; `lib/appfolio.ts` is marked `import "server-only"` so the
  secret can never bundle into the client. Credentials live **only** in Vercel
  env vars (and `.env.local` locally, which is gitignored). Never commit them.
- **Body**: JSON. Always send `{"paginate_results": true, ...params}`.
- **Response shape**: `results` is a plain array of row objects;
  `next_page_url` (when present) is a **top-level sibling** of `results`, valid
  ~30 min, fetched with GET, and **not rate-limited**.
- **Dates** are `YYYY-MM-DD` strings; **amounts** are strings like `"1500.00"`.

## Rate limit (the big one)

~**7 requests / 15 seconds**. The integration handles this by:

1. Fetching reports **sequentially with spacing** (`setTimeout` delays of 2–6s
   between report calls — see `lib/appfolio.ts`).
2. A **module-scope in-memory TTL cache** (15 min) per report. Deliberately not
   `unstable_cache`/Data Cache so a bad value can never persist across deploys.
   Empty results are never cached (transient failures self-heal).
3. Retrying 429s with backoff (8s, 16s, 24s).
4. `/api/refresh` calls `clearCache()` for a manual refresh.

Adding a new report call? Add a delay before it and keep total calls per cold
load well under 7.

## Which report for what (the key discoveries)

| Need | Report | Params | Gotchas |
|---|---|---|---|
| All units + current leases | `rent_roll` | none | **`tenant: null` on all `Vacant-Rented` rows** — rent_roll will never tell you who the future tenant is. Statuses seen live: `Current`, `Vacant-Rented`, `Vacant-Unrented`, `Notice-Rented`, `Notice-Unrented`. `lease_to: null` = month-to-month. For Notice tenants `move_out` may be null — fall back to `lease_to`. |
| **Future tenants** (names + real move-in dates) | `tenant_directory` | `{"tenant_statuses": ["2"]}` | The discovery that fixed move-ins. Returns **all** future tenants, including ones who've only paid a deposit and aren't billed yet. `rent` shows `"0.00"` until invoiced. |
| Current tenants' **email/phone** | `tenant_directory` | `{"tenant_statuses": ["0"]}` | Contact columns are **plural**: `emails`, `phone_numbers` (multi-value, comma-joined; phone entries may carry a `Type:` label prefix — strip it). rent_roll has no contact columns at all. |
| Rent amounts for future tenants | `aged_receivables_detail` | `{"tenant_statuses": ["2"]}` | Only returns **billed** tenants (misses deposit-only ones) → use solely to overlay rent onto tenant_directory rows, matching `account_name == "Rent Income"` by `unit_id`. Old charges can produce spurious rows — never use it as the source of who is moving in. |
| Vacancy detail | `unit_vacancy` | none | Fallback chain: `unit_vacancy_detail`, `unit_directory`, `vacant_unit_detail`. |

Tenant-status codes for `tenant_directory`: `"0"` = current, `"2"` = future.

**Historical / as-of rent rolls** — plain `rent_roll` takes no date parameter:
it always answers for today, and silently ignores date params rather than
erroring, so probing it looks like "dates are unsupported". **Confirmed 2026-11-02: as-of rent rolls come from `rent_roll_itemized` with
`as_of_to` (`YYYY-MM-DD`).** Third-party wrappers name the parameter
`as_of_date`; on this account that is silently ignored, as is `as_of`. Found by
observation: on a probe date the day before a known move-in, only `as_of_to`
removed the not-yet-arrived tenant (and past-due balances changed accordingly).
`/api/rent-roll` still verifies every result and refuses one that shows a tenant
in place before their move-in date. `aged_receivables_detail` likewise takes
`occurred_on_to` ("As of To"), and there is a delinquency-as-of report. So an
earlier snapshot does not depend on having saved a CSV that day.

Exact naming is not in AppFolio's public docs (sourced from third-party
wrappers), so `/api/rent-roll` tries the plausible report/param combinations in
order and reports which one answered — hit it with `&format=debug` to see.

An earlier version of this file claimed as-of dates were impossible. That was
wrong: the probe behind it used plain `rent_roll`, the one rent-roll report
that has no date parameter.

**Work orders** — report `work_order`. Its defaults are narrow and silently
applied: only open statuses (`work_order_statuses` `["0","10","1","2","9","11","3"]`)
**and only work orders created in the last 3 months** (`status_date_range_from`
defaults to 3 months ago). Open work orders older than that vanish from the
default result, which once looked like they had been resolved. For the full
record pass `work_order_statuses` with every code (`"0"`–`"12"`; 4 Completed,
5 Canceled, 7 Completed No Need To Bill, 8 Work Done, 12 Ready to Bill),
`status_date: "0"` (created on) and an explicit `status_date_range_from`/`_to`.
Unknown parameter names (`status`, `statuses`, `created_on_from`) are ignored
silently. Confirmed live 2026-12-11. `/api/work-orders` and
`scripts/reports/fetch-owner-data.py` both request the full record. Useful
columns: `status`, `priority`, `work_order_issue`, `created_at`,
`completed_on`, `canceled_on`, `vendor`, `assigned_user`, `scheduled_start`,
`unit_name`, `job_description`.

## Derived metrics (lib/leasing.ts)

Two occupancy numbers, always shown together:

- **Leased %** (economic): unit has a signed lease — statuses Current, Notice-*,
  Vacant-Rented, or a future tenant exists.
- **Physical %** (bodies in building): Current + Notice-* only.
- `leased − physical` = units **in turnover** (empty between tenants).
  Do **not** call these "vacant" in user-facing copy — "vacant" is reserved for
  unleased units. This wording was explicitly requested.

Move-ins merge three sources (tenant_directory status-2 → rent_roll future
dates for overrides/fixtures → Vacant-Rented placeholders). Renewals exclude
tenants already on notice and units with a future lease; month-to-month is
tracked but excluded from boss-facing PDF reports (explicit request).

## Environment / deployment facts

- Vercel project deploys from `main`, **Root Directory = `dashboard`**.
  Live at `btv-ten.vercel.app`. Pushing to `main` redeploys the live site.
- Env vars: `APPFOLIO_DATABASE`, `APPFOLIO_CLIENT_ID`, `APPFOLIO_CLIENT_SECRET`,
  `DASHBOARD_PASSWORD`, `SESSION_SECRET`, optional `MOVE_IN_OVERRIDES` (JSON
  array), optional KV (`KV_REST_API_URL`/`KV_REST_API_TOKEN` or Upstash
  equivalents) for the renewal-outreach tracker.
- **Claude Code web sessions cannot reach** `*.appfolio.com`, `*.vercel.app`,
  or `api.vercel.com` (network policy). Live-data debugging goes through the
  user: the password-gated `/api/inspect` route dumps raw report rows, and the
  dashboard's **Export CSV** button produces the full dataset — the user pastes
  or uploads either one.
- `/api/inspect` is the probe harness — extend it to answer "what columns does
  report X return", have the user open it, and read the paste.

## Troubleshooting

**`AppFolio API 401: HTTP Basic: Access denied`** — the credentials were
rejected. Note the distinction: if the env vars were *missing*, the error would
instead read `Missing APPFOLIO_CLIENT_ID or APPFOLIO_CLIENT_SECRET`. A 401 means
the request reached AppFolio and the key is wrong.

Almost always this means **the Reports API credentials were regenerated**.
AppFolio's Developer Space shows only one active pair per user; clicking
"Generate New Credentials" revokes the previous pair immediately, with no grace
period, breaking any deployment still holding the old secret. Check the
**Created** timestamp on that screen — if it is newer than the last successful
dashboard load, that is the cause. (Happened 2026-09-16.)

Fix: copy the current pair from AppFolio → Developer Space → Reports API into
the Vercel env vars, then **redeploy** — Vercel env changes do not reach an
existing deployment until it is rebuilt.

Open **`/api/diag`** (password-gated) to tell the cases apart. It reports the
shape of each `APPFOLIO_*` variable (set, length, stray whitespace/newlines,
wrapping quotes) without ever returning secret values, and probes AppFolio both
as-stored and trimmed — so a pasted trailing newline is distinguishable from a
genuinely revoked key.

## Key files

- `dashboard/lib/appfolio.ts` — fetch layer: auth, pagination, rate-limit
  spacing, TTL cache, report fallback chains, the tenant_directory /
  aged_receivables merge.
- `dashboard/lib/leasing.ts` — pure derivations (move-ins/outs, renewals,
  occupancy); column-name adapters; contact extraction with plural/singular
  candidates and phone-label stripping.
- `dashboard/lib/export.ts` + `app/api/export/route.ts` — the CSV export the
  PDF report scripts consume.
- `dashboard/scripts/reports/` — offline PDF report generators (see its README).
- `dashboard/app/api/inspect/route.ts` — diagnostic dump of raw reports.
