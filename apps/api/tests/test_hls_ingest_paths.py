import pytest
from fastapi import HTTPException

from apps.api.services.hls_ingest_paths import build_prefix, safe_relative_path


@pytest.mark.parametrize("path", ["master.m3u8", "720p/seg_001.ts", "thumbnail.jpg"])
def test_allowed_paths(path):
    assert safe_relative_path(path) == path


@pytest.mark.parametrize("path", ["../master.m3u8", "/a.ts", "a//b.ts", "a/./b.ts", "a\\b.ts", "secret.mp4", "a\x00.ts"])
def test_unsafe_paths_rejected(path):
    with pytest.raises(HTTPException) as exc:
        safe_relative_path(path)
    assert exc.value.status_code == 400


def test_prefix_matches_existing_ingest_layout():
    assert build_prefix("p", "a", "v") == "processed/p/a/v"
