"""
Per-tenant company-logo storage in Azure Blob.

A tenant uploads one logo in the Report Builder; it is stored at a DETERMINISTIC
blob path keyed by the tenant code (so re-uploading overwrites it, and there is
never more than one logo per tenant). The Report Builder reads it back to:

  * show the current logo in the UI (a short-lived read-only SAS URL), and
  * embed it into the generated RDL / Excel / PDF (the raw bytes).

Only PNG and JPEG are accepted — the three output builders all understand those.
No database is involved; this is just Blob Storage, same account/container the
rest of the app already uses (config.py).
"""

import logging
from datetime import datetime, timedelta

from azure.storage.blob import (
    BlobServiceClient,
    BlobSasPermissions,
    ContentSettings,
    generate_blob_sas,
)

from config import config

# Only formats every output builder (RDL EmbeddedImage, openpyxl, reportlab)
# can render. Maps a MIME type -> the file extension stored on the blob name.
ALLOWED_LOGO_TYPES = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
}


def _safe_tenant(tenant_code) -> str:
    """A filesystem/blob-safe slug for the tenant code."""
    raw = str(tenant_code or "default")
    return "".join(c if (c.isalnum() or c in "._-") else "_" for c in raw) or "default"


def logo_blob_name(tenant_code, ext="png") -> str:
    """Deterministic blob name for a tenant's logo (one per tenant)."""
    return f"tenant_logos/{_safe_tenant(tenant_code)}_logo.{ext}"


def _container_client():
    account_name = config.account_name
    account_key = config.account_key
    container_name = config.container_name
    if not account_name or not account_key or not container_name:
        raise ValueError("Missing Azure Blob environment variables")
    account_url = f"https://{account_name}.blob.core.windows.net"
    client = BlobServiceClient(account_url=account_url, credential=account_key)
    return client.get_container_client(container_name), account_url, account_name, account_key, container_name


def _find_existing_blob_name(container_client, tenant_code):
    """Return the stored blob name for this tenant's logo, trying each allowed
    extension; None if no logo is stored."""
    for ext in ("png", "jpg"):
        name = logo_blob_name(tenant_code, ext)
        try:
            if container_client.get_blob_client(name).exists():
                return name
        except Exception:
            continue
    return None


def save_tenant_logo(tenant_code, image_bytes, content_type) -> dict:
    """
    Store (overwrite) a tenant's logo. Returns {"blobName", "contentType"}.
    Raises ValueError on an unsupported content type.
    """
    ct = (content_type or "").split(";")[0].strip().lower()
    if ct not in ALLOWED_LOGO_TYPES:
        raise ValueError(
            f"Unsupported logo type {content_type!r}; use PNG or JPEG.")
    if not image_bytes:
        raise ValueError("Empty logo image.")

    container_client, *_ = _container_client()

    # Remove any previously stored logo in the OTHER format so a png->jpg swap
    # never leaves two logos behind.
    old = _find_existing_blob_name(container_client, tenant_code)
    ext = ALLOWED_LOGO_TYPES[ct]
    blob_name = logo_blob_name(tenant_code, ext)
    if old and old != blob_name:
        try:
            container_client.get_blob_client(old).delete_blob()
        except Exception as exc:
            logging.warning("save_tenant_logo: could not delete old logo %s (%s)", old, exc)

    container_client.get_blob_client(blob_name).upload_blob(
        image_bytes,
        overwrite=True,
        content_settings=ContentSettings(content_type=ct),
    )
    logging.info("save_tenant_logo: stored %d bytes for tenant %s at %s",
                 len(image_bytes), tenant_code, blob_name)
    return {"blobName": blob_name, "contentType": ct}


def get_tenant_logo(tenant_code):
    """
    Return (bytes, content_type) for the tenant's logo, or None if none stored.
    Used by the RDL/Excel/PDF builders to embed the image.
    """
    try:
        container_client, *_ = _container_client()
    except ValueError:
        return None
    name = _find_existing_blob_name(container_client, tenant_code)
    if not name:
        return None
    try:
        blob_client = container_client.get_blob_client(name)
        data = blob_client.download_blob().readall()
        props = blob_client.get_blob_properties()
        ct = (props.content_settings.content_type
              if props and props.content_settings else None) or "image/png"
        return data, ct
    except Exception as exc:
        logging.warning("get_tenant_logo failed for tenant %s (%s)", tenant_code, exc)
        return None


def get_tenant_logo_sas(tenant_code):
    """
    Return {"url", "contentType"} with a 1-hour read-only SAS for displaying the
    logo in the UI, or None if no logo is stored.
    """
    try:
        container_client, account_url, account_name, account_key, container_name = _container_client()
    except ValueError:
        return None
    name = _find_existing_blob_name(container_client, tenant_code)
    if not name:
        return None
    try:
        props = container_client.get_blob_client(name).get_blob_properties()
        ct = (props.content_settings.content_type
              if props and props.content_settings else None) or "image/png"
    except Exception:
        ct = "image/png"
    sas_token = generate_blob_sas(
        account_name=account_name,
        container_name=container_name,
        blob_name=name,
        account_key=account_key,
        permission=BlobSasPermissions(read=True),
        expiry=datetime.utcnow() + timedelta(hours=1),
        content_type=ct,
    )
    return {"url": f"{account_url}/{container_name}/{name}?{sas_token}", "contentType": ct}


def delete_tenant_logo(tenant_code) -> bool:
    """Delete the tenant's logo. Returns True if something was removed."""
    try:
        container_client, *_ = _container_client()
    except ValueError:
        return False
    removed = False
    for ext in ("png", "jpg"):
        name = logo_blob_name(tenant_code, ext)
        try:
            client = container_client.get_blob_client(name)
            if client.exists():
                client.delete_blob()
                removed = True
        except Exception as exc:
            logging.warning("delete_tenant_logo: %s (%s)", name, exc)
    return removed
