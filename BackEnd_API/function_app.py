import azure.functions as func
import logging
import json
import os
import base64
from urllib.parse import unquote
from datetime import date, datetime, time
from decimal import Decimal
from uuid import UUID
from Conn import getSaverName
from rdl_engine import (
    parse_to_sketch,
    generate_rdl,
    build_excel_from_sketch,
    build_pdf_from_sketch,
    cell_key,
)
from Conn import (
    parse_sql_fields,
    run_query,
)
from config import config

# Optional: only needed when reading Excel files from Azure Blob Storage.
try:
    from downloadBlob import GetExcel
except ImportError:
    GetExcel = None

# Uploads generated files (.xlsx / .rdl) to Blob and returns a SAS download URL.
from uploadBlob import upload_file_to_blob

# Per-tenant company-logo storage (Blob). The generated RDL / Excel / PDF embed
# the tenant's logo when one has been uploaded.
from logoBlob import (
    save_tenant_logo,
    get_tenant_logo,
    get_tenant_logo_sas,
    delete_tenant_logo,
    ALLOWED_LOGO_TYPES,
)

XLSX_MIME = (
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
)
PDF_MIME = "application/pdf"


app = func.FunctionApp(
    http_auth_level=func.AuthLevel.ANONYMOUS
)


# =============================================================
# JSON helpers
# =============================================================
def make_json_serializable(value):
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, time):
        return value.isoformat()
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, UUID):
        return str(value)
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    if isinstance(value, dict):
        return {
            str(key): make_json_serializable(item)
            for key, item in value.items()
        }
    if isinstance(value, (list, tuple, set)):
        return [make_json_serializable(item) for item in value]
    # Handle objects such as numpy values if returned by another library.
    if hasattr(value, "item"):
        try:
            return make_json_serializable(value.item())
        except Exception:
            pass
    if isinstance(value, (str, int, float, bool)):
        return value
    return str(value)


# Permissive CORS so a browser (Next.js dev server) can call the function
# directly if you choose not to use the Next.js proxy route. When you DO use
# the proxy (recommended), these headers are harmless.
_CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, x-functions-key",
}


def _preview(value, limit=500):
    """
    Return a short, log-safe string for any value. Long strings/blobs are
    truncated so App Insights is not flooded (e.g. base64 Excel payloads or
    large RDL/XLSX byte strings).
    """
    try:
        if isinstance(value, (bytes, bytearray)):
            return f"<{len(value)} bytes>"
        text = value if isinstance(value, str) else repr(value)
        if len(text) > limit:
            return f"{text[:limit]}... <+{len(text) - limit} chars>"
        return text
    except Exception:
        return "<unprintable>"


def _dated_filename(base_name, ext):
    """
    Build a meaningful, timestamped download name: "<base>_<YYYYMMDD_HHMMSS>.<ext>".

    `base_name` may arrive with or without an extension (the frontend sends e.g.
    "AttendanceReport.xlsx"); any trailing extension is stripped first so we never
    produce "report.xlsx_20250101.xlsx". The base is sanitised to safe filename
    characters, and a timestamp is appended so each download is unique and sorts
    chronologically.
    """
    import os as _os
    import re as _re

    raw = str(base_name or "report").strip()
    # Drop a trailing extension if one was included (.rdl/.xlsx/.pdf/...).
    root, _ext = _os.path.splitext(raw)
    root = (root or raw).strip()
    # Keep letters/digits/space/_/-; collapse the rest to underscores.
    safe = _re.sub(r"[^A-Za-z0-9 _-]+", "_", root).strip(" _-")
    safe = _re.sub(r"\s+", "_", safe) or "report"
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    return f"{safe}_{stamp}.{ext.lstrip('.')}"


def _loggable_request_body(req_body):
    """
    Return a copy of the parsed request body safe to dump into logs.

    UserInput.ExcelBase64 can be megabytes of base64 for a real workbook —
    logging it in full would flood App Insights, so it's replaced with a
    short size summary. Everything else is logged as-is.
    """
    if not isinstance(req_body, dict):
        return req_body

    safe_body = dict(req_body)
    user_input = safe_body.get("UserInput")
    if isinstance(user_input, dict):
        safe_user_input = dict(user_input)
        for key in ("ExcelBase64", "excelBase64"):
            value = safe_user_input.get(key)
            if isinstance(value, str) and value:
                safe_user_input[key] = f"<{len(value)} base64 chars omitted>"
        safe_body["UserInput"] = safe_user_input
    return safe_body


def _json_response(payload, status_code=200):
    """Return a JSON response after converting unsupported Python values."""
    safe_payload = make_json_serializable(payload)
    ok_flag = safe_payload.get("ok") if isinstance(safe_payload, dict) else None
    logging.info(
        "OUTPUT response -> status=%s ok=%s body=%s",
        status_code,
        ok_flag,
        _preview(json.dumps(safe_payload, ensure_ascii=False)),
    )
    return func.HttpResponse(
        body=json.dumps(safe_payload, ensure_ascii=False),
        status_code=status_code,
        mimetype="application/json",
        headers=_CORS_HEADERS,
    )


# =============================================================
# Excel reading (base64 first, then Blob Storage, then local file)
# =============================================================
def _filename_from_path(excel_path):
    """
    Derive a bare filename (with a clean extension) from a blob URL or a
    local path. Blob URLs carry a SAS query string (?sv=...&sig=...) that
    os.path.basename() does not strip, which corrupts extension sniffing
    downstream in parse_to_sketch (e.g. "file.xlsx?sv=...&sig=..." instead
    of "file.xlsx").
    """
    logging.info("_filename_from_path INPUT: %s", _preview(excel_path))
    without_query = excel_path.split("?", 1)[0].split("#", 1)[0]
    name = os.path.basename(without_query) or without_query.replace("\\", "/").rsplit("/", 1)[-1]
    resolved = unquote(name) or "workbook.xlsx"
    logging.info('abc')
    logging.info("_filename_from_path OUTPUT filename: %s", resolved)
    return resolved


def _read_excel_bytes(excel_path):
    """
    Return (file_bytes, filename, error_response) for a path/URL source.

    Tries Azure Blob Storage via downloadBlob.GetExcel when available, then
    falls back to the local filesystem. On failure, error_response is a
    ready-to-return HttpResponse and file_bytes is None.
    """
    logging.info("_read_excel_bytes INPUT path/url: %s", _preview(excel_path))
    filename = _filename_from_path(excel_path)

    # ---- 1) Azure Blob Storage (if the helper is present) ----
    if GetExcel is not None:
        try:
            logging.info("Uploaded Excel file blob URL: %s", excel_path)
            result = GetExcel(excel_path)
            # GetExcel may return raw bytes OR a temp file path (str).
            if isinstance(result, (bytes, bytearray)):
                if result:
                    logging.info(
                        "Downloaded Excel file from blob URL: %s (%d bytes)",
                        excel_path, len(result),
                    )
                    return bytes(result), filename, None
            elif isinstance(result, str) and os.path.isfile(result):
                with open(result, "rb") as fh:
                    data = fh.read()
                if data:
                    logging.info(
                        "Downloaded Excel file from blob URL: %s (%d bytes)",
                        excel_path, len(data),
                    )
                    return data, filename, None
            logging.info(
                "Blob URL %s returned no data; falling back to local file.",
                excel_path,
            )
        except Exception as exc:
            logging.warning(
                "Blob download failed for URL %s (%s); trying local file.",
                excel_path, exc,
            )

    # ---- 2) Local filesystem ----
    if not os.path.isfile(excel_path):
        return None, filename, _json_response(
            {"ok": False, "error": f"File not found: {excel_path}"},
            status_code=404,
        )

    try:
        with open(excel_path, "rb") as excel_file:
            file_bytes = excel_file.read()
    except PermissionError as exc:
        logging.exception("Permission denied while reading Excel file")
        return None, filename, _json_response(
            {
                "ok": False,
                "error": "Permission denied while reading Excel file",
                "details": str(exc),
            },
            status_code=403,
        )

    if not file_bytes:
        return None, filename, _json_response(
            {"ok": False, "error": "Excel file is empty"},
            status_code=400,
        )

    logging.info(
        "_read_excel_bytes OUTPUT: filename=%s bytes=%d (source=local)",
        filename, len(file_bytes),
    )
    return file_bytes, filename, None


def _read_excel_from_input(user_input):
    """
    Resolve Excel bytes from UserInput, supporting either:
      - ExcelBase64 (+ optional FileName)   <- what the browser upload sends
      - ExcelPath   (blob url / local path) <- original behaviour

    Returns (file_bytes, filename, error_response).
    """
    logging.info(
        "_read_excel_from_input INPUT keys: %s",
        list(user_input.keys()) if isinstance(user_input, dict) else type(user_input).__name__,
    )
    b64 = user_input.get("ExcelBase64") or user_input.get("excelBase64")
    if b64:
        logging.info("_read_excel_from_input: source=base64 (%d chars)", len(b64))
        try:
            # Tolerate a "data:...;base64," prefix if the client sends one.
            if "," in b64 and b64.strip().lower().startswith("data:"):
                b64 = b64.split(",", 1)[1]
            file_bytes = base64.b64decode(b64)
        except Exception as exc:
            return None, None, _json_response(
                {"ok": False, "error": "ExcelBase64 is not valid base64",
                 "details": str(exc)},
                status_code=400,
            )
        if not file_bytes:
            return None, None, _json_response(
                {"ok": False, "error": "ExcelBase64 decoded to empty bytes"},
                status_code=400,
            )
        filename = user_input.get("FileName") or "workbook.xlsx"
        logging.info(
            "Excel file uploaded as base64 (no blob URL): %s (%d bytes)",
            filename, len(file_bytes),
        )
        logging.info(
            "_read_excel_from_input OUTPUT: filename=%s bytes=%d (source=base64)",
            filename, len(file_bytes),
        )
        return file_bytes, filename, None

    excel_path = user_input.get("ExcelPath")
    logging.info(
        "_read_excel_from_input: source=path/url -> %s", _preview(excel_path))
    if not excel_path:
        return None, None, _json_response(
            {"ok": False,
             "error": "Provide ExcelBase64 (+FileName) or ExcelPath"},
            status_code=400,
        )
    return _read_excel_bytes(excel_path)


# =============================================================
# Excel building (for the GenerateExcel export)
# =============================================================
def _excel_cell(value):
    """Coerce a DB value into something openpyxl can write to a cell."""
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


def _hf_texts(items):
    """Flatten header/footer boxes to their non-empty text strings, in order."""
    out = []
    for item in (items or []):
        if isinstance(item, dict):
            text = (item.get("text") or "").strip()
            if text:
                out.append(text)
    return out


def build_excel_bytes(columns, rows, sheet_name="Data", logo=None,
                      header_items=None, footer_items=None):
    """
    Build an .xlsx (as raw bytes) from a column list + rows (the flat-dump
    fallback used when there is no sketch).

    Layout: an optional tenant logo at the top, then any user header text boxes
    as bold rows, then the column-header row and the data. Every sheet carries
    the standard print footer — "Powered By MiHCM Reporting" (left) and
    "<page> out of <total>" (right). `footer_items` is accepted for call
    compatibility but no longer rendered as content (the footer is fixed).
    """
    from io import BytesIO
    from openpyxl import Workbook

    logging.info(
        "build_excel_bytes INPUT: columns=%d rows=%d sheet=%s logo=%s hdr=%d ftr=%d",
        len(columns), len(rows), sheet_name, "yes" if logo else "no",
        len(header_items or []), len(footer_items or []),
    )

    header = [c["name"] if isinstance(c, dict) else str(c) for c in columns]
    hdr_texts = _hf_texts(header_items)

    from openpyxl.styles import Font
    wb = Workbook()
    ws = wb.active
    ws.title = (sheet_name or "Data")[:31]

    logo_rows = 0
    if logo:
        logo_rows = 4
        try:
            from openpyxl.drawing.image import Image as _XLImage
            data, _ct = logo
            img = _XLImage(BytesIO(data))
            img.width, img.height = 134, 67
            img.anchor = "A1"
            ws.add_image(img)
            ws.row_dimensions[1].height = 54
        except Exception as exc:
            logging.warning("Excel logo skipped (%s)", exc)
            logo_rows = 0

    r = 1 + logo_rows
    # User header text boxes, bold, one per row.
    for text in hdr_texts:
        ws.cell(row=r, column=1, value=text).font = Font(bold=True)
        r += 1
    # Column headers + data.
    for j, h in enumerate(header):
        ws.cell(row=r, column=j + 1, value=h).font = Font(bold=True)
    r += 1
    for row in rows:
        for j, v in enumerate(row):
            ws.cell(row=r, column=j + 1, value=_excel_cell(v))
        r += 1

    # Standard print footer on every page: "Powered By MiHCM Reporting" (left)
    # and "<page> out of <total>" (right). &P/&N are Excel's page-count codes.
    for hf in (ws.oddFooter, ws.evenFooter):
        hf.left.text = "Powered By MiHCM Reporting"
        hf.right.text = "&P out of &N"

    buf = BytesIO()
    wb.save(buf)
    result = buf.getvalue()
    logging.info("build_excel_bytes OUTPUT: %d bytes", len(result))
    return result


def _flat_pdf_sketch(columns):
    """
    Build a minimal 2-row sketch (+ bindings) for a plain PDF dump when no
    template Sketch was supplied: row 0 = bold column headers, row 1 = a detail
    band with one cell bound to each query column. Mirrors the flat fallback
    that build_excel_bytes provides for the Excel export.
    """
    names = [c["name"] if isinstance(c, dict) else str(c) for c in (columns or [])]
    ncols = max(len(names), 1)

    def _cell(value=None, bold=False, covered=False):
        return {
            "value": value, "isNum": False,
            "colspan": 1, "rowspan": 1, "covered": covered,
            "style": {"bold": True} if bold else {},
        }

    header_row = [_cell(n, bold=True) for n in names] or [_cell("", bold=True)]
    detail_row = [_cell(None) for _ in range(ncols)]
    bindings = {cell_key(1, c): names[c] for c in range(len(names))}

    sketch = {
        "grid": [header_row, detail_row],
        "nrows": 2,
        "ncols": ncols,
        "headerRows": 1,
        "colWidths": [],
        "name": "Report",
    }
    return sketch, bindings


# =============================================================
# HTTP trigger
# =============================================================
@app.route(route="http_trigger", methods=["POST", "OPTIONS"])
def http_trigger(req: func.HttpRequest) -> func.HttpResponse:
    logging.info(
        "Python HTTP trigger function processed a request. method=%s url=%s",
        req.method, _preview(req.url),
    )

    # CORS preflight
    if req.method == "OPTIONS":
        logging.info("OUTPUT response -> status=204 (CORS preflight)")
        return func.HttpResponse(status_code=204, headers=_CORS_HEADERS)

    # Defaults prevent UnboundLocalError.
    db_type = ""
    user_input = None
    user_id = None
    tenant_code = None
    input_type = None

    # ---------------------------------------------------------
    # Parse request body
    # ---------------------------------------------------------
    try:
        raw_body = req.get_body()
        req_body = json.loads(raw_body)

        # Tolerate a body that was JSON-encoded twice (e.g. a client sent
        # JSON.stringify(JSON.stringify(payload))). The first json.loads
        # then yields a plain string instead of an object, so unwrap once
        # more before giving up.
        if isinstance(req_body, str):
            req_body = json.loads(req_body)

        if not isinstance(req_body, dict):
            return _json_response(
                {"ok": False,
                 "error": "Request body must be a JSON object",
                 "details": f"Got {type(req_body).__name__} instead of an object"},
                status_code=400,
            )

        logging.info(
            "Incoming request JSON: %s",
            json.dumps(_loggable_request_body(req_body), ensure_ascii=False),
        )

        user_input = req_body.get("UserInput")
        user_id = req_body.get("UserId")
        tenant_code = req_body.get("TenantCode")
        db_type = req_body.get("DBType") or ""
        input_type = req_body.get("InputType")
        logging.info(
            "Parsed request fields -> InputType=%s UserId=%s TenantCode=%s "
            "DBType=%s UserInput keys=%s",
            input_type, user_id, tenant_code, db_type,
            list(user_input.keys()) if isinstance(user_input, dict) else type(user_input).__name__,
        )
    except json.JSONDecodeError as exc:
        logging.exception("Invalid JSON body")
        return _json_response(
            {"ok": False, "error": "Invalid JSON body", "details": str(exc)},
            status_code=400,
        )
    except Exception as exc:
        logging.exception("Could not read request body")
        return _json_response(
            {"ok": False, "error": "Could not read request body",
             "details": str(exc)},
            status_code=400,
        )

    # ---------------------------------------------------------
    # Validate common request properties
    # ---------------------------------------------------------
    if not input_type:
        return _json_response(
            {"ok": False, "error": "InputType is required"}, status_code=400)

    if not isinstance(user_input, dict):
        return _json_response(
            {"ok": False, "error": "UserInput must be a JSON object"},
            status_code=400)

    # Resolve DB target early (used by SQL column discovery).
    if db_type == "PAYROLL":
        server = config.Proll_DB_SERVER
        database = config.Proll_DB_DATABASE
    else:  # CORE and anything else
        server = config.DB_SERVER
        database = config.DB_DATABASE
    logging.info(
        "Resolved DB target -> DBType=%s server=%s database=%s",
        db_type or "(default)", server, database,
    )

    if not user_id or not tenant_code:
        return _json_response(
            {"ok": False,
             "error": "Missing required parameters: UserId, TenantCode"},
            status_code=400)

    try:
        logging.info(
            "getSaverName INPUT -> server=%s database=%s tenant_code=%s",
            server, database, tenant_code,
        )
        server_result = getSaverName(server, database, tenant_code)
        logging.info("getSaverName OUTPUT (server_result): %s", server_result)
    except Exception:
        logging.exception("getSaverName failed; server_result set to None")
        server_result = None

    # =========================================================
    # GetExcelAndSql — parse Excel + run SQL, return sketch + fields.
    # =========================================================
    if input_type == "GetExcelAndSql":
        logging.info("Branch GetExcelAndSql: start")
        # The SQL query is optional: a user can upload an Excel sketch on its
        # own and move straight to mapping. When a query is supplied we discover
        # its fields; when it is absent we return an empty field list.
        sql_query = user_input.get("Query") or ""
        logging.info("GetExcelAndSql INPUT Query: %s", _preview(sql_query))

        if not isinstance(sql_query, str):
            return _json_response(
                {"ok": False, "error": "Query must be a string"},
                status_code=400)

        try:
            file_bytes, filename, error_response = _read_excel_from_input(user_input)
            if error_response is not None:
                return error_response

            logging.info(
                "Parsing Excel file: %s (%d bytes)", filename, len(file_bytes))
            sketch = parse_to_sketch(file_bytes, filename)
            logging.info(
                "parse_to_sketch OUTPUT: %s", _preview(make_json_serializable(sketch)))

            fields = []
            if sql_query.strip():
                logging.info(
                    "parse_sql_fields INPUT -> DBType=%s tenant_code=%s query=%s",
                    db_type, tenant_code, _preview(sql_query))
                _, fields = parse_sql_fields(
                    query=sql_query,
                    DBType=db_type,
                    server_result=server_result,
                    tenant_code=tenant_code,
                )
                logging.info(
                    "parse_sql_fields OUTPUT fields: %s",
                    _preview(make_json_serializable(fields)))
            else:
                logging.info("No SQL query supplied — skipping field discovery")

            return _json_response(
                {
                    "ok": True,
                    "inputType": input_type,
                    "userId": user_id,
                    "tenantCode": tenant_code,
                    "dbType": db_type,
                    "fileName": filename,
                    "sketch": make_json_serializable(sketch),
                    "fields": make_json_serializable(fields),
                    "sql": sql_query,
                },
                status_code=200,
            )
        except Exception as exc:
            logging.exception("GetExcelAndSql failed")
            return _json_response(
                {"ok": False, "error": str(exc),
                 "errorType": type(exc).__name__},
                status_code=500)

    # =========================================================
    # GenerateRdl — build the final RDL from sketch + bindings + SQL.
    # =========================================================
    if input_type == "GenerateRdl":
        logging.info("Branch GenerateRdl: start")
        sketch = user_input.get("Sketch")
        bindings = user_input.get("Bindings") or {}
        sql_query = user_input.get("Query") or ""
        fields = user_input.get("Fields")
        matrix = user_input.get("Matrix")
        header_items = user_input.get("Header") or []
        footer_items = user_input.get("Footer") or []
        orientation = (user_input.get("Orientation") or "portrait")
        logging.info(
            "GenerateRdl INPUT -> bindings=%d fields=%s matrix=%s "
            "header=%d footer=%d orientation=%s query=%s",
            len(bindings) if isinstance(bindings, dict) else 0,
            "yes" if fields else "no",
            "yes" if matrix else "no",
            len(header_items) if isinstance(header_items, list) else 0,
            len(footer_items) if isinstance(footer_items, list) else 0,
            orientation, _preview(sql_query),
        )

        if not isinstance(sketch, dict):
            return _json_response(
                {"ok": False,
                 "error": "Sketch is required and must be a JSON object"},
                status_code=400)
        if not isinstance(bindings, dict):
            return _json_response(
                {"ok": False,
                 "error": 'Bindings must be an object of { "row_col": "FieldName" }'},
                status_code=400)
        if matrix is not None and not isinstance(matrix, dict):
            return _json_response(
                {"ok": False,
                 "error": "Matrix must be a JSON object when provided"},
                status_code=400)
        if not isinstance(header_items, list):
            return _json_response(
                {"ok": False, "error": "Header must be an array when provided"},
                status_code=400)
        if not isinstance(footer_items, list):
            return _json_response(
                {"ok": False, "error": "Footer must be an array when provided"},
                status_code=400)

        try:
            logging.info("generate_rdl INPUT: calling with sketch + bindings")
            logo = get_tenant_logo(tenant_code)
            logging.info("GenerateRdl: tenant logo %s", "present" if logo else "none")
            rdl_xml = generate_rdl(
                sketch, bindings, sql_query, sql_fields=fields, matrix=matrix,
                header_items=header_items, footer_items=footer_items,
                orientation=orientation, logo=logo)
            logging.info(
                "generate_rdl OUTPUT: %d chars of RDL XML", len(rdl_xml))
            base_name = sketch.get("baseName") or sketch.get("name") or "report"
            rdl_file_name = _dated_filename(base_name, "rdl")
            logging.info(
                "upload_file_to_blob INPUT -> name=%s type=application/xml bytes=%d",
                rdl_file_name, len(rdl_xml.encode("utf-8")))
            file_url = upload_file_to_blob(
                rdl_xml.encode("utf-8"), rdl_file_name, "application/xml")
            logging.info("upload_file_to_blob OUTPUT url: %s", _preview(file_url))
            return _json_response(
                {
                    "ok": True,
                    "inputType": input_type,
                    "userId": user_id,
                    "tenantCode": tenant_code,
                    "dbType": db_type,
                    "fileName": rdl_file_name,
                    "fileUrl": file_url,
                },
                status_code=200,
            )
        except Exception as exc:
            logging.exception("GenerateRdl failed")
            return _json_response(
                {"ok": False, "error": str(exc),
                 "errorType": type(exc).__name__},
                status_code=500)

    # =========================================================
    # GenerateExcel — run the SQL and return the result rows as an .xlsx.
    # =========================================================
    if input_type == "GenerateExcel":
        logging.info("Branch GenerateExcel: start")
        sql_query = user_input.get("Query")
        query_params = user_input.get("Params") or {}
        file_name = user_input.get("FileName") or "query-data.xlsx"
        # Optional layout inputs. When a Sketch + Bindings are supplied, the
        # result mirrors the uploaded template (like GenerateRdl); otherwise it
        # falls back to a flat dump of the query columns + rows.
        sketch = user_input.get("Sketch")
        sketch_bindings = user_input.get("Bindings") or {}
        sketch_fields = user_input.get("Fields")
        group_by = user_input.get("GroupBy") or None
        output_mode = user_input.get("OutputMode") or "combined"
        sort = user_input.get("Sort") or []
        header_items = user_input.get("Header") or []
        footer_items = user_input.get("Footer") or []
        logging.info(
            "GenerateExcel INPUT -> file_name=%s params=%d sketch=%s "
            "bindings=%d group_by=%s output_mode=%s sort=%s query=%s",
            file_name,
            len(query_params) if isinstance(query_params, dict) else 0,
            "yes" if sketch else "no",
            len(sketch_bindings) if isinstance(sketch_bindings, dict) else 0,
            group_by, output_mode, _preview(sort), _preview(sql_query),
        )

        if not sql_query:
            return _json_response(
                {"ok": False, "error": "Query is required"}, status_code=400)
        if not isinstance(sql_query, str):
            return _json_response(
                {"ok": False, "error": "Query must be a string"}, status_code=400)
        if not isinstance(query_params, dict):
            return _json_response(
                {"ok": False, "error": "Params must be an object when provided"},
                status_code=400)
        if sketch is not None and not isinstance(sketch, dict):
            return _json_response(
                {"ok": False, "error": "Sketch must be a JSON object when provided"},
                status_code=400)
        if not isinstance(sketch_bindings, dict):
            return _json_response(
                {"ok": False, "error": "Bindings must be an object when provided"},
                status_code=400)
        # Meaningful, timestamped download name regardless of what was sent.
        file_name = _dated_filename(file_name, "xlsx")

        try:
            logging.info(
                "run_query INPUT -> DBType=%s tenant_code=%s params=%s query=%s",
                db_type, tenant_code, _preview(query_params), _preview(sql_query))
            columns, rows = run_query(
                query=sql_query,
                DBType=db_type,
                server_result=server_result,
                tenant_code=tenant_code,
                params=query_params,
            )
            logging.info(
                "run_query OUTPUT -> columns=%d rows=%d",
                len(columns), len(rows))

            # Structured output when we have a sketch with at least one binding;
            # plain dump otherwise.
            structured = bool(isinstance(sketch, dict) and sketch_bindings)
            logging.info("GenerateExcel: structured output = %s", structured)
            logo = get_tenant_logo(tenant_code)
            logging.info("GenerateExcel: tenant logo %s", "present" if logo else "none")
            if structured:
                xlsx_bytes = build_excel_from_sketch(
                    sketch, sketch_bindings, columns, rows,
                    sql_fields=sketch_fields,
                    group_by=group_by, output_mode=output_mode, logo=logo,
                    header_items=header_items, footer_items=footer_items,
                    sort=sort)
                logging.info(
                    "build_excel_from_sketch OUTPUT: %d bytes", len(xlsx_bytes))
            else:
                xlsx_bytes = build_excel_bytes(
                    columns, rows, logo=logo,
                    header_items=header_items, footer_items=footer_items)

            logging.info(
                "upload_file_to_blob INPUT -> name=%s type=%s bytes=%d",
                file_name, XLSX_MIME, len(xlsx_bytes))
            file_url = upload_file_to_blob(xlsx_bytes, file_name, XLSX_MIME)
            logging.info("upload_file_to_blob OUTPUT url: %s", _preview(file_url))

            return _json_response(
                {
                    "ok": True,
                    "inputType": input_type,
                    "userId": user_id,
                    "tenantCode": tenant_code,
                    "dbType": db_type,
                    "fileName": file_name,
                    "fileUrl": file_url,
                    "rowCount": len(rows),
                    "structured": structured,
                    "columns": make_json_serializable(columns),
                },
                status_code=200,
            )
        except Exception as exc:
            logging.exception("GenerateExcel failed")
            return _json_response(
                {"ok": False, "error": str(exc),
                 "errorType": type(exc).__name__},
                status_code=500)

    # =========================================================
    # GeneratePdf — run the SQL and return the result rows as a .pdf.
    # Mirrors GenerateExcel: same sketch + bindings + grouping, rendered to PDF.
    # =========================================================
    if input_type == "GeneratePdf":
        logging.info("Branch GeneratePdf: start")
        sql_query = user_input.get("Query")
        query_params = user_input.get("Params") or {}
        file_name = user_input.get("FileName") or "query-data.pdf"
        sketch = user_input.get("Sketch")
        sketch_bindings = user_input.get("Bindings") or {}
        sketch_fields = user_input.get("Fields")
        group_by = user_input.get("GroupBy") or None
        output_mode = user_input.get("OutputMode") or "combined"
        sort = user_input.get("Sort") or []
        orientation = (user_input.get("Orientation") or "portrait")
        header_items = user_input.get("Header") or []
        footer_items = user_input.get("Footer") or []
        logging.info(
            "GeneratePdf INPUT -> file_name=%s params=%d sketch=%s "
            "bindings=%d group_by=%s output_mode=%s sort=%s orientation=%s query=%s",
            file_name,
            len(query_params) if isinstance(query_params, dict) else 0,
            "yes" if sketch else "no",
            len(sketch_bindings) if isinstance(sketch_bindings, dict) else 0,
            group_by, output_mode, _preview(sort), orientation, _preview(sql_query),
        )

        if not sql_query:
            return _json_response(
                {"ok": False, "error": "Query is required"}, status_code=400)
        if not isinstance(sql_query, str):
            return _json_response(
                {"ok": False, "error": "Query must be a string"}, status_code=400)
        if not isinstance(query_params, dict):
            return _json_response(
                {"ok": False, "error": "Params must be an object when provided"},
                status_code=400)
        if sketch is not None and not isinstance(sketch, dict):
            return _json_response(
                {"ok": False, "error": "Sketch must be a JSON object when provided"},
                status_code=400)
        if not isinstance(sketch_bindings, dict):
            return _json_response(
                {"ok": False, "error": "Bindings must be an object when provided"},
                status_code=400)
        # Meaningful, timestamped download name regardless of what was sent.
        file_name = _dated_filename(file_name, "pdf")

        try:
            logging.info(
                "run_query INPUT -> DBType=%s tenant_code=%s params=%s query=%s",
                db_type, tenant_code, _preview(query_params), _preview(sql_query))
            columns, rows = run_query(
                query=sql_query,
                DBType=db_type,
                server_result=server_result,
                tenant_code=tenant_code,
                params=query_params,
            )
            logging.info(
                "run_query OUTPUT -> columns=%d rows=%d",
                len(columns), len(rows))

            # Structured PDF when a sketch + at least one binding is supplied;
            # otherwise a plain tabular dump of the query columns + rows.
            structured = bool(isinstance(sketch, dict) and sketch_bindings)
            logging.info("GeneratePdf: structured output = %s", structured)
            logo = get_tenant_logo(tenant_code)
            logging.info("GeneratePdf: tenant logo %s", "present" if logo else "none")
            if structured:
                pdf_bytes = build_pdf_from_sketch(
                    sketch, sketch_bindings, columns, rows,
                    sql_fields=sketch_fields,
                    group_by=group_by, output_mode=output_mode,
                    orientation=orientation,
                    title=sketch.get("name") or file_name, logo=logo,
                    header_items=header_items, footer_items=footer_items,
                    sort=sort)
            else:
                # Flat dump: wrap the columns/rows in a minimal one-band sketch.
                flat_sketch, flat_bindings = _flat_pdf_sketch(columns)
                pdf_bytes = build_pdf_from_sketch(
                    flat_sketch, flat_bindings, columns, rows,
                    group_by=group_by, output_mode=output_mode,
                    orientation=orientation, title=file_name, logo=logo,
                    header_items=header_items, footer_items=footer_items,
                    sort=sort)
            logging.info(
                "build_pdf_from_sketch OUTPUT: %d bytes", len(pdf_bytes))

            logging.info(
                "upload_file_to_blob INPUT -> name=%s type=%s bytes=%d",
                file_name, PDF_MIME, len(pdf_bytes))
            file_url = upload_file_to_blob(pdf_bytes, file_name, PDF_MIME)
            logging.info("upload_file_to_blob OUTPUT url: %s", _preview(file_url))

            return _json_response(
                {
                    "ok": True,
                    "inputType": input_type,
                    "userId": user_id,
                    "tenantCode": tenant_code,
                    "dbType": db_type,
                    "fileName": file_name,
                    "fileUrl": file_url,
                    "rowCount": len(rows),
                    "structured": structured,
                    "columns": make_json_serializable(columns),
                },
                status_code=200,
            )
        except Exception as exc:
            logging.exception("GeneratePdf failed")
            return _json_response(
                {"ok": False, "error": str(exc),
                 "errorType": type(exc).__name__},
                status_code=500)

    # =========================================================
    # GetLogo — does this tenant have a logo? Return a display URL if so.
    # =========================================================
    if input_type == "GetLogo":
        logging.info("Branch GetLogo: start tenant=%s", tenant_code)
        try:
            info = get_tenant_logo_sas(tenant_code)
            return _json_response(
                {
                    "ok": True,
                    "inputType": input_type,
                    "tenantCode": tenant_code,
                    "hasLogo": bool(info),
                    "logoUrl": info["url"] if info else None,
                    "contentType": info["contentType"] if info else None,
                },
                status_code=200,
            )
        except Exception as exc:
            logging.exception("GetLogo failed")
            return _json_response(
                {"ok": False, "error": str(exc),
                 "errorType": type(exc).__name__},
                status_code=500)

    # =========================================================
    # SaveLogo — store (overwrite) this tenant's logo.
    #   UserInput: { "ImageBase64": "<base64>", "ContentType": "image/png" }
    #   ImageBase64 may be a bare base64 string or a "data:...;base64,..." URL.
    # =========================================================
    if input_type == "SaveLogo":
        logging.info("Branch SaveLogo: start tenant=%s", tenant_code)
        image_b64 = user_input.get("ImageBase64") or ""
        content_type = user_input.get("ContentType") or ""
        if not image_b64:
            return _json_response(
                {"ok": False, "error": "ImageBase64 is required"}, status_code=400)
        # Accept a data URL; pull the MIME + payload out of it if present.
        if image_b64.startswith("data:"):
            try:
                head, image_b64 = image_b64.split(",", 1)
                if not content_type and ";" in head:
                    content_type = head[5:].split(";", 1)[0]
            except ValueError:
                return _json_response(
                    {"ok": False, "error": "Malformed data URL"}, status_code=400)
        try:
            image_bytes = base64.b64decode(image_b64, validate=False)
        except Exception:
            return _json_response(
                {"ok": False, "error": "ImageBase64 is not valid base64"},
                status_code=400)
        try:
            result = save_tenant_logo(tenant_code, image_bytes, content_type)
            info = get_tenant_logo_sas(tenant_code)
            return _json_response(
                {
                    "ok": True,
                    "inputType": input_type,
                    "tenantCode": tenant_code,
                    "hasLogo": True,
                    "logoUrl": info["url"] if info else None,
                    "contentType": result.get("contentType"),
                },
                status_code=200,
            )
        except ValueError as exc:
            return _json_response(
                {"ok": False, "error": str(exc)}, status_code=400)
        except Exception as exc:
            logging.exception("SaveLogo failed")
            return _json_response(
                {"ok": False, "error": str(exc),
                 "errorType": type(exc).__name__},
                status_code=500)

    # =========================================================
    # DeleteLogo — remove this tenant's logo.
    # =========================================================
    if input_type == "DeleteLogo":
        logging.info("Branch DeleteLogo: start tenant=%s", tenant_code)
        try:
            removed = delete_tenant_logo(tenant_code)
            return _json_response(
                {
                    "ok": True,
                    "inputType": input_type,
                    "tenantCode": tenant_code,
                    "removed": removed,
                    "hasLogo": False,
                },
                status_code=200,
            )
        except Exception as exc:
            logging.exception("DeleteLogo failed")
            return _json_response(
                {"ok": False, "error": str(exc),
                 "errorType": type(exc).__name__},
                status_code=500)

    # =========================================================
    # Unknown InputType
    # =========================================================
    return _json_response(
        {
            "ok": False,
            "error": f"Unknown InputType: {input_type}",
            "supportedInputTypes": [
                "GetExcelAndSql",
                "GenerateRdl",
                "GenerateExcel",
                "GeneratePdf",
                "GetLogo",
                "SaveLogo",
                "DeleteLogo",
            ],
        },
        status_code=400,
    )
