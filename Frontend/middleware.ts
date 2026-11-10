import { NextResponse } from "next/server";
import { auth } from "./auth";
import { DEV_AUTH_BYPASS } from "./lib/identity";

// Protects every page: if the user has no session, the `authorized` callback
// in auth.ts returns false and NextAuth redirects them to /login (which sends
// them to MiHCM). Static files and the auth endpoints are excluded.
//
// When DEV_AUTH_BYPASS=true (local dev only), auth is skipped entirely so you
// can run the app without logging in.
export default DEV_AUTH_BYPASS ? () => NextResponse.next() : auth;

export const config = {
  matcher: [
    // Run on everything except Next internals, the auth API, and static assets.
    "/((?!api/auth|_next/static|_next/image|favicon.ico|.*\\.svg).*)",
  ],
};
