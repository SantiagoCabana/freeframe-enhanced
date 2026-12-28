"""A video has to have one file someone can actually download.

The ladder is HLS, so "Download" would only have the raw source to offer. A
version can carry a single-file MP4 (`s3_key_download`), and the download path
serves that, falling back for older videos that never got one.
"""
import uuid
from unittest.mock import MagicMock, patch

from apps.api.models.asset import AssetType

# ─────────────────────────────────── the key the download serves

def _video_asset(mock_db, download_key):
    from apps.api.models.asset import ProcessingStatus

    mock_db.order_by.return_value = mock_db

    asset = MagicMock()
    asset.id = uuid.uuid4()
    asset.project_id = uuid.uuid4()
    asset.asset_type = AssetType.video
    asset.name = "Hero Spot"
    asset.deleted_at = None

    version = MagicMock()
    version.id = uuid.uuid4()
    version.asset_id = asset.id
    version.processing_status = ProcessingStatus.ready
    version.deleted_at = None

    media_file = MagicMock()
    media_file.version_id = version.id
    media_file.s3_key_processed = "processed/p/a/v"
    media_file.s3_key_raw = "raw/p/a/v/original.mov"
    media_file.s3_key_download = download_key
    media_file.s3_key_thumbnail = None
    media_file.original_filename = "Hero Spot.mov"

    mock_db.first.side_effect = [asset, version, media_file]
    return asset


@patch("apps.api.routers.assets.generate_presigned_get_url")
@patch("apps.api.routers.assets.require_asset_access")
def test_a_video_download_serves_the_mp4_rung_not_the_master(
    mock_require_access, mock_presign, client, mock_db, auth_headers,
):
    asset = _video_asset(mock_db, "processed/p/a/v/download.mp4")
    mock_require_access.return_value = None
    mock_presign.return_value = "https://s3.example.com/download.mp4?sig=x"

    response = client.get(
        f"/assets/{asset.id}/stream?download=true", headers=auth_headers
    )

    assert response.status_code == 200, response.text
    assert mock_presign.call_args[0][0] == "processed/p/a/v/download.mp4"
    # ...and the name follows those bytes, not the ProRes the editor uploaded.
    assert mock_presign.call_args.kwargs["download_filename"] == "Hero Spot.mp4"


@patch("apps.api.routers.assets.generate_presigned_get_url")
@patch("apps.api.routers.assets.require_asset_access")
def test_a_video_transcoded_before_the_rung_existed_still_downloads(
    mock_require_access, mock_presign, client, mock_db, auth_headers,
):
    # Every video already on an instance has a NULL column here, and no
    # backfill is coming, so this is the normal case for a long time.
    asset = _video_asset(mock_db, None)
    mock_require_access.return_value = None
    mock_presign.return_value = "https://s3.example.com/original.mov?sig=x"

    response = client.get(
        f"/assets/{asset.id}/stream?download=true", headers=auth_headers
    )

    assert response.status_code == 200, response.text
    assert mock_presign.call_args[0][0] == "raw/p/a/v/original.mov"
    assert mock_presign.call_args.kwargs["download_filename"] == "Hero Spot.mov"


@patch("apps.api.routers.assets.require_asset_access")
def test_watching_a_video_is_untouched_by_any_of_this(
    mock_require_access, client, mock_db, auth_headers,
):
    # The download rung must not become something the player reaches for: it is
    # one file, and playback is the whole reason the ladder exists.
    asset = _video_asset(mock_db, "processed/p/a/v/download.mp4")
    mock_require_access.return_value = None

    response = client.get(f"/assets/{asset.id}/stream", headers=auth_headers)

    assert response.status_code == 200, response.text
    assert response.json()["url"].startswith("/stream/hls/master.m3u8?token=")


@patch("apps.api.routers.share._log_share_activity")
@patch("apps.api.routers.share.generate_presigned_get_url")
@patch("apps.api.routers.share._get_latest_media_file")
@patch("apps.api.routers.share._get_asset")
@patch("apps.api.routers.share.validate_asset_in_share")
@patch("apps.api.routers.share.validate_share_link_with_session")
def test_a_share_link_download_serves_the_mp4_rung_too(
    mock_validate, mock_validate_in_share, mock_get_asset,
    mock_get_latest_media_file, mock_presign, mock_log_activity,
    client, mock_db,
):
    asset_id = uuid.uuid4()

    link = MagicMock()
    link.id = uuid.uuid4()
    link.asset_id = asset_id
    link.allow_download = True
    link.permission = "view"
    link.show_versions = False
    mock_validate.return_value = link
    mock_validate_in_share.return_value = None
    mock_log_activity.return_value = None

    asset = MagicMock()
    asset.id = asset_id
    asset.name = "Hero Spot"
    asset.asset_type = AssetType.video
    asset.project_id = uuid.uuid4()
    mock_get_asset.return_value = asset

    media_file = MagicMock()
    media_file.version_id = uuid.uuid4()
    media_file.s3_key_processed = "processed/p/a/v"
    media_file.s3_key_raw = "raw/p/a/v/original.mov"
    media_file.s3_key_download = "processed/p/a/v/download.mp4"
    media_file.s3_key_thumbnail = None
    media_file.original_filename = "Hero Spot.mov"
    media_file.duration_seconds = 12.0
    mock_get_latest_media_file.return_value = media_file
    mock_presign.return_value = "https://s3.example.com/download.mp4?sig=x"

    response = client.get(f"/share/some-token/stream/{asset_id}?download=true")

    assert response.status_code == 200, response.text
    assert mock_presign.call_args_list[0][0][0] == "processed/p/a/v/download.mp4"
