import { NextRequest, NextResponse } from "next/server";
import { fetchReport } from "@/lib/appfolio";

// Open work orders from AppFolio.
//
//   /api/work-orders                    -> CSV of open work orders
//   /api/work-orders?property=Mission   -> one property
//   /api/work-orders?status=all         -> every work order, including closed
//   /api/work-orders?format=debug       -> report used, columns, status counts
//
// "Open" means any status other than completed or canceled. The report name is
// not in AppFolio's public docs, so the likely names are tried in order; only a
// 404 (no such report) moves on to the next.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const REPORT_CANDIDATES = ["work_order", "work_orders", "work_order_detail"];
const CLOSED = /complet|cancel/i;

type Row = Record<string, unknown>;

function statusOf(r: Row): string {
  return String(r["status"] ?? r["work_order_status"] ?? "").trim();
}

function cell(value: unknown): string {
  const s = value == null ? "" : String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(rows: Row[]): string {
  if (rows.length === 0) return "";
  const cols = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  const lines = [cols.map(cell).join(",")];
  for (const r of rows) lines.push(cols.map((c) => cell(r[c])).join(","));
  return lines.join("\n");
}

export async function GET(req: NextRequest) {
  const property = req.nextUrl.searchParams.get("property") ?? "";
  const statusMode = req.nextUrl.searchParams.get("status") ?? "open";
  const format = req.nextUrl.searchParams.get("format") ?? "csv";

  const attempts: { report: string; result: string }[] = [];
  let rows: Row[] | null = null;
  let used: string | null = null;

  for (const report of REPORT_CANDIDATES) {
    try {
      rows = await fetchReport(report, {});
      used = report;
      attempts.push({ report, result: `ok — ${rows.length} rows` });
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      attempts.push({ report, result: msg.slice(0, 160) });
      if (!/\b404\b/.test(msg)) break; // auth or rate-limit errors repeat for every name
      await new Promise((r) => setTimeout(r, 2500));
    }
  }

  if (!rows || !used) {
    return NextResponse.json(
      { error: "No work order report answered on this AppFolio account.", attempts },
      { status: 502 }
    );
  }

  const statusCounts: Record<string, number> = {};
  for (const r of rows) {
    const s = statusOf(r) || "(blank)";
    statusCounts[s] = (statusCounts[s] ?? 0) + 1;
  }

  let selected = statusMode === "all" ? rows : rows.filter((r) => !CLOSED.test(statusOf(r)));
  if (property) {
    const p = property.toLowerCase();
    selected = selected.filter((r) =>
      String(r["property_name"] ?? r["property"] ?? "").toLowerCase().includes(p)
    );
  }

  if (format === "debug" || format === "json") {
    return NextResponse.json({
      report: used,
      attempts,
      total_rows: rows.length,
      status_counts: statusCounts,
      selected_rows: selected.length,
      filters: { status: statusMode, property: property || null },
      columns: rows.length > 0 ? Object.keys(rows[0]) : [],
      rows: format === "debug" ? selected.slice(0, 3) : selected,
    });
  }

  const stamp = new Date().toISOString().slice(0, 10);
  const label = statusMode === "all" ? "all" : "open";
  return new Response("﻿" + toCsv(selected), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="work-orders-${label}-${stamp}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
