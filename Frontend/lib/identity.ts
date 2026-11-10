import { auth } from "../auth";

/**
 * Resolves the current user's identity for the server-side API routes.
 *
 * Normally this comes from the logged-in MiHCM session. For LOCAL development
 * before the OIDC client secret / redirect URI are set up, you can set
 * DEV_AUTH_BYPASS=true in .env.local to skip login and fall back to a default
 * tenant/user (the old hardcoded behaviour). The bypass is ignored in
 * production builds, so it can never accidentally disable auth when deployed.
 */

export const DEV_AUTH_BYPASS =
  process.env.DEV_AUTH_BYPASS === "true" &&
  process.env.NODE_ENV !== "production";

export type Identity = {
  accessToken?: string;
  tenantCode?: string;
  employeeCode?: string;
  dev: boolean;
};

export async function getIdentity(): Promise<Identity | null> {
  if (DEV_AUTH_BYPASS) {
    return {
      tenantCode: process.env.DEV_TENANT_CODE || "QA",
      employeeCode: process.env.DEV_USER_ID || "1",
      dev: true,
    };
  }

  const session = await auth();
  if (!session?.accessToken) return null;

  return {
    accessToken: session.accessToken,
    tenantCode: session.tenantCode,
    employeeCode: session.employeeCode,
    dev: false,
  };
}
