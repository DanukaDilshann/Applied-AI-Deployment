"use client";

import { useMemo, useState } from "react";
import type { JoinType, Point, SchemaRow } from "../../lib/querybuilder/types";
import { SAMPLE_SQL } from "../../lib/querybuilder/sampleSchema";

/* ------------------------------- Join dialog ------------------------------- */

interface JoinDialogProps {
  label: string;
  pos: Point;
  onChoose: (type: JoinType) => void;
  onCancel: () => void;
}

export function JoinDialog({ label, pos, onChoose, onCancel }: JoinDialogProps) {
  const opts: [JoinType, string][] = [
    ["INNER", "JOIN"],
    ["LEFT", "OUTER JOIN"],
    ["RIGHT", "OUTER JOIN"],
    ["FULL", "OUTER JOIN"],
  ];
  return (
    <div className="dlg" style={{ left: pos.x, top: pos.y }}>
      <h4>Create relationship</h4>
      <div className="on">{label}</div>
      {opts.map(([j, rest]) => (
        <button key={j} className="opt" onClick={() => onChoose(j)}>
          <b>{j}</b> {rest}
        </button>
      ))}
      <div className="cancel" onClick={onCancel}>
        cancel
      </div>
    </div>
  );
}

/* ------------------------------ Window dialog ------------------------------ */

const WIN_FUNCS = [
  "ROW_NUMBER", "RANK", "DENSE_RANK", "SUM", "AVG",
  "COUNT", "MAX", "MIN", "LAG", "LEAD",
];

interface WindowDialogProps {
  allCols: string[];
  pos: Point;
  onApply: (expr: string, alias: string) => void;
  onCancel: () => void;
}

export function WindowDialog({ allCols, pos, onApply, onCancel }: WindowDialogProps) {
  const [fn, setFn] = useState("ROW_NUMBER");
  const [arg, setArg] = useState("");
  const [parts, setParts] = useState<Set<string>>(new Set());
  const [ord, setOrd] = useState("");
  const [dir, setDir] = useState("ASC");
  const [alias, setAlias] = useState("rn");

  const expr = useMemo(() => {
    const over: string[] = [];
    if (parts.size) over.push("PARTITION BY " + [...parts].join(", "));
    if (ord) over.push("ORDER BY " + ord + " " + dir);
    return `${fn}(${arg}) OVER (${over.join(" ")})`;
  }, [fn, arg, parts, ord, dir]);

  const togglePart = (c: string) =>
    setParts((prev) => {
      const next = new Set(prev);
      if (next.has(c)) next.delete(c);
      else next.add(c);
      return next;
    });

  return (
    <div className="dlg win-dlg" style={{ left: pos.x, top: pos.y }}>
      <h4>∑ Window function</h4>
      <label>Function</label>
      <select value={fn} onChange={(e) => setFn(e.target.value)}>
        {WIN_FUNCS.map((f) => (
          <option key={f}>{f}</option>
        ))}
      </select>
      <label>Argument column</label>
      <select value={arg} onChange={(e) => setArg(e.target.value)}>
        <option value="">(none)</option>
        {allCols.map((c) => (
          <option key={c}>{c}</option>
        ))}
      </select>
      <label>Partition by</label>
      <div className="multi">
        {allCols.map((c) => (
          <label className="m" key={c}>
            <input type="checkbox" checked={parts.has(c)} onChange={() => togglePart(c)} />
            {c}
          </label>
        ))}
      </div>
      <label>Order by</label>
      <select value={ord} onChange={(e) => setOrd(e.target.value)}>
        <option value="">(none)</option>
        {allCols.map((c) => (
          <option key={c}>{c}</option>
        ))}
      </select>
      <select value={dir} onChange={(e) => setDir(e.target.value)}>
        <option>ASC</option>
        <option>DESC</option>
      </select>
      <label>Alias</label>
      <input value={alias} onChange={(e) => setAlias(e.target.value)} />
      <div className="prev">{expr}</div>
      <div className="row2">
        <button className="apply" onClick={() => onApply(expr, alias || "win_col")}>
          Add column
        </button>
        <button className="cancel" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/* ------------------------------- CTE dialog -------------------------------- */

interface CteDialogProps {
  pos: Point;
  onApply: (name: string) => void;
  onCancel: () => void;
}

export function CteDialog({ pos, onApply, onCancel }: CteDialogProps) {
  const [name, setName] = useState("cte_1");
  return (
    <div className="dlg cte-dlg" style={{ left: pos.x, top: pos.y }}>
      <h4>⊞ Save current query as CTE</h4>
      <label>CTE name</label>
      <input value={name} onChange={(e) => setName(e.target.value)} />
      <div className="prev">
        Wraps the current query as WITH name AS (...). Then drag the CTE from the left like a table.
      </div>
      <div className="row2">
        <button
          className="apply"
          onClick={() => onApply((name.trim() || "cte_1").replace(/\s+/g, "_"))}
        >
          Create CTE
        </button>
        <button className="cancel" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/* ------------------------------ Paste overlay ------------------------------ */

interface PasteOverlayProps {
  onParse: (sql: string) => void;
  onCancel: () => void;
}

export function PasteOverlay({ onParse, onCancel }: PasteOverlayProps) {
  const [text, setText] = useState("");
  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="paste-box">
        <h3>Paste a SQL query to rebuild the canvas</h3>
        <textarea
          autoFocus
          spellCheck={false}
          placeholder="SELECT ... FROM ... JOIN ... ON ..."
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="row">
          <span className="samp" onClick={() => setText(SAMPLE_SQL)}>
            load a sample
          </span>
          <button onClick={onCancel}>Cancel</button>
          <button
            className="go"
            onClick={() => {
              const v = text.trim();
              if (v) onParse(v);
            }}
          >
            Parse &amp; draw
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------ Schema overlay ----------------------------- */

interface SchemaOverlayProps {
  onLoad: (rows: SchemaRow[]) => void;
  onCancel: () => void;
}

export function SchemaOverlay({ onLoad, onCancel }: SchemaOverlayProps) {
  const [text, setText] = useState("");

  const go = () => {
    const raw = text.trim();
    if (!raw) return;
    let rows: unknown;
    try {
      rows = JSON.parse(raw);
    } catch (err) {
      alert("Invalid JSON: " + (err as Error).message);
      return;
    }
    if (!Array.isArray(rows) || !rows.length) {
      alert("Expected a non-empty JSON array of {table,column,pk}.");
      return;
    }
    onLoad(rows as SchemaRow[]);
  };

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="paste-box">
        <h3>Load your real schema</h3>
        <div className="info">
          Paste the <b>FOR JSON</b> output of the SSMS query — an array of{" "}
          <code>{'{"table","column","pk"}'}</code> rows. Categories are derived automatically from
          the MI_&lt;Category&gt;_ naming.
        </div>
        <textarea
          autoFocus
          spellCheck={false}
          placeholder='[{"table":"MI_Admin_UserRole","column":"UserRoleId","pk":1}, ...]'
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="row">
          <button onClick={onCancel}>Cancel</button>
          <button className="go" onClick={go}>
            Load schema
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------ Server overlay ----------------------------- */

interface ServerOverlayProps {
  /** Performs the fetch + load; resolves to a status message (or throws). */
  onFetch: (base: string, tenant: string, db: string) => Promise<string>;
  onCancel: () => void;
}

export function ServerOverlay({ onFetch, onCancel }: ServerOverlayProps) {
  const [base, setBase] = useState("/api/schema");
  const [tenant, setTenant] = useState("");
  const [db, setDb] = useState("CORE");
  const [status, setStatus] = useState("");

  const go = async () => {
    if (!base.trim() || !tenant.trim()) {
      setStatus("enter endpoint + tenant");
      return;
    }
    setStatus("loading…");
    try {
      const msg = await onFetch(base.trim(), tenant.trim(), db);
      setStatus(msg);
    } catch (err) {
      setStatus("failed: " + (err as Error).message);
    }
  };

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="paste-box">
        <h3>Load schema from your API</h3>
        <div className="info">
          Calls the schema endpoint (<code>/api/schema?tenant=…</code>) and categorizes the result
          automatically. Leave the endpoint as <code>/api/schema</code> when using the built-in
          route.
        </div>
        <label className="flabel">Endpoint base URL</label>
        <input
          className="field"
          spellCheck={false}
          value={base}
          placeholder="/api/schema"
          onChange={(e) => setBase(e.target.value)}
          style={{ margin: "4px 0 10px" }}
        />
        <div style={{ display: "flex", gap: 9 }}>
          <div style={{ flex: 1 }}>
            <label className="flabel">Tenant</label>
            <input
              className="field"
              placeholder="ACME"
              value={tenant}
              onChange={(e) => setTenant(e.target.value)}
            />
          </div>
          <div style={{ width: 110 }}>
            <label className="flabel">DB</label>
            <select className="field" value={db} onChange={(e) => setDb(e.target.value)}>
              <option>CORE</option>
              <option>PAYROLL</option>
            </select>
          </div>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <span className="samp" style={{ marginRight: "auto", color: "var(--ink-dim)" }}>
            {status}
          </span>
          <button onClick={onCancel}>Cancel</button>
          <button className="go" onClick={go}>
            Fetch &amp; load
          </button>
        </div>
      </div>
    </div>
  );
}
