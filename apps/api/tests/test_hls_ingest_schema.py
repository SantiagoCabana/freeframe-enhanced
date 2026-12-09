import uuid

import pytest
from pydantic import ValidationError

from apps.api.schemas.hls_ingest import InitiateIngest, PresignBatch


def test_initiate_accepts_desktop_contract():
    body = InitiateIngest(project_id=uuid.uuid4(), asset_name="Video", original_filename="a.mp4",
                          total_bytes=1, file_count=1, renditions=[{"playlist_path": "720p/index.m3u8"}])
    assert body.renditions[0].playlist_path == "720p/index.m3u8"


def test_batch_rejects_more_than_500_files():
    with pytest.raises(ValidationError):
        PresignBatch(version_id=uuid.uuid4(), files=[{"path": "a.ts"}] * 501)
