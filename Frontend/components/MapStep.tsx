"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Sketch,
  Bindings,
  CellStyle,
  MatrixConfig,
  MatrixRole,
  HeaderFooterBox,
  HFAlign,
  cellKey,
} from "../lib/types";
import {
  moveColumn,
  removeColumn,
  renameColumn,
  moveRow,
  removeRow,
  insertColumn,
  insertRow,
  splitCell,
  rowLabel,
  setCellsStyle,
  addPendingBox,
  removeBox,
  upsertBox,
  alignBox,
  snapToColumn,
} from "../lib/sketch";
import SketchTable from "./SketchTable";
import CellStyleToolbar from "./CellStyleToolbar";
import HeaderFooterToolbox from "./HeaderFooterToolbox";
import LogoUploader from "./LogoUploader";
import HeaderFooterZone from "./HeaderFooterZone";

interface Props {
  sketch: Sketch;
  setSketch: (s: Sketch) => void;
  bindings: Bindings;
  setBindings: (b: Bindings) => void;
  fields: string[];
  onBind: (r: number, c: number, field: string) => void;
  onUnbind: (r: number, c: number) => void;
  onEdit: (r: number, c: number, value: string) => void;
  onGenerate: () => void;
  onExportExcel: () => void;
  onExportPdf: () => void;
  loading: boolean;
  exporting: boolean;
  pdfExporting: boolean;
  status: { kind: "err" | "ok"; msg: string } | null;
  hasSql: boolean;
  groupBy: string;
  setGroupBy: (f: string) => void;
  outputMode: "combined" | "bursting";
  setOutputMode: (m: "combined" | "bursting") => void;
  matrix: MatrixConfig;
  setMatrix: (m: MatrixConfig) => void;
  orientation: "portrait" | "landscape";
  setOrientation: (o: "portrait" | "landscape") => void;
  headerBoxes: HeaderFooterBox[];
  setHeaderBoxes: (b: HeaderFooterBox[]) => void;
}

export default function MapStep({
  sketch,
  setSketch,
  bindings,
  setBindings,
  fields,
  onBind,
  onUnbind,
  onEdit,
  onGenerate,
  onExportExcel,
  onExportPdf,
  loading,
  exporting,
  pdfExporting,
  status,
  hasSql,
  groupBy,
  setGroupBy,
  outputMode,
  setOutputMode,
  matrix,
  setMatrix,
  orientation,
  setOrientation,
  headerBoxes,
  setHeaderBoxes,
}: Props) {
  const [dragField, setDragField] = useState<string | null>(null);
  const [pendingBoxes, setPendingBoxes] = useState<HeaderFooterBox[]>([]);
  // Multi-cell selection the style toolbar targets: a set of "r_c" keys plus
  // the anchor (last plainly-clicked cell) that Shift-range extends from and
  // whose current style the toolbar displays.
  const [selKeys, setSelKeys] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<{ r: number; c: number } | null>(null);
  // The Columns / Rows editors start collapsed; the user expands on demand.
  const [colsOpen, setColsOpen] = useState(false);
  const [rowsOpen, setRowsOpen] = useState(false);

  // --- Adjustable split between the SQL-fields pane (left) and the sketch ---
  // The left pane's width in px; drag the divider to change it. Remembered per
  // browser so the layout persists across reloads.
  const FIELDS_MIN = 200;
  const FIELDS_MAX = 620;
  const gridRef = useRef<HTMLDivElement>(null);
  const [fieldsW, setFieldsW] = useState<number>(300);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    try {
      const saved = parseInt(localStorage.getItem("rb.map.fieldsW") || "", 10);
      if (!Number.isNaN(saved)) {
        setFieldsW(Math.min(FIELDS_MAX, Math.max(FIELDS_MIN, saved)));
      }
    } catch {
      /* localStorage unavailable — keep the default */
    }
  }, []);

  const startSplitDrag = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      setDragging(true);
      const gridLeft = gridRef.current?.getBoundingClientRect().left ?? 0;

      const onMove = (ev: MouseEvent) => {
        const w = Math.min(FIELDS_MAX, Math.max(FIELDS_MIN, ev.clientX - gridLeft));
        setFieldsW(w);
      };
      const onUp = () => {
        setDragging(false);
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
        setFieldsW((w) => {
          try {
            localStorage.setItem("rb.map.fieldsW", String(Math.round(w)));
          } catch {
            /* ignore */
          }
          return w;
        });
      };

      // Keep the cursor + no text-selection while dragging anywhere on the page.
      document.body.style.userSelect = "none";
      document.body.style.cursor = "col-resize";
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    []
  );

  const cellAt = (key: string) => {
    const [r, c] = key.split("_").map(Number);
    if (r < 0 || r >= sketch.nrows || c < 0 || c >= sketch.ncols) return null;
    const cell = sketch.grid[r][c];
    return cell.covered ? null : { r, c, cell };
  };

  // Drop selections that no longer point at a visible cell (grid may have
  // shrunk since the click).
  const validSel = Array.from(selKeys).filter((k) => cellAt(k) !== null);
  const validSelSet = new Set(validSel);

  const anchorValid =
    anchor !== null &&
    anchor.r < sketch.nrows &&
    anchor.c < sketch.ncols &&
    !sketch.grid[anchor.r][anchor.c].covered;

  // The toolbar shows the anchor cell's style, or the sole selected cell.
  const displayCell = anchorValid
    ? sketch.grid[anchor!.r][anchor!.c]
    : validSel.length === 1
    ? cellAt(validSel[0])!.cell
    : null;

  const selectedLabel =
    validSel.length > 1
      ? `${validSel.length} cells`
      : anchorValid
      ? `R${anchor!.r + 1} · C${anchor!.c + 1}`
      : validSel.length === 1
      ? (() => {
          const [r, c] = validSel[0].split("_").map(Number);
          return `R${r + 1} · C${c + 1}`;
        })()
      : null;

  // All selected cells as coordinates, for batched style application.
  const selCoords = validSel.map((k) => {
    const [r, c] = k.split("_").map(Number);
    return { r, c };
  });

  // Rectangular block of visible cell keys between two corners.
  const rectKeys = (
    a: { r: number; c: number },
    b: { r: number; c: number }
  ): string[] => {
    const keys: string[] = [];
    for (let r = Math.min(a.r, b.r); r <= Math.max(a.r, b.r); r++) {
      for (let c = Math.min(a.c, b.c); c <= Math.max(a.c, b.c); c++) {
        if (!sketch.grid[r][c].covered) keys.push(cellKey(r, c));
      }
    }
    return keys;
  };

  const handleSelect = (
    r: number,
    c: number,
    mods?: { toggle?: boolean; range?: boolean }
  ) => {
    const key = cellKey(r, c);
    if (mods?.range && anchor) {
      setSelKeys(new Set(rectKeys(anchor, { r, c })));
      // keep the existing anchor so further Shift-clicks re-extend from it
    } else if (mods?.toggle) {
      setSelKeys((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
      setAnchor({ r, c });
    } else {
      setSelKeys(new Set([key]));
      setAnchor({ r, c });
    }
  };

  const applyStyle = (patch: CellStyle) => {
    if (selCoords.length === 0) return;
    setSketch(setCellsStyle(sketch, selCoords, patch));
  };

  const clearStyle = () => {
    if (selCoords.length === 0) return;
    // Overwrite every style key with undefined so setCellsStyle strips them.
    setSketch(
      setCellsStyle(sketch, selCoords, {
        fontFamily: undefined,
        fontSize: undefined,
        bold: undefined,
        color: undefined,
        backgroundColor: undefined,
        align: undefined,
      })
    );
  };

  // Locate a header box wherever it currently lives (toolbox or header strip)
  // so a drop can move it between those lists. (There is no user footer strip;
  // the report footer is always "Powered By MiHCM Reporting" + page number.)
  const findBox = (
    id: string
  ): { box: HeaderFooterBox; from: "pending" | "header" } | null => {
    let box = pendingBoxes.find((b) => b.id === id);
    if (box) return { box, from: "pending" };
    box = headerBoxes.find((b) => b.id === id);
    if (box) return { box, from: "header" };
    return null;
  };

  const handleHeaderDrop = (id: string, rawX: number) => {
    const found = findBox(id);
    if (!found) return;
    const { x, col } = snapToColumn(sketch, rawX);
    const moved: HeaderFooterBox = { ...found.box, x, col, align: null };
    // Drop from the toolbox if that's where it came from, then upsert in header.
    if (found.from === "pending") setPendingBoxes((p) => removeBox(p, id));
    setHeaderBoxes(upsertBox(headerBoxes, moved));
  };

  const handleRemoveBox = (id: string) => {
    setHeaderBoxes(removeBox(headerBoxes, id));
  };

  const handleAlignBox = (id: string, align: HFAlign) => {
    const box = headerBoxes.find((b) => b.id === id);
    if (!box) return;
    setHeaderBoxes(upsertBox(headerBoxes, alignBox(sketch, box, align)));
  };

  // Cycle a column's matrix role on header click: none -> row -> col -> data -> none.
  // A role is unique: assigning it to a new column clears it from any other.
  const cycleRole = (c: number) => {
    const current: MatrixRole | null =
      matrix.rowGroupCol === c
        ? "row"
        : matrix.colGroupCol === c
        ? "col"
        : matrix.dataCol === c
        ? "data"
        : null;
    const order: (MatrixRole | null)[] = ["row", "col", "data", null];
    const nextRole = order[(order.indexOf(current) + 1) % order.length];

    // Start from a copy with this column removed from every role.
    const next: MatrixConfig = {
      ...matrix,
      rowGroupCol: matrix.rowGroupCol === c ? null : matrix.rowGroupCol,
      colGroupCol: matrix.colGroupCol === c ? null : matrix.colGroupCol,
      dataCol: matrix.dataCol === c ? null : matrix.dataCol,
    };
    if (nextRole === "row") {
      if (next.colGroupCol === c) next.colGroupCol = null;
      if (next.dataCol === c) next.dataCol = null;
      next.rowGroupCol = c;
    } else if (nextRole === "col") {
      if (next.rowGroupCol === c) next.rowGroupCol = null;
      if (next.dataCol === c) next.dataCol = null;
      next.colGroupCol = c;
    } else if (nextRole === "data") {
      if (next.rowGroupCol === c) next.rowGroupCol = null;
      if (next.colGroupCol === c) next.colGroupCol = null;
      next.dataCol = c;
    }
    setMatrix(next);
  };

  const roleOf = (c: number): MatrixRole | null =>
    matrix.rowGroupCol === c
      ? "row"
      : matrix.colGroupCol === c
      ? "col"
      : matrix.dataCol === c
      ? "data"
      : null;

  const rolesComplete =
    matrix.rowGroupCol !== null &&
    matrix.colGroupCol !== null &&
    matrix.dataCol !== null;

  // Pick a column's matrix role straight from a dropdown. Assigning any role
  // (especially a Column group) turns the report into a matrix automatically;
  // clearing every role turns it back into a normal table.
  const setColumnRole = (c: number, role: MatrixRole | "") => {
    const next: MatrixConfig = {
      ...matrix,
      // Remove this column from whatever role it currently holds.
      rowGroupCol: matrix.rowGroupCol === c ? null : matrix.rowGroupCol,
      colGroupCol: matrix.colGroupCol === c ? null : matrix.colGroupCol,
      dataCol: matrix.dataCol === c ? null : matrix.dataCol,
    };
    if (role === "row") next.rowGroupCol = c;
    else if (role === "col") next.colGroupCol = c;
    else if (role === "data") next.dataCol = c;
    next.enabled =
      next.rowGroupCol !== null ||
      next.colGroupCol !== null ||
      next.dataCol !== null;
    setMatrix(next);
  };

  const apply = (res: { sketch: Sketch; bindings: Bindings }) => {
    setSketch(res.sketch);
    setBindings(res.bindings);
  };

  return (
    <>
      <div className="map-head">
        <span>3 · Map fields onto the table</span>
        <label className="matrix-toggle">
          <input
            type="checkbox"
            checked={matrix.enabled}
            onChange={(e) =>
              setMatrix({
                ...matrix,
                enabled: e.target.checked,
                // clear role choices whenever the mode is toggled
                rowGroupCol: null,
                colGroupCol: null,
                dataCol: null,
              })
            }
          />
          Convert to matrix
        </label>
        {/* Page orientation for the generated RDL */}
        <span className="sqltoggle" title="Report page orientation">
          <button
            type="button"
            className={orientation === "portrait" ? "on" : ""}
            onClick={() => setOrientation("portrait")}
          >
            ▯ Portrait
          </button>
          <button
            type="button"
            className={orientation === "landscape" ? "on" : ""}
            onClick={() => setOrientation("landscape")}
          >
            ▭ Landscape
          </button>
        </span>
        <span className="map-hint">
          {matrix.enabled
            ? "Set each column's role in the Columns panel below (or click a header)"
            : "Drag a field from the left — or set a column's role to make a matrix"}
        </span>
      </div>

      {matrix.enabled && (
        <div className={"matrix-bar" + (rolesComplete ? " ok" : "")}>
          <span className="matrix-legend">
            <span className="role-chip role-row">Row group</span>
            <span className="role-chip role-col">Column group</span>
            <span className="role-chip role-data">Data</span>
          </span>
          <span className="matrix-status">
            {rolesComplete
              ? "All roles set — the generated RDL will be a matrix (crosstab)."
              : "Pick a Row group, a Column group and a Value column (in the Columns panel) to complete the matrix."}
          </span>
        </div>
      )}

      {/* Top row: SQL fields (left) + the sketch (right, scrolls inside).
          The divider between them is draggable (width persisted). */}
      <div
        className="map-grid"
        ref={gridRef}
        style={{ ["--fields-w" as string]: `${fieldsW}px` }}
      >
        <section className="pane-fields">
          <div className="col-head">
            SQL fields
            <span className="count-badge">{fields.length}</span>
          </div>
          {fields.length === 0 ? (
            <div className="empty-note">
              No fields returned by the query. Check the SQL above.
            </div>
          ) : (
            <div className="fields-scroll">
              {fields.map((f) => (
                <div
                  key={f}
                  className={"field-chip" + (dragField === f ? " dragging" : "")}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData("field", f);
                    e.dataTransfer.effectAllowed = "copy";
                    setDragField(f);
                  }}
                  onDragEnd={() => setDragField(null)}
                >
                  <span className="grip">⠿</span>
                  {f}
                </div>
              ))}
            </div>
          )}
        </section>

        <div
          className={"map-divider" + (dragging ? " dragging" : "")}
          onMouseDown={startSplitDrag}
          onDoubleClick={() => {
            setFieldsW(300);
            try {
              localStorage.setItem("rb.map.fieldsW", "300");
            } catch {
              /* ignore */
            }
          }}
          role="separator"
          aria-orientation="vertical"
          title="Drag to resize · double-click to reset"
        />

        <section className="pane-sketch">
          <LogoUploader />

          <HeaderFooterToolbox
            pending={pendingBoxes}
            onAdd={(text) => setPendingBoxes((p) => addPendingBox(p, text))}
            onRemove={(id) => setPendingBoxes((p) => removeBox(p, id))}
          />

          <HeaderFooterZone
            label="Header"
            hint="drag a text box here to sit above the table"
            sketch={sketch}
            boxes={headerBoxes}
            onDropBox={(id, rawX) => handleHeaderDrop(id, rawX)}
            onRemove={(id) => handleRemoveBox(id)}
            onAlign={(id, align) => handleAlignBox(id, align)}
          />

          <div className="col-head">
            Table sketch — drop a field on any cell · click to select
            (Ctrl-click to add, Shift-click for a range) · double-click a label
            to edit
          </div>
          {!matrix.enabled && (
            <CellStyleToolbar
              cell={displayCell}
              label={selectedLabel}
              onChange={applyStyle}
              onClear={clearStyle}
            />
          )}
          {/* Split a merged label cell so its right edge becomes an empty,
              bindable value cell (needed for forms where a label + blank share
              one wide cell). Enabled only for a single merged cell. */}
          {!matrix.enabled && anchorValid && displayCell && displayCell.colspan > 1 && (
            <div style={{ margin: "6px 0" }}>
              <button
                className="col-move"
                title="Split off the right edge of this merged cell into a new empty cell you can bind a field to"
                onClick={() => {
                  setSketch(splitCell(sketch, anchor!.r, anchor!.c));
                  setSelKeys(new Set());
                }}
              >
                ⇥ Split cell → free a value cell
              </button>
            </div>
          )}
          <SketchTable
            sketch={sketch}
            bindings={bindings}
            onBind={onBind}
            onUnbind={onUnbind}
            onEdit={onEdit}
            matrixMode={matrix.enabled}
            roleOf={roleOf}
            onHeaderClick={cycleRole}
            selected={validSelSet}
            onSelect={handleSelect}
          />
          {/* The report footer is fixed ("Powered By MiHCM Reporting" + page
              number) and rendered by the backend into the RDL/Excel/PDF, so
              there is no user footer strip here. */}
        </section>
      </div>

      {/* Below the sketch: Columns panel + Rows panel, side by side */}
      <div className="map-below">
        <section className="pane-edit">
          <button
            type="button"
            className="col-head pane-toggle"
            aria-expanded={colsOpen}
            onClick={() => setColsOpen((o) => !o)}
          >
            <span className="pane-chevron">{colsOpen ? "▾" : "▸"}</span>
            Columns
            <span className="count-badge">{sketch.ncols}</span>
          </button>
          {colsOpen && (
          <div className="cards-scroll">
            {sketch.dataColumns.map((name, c) => (
              <div className="col-card" key={c}>
                <div className="col-card-top">
                  <span className="col-idx">{c + 1}</span>
                  <input
                    className="col-name"
                    value={name}
                    onChange={(e) =>
                      setSketch(renameColumn(sketch, c, e.target.value))
                    }
                  />
                  <button
                    className="col-x"
                    title="Remove column"
                    onClick={() => apply(removeColumn(sketch, bindings, c))}
                  >
                    ×
                  </button>
                </div>
                <div className="col-moves">
                  <button
                    className="col-move"
                    disabled={c === 0}
                    onClick={() => apply(moveColumn(sketch, bindings, c, -1))}
                  >
                    ◄ move
                  </button>
                  <button
                    className="col-move"
                    disabled={c === sketch.ncols - 1}
                    onClick={() => apply(moveColumn(sketch, bindings, c, 1))}
                  >
                    move ►
                  </button>
                </div>
                <div className="col-moves">
                  <button
                    className="col-move"
                    title="Insert a blank column to the left"
                    onClick={() => apply(insertColumn(sketch, bindings, c))}
                  >
                    ＋ col ◄
                  </button>
                  <button
                    className="col-move"
                    title="Insert a blank column to the right"
                    onClick={() => apply(insertColumn(sketch, bindings, c + 1))}
                  >
                    ► col ＋
                  </button>
                </div>
                {/* Matrix role picker — choosing "Column group" makes it a matrix */}
                <label className={"col-role role-" + (roleOf(c) ?? "none")}>
                  Matrix role
                  <select
                    value={roleOf(c) ?? ""}
                    onChange={(e) =>
                      setColumnRole(c, e.target.value as MatrixRole | "")
                    }
                  >
                    <option value="">Normal column</option>
                    <option value="row">Row group</option>
                    <option value="col">Column group</option>
                    <option value="data">Value (summed)</option>
                  </select>
                </label>
              </div>
            ))}
          </div>
          )}
        </section>

        <section className="pane-edit">
          <button
            type="button"
            className="col-head pane-toggle"
            aria-expanded={rowsOpen}
            onClick={() => setRowsOpen((o) => !o)}
          >
            <span className="pane-chevron">{rowsOpen ? "▾" : "▸"}</span>
            Rows
            <span className="count-badge">{sketch.nrows}</span>
          </button>
          {rowsOpen && (
          <div className="cards-scroll">
            {sketch.grid.map((_row, r) => (
              <div className="col-card" key={r}>
                <div className="col-card-top">
                  <span className="col-idx">{r + 1}</span>
                  <span className="row-label" title={rowLabel(sketch, r)}>
                    {rowLabel(sketch, r)}
                  </span>
                  <button
                    className="col-x"
                    title="Remove row"
                    onClick={() => apply(removeRow(sketch, bindings, r))}
                  >
                    ×
                  </button>
                </div>
                <div className="col-moves">
                  <button
                    className="col-move"
                    disabled={r === 0}
                    onClick={() => apply(moveRow(sketch, bindings, r, -1))}
                  >
                    ▲ up
                  </button>
                  <button
                    className="col-move"
                    disabled={r === sketch.nrows - 1}
                    onClick={() => apply(moveRow(sketch, bindings, r, 1))}
                  >
                    down ▼
                  </button>
                </div>
                <div className="col-moves">
                  <button
                    className="col-move"
                    title="Insert a blank row above"
                    onClick={() => apply(insertRow(sketch, bindings, r))}
                  >
                    ＋ row ▲
                  </button>
                  <button
                    className="col-move"
                    title="Insert a blank row below"
                    onClick={() => apply(insertRow(sketch, bindings, r + 1))}
                  >
                    row ▼ ＋
                  </button>
                </div>
              </div>
            ))}
          </div>
          )}
        </section>
      </div>

      {/* Excel grouping controls: group result rows by a field, and choose
          whether groups are combined into one sheet (with subtotals) or burst
          into one sheet per group. Only affects the Excel export. */}
      <div className="excel-group-opts" style={{
        display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12,
        margin: "0 0 10px", fontSize: 13,
      }}>
        <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ opacity: 0.75 }}>Group Excel by</span>
          <select
            value={groupBy}
            onChange={(e) => setGroupBy(e.target.value)}
            style={{ padding: "4px 8px", borderRadius: 6 }}
          >
            <option value="">None (flat table)</option>
            {fields.map((f) => (
              <option key={f} value={f}>{f}</option>
            ))}
          </select>
        </label>
        <label
          style={{
            display: "flex", alignItems: "center", gap: 6,
            opacity: groupBy ? 1 : 0.5,
          }}
          title={groupBy ? "" : "Pick a group field first"}
        >
          <span style={{ opacity: 0.75 }}>Output</span>
          <select
            value={outputMode}
            onChange={(e) =>
              setOutputMode(e.target.value as "combined" | "bursting")
            }
            disabled={!groupBy}
            style={{ padding: "4px 8px", borderRadius: 6 }}
          >
            <option value="combined">Combined (one sheet + subtotals)</option>
            <option value="bursting">Separate (one sheet per group)</option>
          </select>
        </label>
      </div>

      <div className="rdl-actions">
        <button
          className="btn"
          onClick={onGenerate}
          disabled={loading || exporting || pdfExporting}
        >
          {loading ? (
            <>
              <span className="spinner" /> Generating…
            </>
          ) : (
            "Generate & download RDL"
          )}
        </button>
        <button
          className="btn btn-excel"
          onClick={onExportExcel}
          disabled={loading || exporting || pdfExporting}
          title="Run the SQL query and download the result rows as an Excel file"
        >
          {exporting ? (
            <>
              <span className="spinner" /> Exporting…
            </>
          ) : (
            "⬇ Generate Excel (data)"
          )}
        </button>
        <button
          className="btn btn-pdf"
          onClick={onExportPdf}
          disabled={loading || exporting || pdfExporting}
          title="Run the SQL query and download the result rows as a PDF (uses the sketch layout, grouping and page orientation)"
        >
          {pdfExporting ? (
            <>
              <span className="spinner" /> Exporting…
            </>
          ) : (
            "⬇ Generate PDF (data)"
          )}
        </button>
      </div>

      {/* Feedback shown right here at the buttons, so the export is never
          silent. Without a SQL query there is nothing to run. */}
      {!hasSql && (
        <div
          className="status err"
          style={{ marginTop: 10 }}
          role="alert"
        >
          No SQL query to run. Go to the Query box (Step 2) and build or paste
          a query first — then click “Generate Excel (data)” to download the
          result rows.
        </div>
      )}
      {hasSql && status && (
        <div
          className={"status " + (status.kind === "err" ? "err" : "ok")}
          style={{ marginTop: 10 }}
          role={status.kind === "err" ? "alert" : "status"}
        >
          {status.msg}
        </div>
      )}
    </>
  );
}
