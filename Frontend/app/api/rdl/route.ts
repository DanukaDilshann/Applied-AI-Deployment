import { NextRequest, NextResponse } from "next/server";
import { uploadExcelToBlob } from "../../../lib/blob";
import { getIdentity } from "../../../lib/identity";

// Server-side proxy to the Python Azure Function.
// The browser calls /api/rdl; this handler forwards to AZURE_FUNCTION_URL,
// attaching the function key server-side so it never reaches the client.
// This also sidesteps CORS entirely.
//
// It also upgrades the upload: the browser still just sends the Excel file
// as base64 (UserInput.ExcelBase64), but before forwarding, this handler
// uploads those bytes to Azure Blob Storage and replaces ExcelBase64 with
// UserInput.ExcelPath (a short-lived SAS URL). The Function's existing
// downloadBlob.GetExcel(url) path then reads the file from Blob Storage
// instead of the request body. Storage credentials stay on the server.

const FUNCTION_URL =
  process.env.AZURE_FUNCTION_URL ||
 //"http://localhost:7071/api/http_trigger";
  "https://mi-func-report-tool-eyavfjh8guencmfj.southeastasia-01.azurewebsites.net/api/http_trigger";
const FUNCTION_KEY = process.env.AZURE_FUNCTION_KEY || "";

type UserInput = {
  ExcelBase64?: string;
  excelBase64?: string;
  FileName?: string;
  ExcelPath?: string;
  [key: string]: unknown;
};

export async function POST(req: NextRequest) {
  // Identity comes from the logged-in MiHCM session, never from the browser
  // body — so a client cannot spoof UserId/TenantCode. In local dev with
  // DEV_AUTH_BYPASS=true, this falls back to a default tenant/user.
  const identity = await getIdentity();
  if (!identity) {
    return NextResponse.json(
      { ok: false, error: "Not authenticated" },
      { status: 401 }
    );
  }

  let body: { UserInput?: UserInput; [key: string]: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON sent to /api/rdl" },
      { status: 400 }
    );
  }

  // Overwrite identity fields with the authoritative values from the token.
  body.UserId = identity.employeeCode;
  body.TenantCode = identity.tenantCode;

  const userInput = body?.UserInput;
  const excelBase64 = userInput?.ExcelBase64 || userInput?.excelBase64;
  if (userInput && typeof excelBase64 === "string" && excelBase64.length > 0) {
    try {
      const raw =
        excelBase64.includes(",") &&
        excelBase64.trim().toLowerCase().startsWith("data:")
          ? excelBase64.split(",", 2)[1]
          : excelBase64;
      const fileBytes = Buffer.from(raw, "base64");
      const blobUrl = await uploadExcelToBlob(
        fileBytes,
        userInput.FileName || "workbook.xlsx"
      );

      delete userInput.ExcelBase64;
      delete userInput.excelBase64;
      userInput.ExcelPath = blobUrl;
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          error: "Failed to upload Excel file to Blob Storage",
          details: err instanceof Error ? err.message : String(err),
        },
        { status: 502 }
      );
    }
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  // Pass the MiHCM access token so the backend can validate it (Bearer).
  // (Absent in dev-bypass mode.)
  if (identity.accessToken) {
    headers["Authorization"] = `Bearer ${identity.accessToken}`;
  }
  if (FUNCTION_KEY) headers["x-functions-key"] = FUNCTION_KEY;

  try {
    const upstream = await fetch(FUNCTION_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      // large Excel base64 payloads can take a while
      cache: "no-store",
    });

    const text = await upstream.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      // Include the HTTP status + a body snippet so failures are diagnosable
      // (e.g. a 301/404 from hitting the function over http:// instead of https).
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
        hint: `Is the function running at ${FUNCTION_URL}? Set AZURE_FUNCTION_URL in .env.local.`,
      },
      { status: 502 }
    );
  }
}
