import os
from datetime import datetime, timedelta
from azure.storage.blob import (
    BlobServiceClient,
    BlobSasPermissions,
    ContentSettings,
    generate_blob_sas,
)
import uuid
import logging
from config import config


def _redact_sas(url):
    """Return a blob URL with its SAS query string stripped, so the secret
    signature (sig=...) is never written to logs."""
    if not isinstance(url, str):
        return url
    return url.split("?", 1)[0] + ("?<sas-token-redacted>" if "?" in url else "")


def upload_file_to_blob(file_bytes, filename, content_type):
    """Upload raw bytes to Azure Blob Storage and return a read-only SAS URL.

    Modelled on saveAllCsvtoBlog: same client/SAS pattern, but takes already
    encoded bytes (so it serves .xlsx and .rdl alike) and sets a
    Content-Disposition on the SAS so the browser downloads the blob as a file
    named `filename` instead of opening it in a tab.

    Args:
        file_bytes:   the file content as bytes.
        filename:     the name the user should see when downloading
                      (e.g. "query-data.xlsx" or "report.rdl").
        content_type: the blob's MIME type.

    Returns:
        A full https://... URL with a 1-hour read-only SAS token appended.
    """
    logging.info(
        "upload_file_to_blob INPUT -> filename=%s content_type=%s bytes=%d",
        filename, content_type,
        len(file_bytes) if file_bytes is not None else 0,
    )

    account_name = config.account_name
    account_key = config.account_key
    container_name = config.container_name

    if not account_name or not account_key or not container_name:
        logging.error(
            "upload_file_to_blob: missing Blob config "
            "(account_name=%s container_name=%s key_present=%s)",
            bool(account_name), container_name, bool(account_key),
        )
        raise ValueError("Missing Azure Blob environment variables")

    logging.info(
        "upload_file_to_blob: target account=%s container=%s",
        account_name, container_name,
    )

    account_url = f"https://{account_name}.blob.core.windows.net"
    blob_service_client = BlobServiceClient(
        account_url=account_url, credential=account_key)
    container_client = blob_service_client.get_container_client(container_name)

    # Meaningful blob name: keep the friendly (already dated) filename up front
    # so it reads clearly in Storage Explorer, and add a short unique suffix
    # before the extension so concurrent downloads never collide.
    safe_name = "".join(
        c if (c.isalnum() or c in "._-") else "_" for c in (filename or "file")
    )
    short = uuid.uuid4().hex[:8]
    root, ext = os.path.splitext(safe_name)
    blob_name = f"{root}_{short}{ext}" if root else f"{safe_name}_{short}"
    blob_client = container_client.get_blob_client(blob_name)

    logging.info("Uploading %s (%d bytes) to blob %s",
                 filename, len(file_bytes), blob_name)

    # Upload with the right content type so the blob is labelled honestly.
    blob_client.upload_blob(
        file_bytes,
        overwrite=True,
        content_settings=ContentSettings(content_type=content_type),
    )
    logging.info("upload_file_to_blob: upload complete for blob %s", blob_name)

    # Read-only SAS, valid 1 hour. content_disposition forces a download with
    # the friendly filename instead of rendering in the browser.
    sas_token = generate_blob_sas(
        account_name=account_name,
        container_name=container_name,
        blob_name=blob_name,
        account_key=account_key,
        permission=BlobSasPermissions(read=True),
        expiry=datetime.utcnow() + timedelta(hours=1),
        content_disposition=f'attachment; filename="{filename}"',
        content_type=content_type,
    )

    sas_url = f"{account_url}/{container_name}/{blob_name}?{sas_token}"
    logging.info(
        "upload_file_to_blob OUTPUT -> SAS url (1h, read-only): %s",
        _redact_sas(sas_url),
    )
    return sas_url
