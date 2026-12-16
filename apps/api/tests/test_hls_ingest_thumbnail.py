import uuid
import importlib
import io
from unittest.mock import MagicMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from apps.api.database import get_db
from apps.api.middleware.auth import get_current_user
from apps.api.models.asset import Asset, AssetType, AssetVersion, FileType, MediaFile, ProcessingStatus
from apps.api.models.desktop_thumbnail_history import DesktopThumbnailHistory
from apps.api.models.project import Project, ProjectMember, ProjectRole, ProjectType
from apps.api.models.user import User
from apps.api.models.activity import ActivityLog
from apps.api.routers import hls_ingest_thumbnail as thumbs


@pytest.fixture
def scenario(real_db, monkeypatch):
    monkeypatch.setattr(thumbs.settings, "hls_ingest_allow_unsafe_put", True)
    DesktopThumbnailHistory.__table__.create(real_db.connection(), checkfirst=True)
    owner = User(email=f"{uuid.uuid4()}@example.com", name="owner")
    reviewer = User(email=f"{uuid.uuid4()}@example.com", name="reviewer")
    outsider = User(email=f"{uuid.uuid4()}@example.com", name="outsider")
    real_db.add_all([owner, reviewer, outsider]); real_db.flush()
    project = Project(name="test", project_type=ProjectType.personal, created_by=owner.id)
    real_db.add(project); real_db.flush()
    real_db.add_all([ProjectMember(project_id=project.id, user_id=owner.id, role=ProjectRole.editor),
                     ProjectMember(project_id=project.id, user_id=reviewer.id, role=ProjectRole.reviewer)])
    asset = Asset(project_id=project.id, name="video", asset_type=AssetType.video, created_by=owner.id)
    real_db.add(asset); real_db.flush()
    version = AssetVersion(asset_id=asset.id, version_number=1, processing_status=ProcessingStatus.ready, created_by=owner.id)
    real_db.add(version); real_db.flush()
    media = MediaFile(version_id=version.id, file_type=FileType.video, original_filename="video.mp4",
                      mime_type="video/mp4", file_size_bytes=1, s3_key_raw="raw",
                      s3_key_thumbnail=f"processed/{project.id}/{asset.id}/{version.id}/thumbnail.jpg")
    real_db.add(media); real_db.flush()
    storage = MagicMock()
    storage.generate_presigned_url.return_value = "https://example.test/upload"
    monkeypatch.setattr(thumbs.s3_service, "_get_presign_client", lambda: storage)
    monkeypatch.setattr(thumbs.s3_service, "generate_presigned_get_url", lambda key, expires: f"https://example.test/{key}")
    monkeypatch.setattr(thumbs.s3_service, "head_object_size", lambda key: 100)
    app = FastAPI(); app.include_router(thumbs.router)
    app.dependency_overrides[get_db] = lambda: real_db
    app.dependency_overrides[get_current_user] = lambda: owner
    return TestClient(app), app, real_db, asset, version, media, reviewer, outsider, storage


def test_thumbnail_signing_disabled_by_default(scenario, monkeypatch):
    client, _, _, asset, _, _, _, _, storage = scenario
    monkeypatch.setattr(thumbs.settings, "hls_ingest_allow_unsafe_put", False)
    assert client.post(f"/hls-ingest/assets/{asset.id}/thumbnail/presign", json={}).status_code == 503
    storage.generate_presigned_url.assert_not_called()


def test_safe_thumbnail_upload_preserves_history(scenario, monkeypatch):
    client, _, db, asset, _, media, _, _, _ = scenario
    monkeypatch.setattr(thumbs.settings, "hls_ingest_allow_unsafe_put", False)
    put = MagicMock()
    monkeypatch.setattr(thumbs.s3_service, "put_object", put)
    image = io.BytesIO()
    Image.new("RGB", (20, 10), "red").save(image, "PNG")
    path = f"/hls-ingest/assets/{asset.id}/thumbnail"
    response = client.post(path + "/upload", files={"file": ("cover.png", image.getvalue(), "image/png")})
    assert response.status_code == 200
    assert put.call_args.kwargs["content_type"] == "image/jpeg"
    assert put.call_args.args[1].startswith(b"\xff\xd8\xff")
    db.refresh(media)
    assert media.s3_key_thumbnail == response.json()["thumbnail_key"]
    history = client.get(path + "/history").json()["thumbnails"]
    assert len(history) == 2 and sum(item["is_active"] for item in history) == 1
    activity = db.query(ActivityLog).filter_by(asset_id=asset.id, action='thumbnail_changed').all()
    assert len(activity) == 1 and activity[0].user_id == asset.created_by


def test_safe_thumbnail_upload_rejects_invalid_and_unauthorized(scenario, monkeypatch):
    client, app, _, asset, _, _, reviewer, _, _ = scenario
    put = MagicMock()
    monkeypatch.setattr(thumbs.s3_service, "put_object", put)
    path = f"/hls-ingest/assets/{asset.id}/thumbnail/upload"
    assert client.post(path, files={"file": ("bad.jpg", b"not an image", "image/jpeg")}).status_code == 400
    assert client.post(path, files={"file": ("large.jpg", b"x" * (thumbs.MAX_BYTES + 1), "image/jpeg")}).status_code == 413
    app.dependency_overrides[get_current_user] = lambda: reviewer
    assert client.post(path, files={"file": ("bad.jpg", b"x", "image/jpeg")}).status_code == 403
    put.assert_not_called()


def test_thumbnail_flow_and_retry(scenario):
    client, _, db, asset, version, media, _, _, storage = scenario
    path = f"/hls-ingest/assets/{asset.id}/thumbnail"
    signed = client.post(path + "/presign", json={}).json()
    assert signed["version_id"] == str(version.id)
    assert storage.generate_presigned_url.call_args.kwargs["Params"]["CacheControl"] == "max-age=86400"
    body = {"version_id": signed["version_id"], "thumbnail_id": signed["thumbnail_id"], "source": "frame"}
    completed = client.post(path + "/complete", json=body)
    assert completed.status_code == 200
    assert client.post(path + "/complete", json=body).status_code == 200
    history = client.get(path + "/history").json()["thumbnails"]
    assert len(history) == 2 and sum(item["is_active"] for item in history) == 1
    generated = next(item for item in history if item["source"] == "generated")
    activated = client.post(path + "/activate", json={"thumbnail_id": generated["id"]})
    assert activated.status_code == 200
    assert activated.json() == {"asset_id": str(asset.id), "version_id": str(version.id),
                                "thumbnail_id": generated["id"], "thumbnail_key": media.s3_key_thumbnail,
                                "size_bytes": 0}
    db.refresh(media)
    assert media.s3_key_thumbnail == f"processed/{asset.project_id}/{asset.id}/{version.id}/thumbnail.jpg"


def test_history_filters_foreign_invalid_and_orphaned_keys(scenario, monkeypatch):
    client, _, db, asset, version, media, _, _, _ = scenario
    prefix = f"processed/{asset.project_id}/{asset.id}/{version.id}"
    other = Asset(project_id=asset.project_id, name="other", asset_type=AssetType.video, created_by=asset.created_by)
    db.add(other); db.flush()
    foreign_version = AssetVersion(asset_id=other.id, version_number=1, created_by=asset.created_by)
    db.add(foreign_version); db.flush()
    valid_id = uuid.uuid4()
    invalid = [
        (f"processed/{asset.project_id}/{other.id}/{foreign_version.id}/thumbnail.jpg", version.id, media.id),
        (f"processed/{asset.project_id}/{asset.id}/{foreign_version.id}/thumbnail.jpg", version.id, media.id),
        (f"{prefix}/../thumbnail.jpg", version.id, media.id),
        (f"{prefix}/thumbnails/not-a-uuid.jpg", version.id, media.id),
        (f"{prefix}/master.m3u8", version.id, media.id),
        (f"{prefix}/thumbnail.jpg", foreign_version.id, media.id),
        (f"{prefix}/thumbnails/{uuid.uuid4()}.jpg", version.id, uuid.uuid4()),
    ]
    entries = [DesktopThumbnailHistory(id=uuid.uuid4(), asset_id=asset.id, version_id=v,
                                       media_file_id=m, object_key=k, size_bytes=1, source="upload", is_active=False)
               for k, v, m in invalid]
    valid = DesktopThumbnailHistory(id=valid_id, asset_id=asset.id, version_id=version.id,
                                    media_file_id=media.id, object_key=f"{prefix}/thumbnails/{valid_id}.jpg",
                                    size_bytes=42, source="upload", is_active=False)
    db.add_all(entries + [valid]); db.flush()
    signed = []
    monkeypatch.setattr(thumbs.s3_service, "generate_presigned_get_url", lambda key, expires: signed.append(key) or key)
    path = f"/hls-ingest/assets/{asset.id}/thumbnail"
    result = client.get(path + "/history")
    assert result.status_code == 200
    assert [item["id"] for item in result.json()["thumbnails"]] == [str(valid_id)]
    assert signed == [valid.object_key]
    original = media.s3_key_thumbnail
    for entry in entries:
        assert client.post(path + "/activate", json={"thumbnail_id": str(entry.id)}).status_code == 404
    db.refresh(media)
    assert media.s3_key_thumbnail == original
    response = client.post(path + "/activate", json={"thumbnail_id": str(valid_id)})
    assert response.json()["size_bytes"] == 42
    assert response.json()["version_id"] == str(version.id)


def test_legacy_cross_version_thumbnail_of_same_asset(scenario):
    client, _, db, asset, version, media, _, _, _ = scenario
    old = AssetVersion(asset_id=asset.id, version_number=0, processing_status=ProcessingStatus.ready, created_by=asset.created_by)
    db.add(old); db.flush()
    # The sidecar records the current version when preserving the previous active key.
    key = f"processed/{asset.project_id}/{asset.id}/{old.id}/thumbnail.jpg"
    item = DesktopThumbnailHistory(id=uuid.uuid4(), asset_id=asset.id, version_id=version.id,
                                   media_file_id=media.id, object_key=key, size_bytes=0,
                                   source="generated", is_active=False)
    db.add(item); db.flush()
    path = f"/hls-ingest/assets/{asset.id}/thumbnail"
    assert [entry["id"] for entry in client.get(path + "/history").json()["thumbnails"]] == [str(item.id)]
    assert client.post(path + "/activate", json={"thumbnail_id": str(item.id)}).status_code == 200
    db.refresh(media)
    assert media.s3_key_thumbnail == key


def test_authorization_and_validation(scenario, monkeypatch):
    client, app, _, asset, version, _, reviewer, outsider, _ = scenario
    path = f"/hls-ingest/assets/{asset.id}/thumbnail"
    for user in (reviewer, outsider):
        app.dependency_overrides[get_current_user] = lambda: user
        for method, suffix, body in (("post", "presign", {}), ("post", "complete", {"version_id": str(version.id), "thumbnail_id": str(uuid.uuid4())}),
                                     ("get", "history", None), ("post", "activate", {"thumbnail_id": str(uuid.uuid4())})):
            assert client.request(method, path + "/" + suffix, json=body).status_code == 403
    app.dependency_overrides.pop(get_current_user)
    assert client.get(path + "/history").status_code in (401, 403)
    app.dependency_overrides[get_current_user] = lambda: scenario[2].query(User).filter(User.id == asset.created_by).one()
    body = {"version_id": str(uuid.uuid4()), "thumbnail_id": str(uuid.uuid4())}
    assert client.post(path + "/complete", json=body).status_code == 409
    body["version_id"] = str(version.id)
    monkeypatch.setattr(thumbs.s3_service, "head_object_size", lambda key: None)
    assert client.post(path + "/complete", json=body).status_code == 409
    monkeypatch.setattr(thumbs.s3_service, "head_object_size", lambda key: thumbs.MAX_BYTES + 1)
    assert client.post(path + "/complete", json=body).status_code == 413
    assert client.post(path + "/activate", json={"thumbnail_id": str(uuid.uuid4())}).status_code == 404


def test_migration_preserves_existing_sidecar_data(real_db):
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    migration = importlib.import_module("apps.api.alembic.versions.a14b6c8d9e01_desktop_thumbnail_history")
    connection = real_db.connection()
    with Operations.context(MigrationContext.configure(connection)):
        migration.upgrade()
        entry = DesktopThumbnailHistory(id=uuid.uuid4(), asset_id=uuid.uuid4(), version_id=uuid.uuid4(),
                                        media_file_id=uuid.uuid4(), object_key=f"old/{uuid.uuid4()}.jpg")
        real_db.add(entry); real_db.flush()
        migration.upgrade()
        migration.downgrade()
        assert real_db.get(DesktopThumbnailHistory, entry.id).object_key == entry.object_key
