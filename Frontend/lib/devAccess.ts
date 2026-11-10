import { auth } from "../auth";
import { DEV_AUTH_BYPASS } from "./identity";

/**
 * Gate for developer-only tooling (the hidden /dev/* pages and their APIs).
 *
 * A user is a "developer" when:
 *   - DEV_AUTH_BYPASS is on (local development), OR
 *   - their session `role` is listed in RELATIONSHIP_ADMIN_ROLES
 *     (comma-separated, case-insensitive).
 *
 * If RELATIONSHIP_ADMIN_ROLES is unset in production, nobody qualifies — so the
 * tooling is hidden by default until an admin opts specific roles in.
 */

function allowedRoles(): string[] {
  return (process.env.RELATIONSHIP_ADMIN_ROLES || "")
    .split(",")
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
}

export async function isDeveloper(): Promise<boolean> {
  if (DEV_AUTH_BYPASS) return true;
  const session = await auth();
  if (!session?.user) return false;
  const role = String(session.role || "").toLowerCase();
  return !!role && allowedRoles().includes(role);
}
