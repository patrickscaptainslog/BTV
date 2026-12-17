# PDF report generators

Turn a dashboard **Export CSV** file into boss-ready PDF reports that mirror
the dashboard's look. These run fully offline — no AppFolio access needed —
which is why they take the CSV as input (Claude Code web sessions can't reach
the live API; see `../../docs/APPFOLIO-API.md`).

## One command

```sh
./make-reports.sh <leasing-report-export.csv> [out-dir]
```

Produces, dated from the CSV's own "Generated" stamp:

- `NeighbourGood-Weekly-Leasing-Report-<date>.pdf` — combined weekly report:
  "This Week at a Glance" (three wins + amber "rooms to backfill" card),
  occupancy by property, KPIs, move-ins, move-outs, renewals.
- `NeighbourGood-<Property>-Leasing-Report-<date>.pdf` — one per property
  (snapshot KPI row, move-ins/outs, renewals).

Needs Node plus any headless Chrome/Chromium (`CHROME=/path` to override; in a
Claude Code web session the binary lives under `/opt/pw-browsers/`).

## Individual generators

```sh
node genweekly.js <export.csv> [out-dir]   # writes weekly.html
node genreport.js <export.csv> [out-dir]   # writes report-<Property>.html each
```

Render HTML → PDF with:

```sh
chrome --headless --no-sandbox --disable-gpu --no-pdf-header-footer \
  --print-to-pdf=out.pdf in.html
```

## Approved wording/framing (don't regress these)

- Report date comes from the CSV's `Generated` stamp — never "today".
- **Never say "vacant"** for leased-but-empty units: those are "in turnover";
  "vacant" is only for truly unleased units (both shown when nonzero).
- Month-to-month tenants are **excluded** from the renewals tables.
- Tenant email/phone shown as plain text under the name (no mailto/tel links);
  first value only, `tel:`/type-label prefixes stripped.
- Header credit: "Prepared by Patrick **Diederich**" (note the spelling).
- No 12-month lease-expirations chart; no "no expired/overdue leases" bullet.
- The amber "Next up: N rooms to backfill" card is data-derived (move-outs
  without a signed replacement) and disappears on its own when the list is
  empty.

## Rent roll brief (as-of date)

```sh
node genrentroll.js rent-roll-Mission-2026-10-15.csv [out-dir] --compare rent-roll-Mission-2026-10-02.csv
```

Input is the CSV from `/api/rent-roll?as_of=YYYY-MM-DD&property=...` (AppFolio
`rent_roll_itemized` with `as_of_to`). One page: occupancy/leased/vacant/notice,
scheduled monthly total, balance owed, then every room with tenant, status,
lease term, monthly charges and balance. `--compare` adds "Changes since"
(tenant, status and monthly-charge changes). The as-of date is read from the
file name, or pass `--as-of`. Render with the same Chrome flags as above.

## Open work orders

```sh
node genworkorders.js work-orders-all-2026-11-19.csv [out-dir]
```

Input is the CSV from `/api/work-orders` (or `?status=all`; completed and
canceled ones are dropped either way). Grouped by property, oldest first: WO
number, room, issue and description, tenant with phone, submitted date with
age in days, status. Flags issue types that affect safety, risk water damage,
involve pests or block access to a room. Ages count to the date in the file
name, or pass `--as-of`.

## Property owner report

```sh
APPFOLIO_CLIENT_ID=… APPFOLIO_CLIENT_SECRET=… python3 fetch-owner-data.py 2026-12-11 data/
node genownerreport.js data/ 15th 2026-12-11 [out-dir] --title "1813–1815 15th Street" --audience "new ownership"
```

Pulls straight from the AppFolio API (credentials from the environment, or a
key saved in the session's network secrets). Page 1: computed highlights
(longest fully-leased streak this year, move-ins this year, share of current
residents' balance under 30 days, work orders completed and median days to
complete; each shown only when the data supports it), today's snapshot,
monthly occupancy chart, and a "looking ahead" summary. Then the rent roll,
open maintenance issues grouped with next steps, open work orders, and the
full completed/closed history. The per-category "next step" wording is in
`CATEGORIES` in the script; review it before sending.

## Work order log (spreadsheet)

```sh
python3 genworkorderlog.py data/work_orders.json 15th 2026-12-17 out/ --title "1813–1815 15th Street"
```

One row per work order for a property, newest first: Excel workbook (Summary
tab with totals, by year and by issue; Work Orders tab with filters) plus a
landscape HTML table to print to PDF. Input is the full-history pull from
fetch-owner-data.py. Open work orders are highlighted.
