"""
cli.py — stdin/stdout JSON bridge.

`lib/python.ts` spawns this script, writes ONE JSON request object to stdin,
and reads ONE JSON response object from stdout. Nothing else is printed to
stdout (logs go to stderr) so the Node side can always JSON.parse the result.

Request (stdin):
    {
      "cmd": "parse" | "parse-sql" | "generate",   # aliases accepted below
      ...action-specific fields...
    }

Response (stdout):
    { "ok": true,  ...data... }
    { "ok": false, "error": "...", "errorType": "..." }

Actions
-------
parse       Excel -> sketch
            in : { "excelBase64": "...", "fileName": "book.xlsx" }
                 OR { "excelPath": "C:/path/book.xlsx" }
            out: { "ok": true, "sketch": {...}, "fileName": "..." }

parse-sql   SQL -> field list  (runs the query, reads columns)
            in : { "sql": "SELECT ...", "dbType": "CORE",
                   "tenantCode": "t1" }            # dbType/tenantCode optional
            out: { "ok": true, "fields": ["Col1","Col2",...] }

generate    sketch + bindings + sql -> RDL
            in : { "sketch": {...}, "bindings": {...},
                   "sql": "SELECT ...", "fields": ["..."] }
            out: { "ok": true, "rdl": "<Report.../>", "fileName": "report.rdl" }
"""

import os
import sys
import json
import base64
import logging
from datetime import date, datetime, time
from decimal import Decimal
from uuid import UUID

# ------------------------------------------------------------------
# Make imports work whether spawned as `python cli.py` (from the
# project root) or `python cli.py` (from inside the python/ folder).
# ------------------------------------------------------------------
_HERE = os.path.dirname(os.path.abspath(__file__))
_ROOT = os.path.dirname(_HERE)
for _p in (_ROOT, _HERE):
    if _p not in sys.path:
        sys.path.insert(0, _p)

try:
    from rdl_engine import parse_to_sketch, generate_rdl
    from Conn import parse_sql_fields, getSaverName
    from config import config
except ModuleNotFoundError:
    # Fallback when cwd is already the python/ folder.
    from rdl_engine import parse_to_sketch, generate_rdl
    from Conn import parse_sql_fields, getSaverName
    from config import config


# Logs must NOT pollute stdout (stdout is reserved for the JSON response).
logging.basicConfig(stream=sys.stderr, level=logging.INFO)


# ------------------------------------------------------------------
# JSON helper (same behaviour as function_app.py)
# ------------------------------------------------------------------
def make_json_serializable(value):
    if value is None:
        return None
    if isinstance(value, (datetime, date, time)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, UUID):
        return str(value)
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    if isinstance(value, dict):
        return {str(k): make_json_serializable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [make_json_serializable(v) for v in value]
    if hasattr(value, "item"):
        try:
            return make_json_serializable(value.item())
        except Exception:
            pass
    if isinstance(value, (str, int, float, bool)):
        return value
    return str(value)


def _emit(payload):
    """Write exactly one JSON object to stdout and stop."""
    sys.stdout.write(json.dumps(make_json_serializable(payload), ensure_ascii=False))
    sys.stdout.flush()


# ------------------------------------------------------------------
# Excel bytes: from base64 (preferred) or a filesystem path
# ------------------------------------------------------------------
def _read_excel(req):
    b64 = req.get("excelBase64") or req.get("ExcelBase64")
    if b64:
        return base64.b64decode(b64), (req.get("fileName") or "workbook.xlsx")

    path = req.get("excelPath") or req.get("ExcelPath")
    if path:
        if not os.path.isfile(path):
            raise FileNotFoundError(f"File not found: {path}")
        with open(path, "rb") as fh:
            return fh.read(), os.path.basename(path)

    raise ValueError("Provide 'excelBase64' (+fileName) or 'excelPath'.")


# ------------------------------------------------------------------
# Resolve the tenant's server for a SQL run (mirrors function_app.py)
# ------------------------------------------------------------------
def _resolve_server(db_type, tenant_code):
    if (db_type or "").upper() == "PAYROLL":
        server, database = config.Proll_DB_SERVER, config.Proll_DB_DATABASE
    else:
        server, database = config.DB_SERVER, config.DB_DATABASE
    try:
        return getSaverName(server, database, tenant_code)
    except Exception as exc:
        logging.warning("getSaverName failed: %s", exc)
        return None


# ------------------------------------------------------------------
# Action handlers
# ------------------------------------------------------------------
def _do_parse(req):
    file_bytes, filename = _read_excel(req)
    sketch = parse_to_sketch(file_bytes, filename)
    return {"ok": True, "sketch": sketch, "fileName": filename}


def _do_parse_sql(req):
    sql = req.get("sql") or req.get("query") or req.get("Query")
    if not sql or not str(sql).strip():
        raise ValueError("'sql' is required")

    db_type = req.get("dbType") or req.get("DBType") or "CORE"
    tenant_code = req.get("tenantCode") or req.get("TenantCode")

    server_result = _resolve_server(db_type, tenant_code)

    # parse_sql_fields returns (columns, names); the UI only needs names.
    _, fields = parse_sql_fields(
        query=sql,
        DBType=db_type,
        server_result=server_result,
        tenant_code=tenant_code,
    )
    return {"ok": True, "fields": fields, "sql": sql}


def _do_generate(req):
    sketch = req.get("sketch") or req.get("Sketch")
    if not isinstance(sketch, dict):
        raise ValueError("'sketch' is required and must be an object")

    bindings = req.get("bindings") or req.get("Bindings") or {}
    sql = req.get("sql") or req.get("query") or req.get("Query") or ""
    fields = req.get("fields") or req.get("Fields")

    rdl_xml = generate_rdl(sketch, bindings, sql, sql_fields=fields)
    base_name = sketch.get("baseName") or "report"
    return {"ok": True, "rdl": rdl_xml, "fileName": base_name + ".rdl"}


# Accept both the friendly route names and the Azure InputType names.
_HANDLERS = {
    "parse": _do_parse,
    "getexcel": _do_parse,
    "parse-sql": _do_parse_sql,
    "parsesql": _do_parse_sql,
    "getsql": _do_parse_sql,
    "generate": _do_generate,
    "generaterdl": _do_generate,
}


# ------------------------------------------------------------------
# Entry point
# ------------------------------------------------------------------
def main():
    try:
        raw = sys.stdin.buffer.read()
        if not raw:
            _emit({"ok": False, "error": "Empty stdin; expected a JSON request"})
            return
        req = json.loads(raw)
    except json.JSONDecodeError as exc:
        _emit({"ok": False, "error": "Invalid JSON on stdin", "details": str(exc)})
        return

    action = (
        req.get("cmd")
        or req.get("action")
        or req.get("inputType")
        or req.get("InputType")
        or ""
    )
    handler = _HANDLERS.get(str(action).strip().lower())

    if handler is None:
        _emit({
            "ok": False,
            "error": f"Unknown action: {action!r}",
            "supported": ["parse", "parse-sql", "generate"],
        })
        return

    try:
        _emit(handler(req))
    except Exception as exc:
        logging.exception("cli action failed")
        _emit({"ok": False, "error": str(exc), "errorType": type(exc).__name__})


if __name__ == "__main__":
    main()