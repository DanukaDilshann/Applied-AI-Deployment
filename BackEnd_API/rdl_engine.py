#!/usr/bin/env python3
"""
rdl_engine.py
=============
Server-side engine for the RDL Builder. Two responsibilities:

  1. parse_to_sketch(file_bytes, filename)  -> dict   (JSON-safe "sketch")
     Reads an .xlsx/.xls/.csv upload and produces the same sketch structure
     the browser used to build in JavaScript: grid of cells (value / colspan /
     rowspan / covered / isNum), column widths in inches, and the detected
     title/header/detail structure.

  2. generate_rdl(sketch, bindings, sql)    -> str     (RDL XML)
     Takes a (possibly edited) sketch, the field bindings the user created by
     dragging fields onto cells (keyed "row_col" -> fieldName), the parsed SQL
     field list, and the raw SQL, and emits a valid SSRS RDL 2016 document.
     Any cell may carry a binding; rows containing a binding become the
     repeating detail band.

This is the single source of truth for both parsing and RDL generation; the
frontend only renders and edits the sketch.
"""

import io
import re
import csv
import xml.sax.saxutils as sx

try:
    import openpyxl
    from openpyxl.utils import get_column_letter
except ImportError:                       # pragma: no cover
    openpyxl = None

# --------------------------------------------------------------------------- #
# Geometry constants (kept identical to the frontend port)
# --------------------------------------------------------------------------- #
DEFAULT_COL_WIDTH = 8.43
CHAR_WIDTH_TO_INCH = 0.0959
ROW_H = 0.20
TITLE_H = 0.28

RDL_NS = "http://schemas.microsoft.com/sqlserver/reporting/2016/01/reportdefinition"
RD_NS = "http://schemas.microsoft.com/SQLServer/reporting/reportdesigner"


# --------------------------------------------------------------------------- #
# Small helpers
# --------------------------------------------------------------------------- #
def esc(text):
    if text is None:
        return ""
    return sx.escape(str(text), {'"': "&quot;"})


def inch(v):
    return "{:.4f}in".format(v)


def col_width_to_inch(width):
    if not width or width <= 0:
        width = DEFAULT_COL_WIDTH
    return round(width * CHAR_WIDTH_TO_INCH, 4)


def is_number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def safe_field_name(text):
    out = []
    for ch in str(text):
        if ch.isalnum():
            out.append(ch)
        elif ch in " -/.()":
            out.append("_")
    name = "".join(out).strip("_")
    while "__" in name:
        name = name.replace("__", "_")
    if name and name[0].isdigit():
        name = "F_" + name
    return name or ""


def cell_key(r, c):
    return "{}_{}".format(r, c)


# --------------------------------------------------------------------------- #
# 1) PARSE  ->  sketch dict
# --------------------------------------------------------------------------- #
def _blank_cell(value=None):
    return {
        "value": value,
        "colspan": 1,
        "rowspan": 1,
        "covered": False,
        "isNum": is_number(value),
    }


def _read_xlsx(file_bytes, sheet_name=None):
    if openpyxl is None:
        raise RuntimeError("openpyxl is required to read Excel files.")
    wb = openpyxl.load_workbook(io.BytesIO(file_bytes), data_only=True)
    ws = wb[sheet_name] if sheet_name else wb.active
    nrows = ws.max_row or 0
    ncols = ws.max_column or 0

    grid = [[_blank_cell(None) for _ in range(ncols)] for _ in range(nrows)]
    for r in range(1, nrows + 1):
        for c in range(1, ncols + 1):
            v = ws.cell(row=r, column=c).value
            if isinstance(v, str) and v.strip() == "":
                v = None
            grid[r - 1][c - 1] = _blank_cell(v)

    for mr in ws.merged_cells.ranges:
        min_c, min_r, max_c, max_r = mr.bounds
        anchor = grid[min_r - 1][min_c - 1]
        anchor["colspan"] = (max_c - min_c) + 1
        anchor["rowspan"] = (max_r - min_r) + 1
        for rr in range(min_r, max_r + 1):
            for cc in range(min_c, max_c + 1):
                if rr == min_r and cc == min_c:
                    continue
                grid[rr - 1][cc - 1]["covered"] = True

    col_widths = []
    for c in range(1, ncols + 1):
        dim = ws.column_dimensions.get(get_column_letter(c))
        w = dim.width if dim and dim.width else DEFAULT_COL_WIDTH
        col_widths.append(col_width_to_inch(w))

    return {"name": ws.title, "nrows": nrows, "ncols": ncols,
            "grid": grid, "colWidths": col_widths}


def _read_csv(file_bytes):
    text = file_bytes.decode("utf-8-sig", errors="replace")
    rows = list(csv.reader(io.StringIO(text)))
    if not rows:
        raise RuntimeError("CSV file is empty.")
    ncols = max(len(r) for r in rows)
    nrows = len(rows)
    grid = [[_blank_cell(None) for _ in range(ncols)] for _ in range(nrows)]
    for r, row in enumerate(rows):
        for c in range(ncols):
            raw = row[c] if c < len(row) else ""
            if raw == "":
                val = None
            else:
                try:
                    val = float(raw) if ("." in raw or "e" in raw.lower()) else int(raw)
                except ValueError:
                    val = raw
            grid[r][c] = _blank_cell(val)
    return {"name": "Sheet1", "nrows": nrows, "ncols": ncols,
            "grid": grid, "colWidths": [col_width_to_inch(DEFAULT_COL_WIDTH)] * ncols}


# --------------------------------------------------------------------------- #
# PDF  ->  sketch grid
# --------------------------------------------------------------------------- #
# A PDF is treated the same way as an Excel sketch: a layout template. Bordered
# forms (e.g. the APIT T-10 certificate) are the common case, so we reconstruct
# the form's cell grid from the ruling lines pdfplumber detects, deriving
# colspan/rowspan from each cell's bounding box. Only digital (text-layer) PDFs
# are supported; scanned images have no extractable text and raise a clear error.
PT_PER_INCH = 72.0


def _cluster_bounds(values, tol):
    """Collapse near-equal coordinates into a sorted list of boundaries."""
    out = []
    for v in sorted(values):
        if not out or v - out[-1] > tol:
            out.append(v)
    return out


def _nearest_index(bounds, v):
    """Index of the boundary in `bounds` closest to coordinate `v`."""
    best, best_d = 0, None
    for i, b in enumerate(bounds):
        d = abs(b - v)
        if best_d is None or d < best_d:
            best_d, best = d, i
    return best


# Characters that make up a dotted / underscore fill-in leader ("……", "____").
_LEADER_CHARS = set("._·•…‥⋯∙＿．")


def _is_leader(text):
    """True if a word is a fill-in blank drawn as a run of leader glyphs.

    U+FFFD replacement chars (what corrupted Sinhala/Tamil glyphs decode to)
    are ignored, so a run of mojibake is never mistaken for a blank field; we
    require at least four real leader glyphs that dominate the remaining text.
    """
    core = text.replace("�", "").replace(" ", "")
    dots = sum(1 for ch in core if ch in _LEADER_CHARS)
    return dots >= 4 and dots >= 0.8 * max(1, len(core))


_LEADER_RUN = re.compile("[" + re.escape("".join(_LEADER_CHARS)) + "]{2,}")
_LEADER_EDGE = "".join(_LEADER_CHARS) + " "


def _script_of(ch):
    """Writing system of a character, or None for script-neutral glyphs.

    Digits, punctuation and whitespace are neutral so they stay attached to the
    language run around them (e.g. the dots in "බ. සෙ. හ." stay Sinhala).
    """
    o = ord(ch)
    if 0x0D80 <= o <= 0x0DFF:
        return "sinhala"
    if 0x0B80 <= o <= 0x0BFF:
        return "tamil"
    if (0x41 <= o <= 0x5A) or (0x61 <= o <= 0x7A) or (0x00C0 <= o <= 0x024F):
        return "latin"
    return None


def _split_scripts(line):
    """Break one physical line into separate lines per writing system.

    Trilingual form labels (Sinhala / Tamil / English) are often emitted on a
    single line by pdfplumber; splitting at each script transition puts each
    language on its own line, which is how the form actually reads.
    """
    runs, cur, cur_s = [], [], None
    for ch in line:
        s = _script_of(ch)
        if s is not None and cur_s is not None and s != cur_s:
            runs.append("".join(cur))
            cur, cur_s = [ch], s
        else:
            cur.append(ch)
            if s is not None:
                cur_s = s
    if cur:
        runs.append("".join(cur))
    return [r.strip() for r in runs if r.strip()]


def _clean_lines(txt):
    """Collapse whitespace, strip dotted-leader noise, and stack languages.

    Runs of leader glyphs (the dotted fill-in lines) are removed, any line left
    with nothing but stray dots is dropped, and each remaining line is split at
    its script boundaries so Sinhala / Tamil / English each land on their own
    line instead of running together.
    """
    out = []
    for ln in (txt or "").splitlines():
        ln = _LEADER_RUN.sub(" ", ln)
        ln = " ".join(ln.split()).strip(_LEADER_EDGE)
        if not ln or all(ch in _LEADER_CHARS for ch in ln.replace(" ", "")):
            continue
        out.extend(_split_scripts(ln))
    return "\n".join(out) or None


def _cell_segments(x0, x1, top, bottom, leaders, tol):
    """Split a cell's x-range into (sx0, sx1, is_blank) segments.

    A fill-in blank (dotted leader) inside the cell becomes its own empty,
    bindable segment; the text on either side of it stays as label segments.
    Cells with no leader yield a single label segment spanning the full width.
    """
    inside = sorted(
        (w for w in leaders
         if w["x0"] >= x0 - tol and w["x1"] <= x1 + tol
         and w["top"] >= top - tol and w["bottom"] <= bottom + tol),
        key=lambda w: w["x0"])
    segs, cur = [], x0
    for w in inside:
        if w["x0"] - cur > tol:
            segs.append((cur, w["x0"], False))     # label text before the blank
        segs.append((max(cur, w["x0"]), w["x1"], True))   # the blank itself
        cur = max(cur, w["x1"])
    if x1 - cur > tol:
        segs.append((cur, x1, False))              # trailing label text
    return segs or [(x0, x1, False)]


def _pdf_table_to_grid(page, table, tol=3.0):
    """Convert a detected pdfplumber table into the sketch grid structure.

    The set of distinct cell x/y edges becomes the master column/row
    boundaries; each cell is placed at the boundary it starts on and spans as
    many columns/rows as its bounding box crosses (colspan/rowspan), with the
    covered interior cells flagged exactly like merged Excel ranges.

    Fill-in blanks on these forms are not bordered cells — they are drawn as
    dotted-leader text. We detect those leaders and carve each one into its own
    empty, bindable cell, so a "Label …………" row arrives already split into a
    label cell + a value cell instead of one unusable merged block.
    """
    raw = [c for c in table.cells if c]
    xs = _cluster_bounds([c[0] for c in raw] + [c[2] for c in raw], tol)
    ys = _cluster_bounds([c[1] for c in raw] + [c[3] for c in raw], tol)
    if len(xs) < 2 or len(ys) < 2:
        return None

    words = page.extract_words(x_tolerance=1.5, y_tolerance=2.0)
    leaders = [w for w in words if _is_leader(w["text"])]
    # Promote every leader edge to a real column boundary so the blank it marks
    # gets its own column instead of being swallowed by the label's colspan.
    xs = _cluster_bounds(
        xs + [w["x0"] for w in leaders] + [w["x1"] for w in leaders], tol)
    ncols, nrows = len(xs) - 1, len(ys) - 1
    if ncols < 1 or nrows < 1:
        return None

    placed, anchors = [], set()
    for (x0, top, x1, bottom) in raw:
        r0, r1 = _nearest_index(ys, top), _nearest_index(ys, bottom)
        if r0 >= nrows:
            continue
        rowspan = max(1, min(r1, nrows) - r0)
        for (sx0, sx1, is_blank) in _cell_segments(x0, x1, top, bottom, leaders, tol):
            c0, c1 = _nearest_index(xs, sx0), _nearest_index(xs, sx1)
            if c0 >= ncols or (r0, c0) in anchors:
                continue
            colspan = max(1, min(c1, ncols) - c0)
            if is_blank:
                txt = None                         # an empty cell to bind to
            else:
                txt = _clean_lines(
                    page.crop((sx0, top, sx1, bottom)).extract_text(x_tolerance=1.5))
            placed.append((r0, c0, colspan, rowspan, txt))
            anchors.add((r0, c0))

    grid = [[_blank_cell(None) for _ in range(ncols)] for _ in range(nrows)]
    for (r0, c0, colspan, rowspan, txt) in placed:
        anchor = grid[r0][c0]
        anchor["value"] = txt
        anchor["isNum"] = is_number(txt)
        anchor["colspan"] = colspan
        anchor["rowspan"] = rowspan
        for rr in range(r0, min(r0 + rowspan, nrows)):
            for cc in range(c0, min(c0 + colspan, ncols)):
                if (rr, cc) == (r0, c0) or (rr, cc) in anchors:
                    continue
                grid[rr][cc]["covered"] = True

    col_widths = [round((xs[i + 1] - xs[i]) / PT_PER_INCH, 4) for i in range(ncols)]
    return {"name": "PDF", "nrows": nrows, "ncols": ncols,
            "grid": grid, "colWidths": col_widths}


def _pdf_words_to_grid(page, row_tol=3.0, col_tol=12.0):
    """Fallback for PDFs with no ruling lines: cluster words into a grid.

    Rows come from clustering word tops; columns from clustering word left
    edges across the whole page. Words landing in the same cell are joined.
    """
    words = page.extract_words(x_tolerance=1.5, y_tolerance=2.0)
    if not words:
        raise RuntimeError(
            "No extractable text found in the PDF. Scanned/image-only PDFs are "
            "not supported — please upload a digital (text-based) PDF.")

    row_bounds = _cluster_bounds([w["top"] for w in words], row_tol)
    col_bounds = _cluster_bounds([w["x0"] for w in words], col_tol)
    nrows, ncols = len(row_bounds), len(col_bounds)

    buckets = {}
    for w in words:
        r = _nearest_index(row_bounds, w["top"])
        c = _nearest_index(col_bounds, w["x0"])
        buckets.setdefault((r, c), []).append((w["x0"], w["text"]))

    grid = [[_blank_cell(None) for _ in range(ncols)] for _ in range(nrows)]
    for (r, c), parts in buckets.items():
        parts.sort()
        txt = " ".join(p[1] for p in parts).strip() or None
        grid[r][c]["value"] = txt
        grid[r][c]["isNum"] = is_number(txt)

    page_w = float(page.width) / PT_PER_INCH
    col_widths = [round(page_w / ncols, 4)] * ncols if ncols else []
    return {"name": "PDF", "nrows": nrows, "ncols": ncols,
            "grid": grid, "colWidths": col_widths}


def _read_pdf(file_bytes):
    """Parse a digital PDF into a sketch grid (largest detected form/table)."""
    try:
        import pdfplumber
    except ImportError:                       # pragma: no cover
        raise RuntimeError("pdfplumber is required to read PDF files.")

    with pdfplumber.open(io.BytesIO(file_bytes)) as pdf:
        if not pdf.pages:
            raise RuntimeError("The PDF has no pages.")

        # Pick the largest bordered table across all pages — for a form that is
        # the whole certificate; data-less decorations have too few cells.
        best = None  # (area, page, table)
        for page in pdf.pages:
            for t in page.find_tables():
                if len([c for c in t.cells if c]) < 2:
                    continue
                x0, top, x1, bottom = t.bbox
                area = (x1 - x0) * (bottom - top)
                if best is None or area > best[0]:
                    best = (area, page, t)

        if best is not None:
            sk = _pdf_table_to_grid(best[1], best[2])
            if sk is not None:
                return sk

        # No usable table (a PDF drawn without ruling lines) — fall back to
        # clustering the first page's words into a grid.
        return _pdf_words_to_grid(pdf.pages[0])


def _row_stats(grid, r, ncols):
    """Counts for row r: (#visible non-empty, #numeric, #text, #merged-span)."""
    visible = [c for c in grid[r] if not c["covered"] and c["value"] is not None]
    numeric = sum(1 for c in visible if c["isNum"])
    text = len(visible) - numeric
    merged = sum(1 for c in grid[r]
                 if not c["covered"] and (c["colspan"] > 1 or c["rowspan"] > 1))
    return len(visible), numeric, text, merged


def detect_structure(sk):
    """Populate headerRows, dataHeaderRow, dataColumns on a sketch dict.

    Two layouts are handled:
      * "data present"   - a real numeric-ish data row exists; header ends
                           just above the first such row (original heuristic).
      * "empty template" - a blank grid whose only content is a stacked/merged
                           caption block (e.g. Factory | Total Approved Cadre
                           spanning Direct/Indirect/Total). Here we find the
                           BOTTOM of that caption block; data begins on the
                           row right after the last caption row.
    """
    grid, nrows, ncols = sk["grid"], sk["nrows"], sk["ncols"]

    # --- Pass 1: is there a genuine data row (numeric-majority)? -------------
    first_data = None
    for r in range(nrows):
        visible, numeric, _text, _merged = _row_stats(grid, r, ncols)
        if visible >= 2 and numeric >= max(1, int(visible * 0.5)):
            first_data = r
            break

    if first_data is not None:
        # Header caption row = last text row above the data.
        header_row = None
        for r in range(first_data - 1, -1, -1):
            visible, _numeric, text, _m = _row_stats(grid, r, ncols)
            if visible and text:
                header_row = r
                break
        if header_row is None:
            header_row = max(0, first_data - 1)
        sk["headerRows"] = first_data
        sk["dataHeaderRow"] = header_row
        _assign_columns(sk, header_row)
        return sk

    # --- Pass 2: empty template — locate the caption block -------------------
    # Header captions are the FIRST contiguous run of text rows. Rows above
    # them that are single-cell (report title / subtitle spanning nothing)
    # are skipped: a caption block row typically has 2+ labels or a merged
    # group header. Data begins right after the last caption row of that run.
    def is_caption(r):
        visible, _n, text, merged = _row_stats(grid, r, ncols)
        # A caption row: multiple text labels, OR a merged group header,
        # OR sits directly above/below another caption (handled by the walk).
        return (text >= 2) or (text >= 1 and merged >= 1)

    def is_title(r):
        visible, _n, text, merged = _row_stats(grid, r, ncols)
        return visible == 1 and text == 1 and merged == 0

    header_top = None
    for r in range(nrows):
        if is_caption(r):
            header_top = r
            break
        # allow leading title/subtitle rows before the caption block
        if is_title(r) or _row_stats(grid, r, ncols)[0] == 0:
            continue
        # any other content row: treat as start of captions
        if _row_stats(grid, r, ncols)[0] >= 1:
            header_top = r
            break

    if header_top is not None:
        last_caption = header_top
        for r in range(header_top, nrows):
            visible, numeric, text, merged = _row_stats(grid, r, ncols)
            if visible == 0:
                break                     # blank row ends the header block
            if numeric and not text:
                break                     # a pure data row ends it
            if text:
                last_caption = r          # still inside caption block
        header_bottom = last_caption
        first_data = min(header_bottom + 1, nrows)
    else:
        first_data = nrows
        for r in range(nrows):
            if any(c["value"] is not None and not c["covered"] for c in grid[r]):
                first_data = r + 1
                break
        header_bottom = max(0, first_data - 1)

    sk["headerRows"] = first_data
    sk["dataHeaderRow"] = header_bottom
    _assign_columns(sk, header_bottom)
    return sk


def _assign_columns(sk, header_row):
    """Build unique dataColumns names from the caption row `header_row`."""
    grid, nrows, ncols = sk["grid"], sk["nrows"], sk["ncols"]

    used, caps = set(), []
    for c in range(ncols):
        cell = grid[header_row][c] if header_row < nrows else None
        cap = cell["value"] if (cell and cell["value"] is not None and not cell["covered"]) else None
        if cap is None:
            cap = "Col{}".format(c + 1)
        base = safe_field_name(str(cap).strip()) or "Col{}".format(c + 1)
        name, i = base, 1
        while name in used:
            i += 1
            name = "{}_{}".format(base, i)
        used.add(name)
        caps.append(name)
    sk["dataColumns"] = caps
    return sk


def parse_to_sketch(file_bytes, filename, sheet_name=None):
    ext = (filename.rsplit(".", 1)[-1] if "." in filename else "").lower()
    if ext in ("xlsx", "xls", "xlsm"):
        sk = _read_xlsx(file_bytes, sheet_name)
    elif ext in ("csv", "tsv"):
        sk = _read_csv(file_bytes)
    elif ext == "pdf":
        sk = _read_pdf(file_bytes)
    else:
        raise RuntimeError("Unsupported file type: .{}".format(ext))
    detect_structure(sk)
    base = filename.rsplit(".", 1)[0] if "." in filename else filename
    sk["baseName"] = safe_field_name(base) or "report"
    return sk


# --------------------------------------------------------------------------- #
# 2) GENERATE  ->  RDL xml
# --------------------------------------------------------------------------- #
def _make_textbox(name, value, is_num, bold, detail=False, style=None):
    """Build one <Textbox>.

    `style` is the optional per-cell style dict the frontend's style toolbar
    produced (fontFamily / fontSize / bold / color / backgroundColor / align).
    Any key it sets overrides the engine's built-in default below; anything it
    leaves unset keeps the original behaviour, so untouched cells render exactly
    as they did before this feature existed.
    """
    style = style if isinstance(style, dict) else {}

    align = "Right" if is_num else "Left"
    if style.get("align") in ("Left", "Center", "Right"):
        align = style["align"]

    weight = "Bold" if (bold or style.get("bold")) else "Normal"
    fmt = "#,0.00" if is_num else ""
    fmt_xml = "<Format>{}</Format>".format(esc(fmt)) if fmt else ""
    val = esc(value) if value is not None else ""

    # Detail (repeating data) cells default to Courier New 11pt; header/static
    # cells default to Arial 9pt. A toolbar choice overrides either.
    font_family = style.get("fontFamily") or ("Courier New" if detail else "Arial")
    font_size = style.get("fontSize") or ("11pt" if detail else "9pt")

    color_xml = ""
    if style.get("color"):
        color_xml = "<Color>{}</Color>".format(esc(style["color"]))

    # Fill color lives on the textbox's outer <Style> as <BackgroundColor>.
    bg_xml = ""
    if style.get("backgroundColor"):
        bg_xml = "                <BackgroundColor>{}</BackgroundColor>\n".format(
            esc(style["backgroundColor"]))

    return (
        '            <Textbox Name="{name}">\n'
        "              <CanGrow>true</CanGrow>\n"
        "              <KeepTogether>true</KeepTogether>\n"
        "              <Paragraphs><Paragraph><TextRuns><TextRun>\n"
        "                <Value>{val}</Value>\n"
        "                <Style><FontFamily>{family}</FontFamily><FontSize>{size}</FontSize>"
        "<FontWeight>{weight}</FontWeight>{color}{fmt}</Style>\n"
        "              </TextRun></TextRuns><Style><TextAlign>{align}</TextAlign></Style></Paragraph></Paragraphs>\n"
        "              <Style>\n"
        "{bg}"
        "                <Border><Color>LightGrey</Color><Style>Solid</Style><Width>0.5pt</Width></Border>\n"
        "                <PaddingLeft>2pt</PaddingLeft><PaddingRight>2pt</PaddingRight>\n"
        "                <PaddingTop>1pt</PaddingTop><PaddingBottom>1pt</PaddingBottom>\n"
        "              </Style>\n"
        "            </Textbox>"
    ).format(name=esc(name), val=val, family=esc(font_family), size=esc(font_size),
             weight=weight, color=color_xml, fmt=fmt_xml, align=align, bg=bg_xml)


def _make_row(sk, r, bindings, prefix):
    grid, ncols = sk["grid"], sk["ncols"]
    cells = []
    for c in range(ncols):
        cell = grid[r][c]
        if cell["covered"]:
            cells.append("            <TablixCell />")
            continue
        name = "{}_{}_{}".format(prefix, r, c)
        bound = bindings.get(cell_key(r, c))
        is_detail = bool(bound) or (r >= sk["headerRows"])
        cell_style = cell.get("style")
        if bound:
            tb = _make_textbox(name, "=Fields!{}.Value".format(bound), True, False,
                               detail=True, style=cell_style)
        else:
            is_static = r < sk["headerRows"]
            tb = _make_textbox(name, cell["value"], cell["isNum"], is_static,
                               detail=is_detail, style=cell_style)
        cs = "\n                <ColSpan>{}</ColSpan>".format(cell["colspan"]) if cell["colspan"] > 1 else ""
        rs = "\n                <RowSpan>{}</RowSpan>".format(cell["rowspan"]) if cell["rowspan"] > 1 else ""
        cells.append(
            "            <TablixCell>\n              <CellContents>\n"
            + tb + cs + rs + "\n              </CellContents>\n            </TablixCell>")
    h = TITLE_H if r < sk["dataHeaderRow"] else ROW_H
    return ("        <TablixRow>\n          <Height>" + inch(h) + "</Height>\n"
            "          <TablixCells>\n" + "\n".join(cells)
            + "\n          </TablixCells>\n        </TablixRow>")


def _derive_title(sk):
    grid = sk["grid"]
    for r in range(min(sk["headerRows"], sk["nrows"])):
        for c in range(sk["ncols"]):
            cell = grid[r][c]
            if cell["value"] is not None and not cell["covered"] and not cell["isNum"]:
                return str(cell["value"]).strip()
    return sk.get("name", "Report")


def _hf_item_geometry(item, sk, pw):
    """
    Resolve the (left, width) in inches for one user-placed header/footer
    text box.

    If the box was snapped to a sketch column (`col` set), it's positioned
    to line up exactly with that column of the main Tablix (which sits at
    Left=0.1in) rather than trusting the frontend's px estimate — this stays
    correct regardless of any rounding in the browser's on-screen layout.
    Otherwise its raw `x` (px, 96px = 1in — the same scale the frontend
    sketch uses) is converted straight to inches.
    """
    text = item.get("text") or ""
    col = item.get("col")
    col_widths = sk.get("colWidths") or []
    if isinstance(col, int) and 0 <= col < len(col_widths):
        left_in = 0.1 + sum(col_widths[:col])
        width_in = max(col_widths[col], 0.6)
    else:
        x_px = item.get("x")
        left_in = (x_px / 96.0) if isinstance(x_px, (int, float)) else 0.1
        width_in = max(1.0, len(text) * 0.09 + 0.3)

    left_in = max(0.0, min(left_in, max(pw - 0.7, 0.0)))
    width_in = min(width_in, max(pw - left_in - 0.1, 0.5))
    return left_in, width_in


def _hf_textbox(name, item, left_in, width_in, top_in, height_in):
    align = str(item.get("align") or "left").lower()
    align_xml = {"left": "Left", "center": "Center", "right": "Right"}.get(align, "Left")
    return (
        '          <Textbox Name="{name}">\n'
        "            <CanGrow>true</CanGrow><KeepTogether>true</KeepTogether>\n"
        "            <Paragraphs><Paragraph><TextRuns><TextRun>\n"
        "              <Value>{val}</Value>\n"
        "              <Style><FontFamily>Arial</FontFamily><FontSize>9pt</FontSize></Style>\n"
        "            </TextRun></TextRuns><Style><TextAlign>{align}</TextAlign></Style></Paragraph></Paragraphs>\n"
        "            <Top>{top:.4f}in</Top><Left>{left:.4f}in</Left><Height>{h:.4f}in</Height><Width>{w:.4f}in</Width>\n"
        "            <Style><Border><Style>None</Style></Border></Style>\n"
        "          </Textbox>\n"
    ).format(name=esc(name), val=esc(item.get("text") or ""), align=align_xml,
             top=top_in, left=left_in, h=height_in, w=width_in)


def _hf_extra_row(items, sk, pw, name_prefix, row_top):
    """
    Build the <Textbox> row for a list of user-placed header/footer boxes
    (appended alongside the engine's own hardcoded header/footer content —
    never replacing it). Returns (xml, row_bottom_in); xml is "" and
    row_bottom_in is 0.0 when there are no valid items.
    """
    row_h = 0.26
    boxes = []
    for i, item in enumerate(items or []):
        if not isinstance(item, dict) or not (item.get("text") or "").strip():
            continue
        left_in, width_in = _hf_item_geometry(item, sk, pw)
        name = "{}_{}".format(name_prefix, safe_field_name(item.get("id")) or i)
        boxes.append(_hf_textbox(name, item, left_in, width_in, row_top, row_h))
    if not boxes:
        return "", 0.0
    return "".join(boxes), row_top + row_h + 0.05


def _logo_embedded_block(logo):
    """
    Return the <EmbeddedImages> XML for the tenant logo, or "" when there is no
    logo. `logo` is the (bytes, content_type) tuple from logoBlob.get_tenant_logo.
    The image is embedded (base64) so the RDL is self-contained — no external URL.
    """
    if not logo:
        return ""
    import base64 as _b64
    data, ct = logo
    if not data:
        return ""
    b64 = _b64.b64encode(data).decode("ascii")
    mime = (ct or "image/png").split(";")[0].strip() or "image/png"
    return (
        "  <EmbeddedImages>\n"
        '    <EmbeddedImage Name="tenantLogo">\n'
        "      <MIMEType>{mime}</MIMEType>\n"
        "      <ImageData>{data}</ImageData>\n"
        "    </EmbeddedImage>\n"
        "  </EmbeddedImages>\n"
    ).format(mime=mime, data=b64)


def _logo_image_item(logo):
    """The PageHeader <Image Name="imgLogo"> element. When a tenant logo exists
    it references the embedded image; otherwise it stays an (empty) External
    placeholder, exactly as before."""
    if logo:
        source, value = "Embedded", "tenantLogo"
        tip = "Tenant logo"
    else:
        source, value = "External", "=First(Nothing)"
        tip = "Replace Value with your logo URL or embedded image name"
    return (
        '          <Image Name="imgLogo">\n'
        "            <Source>{source}</Source>\n"
        "            <Value>{value}</Value>\n"
        "            <Sizing>FitProportional</Sizing>\n"
        "            <Top>0.05in</Top><Left>0.05in</Left><Height>0.7in</Height><Width>1.4in</Width>\n"
        "            <ToolTip>{tip}</ToolTip>\n"
        "            <Style><Border><Style>None</Style></Border></Style>\n"
        "          </Image>\n"
    ).format(source=source, value=value, tip=tip)


def _page_header(sk, pw, header_items=None, logo=None):
    title = esc(_derive_title(sk))
    title_w = "{:.4f}".format(max(pw - 1.6 - 2.1, 2.0))
    date_left = "{:.4f}".format(max(pw - 2.05, 2.0))
    # User-placed header boxes (from the frontend's Header strip) are always
    # appended below the logo/title/date row — never replacing it — as a new
    # row that grows the PageHeader's height to fit.
    extra_xml, extra_bottom = _hf_extra_row(header_items, sk, pw, "txtHdrBox", 0.62)
    height = max(0.9, extra_bottom) if extra_xml else 0.9
    return (
        "      <PageHeader>\n"
        "        <Height>{height:.4f}in</Height>\n"
        "        <PrintOnFirstPage>true</PrintOnFirstPage>\n"
        "        <PrintOnLastPage>true</PrintOnLastPage>\n"
        "        <ReportItems>\n"
        "{logo_img}"
        '          <Textbox Name="txtHeaderTitle">\n'
        "            <CanGrow>true</CanGrow><KeepTogether>true</KeepTogether>\n"
        "            <Paragraphs><Paragraph><TextRuns><TextRun>\n"
        "              <Value>{title}</Value>\n"
        "              <Style><FontFamily>Arial</FontFamily><FontSize>14pt</FontSize><FontWeight>Bold</FontWeight></Style>\n"
        "            </TextRun></TextRuns><Style><TextAlign>Center</TextAlign></Style></Paragraph></Paragraphs>\n"
        "            <Top>0.2in</Top><Left>1.6in</Left><Height>0.4in</Height><Width>{tw}in</Width>\n"
        "            <Style><Border><Style>None</Style></Border></Style>\n"
        "          </Textbox>\n"
        '          <Textbox Name="txtHeaderDate">\n'
        "            <CanGrow>true</CanGrow><KeepTogether>true</KeepTogether>\n"
        "            <Paragraphs><Paragraph><TextRuns><TextRun>\n"
        '              <Value>=Format(Today(), "MMMM dd, yyyy")</Value>\n'
        "              <Style><FontFamily>Arial</FontFamily><FontSize>9pt</FontSize></Style>\n"
        "            </TextRun></TextRuns><Style><TextAlign>Right</TextAlign></Style></Paragraph></Paragraphs>\n"
        "            <Top>0.2in</Top><Left>{dl}in</Left><Height>0.3in</Height><Width>2.0in</Width>\n"
        "            <Style><Border><Style>None</Style></Border></Style>\n"
        "          </Textbox>\n"
        "{extra}"
        "        </ReportItems>\n"
        "        <Style><Border><Style>None</Style></Border></Style>\n"
        "      </PageHeader>"
    ).format(title=title, tw=title_w, dl=date_left, extra=extra_xml,
             height=height, logo_img=_logo_image_item(logo))


def _page_footer(sk, pw, footer_items=None):
    num_left = "{:.4f}".format(max(pw - 1.2, 2.2))
    # User-placed footer boxes are always appended below the "Powered By" /
    # page-number row — never replacing it — growing the PageFooter to fit.
    extra_xml, extra_bottom = _hf_extra_row(footer_items, sk, pw, "txtFtrBox", 0.46)
    height = max(0.55, extra_bottom) if extra_xml else 0.55
    return (
        "      <PageFooter>\n"
        "        <Height>{height:.4f}in</Height>\n"
        "        <PrintOnFirstPage>true</PrintOnFirstPage>\n"
        "        <PrintOnLastPage>true</PrintOnLastPage>\n"
        "        <ReportItems>\n"
        '          <Textbox Name="txtPoweredBy">\n'
        "            <CanGrow>true</CanGrow><KeepTogether>true</KeepTogether>\n"
        "            <Paragraphs><Paragraph><TextRuns><TextRun>\n"
        "              <Value>***Powered By MiHCM Reporting***</Value>\n"
        "              <Style><FontFamily>Courier New</FontFamily><FontSize>9pt</FontSize></Style>\n"
        "            </TextRun></TextRuns><Style><TextAlign>Left</TextAlign></Style></Paragraph></Paragraphs>\n"
        "            <Top>0.18in</Top><Left>0in</Left><Height>0.25in</Height><Width>2.2in</Width>\n"
        "            <Style><Border><Style>None</Style></Border></Style>\n"
        "          </Textbox>\n"
        '          <Textbox Name="txtPageNumber">\n'
        "            <CanGrow>true</CanGrow><KeepTogether>true</KeepTogether>\n"
        "            <Paragraphs><Paragraph><TextRuns><TextRun>\n"
        '              <Value>=cstr(Globals!PageNumber)+" out of "+cstr(Globals!OverallTotalPages)</Value>\n'
        "              <Style><FontFamily>Courier New</FontFamily><FontSize>9pt</FontSize></Style>\n"
        "            </TextRun></TextRuns><Style><TextAlign>Right</TextAlign></Style></Paragraph></Paragraphs>\n"
        "            <Top>0.18in</Top><Left>{nl}in</Left><Height>0.25in</Height><Width>1.2in</Width>\n"
        "            <Style><Border><Style>None</Style></Border></Style>\n"
        "          </Textbox>\n"
        "{extra}"
        "        </ReportItems>\n"
        "        <Style><Border><Style>None</Style></Border></Style>\n"
        "      </PageFooter>"
    ).format(nl=num_left, extra=extra_xml, height=height)


def _page_setup(orientation, total_w):
    """
    Return (page_width_float, page_height_str) for the requested orientation.

    Letter paper: portrait is 8.5in wide x 11in tall; landscape swaps them to
    11in wide x 8.5in tall. The page width never clips the content — it grows
    to fit a wide table, so landscape simply starts from a wider floor.
    """
    orientation = (orientation or "portrait").strip().lower()
    if orientation == "landscape":
        paper_w, page_h = 11.0, 8.5
    else:
        paper_w, page_h = 8.5, 11.0
    pw = max(total_w + 1.0, paper_w)
    return pw, inch(page_h)


def generate_rdl(sk, bindings, sql, sql_fields=None, matrix=None,
                  header_items=None, footer_items=None,
                  orientation="portrait", logo=None):
    """
    sk        : sketch dict (grid, colWidths, headerRows, dataHeaderRow, dataColumns, name)
    bindings  : { "row_col": "FieldName", ... }
    sql       : raw SQL string for the dataset CommandText
    sql_fields: optional explicit field list; falls back to sketch dataColumns
    matrix    : optional dict describing a crosstab:
                { "enabled": True,
                  "rowGroupCol":  <int col index>,
                  "colGroupCol":  <int col index>,
                  "dataCol":      <int col index> }
                When enabled and all three roles are assigned, a proper SSRS
                matrix Tablix (row group + column group + data cell) is emitted
                instead of the flat table.
    header_items, footer_items:
                optional lists of { "id", "text", "x", "align", "col" } boxes
                sketched in the frontend's Header/Footer strips. Rendered as
                an extra row of Textboxes appended below the engine's own
                logo/title/date header and "Powered By"/page-number footer.
    """
    if matrix and matrix.get("enabled"):
        try:
            return generate_matrix_rdl(
                sk, sql, sql_fields=sql_fields, matrix=matrix,
                header_items=header_items, footer_items=footer_items,
                orientation=orientation, logo=logo)
        except _MatrixConfigError:
            # Fall back to the normal table if the matrix config is incomplete.
            pass

    bindings = bindings or {}
    ncols = sk["ncols"]
    nrows = sk["nrows"]
    total_w = sum(sk["colWidths"])
    pw, page_height = _page_setup(orientation, total_w)

    col_defs = "\n".join(
        "        <TablixColumn><Width>{}</Width></TablixColumn>".format(inch(w))
        for w in sk["colWidths"])

    # which rows hold a binding?
    row_has_field = []
    for r in range(nrows):
        row_has_field.append(any(bindings.get(cell_key(r, c)) for c in range(ncols)))
    if True in row_has_field:
        first_detail = row_has_field.index(True)
        last_detail = len(row_has_field) - 1 - row_has_field[::-1].index(True)
    else:
        # No bindings yet (e.g. straight from Excel capture): make the first
        # data row — the one right after the column-name header — the repeating
        # detail band, so a <Group Name="Details"> is always emitted.
        first_detail = min(sk.get("headerRows", nrows), nrows - 1) if nrows > 0 else nrows
        last_detail = first_detail

    rows_xml = "\n".join(_make_row(sk, r, bindings, "c") for r in range(nrows))

    members = []
    for r in range(nrows):
        if r == first_detail:
            span = last_detail - first_detail + 1
            if span == 1:
                # Single-row detail band: the Group belongs directly on this
                # (leaf) member, exactly as SSRS itself emits it. Wrapping it
                # in an extra unnamed <TablixMembers> level (as before) makes
                # Report Builder's row-group tray show no bracket for
                # "Details" right after the header row.
                members.append(
                    "                <TablixMember>\n"
                    '                  <Group Name="Details" />\n'
                    "                </TablixMember>")
            else:
                # Multi-row detail template: the group wraps one leaf member
                # per physical row so the whole template repeats per record.
                members.append(
                    "                <TablixMember>\n"
                    '                  <Group Name="Details" />\n'
                    "                  <TablixMembers>\n"
                    + "\n".join("                    <TablixMember />" for _ in range(span)) + "\n"
                    "                  </TablixMembers>\n"
                    "                </TablixMember>")
        elif first_detail < r <= last_detail:
            continue
        else:
            members.append("                <TablixMember><KeepWithGroup>After</KeepWithGroup></TablixMember>")
    members_xml = "\n".join(members)

    field_names = sql_fields if sql_fields else sk.get("dataColumns", [])
    fields_xml = "\n".join(
        '          <Field Name="{f}"><DataField>{f}</DataField>'
        "<rd:TypeName>System.String</rd:TypeName></Field>".format(f=esc(f))
        for f in field_names)
    select_cols = ", ".join(field_names) if field_names else "*"
    command_text = sql.strip() if (sql and sql.strip()) else \
        "-- TODO: replace with your query\nSELECT {}\nFROM YourTable".format(select_cols)

    col_members = "\n".join("                <TablixMember />" for _ in range(ncols))

    return """<?xml version="1.0" encoding="utf-8"?>
<Report xmlns="{ns}" xmlns:rd="{rd}">
  <AutoRefresh>0</AutoRefresh>
  <DataSources>
    <DataSource Name="dsSource">
      <ConnectionProperties>
        <DataProvider>SQL</DataProvider>
        <ConnectString>Data Source=(local);Initial Catalog=YourDatabase</ConnectString>
      </ConnectionProperties>
      <rd:SecurityType>None</rd:SecurityType>
    </DataSource>
  </DataSources>
  <DataSets>
    <DataSet Name="dsMain">
      <Query>
        <DataSourceName>dsSource</DataSourceName>
        <CommandText>{cmd}</CommandText>
      </Query>
      <Fields>
{fields}
      </Fields>
    </DataSet>
  </DataSets>
  <ReportSections>
    <ReportSection>
      <Body>
        <ReportItems>
          <Tablix Name="tblMain">
            <TablixBody>
              <TablixColumns>
{coldefs}
              </TablixColumns>
              <TablixRows>
{rows}
              </TablixRows>
            </TablixBody>
            <TablixColumnHierarchy>
              <TablixMembers>
{colmembers}
              </TablixMembers>
            </TablixColumnHierarchy>
            <TablixRowHierarchy>
              <TablixMembers>
{members}
              </TablixMembers>
            </TablixRowHierarchy>
            <DataSetName>dsMain</DataSetName>
            <Top>0.1in</Top><Left>0.1in</Left>
            <Height>{tblh}</Height>
            <Width>{tblw}</Width>
            <Style><Border><Style>None</Style></Border></Style>
          </Tablix>
        </ReportItems>
        <Height>{bodyh}</Height>
        <Style />
      </Body>
      <Width>{pw}</Width>
      <Page>
{header}
{footer}
        <PageHeight>{page_height}</PageHeight>
        <PageWidth>{pw}</PageWidth>
        <LeftMargin>0.5in</LeftMargin><RightMargin>0.5in</RightMargin>
        <TopMargin>0.5in</TopMargin><BottomMargin>0.5in</BottomMargin>
        <Style />
      </Page>
    </ReportSection>
  </ReportSections>
  <ReportParametersLayout>
    <GridLayoutDefinition><NumberOfColumns>4</NumberOfColumns><NumberOfRows>2</NumberOfRows></GridLayoutDefinition>
  </ReportParametersLayout>
{embedded_images}  <rd:ReportUnitType>Inch</rd:ReportUnitType>
  <rd:ReportID>00000000-0000-0000-0000-000000000000</rd:ReportID>
</Report>
""".format(
        ns=RDL_NS, rd=RD_NS, cmd=esc(command_text), fields=fields_xml,
        coldefs=col_defs, rows=rows_xml, colmembers=col_members, members=members_xml,
        tblh=inch(nrows * ROW_H + 0.2), tblw=inch(total_w),
        bodyh=inch(nrows * ROW_H + 0.75), pw=inch(pw), page_height=page_height,
        header=_page_header(sk, pw, header_items, logo=logo),
        footer=_page_footer(sk, pw, footer_items),
        embedded_images=_logo_embedded_block(logo))


# --------------------------------------------------------------------------- #
# 2b) GENERATE  ->  MATRIX (crosstab) RDL xml
# --------------------------------------------------------------------------- #
class _MatrixConfigError(ValueError):
    """Raised when the matrix roles are incomplete/invalid."""


def _matrix_field_for_col(sk, sql_fields, col):
    """
    Resolve the SQL field name for a chosen matrix column.

    The user picks columns of the sketch to act as Row group / Column group /
    Data. Each sketch column maps to a SQL field: prefer the explicit sql_fields
    list (positional), then fall back to the sketch's own dataColumns.
    """
    if col is None or col < 0:
        raise _MatrixConfigError("matrix column not assigned")
    fields = sql_fields if sql_fields else sk.get("dataColumns", [])
    if 0 <= col < len(fields) and fields[col]:
        return fields[col]
    data_cols = sk.get("dataColumns", [])
    if 0 <= col < len(data_cols) and data_cols[col]:
        return data_cols[col]
    raise _MatrixConfigError("no SQL field for matrix column {}".format(col))


def _matrix_header_caption(sk, col, fallback):
    """A human caption for a matrix column, taken from the detected header row."""
    try:
        hr = sk.get("dataHeaderRow", 0)
        cell = sk["grid"][hr][col]
        if cell and cell.get("value") not in (None, "") and not cell.get("covered"):
            return str(cell["value"]).strip()
    except (IndexError, KeyError, TypeError):
        pass
    return fallback


def _matrix_textbox(name, value, is_expr, bold, align):
    weight = "Bold" if bold else "Normal"
    val = esc(value) if value is not None else ""
    return (
        '                  <Textbox Name="{name}">\n'
        "                    <CanGrow>true</CanGrow>\n"
        "                    <KeepTogether>true</KeepTogether>\n"
        "                    <Paragraphs><Paragraph><TextRuns><TextRun>\n"
        "                      <Value>{val}</Value>\n"
        "                      <Style><FontFamily>Arial</FontFamily><FontSize>9pt</FontSize>"
        "<FontWeight>{weight}</FontWeight></Style>\n"
        "                    </TextRun></TextRuns><Style><TextAlign>{align}</TextAlign></Style></Paragraph></Paragraphs>\n"
        "                    <Style>\n"
        "                      <Border><Color>LightGrey</Color><Style>Solid</Style><Width>0.5pt</Width></Border>\n"
        "                      <PaddingLeft>2pt</PaddingLeft><PaddingRight>2pt</PaddingRight>\n"
        "                      <PaddingTop>1pt</PaddingTop><PaddingBottom>1pt</PaddingBottom>\n"
        "                    </Style>\n"
        "                  </Textbox>"
    ).format(name=esc(name), val=val, weight=weight, align=align)


def _matrix_cell(indent, tb):
    return (
        "{i}<TablixCell>\n{i}  <CellContents>\n"
        + tb + "\n{i}  </CellContents>\n{i}</TablixCell>"
    ).format(i=indent)


def generate_matrix_rdl(sk, sql, sql_fields=None, matrix=None,
                         header_items=None, footer_items=None,
                         orientation="portrait", logo=None):
    """
    Emit a real SSRS matrix (crosstab) Tablix.

    Layout produced:

                        | <ColGroup values across the top>
        ----------------+-------------------------------------
        <RowGroup down> | <Data (aggregated) cell>

    The three chosen sketch columns supply the SQL fields:
      rowGroupCol -> row grouping field
      colGroupCol -> column grouping field
      dataCol     -> aggregated value (Sum) field
    """
    matrix = matrix or {}
    row_col = matrix.get("rowGroupCol")
    col_col = matrix.get("colGroupCol")
    data_col = matrix.get("dataCol")

    if row_col is None or col_col is None or data_col is None:
        raise _MatrixConfigError("row/column/data roles must all be assigned")
    if len({row_col, col_col, data_col}) != 3:
        raise _MatrixConfigError("row/column/data roles must be distinct columns")

    row_field = _matrix_field_for_col(sk, sql_fields, row_col)
    col_field = _matrix_field_for_col(sk, sql_fields, col_col)
    data_field = _matrix_field_for_col(sk, sql_fields, data_col)

    corner_caption = _matrix_header_caption(sk, row_col, row_field)
    row_hdr_w = 1.8
    col_hdr_w = 1.6
    data_w = 1.6
    total_w = row_hdr_w + data_w
    pw, page_height = _page_setup(orientation, total_w)

    def expr(field):
        return "=Fields!{}.Value".format(field)

    # --- TablixBody: 2 columns (row-header + data), 2 rows (col-header + data)
    col_defs = (
        "        <TablixColumn><Width>{}</Width></TablixColumn>\n"
        "        <TablixColumn><Width>{}</Width></TablixColumn>"
    ).format(inch(row_hdr_w), inch(data_w))

    # Row 0 : corner (static caption) + column-group header (expr)
    corner_tb = _matrix_textbox("mx_corner", corner_caption, False, True, "Left")
    colhdr_tb = _matrix_textbox("mx_colhdr", expr(col_field), True, True, "Center")
    row0 = (
        "        <TablixRow>\n"
        "          <Height>" + inch(TITLE_H) + "</Height>\n"
        "          <TablixCells>\n"
        + _matrix_cell("            ", corner_tb) + "\n"
        + _matrix_cell("            ", colhdr_tb) + "\n"
        "          </TablixCells>\n"
        "        </TablixRow>"
    )

    # Row 1 : row-group header (expr) + data (Sum expr)
    rowhdr_tb = _matrix_textbox("mx_rowhdr", expr(row_field), True, True, "Left")
    data_tb = _matrix_textbox(
        "mx_data", "=Sum(Fields!{}.Value)".format(data_field), True, False, "Right")
    row1 = (
        "        <TablixRow>\n"
        "          <Height>" + inch(ROW_H) + "</Height>\n"
        "          <TablixCells>\n"
        + _matrix_cell("            ", rowhdr_tb) + "\n"
        + _matrix_cell("            ", data_tb) + "\n"
        "          </TablixCells>\n"
        "        </TablixRow>"
    )
    rows_xml = row0 + "\n" + row1

    # --- Column hierarchy: static corner member + dynamic column group
    col_hierarchy = (
        "              <TablixMember />\n"
        "              <TablixMember>\n"
        '                <Group Name="ColGroup">\n'
        "                  <GroupExpressions>\n"
        "                    <GroupExpression>{cg}</GroupExpression>\n"
        "                  </GroupExpressions>\n"
        "                </Group>\n"
        "                <SortExpressions>\n"
        "                  <SortExpression><Value>{cg}</Value></SortExpression>\n"
        "                </SortExpressions>\n"
        "                <TablixHeader>\n"
        "                  <Size>" + inch(TITLE_H) + "</Size>\n"
        "                  <CellContents>\n"
        + _matrix_textbox("mx_colgrp_hdr", expr(col_field), True, True, "Center")
        + "\n                  </CellContents>\n"
        "                </TablixHeader>\n"
        "              </TablixMember>"
    ).format(cg=expr(col_field))

    # --- Row hierarchy: static header member + dynamic row group
    row_hierarchy = (
        "              <TablixMember />\n"
        "              <TablixMember>\n"
        '                <Group Name="RowGroup">\n'
        "                  <GroupExpressions>\n"
        "                    <GroupExpression>{rg}</GroupExpression>\n"
        "                  </GroupExpressions>\n"
        "                </Group>\n"
        "                <SortExpressions>\n"
        "                  <SortExpression><Value>{rg}</Value></SortExpression>\n"
        "                </SortExpressions>\n"
        "                <TablixHeader>\n"
        "                  <Size>" + inch(row_hdr_w) + "</Size>\n"
        "                  <CellContents>\n"
        + _matrix_textbox("mx_rowgrp_hdr", expr(row_field), True, True, "Left")
        + "\n                  </CellContents>\n"
        "                </TablixHeader>\n"
        "              </TablixMember>"
    ).format(rg=expr(row_field))

    # --- Fields / dataset
    field_names = sql_fields if sql_fields else sk.get("dataColumns", [])
    # Ensure the three roles are represented even if not in the list.
    for f in (row_field, col_field, data_field):
        if f not in field_names:
            field_names = list(field_names) + [f]
    fields_xml = "\n".join(
        '          <Field Name="{f}"><DataField>{f}</DataField>'
        "<rd:TypeName>System.String</rd:TypeName></Field>".format(f=esc(f))
        for f in field_names)
    select_cols = ", ".join(field_names) if field_names else "*"
    command_text = sql.strip() if (sql and sql.strip()) else \
        "-- TODO: replace with your query\nSELECT {}\nFROM YourTable".format(select_cols)

    return """<?xml version="1.0" encoding="utf-8"?>
<Report xmlns="{ns}" xmlns:rd="{rd}">
  <AutoRefresh>0</AutoRefresh>
  <DataSources>
    <DataSource Name="dsSource">
      <ConnectionProperties>
        <DataProvider>SQL</DataProvider>
        <ConnectString>Data Source=(local);Initial Catalog=YourDatabase</ConnectString>
      </ConnectionProperties>
      <rd:SecurityType>None</rd:SecurityType>
    </DataSource>
  </DataSources>
  <DataSets>
    <DataSet Name="dsMain">
      <Query>
        <DataSourceName>dsSource</DataSourceName>
        <CommandText>{cmd}</CommandText>
      </Query>
      <Fields>
{fields}
      </Fields>
    </DataSet>
  </DataSets>
  <ReportSections>
    <ReportSection>
      <Body>
        <ReportItems>
          <Tablix Name="mtxMain">
            <TablixBody>
              <TablixColumns>
{coldefs}
              </TablixColumns>
              <TablixRows>
{rows}
              </TablixRows>
            </TablixBody>
            <TablixColumnHierarchy>
              <TablixMembers>
{colhier}
              </TablixMembers>
            </TablixColumnHierarchy>
            <TablixRowHierarchy>
              <TablixMembers>
{rowhier}
              </TablixMembers>
            </TablixRowHierarchy>
            <DataSetName>dsMain</DataSetName>
            <Top>0.1in</Top><Left>0.1in</Left>
            <Height>{tblh}</Height>
            <Width>{tblw}</Width>
            <Style><Border><Style>None</Style></Border></Style>
          </Tablix>
        </ReportItems>
        <Height>{bodyh}</Height>
        <Style />
      </Body>
      <Width>{pw}</Width>
      <Page>
{header}
{footer}
        <PageHeight>{page_height}</PageHeight>
        <PageWidth>{pw}</PageWidth>
        <LeftMargin>0.5in</LeftMargin><RightMargin>0.5in</RightMargin>
        <TopMargin>0.5in</TopMargin><BottomMargin>0.5in</BottomMargin>
        <Style />
      </Page>
    </ReportSection>
  </ReportSections>
  <ReportParametersLayout>
    <GridLayoutDefinition><NumberOfColumns>4</NumberOfColumns><NumberOfRows>2</NumberOfRows></GridLayoutDefinition>
  </ReportParametersLayout>
{embedded_images}  <rd:ReportUnitType>Inch</rd:ReportUnitType>
  <rd:ReportID>00000000-0000-0000-0000-000000000000</rd:ReportID>
</Report>
""".format(
        ns=RDL_NS, rd=RD_NS, cmd=esc(command_text), fields=fields_xml,
        coldefs=col_defs, rows=rows_xml, colhier=col_hierarchy, rowhier=row_hierarchy,
        tblh=inch(TITLE_H + ROW_H + 0.2), tblw=inch(total_w),
        bodyh=inch(TITLE_H + ROW_H + 0.75), pw=inch(pw), page_height=page_height,
        header=_page_header(sk, pw, header_items, logo=logo),
        footer=_page_footer(sk, pw, footer_items),
        embedded_images=_logo_embedded_block(logo))


# --------------------------------------------------------------------------- #
# SQL SELECT column parsing (server-side copy)
# --------------------------------------------------------------------------- #



# def parse_sql_fields(sql):
#     if not sql:
#         return []
#     import re
#     s = re.sub(r"--[^\n]*", " ", sql)
#     s = re.sub(r"/\*.*?\*/", " ", s, flags=re.S)
#     up = s.upper()
#     sel = up.find("SELECT")
#     if sel < 0:
#         return []
#     # find top-level FROM
#     depth, from_idx = 0, -1
#     i = sel + 6
#     while i < len(up) - 3:
#         ch = up[i]
#         if ch == "(":
#             depth += 1
#         elif ch == ")":
#             depth -= 1
#         elif depth == 0 and up[i:i + 4] == "FROM" and (i == 0 or up[i - 1].isspace()) and up[i + 4:i + 5].isspace():
#             from_idx = i
#             break
#         i += 1
#     blob = s[sel + 6: from_idx if from_idx >= 0 else len(s)]
#     # split top-level commas
#     parts, depth, cur = [], 0, ""
#     for ch in blob:
#         if ch == "(":
#             depth += 1; cur += ch
#         elif ch == ")":
#             depth -= 1; cur += ch
#         elif ch == "," and depth == 0:
#             parts.append(cur); cur = ""
#         else:
#             cur += ch
#     if cur.strip():
#         parts.append(cur)

#     out, seen = [], set()
#     for raw in parts:
#         col = raw.strip()
#         if not col or col == "*":
#             continue
#         m = re.search(r"\s+AS\s+([A-Za-z0-9_\[\]\"'`.]+)\s*$", col, re.I)
#         if m:
#             col = m.group(1)
#         else:
#             toks = col.split()
#             if len(toks) >= 2 and not re.search(r"[()+*/-]", col):
#                 col = toks[-1]
#             else:
#                 col = col.split(".")[-1]
#         col = re.sub(r"[\"'`\[\]]", "", col).strip()
#         nm = safe_field_name(col)
#         if nm and nm not in seen:
#             seen.add(nm)
#             out.append(nm)


# --------------------------------------------------------------------------- #
# 3) GENERATE  ->  structured .xlsx (the Excel twin of generate_rdl)
# --------------------------------------------------------------------------- #
def _xl_coerce(value):
    """Coerce a DB value into something openpyxl can write to a cell."""
    from decimal import Decimal
    from datetime import date, datetime, time
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, (datetime, date, time)):
        return value  # openpyxl writes these as native Excel dates
    if isinstance(value, (bytes, bytearray)):
        try:
            return value.decode("utf-8", "replace")
        except Exception:
            return str(value)
    return str(value)


def _xl_hex(color):
    """Normalise a '#rrggbb' / 'rrggbb' / 'aarrggbb' string to openpyxl ARGB."""
    if not isinstance(color, str):
        return None
    s = color.strip().lstrip("#")
    hexset = set("0123456789abcdefABCDEF")
    if len(s) == 6 and all(ch in hexset for ch in s):
        return "FF" + s.upper()
    if len(s) == 8 and all(ch in hexset for ch in s):
        return s.upper()
    return None


def _xl_font_size(fs):
    """Parse a font size like '11pt' or 11 into an int point size, or None."""
    if fs is None:
        return None
    digits = "".join(ch for ch in str(fs) if ch.isdigit())
    return int(digits) if digits else None


def _xl_sheet_title(value, used):
    """A valid, unique Excel sheet title derived from a group key value."""
    base = "None" if value is None else str(value)
    for ch in "[]:*?/\\":
        base = base.replace(ch, "_")
    base = base.strip() or "Sheet"
    base = base[:31]
    title, n = base, 1
    while title.lower() in used:
        suffix = "_{}".format(n)
        title = base[:31 - len(suffix)] + suffix
        n += 1
    used.add(title.lower())
    return title


# =============================================================
# Multi-field grouping + sorting helpers (shared by Excel + PDF)
# =============================================================
def normalize_group_fields(group_by):
    """Accept a single field name, a comma string, or a list; return a clean
    ordered list of distinct field names."""
    if not group_by:
        return []
    if isinstance(group_by, str):
        parts = [p.strip() for p in group_by.split(",")]
    else:
        parts = [str(p).strip() for p in group_by if p is not None]
    out = []
    for p in parts:
        if p and p not in out:
            out.append(p)
    return out


def normalize_sort(sort):
    """Accept a list of {field, dir} dicts (or plain field strings) and return
    [(field, descending_bool), ...]. Unknown/blank entries are dropped."""
    out = []
    for s in (sort or []):
        if isinstance(s, str):
            field, direction = s, "asc"
        elif isinstance(s, dict):
            field = s.get("field") or s.get("Field")
            direction = s.get("dir") or s.get("Dir") or "asc"
        else:
            continue
        if not field:
            continue
        out.append((str(field), str(direction).lower() == "desc"))
    return out


def sort_rows(rows, col_index, sort_spec):
    """Stable multi-key sort. Keys are applied right-to-left so the first key is
    primary. Within a column numbers sort numerically, other values by their
    lower-cased string, and NULLs sort last (ascending)."""
    if not rows or not sort_spec:
        return rows
    out = list(rows)
    for field, descending in reversed(sort_spec):
        idx = col_index.get(field)
        if idx is None:
            continue

        def sort_key(row, idx=idx):
            v = row[idx] if idx < len(row) else None
            if v is None:
                return (1, 0, 0.0, "")
            cv = _xl_coerce(v)
            if is_number(cv):
                return (0, 0, float(cv), "")
            return (0, 1, 0.0, str(cv).lower())

        out.sort(key=sort_key, reverse=descending)
    return out


def partition_rows(rows, idx):
    """Partition rows by a single column index, preserving first-seen order.
    Returns (ordered_keys, {key: [rows]})."""
    groups, order = {}, []
    for row in (rows or []):
        key = row[idx] if (idx is not None and idx < len(row)) else None
        if key not in groups:
            groups[key] = []
            order.append(key)
        groups[key].append(row)
    return order, groups


def composite_partition(rows, idxs):
    """Partition rows by the tuple of several column indices (combination
    grouping), preserving first-seen order. Returns (ordered_key_tuples,
    {key_tuple: [rows]})."""
    groups, order = {}, []
    for row in (rows or []):
        key = tuple(
            (row[i] if (i is not None and i < len(row)) else None) for i in idxs
        )
        if key not in groups:
            groups[key] = []
            order.append(key)
        groups[key].append(row)
    return order, groups


def build_excel_from_sketch(sk, bindings, columns, rows,
                            sql_fields=None, sheet_name=None,
                            group_by=None, output_mode="combined", logo=None,
                            header_items=None, footer_items=None, sort=None):
    """
    Render an .xlsx that mirrors the uploaded sketch's layout, filled with the
    query result — the Excel counterpart of generate_rdl.

    Header/detail split (same rule as generate_rdl):
      * rows holding at least one binding form the repeating DETAIL band; it is
        emitted once per data row, each bound cell "r_c" -> FieldName replaced
        with that row's value.
      * rows ABOVE the band are the static header; rows BELOW are the static
        footer; both are written once.

    Grouping (when `group_by` names a data column):
      * output_mode="combined"  -> one sheet. Rows are split into groups by the
        group-key value; each group gets a bold group-header row, its detail
        rows, then a subtotal row summing the numeric bound columns. A grand
        total follows. The static footer is written once at the end.
      * output_mode="bursting"  -> one worksheet (tab) per group, each a full
        copy of the sketch (header + its rows + footer).
      * no group_by -> a single flat sheet (header + all rows + footer).

    Column widths, horizontal merges (colspan), bold/colour/fill/alignment from
    each cell's style are reproduced. Vertical merges (rowspan) apply to static
    rows only, so a detail template never merges across data records.

    Returns raw .xlsx bytes.
    """
    from io import BytesIO
    from openpyxl import Workbook
    from openpyxl.styles import Font, Alignment, PatternFill
    from openpyxl.utils import get_column_letter

    bindings = bindings or {}
    grid = sk["grid"]
    nrows = sk["nrows"]
    ncols = sk["ncols"]
    header_rows = int(sk.get("headerRows") or 0)
    col_widths = sk.get("colWidths") or []

    # Field name -> column index within each data row tuple.
    col_index = {}
    for i, col in enumerate(columns or []):
        name = col["name"] if isinstance(col, dict) else str(col)
        col_index.setdefault(name, i)

    # Detail band = rows holding a binding (identical rule to generate_rdl).
    row_has_field = [
        any(bindings.get(cell_key(r, c)) for c in range(ncols))
        for r in range(nrows)
    ]
    if True in row_has_field:
        first_detail = row_has_field.index(True)
        last_detail = len(row_has_field) - 1 - row_has_field[::-1].index(True)
    else:
        first_detail = last_detail = None  # nothing bound -> all rows static
    band_rows = (list(range(first_detail, last_detail + 1))
                 if first_detail is not None else [])
    top_rows = list(range(0, first_detail)) if first_detail is not None else list(range(nrows))
    bottom_rows = list(range(last_detail + 1, nrows)) if first_detail is not None else []

    # For subtotals: which band column carries which numeric-capable field.
    band_field_by_col = {}
    for tr in band_rows:
        for c in range(ncols):
            f = bindings.get(cell_key(tr, c))
            if f:
                band_field_by_col[c] = f

    def apply_col_widths(ws):
        for c in range(ncols):
            inch_w = col_widths[c] if c < len(col_widths) else None
            if inch_w:
                ws.column_dimensions[get_column_letter(c + 1)].width = max(
                    4.0, round(inch_w / CHAR_WIDTH_TO_INCH, 1))

    def write_template_row(ws, tr, xl_r, data_row, detail):
        """Write sketch grid row `tr` onto Excel row `xl_r` of `ws`."""
        for c in range(ncols):
            cell = grid[tr][c]
            if cell.get("covered"):
                continue

            xl_cell = ws.cell(row=xl_r, column=c + 1)
            bound = bindings.get(cell_key(tr, c))
            value_is_num = False

            if bound and data_row is not None:
                idx = col_index.get(bound)
                raw = data_row[idx] if (idx is not None and idx < len(data_row)) else None
                coerced = _xl_coerce(raw)
                xl_cell.value = coerced
                value_is_num = is_number(coerced)
            elif bound:
                xl_cell.value = None
            else:
                coerced = _xl_coerce(cell.get("value"))
                xl_cell.value = coerced
                value_is_num = bool(cell.get("isNum")) or is_number(coerced)

            colspan = int(cell.get("colspan") or 1)
            rowspan = int(cell.get("rowspan") or 1)
            if detail:
                rowspan = 1
            if colspan > 1 or rowspan > 1:
                try:
                    ws.merge_cells(start_row=xl_r, start_column=c + 1,
                                   end_row=xl_r + rowspan - 1,
                                   end_column=c + 1 + colspan - 1)
                except Exception:
                    pass

            style = cell.get("style") if isinstance(cell.get("style"), dict) else {}
            is_header = (not detail) and tr < header_rows
            font_kwargs = {}
            if style.get("bold") or is_header:
                font_kwargs["bold"] = True
            if style.get("fontFamily"):
                font_kwargs["name"] = style["fontFamily"]
            size = _xl_font_size(style.get("fontSize"))
            if size:
                font_kwargs["size"] = size
            color = _xl_hex(style.get("color"))
            if color:
                font_kwargs["color"] = color
            if font_kwargs:
                xl_cell.font = Font(**font_kwargs)

            align = style.get("align")
            horiz = {"Left": "left", "Center": "center",
                     "Right": "right"}.get(align)
            if horiz is None and value_is_num:
                horiz = "right"
            if horiz:
                xl_cell.alignment = Alignment(horizontal=horiz, vertical="center")

            bg = _xl_hex(style.get("backgroundColor"))
            if bg:
                xl_cell.fill = PatternFill("solid", fgColor=bg)

    def write_rows(ws, trs, xl_r, data_row, detail):
        """Write the given sketch rows once; return the next Excel row."""
        for tr in trs:
            write_template_row(ws, tr, xl_r, data_row, detail)
            xl_r += 1
        return xl_r

    def write_band(ws, data_rows, xl_r):
        """Repeat the detail band once per data row; return next Excel row."""
        if data_rows:
            for data_row in data_rows:
                xl_r = write_rows(ws, band_rows, xl_r, data_row, True)
        else:
            xl_r = write_rows(ws, band_rows, xl_r, None, True)
        return xl_r

    def write_total_row(ws, xl_r, label, sums):
        """Write a labelled subtotal/total row from {col: value}."""
        lab = ws.cell(row=xl_r, column=1)
        lab.value = label
        lab.font = Font(bold=True)
        for c, val in sums.items():
            tc = ws.cell(row=xl_r, column=c + 1)
            tc.value = val
            tc.font = Font(bold=True)
            tc.alignment = Alignment(horizontal="right", vertical="center")
        return xl_r + 1

    # Reserve blank rows at the top of each sheet for the tenant logo, and a
    # helper that anchors the image there. Wrapped in try/except so a missing
    # imaging library (Pillow) only drops the logo — never the whole export.
    logo_rows = 4 if logo else 0
    start_row = 1 + logo_rows

    def place_logo(ws):
        if not logo:
            return
        try:
            from io import BytesIO as _BytesIO
            from openpyxl.drawing.image import Image as _XLImage
            data, _ct = logo
            img = _XLImage(_BytesIO(data))
            img.width, img.height = 134, 67  # ~1.4in x 0.7in at 96 dpi
            img.anchor = "A1"
            ws.add_image(img)
            ws.row_dimensions[1].height = 54
        except Exception as exc:
            logging.warning("Excel logo skipped (%s)", exc)

    def write_hf(ws, items, xl_r):
        """Write the user's header/footer text boxes as rows (above the table for
        the header, below it for the footer). Each box's text goes in its snapped
        sketch column when it has one, else column A spanning the full width, with
        its chosen alignment. Empty boxes are skipped. Returns the next Excel row."""
        for item in (items or []):
            if not isinstance(item, dict):
                continue
            text = (item.get("text") or "").strip()
            if not text:
                continue
            col = item.get("col")
            start_c = (col + 1) if (isinstance(col, int) and 0 <= col < ncols) else 1
            cell = ws.cell(row=xl_r, column=start_c)
            cell.value = text
            cell.font = Font(bold=True)
            align = str(item.get("align") or "left").lower()
            cell.alignment = Alignment(
                horizontal=align if align in ("left", "center", "right") else "left",
                vertical="center")
            if start_c == 1 and ncols > 1:
                try:
                    ws.merge_cells(start_row=xl_r, start_column=1,
                                   end_row=xl_r, end_column=ncols)
                except Exception:
                    pass
            xl_r += 1
        return xl_r

    def set_footer(ws):
        """Standard print footer on every page of this sheet: 'Powered By MiHCM
        Reporting' on the left and '<page> out of <total>' on the right. (&P/&N
        are Excel's page / total-page codes; they show in print + print preview.)"""
        for hf in (ws.oddFooter, ws.evenFooter):
            hf.left.text = "Powered By MiHCM Reporting"
            hf.right.text = "&P out of &N"

    wb = Workbook()
    wb.remove(wb.active)  # start clean; sheets added explicitly below

    # Resolve the ordered group fields to column indices (drop any the query
    # didn't return), then sort the rows by the multi-key sort spec up-front so
    # every output mode sees them in order.
    group_fields = normalize_group_fields(group_by)
    group_pairs = [(g, col_index.get(g)) for g in group_fields]
    group_pairs = [(g, i) for g, i in group_pairs if i is not None]
    group_fields = [g for g, i in group_pairs]
    group_idxs = [i for g, i in group_pairs]
    rows = sort_rows(rows, col_index, normalize_sort(sort))
    default_title = (sheet_name or sk.get("name") or "Report")

    def subtotal_of(grows):
        """{col: sum} over the numeric bound band columns for these rows."""
        sub = {}
        for c, f in band_field_by_col.items():
            idx = col_index.get(f)
            if idx is None:
                continue
            total, seen = 0, False
            for row in grows:
                cv = _xl_coerce(row[idx] if idx < len(row) else None)
                if is_number(cv):
                    total += cv
                    seen = True
            if seen:
                sub[c] = total
        return sub

    def write_group_header(ws, xl_r, text):
        hc = ws.cell(row=xl_r, column=1)
        hc.value = text
        hc.font = Font(bold=True)
        if ncols > 1:
            try:
                ws.merge_cells(start_row=xl_r, start_column=1,
                               end_row=xl_r, end_column=ncols)
            except Exception:
                pass
        return xl_r + 1

    # ---- No grouping: single flat sheet (header + all rows + footer). ----
    if not group_idxs:
        ws = wb.create_sheet(_xl_sheet_title(default_title, set()))
        apply_col_widths(ws)
        place_logo(ws)
        xl_r = write_hf(ws, header_items, start_row)
        xl_r = write_rows(ws, top_rows, xl_r, None, False)
        xl_r = write_band(ws, rows, xl_r)
        xl_r = write_rows(ws, bottom_rows, xl_r, None, False)
        set_footer(ws)
    elif output_mode == "bursting":
        # ---- One worksheet per unique combination of all group fields. ----
        order, groups = composite_partition(rows, group_idxs)
        used = set()
        if not order:
            ws = wb.create_sheet(_xl_sheet_title(default_title, used))
            apply_col_widths(ws)
            place_logo(ws)
            xl_r = write_hf(ws, header_items, start_row)
            xl_r = write_rows(ws, top_rows, xl_r, None, False)
            xl_r = write_band(ws, [], xl_r)
            xl_r = write_rows(ws, bottom_rows, xl_r, None, False)
            set_footer(ws)
        for key in order:
            tab = " / ".join("" if k is None else str(k) for k in key)
            ws = wb.create_sheet(_xl_sheet_title(tab or default_title, used))
            apply_col_widths(ws)
            place_logo(ws)
            xl_r = write_hf(ws, header_items, start_row)
            xl_r = write_rows(ws, top_rows, xl_r, None, False)
            xl_r = write_band(ws, groups[key], xl_r)
            xl_r = write_rows(ws, bottom_rows, xl_r, None, False)
            set_footer(ws)
    elif output_mode == "nested":
        # ---- Nested hierarchy: a header + subtotal at every group level,
        #      detail rows at the innermost level, then one grand total. ----
        ws = wb.create_sheet(_xl_sheet_title(default_title, set()))
        apply_col_widths(ws)
        place_logo(ws)
        xl_r = write_hf(ws, header_items, start_row)
        xl_r = write_rows(ws, top_rows, xl_r, None, False)

        def emit_level(xl_r, subset, level):
            order, groups = partition_rows(subset, group_idxs[level])
            is_leaf = level == len(group_idxs) - 1
            for key in order:
                grows = groups[key]
                indent = "    " * level
                xl_r = write_group_header(ws, xl_r, "{}{}: {}".format(
                    indent, group_fields[level], "" if key is None else key))
                if is_leaf:
                    xl_r = write_band(ws, grows, xl_r)
                else:
                    xl_r = emit_level(xl_r, grows, level + 1)
                xl_r = write_total_row(
                    ws, xl_r,
                    "{}Subtotal · {}: {}".format(
                        indent, group_fields[level],
                        "" if key is None else key),
                    subtotal_of(grows))
            return xl_r

        xl_r = emit_level(xl_r, rows, 0)
        xl_r = write_total_row(ws, xl_r, "Grand Total", subtotal_of(rows))
        xl_r = write_rows(ws, bottom_rows, xl_r, None, False)
        set_footer(ws)
    else:
        # ---- Combined: one header + band + subtotal per unique combination
        #      of the group fields, then a grand total. ----
        order, groups = composite_partition(rows, group_idxs)
        ws = wb.create_sheet(_xl_sheet_title(default_title, set()))
        apply_col_widths(ws)
        place_logo(ws)
        xl_r = write_hf(ws, header_items, start_row)
        xl_r = write_rows(ws, top_rows, xl_r, None, False)
        for key in order:
            grows = groups[key]
            label = " · ".join(
                "{}: {}".format(group_fields[i], "" if k is None else k)
                for i, k in enumerate(key))
            xl_r = write_group_header(ws, xl_r, label)
            xl_r = write_band(ws, grows, xl_r)
            xl_r = write_total_row(ws, xl_r, "Subtotal", subtotal_of(grows))
        xl_r = write_total_row(ws, xl_r, "Grand Total", subtotal_of(rows))
        xl_r = write_rows(ws, bottom_rows, xl_r, None, False)
        set_footer(ws)

    if not wb.sheetnames:
        wb.create_sheet("Report")

    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


# =============================================================
# PDF export (mirrors build_excel_from_sketch, rendered to PDF)
# =============================================================
def _pdf_text(value):
    """Coerce a DB value into a display string for a PDF cell."""
    from decimal import Decimal
    from datetime import date, datetime, time
    if value is None:
        return ""
    if isinstance(value, bool):
        return "Yes" if value else "No"
    if isinstance(value, Decimal):
        return str(float(value))
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(value, date):
        return value.strftime("%Y-%m-%d")
    if isinstance(value, time):
        return value.strftime("%H:%M:%S")
    if isinstance(value, (bytes, bytearray)):
        try:
            return value.decode("utf-8", "replace")
        except Exception:
            return str(value)
    return str(value)


def _pdf_color(color):
    """Return a reportlab HexColor for a '#rrggbb'-style string, or None."""
    argb = _xl_hex(color)  # -> 'FFRRGGBB' or None
    if not argb:
        return None
    from reportlab.lib.colors import HexColor
    try:
        return HexColor("#" + argb[2:])  # drop the AA, keep RRGGBB
    except Exception:
        return None


def build_pdf_from_sketch(sk, bindings, columns, rows,
                          sql_fields=None, group_by=None,
                          output_mode="combined", orientation="portrait",
                          title=None, logo=None,
                          header_items=None, footer_items=None, sort=None):
    """
    Render a PDF that mirrors the uploaded sketch's layout, filled with the
    query result — the PDF counterpart of build_excel_from_sketch.

    Same header/detail/footer split and the same grouping behaviour:
      * group_by + output_mode="combined" -> one flow: per group a bold group
        header, its detail rows, a subtotal row; a grand total at the end.
      * group_by + output_mode="bursting" -> each group on its own page(s).
      * no group_by -> header + all detail rows + footer.

    All executed data rows are emitted; reportlab paginates automatically so
    nothing is truncated. Returns raw PDF bytes.
    """
    from io import BytesIO
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib import colors as rl_colors
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.enums import TA_LEFT, TA_CENTER, TA_RIGHT
    from reportlab.platypus import (
        SimpleDocTemplate, Table, TableStyle, Paragraph, Spacer, PageBreak,
        Image as RLImage,
    )

    bindings = bindings or {}
    grid = sk["grid"]
    nrows = sk["nrows"]
    ncols = sk["ncols"]
    header_rows = int(sk.get("headerRows") or 0)
    col_widths_in = sk.get("colWidths") or []

    # Field name -> column index within each data row tuple.
    col_index = {}
    for i, col in enumerate(columns or []):
        name = col["name"] if isinstance(col, dict) else str(col)
        col_index.setdefault(name, i)

    # Detail band = rows holding a binding (identical rule to the Excel path).
    row_has_field = [
        any(bindings.get(cell_key(r, c)) for c in range(ncols))
        for r in range(nrows)
    ]
    if True in row_has_field:
        first_detail = row_has_field.index(True)
        last_detail = len(row_has_field) - 1 - row_has_field[::-1].index(True)
    else:
        first_detail = last_detail = None
    band_rows = (list(range(first_detail, last_detail + 1))
                 if first_detail is not None else [])
    top_rows = (list(range(0, first_detail))
                if first_detail is not None else list(range(nrows)))
    bottom_rows = (list(range(last_detail + 1, nrows))
                   if first_detail is not None else [])

    band_field_by_col = {}
    for tr in band_rows:
        for c in range(ncols):
            f = bindings.get(cell_key(tr, c))
            if f:
                band_field_by_col[c] = f

    # ---- Page geometry + column widths (scaled to fit the printable area). ----
    page_size = landscape(A4) if str(orientation).lower() == "landscape" else A4
    margin = 0.5 * 72
    avail_w = page_size[0] - 2 * margin
    raw_w = [
        (col_widths_in[c] * 72 if c < len(col_widths_in) and col_widths_in[c]
         else None)
        for c in range(ncols)
    ]
    known = sum(w for w in raw_w if w)
    n_unknown = sum(1 for w in raw_w if not w)
    if n_unknown:
        fill = max((avail_w - known) / n_unknown, 0.6 * 72)
        raw_w = [w if w else fill for w in raw_w]
    total_w = sum(raw_w) or avail_w
    if total_w > avail_w:
        scale = avail_w / total_w
        raw_w = [w * scale for w in raw_w]
    col_widths_pt = raw_w or [avail_w]

    # ---- Paragraph-style cache (wrapping + bold/colour/align/size). ----
    _style_cache = {}

    def para_style(bold, align, size, color):
        key = (bold, align, size, color)
        st = _style_cache.get(key)
        if st is None:
            st = ParagraphStyle(
                "c{}".format(len(_style_cache)),
                fontName="Helvetica-Bold" if bold else "Helvetica",
                fontSize=size or 9,
                leading=(size or 9) + 2,
                alignment={"left": TA_LEFT, "center": TA_CENTER,
                           "right": TA_RIGHT}.get(align, TA_LEFT),
                textColor=color or rl_colors.black,
                wordWrap="CJK",
            )
            _style_cache[key] = st
        return st

    def P(text, bold=False, align="left", size=None, color=None):
        return Paragraph(esc(text), para_style(bold, align, size, color))

    # Accumulators for one table flow.
    def new_flow():
        return {"data": [], "style": []}

    def emit_template_row(flow, tr, data_row, detail):
        """Append sketch grid row `tr` as one visual row to `flow`."""
        out_r = len(flow["data"])
        row_cells = ["" for _ in range(ncols)]
        for c in range(ncols):
            cell = grid[tr][c]
            if cell.get("covered"):
                continue
            bound = bindings.get(cell_key(tr, c))
            value_is_num = False
            if bound and data_row is not None:
                idx = col_index.get(bound)
                raw = (data_row[idx]
                       if (idx is not None and idx < len(data_row)) else None)
                text = _pdf_text(raw)
                value_is_num = is_number(raw)
            elif bound:
                text = ""
            else:
                text = _pdf_text(cell.get("value"))
                value_is_num = bool(cell.get("isNum")) or is_number(cell.get("value"))

            style = cell.get("style") if isinstance(cell.get("style"), dict) else {}
            is_header = (not detail) and tr < header_rows
            bold = bool(style.get("bold")) or is_header
            align = {"Left": "left", "Center": "center",
                     "Right": "right"}.get(style.get("align"))
            if align is None and value_is_num:
                align = "right"
            size = _xl_font_size(style.get("fontSize"))
            color = _pdf_color(style.get("color"))
            row_cells[c] = P(text, bold=bold, align=align or "left",
                             size=size, color=color)

            colspan = int(cell.get("colspan") or 1)
            rowspan = int(cell.get("rowspan") or 1)
            if detail:
                rowspan = 1
            if colspan > 1 or rowspan > 1:
                flow["style"].append((
                    "SPAN", (c, out_r),
                    (c + colspan - 1, out_r + rowspan - 1)))

            bg = _pdf_color(style.get("backgroundColor"))
            if bg:
                flow["style"].append(("BACKGROUND", (c, out_r), (c, out_r), bg))
        flow["data"].append(row_cells)

    def emit_rows(flow, trs, data_row, detail):
        for tr in trs:
            emit_template_row(flow, tr, data_row, detail)

    def emit_band(flow, data_rows):
        if data_rows:
            for data_row in data_rows:
                emit_rows(flow, band_rows, data_row, True)
        else:
            emit_rows(flow, band_rows, None, True)

    def emit_total_row(flow, label, sums):
        out_r = len(flow["data"])
        row_cells = ["" for _ in range(ncols)]
        row_cells[0] = P(label, bold=True)
        for c, val in sums.items():
            if 0 <= c < ncols:
                row_cells[c] = P(_pdf_text(val), bold=True, align="right")
        flow["style"].append(("LINEABOVE", (0, out_r), (ncols - 1, out_r),
                              0.5, rl_colors.grey))
        flow["data"].append(row_cells)

    def emit_group_header(flow, text):
        out_r = len(flow["data"])
        row_cells = ["" for _ in range(ncols)]
        row_cells[0] = P(text, bold=True)
        if ncols > 1:
            flow["style"].append(("SPAN", (0, out_r), (ncols - 1, out_r)))
        flow["style"].append(("BACKGROUND", (0, out_r), (ncols - 1, out_r),
                              rl_colors.HexColor("#E8E8E8")))
        flow["data"].append(row_cells)

    def flow_to_table(flow):
        base = [
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("GRID", (0, 0), (-1, -1), 0.25, rl_colors.HexColor("#BFBFBF")),
            ("LEFTPADDING", (0, 0), (-1, -1), 3),
            ("RIGHTPADDING", (0, 0), (-1, -1), 3),
            ("TOPPADDING", (0, 0), (-1, -1), 2),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
        ]
        t = Table(flow["data"], colWidths=col_widths_pt, repeatRows=0)
        t.setStyle(TableStyle(base + flow["style"]))
        return t

    # ---- Build the story. ----
    story = []

    def hf_paragraphs(items):
        """User header/footer text boxes as bold paragraphs with their align."""
        out = []
        for item in (items or []):
            if not isinstance(item, dict):
                continue
            text = (item.get("text") or "").strip()
            if not text:
                continue
            align = str(item.get("align") or "left").lower()
            if align not in ("left", "center", "right"):
                align = "left"
            out.append(P(text, bold=True, align=align, size=11))
        return out

    # Header text boxes sit above the table.
    hdr_paras = hf_paragraphs(header_items)
    if hdr_paras:
        story.extend(hdr_paras)
        story.append(Spacer(1, 6))

    # Resolve ordered group fields -> indices (drop any the query didn't
    # return) and sort rows by the multi-key sort spec up-front.
    group_fields = normalize_group_fields(group_by)
    group_pairs = [(g, col_index.get(g)) for g in group_fields]
    group_pairs = [(g, i) for g, i in group_pairs if i is not None]
    group_fields = [g for g, i in group_pairs]
    group_idxs = [i for g, i in group_pairs]
    rows = sort_rows(rows, col_index, normalize_sort(sort))

    def subtotal_of(grows):
        sub = {}
        for c, f in band_field_by_col.items():
            idx = col_index.get(f)
            if idx is None:
                continue
            total, seen = 0, False
            for row in grows:
                cv = _xl_coerce(row[idx] if idx < len(row) else None)
                if is_number(cv):
                    total += cv
                    seen = True
            if seen:
                sub[c] = total
        return sub

    if not group_idxs:
        flow = new_flow()
        emit_rows(flow, top_rows, None, False)
        emit_band(flow, rows)
        emit_rows(flow, bottom_rows, None, False)
        story.append(flow_to_table(flow))
    elif output_mode == "bursting":
        # One unique combination of all group fields per page.
        order, groups = composite_partition(rows, group_idxs)
        if not order:
            flow = new_flow()
            emit_rows(flow, top_rows, None, False)
            emit_band(flow, [])
            emit_rows(flow, bottom_rows, None, False)
            story.append(flow_to_table(flow))
        for gi, key in enumerate(order):
            if gi > 0:
                story.append(PageBreak())
            flow = new_flow()
            label = " · ".join(
                "{}: {}".format(group_fields[i], "" if k is None else k)
                for i, k in enumerate(key))
            emit_group_header(flow, label)
            emit_rows(flow, top_rows, None, False)
            emit_band(flow, groups[key])
            emit_rows(flow, bottom_rows, None, False)
            story.append(flow_to_table(flow))
    elif output_mode == "nested":
        # Nested hierarchy: header + subtotal at every level, grand total last.
        flow = new_flow()
        emit_rows(flow, top_rows, None, False)

        def emit_level(subset, level):
            order, groups = partition_rows(subset, group_idxs[level])
            is_leaf = level == len(group_idxs) - 1
            for key in order:
                grows = groups[key]
                indent = "    " * level
                emit_group_header(flow, "{}{}: {}".format(
                    indent, group_fields[level], "" if key is None else key))
                if is_leaf:
                    emit_band(flow, grows)
                else:
                    emit_level(grows, level + 1)
                emit_total_row(flow, "{}Subtotal · {}: {}".format(
                    indent, group_fields[level], "" if key is None else key),
                    subtotal_of(grows))

        emit_level(rows, 0)
        emit_total_row(flow, "Grand Total", subtotal_of(rows))
        emit_rows(flow, bottom_rows, None, False)
        story.append(flow_to_table(flow))
    else:
        # Combined: one header + band + subtotal per unique combination of the
        # group fields, then a grand total.
        order, groups = composite_partition(rows, group_idxs)
        flow = new_flow()
        emit_rows(flow, top_rows, None, False)
        for key in order:
            grows = groups[key]
            label = " · ".join(
                "{}: {}".format(group_fields[i], "" if k is None else k)
                for i, k in enumerate(key))
            emit_group_header(flow, label)
            emit_band(flow, grows)
            emit_total_row(flow, "Subtotal", subtotal_of(grows))
        emit_total_row(flow, "Grand Total", subtotal_of(rows))
        emit_rows(flow, bottom_rows, None, False)
        story.append(flow_to_table(flow))

    if not story:
        story.append(Paragraph("No data", para_style(False, "left", 10, None)))

    # Tenant logo at the very top of the first page (once). Wrapped so a bad or
    # unreadable image never breaks the whole PDF export.
    if logo:
        try:
            data, _ct = logo
            img = RLImage(BytesIO(data), width=1.4 * 72, height=0.7 * 72,
                          kind="proportional")
            img.hAlign = "LEFT"
            story.insert(0, Spacer(1, 4))
            story.insert(0, img)
        except Exception as exc:
            logging.warning("PDF logo skipped (%s)", exc)

    # Standard page footer on every page: "Powered By MiHCM Reporting" on the
    # left and "<page> out of <total>" on the right — mirrors the RDL footer.
    # A two-pass canvas is needed because the total page count isn't known until
    # the whole document has been laid out.
    from reportlab.pdfgen import canvas as _rl_canvas

    class _FooterCanvas(_rl_canvas.Canvas):
        def __init__(self, *a, **kw):
            super().__init__(*a, **kw)
            self._saved = []

        def showPage(self):
            self._saved.append(dict(self.__dict__))
            self._startPage()

        def save(self):
            total = len(self._saved)
            for state in self._saved:
                self.__dict__.update(state)
                self._draw_footer(total)
                super().showPage()
            super().save()

        def _draw_footer(self, total):
            page_w = self._pagesize[0]
            y = margin * 0.55
            self.setFont("Helvetica", 8)
            self.setFillGray(0.35)
            self.drawString(margin, y, "Powered By MiHCM Reporting")
            self.drawRightString(
                page_w - margin, y,
                "{} out of {}".format(self._pageNumber, total))

    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=page_size,
        leftMargin=margin, rightMargin=margin,
        topMargin=margin, bottomMargin=margin,
        title=(title or sk.get("name") or "Report"),
    )
    doc.build(story, canvasmaker=_FooterCanvas)
    return buf.getvalue()