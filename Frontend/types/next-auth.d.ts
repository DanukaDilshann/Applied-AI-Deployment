import "next-auth";
import "next-auth/jwt";

// Tell TypeScript about the extra fields we put on the session/token in auth.ts.
declare module "next-auth" {
  interface Session {
    accessToken?: string;
    tenantCode?: string;
    employeeCode?: string;
    role?: string;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    accessToken?: string;
    tenantCode?: string;
    employeeCode?: string;
    role?: string;
    accessTokenExpires?: number;
  }
}
