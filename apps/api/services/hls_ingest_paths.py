"""Object names accepted by the desktop HLS ingest protocol."""
import posixpath
import re

from fastapi import HTTPException

CONTENT_TYPES = {
    ".m3u8": ("application/vnd.apple.mpegurl", "no-cache"),
    ".ts": ("video/mp2t", "max-age=31536000"),
    ".jpg": ("image/jpeg", "max-age=86400"),
}


def safe_relative_path(value: str) -> str:
    if (not isinstance(value, str) or not value or len(value) > 500
            or not re.fullmatch(r"[a-zA-Z0-9._/-]+", value)
            or value.startswith("/") or posixpath.normpath(value) != value
            or any(part in ("", ".", "..") for part in value.split("/"))
            or posixpath.splitext(value)[1].lower() not in CONTENT_TYPES):
        raise HTTPException(status_code=400, detail="Invalid HLS object path")
    return value


def build_prefix(project_id, asset_id, version_id) -> str:
    return f"processed/{project_id}/{asset_id}/{version_id}"
