"""The stale-upload reaper ages an upload by its last activity.

`last_activity_at` exists so an upload that is slow but still progressing is
not reclaimed just because it started long ago.
"""
import uuid
from datetime import datetime, timezone, timedelta

from apps.api.models.asset import ProcessingStatus


def _seed_version(db, status, created_shift_hours, activity_shift_hours=None):
    from apps.api.models.user import User
    from apps.api.models.project import Project, ProjectType
    from apps.api.models.asset import Asset, AssetType, AssetVersion, MediaFile, FileType

    owner = User(email=f"act-{uuid.uuid4()}@t.local", name="t")
    db.add(owner); db.flush()
    project = Project(name="t", project_type=ProjectType.personal, created_by=owner.id)
    db.add(project); db.flush()
    asset = Asset(project_id=project.id, name="t", asset_type=AssetType.video, created_by=owner.id)
    db.add(asset); db.flush()
    v = AssetVersion(asset_id=asset.id, version_number=1, processing_status=status,
                     created_by=owner.id)
    db.add(v); db.flush()
    v.created_at = datetime.now(timezone.utc) - timedelta(hours=created_shift_hours)
    if activity_shift_hours is not None:
        v.last_activity_at = datetime.now(timezone.utc) - timedelta(hours=activity_shift_hours)
    db.add(MediaFile(version_id=v.id, file_type=FileType.video, original_filename="f.mp4",
                     mime_type="video/mp4", file_size_bytes=1, s3_key_raw=f"raw/{v.id}"))
    db.flush()
    return v


def test_reaper_spares_a_slow_upload_that_is_still_making_progress(real_db, monkeypatch):
    """A 90 GB upload on a slow line outlives a 24h window while still progressing.

    Ageing it by when it *started* destroys an upload that is working fine, which is
    the case this column exists for.
    """
    from apps.api.tasks import cleanup_tasks as ct

    monkeypatch.setattr(ct, "list_stale_multipart_uploads", lambda cutoff: [])
    monkeypatch.setattr(ct, "delete_object", lambda k: None)
    monkeypatch.setattr(ct, "delete_prefix", lambda k: None)

    # Started two days ago, signed a part a minute ago: still going.
    slow_but_alive = _seed_version(real_db, ProcessingStatus.uploading, 48, activity_shift_hours=0)
    # Started two days ago and silent since: genuinely abandoned.
    abandoned = _seed_version(real_db, ProcessingStatus.uploading, 48, activity_shift_hours=48)
    # Predates the column entirely; must still be reaped via created_at.
    legacy = _seed_version(real_db, ProcessingStatus.uploading, 48)

    ct._reap_stale_uploads(real_db)

    assert slow_but_alive.deleted_at is None
    assert abandoned.deleted_at is not None
    assert legacy.deleted_at is not None
