"use client";

import { useState, CSSProperties } from "react";
import { Sketch, Bindings, CellStyle, MatrixRole, cellKey } from "../lib/types";

interface Props {
  sketch: Sketch;
  bindings: Bindings;
  onBind: (r: number, c: number, field: string) => void;
  onUnbind: (r: number, c: number) => void;
  onEdit: (r: number, c: number, value: string) => void;
  matrixMode?: boolean;
  roleOf?: (c: number) => MatrixRole | null;
  onHeaderClick?: (c: number) => void;
  selected?: Set<string>;
  onSelect?: (
    r: number,
    c: number,
    mods?: { toggle?: boolean; range?: boolean }
  ) => void;
  /** Rows selected via the left gutter (whole-row highlight). */
  selRows?: Set<number>;
  /** Columns selected via the top header (whole-column highlight). */
  selCols?: Set<number>;
  /** Click a row-number in the left gutter to select the whole row. */
  onSelectRow?: (
    r: number,
    mods?: { toggle?: boolean; range?: boolean }
  ) => void;
  /** Click a column letter in the top header to select the whole column. */
  onSelectCol?: (
    c: number,
    mods?: { toggle?: boolean; range?: boolean }
  ) => void;
}

// Translate a cell's RDL-oriented style into inline CSS for the live preview.
function previewStyle(style?: CellStyle): CSSProperties {
  if (!style) return {};
  const css: CSSProperties = {};
  if (style.fontFamily) css.fontFamily = style.fontFamily;
  if (style.fontSize) css.fontSize = style.fontSize;
  if (style.bold) css.fontWeight = 700;
  if (style.color) css.color = style.color;
  if (style.backgroundColor) css.backgroundColor = style.backgroundColor;
  if (style.align) css.textAlign = style.align.toLowerCase() as CSSProperties["textAlign"];
  return css;
}

// Excel-style column letters: 0 -> A, 25 -> Z, 26 -> AA, …
function colLetter(n: number): string {
  let s = "";
  let x = n + 1;
  while (x > 0) {
    const m = (x - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
}

const ROLE_LABEL: Record<MatrixRole, string> = {
  row: "ROW",
  col: "COL",
  data: "DATA",
};

export default function SketchTable({
  sketch,
  bindings,
  onBind,
  onUnbind,
  onEdit,
  matrixMode = false,
  roleOf,
  onHeaderClick,
  selected,
  onSelect,
  selRows,
  selCols,
  onSelectRow,
  onSelectCol,
}: Props) {
  const [hover, setHover] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const { grid, ncols, colWidths, headerRows } = sketch;

  const commit = (r: number, c: number) => {
    onEdit(r, c, draft);
    setEditing(null);
  };

  // Whole-row / whole-column selection, used both to tint cells and to light
  // up the matching gutter/header handle.
  const rowSelected = (r: number) => !!selRows?.has(r);
  const colSelected = (c: number) => !!selCols?.has(c);

  return (
    <div className="sketch-scroll">
      <table className="sketch has-handles">
        <colgroup>
          {/* Leading gutter column holds the Excel-style row numbers. */}
          <col className="gutter-col" />
          {colWidths.map((w, i) => (
            <col key={i} style={{ width: `${Math.max(w * 96, 90)}px` }} />
          ))}
        </colgroup>
        <thead>
          <tr className="sk-headrow">
            {/* Corner cell — click to select the whole sketch is not wired;
                it just anchors the gutter + header. */}
            <th className="sk-corner" aria-hidden="true" />
            {Array.from({ length: ncols }, (_, c) => (
              <th
                key={c}
                className={"sk-colhead" + (colSelected(c) ? " active" : "")}
                title={`Column ${colLetter(c)} — click to select, Delete to remove`}
                onClick={(e) =>
                  onSelectCol?.(c, {
                    toggle: e.ctrlKey || e.metaKey,
                    range: e.shiftKey,
                  })
                }
              >
                {colLetter(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.map((row, r) => (
            <tr key={r}>
              {/* Left gutter — click the number to select the whole row. */}
              <th
                className={"sk-rowhead" + (rowSelected(r) ? " active" : "")}
                title={`Row ${r + 1} — click to select, Delete to remove`}
                onClick={(e) =>
                  onSelectRow?.(r, {
                    toggle: e.ctrlKey || e.metaKey,
                    range: e.shiftKey,
                  })
                }
              >
                {r + 1}
              </th>
              {row.map((cell, c) => {
                if (cell.covered) return null;
                const key = cellKey(r, c);
                const bound = bindings[key];
                const isHeader = r < headerRows;
                const isDetail = r >= headerRows;
                const colName = sketch.dataColumns[c] || `Col${c + 1}`;

                // In matrix mode the detected header row becomes the
                // role-assignment row: clicking a header cell cycles its role.
                const isRoleRow =
                  matrixMode && r === sketch.dataHeaderRow;
                const role =
                  isRoleRow && roleOf ? roleOf(c) : null;

                const classes = ["static-cell"];
                if (isHeader) classes.push("header-band");
                if (isDetail && !bound) classes.push("detail-row");
                if (bound) classes.push("bound");
                if (hover === key) classes.push("drop-hover");
                if (!bound && (cell.value === null || cell.value === "")) {
                  classes.push("placeholder");
                }
                if (isRoleRow) classes.push("role-header");
                if (role) classes.push("role-" + role);
                if (selected?.has(key) || rowSelected(r) || colSelected(c)) {
                  classes.push("selected");
                }

                return (
                  <td
                    key={c}
                    colSpan={cell.colspan}
                    rowSpan={cell.rowspan}
                    className={classes.join(" ")}
                    style={previewStyle(cell.style)}
                    title={
                      isRoleRow
                        ? `${colName} — click to cycle matrix role`
                        : colName
                    }
                    onDragOver={(e) => {
                      if (isRoleRow) return;
                      // Only SQL-field chips are valid drops on the table —
                      // header/footer text boxes ("hfbox") are rejected here
                      // by never calling preventDefault, so the browser shows
                      // a "not allowed" cursor and no onDrop ever fires.
                      if (!e.dataTransfer.types.includes("field")) return;
                      e.preventDefault();
                      setHover(key);
                    }}
                    onDragLeave={() =>
                      setHover((h) => (h === key ? null : h))
                    }
                    onDrop={(e) => {
                      if (isRoleRow) return;
                      if (!e.dataTransfer.types.includes("field")) return;
                      e.preventDefault();
                      setHover(null);
                      const field = e.dataTransfer.getData("field");
                      if (field) onBind(r, c, field);
                    }}
                    onClick={(e) => {
                      if (isRoleRow) {
                        onHeaderClick?.(c);
                        return;
                      }
                      // Single click selects the cell (so the style toolbar
                      // targets it). Ctrl/Cmd-click toggles it in the multi
                      // selection; Shift-click extends a rectangular range.
                      // Text editing is on double-click.
                      onSelect?.(r, c, {
                        toggle: e.ctrlKey || e.metaKey,
                        range: e.shiftKey,
                      });
                    }}
                    onDoubleClick={() => {
                      if (isRoleRow || bound) return;
                      onSelect?.(r, c);
                      setEditing(key);
                      setDraft(cell.value === null ? "" : String(cell.value));
                    }}
                  >
                    {isRoleRow ? (
                      <span className="role-cell">
                        {role && (
                          <span className={"role-tag role-tag-" + role}>
                            {ROLE_LABEL[role]}
                          </span>
                        )}
                        <span className="role-caption">
                          {cell.value !== null && cell.value !== ""
                            ? String(cell.value)
                            : colName}
                        </span>
                      </span>
                    ) : bound ? (
                      <>
                        <span className="bound-value">
                          =Fields!{bound}.Value
                        </span>
                        <button
                          className="cell-x"
                          title="Remove binding"
                          onClick={(e) => {
                            e.stopPropagation();
                            onUnbind(r, c);
                          }}
                        >
                          ×
                        </button>
                      </>
                    ) : editing === key ? (
                      <textarea
                        className="cell-edit"
                        autoFocus
                        rows={Math.max(2, draft.split("\n").length)}
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onBlur={() => commit(r, c)}
                        onKeyDown={(e) => {
                          // Enter commits; Shift+Enter inserts a line break so a
                          // label can be split into separate lines by hand
                          // (e.g. Sinhala / Tamil / English on their own rows).
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            commit(r, c);
                          }
                          if (e.key === "Escape") setEditing(null);
                        }}
                        onClick={(e) => e.stopPropagation()}
                      />
                    ) : cell.value !== null && cell.value !== "" ? (
                      String(cell.value)
                    ) : (
                      `[${colName}]`
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
