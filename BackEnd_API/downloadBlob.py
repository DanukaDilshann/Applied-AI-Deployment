
from azure.storage.blob import BlobClient
import tempfile
import logging
import os


def _redact_sas(url):
    """Strip the SAS query string (sig=...) from a blob URL before logging."""
    if not isinstance(url, str):
        return url
    return url.split("?", 1)[0] + ("?<sas-token-redacted>" if "?" in url else "")


def GetExcel(url) -> str:
    logging.info("GetExcel INPUT -> blob url: %s", _redact_sas(url))

    blob_client = BlobClient.from_blob_url(url, credential=None)
    bytes = blob_client.download_blob().readall()   # <-- your actual download  # bytes
    logging.info("GetExcel: downloaded %d bytes from blob", len(bytes))

    fd, path = tempfile.mkstemp(suffix=".xlsx")
    with open(path, "wb") as f:
        f.write(bytes)
    os.close(fd)
    logging.info(
        "GetExcel OUTPUT -> wrote %d bytes to temp file: %s", len(bytes), path)
    return path
