import { NextResponse } from "next/server";
import { getIdentity } from "../../../lib/identity";
import { readCatalog } from "../../../lib/querybuilder/relationshipsStore";

// Reads a JSON file from disk — needs the Node runtime.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Returns the learned relationship catalog used by the Query Builder to suggest
 * joins when two tables are dropped. Any authenticated user may read it. No DB.
 */
export async function GET() {
  const identity = await getIdentity();
  if (!identity) {
    return NextResponse.json(
      { error: "Not authenticated" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }
  return NextResponse.json(readCatalog(), { headers: { "Cache-Control": "no-store" } });
}
