// Shared domain types for the SQL Query Builder.

/** A single column: [columnName, flag]. flag is "pk" | "pk-ish" | "". */
export type Col = [string, string];

/** Definition of a draggable source (real table, CTE, or ad-hoc from pasted SQL). */
export interface TableDef {
  cat: string;
  cols: Col[];
  isCte?: boolean;
  isAdhoc?: boolean;
  /** For CTEs: the SELECT body wrapped by `WITH name AS (...)`. */
  body?: string;
}

export type JoinType = "INNER" | "LEFT" | "RIGHT" | "FULL";

export interface Join {
  aTable: string;
  aCol: string;
  bTable: string;
  bCol: string;
  type: JoinType | string;
}

export interface WinDef {
  host: string;
  alias: string;
  expr: string;
}

/** Runtime state of a node placed on the canvas (structure only — position is tracked separately). */
export interface PlacedNode {
  /** Output column names. A window column is stored as `__win__<alias>`. */
  outCols: string[];
  collapsed: boolean;
  isCte?: boolean;
  isAdhoc?: boolean;
}

export interface Point {
  x: number;
  y: number;
}

/** A flat schema row, tolerant of several key spellings coming from the API/SSMS. */
export interface SchemaRow {
  table?: string;
  TableName?: string;
  column?: string;
  ColumnName?: string;
  pk?: number | boolean;
  IsPrimaryKey?: number | boolean;
  category?: string;
}

export interface ParsedSQL {
  tables: string[];
  joins: Join[];
  selects: string[];
  colsByTable: Record<string, string[]>;
}

/* ----------------------------- Conditions (WHERE) ----------------------------- */

export type Combinator = "AND" | "OR";

/** How a rule's right-hand value is interpreted when rendered to SQL. */
export type ValueKind = "value" | "number" | "column" | "param";

export interface Rule {
  id: string;
  kind: "rule";
  /** Left operand, "Table.Column". */
  left: string;
  /** Operator, e.g. "=", "LIKE", "IN", "BETWEEN", "IS NULL". */
  op: string;
  valueKind: ValueKind;
  /** Primary value (literal, number, column ref, @param, or comma list for IN). */
  value: string;
  /** Upper bound for BETWEEN. */
  value2?: string;
}

export interface Group {
  id: string;
  kind: "group";
  combinator: Combinator;
  children: Condition[];
}

export type Condition = Group | Rule;
