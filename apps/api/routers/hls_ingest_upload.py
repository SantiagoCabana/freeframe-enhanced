"""Electron HLS upload protocol. Direct PUT URLs are an explicit opt-in."""
import posixpath
import uuid
import math
import re
from datetime import datetime, timedelta, timezone

from botocore.exceptions import BotoCoreError, ClientError
from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.asset import Asset, AssetStatus, AssetType, AssetVersion, FileType, MediaFile, ProcessingStatus
from ..models.folder import Folder
from ..models.project import ProjectRole
from ..models.user import User
from ..schemas.hls_ingest import CompleteIngest, InitiateIngest, PresignBatch, VersionRequest
from ..services import publication, s3_service, storage
from ..services.hls_download import archive_objects, resolve_hls_reference
from ..services.hls_ingest_paths import CONTENT_TYPES, build_prefix
from ..services.permissions import folder_chain_is_live, require_project_role
from ..tasks import cleanup_tasks

router = APIRouter(prefix="/hls-ingest", tags=["hls-ingest"])
EXPIRES = 6 * 3600
# A cancel can race the last request of an upload: the app asked to stop while
# /complete was already on its way. For a short while after completing, the
# uploader may still throw the version away, as if the cancel had won.
DISCARD_FRESH_WINDOW = timedelta(minutes=15)


def _enabled(db):
    if not settings.hls_ingest_allow_unsafe_put:
        raise HTTPException(503, "HLS ingest direct PUT is disabled")
    # Signed PUTs remain replayable after completion, so stored objects are not immutable.
    # A client can also request unbounded distinct keys.
    if settings.max_upload_bytes or storage.get_storage_limit(db):
        raise HTTPException(503, "HLS ingest cannot enforce configured storage limits")


def _folder(db, project_id, folder_id):
    if folder_id and (not db.query(Folder).filter(Folder.id == folder_id,
                          Folder.project_id == project_id, Folder.deleted_at.is_(None)).first()
                      or not folder_chain_is_live(db, folder_id)):
        raise HTTPException(404, "Folder not found")


def _create(db, asset, body, user, number):
    if body.total_bytes > 2**63 - 1 or any(
        value is not None and not math.isfinite(value)
        for value in (body.width, body.height, body.duration_seconds, body.fps)
    ):
        raise HTTPException(422, "Invalid upload metadata")
    version_id = uuid.uuid4()
    prefix = build_prefix(asset.project_id, asset.id, version_id)
    db.add(AssetVersion(id=version_id, asset_id=asset.id, version_number=number,
                        processing_status=ProcessingStatus.uploading, created_by=user.id,
                        last_activity_at=datetime.now(timezone.utc)))
    db.add(MediaFile(version_id=version_id, file_type=FileType.video,
                     original_filename=body.original_filename, mime_type="application/vnd.apple.mpegurl",
                     file_size_bytes=body.total_bytes, s3_key_raw=f"{prefix}/master.m3u8",
                     width=int(body.width) if body.width is not None else None,
                     height=int(body.height) if body.height is not None else None,
                     duration_seconds=body.duration_seconds, fps=body.fps))
    db.commit()
    return {"asset_id": asset.id, "version_id": version_id, "s3_prefix": prefix}


@router.post("/initiate")
def initiate(body: InitiateIngest, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    require_project_role(db, body.project_id, user, ProjectRole.editor)
    _enabled(db)
    _folder(db, body.project_id, body.folder_id)
    asset = Asset(id=uuid.uuid4(), project_id=body.project_id, name=body.asset_name,
                  asset_type=AssetType.video, status=AssetStatus.draft, folder_id=body.folder_id, created_by=user.id)
    db.add(asset)
    db.flush()
    return _create(db, asset, body, user, 1)


@router.post("/assets/{asset_id}/versions")
def initiate_version(asset_id: uuid.UUID, body: InitiateIngest, db: Session = Depends(get_db),
                     user: User = Depends(get_current_user)):
    asset = db.query(Asset).filter(Asset.id == asset_id, Asset.deleted_at.is_(None)).with_for_update().first()
    if not asset or asset.asset_type != AssetType.video:
        raise HTTPException(404, "Asset not found")
    require_project_role(db, asset.project_id, user, ProjectRole.editor)
    if asset.project_id != body.project_id:
        raise HTTPException(400, "Asset not found in this project")
    _enabled(db)
    _folder(db, asset.project_id, asset.folder_id)
    number = (db.query(func.max(AssetVersion.version_number)).filter(AssetVersion.asset_id == asset.id).scalar() or 0) + 1
    return _create(db, asset, body, user, number)


def _just_completed(version) -> bool:
    ready_at = version.ready_at
    if version.processing_status != ProcessingStatus.ready or ready_at is None:
        return False
    if ready_at.tzinfo is None:
        ready_at = ready_at.replace(tzinfo=timezone.utc)
    return datetime.now(timezone.utc) - ready_at <= DISCARD_FRESH_WINDOW


def _pending(db, version_id, user, *, allow_just_completed=False):
    version = (db.query(AssetVersion).filter(AssetVersion.id == version_id,
               AssetVersion.deleted_at.is_(None)).with_for_update().first())
    if not version:
        raise HTTPException(404, "Upload not found")
    asset = db.query(Asset).filter(Asset.id == version.asset_id, Asset.deleted_at.is_(None)).first()
    if not asset or asset.asset_type != AssetType.video:
        raise HTTPException(404, "Upload not found")
    require_project_role(db, asset.project_id, user, ProjectRole.editor)
    if version.created_by != user.id:
        raise HTTPException(403, "Not authorized for this upload")
    if version.processing_status != ProcessingStatus.uploading and not (
            allow_just_completed and _just_completed(version)):
        raise HTTPException(409, "Upload is no longer open")
    prefix = build_prefix(asset.project_id, asset.id, version.id)
    media = db.query(MediaFile).filter(MediaFile.version_id == version.id,
                                       MediaFile.s3_key_raw == f"{prefix}/master.m3u8").first()
    if not media:
        raise HTTPException(404, "Upload record not found")
    return asset, version, media, prefix


def _objects(prefix):
    pages = s3_service._get_listing_client().get_paginator("list_objects_v2").paginate(
        Bucket=settings.s3_bucket, Prefix=prefix + "/")
    return [{"path": obj["Key"][len(prefix) + 1:], "size_bytes": obj["Size"]}
            for page in pages for obj in page.get("Contents", [])]


def _validate_hls(prefix):
    try:
        objects = archive_objects(prefix)
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code")
        if code in {"404", "NoSuchKey", "NotFound"}:
            raise HTTPException(409, "HLS package is incomplete") from exc
        raise HTTPException(503, "HLS storage is unavailable; retry") from exc
    except BotoCoreError as exc:
        raise HTTPException(503, "HLS storage is unavailable; retry") from exc

    graph = {}
    for obj in objects:
        if "data" not in obj:
            if not obj["name"].endswith(".ts") or obj["size"] <= 0:
                raise HTTPException(409, "Invalid HLS segment")
            continue
        lines = [line.strip() for line in obj["data"].decode("utf-8").splitlines() if line.strip()]
        if not lines or lines[0] != "#EXTM3U":
            raise HTTPException(409, "Invalid HLS playlist")
        expected = None
        kind = None
        count = 0
        children = []
        for line in lines[1:]:
            if 'URI=' in line or (expected and line.startswith("#")):
                raise HTTPException(409, "Unsupported HLS playlist")
            if line.startswith("#EXT-X-STREAM-INF:") or line.startswith("#EXTINF:"):
                current = "master" if line.startswith("#EXT-X-STREAM-INF:") else "media"
                if kind and kind != current:
                    raise HTTPException(409, "Invalid HLS playlist")
                if current == "master":
                    if not re.search(r"(?:^|,)BANDWIDTH=[1-9][0-9]*(?:,|$)", line.split(":", 1)[1]):
                        raise HTTPException(409, "Invalid HLS playlist")
                else:
                    try:
                        duration = float(line.split(":", 1)[1].split(",", 1)[0])
                    except ValueError:
                        raise HTTPException(409, "Invalid HLS playlist")
                    if not math.isfinite(duration) or duration <= 0:
                        raise HTTPException(409, "Invalid HLS playlist")
                kind, expected = current, ".m3u8" if current == "master" else ".ts"
            elif not line.startswith("#"):
                if not expected or not line.endswith(expected):
                    raise HTTPException(409, "Invalid HLS playlist")
                if kind == "master":
                    children.append(resolve_hls_reference(obj["name"], line)[1])
                expected = None
                count += 1
        if (expected or not count or (kind == "media" and (
                "#EXT-X-ENDLIST" not in lines or not any(
                    re.fullmatch(r"#EXT-X-TARGETDURATION:[1-9][0-9]*", line) for line in lines)))):
            raise HTTPException(409, "Incomplete HLS playlist")
        graph[obj["name"]] = children
    active, done = set(), set()
    pending = [("master.m3u8", False)]
    while pending:
        name, leaving = pending.pop()
        if leaving:
            active.remove(name)
            done.add(name)
        elif name in active:
            raise HTTPException(409, "Cyclic HLS playlist")
        elif name not in done:
            active.add(name)
            pending.append((name, True))
            pending.extend((child, False) for child in graph[name])


@router.post("/presign-batch")
def presign_batch(body: PresignBatch, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    _, version, media, prefix = _pending(db, body.version_id, user)
    _enabled(db)
    if len({f.path for f in body.files}) != len(body.files) or sum(f.size_bytes for f in body.files) > media.file_size_bytes:
        raise HTTPException(400, "Duplicate paths or batch exceeds declared upload size")
    targets = []
    for entry in body.files:
        content_type, cache_control = CONTENT_TYPES[posixpath.splitext(entry.path)[1].lower()]
        url = s3_service._get_presign_client().generate_presigned_url(
            "put_object", Params={"Bucket": settings.s3_bucket, "Key": f"{prefix}/{entry.path}",
                                  "ContentType": content_type, "CacheControl": cache_control,
                                  "ContentLength": entry.size_bytes}, ExpiresIn=EXPIRES)
        targets.append({"path": entry.path, "url": url, "content_type": content_type, "cache_control": cache_control})
    version.last_activity_at = datetime.now(timezone.utc)
    db.commit()
    return {"targets": targets, "expires_in": EXPIRES}


@router.get("/versions/{version_id}/uploaded")
def uploaded(version_id: uuid.UUID, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    asset, version, _, prefix = _pending(db, version_id, user)
    return {"asset_id": asset.id, "version_id": version.id, "s3_prefix": prefix, "files": _objects(prefix)}


@router.post("/complete")
def complete(body: CompleteIngest, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    asset, version, media, prefix = _pending(db, body.version_id, user, allow_just_completed=True)
    if version.processing_status == ProcessingStatus.ready:
        # The desktop retries /complete when the connection drops mid-request;
        # if the first call landed, answer as it did instead of a 409 that
        # would turn a finished upload into a failure.
        return {"asset_id": asset.id, "version_id": version.id, "status": "ready",
                "is_private": version.is_private}
    _enabled(db)
    files = _objects(prefix)
    total = sum(f["size_bytes"] for f in files)
    if not any(f["path"] == "master.m3u8" and f["size_bytes"] > 0 for f in files):
        raise HTTPException(409, "master.m3u8 not found in storage")
    if total != media.file_size_bytes or len(files) > 20000:
        raise HTTPException(409, "Stored upload size does not match declaration")
    _validate_hls(prefix)
    media.s3_key_processed = prefix
    media.s3_key_thumbnail = f"{prefix}/thumbnail.jpg" if any(
        f["path"] == "thumbnail.jpg" and f["size_bytes"] > 0 for f in files) else None
    media.file_size_bytes = total
    media.derived_size_bytes = 0
    # Serialise against a concurrent publish or completion on the same asset, so
    # two versions finishing together cannot both conclude they are the first.
    db.query(Asset).filter(Asset.id == asset.id).with_for_update().first()
    # A new version of an asset that already has a public one stays private until
    # it is published explicitly; share links keep playing what they played.
    has_public = publication.public_versions_query(db, asset.id).filter(AssetVersion.id != version.id).first()
    now = datetime.now(timezone.utc)
    version.is_private = has_public is not None
    version.processing_status = ProcessingStatus.ready
    version.ready_at = now
    version.last_activity_at = now
    db.commit()
    return {"asset_id": asset.id, "version_id": version.id, "status": "ready", "is_private": version.is_private}


@router.post("/abort", status_code=204)
def abort(body: VersionRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """Throw a cancelled upload away: its objects in storage and its rows.

    Nothing else ever reclaims them: the version only names its master playlist
    until /complete, so the segments already sent would sit in the bucket with
    no row pointing at them. A brand-new video that loses its only version goes
    with it, or it would linger as an empty card.

    A version that completed moments ago can still be discarded by its uploader
    (see DISCARD_FRESH_WINDOW): the cancel arrived while /complete was running.
    """
    asset, version, _, _ = _pending(db, body.version_id, user, allow_just_completed=True)
    counts = cleanup_tasks.PurgeCounts()
    cleanup_tasks._purge_version(db, version.id, counts)
    remaining = db.query(AssetVersion.id).filter(AssetVersion.asset_id == asset.id).first()
    if remaining is None and asset.status == AssetStatus.draft:
        cleanup_tasks._purge_asset(db, asset.id, counts)
    db.commit()
    return Response(status_code=204)
