"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  Group,
  Join,
  JoinType,
  PlacedNode,
  Point,
  SchemaRow,
  TableDef,
  WinDef,
} from "../../lib/querybuilder/types";
import { buildSchemaFromRows, colorOf } from "../../lib/querybuilder/schema";
import { SAMPLE_SCHEMA_ROWS } from "../../lib/querybuilder/sampleSchema";
import { fullSQL, selectSQL } from "../../lib/querybuilder/sql";
import { parseSQL } from "../../lib/querybuilder/parse";
import {
  suggestJoins,
  type RelationshipCatalog,
} from "../../lib/querybuilder/relationshipLearner";
import { newGroup, whereSQL } from "../../lib/querybuilder/conditions";
import Header from "./Header";
import Sidebar from "./Sidebar";
import TableNode from "./TableNode";
import SqlPane from "./SqlPane";
import ConditionPanel from "./ConditionPanel";
import "./qb-theme.css";
import {
  CteDialog,
  JoinDialog,
  PasteOverlay,
  SchemaOverlay,
  ServerOverlay,
  WindowDialog,
} from "./dialogs";

interface Wire {
  d: string;
  type: string;
  tx: number;
  ty: number;
  pa: Point;
  pb: Point;
}

interface LinkDrag {
  table: string;
  col: string;
  sx: number;
  sy: number;
  x: number;
  y: number;
}

const EMPTY_COLS = new Set<string>();
const PLACEHOLDER = "-- drag tables to build your query, or Paste SQL";

export interface QueryBuilderProps {
  /** Called whenever the editor SQL changes (used by the embed modal). */
  onSqlChange?: (sql: string) => void;
  /** DB to auto-load the schema from (CORE | PAYROLL). */
  initialDbType?: string;
  /** Tenant code to auto-load the schema for. */
  initialTenant?: string;
}

export default function QueryBuilder({ onSqlChange, initialDbType, initialTenant }: QueryBuilderProps = {}) {
  // ----- schema / sources -----
  const initial = useMemo(() => buildSchemaFromRows(SAMPLE_SCHEMA_ROWS), []);
  const [schema, setSchema] = useState<Record<string, TableDef>>(initial.schema);
  const [catColors, setCatColors] = useState<Record<string, string>>(initial.catColors);
  const [ctes, setCtes] = useState<Record<string, TableDef>>({});
  const [adhoc, setAdhoc] = useState<Record<string, TableDef>>({});
  const sources = useMemo(() => ({ ...schema, ...ctes, ...adhoc }), [schema, ctes, adhoc]);

  // ----- canvas state -----
  const [placed, setPlaced] = useState<Record<string, PlacedNode>>({});
  const [positions, setPositions] = useState<Record<string, Point>>({});
  const [joins, setJoins] = useState<Join[]>([]);
  const [windows, setWindows] = useState<WinDef[]>([]);

  // ----- learned relationships (join suggestions) -----
  const catalogRef = useRef<RelationshipCatalog | null>(null);
  const [suggestion, setSuggestion] = useState<{
    aTable: string;
    aCol: string;
    bTable: string;
    bCol: string;
    type: JoinType | string;
    occurrences: number;
    pos: Point;
  } | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/relationships")
      .then((r) => (r.ok ? r.json() : null))
      .then((c: RelationshipCatalog | null) => {
        if (alive && c && Array.isArray(c.edges)) catalogRef.current = c;
      })
      .catch(() => {
        /* suggestions are optional — ignore */
      });
    return () => {
      alive = false;
    };
  }, []);

  // ----- conditions (WHERE) -----
  const [where, setWhere] = useState<Group>(() => newGroup("root"));
  const [condOpen, setCondOpen] = useState(true);
  const whereStr = useMemo(() => whereSQL(where), [where]);

  // ----- theme (light / dark) -----
  // Default to match the host app's theme (rdl-theme / data-theme), unless the
  // user has picked a builder-specific theme before (qb-theme).
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  useEffect(() => {
    try {
      const qbStored = localStorage.getItem("qb-theme");
      const hostStored = localStorage.getItem("rdl-theme");
      const attr = document.documentElement.getAttribute("data-theme");
      const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
      const resolved =
        qbStored === "light" || qbStored === "dark"
          ? qbStored
          : attr === "light" || attr === "dark"
            ? attr
            : hostStored === "light" || hostStored === "dark"
              ? hostStored
              : prefersDark
                ? "dark"
                : "light";
      setTheme(resolved as "dark" | "light");
    } catch {
      /* ignore */
    }
  }, []);
  const toggleTheme = useCallback(() => {
    setTheme((t) => {
      const next = t === "dark" ? "light" : "dark";
      try {
        localStorage.setItem("qb-theme", next);
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  // ----- SQL editor -----
  const [sql, setSql] = useState("");
  const [edited, setEdited] = useState(false);

  // ----- sidebar -----
  const [listFilter, setListFilter] = useState("");
  const [openCats, setOpenCats] = useState<Record<string, boolean>>({});
  const [revealedCats, setRevealedCats] = useState<Set<string>>(new Set());

  // ----- dialogs / overlays -----
  const [joinDialog, setJoinDialog] = useState<{ a: { table: string; col: string }; b: { table: string; col: string }; pos: Point } | null>(null);
  const [winDialog, setWinDialog] = useState<Point | null>(null);
  const [cteDialog, setCteDialog] = useState<Point | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [schemaOpen, setSchemaOpen] = useState(false);
  const [serverOpen, setServerOpen] = useState(false);

  // ----- interaction -----
  const [linkDrag, setLinkDrag] = useState<LinkDrag | null>(null);
  const linkFromRef = useRef<{ table: string; col: string } | null>(null);
  const [layoutTick, setLayoutTick] = useState(0);
  const bump = useCallback(() => setLayoutTick((t) => t + 1), []);

  // ----- refs for geometry -----
  const vpRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const nodeElRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const colElRefs = useRef<Map<string, HTMLLIElement>>(new Map());

  const registerNodeEl = useCallback((t: string, el: HTMLDivElement | null) => {
    if (el) nodeElRefs.current.set(t, el);
    else nodeElRefs.current.delete(t);
  }, []);
  const registerColEl = useCallback((key: string, el: HTMLLIElement | null) => {
    if (el) colElRefs.current.set(key, el);
    else colElRefs.current.delete(key);
  }, []);

  // ----- geometry helpers -----
  const portPos = useCallback((t: string, c: string): Point => {
    const canvas = canvasRef.current;
    const li = colElRefs.current.get(`${t}::${c}`);
    if (!canvas || !li) return { x: 0, y: 0 };
    const cr = canvas.getBoundingClientRect();
    const port = li.querySelector(".port") as HTMLElement | null;
    const r = (port ?? li).getBoundingClientRect();
    return { x: r.left - cr.left + r.width / 2, y: r.top - cr.top + r.height / 2 };
  }, []);

  const headPos = useCallback((t: string): Point => {
    const canvas = canvasRef.current;
    const el = nodeElRefs.current.get(t);
    if (!canvas || !el) return { x: 0, y: 0 };
    const cr = canvas.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return { x: r.left - cr.left + r.width / 2, y: r.top - cr.top + 16 };
  }, []);

  const visible = useCallback(
    (t: string, c: string) =>
      !!placed[t] && !placed[t].collapsed && colElRefs.current.has(`${t}::${c}`),
    [placed],
  );

  // ----- wire computation (measured from the committed DOM) -----
  const [wires, setWires] = useState<Wire[]>([]);
  useLayoutEffect(() => {
    const list: Wire[] = [];
    joins.forEach((j) => {
      if (!placed[j.aTable] || !placed[j.bTable]) return;
      const pa = visible(j.aTable, j.aCol) ? portPos(j.aTable, j.aCol) : headPos(j.aTable);
      const pb = visible(j.bTable, j.bCol) ? portPos(j.bTable, j.bCol) : headPos(j.bTable);
      const midx = (pa.x + pb.x) / 2;
      list.push({
        d: `M ${pa.x} ${pa.y} C ${midx} ${pa.y}, ${midx} ${pb.y}, ${pb.x} ${pb.y}`,
        type: j.type,
        tx: midx,
        ty: (pa.y + pb.y) / 2 - 4,
        pa,
        pb,
      });
    });
    setWires(list);
  }, [joins, placed, positions, sources, layoutTick, portPos, headPos, visible]);

  useEffect(() => {
    const onResize = () => bump();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [bump]);

  // ----- SQL (re)generation on structural change -----
  const genSql = useCallback(
    () => fullSQL({ placed, joins, windows, ctes, where: whereStr }),
    [placed, joins, windows, ctes, whereStr],
  );
  useEffect(() => {
    setSql(genSql() || PLACEHOLDER);
    setEdited(false);
  }, [genSql]);

  const onRegenerate = useCallback(() => {
    setSql(genSql() || PLACEHOLDER);
    setEdited(false);
  }, [genSql]);

  // Surface the current SQL to an embedding parent (e.g. the modal).
  useEffect(() => {
    onSqlChange?.(sql);
  }, [sql, onSqlChange]);

  // ----- derived: columns participating in joins (for green ports) -----
  const joinColMap = useMemo(() => {
    const m: Record<string, Set<string>> = {};
    joins.forEach((j) => {
      (m[j.aTable] = m[j.aTable] || new Set()).add(j.aCol);
      (m[j.bTable] = m[j.bTable] || new Set()).add(j.bCol);
    });
    return m;
  }, [joins]);

  // ----- node add / remove / drag -----
  const closeDialogs = useCallback(() => {
    setJoinDialog(null);
    setWinDialog(null);
    setCteDialog(null);
  }, []);

  const addNode = useCallback(
    (t: string, x: number, y: number) => {
      const d = sources[t];
      if (!d || placed[t]) return;
      const cw = canvasRef.current?.clientWidth ?? 2600;
      const ch = canvasRef.current?.clientHeight ?? 1800;
      const nx = Math.max(8, Math.min(x, cw - 215));
      const ny = Math.max(8, Math.min(y, ch - 90));
      setPositions((p) => ({ ...p, [t]: { x: nx, y: ny } }));
      setPlaced((pl) => ({
        ...pl,
        [t]: { outCols: [], collapsed: false, isCte: !!d.isCte, isAdhoc: !!d.isAdhoc },
      }));
    },
    [sources, placed],
  );

  // Suggest a join between a newly dropped table and the tables already on the
  // canvas, using the learned catalog. Only suggests when both columns actually
  // exist on their tables, and never for ad-hoc/CTE sources.
  const maybeSuggest = useCallback(
    (newKey: string, existingKeys: string[], pos: Point) => {
      const cat = catalogRef.current;
      if (!cat || sources[newKey]?.isCte || sources[newKey]?.isAdhoc) return;
      const colSet = (k: string) =>
        new Set((sources[k]?.cols ?? []).map((c) => c[0].toLowerCase()));
      const realCol = (k: string, col: string) =>
        sources[k]?.cols.find((c) => c[0].toLowerCase() === col.toLowerCase())?.[0] ?? col;

      const newCols = colSet(newKey);
      for (const exKey of existingKeys) {
        if (sources[exKey]?.isCte || sources[exKey]?.isAdhoc) continue;
        const exCols = colSet(exKey);
        // suggestJoins orients the edge so leftTable === newKey.
        for (const e of suggestJoins(cat, newKey, exKey)) {
          if (newCols.has(e.leftColumn.toLowerCase()) && exCols.has(e.rightColumn.toLowerCase())) {
            setSuggestion({
              aTable: newKey,
              aCol: realCol(newKey, e.leftColumn),
              bTable: exKey,
              bCol: realCol(exKey, e.rightColumn),
              type: e.joinType,
              occurrences: e.occurrences,
              pos,
            });
            return;
          }
        }
      }
    },
    [sources],
  );

  const applySuggestion = useCallback(() => {
    setSuggestion((s) => {
      if (s) {
        setJoins((js) =>
          js.some(
            (j) =>
              j.aTable === s.aTable &&
              j.aCol === s.aCol &&
              j.bTable === s.bTable &&
              j.bCol === s.bCol,
          )
            ? js
            : [...js, { aTable: s.aTable, aCol: s.aCol, bTable: s.bTable, bCol: s.bCol, type: s.type }],
        );
      }
      return null;
    });
  }, []);

  const removeNode = useCallback((t: string) => {
    setPlaced((pl) => {
      const next = { ...pl };
      delete next[t];
      return next;
    });
    setPositions((p) => {
      const next = { ...p };
      delete next[t];
      return next;
    });
    setJoins((js) => js.filter((j) => j.aTable !== t && j.bTable !== t));
    setWindows((ws) => ws.filter((w) => w.host !== t));
    nodeElRefs.current.delete(t);
  }, []);

  const startNodeDrag = useCallback(
    (t: string, e: React.MouseEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest(".x") || target.closest(".mini")) return;
      const sx = e.clientX;
      const sy = e.clientY;
      const start = positions[t] ?? { x: 0, y: 0 };
      const move = (ev: MouseEvent) => {
        setPositions((p) => ({
          ...p,
          [t]: { x: Math.max(0, start.x + ev.clientX - sx), y: Math.max(0, start.y + ev.clientY - sy) },
        }));
      };
      const up = () => {
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
    },
    [positions],
  );

  // ----- column output toggles -----
  const toggleCol = useCallback((t: string, c: string) => {
    setPlaced((pl) => {
      const node = pl[t];
      if (!node) return pl;
      const has = node.outCols.includes(c);
      const outCols = has ? node.outCols.filter((x) => x !== c) : [...node.outCols, c];
      return { ...pl, [t]: { ...node, outCols } };
    });
  }, []);

  const selectAll = useCallback(
    (t: string) => {
      const d = sources[t];
      if (!d) return;
      setPlaced((pl) => {
        const node = pl[t];
        if (!node) return pl;
        const outCols = [...node.outCols];
        d.cols.forEach(([c]) => {
          if (!outCols.includes(c)) outCols.push(c);
        });
        return { ...pl, [t]: { ...node, outCols } };
      });
    },
    [sources],
  );

  const selectNone = useCallback((t: string) => {
    setPlaced((pl) => {
      const node = pl[t];
      if (!node) return pl;
      // keep window columns (they aren't real columns), drop the rest
      const outCols = node.outCols.filter((c) => c.startsWith("__win__"));
      return { ...pl, [t]: { ...node, outCols } };
    });
  }, []);

  const toggleCollapse = useCallback((t: string) => {
    setPlaced((pl) => {
      const node = pl[t];
      if (!node) return pl;
      return { ...pl, [t]: { ...node, collapsed: !node.collapsed } };
    });
    bump();
  }, [bump]);

  // ----- linking (drag a port to another column) -----
  const openJoinDialog = useCallback(
    (a: { table: string; col: string }, b: { table: string; col: string }) => {
      closeDialogs();
      const p = portPos(b.table, b.col);
      setJoinDialog({ a, b, pos: { x: p.x + 10, y: p.y } });
    },
    [closeDialogs, portPos],
  );

  const startLink = useCallback(
    (t: string, c: string, e: React.MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
      linkFromRef.current = { table: t, col: c };
      const from = portPos(t, c);
      setLinkDrag({ table: t, col: c, sx: from.x, sy: from.y, x: from.x, y: from.y });
      const move = (ev: MouseEvent) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const r = canvas.getBoundingClientRect();
        setLinkDrag((d) => (d ? { ...d, x: ev.clientX - r.left, y: ev.clientY - r.top } : d));
      };
      const up = () => {
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
        setTimeout(() => {
          if (linkFromRef.current) {
            linkFromRef.current = null;
            setLinkDrag(null);
          }
        }, 0);
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
    },
    [portPos],
  );

  const finishLink = useCallback(
    (t: string, c: string) => {
      const from = linkFromRef.current;
      if (!from || from.table === t) return;
      linkFromRef.current = null;
      setLinkDrag(null);
      openJoinDialog(from, { table: t, col: c });
    },
    [openJoinDialog],
  );

  const chooseJoin = useCallback(
    (type: JoinType) => {
      if (!joinDialog) return;
      const { a, b } = joinDialog;
      setJoins((js) => [...js, { aTable: a.table, aCol: a.col, bTable: b.table, bCol: b.col, type }]);
      setJoinDialog(null);
    },
    [joinDialog],
  );

  // ----- window function -----
  const allPlacedCols = useMemo(() => {
    const arr: string[] = [];
    Object.keys(placed).forEach((t) => sources[t]?.cols.forEach(([c]) => arr.push(t + "." + c)));
    return arr;
  }, [placed, sources]);

  const onWindow = useCallback(() => {
    if (!Object.keys(placed).length) {
      alert("Add a table first.");
      return;
    }
    closeDialogs();
    const vp = vpRef.current;
    setWinDialog({ x: (vp?.scrollLeft ?? 0) + 40, y: (vp?.scrollTop ?? 0) + 40 });
  }, [placed, closeDialogs]);

  const applyWindow = useCallback(
    (expr: string, alias: string) => {
      const host = Object.keys(placed)[0];
      if (!host) return;
      const key = "__win__" + alias;
      setWindows((ws) => [...ws, { host, alias, expr }]);
      setPlaced((pl) => {
        const node = pl[host];
        if (!node || node.outCols.includes(key)) return pl;
        return { ...pl, [host]: { ...node, outCols: [...node.outCols, key] } };
      });
      setWinDialog(null);
    },
    [placed],
  );

  // ----- CTE -----
  const onCte = useCallback(() => {
    if (!Object.keys(placed).length) {
      alert("Build a query first.");
      return;
    }
    closeDialogs();
    const vp = vpRef.current;
    setCteDialog({ x: (vp?.scrollLeft ?? 0) + 40, y: (vp?.scrollTop ?? 0) + 40 });
  }, [placed, closeDialogs]);

  const applyCte = useCallback(
    (name: string) => {
      const outCols: [string, string][] = [];
      Object.keys(placed).forEach((t) =>
        placed[t].outCols.forEach((c) => {
          outCols.push([
            c.startsWith("__win__")
              ? windows.find((w) => "__win__" + w.alias === c)?.alias || "win"
              : c,
            "",
          ]);
        }),
      );
      setCtes((cs) => ({
        ...cs,
        [name]: {
          cat: "CTE",
          isCte: true,
          cols: outCols.length ? outCols : [["*", ""]],
          body: selectSQL({ placed, joins, windows, ctes, where: whereStr }),
        },
      }));
      setCteDialog(null);
    },
    [placed, joins, windows, ctes, whereStr],
  );

  // ----- schema loading / reset -----
  const applySchemaRows = useCallback((rows: SchemaRow[]) => {
    const built = buildSchemaFromRows(rows);
    setSchema(built.schema);
    setCatColors(built.catColors);
    setCtes({});
    setAdhoc({});
    setPlaced({});
    setPositions({});
    setJoins([]);
    setWindows([]);
    setWhere(newGroup("root"));
    setOpenCats({});
    setRevealedCats(new Set());
    nodeElRefs.current.clear();
    colElRefs.current.clear();
    const tables = Object.keys(built.schema).length;
    const cats = new Set(Object.values(built.schema).map((d) => d.cat)).size;
    return { tables, cats };
  }, []);

  const onLoadSchemaRows = useCallback(
    (rows: SchemaRow[]) => {
      const info = applySchemaRows(rows);
      setSchemaOpen(false);
      alert(`Loaded ${info.tables} tables across ${info.cats} categories.`);
    },
    [applySchemaRows],
  );

  const onFetchServer = useCallback(
    async (base: string, tenant: string, db: string) => {
      const url =
        base +
        (base.includes("?") ? "&" : "?") +
        "tenant=" +
        encodeURIComponent(tenant) +
        "&dbtype=" +
        encodeURIComponent(db);
      const res = await fetch(url);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const rows = await res.json();
      if (rows && rows.error) throw new Error(rows.error);
      if (!Array.isArray(rows) || !rows.length) throw new Error("empty result");
      const info = applySchemaRows(rows);
      setServerOpen(false);
      alert(`Loaded ${info.tables} tables across ${info.cats} categories for ${tenant}.`);
      return "";
    },
    [applySchemaRows],
  );

  const onClear = useCallback(() => {
    setPlaced({});
    setPositions({});
    setJoins([]);
    setWindows([]);
    setCtes({});
    setWhere(newGroup("root"));
    nodeElRefs.current.clear();
    colElRefs.current.clear();
  }, []);

  // ----- paste -> rebuild canvas -----
  const pasteBuild = useCallback(
    (sqlText: string) => {
      const r = parseSQL(sqlText);
      if (!r) {
        alert("Couldn't find a FROM clause.");
        return;
      }
      const newAdhoc: Record<string, TableDef> = {};
      const all = [...new Set(r.tables)];
      all.forEach((t) => {
        if (!schema[t] && !ctes[t]) {
          const cols = (r.colsByTable[t] || []).map(
            (c) => [c, /Id$/.test(c) ? "pk-ish" : ""] as [string, string],
          );
          newAdhoc[t] = {
            cat: "From query",
            isAdhoc: true,
            cols: cols.length ? cols : [["(no columns found)", ""]],
          };
        }
      });

      const lookup: Record<string, TableDef> = { ...schema, ...ctes, ...newAdhoc };
      const newPlaced: Record<string, PlacedNode> = {};
      const newPositions: Record<string, Point> = {};
      all.forEach((t, i) => {
        if (!lookup[t]) return;
        newPositions[t] = { x: 40 + (i % 3) * 250, y: 40 + Math.floor(i / 3) * 240 };
        newPlaced[t] = {
          outCols: [],
          collapsed: false,
          isCte: !!lookup[t].isCte,
          isAdhoc: !!lookup[t].isAdhoc,
        };
      });

      const newJoins: Join[] = [];
      r.joins.forEach((j) => {
        if (newPlaced[j.aTable] && newPlaced[j.bTable]) newJoins.push(j);
      });

      r.selects.forEach((ref) => {
        const [t, col] = ref.split(".");
        if (newPlaced[t] && lookup[t].cols.some(([c]) => c === col) && !newPlaced[t].outCols.includes(col)) {
          newPlaced[t].outCols.push(col);
        }
      });

      nodeElRefs.current.clear();
      colElRefs.current.clear();
      setAdhoc(newAdhoc);
      setPlaced(newPlaced);
      setPositions(newPositions);
      setJoins(newJoins);
      setWindows([]);
      setWhere(newGroup("root"));
    },
    [schema, ctes],
  );

  // ----- auto-load schema from the API on startup -----
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const q =
          "dbtype=" +
          encodeURIComponent(initialDbType || "CORE") +
          (initialTenant ? "&tenant=" + encodeURIComponent(initialTenant) : "");
        const res = await fetch("/api/schema?" + q);
        if (!res.ok) throw new Error("HTTP " + res.status);
        const rows = await res.json();
        if (rows && rows.error) throw new Error(rows.error);
        if (!cancelled && Array.isArray(rows) && rows.length) applySchemaRows(rows);
      } catch (err) {
        console.warn("Auto-load failed:", (err as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applySchemaRows, initialDbType, initialTenant]);

  // ----- sidebar handlers -----
  const onToggleCat = useCallback((cat: string) => {
    setOpenCats((o) => ({ ...o, [cat]: !(cat in o ? o[cat] : !!listFilter) }));
  }, [listFilter]);
  const onRevealCat = useCallback((cat: string) => {
    setRevealedCats((s) => new Set(s).add(cat));
    setOpenCats((o) => ({ ...o, [cat]: true }));
  }, []);
  const onHideCat = useCallback((cat: string) => {
    setRevealedCats((s) => {
      const next = new Set(s);
      next.delete(cat);
      return next;
    });
  }, []);
  const onDragStartItem = useCallback((table: string, e: React.DragEvent) => {
    e.dataTransfer.setData("text/plain", table);
  }, []);

  const placedTables = Object.keys(placed);
  const hasNodes = placedTables.length > 0;

  return (
    <div className="qb-app" data-qb-theme={theme}>
      <Header
        theme={theme}
        onToggleTheme={toggleTheme}
        joinCount={joins.length}
        onWindow={onWindow}
        onCte={onCte}
        onPaste={() => setPasteOpen(true)}
        onLoadSchema={() => setSchemaOpen(true)}
        onLoadServer={() => setServerOpen(true)}
        onClear={onClear}
      />

      <Sidebar
        schema={schema}
        ctes={ctes}
        catColors={catColors}
        placed={placed}
        listFilter={listFilter}
        openCats={openCats}
        revealedCats={revealedCats}
        onFilterChange={setListFilter}
        onToggleCat={onToggleCat}
        onRevealCat={onRevealCat}
        onHideCat={onHideCat}
        onDragStartItem={onDragStartItem}
      />

      <div
        className="canvas-vp"
        ref={vpRef}
        onScroll={bump}
      >
        <main
          className="canvas"
          ref={canvasRef}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const t = e.dataTransfer.getData("text/plain");
            if (!t || placed[t]) return;
            const r = canvasRef.current!.getBoundingClientRect();
            const nx = e.clientX - r.left - 100;
            const ny = e.clientY - r.top - 20;
            const existing = Object.keys(placed);
            addNode(t, nx, ny);
            if (existing.length > 0) {
              maybeSuggest(t, existing, { x: Math.max(8, nx), y: Math.max(8, ny - 44) });
            }
          }}
        >
          <svg className="wires">
            {wires.map((w, i) => (
              <g key={i}>
                <path d={w.d} stroke="var(--good)" strokeWidth={2.5} fill="none" />
                <text
                  x={w.tx}
                  y={w.ty}
                  fill="var(--good)"
                  fontSize={9}
                  textAnchor="middle"
                  fontFamily="monospace"
                >
                  {w.type}
                </text>
                <circle cx={w.pa.x} cy={w.pa.y} r={3.5} fill="var(--good)" />
                <circle cx={w.pb.x} cy={w.pb.y} r={3.5} fill="var(--good)" />
              </g>
            ))}
            {linkDrag && (
              <path
                d={`M ${linkDrag.sx} ${linkDrag.sy} L ${linkDrag.x} ${linkDrag.y}`}
                stroke="var(--good)"
                strokeWidth={2}
                strokeDasharray="5 4"
                fill="none"
              />
            )}
          </svg>

          {placedTables.map((t) => {
            const def = sources[t];
            if (!def) return null;
            return (
              <TableNode
                key={t}
                table={t}
                def={def}
                pos={positions[t] ?? { x: 0, y: 0 }}
                node={placed[t]}
                color={colorOf(def, catColors)}
                joinCols={joinColMap[t] ?? EMPTY_COLS}
                registerNodeEl={registerNodeEl}
                registerColEl={registerColEl}
                onHeadMouseDown={startNodeDrag}
                onRemove={removeNode}
                onToggleCollapse={toggleCollapse}
                onToggleCol={toggleCol}
                onSelectAll={selectAll}
                onSelectNone={selectNone}
                onPortMouseDown={startLink}
                onColMouseUp={finishLink}
              />
            );
          })}

          {joinDialog && (
            <JoinDialog
              label={`${joinDialog.a.table}.${joinDialog.a.col} = ${joinDialog.b.table}.${joinDialog.b.col}`}
              pos={joinDialog.pos}
              onChoose={chooseJoin}
              onCancel={closeDialogs}
            />
          )}
          {suggestion && placed[suggestion.aTable] && placed[suggestion.bTable] && (
            <div
              className="rel-suggest"
              style={{
                position: "absolute",
                left: suggestion.pos.x,
                top: suggestion.pos.y,
                zIndex: 40,
                display: "flex",
                alignItems: "center",
                gap: 10,
                maxWidth: 420,
                padding: "8px 10px 8px 12px",
                borderRadius: 10,
                background: "var(--panel, #111823)",
                border: "1px solid var(--good, #2ea043)",
                boxShadow: "0 6px 20px rgba(0,0,0,.45)",
                fontSize: 12.5,
                color: "var(--text, #e6edf3)",
              }}
            >
              <span>💡</span>
              <span style={{ lineHeight: 1.35 }}>
                Suggested join:{" "}
                <b style={{ fontFamily: "ui-monospace,monospace" }}>
                  {suggestion.aTable}.{suggestion.aCol} = {suggestion.bTable}.{suggestion.bCol}
                </b>
                {suggestion.occurrences > 0 && (
                  <span style={{ opacity: 0.6 }}> · seen {suggestion.occurrences}×</span>
                )}
              </span>
              <button
                onClick={applySuggestion}
                style={{
                  padding: "5px 12px",
                  borderRadius: 7,
                  border: "1px solid var(--good, #2ea043)",
                  background: "var(--good, #2ea043)",
                  color: "#fff",
                  fontWeight: 600,
                  fontSize: 12,
                }}
              >
                Apply
              </button>
              <button
                onClick={() => setSuggestion(null)}
                aria-label="Dismiss"
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 6,
                  border: "1px solid var(--line, #1f2630)",
                  background: "transparent",
                  color: "var(--muted, #8b949e)",
                  fontSize: 13,
                }}
              >
                ✕
              </button>
            </div>
          )}
          {winDialog && (
            <WindowDialog
              allCols={allPlacedCols}
              pos={winDialog}
              onApply={applyWindow}
              onCancel={closeDialogs}
            />
          )}
          {cteDialog && (
            <CteDialog pos={cteDialog} onApply={applyCte} onCancel={closeDialogs} />
          )}
        </main>

        {!hasNodes && <div className="hint">Drag a table here to start.</div>}
      </div>

      <ConditionPanel
        root={where}
        columns={allPlacedCols}
        collapsed={!condOpen}
        onToggleCollapsed={() => setCondOpen((o) => !o)}
        onChange={setWhere}
      />

      <SqlPane
        sql={sql}
        edited={edited}
        onChange={(v) => {
          setSql(v);
          setEdited(true);
        }}
        onRegenerate={onRegenerate}
      />

      {pasteOpen && (
        <PasteOverlay
          onParse={(s) => {
            pasteBuild(s);
            setPasteOpen(false);
          }}
          onCancel={() => setPasteOpen(false)}
        />
      )}
      {schemaOpen && (
        <SchemaOverlay onLoad={onLoadSchemaRows} onCancel={() => setSchemaOpen(false)} />
      )}
      {serverOpen && (
        <ServerOverlay onFetch={onFetchServer} onCancel={() => setServerOpen(false)} />
      )}
    </div>
  );
}
