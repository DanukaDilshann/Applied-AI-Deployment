# Join Suggestions — Relationship Trainer

Suggests a `JOIN` when a user drops two related tables in the Query Builder.
Relationships are **learned from your existing SQL text** — the database is never
queried or executed against at any point.

## Two parts

| Part | Who | Where |
|------|-----|-------|
| **Trainer** (upload queries) | Developers only | `/dev/relationships` (hidden, 404 for everyone else) |
| **Suggestion chip** (on drop) | Every user | Query Builder canvas |

```
Developer pastes/uploads SQL  ─▶  /api/relationships/learn
   (parses JOIN ... ON a.x = b.y, no DB)   │  writes lib/querybuilder/relationships.json
                                           ▼
User drops 2 tables  ─▶  /api/relationships  ─▶  "Suggested join: … Apply?"  chip
```

## Using the trainer

1. Sign in as a developer (see access below) and open `/dev/relationships`.
2. Paste SQL, or **Upload .sql files**. Separate multiple queries with `;` or a `GO` line.
3. **Preview** parses without saving; **Learn & Save** writes the catalog.
   - Uploads are **cumulative** (merged). Tick *Replace catalog* to start fresh.
   - The more times a join appears across your queries, the higher its confidence,
     and the higher it ranks as a suggestion.
4. The table shows every learned relationship with its join type, times seen, and confidence.

## Access control (keeping it hidden)

The page and its write API are developer-only via `lib/devAccess.ts`:

- **Local dev:** `DEV_AUTH_BYPASS=true` grants access.
- **Deployed:** set `RELATIONSHIP_ADMIN_ROLES` to the session `role` values allowed,
  e.g. in `.env.local` / hosting env:
  ```bash
  RELATIONSHIP_ADMIN_ROLES=Admin,Developer
  ```
  If unset in production, **nobody** can reach it (404), so it stays hidden by default.

## Production note (read-only filesystems)

On a read-only serverless host, **Learn & Save** can't write the file. The trainer
detects this and tells you to click **Download JSON**; commit the downloaded
`lib/querybuilder/relationships.json` to the repo. Reads always work (the file is
bundled at build time).

## Files

- `lib/querybuilder/relationshipLearner.ts` — the SQL parser + catalog logic (no I/O, no DB)
- `lib/querybuilder/relationshipsStore.ts` — reads/writes `relationships.json`
- `lib/devAccess.ts` — developer gate
- `app/api/relationships/route.ts` — GET catalog (any user)
- `app/api/relationships/learn/route.ts` — POST learn (developer only)
- `app/dev/relationships/` — the hidden trainer page
- `components/querybuilder/QueryBuilder.tsx` — loads the catalog, shows the suggestion chip
