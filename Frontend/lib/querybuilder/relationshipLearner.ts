/**
 * Relationship learner — extracts table relationships from existing SQL text.
 *
 * IMPORTANT: this module NEVER connects to or executes anything against the
 * database. It is pure static text analysis of SQL that a developer pastes or
 * uploads on the hidden /dev/relationships page. From the JOIN clauses it finds,
 * it builds a catalog of "table A column links to table B column" edges, each
 * with an occurrence count and a confidence score. The Query Builder reads that
 * catalog to suggest a join when two tables are dropped on the canvas.
 *
 * Two kinds of joins are recognised:
 *   1. ANSI joins:   FROM a JOIN b ON a.x = b.y
 *   2. Old-style:    FROM a, b WHERE a.x = b.y
 */

export type JoinKind = "INNER" | "LEFT" | "RIGHT" | "FULL" | "CROSS";

/** One learned relationship between two tables, direction-normalised. */
export interface RelationshipEdge {
  leftTable: string;
  leftColumn: string;
  rightTable: string;
  rightColumn: string;
  joinType: JoinKind;
  /** How many distinct queries this edge appeared in. */
  occurrences: number;
  /** 0..1 — derived from occurrences; higher = more trustworthy. */
  confidence: number;
  /** Where it came from, e.g. ["sql"]. */
  sources: string[];
}

export interface RelationshipCatalog {
  version: 1;
  generatedAt: string;
  /** Number of queries learned from (cumulative). */
  queryCount: number;
  edges: RelationshipEdge[];
}

export const EMPTY_CATALOG: RelationshipCatalog = {
  version: 1,
  generatedAt: new Date(0).toISOString(),
  queryCount: 0,
  edges: [],
};

/** A single raw link found in one query, before aggregation. */
interface RawEdge {
  leftTable: string;
  leftColumn: string;
  rightTable: string;
  rightColumn: string;
  joinType: JoinKind;
}

// Clause keywords that terminate a FROM / JOIN / ON region.
const CLAUSE_STOP =
  "(?:\\bINNER\\b|\\bLEFT\\b|\\bRIGHT\\b|\\bFULL\\b|\\bCROSS\\b|\\bOUTER\\b|\\bJOIN\\b|\\bWHERE\\b|\\bGROUP\\b|\\bORDER\\b|\\bHAVING\\b|\\bUNION\\b|\\bEXCEPT\\b|\\bINTERSECT\\b|\\bOPTION\\b|\\bFOR\\b|\\)|;|$)";

// Words that can never be a table alias (would be mis-captured otherwise).
const NOT_ALIAS = new Set([
  "on", "where", "inner", "left", "right", "full", "cross", "outer", "join",
  "group", "order", "having", "union", "except", "intersect", "with", "and",
  "or", "as", "select", "from", "option", "for", "pivot", "unpivot", "apply",
]);

/** Strip comments and string/char literals so they can't confuse the scanner. */
function sanitize(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ") // block comments
    .replace(/--[^\n]*/g, " ") // line comments
    .replace(/'(?:[^']|'')*'/g, "''") // string literals -> empty
    .replace(/\[([^\]]+)\]/g, "$1"); // [bracketed] -> bracketed
}

/** Normalise a table reference to its bare name (drop schema/db prefix). */
function cleanTable(raw: string): string {
  const parts = raw.replace(/[[\]`"]/g, "").split(".");
  return parts[parts.length - 1].trim();
}

function cleanCol(raw: string): string {
  return raw.replace(/[[\]`"]/g, "").trim();
}

function flipType(t: JoinKind): JoinKind {
  if (t === "LEFT") return "RIGHT";
  if (t === "RIGHT") return "LEFT";
  return t;
}

/**
 * Parse one SQL string into raw relationship edges. Resolves aliases to real
 * table names. Never executes anything.
 */
export function extractEdgesFromSql(sqlRaw: string): RawEdge[] {
  const sql = sanitize(sqlRaw);
  const edges: RawEdge[] = [];

  // alias (lowercased) -> real table name, plus every table keyed by itself.
  const alias: Record<string, string> = {};
  const registerSource = (tableRef: string, aliasRef?: string) => {
    const table = cleanTable(tableRef);
    if (!table || /^\d/.test(table)) return;
    alias[table.toLowerCase()] = table;
    if (aliasRef && !NOT_ALIAS.has(aliasRef.toLowerCase())) {
      alias[cleanCol(aliasRef).toLowerCase()] = table;
    }
  };

  // --- 1. Collect table sources ---
  // Matches one "table [AS] alias" at the start of a comma-separated item.
  const itemRe = /^\s*([A-Za-z_][\w.$]*)(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?/i;

  // (a) FROM clause — may list several tables (old-style joins). Only parse the
  //     region between FROM and the first JOIN / major clause, so commas in the
  //     SELECT list are never mistaken for table sources.
  const fromRe = new RegExp(
    `\\bFROM\\s+([\\s\\S]*?)(?:\\bINNER\\b|\\bLEFT\\b|\\bRIGHT\\b|\\bFULL\\b|\\bCROSS\\b|\\bJOIN\\b|\\bWHERE\\b|\\bGROUP\\b|\\bORDER\\b|\\bHAVING\\b|\\bUNION\\b|\\bEXCEPT\\b|\\bINTERSECT\\b|;|$)`,
    "gi",
  );
  let m: RegExpExecArray | null;
  while ((m = fromRe.exec(sql)) !== null) {
    for (const item of m[1].split(",")) {
      const im = itemRe.exec(item);
      if (im && !NOT_ALIAS.has(im[1].toLowerCase())) registerSource(im[1], im[2]);
    }
  }

  // (b) Every JOIN introduces exactly one table source.
  const joinSrcRe = /\bJOIN\s+([A-Za-z_][\w.$]*)(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?/gi;
  while ((m = joinSrcRe.exec(sql)) !== null) {
    if (!NOT_ALIAS.has(m[1].toLowerCase())) registerSource(m[1], m[2]);
  }

  const resolve = (prefix: string): string | null => {
    const key = cleanCol(prefix).toLowerCase();
    return alias[key] ?? null;
  };

  const pushEq = (
    lPrefix: string,
    lCol: string,
    rPrefix: string,
    rCol: string,
    joinType: JoinKind,
  ) => {
    const lt = resolve(lPrefix);
    const rt = resolve(rPrefix);
    if (!lt || !rt || lt.toLowerCase() === rt.toLowerCase()) return;
    edges.push({
      leftTable: lt,
      leftColumn: cleanCol(lCol),
      rightTable: rt,
      rightColumn: cleanCol(rCol),
      joinType,
    });
  };

  // Matches an equality between two qualified columns: a.col = b.col
  const eqRe = /([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)/g;

  // --- 2. ANSI joins: capture the join type + its ON region ---
  const joinRe = new RegExp(
    `\\b(INNER|LEFT|RIGHT|FULL|CROSS)?\\s*(?:OUTER\\s+)?JOIN\\s+[A-Za-z_][\\w.$]*(?:\\s+(?:AS\\s+)?[A-Za-z_]\\w*)?\\s+ON\\s+([\\s\\S]*?)${CLAUSE_STOP}`,
    "gi",
  );
  while ((m = joinRe.exec(sql)) !== null) {
    const kw = (m[1] || "INNER").toUpperCase() as JoinKind;
    const onRegion = m[2] || "";
    let e: RegExpExecArray | null;
    eqRe.lastIndex = 0;
    while ((e = eqRe.exec(onRegion)) !== null) {
      pushEq(e[1], e[2], e[3], e[4], kw);
    }
  }

  // --- 3. Old-style joins: equalities in the WHERE clause ---
  const whereMatch = sql.match(
    new RegExp(`\\bWHERE\\s+([\\s\\S]*?)${CLAUSE_STOP.replace("\\bWHERE\\b|", "")}`, "i"),
  );
  if (whereMatch) {
    let e: RegExpExecArray | null;
    eqRe.lastIndex = 0;
    while ((e = eqRe.exec(whereMatch[1])) !== null) {
      pushEq(e[1], e[2], e[3], e[4], "INNER");
    }
  }

  return edges;
}

/** Canonical key so (A.x, B.y) and (B.y, A.x) collapse to one edge. */
function edgeKey(e: RawEdge): { key: string; normalized: RawEdge } {
  const a = `${e.leftTable}.${e.leftColumn}`.toLowerCase();
  const b = `${e.rightTable}.${e.rightColumn}`.toLowerCase();
  if (a <= b) {
    return { key: `${a}|${b}`, normalized: e };
  }
  return {
    key: `${b}|${a}`,
    normalized: {
      leftTable: e.rightTable,
      leftColumn: e.rightColumn,
      rightTable: e.leftTable,
      rightColumn: e.leftColumn,
      joinType: flipType(e.joinType),
    },
  };
}

function confidenceFor(occurrences: number): number {
  // 1x -> ~0.52, 5x -> ~0.71, 20x -> ~0.93, capped at 0.97.
  return Math.min(0.97, 0.4 + 0.12 * Math.log2(occurrences + 1));
}

/**
 * Learn a catalog from a batch of queries, optionally merging into an existing
 * catalog so uploads are cumulative. Pure — no I/O, no DB.
 */
export function learnFromQueries(
  queries: string[],
  existing: RelationshipCatalog = EMPTY_CATALOG,
): RelationshipCatalog {
  // Rebuild an aggregation map seeded from the existing catalog.
  interface Agg {
    normalized: RawEdge;
    occurrences: number;
    typeCounts: Record<string, number>;
    sources: Set<string>;
  }
  const map = new Map<string, Agg>();

  for (const e of existing.edges) {
    const { key, normalized } = edgeKey(e);
    map.set(key, {
      normalized,
      occurrences: e.occurrences,
      typeCounts: { [e.joinType]: e.occurrences },
      sources: new Set(e.sources),
    });
  }

  let learned = 0;
  for (const q of queries) {
    if (!q || !q.trim()) continue;
    learned++;
    const raw = extractEdgesFromSql(q);
    // Dedupe within a single query so one query counts as one occurrence.
    const seen = new Map<string, RawEdge>();
    for (const e of raw) {
      const { key, normalized } = edgeKey(e);
      if (!seen.has(key)) seen.set(key, normalized);
    }
    for (const [key, normalized] of seen) {
      const agg = map.get(key);
      if (agg) {
        agg.occurrences += 1;
        agg.typeCounts[normalized.joinType] =
          (agg.typeCounts[normalized.joinType] || 0) + 1;
        agg.sources.add("sql");
      } else {
        map.set(key, {
          normalized,
          occurrences: 1,
          typeCounts: { [normalized.joinType]: 1 },
          sources: new Set(["sql"]),
        });
      }
    }
  }

  const edges: RelationshipEdge[] = [...map.values()]
    .map((a) => {
      // Dominant join type wins.
      const joinType = (Object.entries(a.typeCounts).sort(
        (x, y) => y[1] - x[1],
      )[0]?.[0] || "INNER") as JoinKind;
      return {
        leftTable: a.normalized.leftTable,
        leftColumn: a.normalized.leftColumn,
        rightTable: a.normalized.rightTable,
        rightColumn: a.normalized.rightColumn,
        joinType,
        occurrences: a.occurrences,
        confidence: confidenceFor(a.occurrences),
        sources: [...a.sources],
      };
    })
    .sort((x, y) => y.occurrences - x.occurrences);

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    queryCount: existing.queryCount + learned,
    edges,
  };
}

/**
 * Suggest joins between two tables, best first. Columns are oriented so the
 * returned edge's left side matches `tableA`.
 */
export function suggestJoins(
  catalog: RelationshipCatalog,
  tableA: string,
  tableB: string,
): RelationshipEdge[] {
  const a = cleanTable(tableA).toLowerCase();
  const b = cleanTable(tableB).toLowerCase();
  const out: RelationshipEdge[] = [];
  for (const e of catalog.edges) {
    const lt = e.leftTable.toLowerCase();
    const rt = e.rightTable.toLowerCase();
    if (lt === a && rt === b) {
      out.push(e);
    } else if (lt === b && rt === a) {
      out.push({
        ...e,
        leftTable: e.rightTable,
        leftColumn: e.rightColumn,
        rightTable: e.leftTable,
        rightColumn: e.leftColumn,
        joinType: flipType(e.joinType),
      });
    }
  }
  return out.sort((x, y) => y.confidence - x.confidence);
}

/**
 * Given a table just dropped and the tables already on the canvas, return the
 * single best suggested edge against each existing table (if any).
 */
export function suggestForNewTable(
  catalog: RelationshipCatalog,
  newTable: string,
  existingTables: string[],
): RelationshipEdge[] {
  const out: RelationshipEdge[] = [];
  for (const t of existingTables) {
    if (cleanTable(t).toLowerCase() === cleanTable(newTable).toLowerCase()) continue;
    const best = suggestJoins(catalog, newTable, t)[0];
    if (best) out.push(best);
  }
  return out.sort((x, y) => y.confidence - x.confidence);
}
