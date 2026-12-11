#!/usr/bin/env python3
"""Fetch the AppFolio data behind the property owner report.

    python3 fetch-owner-data.py <as-of YYYY-MM-DD> <out-dir>

Writes, for all properties (the report filters to one):
    rr_<as-of>.json            rent_roll_itemized as of the date
    rr_<year>-MM-01.json       rent_roll_itemized on the 1st of each month of that year, up to the as-of date
    tenant_directory.json      every tenant: current, past, future, notice, evict
    aged_receivables.json      aged receivables as of the date
    work_orders.json           every work order, all statuses, created since 2020

Credentials: APPFOLIO_CLIENT_ID and APPFOLIO_CLIENT_SECRET if set; otherwise the
request goes out without them and relies on the session's network proxy to
inject a saved credential. APPFOLIO_DATABASE defaults to "neighbourgood".
See ../../docs/APPFOLIO-API.md for why each report and parameter is used.
"""
import base64
import datetime as dt
import json
import os
import ssl
import sys
import time
import urllib.error
import urllib.request

DB = os.environ.get("APPFOLIO_DATABASE", "neighbourgood")
BASE = f"https://{DB}.appfolio.com/api/v2/reports/"
ALL_WORK_ORDER_STATUSES = [str(n) for n in range(13)]  # 0 New ... 4 Completed, 5 Canceled, 7 Completed no bill, 12 Ready to bill

ca = os.environ.get("SSL_CERT_FILE") or ("/root/.ccr/ca-bundle.crt" if os.path.exists("/root/.ccr/ca-bundle.crt") else None)
handlers = [urllib.request.HTTPSHandler(context=ssl.create_default_context(cafile=ca))]
if os.environ.get("HTTPS_PROXY"):
    handlers.append(urllib.request.ProxyHandler({"https": os.environ["HTTPS_PROXY"]}))
opener = urllib.request.build_opener(*handlers)

headers = {"Content-Type": "application/json", "Accept": "application/json"}
if os.environ.get("APPFOLIO_CLIENT_ID") and os.environ.get("APPFOLIO_CLIENT_SECRET"):
    pair = f"{os.environ['APPFOLIO_CLIENT_ID']}:{os.environ['APPFOLIO_CLIENT_SECRET']}"
    headers["Authorization"] = "Basic " + base64.b64encode(pair.encode()).decode()


def call(url, body=None):
    for attempt in range(4):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, headers=headers, method="POST" if data else "GET")
        try:
            with opener.open(req, timeout=90) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code == 429:  # ~7 requests / 15 s
                time.sleep(8 * (attempt + 1))
                continue
            sys.exit(f"{url}: HTTP {e.code} {e.read()[:200]!r}")
    sys.exit(f"{url}: still rate-limited after retries")


def report(name, params):
    page = call(BASE + name + ".json", {"paginate_results": True, **params})
    rows = list(page.get("results") or [])
    while page.get("next_page_url"):
        page = call(page["next_page_url"])
        rows += page.get("results") or []
    time.sleep(2.5)
    return rows


def save(out_dir, filename, rows):
    with open(os.path.join(out_dir, filename), "w") as f:
        json.dump(rows, f)
    print(f"{filename}: {len(rows)} rows")


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    as_of, out_dir = sys.argv[1], sys.argv[2]
    day = dt.date.fromisoformat(as_of)
    os.makedirs(out_dir, exist_ok=True)

    save(out_dir, f"rr_{as_of}.json", report("rent_roll_itemized", {"as_of_to": as_of}))
    for month in range(1, day.month + 1):
        first = dt.date(day.year, month, 1).isoformat()
        save(out_dir, f"rr_{first}.json", report("rent_roll_itemized", {"as_of_to": first}))
    save(out_dir, "tenant_directory.json",
         report("tenant_directory", {"tenant_statuses": ["0", "1", "2", "3", "4"], "property_visibility": "all"}))
    save(out_dir, "aged_receivables.json",
         report("aged_receivables_detail", {"occurred_on_to": as_of, "tenant_statuses": ["0", "1", "2", "3", "4"],
                                            "property_visibility": "all"}))
    save(out_dir, "work_orders.json",
         report("work_order", {"work_order_statuses": ALL_WORK_ORDER_STATUSES, "status_date": "0",
                               "status_date_range_from": "2020-01-01", "status_date_range_to": as_of,
                               "property_visibility": "all"}))


if __name__ == "__main__":
    main()
