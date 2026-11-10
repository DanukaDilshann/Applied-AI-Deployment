"use client";

import { useState } from "react";

interface SqlPaneProps {
  sql: string;
  edited: boolean;
  onChange: (v: string) => void;
  onRegenerate: () => void;
}

export default function SqlPane({ sql, edited, onChange, onRegenerate }: SqlPaneProps) {
  const [copied, setCopied] = useState(false);

  const copy = () => {
    navigator.clipboard?.writeText(sql);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  return (
    <section className="sqlpane">
      <div className="top">
        <h2>SQL</h2>
        {edited && <span className="flag">⚠ edited</span>}
        <button className="btn" onClick={onRegenerate}>↻ Regenerate</button>
        <button className="btn copy" onClick={copy}>{copied ? "Copied ✓" : "Copy"}</button>
      </div>
      <textarea
        className="editor"
        spellCheck={false}
        placeholder="-- drag tables to build your query, or Paste SQL"
        value={sql}
        onChange={(e) => onChange(e.target.value)}
      />
    </section>
  );
}
