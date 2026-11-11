"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSession, signOut } from "next-auth/react";
import {
  Sketch,
  Bindings,
  Connection,
  BuildResponse,
  GenerateResponse,
  ExcelResponse,
  PreviewResponse,
  MatrixConfig,
  HeaderFooterBox,
  SortField,
  OutputMode,
  ReportParam,
  ReportParamType,
  emptyMatrix,
} from "../lib/types";
import {
  bindCell,
  unbindCell,
  setCellValue,
  fileToBase64,
  downloadFromUrl,
  findSqlParams,
} from "../lib/sketch";
import BuildStep from "../components/BuildStep";
import MapStep from "../components/MapStep";
import ReportParamsPanel from "../components/ReportParamsPanel";
import ThemeToggle from "../components/ThemeToggle";

// Turn a bare @param name into a readable prompt (FromDate -> "From date").
function humanizeParam(name: string): string {
  const s = name
    .replace(/[_]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : name;
}

// Best-effort type guess from the name; the user can override in the panel.
function guessParamType(name: string): ReportParamType {
  const n = name.toLowerCase();
  if (/^(is|has|allow|active|enabled)|flag$/.test(n)) return "Boolean";
  if (/(^|_)(year|yr)$/.test(n)) return "Number";
  if (/date|day|from|to|start|end|period|month/.test(n)) return "Date";
  return "Text"; // codes/numbers are ambiguous — Text is the safe default
}

function defaultParamFor(name: string): ReportParam {
  return {
    name,
    type: guessParamType(name),
    prompt: humanizeParam(name),
    defaultValue: "",
    nullable: true,
  };
}

type Status =
  | {
      kind: "err" | "ok";
      msg: string;
      /** Clean, user-facing file name for an attractive success banner. */
      file?: string;
      /** Number of SQL fields discovered, shown as a badge. */
      fields?: number;
    }
  | null;

/**
 * Turn a storage blob name into a friendly file name.
 * Uploads are stored as `<timestamp>-<uuid>-<original name>` (e.g.
 * `1794282034955-f2243c66-4ad2-47f6-ac3a-243e78b2a89f-APIT_T10_2026.xlsx`),
 * which is not something a user should ever see. Strip that prefix so only
 * the original name remains.
 */
function prettifyFileName(name?: string): string {
  if (!name) return "workbook";
  return name.replace(
    /^\d{10,}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i,
    ""
  );
}

/**
 * Clean base name for a download. Downloads should read as just the report
 * name (the backend appends the date-time). Strips the extension, the storage
 * blob prefix (`<timestamp>-<uuid>-`), and any leftover storage gunk that got
 * merged into the name (e.g. a trailing "_Copy20261110194539a10b…").
 */
function cleanBaseName(raw?: string): string {
  if (!raw) return "report";
  let s = prettifyFileName(raw); // drop <timestamp>-<uuid>- blob prefix
  s = s.replace(/\.[A-Za-z0-9]+$/i, ""); // drop extension
  // A "_Copy"/"-Copy"/"Copy" followed by a long digit/hex run is the blob
  // prefix that the backend's safe_field_name merged in — strip from there on.
  s = s.replace(/[ _-]?Copy[-_ ]?\d{4,}.*$/i, "");
  // Any remaining long digit+hex tail left by the blob name.
  s = s.replace(/[ _-]?\d{12,}[0-9a-f ]*$/i, "");
  s = s.replace(/[ _-]+$/g, "").trim();
  return s || "report";
}

export default function Page() {
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [pdfExporting, setPdfExporting] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  // Identity now comes from the logged-in MiHCM session. Only DBType (which
  // database to target) remains a user choice.
  const { data: session } = useSession();
  const tenantCode = session?.tenantCode ?? "";
  const [dbType, setDbType] = useState<Connection["dbType"]>("CORE");
  const [orientation, setOrientation] = useState<"portrait" | "landscape">(
    "portrait"
  );
  // Data-export grouping + sorting. Group result rows by several fields in
  // order; sort by several fields (asc/desc). OutputMode picks how groups are
  // rendered: nested subtotals, one subtotal per combination, or one sheet/page
  // per combination. Empty groupFields = no grouping (flat table).
  const [groupFields, setGroupFields] = useState<string[]>([]);
  const [sortFields, setSortFields] = useState<SortField[]>([]);
  const [outputMode, setOutputMode] = useState<OutputMode>("combined");
  // Report parameters, kept in sync with the @params in the SQL. Non-empty =>
  // the generated RDL prompts the viewer (dynamic report).
  const [reportParams, setReportParams] = useState<ReportParam[]>([]);

  // Live data preview (shown in the Preview popup before downloading).
  const [previewData, setPreviewData] = useState<PreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [sql, setSql] = useState("");
  // Once a sketch builds, the Excel + SQL inputs collapse into a compact summary
  // bar so the map area gets the full width. The user can expand them again to
  // tweak the file/query and rebuild.
  const [buildCollapsed, setBuildCollapsed] = useState(false);

  // When returning from the full-page query builder, pick up the built SQL.
  useEffect(() => {
    try {
      const q = sessionStorage.getItem("qb_sql");
      if (q !== null) {
        setSql(q);
        sessionStorage.removeItem("qb_sql");
      }
    } catch {
      /* ignore */
    }
  }, []);

  // Keep the report-parameter list in sync with the @params in the SQL: add
  // newly-typed ones (with a guessed type/prompt), drop removed ones, and keep
  // the user's edits for params that are still present.
  useEffect(() => {
    const detected = findSqlParams(sql).map((p) => p.replace(/^@/, ""));
    setReportParams((prev) => {
      const byName = new Map(prev.map((p) => [p.name.toLowerCase(), p]));
      const next = detected.map(
        (name) => byName.get(name.toLowerCase()) ?? defaultParamFor(name)
      );
      const unchanged =
        next.length === prev.length && next.every((p, i) => p === prev[i]);
      return unchanged ? prev : next;
    });
  }, [sql]);

  // Status now shows as a floating toast popup — auto-dismiss it after a short
  // while (errors linger a touch longer so they can be read).
  useEffect(() => {
    if (!status) return;
    const ms = status.kind === "err" ? 7000 : 4500;
    const t = setTimeout(() => setStatus(null), ms);
    return () => clearTimeout(t);
  }, [status]);

  const [sketch, setSketch] = useState<Sketch | null>(null);
  const [bindings, setBindings] = useState<Bindings>({});
  const [fields, setFields] = useState<string[]>([]);
  const [matrix, setMatrix] = useState<MatrixConfig>(emptyMatrix());
  const [headerBoxes, setHeaderBoxes] = useState<HeaderFooterBox[]>([]);

  async function call<T>(body: unknown): Promise<T> {
    const res = await fetch("/api/rdl", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await res.json()) as T;
  }

  async function handleBuild() {
    if (!file) return;
    setLoading(true);
    setStatus(null);
    try {
      const excelBase64 = await fileToBase64(file);
      const data = await call<BuildResponse>({
        InputType: "GetExcelAndSql",
        DBType: dbType,
        UserInput: {
          ExcelBase64: excelBase64,
          FileName: file.name,
          Query: sql,
        },
      });

      if (!data.ok || !data.sketch) {
        setStatus({
          kind: "err",
          msg:
            (data.error || "Build failed") +
            (data.details ? ` — ${data.details}` : ""),
        });
        return;
      }

      setSketch(data.sketch);
      setFields(data.fields || []);
      setBindings({});
      setMatrix(emptyMatrix());
      setHeaderBoxes([]);
      setBuildCollapsed(true); // fold the inputs away now that mapping can begin
      {
        // Prefer the clean name of the file the user actually picked. The
        // backend's data.fileName is the blob name (timestamp + GUID prefix),
        // which is not user-friendly, so fall back to it only if needed.
        const cleanName = file.name || prettifyFileName(data.fileName);
        const fieldCount = (data.fields || []).length;
        setStatus({
          kind: "ok",
          file: cleanName,
          fields: fieldCount,
          msg: `Sketch built from ${cleanName} · ${fieldCount} SQL field(s) found`,
        });
      }
    } catch (err) {
      setStatus({
        kind: "err",
        msg: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }

  async function handleGenerate() {
    if (!sketch) return;

    if (matrix.enabled) {
      const roles = [matrix.rowGroupCol, matrix.colGroupCol, matrix.dataCol];
      if (roles.some((r) => r === null)) {
        setStatus({
          kind: "err",
          msg:
            "Matrix mode is on — click column headers to assign all three roles " +
            "(Row group, Column group, Data) before generating.",
        });
        return;
      }
    }

    setLoading(true);
    setStatus(null);
    try {
      const data = await call<GenerateResponse>({
        InputType: "GenerateRdl",
        DBType: dbType,
        UserInput: {
          Sketch: sketch,
          Bindings: bindings,
          Query: sql,
          Fields: fields,
          Matrix: matrix.enabled ? matrix : null,
          Header: headerBoxes,
          Orientation: orientation,
          // Report parameters -> dynamic (prompting) RDL. Empty => static.
          Parameters: reportParams.map((p) => ({
            name: p.name,
            type: p.type,
            prompt: p.prompt,
            nullable: p.nullable,
            default: p.defaultValue,
          })),
        },
      });

      if (!data.ok || !data.fileUrl) {
        setStatus({ kind: "err", msg: data.error || "Generation failed" });
        return;
      }

      downloadFromUrl(data.fileUrl, data.fileName || "report.rdl");
      setStatus({
        kind: "ok",
        msg: `Downloaded ${data.fileName || "report.rdl"}`,
      });
    } catch (err) {
      setStatus({
        kind: "err",
        msg: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }

  // @name -> UI type map, shared by preview + exports so the backend binds
  // each parameter value as the right SQL type.
  function paramTypeMap(): Record<string, string> {
    return Object.fromEntries(reportParams.map((p) => ["@" + p.name, p.type]));
  }

  async function runPreview(params: Record<string, string>) {
    if (!sql.trim()) {
      setPreviewError("Add a SQL query first.");
      setPreviewData(null);
      return;
    }
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const data = await call<PreviewResponse>({
        InputType: "PreviewData",
        DBType: dbType,
        UserInput: {
          Query: sql,
          Params: params,
          ParamTypes: paramTypeMap(),
          Limit: 500,
        },
      });
      if (!data.ok) {
        setPreviewError(data.error || "Preview failed");
        setPreviewData(null);
        return;
      }
      setPreviewData(data);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : String(err));
      setPreviewData(null);
    } finally {
      setPreviewLoading(false);
    }
  }

  async function runExcelExport(params: Record<string, string>) {
    setExporting(true);
    setStatus(null);
    try {
      const data = await call<ExcelResponse>({
        InputType: "GenerateExcel",
        DBType: dbType,
        UserInput: {
          Query: sql,
          Params: params,
          // Per-parameter types (from the Report Parameters panel) so the
          // backend binds each value as the right SQL type.
          ParamTypes: paramTypeMap(),
          FileName: cleanBaseName(file?.name || sketch?.baseName) + ".xlsx",
          // Send the sketch layout so the export mirrors the uploaded template
          // (static header rows + repeating detail band). The backend falls
          // back to a flat column/row dump when no sketch/bindings are present.
          Sketch: sketch ?? undefined,
          Bindings: bindings,
          Fields: fields,
          GroupBy: groupFields,
          Sort: sortFields,
          OutputMode: outputMode,
          // User-sketched header/footer text boxes, same as the RDL generator.
          Header: headerBoxes,
        },
      });

      if (!data.ok || !data.fileUrl) {
        setStatus({
          kind: "err",
          msg:
            (data.error || "Excel export failed") +
            (data.details ? ` — ${data.details}` : ""),
        });
        return;
      }

      downloadFromUrl(data.fileUrl, data.fileName || "query-data.xlsx");
      setStatus({
        kind: "ok",
        msg: `Downloaded ${data.fileName || "query-data.xlsx"} · ${
          data.rowCount ?? 0
        } row(s)`,
      });
    } catch (err) {
      setStatus({
        kind: "err",
        msg: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setExporting(false);
    }
  }


  async function runPdfExport(params: Record<string, string>) {
    setPdfExporting(true);
    setStatus(null);
    try {
      // The PDF export reuses ExcelResponse — the backend returns the same
      // { ok, fileUrl, fileName, rowCount } shape for GeneratePdf.
      const data = await call<ExcelResponse>({
        InputType: "GeneratePdf",
        DBType: dbType,
        UserInput: {
          Query: sql,
          Params: params,
          ParamTypes: paramTypeMap(),
          FileName: cleanBaseName(file?.name || sketch?.baseName) + ".pdf",
          // Same sketch layout + bindings as the Excel export, so the PDF
          // mirrors the uploaded template. Falls back to a flat column/row
          // dump when no sketch/bindings are present.
          Sketch: sketch ?? undefined,
          Bindings: bindings,
          Fields: fields,
          GroupBy: groupFields,
          Sort: sortFields,
          OutputMode: outputMode,
          // Portrait/landscape toggle shared with the RDL generator.
          Orientation: orientation,
          // User-sketched header/footer text boxes, same as the RDL generator.
          Header: headerBoxes,
        },
      });

      if (!data.ok || !data.fileUrl) {
        setStatus({
          kind: "err",
          msg:
            (data.error || "PDF export failed") +
            (data.details ? ` — ${data.details}` : ""),
        });
        return;
      }

      downloadFromUrl(data.fileUrl, data.fileName || "query-data.pdf");
      setStatus({
        kind: "ok",
        msg: `Downloaded ${data.fileName || "query-data.pdf"} · ${
          data.rowCount ?? 0
        } row(s)`,
      });
    } catch (err) {
      setStatus({
        kind: "err",
        msg: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPdfExporting(false);
    }
  }

  // Stepper state. 1 Sketch · 2 Query · 3 Map columns · 4 Generate.
  const hasFile = !!file;
  const hasSketch = !!sketch;
  const stepClass = (n: number) => {
    if (n === 1) return hasFile || hasSketch ? "stp done" : "stp active";
    if (n === 2) return hasSketch ? "stp done" : hasFile ? "stp active" : "stp";
    if (n === 3) return hasSketch ? "stp active" : "stp";
    return "stp";
  };

  return (
    <>
      {/* ---- Top bar ---- */}
      <header className="topbar">
        <div className="logo-sq">R</div>
        <div>
          <span className="brand-name">REPORTS BUILDER</span>
          <span className="brand-tag">Excel sketch + SQL &rarr; SSRS report</span>
        </div>
        <div className="top-spacer" />
        <div className="top-right">
          <span className="top-k">DATABASE</span>
          <span className="db-pill">
            <span className={"dot" + (session ? "" : " off")} />
            <select
              value={dbType}
              onChange={(e) =>
                setDbType(e.target.value as Connection["dbType"])
              }
            >
              <option value="CORE">CORE</option>
              <option value="PAYROLL">PAYROLL</option>
            </select>
            {/* "Connected" only when a real MiHCM identity session exists
                (production). Locally (dev bypass, no session) show "Local". */}
            <span className={"ok" + (session ? "" : " off")}>
              {session ? "Connected" : "Local"}
            </span>
          </span>
          {session ? (
            <>
              <span className="top-user">
                {session.user?.email || session.user?.name || "user"}
                {tenantCode ? ` · ${tenantCode}` : ""}
              </span>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => signOut({ callbackUrl: "/login" })}
              >
                Sign out
              </button>
            </>
          ) : (
            <span className="badge-dev">DEV MODE</span>
          )}
          <Link href="/query-builder-next" className="btn-ghost">
            🧩 Query Builder
          </Link>
          <ThemeToggle />
        </div>
      </header>

      {/* ---- Stepper ---- */}
      <div className="stepper">
        <div className={stepClass(1)}>
          <span className="num">{hasFile || hasSketch ? "✓" : "1"}</span>
          <span className="lbl">Sketch</span>
        </div>
        <div className="stp-conn" />
        <div className={stepClass(2)}>
          <span className="num">{hasSketch ? "✓" : "2"}</span>
          <span className="lbl">Query</span>
        </div>
        <div className="stp-conn" />
        <div className={stepClass(3)}>
          <span className="num">3</span>
          <span className="lbl">Map columns</span>
        </div>
        <div className="stp-conn" />
        <div className={stepClass(4)}>
          <span className="num">4</span>
          <span className="lbl">Generate</span>
        </div>
      </div>

      <main className="wrap">
        {/* Inputs stay visible the whole time */}
        <BuildStep
          sql={sql}
          setSql={setSql}
          file={file}
          setFile={setFile}
          onBuild={handleBuild}
          loading={loading}
          rebuild={!!sketch}
          fields={fields}
          dbType={dbType}
          tenant={tenantCode}
          collapsed={buildCollapsed}
          onToggleCollapse={() => setBuildCollapsed((c) => !c)}
        />

        {/* Mapping appears below once a sketch exists */}
        {sketch && (
          <section className="map-section">
            <ReportParamsPanel
              params={reportParams}
              setParams={setReportParams}
            />
            <MapStep
              sketch={sketch}
              setSketch={setSketch}
              bindings={bindings}
              setBindings={setBindings}
              fields={fields}
              onBind={(r, c, field) =>
                setBindings(bindCell(bindings, r, c, field))
              }
              onUnbind={(r, c) => setBindings(unbindCell(bindings, r, c))}
              onEdit={(r, c, value) =>
                setSketch(setCellValue(sketch, r, c, value))
              }
              onGenerate={handleGenerate}
              reportParams={reportParams}
              previewData={previewData}
              previewLoading={previewLoading}
              previewError={previewError}
              onRunPreview={(p) => runPreview(p)}
              onDownloadExcel={(p) => runExcelExport(p)}
              onDownloadPdf={(p) => runPdfExport(p)}
              loading={loading}
              exporting={exporting}
              pdfExporting={pdfExporting}
              groupFields={groupFields}
              setGroupFields={setGroupFields}
              sortFields={sortFields}
              setSortFields={setSortFields}
              outputMode={outputMode}
              setOutputMode={setOutputMode}
              matrix={matrix}
              setMatrix={setMatrix}
              orientation={orientation}
              setOrientation={setOrientation}
              headerBoxes={headerBoxes}
              setHeaderBoxes={setHeaderBoxes}
            />
          </section>
        )}
      </main>


      {/* Floating status toast (top-right). Auto-dismisses; click ✕ to close. */}
      {status && (
        <div className="toast-wrap" role="status" aria-live="polite">
          <div
            className={
              "toast " + (status.kind === "err" ? "toast--err" : "toast--ok")
            }
          >
            <span className="toast__icon" aria-hidden="true">
              {status.kind === "err" ? "!" : "✓"}
            </span>
            <div className="toast__body">
              {status.kind === "ok" && status.file ? (
                <>
                  <div className="toast__title">Sketch built</div>
                  <div className="toast__text">
                    from{" "}
                    <span className="toast__file" title={status.file}>
                      {status.file}
                    </span>
                  </div>
                </>
              ) : (
                <div className="toast__text">{status.msg}</div>
              )}
            </div>
            {status.kind === "ok" && status.file != null && (
              <span className="toast__badge">
                {status.fields ?? 0} field{status.fields === 1 ? "" : "s"}
              </span>
            )}
            <button
              type="button"
              className="toast__x"
              aria-label="Dismiss"
              onClick={() => setStatus(null)}
            >
              ✕
            </button>
          </div>
        </div>
      )}
    </>
  );
}
