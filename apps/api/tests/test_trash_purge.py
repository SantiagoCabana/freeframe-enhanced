"""Deleting from the trash for good, and throwing a cancelled upload away.

Both used to leave everything in place: the purge routes the desktop app calls
did not exist (every attempt answered 404 and the trash never emptied), and an
aborted upload only flagged its version, keeping the segments already sent in
the bucket with nothing pointing at them. What matters here is that the rows
really go, that the right objects are deleted, and that nothing outside the
target is touched — the bucket is shared, so a stray prefix is someone else's
video.
"""
import uuid

import pytest
from fastapi import HTTPException

from apps.api.models.asset import Asset, AssetStatus, AssetVersion, MediaFile
from apps.api.models.folder import Folder
from apps.api.models.project import Project, ProjectRole
from apps.api.routers import hls_ingest
from apps.api.routers import hls_ingest_upload as ingest
from apps.api.schemas.hls_ingest import InitiateIngest, VersionRequest
from apps.api.services.hls_ingest_paths import build_prefix
from apps.api.tasks import cleanup_tasks


@pytest.fixture
def bucket(monkeypatch):
    """Records what the purge asks storage to delete, without touching it."""
    calls = {"objects": [], "prefixes": []}
    monkeypatch.setattr(cleanup_tasks, "delete_object", lambda key: calls["objects"].append(key))
    monkeypatch.setattr(cleanup_tasks, "delete_prefix", lambda key: calls["prefixes"].append(key))
    monkeypatch.setattr(cleanup_tasks, "abort_multipart_upload", lambda *_: None)
    return calls


def folder_in(db, project, owner, name="Clases", parent=None):
    folder = Folder(project_id=project.id, name=name, created_by=owner.id,
                    parent_id=parent.id if parent else None)
    db.add(folder)
    db.flush()
    return folder


def gone(db, model, row_id):
    # A column query goes to the database, not to the session's identity map.
    return db.query(model.id).filter(model.id == row_id).first() is None


# --- Videos ---------------------------------------------------------------

def test_purging_a_video_deletes_its_rows_and_its_files(live_db, seed, bucket):
    owner = seed.user()
    project = seed.project(owner)
    asset = seed.asset(project, owner)
    v1, mf1 = seed.version(asset, owner, number=1, s3_keys=True)
    v2, mf2 = seed.version(asset, owner, number=2, s3_keys=True)
    seed.trash(asset)

    result = hls_ingest.purge_asset(asset.id, live_db, owner)

    assert result["asset_id"] == asset.id
    assert result["deleted_assets"] == 1 and result["deleted_versions"] == 2
    assert result["failed_objects"] == 0
    assert gone(live_db, Asset, asset.id)
    assert gone(live_db, AssetVersion, v1.id) and gone(live_db, AssetVersion, v2.id)
    assert live_db.query(MediaFile).filter(MediaFile.id.in_([mf1.id, mf2.id])).count() == 0
    assert set(bucket["objects"]) >= {f"raw/{v1.id}", f"raw/{v2.id}",
                                      f"processed/{v1.id}/poster.jpg", f"processed/{v2.id}/poster.jpg"}
    assert set(bucket["prefixes"]) == {f"processed/{v1.id}/", f"processed/{v2.id}/"}


def test_a_second_purge_is_a_clean_404(live_db, seed, bucket):
    """The trash refreshes from the server: what was purged no longer exists."""
    owner = seed.user()
    project = seed.project(owner)
    asset = seed.asset(project, owner)
    seed.version(asset, owner, s3_keys=True)
    seed.trash(asset)
    hls_ingest.purge_asset(asset.id, live_db, owner)

    with pytest.raises(HTTPException) as exc:
        hls_ingest.purge_asset(asset.id, live_db, owner)
    assert exc.value.status_code == 404


def test_only_what_is_in_the_trash_can_be_purged(live_db, seed, bucket):
    """A live video is never deleted for good by mistake: it goes to the trash first."""
    owner = seed.user()
    project = seed.project(owner)
    asset = seed.asset(project, owner)
    seed.version(asset, owner, s3_keys=True)

    with pytest.raises(HTTPException) as exc:
        hls_ingest.purge_asset(asset.id, live_db, owner)
    assert exc.value.status_code == 404
    assert not gone(live_db, Asset, asset.id)
    assert bucket == {"objects": [], "prefixes": []}


def test_purging_a_video_needs_the_right_to_publish(live_db, seed, bucket):
    owner = seed.user()
    reviewer = seed.user()
    outsider = seed.user()
    project = seed.project(owner)
    seed.member(project, reviewer, ProjectRole.reviewer)
    asset = seed.asset(project, owner)
    seed.version(asset, owner, s3_keys=True)
    seed.trash(asset)

    for person in (reviewer, outsider):
        with pytest.raises(HTTPException) as exc:
            hls_ingest.purge_asset(asset.id, live_db, person)
        assert exc.value.status_code == 403
    assert not gone(live_db, Asset, asset.id)
    assert bucket == {"objects": [], "prefixes": []}


def test_a_file_another_video_still_plays_is_kept(live_db, seed, bucket):
    """Two rows naming the same files (a copied video) must not lose them both."""
    owner = seed.user()
    project = seed.project(owner)
    trashed = seed.asset(project, owner, name="copia")
    survivor = seed.asset(project, owner, name="original")
    v_trashed, mf_trashed = seed.version(trashed, owner)
    _, mf_survivor = seed.version(survivor, owner)
    shared = f"processed/{uuid.uuid4()}"
    mf_trashed.s3_key_processed = shared
    mf_survivor.s3_key_processed = shared
    live_db.flush()
    seed.trash(trashed)

    result = hls_ingest.purge_asset(trashed.id, live_db, owner)

    assert shared not in bucket["prefixes"], "el vídeo que sigue vivo conserva sus archivos"
    assert f"raw/{v_trashed.id}" in bucket["objects"], "lo que solo era suyo sí se borra"
    assert result["kept_shared_objects"] == 1
    assert gone(live_db, Asset, trashed.id)


# --- Folders --------------------------------------------------------------

def test_purging_a_folder_takes_everything_inside(live_db, seed, bucket):
    owner = seed.user()
    project = seed.project(owner)
    top = folder_in(live_db, project, owner, "Módulo")
    inner = folder_in(live_db, project, owner, "Semana 1", parent=top)
    outside = seed.asset(project, owner, name="fuera")
    seed.version(outside, owner, s3_keys=True)
    inside = seed.asset(project, owner, name="dentro")
    inside.folder_id = inner.id
    v_inside, _ = seed.version(inside, owner, s3_keys=True)
    seed.trash(top, inner, inside)

    result = hls_ingest.purge_folder(top.id, live_db, owner)

    assert result["folder_id"] == top.id and result["project_id"] == project.id
    assert result["deleted_folders"] == 2 and result["deleted_assets"] == 1
    assert gone(live_db, Folder, top.id) and gone(live_db, Folder, inner.id)
    assert gone(live_db, Asset, inside.id) and gone(live_db, AssetVersion, v_inside.id)
    assert not gone(live_db, Asset, outside.id), "lo que estaba fuera de la carpeta sigue"
    assert bucket["prefixes"] == [f"processed/{v_inside.id}/"]


def test_a_live_folder_cannot_be_purged(live_db, seed, bucket):
    owner = seed.user()
    project = seed.project(owner)
    folder = folder_in(live_db, project, owner)
    with pytest.raises(HTTPException) as exc:
        hls_ingest.purge_folder(folder.id, live_db, owner)
    assert exc.value.status_code == 404
    assert not gone(live_db, Folder, folder.id)


# --- Projects -------------------------------------------------------------

def test_purging_a_project_is_for_its_owner(live_db, seed, bucket):
    owner = seed.user()
    editor = seed.user()
    project = seed.project(owner)
    seed.member(project, editor, ProjectRole.editor)
    asset = seed.asset(project, owner)
    v, _ = seed.version(asset, owner, s3_keys=True)
    seed.trash(project)

    with pytest.raises(HTTPException) as exc:
        hls_ingest.purge_project(project.id, live_db, editor)
    assert exc.value.status_code == 404
    assert not gone(live_db, Project, project.id)

    result = hls_ingest.purge_project(project.id, live_db, owner)
    assert result["project_id"] == project.id
    assert gone(live_db, Project, project.id) and gone(live_db, Asset, asset.id)
    assert f"processed/{v.id}/" in bucket["prefixes"]


# --- Cancelled uploads ----------------------------------------------------

def start_upload(db, project, owner, monkeypatch, asset_id=None):
    monkeypatch.setattr(ingest.settings, "hls_ingest_allow_unsafe_put", True)
    monkeypatch.setattr(ingest.settings, "max_upload_bytes", 0)
    body = InitiateIngest(project_id=project.id, asset_name="clip", original_filename="clip.mp4",
                          total_bytes=10, file_count=2)
    if asset_id:
        return ingest.initiate_version(asset_id, body, db, owner)
    return ingest.initiate(body, db, owner)


def test_cancelling_a_new_video_leaves_nothing_behind(live_db, seed, bucket, monkeypatch):
    """The segments already sent are deleted by their exact folder, and the
    empty card does not linger in the project."""
    seed.limit(0)
    owner = seed.user()
    project = seed.project(owner)
    started = start_upload(live_db, project, owner, monkeypatch)
    asset_id, version_id = started["asset_id"], started["version_id"]
    prefix = build_prefix(project.id, asset_id, version_id)

    assert ingest.abort(VersionRequest(version_id=version_id), live_db, owner).status_code == 204

    assert f"{prefix}/" in bucket["prefixes"], "se borra la carpeta exacta de esa subida"
    assert all(p.startswith(f"{prefix}/") for p in bucket["prefixes"]), bucket["prefixes"]
    assert all(o.startswith(f"{prefix}/") for o in bucket["objects"]), bucket["objects"]
    assert gone(live_db, AssetVersion, version_id)
    assert gone(live_db, Asset, asset_id)


def test_cancelling_a_new_version_keeps_the_video(live_db, seed, bucket, monkeypatch):
    seed.limit(0)
    owner = seed.user()
    project = seed.project(owner)
    asset = seed.asset(project, owner)
    asset.status = AssetStatus.approved
    v1, _ = seed.version(asset, owner, number=1, s3_keys=True)
    started = start_upload(live_db, project, owner, monkeypatch, asset_id=asset.id)
    prefix = build_prefix(project.id, asset.id, started["version_id"])

    ingest.abort(VersionRequest(version_id=started["version_id"]), live_db, owner)

    assert bucket["prefixes"] == [f"{prefix}/"]
    assert gone(live_db, AssetVersion, started["version_id"])
    assert not gone(live_db, Asset, asset.id), "el vídeo con su versión anterior sigue"
    assert not gone(live_db, AssetVersion, v1.id)


def test_a_cancel_that_loses_the_race_with_complete_still_wins(live_db, seed, bucket, monkeypatch):
    """The app pressed cancel while /complete was already on its way: the
    version that finished a moment ago is thrown away with its link."""
    from apps.api.models.share import ShareLink
    from apps.api.schemas.hls_ingest import CompleteIngest

    seed.limit(0)
    owner = seed.user()
    project = seed.project(owner)
    started = start_upload(live_db, project, owner, monkeypatch)
    asset_id, version_id = started["asset_id"], started["version_id"]
    prefix = build_prefix(project.id, asset_id, version_id)
    monkeypatch.setattr(ingest, "_objects", lambda p: [
        {"path": "master.m3u8", "size_bytes": 4}, {"path": "0.ts", "size_bytes": 6}])
    monkeypatch.setattr(ingest, "_validate_hls", lambda p: None)
    assert ingest.complete(CompleteIngest(version_id=version_id), live_db, owner)["status"] == "ready"
    link = ShareLink(asset_id=asset_id, token=uuid.uuid4().hex, created_by=owner.id, title="clip")
    live_db.add(link)
    live_db.flush()

    assert ingest.abort(VersionRequest(version_id=version_id), live_db, owner).status_code == 204

    assert bucket["prefixes"] and all(p.startswith(prefix) for p in bucket["prefixes"]), bucket["prefixes"]
    assert gone(live_db, AssetVersion, version_id)
    assert gone(live_db, Asset, asset_id)
    assert gone(live_db, ShareLink, link.id), "el enlace del vídeo cancelado no queda vivo"


def test_only_the_uploader_can_cancel(live_db, seed, bucket, monkeypatch):
    seed.limit(0)
    owner = seed.user()
    editor = seed.user()
    project = seed.project(owner)
    seed.member(project, editor, ProjectRole.editor)
    started = start_upload(live_db, project, owner, monkeypatch)

    with pytest.raises(HTTPException) as exc:
        ingest.abort(VersionRequest(version_id=started["version_id"]), live_db, editor)
    assert exc.value.status_code == 403
    assert not gone(live_db, AssetVersion, started["version_id"])
    assert bucket == {"objects": [], "prefixes": []}
