"use client";

import { Sketch, HeaderFooterBox, HFAlign } from "../lib/types";
import { columnOffsets, sketchWidth, estimateBoxWidth } from "../lib/sketch";

interface Props {
  label: string;
  hint: string;
  sketch: Sketch;
  boxes: HeaderFooterBox[];
  onDropBox: (id: string, rawX: number) => void;
  onRemove: (id: string) => void;
  onAlign: (id: string, align: HFAlign) => void;
}

// A drop strip attached to the top (header) or bottom (footer) of the table
// sketch. Boxes dragged in from the toolbox — or repositioned/moved between
// header and footer — land here; the column guide lines mirror the real
// table's column widths so a box can snap into alignment with a column.
export default function HeaderFooterZone({
  label,
  hint,
  sketch,
  boxes,
  onDropBox,
  onRemove,
  onAlign,
}: Props) {
  const offsets = columnOffsets(sketch);
  const width = sketchWidth(sketch);

  return (
    <div className="hf-wrap">
      <div className="hf-label">
        {label}
        <span className="map-hint hf-toolbox-hint">{hint}</span>
      </div>
      <div className="hf-scroll">
        <div
          className="hf-zone"
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes("hfbox")) return;
            e.preventDefault();
          }}
          onDrop={(e) => {
            if (!e.dataTransfer.types.includes("hfbox")) return;
            e.preventDefault();
            const raw = e.dataTransfer.getData("hfbox");
            if (!raw) return;
            const { id } = JSON.parse(raw) as { id: string };
            const rect = e.currentTarget.getBoundingClientRect();
            const rawX = e.clientX - rect.left + e.currentTarget.scrollLeft;
            onDropBox(id, rawX);
          }}
          style={{ minWidth: `${Math.max(width, 240)}px` }}
        >
          {offsets.slice(1).map((off, i) => (
            <span key={i} className="hf-guide" style={{ left: `${off}px` }} />
          ))}
          {boxes.length === 0 && (
            <span className="hf-empty">Drop a text box here</span>
          )}
          {boxes.map((box) => (
            <div
              key={box.id}
              className="hf-box"
              draggable
              style={{
                left: `${box.x}px`,
                width: `${estimateBoxWidth(box.text)}px`,
              }}
              title={box.col !== null ? `Aligned to column ${box.col + 1}` : box.text}
              onDragStart={(e) => {
                e.dataTransfer.setData("hfbox", JSON.stringify({ id: box.id }));
                e.dataTransfer.effectAllowed = "move";
              }}
            >
              <span className="hf-box-text">{box.text}</span>
              <span className="hf-box-actions">
                <button
                  type="button"
                  className={"hf-align" + (box.align === "left" ? " active" : "")}
                  title="Align left"
                  onClick={() => onAlign(box.id, "left")}
                >
                  ⟸
                </button>
                <button
                  type="button"
                  className={"hf-align" + (box.align === "center" ? " active" : "")}
                  title="Center"
                  onClick={() => onAlign(box.id, "center")}
                >
                  ▤
                </button>
                <button
                  type="button"
                  className={"hf-align" + (box.align === "right" ? " active" : "")}
                  title="Align right"
                  onClick={() => onAlign(box.id, "right")}
                >
                  ⟹
                </button>
                <button
                  type="button"
                  className="hf-box-x"
                  title="Remove"
                  onClick={() => onRemove(box.id)}
                >
                  ×
                </button>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
