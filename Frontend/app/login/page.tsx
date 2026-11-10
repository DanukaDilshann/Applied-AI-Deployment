"use client";

import { useEffect } from "react";
import { signIn } from "next-auth/react";

/**
 * Login landing page. Unauthenticated users are sent here by middleware, and
 * this immediately bounces them to the MiHCM IdentityServer. The button is a
 * fallback in case the auto-redirect is blocked.
 */
export default function LoginPage() {
  useEffect(() => {
    // Auto-start the OIDC flow; after login MiHCM returns the user to "/".
    signIn("mihcm", { callbackUrl: "/" });
  }, []);

  return (
    <main
      style={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        fontFamily: "system-ui, sans-serif",
        background: "#0d1117",
        color: "#e6edf3",
      }}
    >
      <div style={{ textAlign: "center" }}>
        <p style={{ marginBottom: 16, color: "#8b949e" }}>
          Redirecting you to MiHCM sign-in&hellip;
        </p>
        <button
          onClick={() => signIn("mihcm", { callbackUrl: "/" })}
          style={{
            background: "#3ad29f",
            color: "#06281e",
            border: "none",
            borderRadius: 8,
            padding: "10px 20px",
            fontSize: 14,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          Sign in with MiHCM
        </button>
      </div>
    </main>
  );
}
