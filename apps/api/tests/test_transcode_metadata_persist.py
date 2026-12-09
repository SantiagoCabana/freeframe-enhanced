"""Retired processing must not overwrite video or audio metadata."""
from unittest.mock import patch

import pytest

from apps.api.tasks.transcode_tasks import process_asset


@pytest.mark.parametrize("asset_id,version_id", [
    ("video-asset", "video-version"),
    ("video-asset-with-missing-metadata", "video-version"),
    ("audio-asset", "audio-version"),
])
def test_retired_processing_never_reads_or_overwrites_metadata(asset_id, version_id):
    with patch("apps.api.database.SessionLocal") as database, \
         patch("apps.api.services.s3_service.get_s3_client") as storage, \
         patch("subprocess.run") as encoder:
        with pytest.raises(RuntimeError, match="processing is retired"):
            process_asset.run(asset_id, version_id)
    database.assert_not_called()
    storage.assert_not_called()
    encoder.assert_not_called()


def test_retired_metadata_backfill_cannot_open_database_or_probe_storage():
    from apps.api.tasks.transcode_tasks import backfill_media_metadata

    with patch("apps.api.database.SessionLocal") as database, \
         patch("apps.api.services.s3_service.get_s3_client") as storage, \
         patch("subprocess.run") as probe:
        with pytest.raises(RuntimeError, match="probing is retired"):
            backfill_media_metadata.run()
    database.assert_not_called()
    storage.assert_not_called()
    probe.assert_not_called()
