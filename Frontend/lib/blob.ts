import crypto from "crypto";
import {
  BlobServiceClient,
  BlobSASPermissions,
  StorageSharedKeyCredential,
  generateBlobSASQueryParameters,
} from "@azure/storage-blob";

// Server-side only. Uploads Excel bytes to Azure Blob Storage and hands back
// a short-lived, read-only SAS URL that the Azure Function can hand straight
// to downloadBlob.GetExcel(url) (which calls BlobClient.from_blob_url(url,
// credential=None) — i.e. it expects the SAS token to already be in the URL).

const ACCOUNT_NAME = process.env.AZURE_STORAGE_ACCOUNT_NAME || "";
const ACCOUNT_KEY = process.env.AZURE_STORAGE_ACCOUNT_KEY || "";
const CONTAINER_NAME = process.env.AZURE_STORAGE_CONTAINER_NAME || "";
const SAS_TTL_MINUTES = Number(process.env.AZURE_STORAGE_SAS_TTL_MINUTES) || 60;

let credential: StorageSharedKeyCredential | null = null;
let serviceClient: BlobServiceClient | null = null;

function getCredential(): StorageSharedKeyCredential {
  if (!ACCOUNT_NAME || !ACCOUNT_KEY) {
    throw new Error(
      "Blob storage is not configured. Set AZURE_STORAGE_ACCOUNT_NAME and " +
        "AZURE_STORAGE_ACCOUNT_KEY in frontend/.env.local."
    );
  }
  if (!credential) {
    credential = new StorageSharedKeyCredential(ACCOUNT_NAME, ACCOUNT_KEY);
  }
  return credential;
}

function getServiceClient(): BlobServiceClient {
  if (!serviceClient) {
    serviceClient = new BlobServiceClient(
      `https://${ACCOUNT_NAME}.blob.core.windows.net`,
      getCredential()
    );
  }
  return serviceClient;
}

/**
 * Uploads the given Excel bytes to the configured container and returns a
 * SAS URL good for AZURE_STORAGE_SAS_TTL_MINUTES (default 60), read-only.
 */
export async function uploadExcelToBlob(
  fileBytes: Buffer,
  fileName: string
): Promise<string> {
  if (!CONTAINER_NAME) {
    throw new Error(
      "Blob storage is not configured. Set AZURE_STORAGE_CONTAINER_NAME in " +
        "frontend/.env.local."
    );
  }

  const cred = getCredential();
  const containerClient = getServiceClient().getContainerClient(CONTAINER_NAME);
  await containerClient.createIfNotExists();

  const safeName = (fileName || "workbook.xlsx").replace(/[^\w.\-]+/g, "_");
  // Meaningful blob name: "<name>_<YYYYMMDD_HHMMSS>_<shortid>.<ext>" — the
  // friendly name up front so it reads clearly in Storage Explorer, a timestamp
  // for chronology, and a short id so concurrent uploads never collide.
  const dot = safeName.lastIndexOf(".");
  const root = dot > 0 ? safeName.slice(0, dot) : safeName;
  const extPart = dot > 0 ? safeName.slice(dot) : "";
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const shortId = crypto.randomUUID().slice(0, 8);
  const blobName = `${root}_${stamp}_${shortId}${extPart}`;
  const blockBlobClient = containerClient.getBlockBlobClient(blobName);

  // Content-type is metadata only — the backend dispatches on the filename
  // extension — but label the blob honestly so PDFs aren't tagged as Excel.
  const ext = safeName.includes(".")
    ? safeName.slice(safeName.lastIndexOf(".") + 1).toLowerCase()
    : "";
  const contentType =
    ext === "pdf"
      ? "application/pdf"
      : ext === "csv" || ext === "tsv"
      ? "text/plain"
      : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

  await blockBlobClient.uploadData(fileBytes, {
    blobHTTPHeaders: { blobContentType: contentType },
  });

  const expiresOn = new Date(Date.now() + SAS_TTL_MINUTES * 60 * 1000);
  const sas = generateBlobSASQueryParameters(
    {
      containerName: CONTAINER_NAME,
      blobName,
      permissions: BlobSASPermissions.parse("r"),
      expiresOn,
    },
    cred
  ).toString();

  return `${blockBlobClient.url}?${sas}`;
}
