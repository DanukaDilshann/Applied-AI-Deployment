"use client";

import { useRef, useState } from "react";
import type { RelationshipCatalog } from "../../../lib/querybuilder/relationshipLearner";

/** Split pasted/loaded SQL into individual queries for per-query counting. */
function splitQueries(text: string, split: boolean): string[] {
  if (!split) return text.trim() ? [text] : [];
  return text
    .split(/\n\s*GO\s*\n|;/gi)
    .map((s) => s.trim())
    .filter(Boolean);
}

interface LearnResponse {
  catalog: RelationshipCatalog;
  stats: {
    queriesLearned: number;
    totalQueries: number;
    edgeCount: number;
    saved: boolean;
    saveError: string | null;
  };
}

const C = {
  bg: "#0a0d12",
  panel: "#0f141b",
  panel2: "#111823",
  line: "#1f2630",
  text: "#e6edf3",
  muted: "#8b949e",
  accent: "#4a9eff",
  green: "#3ad29f",
  blue: "#4a9eff",
};

export default function RelationshipsAdmin({
  initialCatalog,
}: {
  initialCatalog: RelationshipCatalog;
}) {
  const [text, setText] = useState("");
  const [fileNames, setFileNames] = useState<string[]>([]);
  const [replace, setReplace] = useState(false);
  const [splitBySep, setSplitBySep] = useState(true);
  const [catalog, setCatalog] = useState<RelationshipCatalog>(initialCatalog);
  const [stats, setStats] = useState<LearnResponse["stats"] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  async function onFiles(files: FileList | null) {
    if (!files?.length) return;
    const parts: string[] = [];
    const names: string[] = [];
    for (const f of Array.from(files)) {
      parts.push(await f.text());
      names.push(f.name);
    }
    setText((prev) => (prev ? prev + "\n\n" : "") + parts.join("\n\nGO\n\n"));
    setFileNames((prev) => [...prev, ...names]);
    if (fileRef.current) fileRef.current.value = "";
  }

  async function run(save: boolean) {
    const queries = splitQueries(text, splitBySep);
    if (queries.length === 0) {
      setError("Paste or upload at least one SQL query first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/relationships/learn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ queries, replace, save }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      const r = data as LearnResponse;
      setCatalog(r.catalog);
      setStats(r.stats);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function downloadJson() {
    const blob = new Blob([JSON.stringify(catalog, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "relationships.json";
    a.click();
    URL.revokeObjectURL(url);
  }

  const edges = catalog.edges.filter((e) => {
    if (!filter.trim()) return true;
    const f = filter.toLowerCase();
    return (
      e.leftTable.toLowerCase().includes(f) ||
      e.rightTable.toLowerCase().includes(f) ||
      e.leftColumn.toLowerCase().includes(f) ||
      e.rightColumn.toLowerCase().includes(f)
    );
  });

  const btn = (primary = false): React.CSSProperties => ({
    padding: "9px 16px",
    borderRadius: 8,
    border: `1px solid ${primary ? C.accent : C.line}`,
    background: primary ? C.accent : C.panel2,
    color: primary ? "#fff" : C.text,
    fontWeight: 600,
    fontSize: 13,
    cursor: busy ? "default" : "pointer",
    opacity: busy ? 0.6 : 1,
  });

  return (
    <div
      style={{
        minHeight: "100vh",
        background: C.bg,
        color: C.text,
        fontFamily: "'Segoe UI',system-ui,sans-serif",
        padding: "28px 32px",
      }}
    >
      <div style={{ maxWidth: 1040, margin: "0 auto" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
          <span
            style={{
              background: "rgba(241,96,18,.14)",
              color: C.accent,
              border: "1px solid rgba(241,96,18,.35)",
              borderRadius: 6,
              padding: "3px 8px",
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: 0.5,
            }}
          >
            DEVELOPER ONLY
          </span>
          <h1 style={{ fontSize: 20, fontWeight: 800 }}>Relationship Trainer</h1>
        </div>
        <p style={{ color: C.muted, fontSize: 13, marginBottom: 22, maxWidth: 720 }}>
          Paste or upload your existing SQL queries. The join patterns are extracted from
          the text only — <b>the database is never queried</b> — and become the join
          suggestions users see when they drop two tables in the Query Builder.
        </p>

        {/* Input */}
        <div
          style={{
            background: C.panel,
            border: `1px solid ${C.line}`,
            borderRadius: 12,
            padding: 16,
            marginBottom: 18,
          }}
        >
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={"Paste SQL here. Separate multiple queries with ;  or a GO line.\n\nSELECT ... FROM MI_Employee e JOIN MI_Department d ON e.DepartmentId = d.Id"}
            spellCheck={false}
            style={{
              width: "100%",
              minHeight: 200,
              resize: "vertical",
              background: C.bg,
              color: C.text,
              border: `1px solid ${C.line}`,
              borderRadius: 8,
              padding: 12,
              fontFamily: "ui-monospace,Consolas,monospace",
              fontSize: 12.5,
              lineHeight: 1.5,
            }}
          />

          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", marginTop: 12 }}>
            <input
              ref={fileRef}
              type="file"
              accept=".sql,.txt"
              multiple
              onChange={(e) => onFiles(e.target.files)}
              style={{ display: "none" }}
            />
            <button style={btn()} onClick={() => fileRef.current?.click()} disabled={busy}>
              + Upload .sql files
            </button>
            <button style={btn()} onClick={() => run(false)} disabled={busy}>
              Preview
            </button>
            <button style={btn(true)} onClick={() => run(true)} disabled={busy}>
              {busy ? "Working…" : "Learn & Save"}
            </button>
            <button
              style={btn()}
              onClick={() => {
                setText("");
                setFileNames([]);
              }}
              disabled={busy}
            >
              Clear input
            </button>

            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, color: C.muted, marginLeft: 6 }}>
              <input type="checkbox" checked={splitBySep} onChange={(e) => setSplitBySep(e.target.checked)} />
              Split on ; / GO
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, color: C.muted }}>
              <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
              Replace catalog (don’t merge)
            </label>
          </div>

          {fileNames.length > 0 && (
            <div style={{ marginTop: 10, fontSize: 12, color: C.muted }}>
              Loaded: {fileNames.join(", ")}
            </div>
          )}
        </div>

        {error && (
          <div
            style={{
              background: "rgba(255,123,114,.1)",
              border: "1px solid rgba(255,123,114,.4)",
              color: "#ff7b72",
              borderRadius: 8,
              padding: "10px 14px",
              marginBottom: 16,
              fontSize: 13,
            }}
          >
            {error}
          </div>
        )}

        {stats && (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 18,
              background: C.panel2,
              border: `1px solid ${C.line}`,
              borderRadius: 10,
              padding: "12px 16px",
              marginBottom: 18,
              fontSize: 13,
            }}
          >
            <span>Learned from <b style={{ color: C.blue }}>{stats.queriesLearned}</b> queries</span>
            <span>Total queries: <b style={{ color: C.blue }}>{stats.totalQueries}</b></span>
            <span>Relationships: <b style={{ color: C.blue }}>{stats.edgeCount}</b></span>
            <span style={{ color: stats.saved ? C.green : C.accent }}>
              {stats.saved ? "✓ Saved to server" : stats.saveError ? "⚠ Not saved (read-only FS) — use Download" : "Preview only (not saved)"}
            </span>
          </div>
        )}

        {/* Catalog */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 10,
          }}
        >
          <h2 style={{ fontSize: 15, fontWeight: 700 }}>
            Learned relationships <span style={{ color: C.muted, fontWeight: 400 }}>({catalog.edges.length})</span>
          </h2>
          <div style={{ display: "flex", gap: 10 }}>
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter by table/column…"
              style={{
                background: C.bg,
                color: C.text,
                border: `1px solid ${C.line}`,
                borderRadius: 8,
                padding: "7px 10px",
                fontSize: 12.5,
                width: 220,
              }}
            />
            <button style={btn()} onClick={downloadJson} disabled={busy}>
              Download JSON
            </button>
          </div>
        </div>

        <div style={{ border: `1px solid ${C.line}`, borderRadius: 10, overflow: "hidden" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ background: C.panel2, color: C.muted, textAlign: "left" }}>
                <th style={{ padding: "10px 14px", fontWeight: 600 }}>Relationship</th>
                <th style={{ padding: "10px 14px", fontWeight: 600 }}>Join</th>
                <th style={{ padding: "10px 14px", fontWeight: 600 }}>Seen</th>
                <th style={{ padding: "10px 14px", fontWeight: 600 }}>Confidence</th>
              </tr>
            </thead>
            <tbody>
              {edges.length === 0 && (
                <tr>
                  <td colSpan={4} style={{ padding: 24, textAlign: "center", color: C.muted }}>
                    No relationships yet. Paste some queries above and click “Learn &amp; Save”.
                  </td>
                </tr>
              )}
              {edges.map((e, i) => (
                <tr key={i} style={{ borderTop: `1px solid ${C.line}` }}>
                  <td style={{ padding: "9px 14px", fontFamily: "ui-monospace,monospace" }}>
                    <span style={{ color: C.blue }}>{e.leftTable}</span>.{e.leftColumn}
                    <span style={{ color: C.muted }}> = </span>
                    <span style={{ color: C.blue }}>{e.rightTable}</span>.{e.rightColumn}
                  </td>
                  <td style={{ padding: "9px 14px", color: C.muted }}>{e.joinType}</td>
                  <td style={{ padding: "9px 14px" }}>{e.occurrences}×</td>
                  <td style={{ padding: "9px 14px" }}>
                    <span
                      style={{
                        color: e.confidence >= 0.7 ? C.green : e.confidence >= 0.55 ? C.blue : C.muted,
                      }}
                    >
                      {Math.round(e.confidence * 100)}%
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
