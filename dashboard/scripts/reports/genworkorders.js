const fs = require("fs");
const path = require("path");

// Open work orders report: the CSV from /api/work-orders (or ?status=all)
// rendered as a printable summary grouped by property, oldest first.
//
//   node genworkorders.js <work-orders.csv> [out-dir] [--as-of YYYY-MM-DD]
//
// Ages are counted to the as-of date, read from the file name
// (…-YYYY-MM-DD.csv) unless --as-of is given. Completed and canceled work
// orders are left out. Writes workorders-<date>.html; render it with headless
// Chrome (see make-reports.sh for the flags).

const args = process.argv.slice(2);
function takeFlag(name) {
  const i = args.indexOf(name);
  if (i === -1) return null;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
}
const asOfFlag = takeFlag("--as-of");
const [CSV, outDir = process.cwd()] = args;
if (!CSV) {
  console.error("usage: node genworkorders.js <work-orders.csv> [out-dir] [--as-of YYYY-MM-DD]");
  process.exit(1);
}

// --- tiny RFC-4180 parser (handles quoted newlines) -------------------------
function parseCsv(text) {
  const rows = [];
  let row = [], cur = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') inQ = false;
      else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cur); rows.push(row); row = []; cur = "";
    } else cur += c;
  }
  if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
  const [header, ...body] = rows.filter((r) => r.some((v) => v !== ""));
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

// --- formatting -------------------------------------------------------------
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const ymd = (d) => d.slice(0, 10).split("-").map(Number);
const shortDate = (d) => { const [y, m, dd] = ymd(d); return `${MON[m - 1]} ${dd}, ${y}`; };
const longDate = (d) => { const [y, m, dd] = ymd(d); return `${MONTH[m - 1]} ${dd}, ${y}`; };
const daysBetween = (from, to) =>
  Math.round((Date.UTC(...ymd(to).map((v, i) => (i === 1 ? v - 1 : v))) -
              Date.UTC(...ymd(from).map((v, i) => (i === 1 ? v - 1 : v)))) / 86400000);
const cleanName = (s) => String(s ?? "").replace(/\s+,/g, ",").replace(/\s+/g, " ").trim();
const cleanPhone = (s) => String(s ?? "").split(",")[0].replace(/^\s*[A-Za-z][A-Za-z ]*[:\-]\s*/, "").trim();
const roomLabel = (u) => String(u ?? "").split(" - ")[0].trim();
const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t; };
// "Maurer, Zachary" -> "Zachary Maurer"; leaves names without a comma alone.
const firstLast = (s) => {
  const n = cleanName(s);
  const i = n.indexOf(",");
  return i === -1 ? n : `${n.slice(i + 1).trim()} ${n.slice(0, i).trim()}`.trim();
};

// Issue categories that put people or the building at risk get a flag.
function flagFor(r) {
  const issue = `${r.work_order_issue} ${r.job_description}`.toLowerCase();
  if (/smoke|carbon monoxide|fire alarm|gas leak/.test(issue)) return ["Safety", "#fee2e2", "#991b1b"];
  if (/gutter|leak|flood|water (is )?infiltrat|water damage/.test(issue)) return ["Water", "#eff6ff", "#1d4ed8"];
  if (/\bants?\b|roach|rodent|\bmice\b|\brats?\b|bed ?bug|infestation/.test(issue)) return ["Pests", "#fffbeb", "#b45309"];
  // Category "Door" exactly (not "Screen - Window/Door"), or a stuck/locked door.
  if (/^door$/i.test(r.work_order_issue.trim()) || /door[^.]*\b(stuck|won.t open|locked)/.test(issue))
    return ["Access", "#fef2f2", "#b91c1c"];
  return null;
}
const badge = (t, bg, fg) => `<span class="badge" style="background:${bg};color:${fg}">${esc(t)}</span>`;
const ageColor = (d) => (d > 60 ? "#b91c1c" : d > 30 ? "#b45309" : "#475569");

// --- data -------------------------------------------------------------------
const all = parseCsv(fs.readFileSync(CSV, "utf8").replace(/^﻿/, ""));
const asOf = asOfFlag || (path.basename(CSV).match(/(\d{4}-\d{2}-\d{2})/) || [])[1];
if (!asOf) { console.error("Can't tell the as-of date from the file name; pass --as-of YYYY-MM-DD"); process.exit(1); }

const open = all
  .filter((r) => !/complet|cancel/i.test(r.status))
  .map((r) => ({ ...r, age: daysBetween(r.created_at, asOf) }))
  .sort((a, b) => b.age - a.age);

const byProperty = new Map();
for (const r of open) {
  const p = r.property_name || "Other";
  if (!byProperty.has(p)) byProperty.set(p, []);
  byProperty.get(p).push(r);
}
const propertyOrder = [...byProperty.keys()].sort((a, b) => byProperty.get(b).length - byProperty.get(a).length);

const oldest = open.length ? open[0].age : 0;
const over30 = open.filter((r) => r.age > 30).length;
const flagged = open.filter(flagFor);
const issueCounts = {};
for (const r of open) {
  const k = /washer|dryer|laundry/i.test(r.work_order_issue) ? "Laundry" : (r.work_order_issue || "Other");
  issueCounts[k] = (issueCounts[k] ?? 0) + 1;
}
const issueSummary = Object.entries(issueCounts)
  .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  .map(([k, n]) => `${esc(k)} ${n}`)
  .join(" · ");
const statusCounts = {};
for (const r of open) statusCounts[r.status] = (statusCounts[r.status] ?? 0) + 1;
const unassigned = open.filter((r) => !r.vendor && !r.assigned_user && !r.scheduled_start).length;

// --- HTML -------------------------------------------------------------------
const kpi = (label, value, sub, color = "#0f172a") =>
  `<div class="kpi"><div class="kl">${label}</div><div class="kv" style="color:${color}">${value}</div>${sub ? `<div class="ks">${sub}</div>` : ""}</div>`;

function section(property) {
  const rows = byProperty.get(property);
  const body = rows.map((r) => {
    const flag = flagFor(r);
    const phone = cleanPhone(r.primary_tenant_phone_number);
    return `<tr>
      <td class="strong">${esc(r.work_order_number)}</td>
      <td class="nowrap">${esc(roomLabel(r.unit_name))}</td>
      <td>
        <div class="issue">${esc(r.work_order_issue || "—")}${flag ? " " + badge(...flag) : ""}</div>
        <div class="desc">${esc(clip(r.job_description, 200))}</div>
      </td>
      <td class="nowrap">${esc(firstLast(r.primary_tenant)) || `<span class="muted">—</span>`}${phone ? `<div class="sub">${esc(phone)}</div>` : ""}</td>
      <td class="nowrap">${esc(shortDate(r.created_at))}<div class="sub" style="color:${ageColor(r.age)};font-weight:600">${r.age} days</div></td>
      <td class="nowrap">${esc(r.status)}</td>
    </tr>`;
  }).join("");
  return `<div class="prop">
    <h2>${esc(property)} <span class="count">${rows.length}</span></h2>
    <table>
      <colgroup><col style="width:7%"><col style="width:6%"><col><col style="width:17%"><col style="width:12%"><col style="width:7%"></colgroup>
      <thead><tr><th>WO #</th><th>Room</th><th>Issue</th><th>Tenant</th><th>Submitted</th><th>Status</th></tr></thead>
      <tbody>${body}</tbody>
    </table>
  </div>`;
}

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  @page { size: letter; margin: 0.45in; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; color:#1e293b; margin:0; font-size:10px; line-height:1.35; }
  header { border-bottom:2px solid #0f172a; padding-bottom:10px; margin-bottom:12px; display:flex; justify-content:space-between; align-items:flex-end; }
  .brand { font-size:20px; font-weight:800; letter-spacing:-0.02em; color:#0f172a; }
  .title { font-size:13px; font-weight:600; color:#0f172a; margin-top:2px; }
  .sub-h { font-size:11px; color:#64748b; margin-top:1px; }
  .summary { text-align:right; font-size:11px; color:#475569; }
  .summary .big { font-size:15px; font-weight:700; color:#0f172a; }
  .kpis { display:grid; grid-template-columns:repeat(5, 1fr); gap:7px; }
  .kpi { border:1px solid #e2e8f0; border-radius:8px; padding:7px 9px; }
  .kl { font-size:8px; text-transform:uppercase; letter-spacing:0.04em; color:#64748b; font-weight:600; }
  .kv { font-size:18px; font-weight:700; margin-top:1px; }
  .ks { font-size:8.5px; color:#94a3b8; margin-top:1px; }
  .issues { margin-top:8px; font-size:9.5px; color:#475569; }
  .issues b { color:#0f172a; }
  h2 { font-size:11px; text-transform:uppercase; letter-spacing:0.05em; color:#0f172a; margin:16px 0 6px; font-weight:700; }
  h2 .count { display:inline-block; background:#f1f5f9; color:#475569; border-radius:999px; padding:0 7px; font-size:9px; margin-left:4px; vertical-align:1px; }
  table { width:100%; border-collapse:collapse; table-layout:fixed; }
  thead th { text-align:left; font-size:8px; text-transform:uppercase; letter-spacing:0.04em; color:#94a3b8; border-bottom:1px solid #e2e8f0; padding:0 8px 4px 0; font-weight:700; }
  tbody td { padding:5px 8px 5px 0; border-bottom:1px solid #f1f5f9; vertical-align:top; }
  td.strong { font-weight:600; color:#0f172a; white-space:nowrap; }
  td.nowrap { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .issue { font-weight:600; color:#0f172a; }
  .desc { color:#475569; margin-top:1px; }
  .sub { font-size:8.5px; color:#94a3b8; margin-top:1px; }
  .muted { color:#94a3b8; }
  .badge { display:inline-block; border-radius:999px; padding:0 6px; font-size:8px; font-weight:700; margin-left:3px; vertical-align:1px; }
  tr { page-break-inside: avoid; }
  .prop { page-break-inside: auto; }
  .foot { margin-top:10px; font-size:8.5px; color:#94a3b8; }
  footer { margin-top:10px; padding-top:6px; border-top:1px solid #e2e8f0; font-size:8.5px; color:#94a3b8; text-align:center; }
</style></head><body>
  <header>
    <div>
      <div class="brand">NeighbourGood</div>
      <div class="title">Open Work Orders</div>
      <div class="sub-h">As of ${longDate(asOf)} · Prepared by Patrick Diederich</div>
    </div>
    <div class="summary">
      <div class="big">${open.length} open work order${open.length === 1 ? "" : "s"}</div>
      <div>${propertyOrder.map((p) => `${esc(p)} ${byProperty.get(p).length}`).join(" · ")}</div>
    </div>
  </header>

  <div class="kpis">
    ${kpi("Open", open.length, `${propertyOrder.length} propert${propertyOrder.length === 1 ? "y" : "ies"}`)}
    ${kpi("Oldest", `${oldest} days`, open.length ? `since ${shortDate(open[0].created_at)}` : "", ageColor(oldest))}
    ${kpi("Open over 30 days", over30, `of ${open.length}`, over30 ? "#b45309" : "#0f172a")}
    ${kpi("Safety · water · pests · access", flagged.length, "flagged below", flagged.length ? "#b91c1c" : "#0f172a")}
    ${kpi("Status", Object.entries(statusCounts).map(([s, n]) => `${n} ${esc(s)}`).join(", ") || "—", unassigned === open.length && open.length ? "none assigned or scheduled" : `${open.length - unassigned} assigned or scheduled`)}
  </div>
  <div class="issues"><b>By issue:</b> ${issueSummary}</div>

  ${propertyOrder.map(section).join("")}

  <div class="foot">
    Ages are counted from the date each work order was submitted to ${shortDate(asOf)}. Flags mark issue types that affect
    safety, risk water damage, involve pests or limit access to a room. Status, vendor and scheduling are as recorded in
    AppFolio; work done but not yet updated there still shows as open.
  </div>
  <footer>Generated from AppFolio work orders · ${shortDate(asOf)}</footer>
</body></html>`;

const out = path.join(outDir, `workorders-${asOf}.html`);
fs.writeFileSync(out, html);
console.log(out);
console.log(`open ${open.length} | oldest ${oldest}d | over30 ${over30} | flagged ${flagged.length} (${flagged.map((r) => r.work_order_number + ":" + flagFor(r)[0]).join(", ")}) | unassigned ${unassigned}`);
console.log(`issues: ${Object.entries(issueCounts).map(([k, n]) => k + "=" + n).join(", ")}`);
