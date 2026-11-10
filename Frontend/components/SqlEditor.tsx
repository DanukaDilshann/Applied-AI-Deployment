"use client";

import { useRef } from "react";

/**
 * SQL editor with live syntax highlighting — no external dependency.
 *
 * Technique: a colored <pre> sits exactly under a transparent-text <textarea>.
 * The textarea still owns editing + the caret; the <pre> only paints color.
 * Both share identical font metrics, padding and wrapping so the colored text
 * lines up perfectly under what the user types, and their scroll is kept in
 * sync. Colors come from CSS tokens (--sql-*) so they adapt to light/dark.
 */

// Reserved words we color as keywords (compared case-insensitively).
const KEYWORDS = new Set(
  [
    "select", "from", "where", "and", "or", "not", "in", "is", "null", "like",
    "between", "as", "on", "join", "inner", "left", "right", "full", "outer",
    "cross", "group", "by", "order", "having", "distinct", "top", "limit",
    "offset", "union", "all", "insert", "into", "values", "update", "set",
    "delete", "create", "alter", "drop", "table", "view", "index", "asc",
    "desc", "case", "when", "then", "else", "end", "exists", "with", "over",
    "partition", "cast", "convert", "declare", "begin", "else", "coalesce",
  ].map((s) => s)
);

// Functions we tint when a word is immediately followed by "(".
const FUNCTIONS = new Set([
  "count", "sum", "avg", "min", "max", "round", "abs", "len", "length",
  "upper", "lower", "trim", "ltrim", "rtrim", "substring", "replace",
  "getdate", "datediff", "dateadd", "year", "month", "day", "isnull",
  "coalesce", "cast", "convert", "row_number", "rank", "dense_rank",
]);

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Tokenizer: comments | strings | numbers | words | punctuation. Whitespace
// between tokens is emitted verbatim (escaped) so columns stay aligned.
const TOKEN =
  /(--[^\n]*|\/\*[\s\S]*?\*\/)|('(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`])*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_@#][A-Za-z0-9_$]*)|([^\s\w]+)/g;

function highlight(sql: string): string {
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  TOKEN.lastIndex = 0;
  while ((m = TOKEN.exec(sql)) !== null) {
    // Emit any whitespace skipped between the previous token and this one.
    if (m.index > last) out += escapeHtml(sql.slice(last, m.index));
    last = TOKEN.lastIndex;

    const [full, comment, str, num, word, punct] = m;
    if (comment !== undefined) {
      out += `<span class="sqlhl-c">${escapeHtml(comment)}</span>`;
    } else if (str !== undefined) {
      out += `<span class="sqlhl-s">${escapeHtml(str)}</span>`;
    } else if (num !== undefined) {
      out += `<span class="sqlhl-n">${escapeHtml(num)}</span>`;
    } else if (word !== undefined) {
      const lower = word.toLowerCase();
      if (word[0] === "@") {
        out += `<span class="sqlhl-v">${escapeHtml(word)}</span>`;
      } else if (KEYWORDS.has(lower)) {
        out += `<span class="sqlhl-k">${escapeHtml(word)}</span>`;
      } else if (FUNCTIONS.has(lower) && /^\s*\(/.test(sql.slice(last))) {
        out += `<span class="sqlhl-f">${escapeHtml(word)}</span>`;
      } else {
        out += escapeHtml(word);
      }
    } else if (punct !== undefined) {
      out += `<span class="sqlhl-p">${escapeHtml(punct)}</span>`;
    } else {
      out += escapeHtml(full);
    }
  }
  if (last < sql.length) out += escapeHtml(sql.slice(last));
  // Trailing newline keeps the last line's height stable while typing.
  return out + "\n";
}

interface Props {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}

export default function SqlEditor({ value, onChange, placeholder }: Props) {
  const taRef = useRef<HTMLTextAreaElement>(null);
  const preRef = useRef<HTMLPreElement>(null);

  const syncScroll = () => {
    const ta = taRef.current;
    const pre = preRef.current;
    if (ta && pre) {
      pre.scrollTop = ta.scrollTop;
      pre.scrollLeft = ta.scrollLeft;
    }
  };

  return (
    <div className="sqlwrap">
      <pre className="sqlhl" aria-hidden="true" ref={preRef}>
        <code dangerouslySetInnerHTML={{ __html: highlight(value) }} />
      </pre>
      <textarea
        ref={taRef}
        className="sql sql-input"
        spellCheck={false}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onScroll={syncScroll}
      />
    </div>
  );
}
