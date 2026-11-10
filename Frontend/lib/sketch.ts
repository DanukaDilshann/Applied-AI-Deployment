import {
  Sketch,
  Bindings,
  HeaderFooterBox,
  HFAlign,
  CellStyle,
  cellKey,
} from "./types";

// Deep-ish clone that is safe for the plain-JSON sketch/bindings shapes.
export function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

// ---------------------------------------------------------------------------
// Cell bindings (drag a SQL field onto a cell)
// ---------------------------------------------------------------------------
export function bindCell(
  bindings: Bindings,
  r: number,
  c: number,
  field: string
): Bindings {
  const next = { ...bindings };
  next[cellKey(r, c)] = field;
  return next;
}

export function unbindCell(bindings: Bindings, r: number, c: number): Bindings {
  const next = { ...bindings };
  delete next[cellKey(r, c)];
  return next;
}

export function setCellValue(
  sketch: Sketch,
  r: number,
  c: number,
  value: string
): Sketch {
  const next = clone(sketch);
  const trimmed = value === "" ? null : value;
  next.grid[r][c].value = trimmed;
  next.grid[r][c].isNum =
    trimmed !== null && trimmed !== "" && !isNaN(Number(trimmed));
  return next;
}

// Merge `patch` into one cell's style in an already-cloned sketch (mutates).
// A key whose patch value is undefined/null/"" is cleared, so the backend
// default takes over again.
function mergeCellStyle(cell: Sketch["grid"][number][number], patch: CellStyle) {
  const merged: CellStyle = { ...(cell.style || {}), ...patch };
  (Object.keys(merged) as (keyof CellStyle)[]).forEach((k) => {
    const v = merged[k];
    if (v === undefined || v === null || v === "") delete merged[k];
  });
  cell.style = Object.keys(merged).length ? merged : undefined;
}

// Apply a style patch to a single cell.
export function setCellStyle(
  sketch: Sketch,
  r: number,
  c: number,
  patch: CellStyle
): Sketch {
  return setCellsStyle(sketch, [{ r, c }], patch);
}

// Apply the same style patch to many cells in one pass (one clone, not N).
export function setCellsStyle(
  sketch: Sketch,
  cells: { r: number; c: number }[],
  patch: CellStyle
): Sketch {
  const next = clone(sketch);
  for (const { r, c } of cells) {
    if (r < 0 || r >= next.nrows || c < 0 || c >= next.ncols) continue;
    const cell = next.grid[r][c];
    if (cell.covered) continue;
    mergeCellStyle(cell, patch);
  }
  return next;
}

export function renameColumn(sketch: Sketch, c: number, name: string): Sketch {
  const next = clone(sketch);
  next.dataColumns[c] = name;
  return next;
}

// ---------------------------------------------------------------------------
// Binding-key remapping helpers
// ---------------------------------------------------------------------------
function remapCols(bindings: Bindings, fn: (c: number) => number | null): Bindings {
  const next: Bindings = {};
  for (const [key, field] of Object.entries(bindings)) {
    const [r, c] = key.split("_").map(Number);
    const nc = fn(c);
    if (nc === null) continue;
    next[cellKey(r, nc)] = field;
  }
  return next;
}
function remapRows(bindings: Bindings, fn: (r: number) => number | null): Bindings {
  const next: Bindings = {};
  for (const [key, field] of Object.entries(bindings)) {
    const [r, c] = key.split("_").map(Number);
    const nr = fn(r);
    if (nr === null) continue;
    next[cellKey(nr, c)] = field;
  }
  return next;
}

// ---------------------------------------------------------------------------
// COLUMN operations (keep colspan/covered consistent)
// ---------------------------------------------------------------------------
export function removeColumn(
  sketch: Sketch,
  bindings: Bindings,
  c: number
): { sketch: Sketch; bindings: Bindings } {
  if (sketch.ncols <= 1) return { sketch, bindings };
  const next = clone(sketch);

  for (let r = 0; r < next.nrows; r++) {
    const cell = next.grid[r][c];
    if (cell.covered) {
      // shrink the origin cell to the left that spans across column c
      for (let cc = c - 1; cc >= 0; cc--) {
        if (!next.grid[r][cc].covered) {
          if (next.grid[r][cc].colspan > 1) next.grid[r][cc].colspan -= 1;
          break;
        }
      }
    } else if (cell.colspan > 1 && c + 1 < next.ncols) {
      // push this origin one column to the right before we delete column c
      const right = next.grid[r][c + 1];
      right.value = cell.value;
      right.isNum = cell.isNum;
      right.colspan = cell.colspan - 1;
      right.rowspan = cell.rowspan;
      right.covered = false;
    }
    next.grid[r].splice(c, 1);
  }

  next.colWidths.splice(c, 1);
  next.dataColumns.splice(c, 1);
  next.ncols -= 1;

  return {
    sketch: next,
    bindings: remapCols(bindings, (col) =>
      col === c ? null : col > c ? col - 1 : col
    ),
  };
}

export function moveColumn(
  sketch: Sketch,
  bindings: Bindings,
  c: number,
  dir: -1 | 1
): { sketch: Sketch; bindings: Bindings } {
  const target = c + dir;
  if (target < 0 || target >= sketch.ncols) return { sketch, bindings };
  const next = clone(sketch);
  for (let r = 0; r < next.nrows; r++) {
    const tmp = next.grid[r][c];
    next.grid[r][c] = next.grid[r][target];
    next.grid[r][target] = tmp;
  }
  [next.colWidths[c], next.colWidths[target]] = [
    next.colWidths[target],
    next.colWidths[c],
  ];
  [next.dataColumns[c], next.dataColumns[target]] = [
    next.dataColumns[target],
    next.dataColumns[c],
  ];
  return {
    sketch: next,
    bindings: remapCols(bindings, (col) =>
      col === c ? target : col === target ? c : col
    ),
  };
}

// ---------------------------------------------------------------------------
// ROW operations (keep rowspan/covered consistent)
// ---------------------------------------------------------------------------
export function removeRow(
  sketch: Sketch,
  bindings: Bindings,
  r: number
): { sketch: Sketch; bindings: Bindings } {
  if (sketch.nrows <= 1) return { sketch, bindings };
  const next = clone(sketch);

  for (let c = 0; c < next.ncols; c++) {
    const cell = next.grid[r][c];
    if (cell.covered) {
      // shrink the origin cell above that spans across row r
      for (let rr = r - 1; rr >= 0; rr--) {
        if (!next.grid[rr][c].covered) {
          if (next.grid[rr][c].rowspan > 1) next.grid[rr][c].rowspan -= 1;
          break;
        }
      }
    } else if (cell.rowspan > 1 && r + 1 < next.nrows) {
      // push this origin one row down before we delete row r
      const below = next.grid[r + 1][c];
      below.value = cell.value;
      below.isNum = cell.isNum;
      below.rowspan = cell.rowspan - 1;
      below.colspan = cell.colspan;
      below.covered = false;
    }
  }

  next.grid.splice(r, 1);
  next.nrows -= 1;
  if (r < next.headerRows) next.headerRows = Math.max(0, next.headerRows - 1);
  if (r < next.dataHeaderRow)
    next.dataHeaderRow = Math.max(0, next.dataHeaderRow - 1);

  return {
    sketch: next,
    bindings: remapRows(bindings, (row) =>
      row === r ? null : row > r ? row - 1 : row
    ),
  };
}

export function moveRow(
  sketch: Sketch,
  bindings: Bindings,
  r: number,
  dir: -1 | 1
): { sketch: Sketch; bindings: Bindings } {
  const target = r + dir;
  if (target < 0 || target >= sketch.nrows) return { sketch, bindings };
  const next = clone(sketch);
  const tmp = next.grid[r];
  next.grid[r] = next.grid[target];
  next.grid[target] = tmp;
  return {
    sketch: next,
    bindings: remapRows(bindings, (row) =>
      row === r ? target : row === target ? r : row
    ),
  };
}

// ---------------------------------------------------------------------------
// Blank cell + span-origin helpers (used by insert/split)
// ---------------------------------------------------------------------------
function blankCell(): Sketch["grid"][number][number] {
  return { value: null, colspan: 1, rowspan: 1, covered: false, isNum: false };
}

// Origin column of the HORIZONTAL span containing (r,col): col itself if it is
// its own origin, the span's origin to the left, or null when `col` is covered
// by a vertical (rowspan) cover rather than a colspan.
function hOrigin(sketch: Sketch, r: number, col: number): number | null {
  const cell = sketch.grid[r][col];
  if (!cell.covered) return col;
  for (let oc = col - 1; oc >= 0; oc--) {
    const o = sketch.grid[r][oc];
    if (!o.covered) return oc + o.colspan - 1 >= col ? oc : null;
  }
  return null;
}

// Origin row of the VERTICAL span containing (row,c): symmetric to hOrigin.
function vOrigin(sketch: Sketch, row: number, c: number): number | null {
  const cell = sketch.grid[row][c];
  if (!cell.covered) return row;
  for (let or = row - 1; or >= 0; or--) {
    const o = sketch.grid[or][c];
    if (!o.covered) return or + o.rowspan - 1 >= row ? or : null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// INSERT a blank column at `at` (0..ncols). Existing columns at >= at shift
// right; a horizontal span straddling the insertion point grows by one.
// ---------------------------------------------------------------------------
export function insertColumn(
  sketch: Sketch,
  bindings: Bindings,
  at: number
): { sketch: Sketch; bindings: Bindings } {
  const next = clone(sketch);
  const pos = Math.max(0, Math.min(at, next.ncols));

  for (let r = 0; r < next.nrows; r++) {
    // Does a horizontal span cover both sides of the gap (pos-1 | pos)?
    let covered = false;
    if (pos > 0 && pos < next.ncols) {
      const origin = hOrigin(next, r, pos);
      if (origin !== null && origin < pos) {
        next.grid[r][origin].colspan += 1; // grow the straddling span
        covered = true;
      }
    }
    const cell = blankCell();
    cell.covered = covered;
    next.grid[r].splice(pos, 0, cell);
  }

  const wNeighbor =
    next.colWidths[pos] ?? next.colWidths[pos - 1] ?? 0.9;
  next.colWidths.splice(pos, 0, wNeighbor);
  next.dataColumns.splice(pos, 0, "");
  next.ncols += 1;

  return {
    sketch: next,
    bindings: remapCols(bindings, (col) => (col >= pos ? col + 1 : col)),
  };
}

// ---------------------------------------------------------------------------
// INSERT a blank row at `at` (0..nrows). Existing rows at >= at shift down;
// a vertical span straddling the insertion point grows by one.
// ---------------------------------------------------------------------------
export function insertRow(
  sketch: Sketch,
  bindings: Bindings,
  at: number
): { sketch: Sketch; bindings: Bindings } {
  const next = clone(sketch);
  const pos = Math.max(0, Math.min(at, next.nrows));

  const row: Sketch["grid"][number] = [];
  for (let c = 0; c < next.ncols; c++) {
    let covered = false;
    if (pos > 0 && pos < next.nrows) {
      const origin = vOrigin(next, pos, c);
      if (origin !== null && origin < pos) {
        next.grid[origin][c].rowspan += 1;
        covered = true;
      }
    }
    const cell = blankCell();
    cell.covered = covered;
    row.push(cell);
  }

  next.grid.splice(pos, 0, row);
  next.nrows += 1;
  if (pos <= next.headerRows) next.headerRows += 1;
  if (pos <= next.dataHeaderRow) next.dataHeaderRow += 1;

  return {
    sketch: next,
    bindings: remapRows(bindings, (r) => (r >= pos ? r + 1 : r)),
  };
}

// ---------------------------------------------------------------------------
// SPLIT a horizontally-merged cell: carve its right-most sub-column off into a
// new empty, bindable cell (in that row only). Needs colspan > 1 — use
// insertColumn for a single-width cell. Column indices don't change, so
// bindings are untouched.
// ---------------------------------------------------------------------------
export function splitCell(sketch: Sketch, r: number, c: number): Sketch {
  const cell = sketch.grid[r]?.[c];
  if (!cell || cell.covered || cell.colspan <= 1) return sketch;
  const next = clone(sketch);
  const origin = next.grid[r][c];
  const freedCol = c + origin.colspan - 1; // right-most covered sub-column
  origin.colspan -= 1;
  const freed = next.grid[r][freedCol];
  freed.covered = false;
  freed.value = null;
  freed.isNum = false;
  freed.colspan = 1;
  freed.rowspan = 1;
  return next;
}

// Short human-readable label for a row (first non-empty cell, else placeholder).
export function rowLabel(sketch: Sketch, r: number): string {
  for (let c = 0; c < sketch.ncols; c++) {
    const v = sketch.grid[r][c].value;
    if (v !== null && v !== "") {
      const s = String(v);
      return s.length > 22 ? s.slice(0, 22) + "…" : s;
    }
  }
  return "(empty row)";
}

// ---------------------------------------------------------------------------
// Header / footer text boxes
// ---------------------------------------------------------------------------
// Same px scale SketchTable uses for its <colgroup> (`Math.max(w * 96, 90)`),
// duplicated here so the header/footer strip's column guides line up with
// the real table underneath it.
const colPx = (w: number) => Math.max(w * 96, 90);

export function columnOffsets(sketch: Sketch): number[] {
  const offsets: number[] = [];
  let acc = 0;
  for (const w of sketch.colWidths) {
    offsets.push(acc);
    acc += colPx(w);
  }
  return offsets;
}

export function sketchWidth(sketch: Sketch): number {
  return sketch.colWidths.reduce((sum, w) => sum + colPx(w), 0);
}

// Rough width estimate so a box can be right/center-aligned without needing
// a DOM measurement round-trip. Includes room for the align/remove buttons
// that sit inline with the text.
export function estimateBoxWidth(text: string): number {
  return Math.min(280, Math.max(150, text.length * 7 + 28 + 84));
}

let hfSeq = 0;
export function newHeaderFooterBox(text: string): HeaderFooterBox {
  hfSeq += 1;
  return { id: `hf-${Date.now()}-${hfSeq}`, text, x: 0, align: null, col: null };
}

export function addPendingBox(
  pending: HeaderFooterBox[],
  text: string
): HeaderFooterBox[] {
  return [...pending, newHeaderFooterBox(text)];
}

export function removeBox(
  list: HeaderFooterBox[],
  id: string
): HeaderFooterBox[] {
  return list.filter((b) => b.id !== id);
}

export function upsertBox(
  list: HeaderFooterBox[],
  box: HeaderFooterBox
): HeaderFooterBox[] {
  const idx = list.findIndex((b) => b.id === box.id);
  if (idx === -1) return [...list, box];
  const next = list.slice();
  next[idx] = box;
  return next;
}

// Snap a raw drop x to the nearest column boundary within `threshold` px.
export function snapToColumn(
  sketch: Sketch,
  rawX: number,
  threshold = 14
): { x: number; col: number | null } {
  const offsets = columnOffsets(sketch);
  for (let c = 0; c < offsets.length; c++) {
    if (Math.abs(offsets[c] - rawX) <= threshold) {
      return { x: offsets[c], col: c };
    }
  }
  return { x: Math.max(0, rawX), col: null };
}

export function alignBox(
  sketch: Sketch,
  box: HeaderFooterBox,
  align: HFAlign
): HeaderFooterBox {
  const total = sketchWidth(sketch);
  const w = estimateBoxWidth(box.text);
  const x =
    align === "left" ? 0 : align === "right" ? Math.max(0, total - w) : Math.max(0, (total - w) / 2);
  return { ...box, x, align, col: null };
}

export function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: "application/xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// Decode a base64 payload (e.g. an .xlsx from the backend) and download it.
export function downloadBase64(
  filename: string,
  base64: string,
  mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
) {
  const raw = base64.includes(",") && base64.trim().toLowerCase().startsWith("data:")
    ? base64.split(",", 2)[1]
    : base64;
  const bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Download a file straight from a URL (e.g. an Azure Blob SAS URL) by
 * triggering a browser navigation. The blob's Content-Disposition (set in the
 * SAS) makes it save as `filename`. No fetch is used, so no storage CORS is
 * needed.
 */
export function downloadFromUrl(url: string, filename?: string) {
  const a = document.createElement("a");
  a.href = url;
  if (filename) a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/** Find distinct @parameter names in a SQL string (e.g. ["@Period", "@From"]). */
export function findSqlParams(sql: string): string[] {
  const matches = sql.match(/@[A-Za-z_][A-Za-z0-9_]*/g) || [];
  return Array.from(new Set(matches));
}
