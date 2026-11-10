import fs from "node:fs";
import path from "node:path";
import sql from "mssql";
import { categoryOf } from "./schema";
import type { SchemaRow } from "./types";

/**
 * Server-only schema reader. Mirrors the connection logic in Conn.py /
 * run_query_builder.py, but talks to Azure SQL directly via the `mssql`
 * (tedious) driver — no ODBC driver or Python process required.
 *
 * Credentials/targets come from ../local.settings.json (the same file the
 * Python code reads), with environment variables taking precedence so you can
 * override them in deployment without editing the file.
 */

interface Settings {
  DB_SERVER?: string;
  DB_DATABASE?: string;
  Proll_DB_SERVER?: string;
  Proll_DB_DATABASE?: string;
  DB_UID?: string;
  DB_PWD?: string;
}

const SETTINGS_KEYS: (keyof Settings)[] = [
  "DB_SERVER",
  "DB_DATABASE",
  "Proll_DB_SERVER",
  "Proll_DB_DATABASE",
  "DB_UID",
  "DB_PWD",
];

let cachedSettings: Settings | null = null;

function loadSettings(): Settings {
  if (cachedSettings) return cachedSettings;
  const values: Settings = {};

  // Look for a local.settings.json holding the DB credentials. From the
  // ExcelToRDL frontend (cwd), the backend's settings sit at
  // ../BackEnd_API/local.settings.json. QB_SETTINGS_PATH overrides the search.
  const candidates = [
    process.env.QB_SETTINGS_PATH,
    path.join(process.cwd(), "local.settings.json"),
    path.join(process.cwd(), "..", "local.settings.json"),
    path.join(process.cwd(), "..", "BackEnd_API", "local.settings.json"),
    path.join(process.cwd(), "BackEnd_API", "local.settings.json"),
  ].filter(Boolean) as string[];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
        Object.assign(values, parsed.Values ?? {});
        break;
      }
    } catch (err) {
      console.warn("Could not read", p, (err as Error).message);
    }
  }

  // Environment variables win over the file.
  for (const k of SETTINGS_KEYS) {
    if (process.env[k]) values[k] = process.env[k];
  }

  cachedSettings = values;
  return values;
}

/** Same catalog query as run_query_builder.py (MI_ tables in schema dbo). */
const CATALOG_SQL = `
SELECT t.name AS TableName, c.name AS ColumnName, c.column_id AS ColumnId,
       CASE WHEN ic.column_id IS NOT NULL THEN 1 ELSE 0 END AS IsPrimaryKey
FROM sys.tables t
JOIN sys.columns c ON c.object_id = t.object_id
LEFT JOIN sys.indexes i ON i.object_id = t.object_id AND i.is_primary_key = 1
LEFT JOIN sys.index_columns ic ON ic.object_id = t.object_id AND ic.index_id = i.index_id AND ic.column_id = c.column_id
WHERE SCHEMA_NAME(t.schema_id) = 'dbo' AND t.name LIKE 'MI[_]%'
ORDER BY t.name, c.column_id;
`;

function target(dbtype: string): { server?: string; database?: string } {
  const s = loadSettings();
  if (dbtype.toUpperCase() === "PAYROLL") {
    return { server: s.Proll_DB_SERVER, database: s.Proll_DB_DATABASE };
  }
  return { server: s.DB_SERVER, database: s.DB_DATABASE };
}

function poolConfig(server: string, database: string): sql.config {
  const s = loadSettings();
  return {
    user: s.DB_UID,
    password: s.DB_PWD,
    server,
    database,
    pool: { max: 4, min: 0, idleTimeoutMillis: 30000 },
    options: {
      // Encrypt=yes is required for Azure SQL. trustServerCertificate=false is
      // correct for *.database.windows.net.
      encrypt: true,
      trustServerCertificate: false,
    },
    connectionTimeout: 30000,
    requestTimeout: 60000,
  };
}

/**
 * Resolve the physical server hosting a tenant's shard via
 * [__ShardManagement].[ShardsGlobal]. Falls back to `server` on any failure,
 * matching getSaverName() in Conn.py. (Locally this often falls back, since
 * shard resolution normally uses Managed Identity in Azure.)
 */
async function getSaverName(server: string, database: string, tenant: string): Promise<string> {
  if (!tenant) return server;
  let pool: sql.ConnectionPool | undefined;
  try {
    pool = await new sql.ConnectionPool(poolConfig(server, database)).connect();
    const result = await pool
      .request()
      .input("db", sql.NVarChar, tenant)
      .query("SELECT ServerName FROM [__ShardManagement].[ShardsGlobal] WHERE DatabaseName = @db");
    const name = result.recordset?.[0]?.ServerName;
    if (name) return String(name);
  } catch (err) {
    console.warn(`getSaverName lookup failed for tenant ${tenant} (${(err as Error).message}); falling back to ${server}`);
  } finally {
    await pool?.close().catch(() => {});
  }
  return server;
}

// Cache schema per (dbtype, tenant) so repeated loads don't re-hit SQL.
const schemaCache = new Map<string, SchemaRow[]>();

export async function getSchemaRows(
  dbtype: string,
  tenant: string,
  useCache = true,
): Promise<SchemaRow[]> {
  const key = `${dbtype}|${tenant || ""}`;
  if (useCache && schemaCache.has(key)) return schemaCache.get(key)!;

  const { server: baseServer, database } = target(dbtype);
  if (!baseServer || !database) {
    throw new Error(
      "Database settings missing. Expected DB_SERVER/DB_DATABASE (or Proll_*) in local.settings.json or environment.",
    );
  }

  const server = tenant ? await getSaverName(baseServer, database, tenant) : baseServer;

  let pool: sql.ConnectionPool | undefined;
  try {
    pool = await new sql.ConnectionPool(poolConfig(server, database)).connect();
    const result = await pool.request().query(CATALOG_SQL);
    const rows: SchemaRow[] = result.recordset.map(
      (r: { TableName: string; ColumnName: string; IsPrimaryKey: number }) => ({
        table: r.TableName,
        category: categoryOf(r.TableName),
        column: r.ColumnName,
        pk: r.IsPrimaryKey ? 1 : 0,
      }),
    );
    schemaCache.set(key, rows);
    return rows;
  } finally {
    await pool?.close().catch(() => {});
  }
}
