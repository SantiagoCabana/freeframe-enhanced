"""Which versions of an asset share links may show.

A version is *public* when it is ready, not deleted and not private. The
*published* version is the one every share link of the asset plays: the asset's
explicit `published_version_id` when set, otherwise (legacy assets) the newest
public version. A pointer to a version that is no longer public resolves to
nothing rather than silently falling back to another version.

Share links with "show versions" see every public version; others see only the
published one. Private versions are never served through a share link.
"""
import uuid
from typing import Iterable, Optional

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models.asset import Asset, AssetVersion, MediaFile, ProcessingStatus


def public_versions_query(db: Session, asset_id: uuid.UUID):
    return db.query(AssetVersion).filter(
        AssetVersion.asset_id == asset_id,
        AssetVersion.deleted_at.is_(None),
        AssetVersion.processing_status == ProcessingStatus.ready,
        AssetVersion.is_private.is_(False),
    )


def published_version(db: Session, asset_id: uuid.UUID) -> Optional[AssetVersion]:
    pointer = db.execute(select(Asset.published_version_id).where(Asset.id == asset_id)).scalar()
    query = public_versions_query(db, asset_id)
    if pointer is not None:
        return query.filter(AssetVersion.id == pointer).first()
    return query.order_by(AssetVersion.version_number.desc()).first()


def published_version_ids(db: Session, asset_ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, uuid.UUID]:
    """The published version of each asset, in two queries."""
    ids = list(set(asset_ids))
    if not ids:
        return {}
    pointers = dict(db.query(Asset.id, Asset.published_version_id).filter(Asset.id.in_(ids)).all())
    rows = db.query(AssetVersion.asset_id, AssetVersion.id, AssetVersion.version_number).filter(
        AssetVersion.asset_id.in_(ids),
        AssetVersion.deleted_at.is_(None),
        AssetVersion.processing_status == ProcessingStatus.ready,
        AssetVersion.is_private.is_(False),
    ).all()
    result: dict[uuid.UUID, uuid.UUID] = {}
    newest: dict[uuid.UUID, int] = {}
    for asset_id, version_id, number in rows:
        pointer = pointers.get(asset_id)
        if pointer is not None:
            if version_id == pointer:
                result[asset_id] = version_id
        elif number > newest.get(asset_id, -1):
            newest[asset_id] = number
            result[asset_id] = version_id
    return result


def link_visible_versions(db: Session, link, asset_id: uuid.UUID) -> list[AssetVersion]:
    """The versions a share link shows for an asset, newest first."""
    if link.show_versions:
        return public_versions_query(db, asset_id).order_by(AssetVersion.version_number.desc()).all()
    version = published_version(db, asset_id)
    return [version] if version else []


def link_version(db: Session, link, asset_id: uuid.UUID, version_id: Optional[uuid.UUID]) -> Optional[AssetVersion]:
    """The version a share link serves: the requested one when the link may show
    it, otherwise the published one."""
    if version_id is not None and link.show_versions:
        version = public_versions_query(db, asset_id).filter(AssetVersion.id == version_id).first()
        if version is not None:
            return version
    return published_version(db, asset_id)


def link_may_show(db: Session, link, asset_id: uuid.UUID, version_id: uuid.UUID) -> bool:
    if link.show_versions:
        return public_versions_query(db, asset_id).filter(AssetVersion.id == version_id).first() is not None
    version = published_version(db, asset_id)
    return version is not None and version.id == version_id


def media_file_of(db: Session, version: Optional[AssetVersion]) -> Optional[MediaFile]:
    if version is None:
        return None
    return db.query(MediaFile).filter(MediaFile.version_id == version.id).first()
