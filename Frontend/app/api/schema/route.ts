import { NextResponse } from "next/server";
import { getSchemaRows } from "../../../lib/querybuilder/db";
import { SAMPLE_SCHEMA_ROWS } from "../../../lib/querybuilder/sampleSchema";
import { categoryOf } from "../../../lib/querybuilder/schema";
import { getIdentity } from "../../../lib/identity";

// mssql (tedious) needs the Node runtime, and the schema is read live.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Schema endpoint for the embedded Visual Query Builder. Reads the real MI_
 * tables from the database (credentials from BackEnd_API/local.settings.json or
 * env), shaped as { table, category, column, pk }.
 *
 *   ?dbtype=CORE|PAYROLL   which database (default CORE)
 *   ?tenant=<code>         optional tenant shard
 *   ?refresh=1             bypass cache
 *   ?sample=1              built-in sample schema (no DB needed)
 */
export async function GET(request: Request) {
  const identity = await getIdentity();
  if (!identity) {
    return NextResponse.json(
      { error: "Not authenticated" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { searchParams } = new URL(request.url);
  const dbtype = (searchParams.get("dbtype") || "CORE").toUpperCase();
  // Tenant comes from the logged-in session, not the query string.
  const tenant = identity.tenantCode || searchParams.get("tenant") || "";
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
