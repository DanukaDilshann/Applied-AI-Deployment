"use client";

import { ReportParam, ReportParamType } from "../lib/types";

/**
 * Report parameters editor. Shown only when the SQL contains @parameters.
 * Each detected @param becomes a prompt in the generated SSRS report — the
 * viewer fills them in at run time (dynamic report). Here the user tunes each
 * one's type, prompt label, default and whether it may be left blank.
 *
 * The list itself is reconciled with the SQL in page.tsx; this component only
 * renders and edits it.
 */

const TYPES: ReportParamType[] = ["Text", "Number", "Date", "Boolean"];

interface Props {
  params: ReportParam[];
  setParams: (next: ReportParam[]) => void;
}

export default function ReportParamsPanel({ params, setParams }: Props) {
  if (params.length === 0) return null;

  const update = (i: number, patch: Partial<ReportParam>) =>
    setParams(params.map((p, idx) => (idx === i ? { ...p, ...patch } : p)));

  return (
    <section className="panel rp-panel">
      <div className="panel-head">
        <span className="panel-title">
          <b>Report Parameters</b>{" "}
          <span style={{ opacity: 0.55, fontWeight: 400 }}>
            · dynamic report
          </span>
        </span>
        <span className="rp-count">
          {params.length} parameter{params.length === 1 ? "" : "s"}
        </span>
      </div>
      <div className="panel-body">
        <p className="rp-note">
          Your query uses parameters, so the generated RDL will{" "}
          <b>prompt the viewer</b> for these values each time the report runs.
          Set how each one should behave.
        </p>

        <div className="rp-table">
          <div className="rp-row rp-row--head">
            <span>Parameter</span>
            <span>Type</span>
            <span>Prompt label</span>
            <span>Default</span>
            <span className="rp-null-h">Allow blank</span>
          </div>

          {params.map((p, i) => (
            <div className="rp-row" key={p.name}>
              <span className="rp-name" title={"@" + p.name}>
                <span className="rp-at">@</span>
                {p.name}
              </span>

              <select
                className="rp-input"
                value={p.type}
                onChange={(e) =>
                  update(i, { type: e.target.value as ReportParamType })
                }
              >
                {TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>

              <input
                className="rp-input"
                value={p.prompt}
                placeholder="Shown to the viewer"
                onChange={(e) => update(i, { prompt: e.target.value })}
              />

              <input
                className="rp-input"
                value={p.defaultValue}
                placeholder={
                  p.type === "Date"
                    ? "e.g. 2024-01-01"
                    : p.type === "Boolean"
                    ? "true / false"
                    : "optional"
                }
                onChange={(e) => update(i, { defaultValue: e.target.value })}
              />

              <label className="rp-null">
                <input
                  type="checkbox"
                  checked={p.nullable}
                  onChange={(e) => update(i, { nullable: e.target.checked })}
                />
              </label>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
