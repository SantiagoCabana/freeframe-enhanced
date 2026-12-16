"""Desktop ingest thumbnail protocol."""
import uuid
import io
import warnings

from fastapi import APIRouter, Depends, HTTPException, UploadFile, File
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.asset import Asset, AssetType, AssetVersion, MediaFile, ProcessingStatus
from ..models.desktop_thumbnail_history import DesktopThumbnailHistory as Thumbnail
from ..models.project import ProjectRole
from ..models.user import User
from ..services import s3_service
from ..services.hls_ingest_paths import build_prefix
from ..services.permissions import require_project_role
from ..services.activity_service import log_activity

router = APIRouter(prefix="/hls-ingest", tags=["hls-ingest"])
MAX_BYTES = 10 * 1024 * 1024
EXPIRES = 6 * 3600
CACHE_CONTROL = "max-age=86400"
MAX_PIXELS = 20_000_000


class CompleteBody(BaseModel):
    version_id: uuid.UUID
    thumbnail_id: uuid.UUID
    source: str = "upload"


class ActivateBody(BaseModel):
    thumbnail_id: uuid.UUID


def _target(db, asset_id, user):
    # Serialize changes to history and the active media thumbnail per asset.
    asset = db.query(Asset).filter(Asset.id == asset_id, Asset.deleted_at.is_(None),
                                   Asset.asset_type == AssetType.video).with_for_update().first()
    if not asset:
        raise HTTPException(404, "Asset not found")
    require_project_role(db, asset.project_id, user, ProjectRole.editor)
    target = (db.query(AssetVersion, MediaFile)
              .join(MediaFile, MediaFile.version_id == AssetVersion.id)
              .filter(AssetVersion.asset_id == asset.id, AssetVersion.deleted_at.is_(None),
                      AssetVersion.processing_status == ProcessingStatus.ready)
              .order_by(AssetVersion.version_number.desc()).first())
    if not target:
        raise HTTPException(409, "No ready video version found")
    return asset, *target


def _key(asset, version, thumbnail_id):
    return f"{build_prefix(asset.project_id, asset.id, version.id)}/thumbnails/{thumbnail_id}.jpg"


def _history_versions(db, asset):
    rows = (db.query(AssetVersion.id, MediaFile.id)
            .outerjoin(MediaFile, MediaFile.version_id == AssetVersion.id)
            .filter(AssetVersion.asset_id == asset.id).all())
    return {version_id: media_id for version_id, media_id in rows}


def _valid_history(asset, item, versions):
    if versions.get(item.version_id) != item.media_file_id:
        return False
    prefix = f"processed/{asset.project_id}/{asset.id}/"
    if not item.object_key.startswith(prefix):
        return False
    parts = item.object_key[len(prefix):].split("/")
    try:
        key_version = uuid.UUID(parts[0])
        if str(key_version) != parts[0]:
            return False
        if len(parts) == 3 and parts[1] == "thumbnails" and parts[2].endswith(".jpg"):
            name = parts[2][:-4]
            if str(uuid.UUID(name)) != name:
                return False
        elif parts[1:] != ["thumbnail.jpg"]:
            return False
    except (ValueError, IndexError):
        return False
    return key_version in versions


@router.post("/assets/{asset_id}/thumbnail/presign")
def presign(asset_id: uuid.UUID, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    asset, version, _ = _target(db, asset_id, user)
    if not settings.hls_ingest_allow_unsafe_put:
        raise HTTPException(503, "HLS ingest direct PUT is disabled")
    thumbnail_id = uuid.uuid4()
    key = _key(asset, version, thumbnail_id)
    url = s3_service._get_presign_client().generate_presigned_url(
        "put_object", Params={"Bucket": settings.s3_bucket, "Key": key,
                              "ContentType": "image/jpeg", "CacheControl": CACHE_CONTROL},
        ExpiresIn=EXPIRES)
    return {"asset_id": asset_id, "version_id": version.id, "thumbnail_id": thumbnail_id,
            "upload_url": url, "content_type": "image/jpeg", "cache_control": CACHE_CONTROL,
            "max_bytes": MAX_BYTES, "expires_in": EXPIRES}


@router.post("/assets/{asset_id}/thumbnail/complete")
def complete(asset_id: uuid.UUID, body: CompleteBody, db: Session = Depends(get_db),
             user: User = Depends(get_current_user)):
    asset, version, media = _target(db, asset_id, user)
    if body.version_id != version.id:
        raise HTTPException(409, "Thumbnail target is no longer the latest ready version")
    key = _key(asset, version, body.thumbnail_id)
    size = s3_service.head_object_size(key)
    if not size:
        raise HTTPException(409, "thumbnail.jpg not found in storage")
    if size > MAX_BYTES:
        raise HTTPException(413, "Thumbnail exceeds the 10 MB limit")
    return _save_thumbnail(db, asset, version, media, body, key, size, user)


def _save_thumbnail(db, asset, version, media, body, key, size, user):
    changed = media.s3_key_thumbnail != key
    existing = db.query(Thumbnail).filter(Thumbnail.id == body.thumbnail_id).first()
    if existing and (existing.asset_id != asset.id or existing.object_key != key):
        raise HTTPException(409, "Thumbnail ID already in use")
    if media.s3_key_thumbnail and media.s3_key_thumbnail != key:
        previous = db.query(Thumbnail).filter(Thumbnail.object_key == media.s3_key_thumbnail).first()
        if previous and previous.asset_id != asset.id:
            raise HTTPException(409, "Thumbnail belongs to another asset")
        if not previous:
            db.add(Thumbnail(id=uuid.uuid4(), asset_id=asset.id, version_id=version.id,
                             media_file_id=media.id, object_key=media.s3_key_thumbnail,
                             size_bytes=0, source="generated", is_active=False))
    db.query(Thumbnail).filter(Thumbnail.asset_id == asset.id).update({Thumbnail.is_active: False})
    if existing:
        existing.size_bytes = size
        existing.is_active = True
    else:
        db.add(Thumbnail(id=body.thumbnail_id, asset_id=asset.id, version_id=version.id,
                         media_file_id=media.id, object_key=key, size_bytes=size,
                         source="frame" if body.source == "frame" else "upload", is_active=True))
    media.s3_key_thumbnail = key
    if changed:
        log_activity(db, 'thumbnail_changed', user_id=user.id, project_id=asset.project_id, asset_id=asset.id)
    db.commit()
    return {"asset_id": asset.id, "version_id": version.id, "thumbnail_id": body.thumbnail_id,
            "thumbnail_key": key, "size_bytes": size}


@router.post("/assets/{asset_id}/thumbnail/upload")
async def upload_thumbnail(asset_id: uuid.UUID, file: UploadFile = File(...),
                           db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    asset, version, media = _target(db, asset_id, user)
    data = await file.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise HTTPException(413, "Thumbnail exceeds the 10 MB limit")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data), formats=("JPEG", "PNG", "WEBP")) as image:
                if image.width * image.height > MAX_PIXELS:
                    raise HTTPException(413, "Image dimensions are too large")
                image = ImageOps.exif_transpose(image).convert("RGB")
                output = io.BytesIO()
                image.save(output, format="JPEG", quality=85)
        encoded = output.getvalue()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise HTTPException(400, "Invalid JPEG, PNG or WebP image")
    if len(encoded) > MAX_BYTES:
        raise HTTPException(413, "Processed thumbnail exceeds the 10 MB limit")
    thumbnail_id = uuid.uuid4()
    key = _key(asset, version, thumbnail_id)
    s3_service.put_object(key, encoded, content_type="image/jpeg", cache_control=CACHE_CONTROL, media=True)
    try:
        return _save_thumbnail(db, asset, version, media,
                               CompleteBody(version_id=version.id, thumbnail_id=thumbnail_id), key, len(encoded), user)
    except Exception:
        db.rollback()
        # A commit failure can be ambiguous; keep the object rather than risk deleting an active cover.
        raise


@router.get("/assets/{asset_id}/thumbnail/history")
def history(asset_id: uuid.UUID, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    asset, _, _ = _target(db, asset_id, user)
    items = (db.query(Thumbnail).filter(Thumbnail.asset_id == asset.id)
             .order_by(Thumbnail.is_active.desc(), Thumbnail.created_at.desc()).all())
    versions = _history_versions(db, asset)
    return {"thumbnails": [{"id": item.id, "version_id": item.version_id,
                            "url": s3_service.generate_presigned_get_url(item.object_key, 900),
                            "size_bytes": item.size_bytes, "source": item.source,
                            "is_active": item.is_active, "created_at": item.created_at}
                           for item in items if _valid_history(asset, item, versions)]}


@router.post("/assets/{asset_id}/thumbnail/activate")
def activate(asset_id: uuid.UUID, body: ActivateBody, db: Session = Depends(get_db),
             user: User = Depends(get_current_user)):
    asset, _, media = _target(db, asset_id, user)
    item = db.query(Thumbnail).filter(Thumbnail.id == body.thumbnail_id, Thumbnail.asset_id == asset.id).first()
    if not item or not _valid_history(asset, item, _history_versions(db, asset)):
        raise HTTPException(404, "Thumbnail not found")
    changed = media.s3_key_thumbnail != item.object_key
    db.query(Thumbnail).filter(Thumbnail.asset_id == asset.id).update({Thumbnail.is_active: False})
    item.is_active = True
    media.s3_key_thumbnail = item.object_key
    if changed:
        log_activity(db, 'thumbnail_changed', user_id=user.id, project_id=asset.project_id, asset_id=asset.id)
    db.commit()
    return {"asset_id": asset.id, "version_id": item.version_id, "thumbnail_id": item.id,
            "thumbnail_key": item.object_key, "size_bytes": item.size_bytes}
