"use client";

import { useState } from "react";
import { HeaderFooterBox } from "../lib/types";
import { estimateBoxWidth } from "../lib/sketch";

interface Props {
  pending: HeaderFooterBox[];
  onAdd: (text: string) => void;
  onRemove: (id: string) => void;
}

// Toolbox above the table sketch: type a label, add it as a chip, then drag
// that chip down into the Header or Footer strip. Dropping it on the table
// itself is rejected (see SketchTable's onDragOver — it only accepts "field"
// drags), so this content can never land inside a table cell.
export default function HeaderFooterToolbox({ pending, onAdd, onRemove }: Props) {
  const [text, setText] = useState("");

  const add = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    onAdd(trimmed);
    setText("");
  };

  return (
    <div className="hf-toolbox">
      <div className="col-head">
        Header text boxes
        <span className="map-hint hf-toolbox-hint">
          type a label, add it, then drag the chip into the header strip
        </span>
      </div>
      <div className="hf-toolbox-row">
        <input
          className="hf-toolbox-input"
          placeholder="e.g. Company Name, Page 1 of N…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") add();
          }}
        />
        <button type="button" className="btn-ghost" onClick={add}>
          + Add text box
        </button>
      </div>
      {pending.length > 0 && (
        <div className="hf-pending">
          {pending.map((box) => (
            <div
              key={box.id}
              className="hf-chip"
              draggable
              style={{ minWidth: `${estimateBoxWidth(box.text)}px` }}
              onDragStart={(e) => {
                e.dataTransfer.setData("hfbox", JSON.stringify({ id: box.id }));
                e.dataTransfer.effectAllowed = "move";
              }}
            >
              <span className="grip">⠿</span>
              <span className="hf-chip-text">{box.text}</span>
              <button
                type="button"
                className="hf-box-x"
                title="Remove"
                onClick={() => onRemove(box.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
