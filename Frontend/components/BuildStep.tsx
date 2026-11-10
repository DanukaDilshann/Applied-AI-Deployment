"use client";

import { useRef, useState } from "react";
import QueryBuilderModal from "./querybuilder/QueryBuilderModal";
import SqlEditor from "./SqlEditor";

interface Props {
  sql: string;
  setSql: (v: string) => void;
  file: File | null;
  setFile: (f: File | null) => void;
  onBuild: () => void;
  loading: boolean;
  rebuild?: boolean;
  /** SQL columns discovered by the last build — shown as chips. */
  fields?: string[];
  /** DB + tenant to seed the visual query builder's schema load. */
  dbType?: string;
  tenant?: string;
  /** When true, the Excel + SQL panels fold into a one-line summary bar. */
  collapsed?: boolean;
  /** Toggle the collapsed state (expand to edit, collapse to reclaim space). */
  onToggleCollapse?: () => void;
}

const ACCEPT = ".xlsx,.xls,.csv,.xlsm,.tsv,.pdf";

export default function BuildStep({
  sql,
  setSql,
  file,
  setFile,
  onBuild,
  loading,
  rebuild,
  fields = [],
  dbType,
  tenant,
  collapsed = false,
  onToggleCollapse,
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [qbOpen, setQbOpen] = useState(false);

  const pick = (files: FileList | null) => {
    if (files && files[0]) setFile(files[0]);
  };

  // The SQL query is optional — an uploaded file alone is enough to build the
  // sketch and continue to mapping.
  const canBuild = !!file && !loading;

  // Returned-column chips: anything starting with "@" is a SQL parameter.
  const columns = fields.filter((f) => !f.startsWith("@"));
  const params = fields.filter((f) => f.startsWith("@"));

  const hint = !file
    ? "Upload an Excel sketch to begin"
    : rebuild
    ? "Sketch ready — map your columns below, or rebuild after changes"
    : sql.trim().length === 0
    ? "Ready — continue with just the sketch, or add a SQL query first"
    : "Next: match the sketch columns to your query columns";

  // Collapsed view: once a sketch is built, the inputs fold into a slim bar so
  // the map area below gets the full width. Click "Expand" to edit & rebuild.
  if (collapsed) {
    return (
      <>
        <div className="build-collapsed">
          <span className="bc-step">1–2 · Sketch &amp; Query</span>
          <span className="bc-file" title={file?.name}>
            <span className="bc-ico">📄</span>
            {file?.name || "workbook"}
          </span>
          {columns.length > 0 && (
            <span className="bc-pill">
              {columns.length} column{columns.length === 1 ? "" : "s"}
            </span>
          )}
          {sql.trim().length > 0 && <span className="bc-pill bc-sql">SQL</span>}
          <div className="grow" />
          <button
            type="button"
            className="btn-ghost bc-expand"
            onClick={onToggleCollapse}
          >
            Expand ▾
          </button>
        </div>

        <QueryBuilderModal
          open={qbOpen}
          onClose={() => setQbOpen(false)}
          onInsert={setSql}
          dbType={dbType}
          tenant={tenant}
        />
      </>
    );
  }

  return (
    <>
      {onToggleCollapse && (
        <div className="build-collapsebar">
          <button
            type="button"
            className="btn-ghost bc-expand"
            onClick={onToggleCollapse}
          >
            Collapse ▴
          </button>
        </div>
      )}
      <div className="grid-2">
        {/* --- Excel sketch --- */}
        <section className="panel">
          <div className="panel-head">
            <span className="panel-title">
              1 · <b>Excel Sketch</b>
            </span>
            <span className="badge">.XLSX .XLS .CSV .PDF</span>
          </div>
          <div className="panel-body">
            {file ? (
              <div className="filechip">
                <div className="xls-ico">📄</div>
                <div>
                  <div className="fname">{file.name}</div>
                  <div className="fmeta">
                    {(file.size / 1024).toFixed(1)} KB · ready
                  </div>
                </div>
                <div className="grow" />
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => inputRef.current?.click()}
                >
                  Replace
                </button>
                <button
                  type="button"
                  className="btn-x"
                  title="Remove file"
                  onClick={() => setFile(null)}
                >
                  ✕
                </button>
              </div>
            ) : (
              <div
                className={"dropzone" + (drag ? " drag" : "")}
                onClick={() => inputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDrag(true);
                }}
                onDragLeave={() => setDrag(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDrag(false);
                  pick(e.dataTransfer.files);
                }}
              >
                <div>Drop a workbook here or click to browse</div>
              </div>
            )}
            <input
              ref={inputRef}
              type="file"
              accept={ACCEPT}
              hidden
              onChange={(e) => pick(e.target.files)}
            />
          </div>
        </section>

        {/* --- SQL query --- */}
        <section className="panel">
          <div className="panel-head">
            <span className="panel-title">
              2 · <b>SQL Query</b>{" "}
              <span style={{ opacity: 0.55, fontWeight: 400 }}>· optional</span>
            </span>
            <div className="sqltoggle">
              <button type="button" className="on">
                Code
              </button>
              <button type="button" onClick={() => setQbOpen(true)}>
                Visual builder
              </button>
            </div>
          </div>
          <div className="panel-body">
            <SqlEditor
              value={sql}
              onChange={setSql}
              placeholder={"SELECT … FROM …"}
            />

            {fields.length > 0 && (
              <>
                <div className="retcols-label">
                  Returned columns · {columns.length} column
                  {columns.length === 1 ? "" : "s"}
                  {params.length ? ` · ${params.length} parameter${params.length === 1 ? "" : "s"}` : ""}
                </div>
                <div className="chips2">
                  {columns.map((c) => (
                    <span key={c} className="chip2">
                      {c}
                    </span>
                  ))}
                  {params.map((p) => (
                    <span key={p} className="chip2 param">
                      {p}
                    </span>
                  ))}
                </div>
              </>
            )}
          </div>
        </section>
      </div>

      {/* --- Bottom action bar --- */}
      <div className="actionbar">
        <span className="hint">{hint}</span>
        <button className="btn-primary2" disabled={!canBuild} onClick={onBuild}>
          {loading ? (
            <>
              <span className="spinner" /> {rebuild ? "Rebuilding…" : "Building…"}
            </>
          ) : rebuild ? (
            "Rebuild sketch"
          ) : (
            "Continue to mapping →"
          )}
        </button>
      </div>

      <QueryBuilderModal
        open={qbOpen}
        onClose={() => setQbOpen(false)}
        onInsert={setSql}
        dbType={dbType}
        tenant={tenant}
      />
    </>
  );
}
