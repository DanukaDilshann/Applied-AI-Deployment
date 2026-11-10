import NextAuth from "next-auth";
import { decodeJwt } from "jose";

/**
 * Auth.js v5 (NextAuth) configuration for logging in against the MiHCM
 * IdentityServer using the standard OpenID Connect "Authorization Code" flow.
 *
 * The browser is redirected to login.qa.mihcm.dev, the user signs in there
 * (this app never sees the password), and MiHCM returns a JWT access token.
 * We read `tenant_code` and `employee_code` out of that token and expose them
 * on the session, so the rest of the app no longer needs the hardcoded
 * tenant/user form.
 *
 * Required environment variables (see .env.local.example):
 *   AUTH_SECRET            random string for session encryption
 *   MIHCM_ISSUER           https://login.qa.mihcm.dev
 *   MIHCM_CLIENT_ID        mvcwebapp
 *   MIHCM_CLIENT_SECRET    (ask Chathuranga — kept server-side only)
 */

type MihcmClaims = {
  tenant_code?: string;
  employee_code?: string;
  role?: string;
  email?: string;
  sub?: string;
  exp?: number;
};

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [
    {
      id: "mihcm",
      name: "MiHCM",
      type: "oidc",
      issuer: process.env.MIHCM_ISSUER,
      clientId: process.env.MIHCM_CLIENT_ID,
      clientSecret: process.env.MIHCM_CLIENT_SECRET,
      // Must match the scopes the client is registered for on IdentityServer.
      // `tenant_code` adds the tenant claim; `webapi` lets the access token
      // call the backend API.
      authorization: {
        params: { scope: "openid profile tenant_code webapi" },
      },
      checks: ["pkce", "state"],
    },
  ],
  pages: {
    signIn: "/login",
  },
  callbacks: {
    // Gatekeeper used by middleware.ts: unauthenticated users are redirected
    // to the /login page (which bounces them to MiHCM).
    authorized({ auth }) {
      return !!auth?.user;
    },

    async jwt({ token, account, profile }) {
      // `account` is only present on the very first call, right after login.
      if (account?.access_token) {
        token.accessToken = account.access_token;
        // The claims we care about live inside the access token (exactly the
        // payload you decoded on jwt.io), so read them from there first.
        try {
          const claims = decodeJwt(account.access_token) as MihcmClaims;
          token.tenantCode = claims.tenant_code;
          token.employeeCode = claims.employee_code;
          token.role = claims.role;
          if (claims.exp) token.accessTokenExpires = claims.exp * 1000;
        } catch {
          /* fall back to profile below */
        }
      }

      // Fallback: some IdentityServer setups surface the claims via the
      // id_token / userinfo endpoint (`profile`) instead.
      const p = profile as MihcmClaims | undefined;
      if (p) {
        token.tenantCode ??= p.tenant_code;
        token.employeeCode ??= p.employee_code;
        token.role ??= p.role;
        token.email ??= p.email;
      }

      return token;
    },

    async session({ session, token }) {
      session.accessToken = token.accessToken as string | undefined;
      session.tenantCode = token.tenantCode as string | undefined;
      session.employeeCode = token.employeeCode as string | undefined;
      session.role = token.role as string | undefined;
      return session;
    },
  },
});
