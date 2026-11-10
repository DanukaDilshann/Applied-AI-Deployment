import { NextResponse } from "next/server";
import { isDeveloper } from "../../../../lib/devAccess";
import {
  EMPTY_CATALOG,
  learnFromQueries,
  type RelationshipCatalog,
} from "../../../../lib/querybuilder/relationshipLearner";
import { readCatalog, writeCatalog } from "../../../../lib/querybuilder/relationshipsStore";

// Pure text parsing + a file write — Node runtime. NEVER touches the database.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

/**
 * Developer-only. Accepts a batch of existing SQL queries, extracts the join
 * relationships from their text (no DB execution of any kind), and merges them
 * into — or replaces — the stored catalog.
 *
 * Body: {
 *   queries: string[]      // raw SQL strings (one per query)
 *   replace?: boolean      // true = start fresh; false/absent = merge (cumulative)
 *   save?: boolean         // false = preview only (don't write the file)
 * }
 */
export async function POST(request: Request) {
  if (!(await isDeveloper())) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: noStore });
  }

  let body: { queries?: unknown; replace?: unknown; save?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400, headers: noStore });
  }

  const queries = Array.isArray(body.queries)
    ? body.queries.filter((q): q is string => typeof q === "string")
    : [];
  if (queries.length === 0) {
    return NextResponse.json(
      { error: "Provide a non-empty 'queries' array of SQL strings." },
      { status: 400, headers: noStore },
    );
  }

  const replace = body.replace === true;
  const save = body.save !== false; // default: save

  const base: RelationshipCatalog = replace ? EMPTY_CATALOG : readCatalog();
  const catalog = learnFromQueries(queries, base);

  let saved = false;
  let saveError: string | null = null;
  if (save) {
    try {
      writeCatalog(catalog);
      saved = true;
    } catch (err) {
      // Read-only filesystem (e.g. prod serverless): report it so the UI can
      // offer "download JSON and commit to the repo" instead.
      saveError = (err as Error).message || String(err);
    }
  }

  return NextResponse.json(
    {
      catalog,
      stats: {
        queriesLearned: queries.length,
        totalQueries: catalog.queryCount,
        edgeCount: catalog.edges.length,
        saved,
        saveError,
      },
    },
    { headers: noStore },
  );
}
