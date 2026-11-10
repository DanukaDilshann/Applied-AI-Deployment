# SQL Query Builder — Next.js

A Next.js (App Router + TypeScript) port of the single-file `query-builder-final.html`
visual SQL query builder: drag tables onto a canvas, draw joins between columns,
add window functions, save queries as CTEs, paste SQL to rebuild the canvas, and
load schemas from JSON or an API.

## Run

```bash
npm install
npm run dev
```

Open http://localhost:3000.

## Project layout

- `app/page.tsx` — renders the `QueryBuilder` client component.
- `app/api/schema/route.ts` — the `/api/schema` endpoint. Serves the built-in
  **sample** schema so the app runs standalone. See below to wire the real DB.
- `components/QueryBuilder.tsx` — the orchestrator: all canvas state, drag/link
  interactions, and SVG wire rendering.
- `components/Sidebar.tsx`, `TableNode.tsx`, `SqlPane.tsx`, `Header.tsx`,
  `dialogs.tsx` — presentational pieces.
- `components/ConditionPanel.tsx` — the collapsible **WHERE** builder below the
  canvas (recursive nested AND/OR groups + rules).
- `lib/` — framework-free logic:
  - `schema.ts` — category/color derivation, `buildSchemaFromRows`.
  - `sql.ts` — `selectSQL` / `fullSQL` generators (accept a `where` body).
  - `parse.ts` — `parseSQL` (paste → tables/joins/columns).
  - `conditions.ts` — the WHERE condition tree: types helpers + `whereSQL`.
  - `db.ts` — server-only live schema reader (Azure SQL via `mssql`).
  - `sampleSchema.ts` — the sample MI_ tables and sample query.
  - `types.ts` — shared types.

## Conditions (WHERE)

The panel under the canvas builds a **nested condition tree**: AND/OR groups can
contain rules or more groups (→ parentheses, any depth). Each rule is
`column · operator · value`, where the value type is literal (`abc`), number
(`123`), another column (`col`), or a parameter (`@`). Operators include
`= <> > >= < <= LIKE "NOT LIKE" IN "NOT IN" BETWEEN "IS NULL" "IS NOT NULL"`.
The generated `WHERE` is folded into the live SQL (and into a CTE body when you
Save as CTE). String literals are quoted and escaped automatically.

## Wiring the real schema (optional)

The original tool read the schema from a Python runner
(`run_query_builder.py` → `/api/schema?tenant=…&dbtype=CORE`). Two options:

1. **Re-implement in the route handler** — replace the body of
   `app/api/schema/route.ts` with a query against your SQL Server catalog
   (the `sys.*` query from `run_query_builder.py`), returning rows shaped
   `{ table, category, column, pk }`.
2. **Proxy to the Python runner** — have the route `fetch` from the running
   Python server (e.g. `http://localhost:8000/api/schema` + the query string)
   and return its JSON.

The "🖧 Load from server" dialog and the startup auto-load both call `/api/schema`,
so either option works without touching the UI.
