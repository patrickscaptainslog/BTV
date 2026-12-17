#!/usr/bin/env python3
"""Work order log for one property, as a spreadsheet (and a matching PDF table).

    python3 genworkorderlog.py <work_orders.json> <property-name> <as-of YYYY-MM-DD> <out-dir>
                               [--title "1813-1815 15th Street"]

<work_orders.json> is the full-history work order pull that fetch-owner-data.py
writes (every status, created since 2020). Writes
work-orders-<property>-<as-of>.xlsx (Summary + Work Orders sheets) and
work-orders-<property>-<as-of>.html, a landscape table to print to PDF.
"""
import collections
import datetime as dt
import html
import json
import os
import statistics
import sys

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

args = sys.argv[1:]
title = None
if "--title" in args:
    i = args.index("--title")
    title = args[i + 1]
    del args[i:i + 2]
if len(args) != 4:
    sys.exit(__doc__)
src, prop, as_of, out_dir = args
title = title or prop
today = dt.date.fromisoformat(as_of)


def d(s):
    return dt.date.fromisoformat(str(s)[:10]) if s else None


def room(u):
    return f"Room {str(u).split(' - ')[0].lstrip('#').strip()}" if u else "Building"


def clean(s):
    return " ".join(str(s or "").split())


rows = []
for w in json.load(open(src)):
    if w.get("property_name") != prop:
        continue
    created = d(w["created_at"])
    status = w["status"]
    done = status.startswith("Completed")
    canceled = "cancel" in status.lower()
    closed = d(w.get("completed_on") or w.get("canceled_on"))
    rows.append({
        "wo": w["work_order_number"],
        "created": created,
        "room": room(w.get("unit_name")),
        "issue": w.get("work_order_issue") or "General",
        "request": clean(w.get("job_description")),
        "status": "Completed" if done else ("Canceled" if canceled else "Open"),
        "closed": closed,
        "days": (closed - created).days if closed else (today - created).days,
        "source": "Resident" if w.get("work_order_type") == "Resident" else "Internal",
        "vendor": clean(w.get("vendor")),
    })
rows.sort(key=lambda r: (r["created"], r["wo"]), reverse=True)
if not rows:
    sys.exit(f"No work orders for {prop}")

completed = [r for r in rows if r["status"] == "Completed"]
open_ = [r for r in rows if r["status"] == "Open"]
canceled = [r for r in rows if r["status"] == "Canceled"]
first = min(r["created"] for r in rows)
median_close = statistics.median([r["days"] for r in completed]) if completed else None
by_year = collections.Counter(r["created"].year for r in rows)
by_issue = collections.Counter(r["issue"] for r in rows).most_common()

# --- spreadsheet --------------------------------------------------------------
wb = Workbook()
bold = Font(bold=True)
head_fill = PatternFill("solid", fgColor="0F172A")
head_font = Font(bold=True, color="FFFFFF")

s = wb.active
s.title = "Summary"
s["A1"] = f"{title} · Work Orders"
s["A1"].font = Font(bold=True, size=14)
s["A2"] = f"All work orders in AppFolio, {first:%b %-d, %Y} to {today:%b %-d, %Y}"
summary = [
    ("Total work orders", len(rows)),
    ("Completed", len(completed)),
    ("Open", len(open_)),
    ("Canceled", len(canceled)),
    ("Median days to close (completed)", median_close),
]
r0 = 4
for i, (k, v) in enumerate(summary):
    s.cell(row=r0 + i, column=1, value=k)
    s.cell(row=r0 + i, column=2, value=v).font = bold
r = r0 + len(summary) + 1
s.cell(row=r, column=1, value="By year submitted").font = bold
for y in sorted(by_year):
    r += 1
    s.cell(row=r, column=1, value=y)
    s.cell(row=r, column=2, value=by_year[y])
r += 2
s.cell(row=r, column=1, value="By issue").font = bold
for k, v in by_issue:
    r += 1
    s.cell(row=r, column=1, value=k)
    s.cell(row=r, column=2, value=v)
r += 2
s.cell(row=r, column=1, value="Closed date = when the work order was closed in AppFolio, which can be later than the repair.").font = Font(italic=True, color="64748B")
s.column_dimensions["A"].width = 38
s.column_dimensions["B"].width = 12

t = wb.create_sheet("Work Orders")
cols = [("WO #", 9), ("Submitted", 12), ("Room", 10), ("Issue", 22), ("Request", 70),
        ("Status", 11), ("Closed", 12), ("Days", 7), ("Source", 10), ("Vendor", 30)]
for c, (name, width) in enumerate(cols, 1):
    cell = t.cell(row=1, column=c, value=name)
    cell.font, cell.fill = head_font, head_fill
    t.column_dimensions[get_column_letter(c)].width = width
open_fill = PatternFill("solid", fgColor="FEF3C7")
for i, x in enumerate(rows, 2):
    vals = [x["wo"], x["created"], x["room"], x["issue"], x["request"], x["status"], x["closed"], x["days"], x["source"], x["vendor"]]
    for c, v in enumerate(vals, 1):
        cell = t.cell(row=i, column=c, value=v)
        cell.alignment = Alignment(vertical="top", wrap_text=(c == 5))
        if isinstance(v, dt.date):
            cell.number_format = "mmm d, yyyy"
        if x["status"] == "Open":
            cell.fill = open_fill
t.freeze_panes = "A2"
t.auto_filter.ref = f"A1:{get_column_letter(len(cols))}{len(rows) + 1}"

slug = "".join(ch if ch.isalnum() else "-" for ch in prop).strip("-")
xlsx = os.path.join(out_dir, f"work-orders-{slug}-{as_of}.xlsx")
wb.save(xlsx)

# --- printable table ------------------------------------------------------------
e = html.escape
fmt = lambda x: f"{x:%b %-d, %Y}" if x else ""
trs = "".join(
    f'<tr class="{"open" if x["status"] == "Open" else ""}"><td>{e(x["wo"])}</td><td>{fmt(x["created"])}</td><td>{e(x["room"])}</td>'
    f'<td>{e(x["issue"])}</td><td class="req">{e(x["request"][:110] + ("…" if len(x["request"]) > 110 else ""))}</td>'
    f'<td>{e(x["status"])}</td><td>{fmt(x["closed"])}</td><td class="n">{x["days"]}</td></tr>'
    for x in rows)
page = f"""<!doctype html><html><head><meta charset="utf-8"><style>
@page {{ size: letter landscape; margin: 0.4in; }}
body {{ font-family: -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; font-size: 9px; color: #1e293b; margin: 0; }}
h1 {{ font-size: 15px; margin: 0; color: #0f172a; }}
.sub {{ color: #64748b; font-size: 10px; margin: 2px 0 8px; }}
.stats {{ font-size: 10px; margin-bottom: 8px; }} .stats b {{ color: #0f172a; }}
table {{ width: 100%; border-collapse: collapse; table-layout: fixed; }}
th {{ background: #0f172a; color: #fff; text-align: left; padding: 3px 5px; font-size: 8.5px; }}
td {{ padding: 2px 5px; border-bottom: 1px solid #e2e8f0; vertical-align: top; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
td.req {{ white-space: normal; }} td.n, th.n {{ text-align: right; }}
tr.open td {{ background: #fef3c7; }} tr {{ page-break-inside: avoid; }}
thead {{ display: table-header-group; }}
.foot {{ color: #94a3b8; font-size: 8px; margin-top: 6px; }}
</style></head><body>
<h1>{e(title)} · Work Orders</h1>
<div class="sub">All work orders in AppFolio, {first:%b %-d, %Y} to {today:%b %-d, %Y} · Prepared by Patrick Diederich, Property Manager</div>
<div class="stats"><b>{len(rows)}</b> total · <b>{len(completed)}</b> completed · <b>{len(open_)}</b> open · <b>{len(canceled)}</b> canceled{f" · median <b>{median_close:g} days</b> to close" if median_close is not None else ""}</div>
<table><colgroup><col style="width:6%"><col style="width:9%"><col style="width:7%"><col style="width:14%"><col><col style="width:8%"><col style="width:9%"><col style="width:5%"></colgroup>
<thead><tr><th>WO #</th><th>Submitted</th><th>Room</th><th>Issue</th><th>Request</th><th>Status</th><th>Closed</th><th class="n">Days</th></tr></thead>
<tbody>{trs}</tbody></table>
<div class="foot">Open work orders highlighted. Days = submitted to closed (or to {today:%b %-d} if open). Closed = date closed in AppFolio, which can be later than the repair.</div>
</body></html>"""
htm = os.path.join(out_dir, f"work-orders-{slug}-{as_of}.html")
open(htm, "w").write(page)
print(xlsx)
print(htm)
print(f"{len(rows)} work orders | completed {len(completed)} | open {len(open_)} | canceled {len(canceled)} | median {median_close} | since {first}")
