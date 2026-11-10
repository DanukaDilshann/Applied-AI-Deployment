import { notFound } from "next/navigation";
import { isDeveloper } from "../../../lib/devAccess";
import { readCatalog } from "../../../lib/querybuilder/relationshipsStore";
import RelationshipsAdmin from "./RelationshipsAdmin";

// Developer-only tooling; never statically cached.
export const dynamic = "force-dynamic";

/**
 * Hidden developer page for teaching the Query Builder table relationships.
 *
 * It is not linked anywhere in the app. Non-developers get a 404 (so its very
 * existence stays hidden), and end users never reach it. Developers paste or
 * upload the team's existing SQL; the join patterns in that text become the
 * suggestions users see on the canvas. No database is touched.
 */
export default async function RelationshipsDevPage() {
  if (!(await isDeveloper())) notFound();
  const catalog = readCatalog();
  return <RelationshipsAdmin initialCatalog={catalog} />;
}
