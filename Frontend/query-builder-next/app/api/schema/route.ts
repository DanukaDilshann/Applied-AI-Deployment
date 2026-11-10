import { NextResponse } from "next/server";
import { getSchemaRows } from "@/lib/db";
import { SAMPLE_SCHEMA_ROWS } from "@/lib/sampleSchema";
import { categoryOf } from "@/lib/schema";

// mssql (tedious) needs the Node runtime, and the schema is read live.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Schema endpoint. Reads the real MI_ tables from the database (via lib/db.ts,
 * which uses the credentials in local.settings.json / env), shaped as the rows
 * the UI expects: { table, category, column, pk }.
 *
 * Query params:
 *   ?dbtype=CORE|PAYROLL   which database (default CORE)
 *   ?tenant=<code>         optional tenant shard (resolved via ShardsGlobal)
 *   ?refresh=1             bypass the in-memory cache
 *   ?sample=1              return the built-in sample schema (no DB needed)
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const dbtype = (searchParams.get("dbtype") || "CORE").toUpperCase();
  const tenant = searchParams.get("tenant") || "";
  const refresh = ["1", "true", "yes"].includes((searchParams.get("refresh") || "").toLowerCase());
  const sample = ["1", "true", "yes"].includes((searchParams.get("sample") || "").toLowerCase());

  if (sample) {
    const rows = SAMPLE_SCHEMA_ROWS.map((r) => ({
      table: r.table,
      category: categoryOf(r.table ?? ""),
      column: r.column,
      pk: r.pk ? 1 : 0,
    }));
    return NextResponse.json(rows, { headers: { "Cache-Control": "no-store" } });
  }

  try {
    const rows = await getSchemaRows(dbtype, tenant, !refresh);
    return NextResponse.json(rows, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("schema failed:", err);
    return NextResponse.json(
      { error: (err as Error).message || String(err) },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
