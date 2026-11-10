"use client";

import { useEffect, useState } from "react";
import {
  Sketch,
  Bindings,
  CellStyle,
  MatrixConfig,
  MatrixRole,
  HeaderFooterBox,
  HFAlign,
  SortField,
  SortDir,
  OutputMode,
  cellKey,
} from "../lib/types";
import {
  removeColumn,
  removeRow,
  splitCell,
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
  groupFields: string[];
  setGroupFields: (f: string[]) => void;
  sortFields: SortField[];
  setSortFields: (s: SortField[]) => void;
  outputMode: OutputMode;
  setOutputMode: (m: OutputMode) => void;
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
  groupFields,
  setGroupFields,
  sortFields,
  setSortFields,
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
  // Excel-style whole-row / whole-column selection, driven by the gutter row
  // numbers and the column-letter header. `headerAnchor` is the last header
  // handle clicked, so Shift-click can extend a contiguous range from it.
  const [selRows, setSelRows] = useState<Set<number>>(new Set());
  const [selCols, setSelCols] = useState<Set<number>>(new Set());
  const [headerAnchor, setHeaderAnchor] = useState<
    { type: "row" | "col"; index: number } | null
  >(null);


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

  // First visible cell of the earliest selected row/column, so the style
  // toolbar can reflect it when a whole row/column is picked.
  const firstHeaderCell = (): { r: number; c: number } | null => {
    if (selRows.size === 0 && selCols.size === 0) return null;
    for (let r = 0; r < sketch.nrows; r++) {
      for (let c = 0; c < sketch.ncols; c++) {
        if ((selRows.has(r) || selCols.has(c)) && !sketch.grid[r][c].covered) {
          return { r, c };
        }
      }
    }
    return null;
  };

  // The toolbar shows the anchor cell's style, the sole selected cell, or the
  // first cell of a selected row/column.
  const headerLead = firstHeaderCell();
  const displayCell = anchorValid
    ? sketch.grid[anchor!.r][anchor!.c]
    : validSel.length === 1
    ? cellAt(validSel[0])!.cell
    : headerLead
    ? sketch.grid[headerLead.r][headerLead.c]
    : null;

  // Visible cells belonging to any selected whole row / whole column — used
  // both to tint them and to apply styling to the whole row/column at once.
  const headerCoords: { r: number; c: number }[] = [];
  if (selRows.size > 0 || selCols.size > 0) {
    for (let r = 0; r < sketch.nrows; r++) {
      for (let c = 0; c < sketch.ncols; c++) {
        if ((selRows.has(r) || selCols.has(c)) && !sketch.grid[r][c].covered) {
          headerCoords.push({ r, c });
        }
      }
    }
  }

  const selectedLabel =
    selCols.size > 0
      ? `${selCols.size} column${selCols.size === 1 ? "" : "s"}`
      : selRows.size > 0
      ? `${selRows.size} row${selRows.size === 1 ? "" : "s"}`
      : validSel.length > 1
      ? `${validSel.length} cells`
      : anchorValid
      ? `R${anchor!.r + 1} · C${anchor!.c + 1}`
      : validSel.length === 1
      ? (() => {
          const [r, c] = validSel[0].split("_").map(Number);
          return `R${r + 1} · C${c + 1}`;
        })()
      : null;

  // All selected cells as coordinates, for batched style application. Whole
  // row/column selections feed their member cells in here too.
  const selCoords =
    headerCoords.length > 0
      ? headerCoords
      : validSel.map((k) => {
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

  const clearHeaderSel = () => {
    setSelRows(new Set());
    setSelCols(new Set());
    setHeaderAnchor(null);
  };

  const handleSelect = (
    r: number,
    c: number,
    mods?: { toggle?: boolean; range?: boolean }
  ) => {
    // Clicking a cell drops any whole-row / whole-column selection, the same
    // way Excel does.
    clearHeaderSel();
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

  // Build a contiguous range of indices between two header handles.
  const rangeSet = (a: number, b: number): Set<number> => {
    const s = new Set<number>();
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) s.add(i);
    return s;
  };

  // Click a row number in the left gutter: select the whole row. Ctrl toggles
  // extra rows into the set; Shift extends a contiguous range from the anchor.
  const handleSelectRow = (
    r: number,
    mods?: { toggle?: boolean; range?: boolean }
  ) => {
    setSelKeys(new Set());
    setAnchor(null);
    setSelCols(new Set());
    if (mods?.range && headerAnchor?.type === "row") {
      setSelRows(rangeSet(headerAnchor.index, r));
    } else if (mods?.toggle) {
      setSelRows((prev) => {
        const next = new Set(prev);
        if (next.has(r)) next.delete(r);
        else next.add(r);
        return next;
      });
      setHeaderAnchor({ type: "row", index: r });
    } else {
      setSelRows(new Set([r]));
      setHeaderAnchor({ type: "row", index: r });
    }
  };

  // Click a column letter in the header: symmetric to handleSelectRow.
  const handleSelectCol = (
    c: number,
    mods?: { toggle?: boolean; range?: boolean }
  ) => {
    setSelKeys(new Set());
    setAnchor(null);
    setSelRows(new Set());
    if (mods?.range && headerAnchor?.type === "col") {
      setSelCols(rangeSet(headerAnchor.index, c));
    } else if (mods?.toggle) {
      setSelCols((prev) => {
        const next = new Set(prev);
        if (next.has(c)) next.delete(c);
        else next.add(c);
        return next;
      });
      setHeaderAnchor({ type: "col", index: c });
    } else {
      setSelCols(new Set([c]));
      setHeaderAnchor({ type: "col", index: c });
    }
  };

  // Delete every selected column (or row). Indices are removed high→low so the
  // earlier removals don't shift the ones still to come. removeColumn/removeRow
  // refuse to delete the final column/row, so the sketch never empties out.
  const deleteSelection = () => {
    if (selCols.size > 0) {
      const cols = Array.from(selCols).sort((a, b) => b - a);
      let s = sketch;
      let b = bindings;
      for (const c of cols) {
        const res = removeColumn(s, b, c);
        s = res.sketch;
        b = res.bindings;
      }
      setSketch(s);
      setBindings(b);
    } else if (selRows.size > 0) {
      const rows = Array.from(selRows).sort((a, b) => b - a);
      let s = sketch;
      let b = bindings;
      for (const r of rows) {
        const res = removeRow(s, b, r);
        s = res.sketch;
        b = res.bindings;
      }
      setSketch(s);
      setBindings(b);
    }
    clearHeaderSel();
    setSelKeys(new Set());
    setAnchor(null);
  };

  const headerSelCount = selCols.size || selRows.size;

  // Press Delete / Backspace to remove the selected rows or columns, exactly
  // like Excel. Ignored while a cell editor (textarea/input) has focus so
  // typing/erasing text never nukes a row.
  useEffect(() => {
    if (headerSelCount === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      const el = document.activeElement as HTMLElement | null;
      const tag = el?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        el?.isContentEditable
      ) {
        return;
      }
      e.preventDefault();
      deleteSelection();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // deleteSelection closes over the current sketch/bindings/selection, so it
    // must be re-bound whenever those change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [headerSelCount, selRows, selCols, sketch, bindings]);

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

  // ---- Grouping + sorting (data exports) ----
  const availableGroup = fields.filter((f) => !groupFields.includes(f));
  const availableSort = fields.filter(
    (f) => !sortFields.some((s) => s.field === f)
  );
  const addGroup = (f: string) => {
    if (f && !groupFields.includes(f)) setGroupFields([...groupFields, f]);
  };
  const removeGroup = (i: number) =>
    setGroupFields(groupFields.filter((_, k) => k !== i));
  const moveGroup = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= groupFields.length) return;
    const next = groupFields.slice();
    [next[i], next[j]] = [next[j], next[i]];
    setGroupFields(next);
  };
  const addSort = (f: string) => {
    if (f && !sortFields.some((s) => s.field === f))
      setSortFields([...sortFields, { field: f, dir: "asc" }]);
  };
  const removeSort = (i: number) =>
    setSortFields(sortFields.filter((_, k) => k !== i));
  const setSortDir = (i: number, dir: SortDir) =>
    setSortFields(sortFields.map((s, k) => (k === i ? { ...s, dir } : s)));
  const moveSort = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= sortFields.length) return;
    const next = sortFields.slice();
    [next[i], next[j]] = [next[j], next[i]];
    setSortFields(next);
  };

  // Export options popup. Clicking Generate RDL / Excel / PDF opens a modal
  // where the user can (optionally) set grouping + sorting, then confirm.
  const [exportTarget, setExportTarget] =
    useState<null | "rdl" | "excel" | "pdf">(null);
  const MODAL_LABEL = { rdl: "RDL", excel: "Excel", pdf: "PDF" } as const;
  const closeExport = () => setExportTarget(null);
  const runExport = () => {
    const t = exportTarget;
    setExportTarget(null);
    if (t === "rdl") onGenerate();
    else if (t === "excel") onExportExcel();
    else if (t === "pdf") onExportPdf();
  };
  const busy = loading || exporting || pdfExporting;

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

      {/* The sketch spans the full width. */}
      <div className="map-grid">
        <section className="pane-sketch">
          <div className="hf-row-split">
            <LogoUploader />
            <HeaderFooterToolbox
              pending={pendingBoxes}
              onAdd={(text) => setPendingBoxes((p) => addPendingBox(p, text))}
              onRemove={(id) => setPendingBoxes((p) => removeBox(p, id))}
            />
          </div>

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
            Table sketch — drop a field on any cell · click a number/letter
            handle to select a whole row/column (Ctrl-click to add, Shift-click
            for a range) · press Delete to remove · double-click a label to edit
          </div>
          {headerSelCount > 0 && (
            <div className="sel-actionbar" role="toolbar">
              <span className="sel-actionbar__label">
                {selCols.size > 0
                  ? `${selCols.size} column${selCols.size === 1 ? "" : "s"} selected`
                  : `${selRows.size} row${selRows.size === 1 ? "" : "s"} selected`}
              </span>
              <button
                type="button"
                className="btn-danger-sm"
                onClick={deleteSelection}
                title="Remove the selected rows/columns (Delete)"
              >
                🗑 Delete {selCols.size > 0 ? "column" : "row"}
                {headerSelCount === 1 ? "" : "s"}
              </button>
              <button
                type="button"
                className="col-move"
                onClick={() => {
                  clearHeaderSel();
                  setSelKeys(new Set());
                  setAnchor(null);
                }}
              >
                Clear selection
              </button>
            </div>
          )}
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
          {/* SQL fields sit directly above the sketch (between the style
              toolbar and the first row) — drag a chip onto any cell to bind. */}
          {fields.length > 0 && (
            <div className="fields-strip">
              <div className="fields-strip__head">
                SQL fields
                <span className="count-badge">{fields.length}</span>
                <span className="fields-strip__hint">
                  drag a field onto a cell
                </span>
              </div>
              <div className="fields-strip__scroll">
                {fields.map((f) => (
                  <div
                    key={f}
                    className={
                      "field-chip" + (dragField === f ? " dragging" : "")
                    }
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
            selRows={selRows}
            selCols={selCols}
            onSelectRow={handleSelectRow}
            onSelectCol={handleSelectCol}
          />
          {/* The report footer is fixed ("Powered By MiHCM Reporting" + page
              number) and rendered by the backend into the RDL/Excel/PDF, so
              there is no user footer strip here. */}
        </section>
      </div>

      {/* Export options popup — opens from the Generate buttons below. It
          carries the grouping + sorting controls (Excel/PDF only). */}
      {exportTarget && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          onClick={closeExport}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3 className="modal-title">
                Generate {MODAL_LABEL[exportTarget]}
              </h3>
              <button
                type="button"
                className="modal-x"
                aria-label="Close"
                onClick={closeExport}
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              {exportTarget === "rdl" ? (
                <p className="modal-note">
                  Grouping and sorting apply to the Excel and PDF exports. Click
                  Generate to download the RDL.
                </p>
              ) : (
                <>
                  <p className="modal-note">
                    Optionally group and sort the data — or just click Generate.
                  </p>
                  <div className="gs gs--modal">
        <div className="gs-col">
          <div className="gs-head">Group by</div>
          <div className="gs-chips">
            {groupFields.map((f, i) => (
              <span className="gs-chip" key={f}>
                <span className="gs-chip__n">{i + 1}</span>
                <span className="gs-chip__name" title={f}>{f}</span>
                <button
                  type="button"
                  className="gs-mini"
                  disabled={i === 0}
                  title="Move up"
                  onClick={() => moveGroup(i, -1)}
                >
                  ▲
                </button>
                <button
                  type="button"
                  className="gs-mini"
                  disabled={i === groupFields.length - 1}
                  title="Move down"
                  onClick={() => moveGroup(i, 1)}
                >
                  ▼
                </button>
                <button
                  type="button"
                  className="gs-x"
                  title="Remove"
                  onClick={() => removeGroup(i)}
                >
                  ×
                </button>
              </span>
            ))}
            {availableGroup.length > 0 && (
              <select
                className="gs-add"
                value=""
                onChange={(e) => {
                  addGroup(e.target.value);
                  e.currentTarget.selectedIndex = 0;
                }}
              >
                <option value="">+ field</option>
                {availableGroup.map((f) => (
                  <option key={f} value={f}>{f}</option>
                ))}
              </select>
            )}
            {groupFields.length === 0 && availableGroup.length === 0 && (
              <span className="gs-empty">no fields</span>
            )}
          </div>
          {groupFields.length > 0 && (
            <select
              className="gs-mode"
              value={outputMode}
              onChange={(e) => setOutputMode(e.target.value as OutputMode)}
              title="How groups are rendered"
            >
              <option value="nested">Nested subtotals</option>
              <option value="combined">Subtotal per combination</option>
              <option value="bursting">Separate sheet / page</option>
            </select>
          )}
        </div>

        <div className="gs-col">
          <div className="gs-head">Sort by</div>
          <div className="gs-chips">
            {sortFields.map((s, i) => (
              <span className="gs-chip" key={s.field}>
                <span className="gs-chip__name" title={s.field}>{s.field}</span>
                <button
                  type="button"
                  className={"gs-dir" + (s.dir === "desc" ? " desc" : "")}
                  title={s.dir === "asc" ? "Ascending" : "Descending"}
                  onClick={() =>
                    setSortDir(i, s.dir === "asc" ? "desc" : "asc")
                  }
                >
                  {s.dir === "asc" ? "↑" : "↓"}
                </button>
                <button
                  type="button"
                  className="gs-mini"
                  disabled={i === 0}
                  title="Move up"
                  onClick={() => moveSort(i, -1)}
                >
                  ▲
                </button>
                <button
                  type="button"
                  className="gs-mini"
                  disabled={i === sortFields.length - 1}
                  title="Move down"
                  onClick={() => moveSort(i, 1)}
                >
                  ▼
                </button>
                <button
                  type="button"
                  className="gs-x"
                  title="Remove"
                  onClick={() => removeSort(i)}
                >
                  ×
                </button>
              </span>
            ))}
            {availableSort.length > 0 && (
              <select
                className="gs-add"
                value=""
                onChange={(e) => {
                  addSort(e.target.value);
                  e.currentTarget.selectedIndex = 0;
                }}
              >
                <option value="">+ field</option>
                {availableSort.map((f) => (
                  <option key={f} value={f}>{f}</option>
                ))}
              </select>
            )}
            {sortFields.length === 0 && availableSort.length === 0 && (
              <span className="gs-empty">no fields</span>
            )}
          </div>
        </div>
                  </div>
                </>
              )}
            </div>
            <div className="modal-foot">
              <button
                type="button"
                className="col-move"
                onClick={closeExport}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary2"
                onClick={runExport}
                disabled={busy}
              >
                {busy ? (
                  <>
                    <span className="spinner" /> Working…
                  </>
                ) : (
                  <>Generate {MODAL_LABEL[exportTarget]} →</>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="rdl-actions">
        <button
          className="btn"
          onClick={() => setExportTarget("rdl")}
          disabled={loading || exporting || pdfExporting}
        >
          {loading ? (
            <>
              <span className="spinner" /> Generating…
            </>
          ) : (
            "Generate RDL"
          )}
        </button>
        <button
          className="btn btn-excel"
          onClick={() => setExportTarget("excel")}
          disabled={loading || exporting || pdfExporting}
          title="Run the SQL query and download the result rows as an Excel file"
        >
          {exporting ? (
            <>
              <span className="spinner" /> Exporting…
            </>
          ) : (
            "⬇ Excel"
          )}
        </button>
        <button
          className="btn btn-pdf"
          onClick={() => setExportTarget("pdf")}
          disabled={loading || exporting || pdfExporting}
          title="Run the SQL query and download the result rows as a PDF (uses the sketch layout, grouping and page orientation)"
        >
          {pdfExporting ? (
            <>
              <span className="spinner" /> Exporting…
            </>
          ) : (
            "⬇ PDF"
          )}
        </button>
      </div>
    </>
  );
}
