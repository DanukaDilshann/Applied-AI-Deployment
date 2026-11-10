"use client";

import { useMemo } from "react";
import type { TableDef } from "../../lib/querybuilder/types";
import { PRIMARY_CATS, colorOf } from "../../lib/querybuilder/schema";

interface SidebarProps {
  schema: Record<string, TableDef>;
  ctes: Record<string, TableDef>;
  catColors: Record<string, string>;
  placed: Record<string, unknown>;
  listFilter: string;
  openCats: Record<string, boolean>;
  revealedCats: Set<string>;
  onFilterChange: (v: string) => void;
  onToggleCat: (cat: string) => void;
  onRevealCat: (cat: string) => void;
  onHideCat: (cat: string) => void;
  onDragStartItem: (table: string, e: React.DragEvent) => void;
}

export default function Sidebar({
  schema,
  ctes,
  catColors,
  placed,
  listFilter,
  openCats,
  revealedCats,
  onFilterChange,
  onToggleCat,
  onRevealCat,
  onHideCat,
  onDragStartItem,
}: SidebarProps) {
  const filter = listFilter.toLowerCase().trim();

  const { visibleCats, hiddenCats, byCat } = useMemo(() => {
    const byCat: Record<string, [string, TableDef][]> = {};
    Object.entries(schema).forEach(([t, d]) => {
      if (filter && !t.toLowerCase().includes(filter) && !d.cat.toLowerCase().includes(filter)) return;
      (byCat[d.cat] = byCat[d.cat] || []).push([t, d]);
    });
    const allCats = Object.keys(byCat);

    let visibleCats: string[];
    let hiddenCats: string[] = [];
    if (filter) {
      visibleCats = allCats.sort();
    } else if (PRIMARY_CATS.length === 0) {
      // No preset categories — show them all (collapsed), no "Add category" dropdown.
      visibleCats = allCats.sort();
      hiddenCats = [];
    } else {
      visibleCats = allCats.filter((c) => PRIMARY_CATS.includes(c) || revealedCats.has(c));
      hiddenCats = allCats.filter((c) => !PRIMARY_CATS.includes(c) && !revealedCats.has(c)).sort();
      visibleCats.sort((a, b) => {
        const ia = PRIMARY_CATS.indexOf(a);
        const ib = PRIMARY_CATS.indexOf(b);
        if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
        return a.localeCompare(b);
      });
    }
    return { visibleCats, hiddenCats, byCat };
  }, [schema, filter, revealedCats]);

  const isOpen = (cat: string) => (cat in openCats ? openCats[cat] : !!filter);

  const renderItem = (t: string, d: TableDef, isCte: boolean) => {
    const used = !!placed[t];
    return (
      <div
        key={t}
        className={"src" + (used ? " used" : "") + (isCte ? " cte-src" : "")}
        draggable={!used}
        onDragStart={(e) => onDragStartItem(t, e)}
      >
        <span className="dot" style={{ background: colorOf(d, catColors) }} />
        {t}
      </div>
    );
  };

  return (
    <aside className="list">
      <div className="tip">
        Drag a table to the canvas. Drag a column&apos;s ⚬ dot to another column to join. Tick
        checkboxes to pick output columns.
      </div>
      <input
        className="filter"
        placeholder="Filter tables / categories…"
        value={listFilter}
        onChange={(e) => onFilterChange(e.target.value)}
      />

      {!filter && hiddenCats.length > 0 && (
        <select
          className="addcat"
          value=""
          onChange={(e) => {
            if (e.target.value) onRevealCat(e.target.value);
          }}
        >
          <option value="">+ Add category… ({hiddenCats.length})</option>
          {hiddenCats.map((c) => (
            <option key={c} value={c}>
              {c} ({byCat[c].length})
            </option>
          ))}
        </select>
      )}

      {visibleCats.map((cat) => {
        const list = byCat[cat];
        const open = isOpen(cat);
        const canRemove = !filter && revealedCats.has(cat);
        return (
          <div key={cat}>
            <div className="cat" style={{ color: catColors[cat] }} onClick={() => onToggleCat(cat)}>
              {open ? "▾" : "▸"} {cat} <span className="count">({list.length})</span>
              {canRemove && (
                <span
                  className="rmCat"
                  title="Hide category"
                  onClick={(e) => {
                    e.stopPropagation();
                    onHideCat(cat);
                  }}
                >
                  ✕
                </span>
              )}
            </div>
            {open && list.map(([t, d]) => renderItem(t, d, false))}
          </div>
        );
      })}

      {Object.keys(ctes).length > 0 && (
        <>
          <div className="cat cte-cat">Your CTEs</div>
          {Object.entries(ctes).map(([t, d]) => renderItem(t, d, true))}
        </>
      )}
    </aside>
  );
}
