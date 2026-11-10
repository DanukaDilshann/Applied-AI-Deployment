import type { Join, PlacedNode, TableDef, WinDef } from "./types";

export interface GenArgs {
  placed: Record<string, PlacedNode>;
  joins: Join[];
  windows: WinDef[];
  ctes: Record<string, TableDef>;
  /** WHERE body (without the leading "WHERE"); optional. */
  where?: string;
}

/** Build the SELECT ... FROM ... JOIN ... body from the current canvas state. */
export function selectSQL({ placed, joins, windows, where }: GenArgs): string {
  const tabs = Object.keys(placed);
  if (!tabs.length) return "";

  const sel: string[] = [];
  tabs.forEach((t) =>
    placed[t].outCols.forEach((c) => {
      if (c.startsWith("__win__")) {
        const w = windows.find((w) => "__win__" + w.alias === c);
        if (w) sel.push(`${w.expr} AS ${w.alias}`);
      } else {
        sel.push(`${t}.${c}`);
      }
    }),
  );

  const selSQL = sel.length ? sel.join(",\n       ") : `${tabs[0]}.*`;
  const inTree = new Set<string>([tabs[0]]);
  let sql = `SELECT ${selSQL}\nFROM ${tabs[0]}`;

  const used = new Array(joins.length).fill(false);
  let progress = true;
  let guard = 0;
  while (progress && guard++ < 200) {
    progress = false;
    for (let i = 0; i < joins.length; i++) {
      if (used[i]) continue;
      const j = joins[i];
      const aIn = inTree.has(j.aTable);
      const bIn = inTree.has(j.bTable);
      // Bring in a new table only when exactly one endpoint is already in the tree.
      if (aIn !== bIn) {
        const nt = aIn ? j.bTable : j.aTable;
        // Collect EVERY join connecting this new table to an already-joined one,
        // so a composite key (multiple columns) becomes ONE join with ANDed ON —
        // never the same table listed twice.
        const conds: string[] = [];
        const seen = new Set<string>();
        for (let k = 0; k < joins.length; k++) {
          if (used[k]) continue;
          const jk = joins[k];
          const touchesNt = jk.aTable === nt || jk.bTable === nt;
          if (!touchesNt) continue;
          const other = jk.aTable === nt ? jk.bTable : jk.aTable;
          if (other !== nt && inTree.has(other)) {
            const cond = `${jk.aTable}.${jk.aCol} = ${jk.bTable}.${jk.bCol}`;
            if (!seen.has(cond)) {
              seen.add(cond);
              conds.push(cond);
            }
            used[k] = true;
          }
        }
        const jt = j.type === "INNER" ? "INNER JOIN" : j.type + " OUTER JOIN";
        sql += `\n${jt} ${nt} ON ${conds.join(" AND ")}`;
        inTree.add(nt);
        progress = true;
        break;
      }
    }
  }

  // Any remaining join whose BOTH endpoints are already joined (e.g. a cycle)
  // becomes a WHERE predicate instead of a duplicate JOIN of the same table.
  const extraConds: string[] = [];
  const seenExtra = new Set<string>();
  for (let i = 0; i < joins.length; i++) {
    if (used[i]) continue;
    const j = joins[i];
    if (inTree.has(j.aTable) && inTree.has(j.bTable)) {
      const cond = `${j.aTable}.${j.aCol} = ${j.bTable}.${j.bCol}`;
      if (!seenExtra.has(cond)) {
        seenExtra.add(cond);
        extraConds.push(cond);
      }
      used[i] = true;
    }
  }

  const whereParts: string[] = [];
  if (extraConds.length) whereParts.push(extraConds.join("\n  AND "));
  if (where && where.trim()) whereParts.push(where.trim());
  if (whereParts.length) sql += `\nWHERE ${whereParts.join("\n  AND ")}`;

  tabs.filter((t) => !inTree.has(t)).forEach((t) => (sql += `\n-- ${t} not yet joined`));
  return sql;
}

/** Wrap the SELECT body with any defined CTEs and terminate with a semicolon. */
export function fullSQL(args: GenArgs): string {
  const body = selectSQL(args);
  if (!body) return "";
  const { ctes } = args;
  if (!Object.keys(ctes).length) return body + ";";
  const withBlock = Object.entries(ctes)
    .map(([n, d]) => `${n} AS (\n  ${(d.body || "SELECT 1").replace(/\n/g, "\n  ")}\n)`)
    .join(",\n");
  return `WITH ${withBlock}\n${body};`;
}
