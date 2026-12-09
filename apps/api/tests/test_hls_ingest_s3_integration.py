"""Opt-in integration against the isolated local Postgres and S3 containers only."""
import json
import os
import subprocess
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from apps.api.database import get_db
from apps.api.middleware.auth import get_current_user
from apps.api.models.asset import AssetVersion, ProcessingStatus
from apps.api.routers import hls_ingest_upload as ingest
from apps.api.services import s3_service


pytestmark = pytest.mark.skipif(
    os.environ.get("FREEFRAME_LOCAL_S3_INTEGRATION") != "1",
    reason="requires explicit opt-in to isolated local S3 and Postgres",
)


@pytest.fixture
def local_s3():
    assert os.environ.get("S3_ENDPOINT") == "http://127.0.0.1:32769"
    assert urlsplit(os.environ["DATABASE_URL"]).hostname == "127.0.0.1"
    assert urlsplit(os.environ["DATABASE_URL"]).port == 32768
    assert ingest.settings.s3_storage.lower() != "s3"
    assert not ingest.settings.s3_public_endpoint
    client = s3_service._get_listing_client()
    client.head_bucket(Bucket=ingest.settings.s3_bucket)
    return client


@pytest.fixture
def upload(local_s3, live_db, seed, monkeypatch):
    monkeypatch.setattr(ingest.settings, "hls_ingest_allow_unsafe_put", True)
    monkeypatch.setattr(ingest.settings, "max_upload_bytes", 0)
    seed.limit(0)
    user = seed.user()
    project = seed.project(user)
    app = FastAPI()
    app.include_router(ingest.router)
    app.dependency_overrides[get_db] = lambda: live_db
    app.dependency_overrides[get_current_user] = lambda: user
    api = TestClient(app)
    created_keys = set()

    def run(files, declared=None):
        response = api.post("/hls-ingest/initiate", json={
            "project_id": str(project.id), "asset_name": "test", "original_filename": "test.mp4",
            "total_bytes": declared if declared is not None else sum(map(len, files.values())),
            "file_count": len(files),
        })
        assert response.status_code == 200, response.text
        result = response.json()
        response = api.post("/hls-ingest/presign-batch", json={
            "version_id": result["version_id"],
            "files": [{"path": name, "size_bytes": len(data)} for name, data in files.items()],
        })
        assert response.status_code == 200, response.text
        targets = {target["path"]: target for target in response.json()["targets"]}
        for name in files:
            created_keys.add(result["s3_prefix"] + "/" + name)
        return result, targets

    yield api, live_db, run
    for key in created_keys:
        local_s3.delete_object(Bucket=ingest.settings.s3_bucket, Key=key)


def put(target, data, *, content_type=None, cache_control=None):
    # Electron's main process uses Node fetch with a Buffer and these headers.
    script = """
    let input = ''; process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => input += chunk);
    process.stdin.on('end', async () => {
      const p = JSON.parse(input), body = Buffer.from(p.data, 'base64');
      const response = await fetch(p.url, {method: 'PUT', body, headers: {
        'Content-Type': p.type, 'Cache-Control': p.cache, 'Content-Length': String(body.length)
      }});
      console.log(response.status);
    });
    """
    import base64
    payload = {"url": target["url"], "data": base64.b64encode(data).decode(),
               "type": content_type or target["content_type"],
               "cache": cache_control or target["cache_control"]}
    result = subprocess.run(["node", "-e", script], input=json.dumps(payload), text=True,
                            capture_output=True, check=True, timeout=15)
    return int(result.stdout.strip())


MASTER = b"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\n0/index.m3u8\n"
PLAYLIST = b"#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nseg.ts\n#EXT-X-ENDLIST\n"


def test_node_put_signature_and_complete(upload, local_s3):
    api, db, run = upload
    files = {"master.m3u8": MASTER, "0/index.m3u8": PLAYLIST, "0/seg.ts": b"segment"}
    result, targets = run(files)
    target = targets["master.m3u8"]
    signed = parse_qs(urlsplit(target["url"]).query)["X-Amz-SignedHeaders"][0].split(";")
    assert {"content-length", "content-type", "cache-control", "host"} <= set(signed)
    assert put(target, MASTER, content_type="text/plain") == 403
    assert put(target, MASTER, cache_control="no-store") == 403
    assert put(target, MASTER + b"x") == 403
    for name, data in files.items():
        assert put(targets[name], data) == 200
        head = local_s3.head_object(Bucket=ingest.settings.s3_bucket, Key=result["s3_prefix"] + "/" + name)
        assert head["ContentLength"] == len(data)
        assert head["ContentType"] == targets[name]["content_type"]
        assert head["CacheControl"] == targets[name]["cache_control"]
    response = api.post("/hls-ingest/complete", json={"version_id": result["version_id"]})
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "ready"
    assert db.get(AssetVersion, result["version_id"]).processing_status == ProcessingStatus.ready
    # The signed URL is still usable after completion: ready does not mean immutable.
    assert put(targets["0/seg.ts"], b"changed") == 200
    assert local_s3.get_object(Bucket=ingest.settings.s3_bucket,
                               Key=result["s3_prefix"] + "/0/seg.ts")["Body"].read() == b"changed"


@pytest.mark.parametrize("files,declared", [
    ({"0/seg.ts": b"segment"}, None),
    ({"master.m3u8": b"not a playlist"}, None),
    ({"master.m3u8": b"#EXTM3U\n"}, None),
    ({"master.m3u8": b"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmaster.m3u8\n"}, None),
    ({"master.m3u8": b"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n0/index.m3u8\n", "0/index.m3u8": b"#EXTM3U\n#EXTINF:nope,\nseg.ts\n#EXT-X-ENDLIST\n", "0/seg.ts": b"x"}, None),
    ({"master.m3u8": MASTER}, None),
    ({"master.m3u8": MASTER, "0/index.m3u8": PLAYLIST}, None),
    ({"master.m3u8": MASTER, "0/index.m3u8": PLAYLIST, "0/seg.ts": b""}, None),
    ({"master.m3u8": MASTER, "0/index.m3u8": PLAYLIST.replace(b"#EXT-X-ENDLIST\n", b""), "0/seg.ts": b"x"}, None),
    ({"master.m3u8": b"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://example.com/a.m3u8\n"}, None),
    ({"master.m3u8": MASTER, "0/index.m3u8": PLAYLIST, "0/seg.ts": b"x"}, 999),
])
def test_incomplete_packages_never_become_ready(upload, files, declared):
    api, db, run = upload
    result, targets = run(files, declared)
    for name, data in files.items():
        assert put(targets[name], data) == 200
    response = api.post("/hls-ingest/complete", json={"version_id": result["version_id"]})
    assert response.status_code == 409, response.text
    assert db.get(AssetVersion, result["version_id"]).processing_status == ProcessingStatus.uploading
