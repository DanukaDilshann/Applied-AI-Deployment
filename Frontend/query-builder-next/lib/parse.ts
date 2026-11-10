import type { JoinType, ParsedSQL } from "./types";

/**
 * Parse a SQL query into tables, joins, selected columns, and every column
 * referenced per table. Tolerant of schema prefixes, [brackets], and aliases.
 * Returns null if no FROM clause is found.
 */
export function parseSQL(sql: string): ParsedSQL | null {
  // strip block/line comments, collapse whitespace, drop ; so the regexes
  // below see one clean line of SQL.
  const clean = sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, " ")
    .replace(/\s+/g, " ")
    .replace(/;/g, " ")
    .trim();

  const res: {
    tables: string[];
    joins: ParsedSQL["joins"];
    selects: string[];
    colsByTable: Record<string, Set<string>>;
  } = { tables: [], joins: [], selects: [], colsByTable: {} };

  const strip = (s: string) => s.replace(/[\[\]]/g, "").trim();
  // dbo.MI_X / [dbo].[MI_X] -> MI_X
  const base = (q: string) => {
    const p = strip(q).split(".");
    return p[p.length - 1];
  };

  const alias: Record<string, string> = {}; // alias OR table name (lower) -> real table
  const order: string[] = []; // tables in first-seen order
  const resolve = (a: string) => alias[strip(a).toLowerCase()] || strip(a);

  // FROM <table> [alias] and every JOIN <table> [alias]. Handles schema
  // prefixes, [brackets], and optional "AS". Alias must not be a SQL keyword.
  const KW = "ON|INNER|LEFT|RIGHT|FULL|OUTER|CROSS|JOIN|WHERE|GROUP|ORDER|HAVING|UNION|SELECT|AND|OR";
  const qi = "(?:\\[?\\w+\\]?\\.)?\\[?\\w+\\]?";
  const srcRe = new RegExp(
    "\\b(?:FROM|(?:(?:INNER|LEFT|RIGHT|FULL|CROSS)\\s+)?(?:OUTER\\s+)?JOIN)\\s+(" +
      qi +
      ")" +
      "(?:\\s+(?:AS\\s+)?(?!(?:" +
      KW +
      ")\\b)(\\w+))?",
    "gi",
  );
  let m: RegExpExecArray | null;
  while ((m = srcRe.exec(clean))) {
    const tbl = base(m[1]);
    const al = m[2] ? strip(m[2]) : tbl;
    if (!order.includes(tbl)) order.push(tbl);
    alias[al.toLowerCase()] = tbl;
    alias[tbl.toLowerCase()] = tbl; // allow references by full table name too
  }
  if (!order.length) return null;
  res.tables = order;

  // join types, in document order, so each ON can inherit the JOIN before it
  const joinKW: { idx: number; type: string }[] = [];
  const typeRe = /\b((?:INNER|LEFT|RIGHT|FULL|CROSS)\s+)?(?:OUTER\s+)?JOIN\b/gi;
  let tm: RegExpExecArray | null;
  while ((tm = typeRe.exec(clean))) {
    joinKW.push({ idx: tm.index, type: (tm[1] || "INNER").trim().toUpperCase() });
  }

  // ON a.col = b.col  (aliases resolved back to real table names)
  const onRe = /\bON\s+(\[?\w+\]?)\.(\[?\w+\]?)\s*=\s*(\[?\w+\]?)\.(\[?\w+\]?)/gi;
  let o: RegExpExecArray | null;
  while ((o = onRe.exec(clean))) {
    let ty = "INNER";
    for (const jk of joinKW) {
      if (jk.idx < o.index) ty = jk.type;
      else break;
    }
    res.joins.push({
      aTable: resolve(o[1]),
      aCol: strip(o[2]),
      bTable: resolve(o[3]),
      bCol: strip(o[4]),
      type: ty as JoinType,
    });
  }

  // SELECT list columns -> mark as output (alias.col resolved to real table)
  const sm = clean.match(/\bSELECT\b(.*?)\bFROM\b/i);
  if (sm) {
    (sm[1].match(/(\[?\w+\]?)\.(\[?\w+\]?)/g) || []).forEach((ref) => {
      const p = ref.split(".");
      res.selects.push(resolve(p[0]) + "." + strip(p[1]));
    });
  }

  // every alias.column reference anywhere (used to build columns for unknown
  // tables). Only count refs whose prefix is a known alias/table.
  (clean.match(/(\[?\w+\]?)\.(\[?\w+\]?)/g) || []).forEach((ref) => {
    const p = ref.split(".");
    if (p.length !== 2) return;
    if (!(strip(p[0]).toLowerCase() in alias)) return;
    const c = strip(p[1]);
    if (/^\d/.test(c) || c === "*") return;
    const t = resolve(p[0]);
    (res.colsByTable[t] = res.colsByTable[t] || new Set<string>()).add(c);
  });

  const colsByTable: Record<string, string[]> = {};
  Object.entries(res.colsByTable).forEach(([t, set]) => (colsByTable[t] = [...set]));

  return { tables: res.tables, joins: res.joins, selects: res.selects, colsByTable };
}
