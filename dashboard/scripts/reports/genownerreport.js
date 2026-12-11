const fs = require("fs");
const path = require("path");

// Property owner report: a high-level overview of one property for its owners,
// followed by the room-by-room rent roll and the complete work order record.
//
//   node genownerreport.js <data-dir> <property-name> <as-of YYYY-MM-DD> [out-dir]
//        [--title "1813–1815 15th Street"] [--audience "the new ownership"]
//
// <data-dir> is what fetch-owner-data.py writes for the same as-of date.
// Writes owner-report-<property>-<as-of>.html; render with headless Chrome
// (see make-reports.sh for the flags).
//
// Highlights are computed and only shown when the data supports them; nothing
// in the report is entered by hand except the "next step" wording per issue
// category below, which the property manager should review before sending.

const args = process.argv.slice(2);
function takeFlag(name) {
  const i = args.indexOf(name);
  if (i === -1) return null;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
}
const titleFlag = takeFlag("--title");
const audience = takeFlag("--audience") || "ownership";
const [dataDir, property, asOf, outDir = process.cwd()] = args;
if (!dataDir || !property || !/^\d{4}-\d{2}-\d{2}$/.test(asOf || "")) {
  console.error('usage: node genownerreport.js <data-dir> <property-name> <as-of YYYY-MM-DD> [out-dir] [--title "..."] [--audience "..."]');
  process.exit(1);
}
const load = (f) => JSON.parse(fs.readFileSync(path.join(dataDir, f), "utf8"));
const forProperty = (rows) => rows.filter((r) => r.property_name === property);

// --- formatting -------------------------------------------------------------
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const ymd = (d) => String(d).slice(0, 10).split("-").map(Number);
const shortDate = (d) => { if (!d) return ""; const [y, m, dd] = ymd(d); return `${MON[m - 1]} ${dd}, ${y}`; };
const monthDay = (d) => { if (!d) return ""; const [, m, dd] = ymd(d); return `${MON[m - 1]} ${dd}`; };
const longDate = (d) => { const [y, m, dd] = ymd(d); return `${MONTH[m - 1]} ${dd}, ${y}`; };
const days = (a, b) => {
  const t = (d) => { const [y, m, dd] = ymd(d); return Date.UTC(y, m - 1, dd); };
  return Math.round((t(b) - t(a)) / 86400000);
};
const num = (v) => { const n = parseFloat(v); return isNaN(n) ? 0 : n; };
const money = (n, cents = false) =>
  (n < 0 ? "−" : "") + "$" + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const cleanName = (s) => String(s ?? "").replace(/\s+,/g, ",").replace(/\s+/g, " ").trim();
const unitNum = (u) => { const m = String(u ?? "").match(/\d+/); return m ? parseInt(m[0], 10) : 9999; };
const room = (u) => (u ? `Room ${String(u).split(" - ")[0].replace(/^#/, "").trim()}` : "Building");
const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t; };
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };
const list = (xs) => (xs.length <= 1 ? xs.join("") : xs.slice(0, -1).join(", ") + " and " + xs[xs.length - 1]);

const isOccupied = (r) => r.status === "Current" || String(r.status).startsWith("Notice");
const isLeased = (r) => isOccupied(r) || r.status === "Vacant-Rented";

// --- rent roll: today and the 1st of each month this year -------------------
const rr = forProperty(load(`rr_${asOf}.json`)).sort((a, b) => unitNum(a.unit) - unitNum(b.unit));
if (!rr.length) { console.error(`No rent roll rows for property "${property}"`); process.exit(1); }
const [year, monthNow] = ymd(asOf);
const months = [];
for (let m = 1; m <= monthNow; m++) {
  const first = `${year}-${String(m).padStart(2, "0")}-01`;
  const f = path.join(dataDir, `rr_${first}.json`);
  if (!fs.existsSync(f)) continue;
  const rows = forProperty(JSON.parse(fs.readFileSync(f, "utf8")));
  if (!rows.length) continue;
  months.push({ label: MON[m - 1], total: rows.length, occupied: rows.filter(isOccupied).length, leased: rows.filter(isLeased).length });
}

const total = rr.length;
const occupied = rr.filter(isOccupied);
const vacantNow = rr.filter((r) => r.status === "Vacant-Unrented");
const leasedNotIn = rr.filter((r) => r.status === "Vacant-Rented");
const notices = rr.filter((r) => String(r.status).startsWith("Notice"))
  .sort((a, b) => String(a.move_out || a.lease_to).localeCompare(String(b.move_out || b.lease_to)));
const monthly = rr.reduce((s, r) => s + (r.tenant ? num(r.total) : 0), 0);
const fixedTerm = occupied.filter((r) => r.lease_to && !String(r.status).startsWith("Notice"))
  .sort((a, b) => a.lease_to.localeCompare(b.lease_to));
const monthToMonth = occupied.filter((r) => !r.lease_to && r.status === "Current");

// Longest run of fully leased months this year.
let streak = 0, best = { len: 0, from: null, to: null }, start = null;
for (const m of months) {
  if (m.leased === m.total) { if (!streak) start = m.label; streak++; if (streak > best.len) best = { len: streak, from: start, to: m.label }; }
  else streak = 0;
}

// --- leasing activity ---------------------------------------------------------
const tenants = forProperty(load("tenant_directory.json"));
const moveInsThisYear = tenants.filter((t) => String(t.move_in || "").startsWith(String(year)) && t.move_in <= asOf);

// --- balances -----------------------------------------------------------------
const ar = forProperty(load("aged_receivables.json"));
const inPlaceAr = ar.filter((x) => /current|notice/i.test(x.tenant_status || ""));
const inPlaceOwed = inPlaceAr.reduce((s, x) => s + num(x.amount_receivable), 0);
const inPlaceRecent = inPlaceAr.reduce((s, x) => s + num(x["0_to30"]), 0);
const formerOwed = ar.filter((x) => !/current|notice/i.test(x.tenant_status || "")).reduce((s, x) => s + num(x.amount_receivable), 0);

// --- work orders --------------------------------------------------------------
const wos = forProperty(load("work_orders.json"));
const isDone = (w) => /^completed/i.test(w.status);
const isCanceled = (w) => /cancel/i.test(w.status);
const completed = wos.filter((w) => isDone(w) && w.completed_on);
const canceled = wos.filter(isCanceled);
const open = wos.filter((w) => !isDone(w) && !isCanceled(w))
  .map((w) => ({ ...w, age: days(w.created_at, asOf) }))
  .sort((a, b) => b.age - a.age);
const closeDays = completed.map((w) => days(w.created_at, w.completed_on));
const medianClose = median(closeDays);
const firstWo = wos.map((w) => w.created_at).sort()[0];

// Group open requests into underlying issues. "Next step" is the property
// manager's plan and should be checked before the report goes out.
const CATEGORIES = [
  { key: "Smoke detectors", match: /smoke|carbon monoxide|fire alarm/i, rank: 0, next: "Replace batteries or units in every affected detector. Life-safety item, first priority." },
  { key: "Laundry machines", match: /washer|dryer|laundry/i, rank: 1, next: "One service visit to repair or replace the two washers and two dryers, which closes all of these requests." },
  { key: "Pest control", match: /\bants?\b|roach|rodent|mice|\brats?\b|pest|bed ?bug/i, rank: 2, next: "Pest treatment, and seal the wall opening in the bathroom nearest the kitchen where the ants enter." },
  { key: "Plumbing", match: /clog|drain|toilet|leak|pipe/i, rank: 3, next: "Clear the reported drain and toilet clogs." },
  { key: "Internet", match: /internet|wifi|wi-fi/i, rank: 4, next: "Upgrade the internet plan or add mesh access points." },
  { key: "Appliances", match: /fridge|refrigerator|dishwasher|disposal|stove|oven|microwave/i, rank: 5, next: "Clean out and service the shared appliance." },
];
const categoryOf = (w) =>
  CATEGORIES.find((c) => c.match.test(`${w.work_order_issue || ""} ${w.job_description || ""}`)) ||
  { key: w.work_order_issue || "Other", rank: 9, next: "Assess and schedule the repair." };
const issues = new Map();
for (const w of open) {
  const c = categoryOf(w);
  if (!issues.has(c.key)) issues.set(c.key, { ...c, items: [] });
  issues.get(c.key).items.push(w);
}
const issueList = [...issues.values()].sort((a, b) => a.rank - b.rank || b.items.length - a.items.length);
const internetAllTime = wos.filter((w) => /internet|wifi|wi-fi/i.test(`${w.work_order_issue || ""}`)).length;
const structural = open.some((w) => /roof|foundation|structur|electrical panel|boiler|sewer|gas leak/i.test(`${w.work_order_issue} ${w.job_description}`));

// --- HTML pieces ----------------------------------------------------------------
const badge = (t, bg, fg) => `<span class="badge" style="background:${bg};color:${fg}">${esc(t)}</span>`;
const kpi = (label, value, sub, color = "#0f172a") =>
  `<div class="kpi"><div class="kl">${label}</div><div class="kv" style="color:${color}">${value}</div>${sub ? `<div class="ks">${sub}</div>` : ""}</div>`;
const check = (strong, rest) =>
  `<div class="hl"><div class="tick">✓</div><div><b>${strong}</b>${rest ? (/^[,.:;]/.test(rest) ? rest : ` ${rest}`) : ""}</div></div>`;

const highlights = [];
if (best.len >= 3) highlights.push(check(`100% leased for ${best.len} straight months`, `(${best.from}–${best.to} ${year}): every room under a signed lease.`));
if (moveInsThisYear.length) highlights.push(check(`${moveInsThisYear.length} new residents placed in ${year}`, `across ${total} rooms.`));
if (inPlaceOwed > 0 && pct(inPlaceRecent, inPlaceOwed) >= 80)
  highlights.push(check(`${pct(inPlaceRecent, inPlaceOwed)}% of what current residents owe is under 30 days old`, `: essentially this month's rent, not arrears.`));
else if (inPlaceOwed <= 0) highlights.push(check("Current residents owe nothing past due", ""));
if (completed.length) highlights.push(check(`${completed.length} work orders completed since ${MON[ymd(firstWo)[1] - 1]} ${ymd(firstWo)[0]}`, `, with a median of ${Math.round(medianClose)} days from request to completion.`));

const maxH = 92;
const chart = months.map((m) => {
  const o = pct(m.occupied, m.total), l = pct(m.leased, m.total);
  return `<div class="col">
    <div class="vals">${o}%</div>
    <div class="bars">
      <div class="bar leased" style="height:${(l / 100) * maxH}px" title="Leased ${l}%"></div>
      <div class="bar occ" style="height:${(o / 100) * maxH}px" title="Occupied ${o}%"></div>
    </div>
    <div class="ml">${m.label}</div>
  </div>`;
}).join("");

const statusBadge = (r) => {
  if (r.status === "Current") return badge("Occupied", "#ecfdf5", "#047857");
  if (String(r.status).startsWith("Notice")) return badge(`Moving out ${monthDay(r.move_out || r.lease_to)}`, "#fffbeb", "#b45309");
  if (r.status === "Vacant-Rented") return badge("Leased, moving in", "#eff6ff", "#1d4ed8");
  if (r.status === "Vacant-Unrented") return badge("Available", "#f1f5f9", "#475569");
  return badge(r.status, "#f1f5f9", "#475569");
};
const leaseText = (r) => {
  if (!r.lease_from) return "";
  if (!r.lease_to) return `Since ${esc(shortDate(r.lease_from))}<div class="sub">month-to-month</div>`;
  return `${esc(shortDate(r.lease_from))} – ${esc(shortDate(r.lease_to))}`;
};
const balanceCell = (v) => {
  const n = num(v);
  if (v == null || v === "" || Math.abs(n) < 0.5) return `<span class="muted">—</span>`;
  return n < 0 ? `<span style="color:#047857">${money(n, true)} credit</span>` : money(n, true);
};
const rentRows = rr.map((r) => `<tr>
  <td class="strong">${esc(room(r.unit))}</td>
  <td>${r.tenant ? esc(cleanName(r.tenant)) : `<span class="muted">—</span>`}</td>
  <td>${statusBadge(r)}</td>
  <td>${leaseText(r)}</td>
  <td class="right">${r.tenant ? money(num(r.total), true) : `<span class="muted">mkt ${r.market_rent ? money(num(r.market_rent)) : "—"}</span>`}</td>
  <td class="right">${r.tenant ? balanceCell(r.past_due) : `<span class="muted">—</span>`}</td>
</tr>`).join("");

const issueRows = issueList.map((c) => {
  const oldest = Math.max(...c.items.map((w) => w.age));
  const rooms = [...new Set(c.items.map((w) => room(w.unit_name).replace("Room ", "")))].sort((a, b) => unitNum(a) - unitNum(b));
  const extra = c.key === "Internet" && internetAllTime > c.items.length ? ` The most frequent request type here (${internetAllTime} since ${ymd(firstWo)[0]}), so worth treating as a capital item.` : "";
  return `<tr>
    <td class="strong">${esc(c.key)}${c.rank === 0 ? " " + badge("Safety", "#fee2e2", "#991b1b") : ""}</td>
    <td>${c.items.length} · ${c.items.map((w) => "#" + esc(String(w.work_order_number).replace(/-1$/, ""))).join(", ")}</td>
    <td class="nowrap">${rooms.length ? "Room " + rooms.join(", ") : "Building"}</td>
    <td>${esc(c.next + extra)}</td>
  </tr>`;
}).join("");

const openRows = open.map((w) => `<tr>
  <td class="strong">${esc(w.work_order_number)}</td>
  <td class="nowrap">${esc(room(w.unit_name))}</td>
  <td><div class="issue">${esc(w.work_order_issue || "General")}</div><div class="desc">${esc(clip(w.job_description, 170))}</div></td>
  <td class="nowrap">${esc(shortDate(w.created_at))}<div class="sub">${w.age} days</div></td>
  <td class="nowrap">${esc(categoryOf(w).key)}</td>
</tr>`).join("");

const history = wos.filter((w) => isDone(w) || isCanceled(w))
  .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
const historyRows = history.map((w) => {
  const closed = w.completed_on || w.canceled_on;
  return `<tr>
    <td class="strong">${esc(w.work_order_number)}</td>
    <td class="nowrap">${esc(shortDate(w.created_at))}</td>
    <td class="nowrap">${esc(room(w.unit_name))}</td>
    <td><b>${esc(w.work_order_issue || "General")}</b> <span class="desc">${esc(clip(w.job_description, 52))}</span></td>
    <td class="nowrap">${isCanceled(w) ? "Canceled" : "Completed"}${closed ? " " + esc(shortDate(closed)) : ""}</td>
  </tr>`;
}).join("");

const displayTitle = titleFlag || (rr[0].property_street || property);
const latestNotice = notices.length ? notices[notices.length - 1] : null;

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  @page { size: letter; margin: 0.5in; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; color:#1e293b; margin:0; font-size:10.5px; line-height:1.4; }
  header { border-bottom:2px solid #0f172a; padding-bottom:10px; margin-bottom:12px; display:flex; justify-content:space-between; align-items:flex-end; }
  .brand { font-size:20px; font-weight:800; letter-spacing:-0.02em; color:#0f172a; }
  .title { font-size:14px; font-weight:600; color:#0f172a; margin-top:2px; }
  .sub-h { font-size:11px; color:#64748b; margin-top:1px; }
  .summary { text-align:right; font-size:11px; color:#475569; }
  .summary .big { font-size:15px; font-weight:700; color:#0f172a; }
  .intro { color:#334155; margin:0 0 10px; font-size:11px; }
  h2 { font-size:11px; text-transform:uppercase; letter-spacing:0.05em; color:#64748b; margin:16px 0 7px; font-weight:700; }
  h2.page { page-break-before: always; margin-top:0; font-size:13px; color:#0f172a; border-bottom:2px solid #0f172a; padding-bottom:6px; letter-spacing:0.03em; }
  .hls { display:grid; grid-template-columns:1fr 1fr; gap:7px; }
  .hl { border:1px solid #e2e8f0; border-left:3px solid #059669; border-radius:8px; padding:7px 10px; display:flex; gap:8px; color:#334155; }
  .hl b { color:#0f172a; }
  .tick { color:#059669; font-weight:800; }
  .kpis { display:grid; grid-template-columns:repeat(6, 1fr); gap:7px; }
  .kpi { border:1px solid #e2e8f0; border-radius:8px; padding:7px 9px; }
  .kl { font-size:8px; text-transform:uppercase; letter-spacing:0.04em; color:#64748b; font-weight:600; }
  .kv { font-size:18px; font-weight:700; margin-top:1px; }
  .ks { font-size:8.5px; color:#94a3b8; margin-top:1px; }
  .chart { display:flex; gap:6px; align-items:flex-end; border-bottom:1px solid #e2e8f0; padding-bottom:2px; }
  .col { flex:1; text-align:center; }
  .vals { font-size:8.5px; font-weight:700; color:#0f172a; margin-bottom:2px; }
  .bars { height:${maxH}px; display:flex; gap:2px; align-items:flex-end; justify-content:center; }
  .bar { width:13px; border-radius:3px 3px 0 0; }
  .bar.leased { background:#a7f3d0; }
  .bar.occ { background:#059669; }
  .ml { font-size:8.5px; color:#64748b; margin-top:3px; }
  .legend { font-size:8.5px; color:#64748b; margin-top:5px; }
  .sw { display:inline-block; width:9px; height:9px; border-radius:2px; vertical-align:-1px; margin:0 3px 0 10px; }
  .ahead { display:grid; grid-template-columns:1fr 1fr; gap:8px 18px; color:#334155; }
  .ahead b { color:#0f172a; }
  table { width:100%; border-collapse:collapse; table-layout:fixed; }
  thead th { text-align:left; font-size:8px; text-transform:uppercase; letter-spacing:0.04em; color:#94a3b8; border-bottom:1px solid #e2e8f0; padding:0 8px 4px 0; font-weight:700; }
  thead th.right { text-align:right; }
  tbody td { padding:4px 8px 4px 0; border-bottom:1px solid #f1f5f9; vertical-align:top; }
  td.strong { font-weight:600; color:#0f172a; }
  td.right { text-align:right; white-space:nowrap; }
  td.nowrap { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .issue { font-weight:600; color:#0f172a; }
  .desc { color:#475569; }
  .sub { font-size:8.5px; color:#94a3b8; }
  .muted { color:#94a3b8; }
  .badge { display:inline-block; border-radius:999px; padding:1px 7px; font-size:8.5px; font-weight:600; white-space:nowrap; }
  tr { page-break-inside: avoid; }
  table.small tbody td { padding:3px 8px 3px 0; font-size:9.5px; }
  .note { font-size:9px; color:#94a3b8; margin-top:6px; }
  footer { margin-top:14px; padding-top:6px; border-top:1px solid #e2e8f0; font-size:8.5px; color:#94a3b8; text-align:center; }
</style></head><body>
  <header>
    <div>
      <div class="brand">NeighbourGood</div>
      <div class="title">${esc(displayTitle)} · Property Overview</div>
      <div class="sub-h">Prepared for the ${esc(audience)} · As of ${longDate(asOf)} · Patrick Diederich, Property Manager</div>
    </div>
    <div class="summary">
      <div class="big">${total} rooms · ${occupied.length} occupied</div>
      <div>${money(monthly)} scheduled monthly · ${open.length} open work orders</div>
    </div>
  </header>

  <p class="intro">A summary of ${esc(displayTitle)} for the ${esc(audience)}: leasing and occupancy through ${year}, rents and balances,
  and maintenance. The room-by-room rent roll and the complete work order record follow.</p>

  ${highlights.length ? `<h2>Highlights</h2><div class="hls">${highlights.join("")}</div>` : ""}

  <h2>Today</h2>
  <div class="kpis">
    ${kpi("Rooms", total)}
    ${kpi("Occupied", `${occupied.length}`, `${pct(occupied.length, total)}% of rooms`)}
    ${kpi("Available now", vacantNow.length, vacantNow.length ? "ready to lease" : "none")}
    ${kpi("Moving out", notices.length, latestNotice ? `by ${monthDay(latestNotice.move_out || latestNotice.lease_to)}` : "none scheduled")}
    ${kpi("Scheduled monthly", money(monthly), "rent + recurring charges")}
    ${kpi("Open work orders", open.length, issueList.length ? `${issueList.length} underlying issues` : "")}
  </div>

  ${months.length ? `<h2>Occupancy, ${year}</h2>
  <div class="chart">${chart}</div>
  <div class="legend"><span class="sw" style="background:#059669;margin-left:0"></span>Occupied (residents in place, value shown)<span class="sw" style="background:#a7f3d0"></span>Leased (signed leases, including residents about to move in) · measured on the 1st of each month</div>` : ""}

  <h2>Looking ahead</h2>
  <div class="ahead">
    <div><b>Available to lease now:</b> ${vacantNow.length ? list(vacantNow.map((r) => room(r.unit).replace("Room ", "#"))) : "none"}.
      ${vacantNow.length ? `These can be leased at rents the ${esc(audience)} sets; current market rent is ${money(median(vacantNow.map((r) => num(r.market_rent)).filter(Boolean)) || 0)} per room.` : ""}</div>
    <div><b>Scheduled move-outs:</b> ${notices.length ? list(notices.map((r) => `${room(r.unit).replace("Room ", "#")} (${monthDay(r.move_out || r.lease_to)})`)) : "none"}.</div>
    <div><b>Fixed-term leases running into ${year + 1}:</b> ${fixedTerm.length ? list(fixedTerm.map((r) => `${room(r.unit).replace("Room ", "#")} to ${monthDay(r.lease_to)}`)) : "none"}.</div>
    <div><b>Month-to-month residents:</b> ${monthToMonth.length ? `${monthToMonth.length} (${list(monthToMonth.map((r) => room(r.unit).replace("Room ", "#")))})` : "none"}.</div>
    <div><b>Balances:</b> current residents owe ${money(inPlaceOwed)}${inPlaceOwed > 0 ? `, ${pct(inPlaceRecent, inPlaceOwed)}% of it under 30 days` : ""}. Former residents owe ${money(formerOwed)} in older balances.</div>
    <div><b>Maintenance:</b> ${open.length} open requests come down to ${issueList.length} issues${structural ? "" : ", none involving the structure or major building systems"}. Details in the Maintenance section.</div>
  </div>

  <h2 class="page">Rent Roll · ${longDate(asOf)}</h2>
  <table>
    <colgroup><col style="width:9%"><col style="width:24%"><col style="width:15%"><col style="width:26%"><col style="width:12%"><col style="width:14%"></colgroup>
    <thead><tr><th>Room</th><th>Resident</th><th>Status</th><th>Lease</th><th class="right">Monthly</th><th class="right">Balance</th></tr></thead>
    <tbody>${rentRows}</tbody>
  </table>
  <div class="note">Monthly = rent plus recurring charges billed to the room; for available rooms, the market rent. Balance = amount unpaid as of ${shortDate(asOf)}, which early in a month is mostly that month's rent.</div>

  <h2 class="page">Maintenance</h2>
  <div class="kpis" style="grid-template-columns:repeat(5,1fr)">
    ${kpi("Work orders since " + MON[ymd(firstWo)[1] - 1] + " " + ymd(firstWo)[0], wos.length)}
    ${kpi("Completed", completed.length, `${pct(completed.length, wos.length)}% of all requests`, "#059669")}
    ${kpi("Median time to complete", medianClose != null ? `${Math.round(medianClose)} days` : "—", "request to completion")}
    ${kpi("Open", open.length, `${issueList.length} underlying issues`)}
    ${kpi("Canceled", canceled.length, "duplicates or withdrawn")}
  </div>

  ${issueList.length ? `<h2>Open issues and next steps</h2>
  <table>
    <colgroup><col style="width:18%"><col style="width:19%"><col style="width:15%"><col></colgroup>
    <thead><tr><th>Issue</th><th>Requests</th><th>Where</th><th>Next step</th></tr></thead>
    <tbody>${issueRows}</tbody>
  </table>

  <h2>Open work orders (${open.length})</h2>
  <table>
    <colgroup><col style="width:8%"><col style="width:10%"><col><col style="width:13%"><col style="width:15%"></colgroup>
    <thead><tr><th>WO #</th><th>Room</th><th>Request</th><th>Submitted</th><th>Issue group</th></tr></thead>
    <tbody>${openRows}</tbody>
  </table>` : `<p>No open work orders.</p>`}

  <h2>Completed and closed work orders (${history.length})</h2>
  <table class="small">
    <colgroup><col style="width:8%"><col style="width:13%"><col style="width:10%"><col><col style="width:20%"></colgroup>
    <thead><tr><th>WO #</th><th>Submitted</th><th>Room</th><th>Request</th><th>Outcome</th></tr></thead>
    <tbody>${historyRows}</tbody>
  </table>
  <div class="note">Work order dates and statuses as recorded in AppFolio. Completion dates are when a work order was closed in AppFolio, which can be later than the repair itself.</div>

  <footer>Generated from AppFolio · ${shortDate(asOf)} · Prepared by Patrick Diederich, Property Manager</footer>
</body></html>`;

const slug = property.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
const out = path.join(outDir, `owner-report-${slug}-${asOf}.html`);
fs.writeFileSync(out, html);
console.log(out);
console.log(`rooms ${total} | occupied ${occupied.length} | available ${vacantNow.length} | notices ${notices.length} | monthly ${monthly.toFixed(2)} | streak ${best.len} (${best.from}-${best.to}) | move-ins ${moveInsThisYear.length}`);
console.log(`balances in-place ${inPlaceOwed.toFixed(2)} (${pct(inPlaceRecent, inPlaceOwed)}% <30d) former ${formerOwed.toFixed(2)} | WOs ${wos.length} completed ${completed.length} canceled ${canceled.length} open ${open.length} median ${medianClose} | issues ${issueList.map((c) => c.key + ":" + c.items.length).join(", ")}`);
