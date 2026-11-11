// Types mirror the sketch structure produced by rdl_engine.parse_to_sketch.

// Per-cell visual style the user sets in the Map step's style toolbar. Every
// field is optional: when unset, the backend falls back to its built-in
// defaults (Arial/Courier New, auto Left/Right alignment, no fill). The whole
// object rides along inside the sketch, so it reaches generate_rdl untouched.
export interface CellStyle {
  fontFamily?: string; // e.g. "Arial", "Times New Roman"
  fontSize?: string; // e.g. "9pt", "11pt"
  bold?: boolean;
  color?: string; // text color, hex like "#1a1a1a"
  backgroundColor?: string; // fill color, hex or "" for none
  align?: "Left" | "Center" | "Right";
}

export interface Cell {
  value: string | number | null;
  colspan: number;
  rowspan: number;
  covered: boolean;
  isNum: boolean;
  style?: CellStyle;
}

// Choices surfaced in the style toolbar.
export const FONT_FAMILIES = [
  "Arial",
  "Calibri",
  "Segoe UI",
  "Tahoma",
  "Verdana",
  "Times New Roman",
  "Georgia",
  "Courier New",
];

export const FONT_SIZES = ["7pt", "8pt", "9pt", "10pt", "11pt", "12pt", "14pt", "16pt"];

// Fill/text swatches. "" means "no fill" (transparent).
export const FILL_COLORS = [
  "",
  "#ffffff",
  "#f3f4f6",
  "#fde68a",
  "#fca5a5",
  "#86efac",
  "#93c5fd",
  "#c4b5fd",
  "#fdba74",
  "#1f2937",
];

export const TEXT_COLORS = [
  "#111827",
  "#374151",
  "#6b7280",
  "#b91c1c",
  "#15803d",
  "#1d4ed8",
  "#7c3aed",
  "#b45309",
  "#ffffff",
];

export interface Sketch {
  name: string;
  nrows: number;
  ncols: number;
  grid: Cell[][];
  colWidths: number[];
  headerRows: number;
  dataHeaderRow: number;
  dataColumns: string[];
  baseName: string;
}

// bindings: { "row_col": "FieldName" }, e.g. { "6_1": "employeecode" }
export type Bindings = Record<string, string>;

// Matrix (crosstab) configuration. Column indices reference sketch columns.
// The user ticks "Convert to matrix", then clicks column headers in the sketch
// to assign the three roles. Each value is a sketch COLUMN INDEX — the backend
// resolves each index to its SQL field.
export type MatrixRole = "row" | "col" | "data";

export interface MatrixConfig {
  enabled: boolean;
  rowGroupCol: number | null;
  colGroupCol: number | null;
  dataCol: number | null;
}

export const emptyMatrix = (): MatrixConfig => ({
  enabled: false,
  rowGroupCol: null,
  colGroupCol: null,
  dataCol: null,
});

// ---------------------------------------------------------------------------
// Excel/PDF grouping + sorting (data exports). A report can be grouped by
// several fields in order, and sorted by several fields each ascending or
// descending. `OutputMode` chooses how groups are rendered.
// ---------------------------------------------------------------------------
export type SortDir = "asc" | "desc";
export interface SortField {
  field: string;
  dir: SortDir;
}
// nested   -> a header + subtotal at every group level + a grand total
// combined -> one header + subtotal per unique combination of the group fields
// bursting -> one sheet (Excel) / page (PDF) per combination
export type OutputMode = "nested" | "combined" | "bursting";

// ---------------------------------------------------------------------------
// Dynamic (parameterized) reports. When the SQL contains @parameters, each one
// becomes a ReportParam. The RDL generator emits a <ReportParameter> (so SSRS
// prompts the viewer at run time) plus a <QueryParameter> binding. No params
// = a static report, unchanged.
// ---------------------------------------------------------------------------
export type ReportParamType = "Text" | "Number" | "Date" | "Boolean";
export interface ReportParam {
  /** Parameter name WITHOUT the leading "@" (e.g. "FromDate"). */
  name: string;
  type: ReportParamType;
  /** Label shown in the report's parameter prompt. */
  prompt: string;
  /** Optional default value (blank = none). */
  defaultValue: string;
  /** Allow the viewer to leave it blank / null. */
  nullable: boolean;
}

// ---------------------------------------------------------------------------
// Header / footer text boxes — free-floating labels sketched above/below the
// table (e.g. report title, "Page X of Y"). Positioned by drag, by the L/C/R
// alignment buttons, or snapped to a table column boundary.
// ---------------------------------------------------------------------------
export type HFAlign = "left" | "center" | "right";

export interface HeaderFooterBox {
  id: string;
  text: string;
  x: number; // left offset in px within the header/footer strip
  align: HFAlign | null; // last alignment action applied (for the pressed-button state)
  col: number | null; // sketch column index this box is snapped to, else null
}

export interface Connection {
  dbType: "CORE" | "PAYROLL";
  tenantCode: string;
  userId: string;
}

export interface BuildResponse {
  ok: boolean;
  sketch?: Sketch;
  fields?: string[];
  sql?: string;
  fileName?: string;
  error?: string;
  errorType?: string;
  details?: string;
}

export interface GenerateResponse {
  ok: boolean;
  /** Short-lived SAS URL the browser downloads the .rdl from. */
  fileUrl?: string;
  fileName?: string;
  error?: string;
  errorType?: string;
}

export interface ExcelResponse {
  ok: boolean;
  /** Short-lived SAS URL the browser downloads the .xlsx from. */
  fileUrl?: string;
  fileName?: string;
  rowCount?: number;
  error?: string;
  errorType?: string;
  details?: string;
}

// Live data preview (PreviewData): the query's result rows as JSON so the UI
// can show a table before downloading. `rows` are in `columns` order.
export type PreviewCell = string | number | boolean | null;
export interface PreviewResponse {
  ok: boolean;
  columns?: { name: string; type?: string }[];
  rows?: PreviewCell[][];
  /** Total rows the query returned (may exceed rows.length when truncated). */
  rowCount?: number;
  truncated?: boolean;
  error?: string;
  errorType?: string;
}

export const cellKey = (r: number, c: number) => `${r}_${c}`;
