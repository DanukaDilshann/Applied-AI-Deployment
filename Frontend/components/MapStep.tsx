"use client";

import { useEffect, useRef, useState } from "react";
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
  ReportParam,
  PreviewResponse,
  PreviewCell,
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

// ---------------------------------------------------------------------------
// Preview display: sort the query rows and (when grouping is on) insert group
// header + numeric-subtotal rows, mirroring the "combined" export style so the
// user sees roughly what the download will contain.
// ---------------------------------------------------------------------------
type DisplayRow =
  | { kind: "group"; label: string }
  | { kind: "data"; cells: PreviewCell[] }
  | { kind: "subtotal"; cells: (PreviewCell | null)[] };

function fmtCell(v: PreviewCell): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number")
    return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
  return String(v);
}

function cmpCell(a: PreviewCell, b: PreviewCell): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1; // nulls last
  if (b == null) return -1;
  const na = Number(a);
  const nb = Number(b);
  if (a !== "" && b !== "" && !isNaN(na) && !isNaN(nb)) return na - nb;
  return String(a).toLowerCase().localeCompare(String(b).toLowerCase());
}

function buildPreviewDisplay(
  columns: { name: string }[],
  rows: PreviewCell[][],
  groupFields: string[],
  sortFields: SortField[]
): DisplayRow[] {
  const idxOf = new Map<string, number>();
  columns.forEach((c, i) => idxOf.set(c.name.toLowerCase(), i));

  const gIdx = groupFields
    .map((f) => idxOf.get(f.toLowerCase()))
    .filter((i): i is number => i != null);
  const sIdx = sortFields
    .map((s) => ({ i: idxOf.get(s.field.toLowerCase()), dir: s.dir }))
    .filter((x): x is { i: number; dir: SortDir } => x.i != null);

  // Which columns are numeric (for subtotals): every present value is a number.
  const numeric = columns.map((_, i) => {
    let seen = false;
    for (const r of rows) {
      const v = r[i];
      if (v == null || v === "") continue;
      if (isNaN(Number(v))) return false;
      seen = true;
    }
    return seen;
  });

  // Sort: group fields first (ascending), then the sort fields; stable.
  const sorted = rows
    .map((r, i) => ({ r, i }))
    .sort((A, B) => {
      for (const i of gIdx) {
        const c = cmpCell(A.r[i], B.r[i]);
        if (c) return c;
      }
      for (const s of sIdx) {
        const c = cmpCell(A.r[s.i], B.r[s.i]);
        if (c) return s.dir === "desc" ? -c : c;
      }
      return A.i - B.i;
    })
    .map((x) => x.r);

  if (gIdx.length === 0)
    return sorted.map((cells) => ({ kind: "data", cells }));

  const out: DisplayRow[] = [];
  const keyOf = (r: PreviewCell[]) =>
    gIdx.map((i) => String(r[i] ?? "")).join("\u0001");
  const labelOf = (r: PreviewCell[]) =>
    groupFields
      .map((f, k) => `${f}: ${r[gIdx[k]] ?? ""}`)
      .join("     ·     ");

  let bucket: PreviewCell[][] = [];
  const flush = () => {
    if (!bucket.length) return;
    const sub: (PreviewCell | null)[] = columns.map((_, i) =>
      numeric[i]
        ? bucket.reduce(
            (acc, r) => acc + (r[i] == null || r[i] === "" ? 0 : Number(r[i])),
            0
          )
        : null
    );
    out.push({ kind: "subtotal", cells: sub });
    bucket = [];
  };

  let curKey: string | null = null;
  for (const r of sorted) {
    const k = keyOf(r);
    if (k !== curKey) {
      flush();
      out.push({ kind: "group", label: labelOf(r) });
      curKey = k;
    }
    out.push({ kind: "data", cells: r });
    bucket.push(r);
  }
  flush();
  return out;
}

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
  /** Report parameters (names + types) to prompt for in the preview popup. */
  reportParams: ReportParam[];
  /** Latest preview result (or null before the first run). */
  previewData: PreviewResponse | null;
  previewLoading: boolean;
  previewError: string | null;
  /** Run the query with these parameter values and refresh the preview. */
  onRunPreview: (paramValues: Record<string, string>) => void;
  /** Download Excel / PDF with the given parameter values + current group/sort. */
  onDownloadExcel: (paramValues: Record<string, string>) => void;
  onDownloadPdf: (paramValues: Record<string, string>) => void;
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
  reportParams,
  previewData,
  previewLoading,
  previewError,
  onRunPreview,
  onDownloadExcel,
  onDownloadPdf,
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

  // ---- Preview popup (run → review → download Excel/PDF) ----
  const [previewOpen, setPreviewOpen] = useState(false);
  // Once the data loads, the parameters + grouping/sorting controls collapse so
  // the table fills the popup. The user can expand them again to edit.
  const [controlsCollapsed, setControlsCollapsed] = useState(false);
  // Parameter values entered in the popup, keyed by bare param name.
  const [pvParams, setPvParams] = useState<Record<string, string>>({});
  const setPvParam = (name: string, val: string) =>
    setPvParams((prev) => ({ ...prev, [name]: val }));

  const openPreview = () => {
    // Seed from the panel defaults, keeping anything already typed.
    const seeded: Record<string, string> = {};
    for (const p of reportParams)
      seeded[p.name] = pvParams[p.name] ?? p.defaultValue ?? "";
    setPvParams(seeded);
    setControlsCollapsed(false); // show controls first; auto-folds once loaded
    setPreviewOpen(true);
    onRunPreview(seeded);
  };
  const refreshPreview = () => onRunPreview(pvParams);
  const closePreview = () => setPreviewOpen(false);

  // Collapse the controls the moment a preview run finishes successfully.
  const wasPreviewLoading = useRef(false);
  useEffect(() => {
    if (
      previewOpen &&
      wasPreviewLoading.current &&
      !previewLoading &&
      previewData?.ok
    ) {
      setControlsCollapsed(true);
    }
    wasPreviewLoading.current = previewLoading;
  }, [previewLoading, previewData, previewOpen]);

  // Short summary of the current params + grouping/sorting for the folded bar.
  const paramSummary = reportParams
    .map((p) => `${p.prompt || p.name}: ${pvParams[p.name] || "—"}`)
    .join("     ·     ");

  const busy = loading || exporting || pdfExporting;

  // Sorted + grouped display rows for the preview table.
  const displayRows =
    previewData?.ok && previewData.columns && previewData.rows
      ? buildPreviewDisplay(
          previewData.columns,
          previewData.rows,
          groupFields,
          sortFields
        )
      : [];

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

      {/* Preview popup — run the query with the current parameters + grouping /
          sorting, review the data, then download Excel or PDF from here. */}
      {previewOpen && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          onClick={closePreview}
        >
          <div
            className="modal-card modal-card--wide"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h3 className="modal-title">Preview &amp; download</h3>
              <button
                type="button"
                className="modal-x"
                aria-label="Close"
                onClick={closePreview}
              >
                ×
              </button>
            </div>

            <div className="modal-body pv-body">
              {controlsCollapsed ? (
                <div className="pv-collapsedbar">
                  <div className="pv-collapsed-summary">
                    {paramSummary && (
                      <span className="pv-sum-params">{paramSummary}</span>
                    )}
                    {(groupFields.length > 0 || sortFields.length > 0) && (
                      <span className="pv-sum-gs">
                        {groupFields.length > 0 &&
                          `${groupFields.length} group`}
                        {groupFields.length > 0 && sortFields.length > 0 && " · "}
                        {sortFields.length > 0 && `${sortFields.length} sort`}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="pv-expand"
                    onClick={() => setControlsCollapsed(false)}
                  >
                    ✎ Edit parameters &amp; options ▾
                  </button>
                </div>
              ) : (
                <>
              {/* --- Parameters --- */}
              {reportParams.length > 0 && (
                <div className="pv-controls">
                  <div className="pv-controls__head">Parameters</div>
                  <div className="pv-params">
                    {reportParams.map((p) => (
                      <label className="pv-param" key={p.name}>
                        <span className="pv-param__name" title={"@" + p.name}>
                          {p.prompt || p.name}
                        </span>
                        {p.type === "Boolean" ? (
                          <select
                            className="pv-input"
                            value={pvParams[p.name] ?? ""}
                            onChange={(e) => setPvParam(p.name, e.target.value)}
                          >
                            <option value="">—</option>
                            <option value="true">true</option>
                            <option value="false">false</option>
                          </select>
                        ) : (
                          <input
                            className="pv-input"
                            type={
                              p.type === "Date"
                                ? "date"
                                : p.type === "Number"
                                ? "number"
                                : "text"
                            }
                            value={pvParams[p.name] ?? ""}
                            placeholder={p.type === "Text" ? "value" : ""}
                            onChange={(e) => setPvParam(p.name, e.target.value)}
                          />
                        )}
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {/* --- Group by / Sort by --- */}
              <div className="pv-controls">
                <div className="pv-controls__head">Grouping &amp; sorting</div>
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
                      {groupFields.length === 0 &&
                        availableGroup.length === 0 && (
                          <span className="gs-empty">no fields</span>
                        )}
                    </div>
                    {groupFields.length > 0 && (
                      <select
                        className="gs-mode"
                        value={outputMode}
                        onChange={(e) =>
                          setOutputMode(e.target.value as OutputMode)
                        }
                        title="How groups are rendered in the download"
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
                          <span className="gs-chip__name" title={s.field}>
                            {s.field}
                          </span>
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
                      {sortFields.length === 0 &&
                        availableSort.length === 0 && (
                          <span className="gs-empty">no fields</span>
                        )}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="pv-refresh"
                  onClick={refreshPreview}
                  disabled={previewLoading}
                >
                  {previewLoading ? (
                    <>
                      <span className="spinner" /> Running…
                    </>
                  ) : (
                    "↻ Refresh preview"
                  )}
                </button>
              </div>
                </>
              )}

              {/* --- Data preview --- */}
              <div
                className={
                  "pv-result" + (controlsCollapsed ? " pv-result--tall" : "")
                }
              >
                {previewError ? (
                  <div className="pv-error">{previewError}</div>
                ) : previewLoading && !previewData ? (
                  <div className="pv-empty">
                    <span className="spinner" /> Running query…
                  </div>
                ) : previewData?.ok && previewData.columns ? (
                  <>
                    <div className="pv-meta">
                      {previewData.rowCount ?? 0} row
                      {previewData.rowCount === 1 ? "" : "s"}
                      {previewData.truncated
                        ? ` · showing first ${previewData.rows?.length ?? 0}`
                        : ""}
                    </div>
                    <div className="pv-tablewrap">
                      <table className="pv-table">
                        <thead>
                          <tr>
                            {previewData.columns.map((c) => (
                              <th key={c.name}>{c.name}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {displayRows.map((row, ri) => {
                            const ncols = previewData.columns!.length;
                            if (row.kind === "group") {
                              return (
                                <tr className="pv-grouprow" key={"g" + ri}>
                                  <td colSpan={ncols}>{row.label}</td>
                                </tr>
                              );
                            }
                            if (row.kind === "subtotal") {
                              return (
                                <tr className="pv-subtotal" key={"s" + ri}>
                                  {row.cells.map((v, ci) => (
                                    <td key={ci}>
                                      {v == null
                                        ? ci === 0
                                          ? "Subtotal"
                                          : ""
                                        : fmtCell(v)}
                                    </td>
                                  ))}
                                </tr>
                              );
                            }
                            return (
                              <tr key={"d" + ri}>
                                {row.cells.map((v, ci) => (
                                  <td key={ci}>{fmtCell(v)}</td>
                                ))}
                              </tr>
                            );
                          })}
                          {displayRows.length === 0 && (
                            <tr>
                              <td
                                className="pv-norows"
                                colSpan={previewData.columns.length}
                              >
                                No rows for these parameters.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </>
                ) : (
                  <div className="pv-empty">Run the preview to see data.</div>
                )}
              </div>
            </div>

            <div className="modal-foot">
              <button type="button" className="col-move" onClick={closePreview}>
                Close
              </button>
              <button
                type="button"
                className="btn btn-excel"
                onClick={() => onDownloadExcel(pvParams)}
                disabled={busy}
                title="Download the full result as an Excel file"
              >
                {exporting ? (
                  <>
                    <span className="spinner" /> Excel…
                  </>
                ) : (
                  "⬇ Excel"
                )}
              </button>
              <button
                type="button"
                className="btn btn-pdf"
                onClick={() => onDownloadPdf(pvParams)}
                disabled={busy}
                title="Download the full result as a PDF"
              >
                {pdfExporting ? (
                  <>
                    <span className="spinner" /> PDF…
                  </>
                ) : (
                  "⬇ PDF"
                )}
              </button>
            </div>
          </div>
        </div>
      )}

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
            "Generate RDL"
          )}
        </button>
        <button
          className="btn btn-preview"
          onClick={openPreview}
          disabled={loading || exporting || pdfExporting}
          title="Run the query, review the data, then download Excel or PDF"
        >
          👁 Preview &amp; download
        </button>
      </div>
    </>
  );
}
