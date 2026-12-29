"""Optional desktop endpoints; mount this router explicitly in the API app."""
import asyncio
import hashlib
import hmac
import http.client
import json
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Request
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

from ..config import _find_env_file, settings as app_settings
from ..services.redis_service import get_redis

router = APIRouter()


class DesktopSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file=_find_env_file(), extra="ignore")

    desktop_latest_version: str = ""
    desktop_download_url: str = ""
    desktop_release_notes: str = ""
    desktop_version_source: str = "env"
    critical_alert_token: str = Field(default="", repr=False)
    critical_alert_token_sha256: str = Field(default="", repr=False)
    google_chat_webhook_url: str = Field(default="", repr=False)


desktop_settings = DesktopSettings()

_DRIVE_URL = re.compile(r"^https://(?:drive|docs)\.google\.com/", re.I)
# Only this repository's releases; dot segments could resolve to another repository.
_RELEASES_URL = re.compile(
    r"^https://github\.com/SantiagoCabana/freeframe-enhanced/releases"
    r"(?:/(?!\.{1,2}(?:/|$))[A-Za-z0-9._-]+)*/?$"
)


def _allowed_download_url(url: str) -> bool:
    return bool(_DRIVE_URL.match(url) or _RELEASES_URL.fullmatch(url))


_VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")
_GITHUB_LATEST = "https://api.github.com/repos/SantiagoCabana/freeframe-enhanced/releases/latest"
_GITHUB_TAG = re.compile(r"desktop-v([0-9]+\.[0-9]+\.[0-9]+)")
_GITHUB_TTL = timedelta(minutes=5)
_GITHUB_RETRY = timedelta(minutes=1)
_github_cache: dict = {"at": None, "value": None}


def _version_key(version: str) -> tuple[int, ...]:
    return tuple(int(part) for part in version.split("."))


def _clean_notes(text) -> str | None:
    if not isinstance(text, str):
        return None
    return " ".join(text.split())[:280] or None


def _fetch_github_release() -> dict | None:
    """Latest desktop release published by CI, or None if GitHub can't say."""
    try:
        response = httpx.get(
            _GITHUB_LATEST,
            headers={"Accept": "application/vnd.github+json", "User-Agent": "freeframe-api"},
            timeout=5,
            follow_redirects=False,
        )
        if response.status_code != 200:
            return None
        body = response.json()
    except (httpx.HTTPError, ValueError):
        return None
    if not isinstance(body, dict) or body.get("draft") or body.get("prerelease"):
        return None
    match = _GITHUB_TAG.fullmatch(str(body.get("tag_name") or ""))
    url = str(body.get("html_url") or "")
    if not match or not _RELEASES_URL.fullmatch(url):
        return None
    return {"version": match.group(1), "url": url, "notes": _clean_notes(body.get("body"))}


def _github_release() -> dict | None:
    """Cached so every app checking for updates doesn't hit GitHub's rate limit."""
    now = datetime.now(timezone.utc)
    checked = _github_cache["at"]
    ttl = _GITHUB_TTL if _github_cache["value"] else _GITHUB_RETRY
    if checked is None or now - checked >= ttl:
        _github_cache["value"] = _fetch_github_release() or _github_cache["value"]
        _github_cache["at"] = now
    return _github_cache["value"]


def _configured_release() -> dict | None:
    version = desktop_settings.desktop_latest_version.strip()
    url = desktop_settings.desktop_download_url.strip()
    if not _VERSION.fullmatch(version) or not _allowed_download_url(url):
        return None
    return {"version": version, "url": url, "notes": _clean_notes(desktop_settings.desktop_release_notes)}


@router.get("/hls-ingest/desktop-version")
def desktop_version():
    """Newest desktop build the app should offer.

    With DESKTOP_VERSION_SOURCE=github the answer follows the releases CI
    publishes on every push, so nobody has to bump a variable in the server;
    the configured version stays as the fallback when GitHub is unreachable,
    and the higher of the two wins.
    """
    candidates = [_configured_release()]
    if desktop_settings.desktop_version_source.strip().lower() == "github":
        candidates.append(_github_release())
    found = [item for item in candidates if item]
    if not found:
        raise HTTPException(404, "Not found")
    return max(found, key=lambda item: _version_key(item["version"]))


def _public_web_url() -> str | None:
    """FRONTEND_URL when it is a plain http(s) address the desktop can open."""
    raw = (app_settings.frontend_url or "").strip().rstrip("/")
    parts = urlsplit(raw)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    if parts.username or parts.password or parts.query or parts.fragment:
        return None
    return raw


@router.get("/hls-ingest/desktop-server")
def desktop_server():
    """Lets the desktop app confirm an address is a FreeFrame API.

    The app no longer ships with a fixed server: the user types one in and this
    answer both proves it is FreeFrame and tells the app where the web lives,
    so "Open in FreeFrame" links point at this instance and not another.
    """
    return {"name": "FreeFrame", "web_url": _public_web_url()}


def _alert_config():
    token = desktop_settings.critical_alert_token.strip()
    digest = desktop_settings.critical_alert_token_sha256.strip()
    if token and not digest and len(token) >= 32:
        return hashlib.sha256(token.encode()).digest()
    if digest and not token and re.fullmatch(r"[0-9a-fA-F]{64}", digest):
        return bytes.fromhex(digest)
    raise HTTPException(404, "Not found")


def _validate_alert(body):
    if not isinstance(body, dict) or set(body) - {
        "kind", "state", "count", "windowMinutes", "detail", "occurredAt", "test"
    }:
        raise ValueError
    kind, state = body.get("kind"), body.get("state")
    if kind not in ("API de FreeFrame", "Subidas a FreeFrame", "Prueba manual") or state not in ("incidente", "recuperado", "prueba"):
        raise ValueError
    test = body.get("test", False)
    if not isinstance(test, bool) or test != (state == "prueba") or test != (kind == "Prueba manual"):
        raise ValueError
    if state == "incidente":
        if type(body.get("count")) is not int or not 5 <= body["count"] <= 1000:
            raise ValueError
        if type(body.get("windowMinutes")) is not int or not 1 <= body["windowMinutes"] <= 60:
            raise ValueError
    elif "count" in body or "windowMinutes" in body:
        raise ValueError
    detail = body.get("detail")
    if detail is not None and (not isinstance(detail, str) or len(detail) > 500):
        raise ValueError
    occurred = body.get("occurredAt")
    if not isinstance(occurred, str) or len(occurred) > 40:
        raise ValueError
    timestamp = datetime.fromisoformat(occurred.replace("Z", "+00:00"))
    return {**body, "occurredAt": timestamp.isoformat()}


def _deliver(url, alert):
    parsed = urlsplit(url)
    if parsed.scheme != "https" or parsed.netloc != "chat.googleapis.com" or not parsed.path.startswith("/") or parsed.fragment:
        raise ValueError
    # Free-form detail may contain credentials; do not forward it to the chat.
    text = f"FreeFrame: {alert['kind']} — {alert['state']} ({alert['occurredAt']})"
    if alert['state'] == 'incidente':
        text += f"; {alert['count']} fallos en {alert['windowMinutes']} minutos"
    connection = http.client.HTTPSConnection("chat.googleapis.com", timeout=5)
    try:
        target = parsed.path + ("?" + parsed.query if parsed.query else "")
        connection.request("POST", target, json.dumps({"text": text}), {"Content-Type": "application/json"})
        response = connection.getresponse()
        if not 200 <= response.status < 300:
            raise ValueError
    finally:
        connection.close()


@router.post("/alerts/critical")
async def critical_alert(request: Request):
    expected = _alert_config()
    authorization = request.headers.get("authorization", "")
    match = re.fullmatch(r"Bearer\s+(.+)", authorization, re.I)
    actual = hashlib.sha256((match.group(1).strip() if match else "").encode()).digest()
    if not hmac.compare_digest(actual, expected) or not match:
        raise HTTPException(401, "Unauthorized")
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > 4096:
            raise HTTPException(413, "Payload too large")
        data.extend(chunk)
    try:
        alert = _validate_alert(json.loads(data))
    except (ValueError, TypeError, UnicodeDecodeError):
        raise HTTPException(422, "Invalid alert") from None
    # Atomic, shared across workers; fail closed if Redis is unavailable.
    try:
        count = await asyncio.to_thread(get_redis().eval, "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],600) end; return n", 1, "desktop:critical-alerts")
    except Exception:
        raise HTTPException(503, "Alert service unavailable") from None
    if count > 10:
        raise HTTPException(429, "Too many requests", headers={"Retry-After": "600"})
    url = desktop_settings.google_chat_webhook_url.strip()
    if not url:
        return {"delivered": False, "reason": "not_configured"}
    try:
        await asyncio.to_thread(_deliver, url, alert)
    except Exception:
        raise HTTPException(502, "Alert delivery failed") from None
    return {"delivered": True}
