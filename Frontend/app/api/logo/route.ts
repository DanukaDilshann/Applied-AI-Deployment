import { NextRequest, NextResponse } from "next/server";
import { getIdentity } from "../../../lib/identity";

// Server-side proxy to the Python Azure Function for per-tenant logo storage.
// The browser calls /api/logo; this handler forwards GetLogo / SaveLogo /
// DeleteLogo to AZURE_FUNCTION_URL, attaching the function key server-side and
// the authoritative UserId/TenantCode from the logged-in session (never the
// browser body), so a client can't act on another tenant's logo.

const FUNCTION_URL =
  process.env.AZURE_FUNCTION_URL ||
  "https://mi-func-report-tool-eyavfjh8guencmfj.southeastasia-01.azurewebsites.net/api/http_trigger";
const FUNCTION_KEY = process.env.AZURE_FUNCTION_KEY || "";

async function callFunction(
  inputType: string,
  userInput: Record<string, unknown>
) {
  const identity = await getIdentity();
  if (!identity) {
    return NextResponse.json(
      { ok: false, error: "Not authenticated" },
      { status: 401 }
    );
  }

  const body = {
    InputType: inputType,
    UserId: identity.employeeCode,
    TenantCode: identity.tenantCode,
    UserInput: userInput,
  };

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (identity.accessToken) headers["Authorization"] = `Bearer ${identity.accessToken}`;
  if (FUNCTION_KEY) headers["x-functions-key"] = FUNCTION_KEY;

  try {
    const upstream = await fetch(FUNCTION_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      cache: "no-store",
    });
    const text = await upstream.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      const snippet = text ? text.slice(0, 300) : "(empty body)";
      json = {
        ok: false,
        error: `Function returned non-JSON (HTTP ${upstream.status})`,
        details: snippet,
      };
    }
    return NextResponse.json(json, { status: upstream.status });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: "Could not reach the Azure Function",
        details: err instanceof Error ? err.message : String(err),
      },
      { status: 502 }
    );
  }
}

// GET /api/logo — does the current tenant have a logo? Returns a display URL.
export async function GET() {
  return callFunction("GetLogo", {});
}

// POST /api/logo — upload (overwrite) the tenant's logo.
// Body: { imageBase64: string (data URL or bare base64), contentType?: string }
export async function POST(req: NextRequest) {
  let body: { imageBase64?: string; contentType?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON sent to /api/logo" },
      { status: 400 }
    );
  }
  if (!body.imageBase64) {
    return NextResponse.json(
      { ok: false, error: "imageBase64 is required" },
      { status: 400 }
    );
  }
  return callFunction("SaveLogo", {
    ImageBase64: body.imageBase64,
    ContentType: body.contentType || "",
  });
}

// DELETE /api/logo — remove the tenant's logo.
export async function DELETE() {
  return callFunction("DeleteLogo", {});
}
