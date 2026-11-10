// Auth.js v5 route handlers. This creates all the OIDC endpoints the flow
// needs, including the callback at /api/auth/callback/mihcm that MiHCM's
// IdentityServer redirects back to.
import { handlers } from "../../../../auth";

export const { GET, POST } = handlers;
