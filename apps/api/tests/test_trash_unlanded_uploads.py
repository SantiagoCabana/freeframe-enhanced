"""The trash lists deleted work, not uploads that never landed.

`_was_ever_usable` hides an upload that was discarded or reclaimed before it
reached storage, and keeps a real asset whose processing later failed. These
run against real Postgres with a session whose `commit()` is observable.
"""
import uuid
from datetime import datetime, timezone

import pytest
from sqlalchemy.orm import Session

import apps.api.routers.folders as folders_module
from apps.api.models.asset import (
    Asset, AssetType, AssetVersion, FileType, MediaFile, ProcessingStatus,
)
from apps.api.models.project import Project, ProjectMember, ProjectRole, ProjectType
from apps.api.models.user import User

MB = 1024 * 1024


@pytest.fixture
def db():
    """A real session whose `commit()` is observable.

    The shared `real_db` fixture joins the outer transaction, so a commit there
    does nothing a test can tell apart from no commit. Here every session
    transaction is a SAVEPOINT: `commit()` releases it and `rollback()` returns
    to it, so rolling back after the call throws away exactly what the endpoint
    did not commit. The outer transaction still rolls everything back at the end.
    """
    from apps.api.database import engine
    conn = engine.connect()
    trans = conn.begin()
    session = Session(bind=conn, join_transaction_mode="create_savepoint")
    try:
        yield session
    finally:
        session.close()
        trans.rollback()
        conn.close()


def _user(db):
    user = User(email=f"discard-{uuid.uuid4()}@t.local", name="t")
    db.add(user)
    db.flush()
    return user


def _seed(db, statuses=(ProcessingStatus.uploading,), role=ProjectRole.editor):
    """An owner with `role` on a project, and an asset whose versions have
    `statuses`, oldest first. Returns (owner, project, asset, versions)."""
    owner = _user(db)
    project = Project(name="t", project_type=ProjectType.personal, created_by=owner.id)
    db.add(project)
    db.flush()
    if role is not None:
        db.add(ProjectMember(project_id=project.id, user_id=owner.id, role=role))
    asset = Asset(project_id=project.id, name="t", asset_type=AssetType.video,
                  created_by=owner.id)
    db.add(asset)
    db.flush()
    versions = []
    for number, status in enumerate(statuses, start=1):
        version = AssetVersion(asset_id=asset.id, version_number=number,
                               processing_status=status, created_by=owner.id,
                               upload_id=f"u-{number}")
        db.add(version)
        db.flush()
        db.add(MediaFile(version_id=version.id, file_type=FileType.video,
                         original_filename="clip.mp4", mime_type="video/mp4",
                         file_size_bytes=23 * MB, s3_key_raw=_key(version)))
        versions.append(version)
    db.commit()
    return owner, project, asset, versions


def _key(version):
    return f"raw/p/a/{version.id}/original.mp4"


def test_a_deleted_asset_whose_transcode_failed_is_still_in_the_trash(db):
    """A failed transcode landed. It is deleted work and has to be restorable.

    `_was_ever_usable` is named and documented for "ever got as far as
    `processing`", and it exists to hide an upload that was discarded or
    reclaimed before it landed. A version that finished uploading, dispatched a
    transcode and then failed is not that: it is a real asset carrying a red
    Failed badge, and someone who deletes it from the grid is deleting something
    they made. Filtering on the CURRENT status rather than on how far it ever
    got took it out of the trash and made restore answer 404.
    """
    owner, project, asset, _ = _seed(db, statuses=(ProcessingStatus.failed,))
    asset.deleted_at = datetime.now(timezone.utc)
    db.commit()

    listed = folders_module.list_trash(project.id, skip=0, limit=50, db=db, current_user=owner)

    assert str(asset.id) in {a["id"] for a in listed["assets"]}

    # and it can actually be brought back, which is the point of being listed
    folders_module.restore_asset(asset.id, db=db, current_user=owner)
    db.refresh(asset)
    assert asset.deleted_at is None


def test_an_upload_that_never_landed_is_still_kept_out_of_the_trash(db):
    """The guard the other way: widening the predicate must not undo #312.

    `uploading` is the status the helper actually exists to exclude, and it stays
    excluded. Without this, adding `failed` could be 'fixed' by dropping the
    filter entirely and nothing would notice.
    """
    owner, project, asset, _ = _seed(db, statuses=(ProcessingStatus.uploading,))
    asset.deleted_at = datetime.now(timezone.utc)
    db.commit()

    listed = folders_module.list_trash(project.id, skip=0, limit=50, db=db, current_user=owner)

    assert str(asset.id) not in {a["id"] for a in listed["assets"]}
