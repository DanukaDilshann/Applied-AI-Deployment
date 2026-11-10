import fs from "node:fs";
import path from "node:path";
import { EMPTY_CATALOG, type RelationshipCatalog } from "./relationshipLearner";
// Build-time snapshot: guarantees the catalog is bundled and readable even on a
// serverless host that doesn't trace the fs read below. The live file (if
// writable) always wins over this snapshot.
import bundledCatalog from "./relationships.json";

/**
 * Server-side persistence for the learned relationship catalog.
 *
 * The catalog is a plain JSON file checked into the repo at
 * lib/querybuilder/relationships.json. The hidden /dev/relationships page writes
 * it (developer only); the Query Builder reads it to suggest joins. No database
 * is involved at any point — this is just a file.
 *
 * On a read-only host (e.g. a production serverless filesystem) writes are
 * caught and surfaced to the caller, who can fall back to downloading the JSON
 * and committing it to the repo instead.
 */

const CATALOG_PATH = path.join(process.cwd(), "lib", "querybuilder", "relationships.json");

export function getCatalogPath(): string {
  return CATALOG_PATH;
}

export function readCatalog(): RelationshipCatalog {
  try {
    if (fs.existsSync(CATALOG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf8"));
      if (parsed && Array.isArray(parsed.edges)) return parsed as RelationshipCatalog;
    }
  } catch (err) {
    console.warn("readCatalog failed:", (err as Error).message);
  }
  // Fall back to the bundled snapshot, then to empty.
  const snap = bundledCatalog as unknown as RelationshipCatalog;
  return snap && Array.isArray(snap.edges) ? snap : EMPTY_CATALOG;
}

export function writeCatalog(catalog: RelationshipCatalog): void {
  fs.writeFileSync(CATALOG_PATH, JSON.stringify(catalog, null, 2), "utf8");
}
