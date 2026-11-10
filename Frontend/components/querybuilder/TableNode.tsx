"use client";

import type { PlacedNode, Point, TableDef } from "../../lib/querybuilder/types";

interface TableNodeProps {
  table: string;
  def: TableDef;
  pos: Point;
  node: PlacedNode;
  color: string;
  joinCols: Set<string>;
  registerNodeEl: (table: string, el: HTMLDivElement | null) => void;
  registerColEl: (key: string, el: HTMLLIElement | null) => void;
  onHeadMouseDown: (table: string, e: React.MouseEvent) => void;
  onRemove: (table: string) => void;
  onToggleCollapse: (table: string) => void;
  onToggleCol: (table: string, col: string) => void;
  onSelectAll: (table: string) => void;
  onSelectNone: (table: string) => void;
  onPortMouseDown: (table: string, col: string, e: React.MouseEvent) => void;
  onColMouseUp: (table: string, col: string) => void;
}

export default function TableNode({
  table,
  def,
  pos,
  node,
  color,
  joinCols,
  registerNodeEl,
  registerColEl,
  onHeadMouseDown,
  onRemove,
  onToggleCollapse,
  onToggleCol,
  onSelectAll,
  onSelectNone,
  onPortMouseDown,
  onColMouseUp,
}: TableNodeProps) {
  return (
    <div
      ref={(el) => registerNodeEl(table, el)}
      className={"node" + (node.isCte ? " cte-node" : "")}
      style={{ left: pos.x, top: pos.y }}
    >
      <div className="node-head" onMouseDown={(e) => onHeadMouseDown(table, e)}>
        <span className="dot" style={{ background: color }} />
        <span className="t">{table}</span>
        <span
          className="mini"
          title="collapse"
          onClick={(e) => {
            e.stopPropagation();
            onToggleCollapse(table);
          }}
        >
          ▾
        </span>
        <span className="x" onClick={() => onRemove(table)}>
          ✕
        </span>
      </div>
      <div className="node-sub">
        <span onClick={() => onSelectAll(table)}>select all</span>
        <span onClick={() => onSelectNone(table)}>none</span>
      </div>
      <ul className={"cols" + (node.collapsed ? " collapsed" : "")}>
        {def.cols.map(([c, flag]) => {
          const out = node.outCols.includes(c);
          const isJoin = joinCols.has(c);
          return (
            <li
              key={c}
              ref={(el) => registerColEl(`${table}::${c}`, el)}
              className={"col" + (out ? " out" : "") + (isJoin ? " joincol" : "")}
              onMouseUp={() => onColMouseUp(table, c)}
            >
              <span className="cb" onClick={() => onToggleCol(table, c)} />
              <span className="cn" onClick={() => onToggleCol(table, c)}>
                {c}
              </span>
              {flag === "pk" && <span className="pk">PK</span>}
              <span className="port" onMouseDown={(e) => onPortMouseDown(table, c, e)} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
