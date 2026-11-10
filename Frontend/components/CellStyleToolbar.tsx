"use client";

import {
  Cell,
  CellStyle,
  FONT_FAMILIES,
  FONT_SIZES,
  FILL_COLORS,
  TEXT_COLORS,
} from "../lib/types";

interface Props {
  // The currently selected cell, or null when nothing is selected.
  cell: Cell | null;
  // Human label for the selection (e.g. "R2 · C3") shown in the toolbar.
  label: string | null;
  onChange: (patch: CellStyle) => void;
  onClear: () => void;
}

const ALIGNS: { value: "Left" | "Center" | "Right"; glyph: string }[] = [
  { value: "Left", glyph: "⬛▁" },
  { value: "Center", glyph: "▁⬛▁" },
  { value: "Right", glyph: "▁⬛" },
];

export default function CellStyleToolbar({
  cell,
  label,
  onChange,
  onClear,
}: Props) {
  const disabled = !cell;
  const style: CellStyle = cell?.style || {};

  return (
    <div className={"cell-style-bar" + (disabled ? " is-disabled" : "")}>
      <span className="csb-target">
        {disabled ? "Select a cell to style" : `Styling ${label}`}
      </span>

      {/* Font family */}
      <label className="csb-group">
        <span className="csb-cap">Font</span>
        <select
          disabled={disabled}
          value={style.fontFamily || ""}
          onChange={(e) =>
            onChange({ fontFamily: e.target.value || undefined })
          }
        >
          <option value="">Default</option>
          {FONT_FAMILIES.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
      </label>

      {/* Font size */}
      <label className="csb-group">
        <span className="csb-cap">Size</span>
        <select
          disabled={disabled}
          value={style.fontSize || ""}
          onChange={(e) => onChange({ fontSize: e.target.value || undefined })}
        >
          <option value="">Auto</option>
          {FONT_SIZES.map((s) => (
            <option key={s} value={s}>
              {s.replace("pt", "")}
            </option>
          ))}
        </select>
      </label>

      {/* Bold */}
      <button
        type="button"
        disabled={disabled}
        className={"csb-bold" + (style.bold ? " on" : "")}
        title="Bold"
        onClick={() => onChange({ bold: !style.bold })}
      >
        B
      </button>

      {/* Alignment */}
      <div className="csb-group">
        <span className="csb-cap">Align</span>
        <div className="csb-aligns">
          {ALIGNS.map((a) => (
            <button
              key={a.value}
              type="button"
              disabled={disabled}
              className={"csb-align" + (style.align === a.value ? " on" : "")}
              title={a.value}
              onClick={() =>
                onChange({
                  align: style.align === a.value ? undefined : a.value,
                })
              }
            >
              {a.glyph}
            </button>
          ))}
        </div>
      </div>

      {/* Text color */}
      <div className="csb-group">
        <span className="csb-cap">Text</span>
        <div className="csb-swatches">
          {TEXT_COLORS.map((col) => (
            <button
              key={col}
              type="button"
              disabled={disabled}
              className={"swatch" + (style.color === col ? " on" : "")}
              style={{ background: col }}
              title={col}
              onClick={() =>
                onChange({ color: style.color === col ? undefined : col })
              }
            />
          ))}
        </div>
      </div>

      {/* Fill color */}
      <div className="csb-group">
        <span className="csb-cap">Fill</span>
        <div className="csb-swatches">
          {FILL_COLORS.map((col) => (
            <button
              key={col || "none"}
              type="button"
              disabled={disabled}
              className={
                "swatch" +
                (col === "" ? " none" : "") +
                ((style.backgroundColor || "") === col ? " on" : "")
              }
              style={col ? { background: col } : undefined}
              title={col || "No fill"}
              onClick={() =>
                onChange({
                  backgroundColor:
                    (style.backgroundColor || "") === col ? undefined : col,
                })
              }
            />
          ))}
        </div>
      </div>

      <button
        type="button"
        className="csb-reset"
        disabled={disabled || !cell?.style}
        title="Clear all styling on this cell"
        onClick={onClear}
      >
        Reset
      </button>
    </div>
  );
}
