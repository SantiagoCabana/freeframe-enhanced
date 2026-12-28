import uuid
from datetime import timedelta
from unittest.mock import MagicMock

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from apps.api.database import get_db
from apps.api.middleware.auth import get_current_user
from apps.api.models.asset import AssetVersion, MediaFile, ProcessingStatus
from apps.api.models.project import ProjectRole
from apps.api.routers import hls_ingest_upload as ingest
from apps.api.schemas.hls_ingest import CompleteIngest, InitiateIngest, PresignBatch, VersionRequest


def body(project):
    return InitiateIngest(project_id=project.id, asset_name="clip", original_filename="clip.mp4",
                          total_bytes=10, file_count=2)


def test_disabled_and_quota_fail_closed(mock_db, monkeypatch):
    monkeypatch.setattr(ingest.settings, "hls_ingest_allow_unsafe_put", False)
    with pytest.raises(HTTPException) as exc:
        ingest._enabled(mock_db)
    assert exc.value.status_code == 503
    monkeypatch.setattr(ingest.settings, "hls_ingest_allow_unsafe_put", True)
    monkeypatch.setattr(ingest.settings, "max_upload_bytes", 0)
    monkeypatch.setattr(ingest.storage, "get_storage_limit", lambda db: 1)
    with pytest.raises(HTTPException) as exc:
        ingest._enabled(mock_db)
    assert exc.value.status_code == 503


def test_auth_and_path_validation(mock_db, test_user):
    app = FastAPI()
    app.include_router(ingest.router)
    app.dependency_overrides[get_db] = lambda: mock_db
    client = TestClient(app)
    assert client.post("/hls-ingest/presign-batch", json={}).status_code in (401, 403)
    app.dependency_overrides[get_current_user] = lambda: test_user
    response = client.post("/hls-ingest/presign-batch", json={"version_id": str(uuid.uuid4()),
                           "files": [{"path": "../master.m3u8", "size_bytes": 1}]})
    assert response.status_code == 400


def test_postgres_upload_lifecycle(live_db, seed, monkeypatch):
    monkeypatch.setattr(ingest.settings, "hls_ingest_allow_unsafe_put", True)
    monkeypatch.setattr(ingest.settings, "max_upload_bytes", 0)
    seed.limit(0)
    owner = seed.user()
    reviewer = seed.user()
    project = seed.project(owner)
    seed.member(project, reviewer, ProjectRole.reviewer)
    with pytest.raises(HTTPException) as exc:
        ingest.initiate(body(project), live_db, reviewer)
    assert exc.value.status_code == 403
    result = ingest.initiate(body(project), live_db, owner)
    version = live_db.get(AssetVersion, result["version_id"])
    media = live_db.query(MediaFile).filter_by(version_id=version.id).one()
    assert version.processing_status == ProcessingStatus.uploading
    client = MagicMock()
    client.generate_presigned_url.return_value = "https://example.test/upload"
    monkeypatch.setattr(ingest.s3_service, "_get_presign_client", lambda: client)
    batch = PresignBatch(version_id=version.id, files=[{"path": "master.m3u8", "size_bytes": 4}])
    signed = ingest.presign_batch(batch, live_db, owner)
    assert signed["targets"][0]["path"] == "master.m3u8"
    assert client.generate_presigned_url.call_args.kwargs["Params"]["ContentLength"] == 4
    duplicate = PresignBatch(version_id=version.id, files=[
        {"path": "0.ts", "size_bytes": 1}, {"path": "0.ts", "size_bytes": 1}])
    with pytest.raises(HTTPException) as exc:
        ingest.presign_batch(duplicate, live_db, owner)
    assert exc.value.status_code == 400
    with pytest.raises(HTTPException) as exc:
        ingest.uploaded(version.id, live_db, reviewer)
    assert exc.value.status_code == 403
    monkeypatch.setattr(ingest, "_objects", lambda prefix: [{"path": "master.m3u8", "size_bytes": 4}])
    with pytest.raises(HTTPException) as exc:
        ingest.complete(CompleteIngest(version_id=version.id), live_db, owner)
    assert exc.value.status_code == 409
    assert version.processing_status == ProcessingStatus.uploading
    monkeypatch.setattr(ingest, "_objects", lambda prefix: [
        {"path": "master.m3u8", "size_bytes": 4}, {"path": "0.ts", "size_bytes": 6}])
    monkeypatch.setattr(ingest, "_validate_hls", lambda prefix: None)
    assert ingest.complete(CompleteIngest(version_id=version.id), live_db, owner)["status"] == "ready"
    assert media.s3_key_processed == result["s3_prefix"]
    # The desktop repeats /complete when a network drop eats the response:
    # the answer is the same and nothing is validated or rewritten again.
    monkeypatch.setattr(ingest, "_validate_hls", lambda prefix: pytest.fail("revalidated"))
    again = ingest.complete(CompleteIngest(version_id=version.id), live_db, owner)
    assert again["status"] == "ready" and str(again["version_id"]) == str(version.id)
    # Long after completing, the version belongs to the library: abort refuses.
    version.ready_at = version.ready_at - ingest.DISCARD_FRESH_WINDOW - timedelta(seconds=1)
    live_db.flush()
    with pytest.raises(HTTPException) as exc:
        ingest.abort(VersionRequest(version_id=version.id), live_db, owner)
    assert exc.value.status_code == 409
    second = ingest.initiate_version(result["asset_id"], body(project), live_db, owner)
    assert live_db.get(AssetVersion, second["version_id"]).version_number == 2
    assert ingest.abort(VersionRequest(version_id=second["version_id"]), live_db, owner).status_code == 204
