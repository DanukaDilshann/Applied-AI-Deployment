import type { SchemaRow, TableDef } from "./types";

// Categories shown first in the sidebar. The rest load via the "Add category…"
// dropdown. (Empty = show every category.)
export const PRIMARY_CATS = ["ONTIME", "EMPLOYER", "EPRF","DYN","TRN"];

// Stable palette, assigned to categories in first-seen order.
export const PALETTE = [
  "#e0a243", "#4a9eff", "#3ad29f", "#b48ce8", "#d98cae",
  "#5fb3d4", "#c7a15a", "#7ec98f", "#e07a7a", "#9a8cf0",
  "#58c0a8", "#d4a04a", "#8ab4f8", "#c98cc9", "#6fcf97",
];

/**
 * Category = segment after "MI_" up to the next "_", upper-cased.
 * MI_Admin_TemplatePage -> ADMIN ; MI_AI_ChatHeader -> AI ; MI_ALY_... -> ALY
 */
export function categoryOf(tableName: string): string {
  const m = tableName.match(/^MI_([^_]+)/i);
  return m ? m[1].toUpperCase() : "OTHER";
}

/**
 * Build the SCHEMA object from flat rows {table,column,pk}. Also returns a
 * category -> color map, assigned deterministically by first appearance.
 */
export function buildSchemaFromRows(rows: SchemaRow[]): {
  schema: Record<string, TableDef>;
  catColors: Record<string, string>;
} {
  const schema: Record<string, TableDef> = {};
  const catColors: Record<string, string> = {};

  const colorFor = (cat: string) => {
    if (!catColors[cat]) {
      catColors[cat] = PALETTE[Object.keys(catColors).length % PALETTE.length];
    }
    return catColors[cat];
  };

  rows.forEach((r) => {
    const table = r.table ?? r.TableName ?? "";
    const column = r.column ?? r.ColumnName ?? "";
    if (!table || !column) return;
    const pk = r.pk || r.IsPrimaryKey ? "pk" : "";
    const cat = categoryOf(table);
    colorFor(cat);
    if (!schema[table]) schema[table] = { cat, cols: [] };
    schema[table].cols.push([column, pk]);
  });

  return { schema, catColors };
}

/** Resolve the display color for any source definition. */
export function colorOf(def: TableDef, catColors: Record<string, string>): string {
  if (def.isCte) return "#b48ce8";
  if (def.isAdhoc) return "#d98cae";
  return catColors[def.cat] ?? "#8b97a7";
}
