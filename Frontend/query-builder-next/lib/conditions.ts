import type { Condition, Group, Rule, ValueKind } from "./types";

// Operator catalog + how each one treats its right-hand side.
export const OPERATORS = [
  "=", "<>", ">", ">=", "<", "<=",
  "LIKE", "NOT LIKE",
  "IN", "NOT IN",
  "BETWEEN",
  "IS NULL", "IS NOT NULL",
];

const NO_VALUE_OPS = new Set(["IS NULL", "IS NOT NULL"]);
const LIST_OPS = new Set(["IN", "NOT IN"]);
const RANGE_OPS = new Set(["BETWEEN"]);

export const VALUE_KINDS: { value: ValueKind; label: string; title: string }[] = [
  { value: "value", label: "abc", title: "Text literal (quoted)" },
  { value: "number", label: "123", title: "Number (unquoted)" },
  { value: "column", label: "col", title: "Another column" },
  { value: "param", label: "@", title: "Parameter, e.g. @from" },
];

export function opNeedsValue(op: string): boolean {
  return !NO_VALUE_OPS.has(op);
}
export function opIsList(op: string): boolean {
  return LIST_OPS.has(op);
}
export function opIsRange(op: string): boolean {
  return RANGE_OPS.has(op);
}

let _seq = 0;
function uid(prefix: string): string {
  _seq += 1;
  return `${prefix}${_seq}_${Math.random().toString(36).slice(2, 7)}`;
}

export function newRule(left = ""): Rule {
  return { id: uid("r"), kind: "rule", left, op: "=", valueKind: "value", value: "" };
}

export function newGroup(id?: string): Group {
  return { id: id ?? uid("g"), kind: "group", combinator: "AND", children: [] };
}

/* --------------------------- immutable tree helpers --------------------------- */

/** Return a new tree with the node matching `id` passed through `fn`. */
export function updateCondition(node: Condition, id: string, fn: (c: Condition) => Condition): Condition {
  if (node.id === id) return fn(node);
  if (node.kind === "group") {
    return { ...node, children: node.children.map((c) => updateCondition(c, id, fn)) };
  }
  return node;
}

/** Return a new tree with the node matching `id` removed (root is never removed). */
export function removeCondition(root: Group, id: string): Group {
  const prune = (g: Group): Group => ({
    ...g,
    children: g.children
      .filter((c) => c.id !== id)
      .map((c) => (c.kind === "group" ? prune(c) : c)),
  });
  return prune(root);
}

/** Return a new tree with `child` appended to the group matching `groupId`. */
export function addToGroup(root: Group, groupId: string, child: Condition): Group {
  const add = (g: Group): Group => {
    if (g.id === groupId) return { ...g, children: [...g.children, child] };
    return { ...g, children: g.children.map((c) => (c.kind === "group" ? add(c) : c)) };
  };
  return add(root);
}

/* ------------------------------ SQL generation ------------------------------ */

function renderValue(kind: ValueKind, raw: string): string {
  const v = (raw ?? "").trim();
  switch (kind) {
    case "value":
      return `'${v.replace(/'/g, "''")}'`;
    case "number":
      return v === "" ? "0" : v;
    case "column":
      return v;
    case "param":
      return v.startsWith("@") ? v : "@" + v;
    default:
      return v;
  }
}

function ruleSQL(r: Rule): string {
  const left = (r.left || "").trim();
  if (!left) return "";
  const op = r.op;

  if (NO_VALUE_OPS.has(op)) return `${left} ${op}`;

  if (LIST_OPS.has(op)) {
    const items = (r.value || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => renderValue(r.valueKind, s));
    if (!items.length) return "";
    return `${left} ${op} (${items.join(", ")})`;
  }

  if (RANGE_OPS.has(op)) {
    const a = (r.value || "").trim();
    const b = (r.value2 || "").trim();
    if (a === "" || b === "") return "";
    return `${left} BETWEEN ${renderValue(r.valueKind, a)} AND ${renderValue(r.valueKind, b)}`;
  }

  // standard binary operator
  if (r.valueKind !== "column" && (r.value ?? "").trim() === "") return "";
  if (r.valueKind === "column" && (r.value ?? "").trim() === "") return "";
  return `${left} ${op} ${renderValue(r.valueKind, r.value)}`;
}

function groupSQL(g: Group, isRoot: boolean): string {
  const parts = g.children
    .map((c) => (c.kind === "group" ? groupSQL(c, false) : ruleSQL(c)))
    .filter(Boolean);
  if (!parts.length) return "";
  const joined = parts.join(`\n  ${g.combinator} `);
  return isRoot ? joined : `(${joined})`;
}

/** Build the WHERE body (without the leading "WHERE") from the root group. */
export function whereSQL(root: Group): string {
  return groupSQL(root, true);
}
