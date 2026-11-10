import os
import re
import logging

import pyodbc

from config import config


def _running_in_azure():
    """
    True when this process is running inside Azure (App Service / Functions),
    where a Managed Identity endpoint is actually available for
    Authentication=ActiveDirectoryMsi to talk to.

    WEBSITE_INSTANCE_ID / IDENTITY_ENDPOINT are set by the Azure App Service
    / Functions host itself — never present on a local `func start` run
    (local.settings.json has no MSI endpoint to authenticate against).
    """
    return bool(os.environ.get("WEBSITE_INSTANCE_ID") or os.environ.get("IDENTITY_ENDPOINT"))


# Matches @Param style tokens, e.g. @Period, @from_date, @EmployeeID
_PARAM_RE = re.compile(r"@[A-Za-z_][A-Za-z0-9_]*")


# =============================================================
# Connection helpers
# =============================================================
def create_connection_string(server, database):
    """
    Managed-Identity connection string (Authentication=ActiveDirectoryMsi).

    Used by getSaverName to look up the ShardsGlobal catalog, and by
    get_db_connection (when running in Azure) to reach the tenant
    Core/Payroll database — both authenticate via the Function App's
    Managed Identity rather than a SQL UID/PWD.
    """
    if not server or not database:
        raise ValueError(
            f"Cannot connect: missing target "
            f"(server={server!r}, database={database!r})"
        )

    driver = f"{{{config.DB_DRIVER}}}"
    return (
        f"DRIVER={driver};"
        f"SERVER={server};"
        f"DATABASE={database};"
        f"Authentication=ActiveDirectoryMsi;"
    )


def _build_conn_str(server, database):
    if not server or not database:
        raise ValueError(
            f"Cannot connect: missing target "
            f"(server={server!r}, database={database!r})"
        )

    # Encrypt=yes is required for Azure SQL. TrustServerCertificate=no is
    # correct for *.database.windows.net; set it to yes only for a local
    # SQL Server with a self-signed cert.
    return (
        f"DRIVER={{{config.DB_DRIVER}}};"
        f"SERVER={server};"
        f"DATABASE={database};"
        f"UID={config.DB_UID};"
        f"PWD={config.DB_PWD};"
        f"Encrypt=yes;"
        f"TrustServerCertificate=no;"
        f"Connection Timeout=30;"
    )


def get_db_connection(server, database):
    """
    Open a pyodbc connection to the tenant Core/Payroll database.

    In Azure, ALWAYS attempt the Function App's Managed Identity first
    (Authentication=ActiveDirectoryMsi) — same mechanism getSaverName uses.
    Only if that MSI attempt itself fails (identity not yet enabled, AAD
    admin not configured on the server, no contained user for it yet, etc.)
    do we fall back to DB_UID/DB_PWD — read from environment variables in
    Azure, same as config.py already does.

    Locally (no MSI endpoint available), skip straight to UID/PWD from
    local.settings.json — there is no Managed Identity to attempt.

    autocommit stays False (default) so nothing is ever persisted by a
    column-discovery run.
    """
    if _running_in_azure():
        try:
            return pyodbc.connect(create_connection_string(server, database))
        except Exception as exc:
            logging.warning(
                "Managed Identity connection failed for %s/%s (%s); "
                "falling back to DB_UID/DB_PWD credentials",
                server, database, exc,
            )
    return pyodbc.connect(_build_conn_str(server, database))


def _target(db_type, server_result):
    """Resolve (server, database) from DBType + the tenant-resolved server."""
    if (db_type or "").upper() == "PAYROLL":
        server = server_result or config.Proll_DB_SERVER
        database = config.Proll_DB_DATABASE
    else:  # CORE and anything else
        server = server_result or config.DB_SERVER
        database = config.DB_DATABASE
    return server, database


def connect_db(DBType, server_result=None):
    """Resolve (server, database) for DBType + an optional tenant-resolved
    server, then open a connection via get_db_connection."""
    server, database = _target(DBType, server_result)
    return get_db_connection(server, database)


# =============================================================
# Tenant -> physical server resolution
# =============================================================
def getSaverName(server, database, tenant_code):
    """
    Return the physical SQL Server host that stores the given tenant's data.

    Looks up [__ShardManagement].[ShardsGlobal] via an MSI-authenticated
    connection. On any failure (not found, connection error, etc.) it falls
    back to `server`, so the caller never gets a broken connection target.
    """
    try:
        conn = pyodbc.connect(create_connection_string(server, database))
        try:
            cursor = conn.cursor()
            cursor.execute(
                "SELECT ServerName FROM [__ShardManagement].[ShardsGlobal] "
                "WHERE DatabaseName = ?",
                tenant_code,
            )
            row = cursor.fetchone()
            if row and row[0]:
                return str(row[0])
        finally:
            conn.close()
    except Exception as exc:
        logging.warning(
            "getSaverName lookup failed for tenant %s (%s); "
            "falling back to %s",
            tenant_code, exc, server,
        )

    return server


# =============================================================
# Column discovery
# =============================================================
def parse_sql_fields(query, DBType=None, server_result=None, tenant_code=None):
    """
    Execute `query` and return its column list.

    Returns a 2-tuple:
        (columns, names)
        columns : list[dict]  ->  {"name": str, "type": str}
        names   : list[str]   ->  flat column names (what the UI chips use)

    The caller unpacks as `_, fields = parse_sql_fields(...)`.
    """
    if not query or not query.strip():
        raise ValueError("Query is empty")

    server, database = _target(DBType, server_result)

    conn = connect_db(DBType, server_result)
    try:
        cursor = conn.cursor()

        # Bind every @parameter to NULL so a parameterized query
        # (e.g. WHERE Period = @Period) runs and returns zero rows fast.
        params = sorted(set(_PARAM_RE.findall(query)))
        declares = "".join(
            f"DECLARE {name} sql_variant = NULL;\n" for name in params
        )
        probe_sql = declares + query

        logging.info("parse_sql_fields running on %s/%s", server, database)
        cursor.execute(probe_sql)

        # cursor.description is populated after execute(); we do NOT fetch rows.
        description = cursor.description or []

        columns = []
        for col in description:
            col_name = col[0]
            col_type = getattr(col[1], "__name__", str(col[1]))
            columns.append({"name": col_name, "type": col_type})

        names = [c["name"] for c in columns]

        # Never commit — roll back so an accidental write in the query is undone.
        try:
            conn.rollback()
        except Exception:
            pass

        return columns, names
    finally:
        conn.close()


def run_query(query, DBType=None, server_result=None, tenant_code=None, params=None):
    """
    Execute `query` and return its FULL result set (used by the Excel export).

    Returns a 2-tuple:
        (columns, rows)
        columns : list[dict]  ->  {"name": str, "type": str}
        rows    : list[tuple] ->  every row of the first result set

    Unlike parse_sql_fields (which binds @parameters to NULL and reads only the
    column metadata), this actually fetches the data. Any @parameters in the
    query are bound from `params` (a dict keyed by name, with or without the
    leading '@'); a parameter with no supplied value is bound to NULL.

    Binding is done with a DECLARE preamble and positional placeholders, so the
    values are passed to the driver as real parameters (never string-spliced
    into the SQL). It never commits — a query that contains writes is rolled
    back when the connection closes.
    """
    if not query or not query.strip():
        raise ValueError("Query is empty")

    server, database = _target(DBType, server_result)

    # Normalise supplied param values to '@name' keys.
    supplied = {}
    for k, v in (params or {}).items():
        key = k if str(k).startswith("@") else "@" + str(k)
        supplied[key] = v

    names = sorted(set(_PARAM_RE.findall(query)))

    conn = connect_db(DBType, server_result)
    try:
        cursor = conn.cursor()

        if names:
            # One DECLARE per distinct @parameter, value bound positionally.
            # NVARCHAR(MAX) lets SQL Server implicitly convert to the compared
            # column type (dates, ints, etc.) the same way an ad-hoc tool does.
            declares = "".join(f"DECLARE {n} NVARCHAR(MAX) = ?;\n" for n in names)
            values = [supplied.get(n) for n in names]
            exec_sql = declares + query
            logging.info("run_query on %s/%s with %d param(s)", server, database, len(names))
            cursor.execute(exec_sql, values)
        else:
            logging.info("run_query on %s/%s", server, database)
            cursor.execute(query)

        description = cursor.description or []
        columns = []
        for col in description:
            col_name = col[0]
            col_type = getattr(col[1], "__name__", str(col[1]))
            columns.append({"name": col_name, "type": col_type})

        rows = cursor.fetchall() if description else []

        try:
            conn.rollback()
        except Exception:
            pass

        return columns, rows
    finally:
        conn.close()
