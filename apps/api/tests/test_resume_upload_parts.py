"""Retired resume contracts and historical multipart safety checks."""
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from botocore.exceptions import ClientError, EndpointConnectionError

import apps.api.routers.upload as upload_module
from apps.api.models.asset import ProcessingStatus
from apps.api.routers.upload import _held_part_numbers, _pinned_chunk_size
from apps.api.schemas.upload import CHUNK_SIZE_BYTES
from apps.api.services.s3_service import (
    MultipartListingUnsupported, MultipartUploadGone,
)

MB = 1024 * 1024
CHUNK = 10 * MB
# 23 MB is two full parts and a 3 MB remainder, so the final part is a different
# size from its siblings -- which is the case a uniform size check gets wrong.
TOTAL = 23 * MB


def _listing(*pairs) -> list[dict]:
    """(part number, size) pairs as ListParts reports them."""
    return [
        {"PartNumber": number, "ETag": f'"etag-{number}"', "Size": size}
        for number, size in pairs
    ]


# ------------------------------------------------------------- which parts count

def test_a_full_size_part_counts_as_held():
    assert _held_part_numbers(_listing((1, CHUNK), (2, CHUNK)), CHUNK, TOTAL) == [1, 2]


def test_the_final_part_counts_at_its_own_shorter_size():
    # The remainder is not a chunk, and comparing it against one would make the
    # last part of every upload look missing forever.
    assert _held_part_numbers(_listing((3, 3 * MB)), CHUNK, TOTAL) == [3]


def test_a_short_part_does_not_count():
    # A PUT that was cut off mid-body. S3 accepts it and lists it; completing
    # with it assembles a file with a hole in the middle.
    assert _held_part_numbers(_listing((1, CHUNK), (2, 4 * MB)), CHUNK, TOTAL) == [1]


def test_holes_are_reported_as_holes_rather_than_closed_up():
    # Parts arrive out of order once several are in flight, so what is held is a
    # set and not a prefix. Returning [1, 2] here would re-send a part that is
    # already there and, worse, imply part 3 needs sending when it does not.
    assert _held_part_numbers(_listing((1, CHUNK), (3, 3 * MB)), CHUNK, TOTAL) == [1, 3]


def test_a_part_number_past_the_end_of_the_file_does_not_count():
    # A leftover from an upload of a different length against the same key.
    assert _held_part_numbers(_listing((1, CHUNK), (9, CHUNK)), CHUNK, TOTAL) == [1]


def test_a_part_listed_twice_does_not_count():
    # SeaweedFS keeps both writes of a retried part. Choosing between them needs
    # the ETag comparison this deliberately does not rely on.
    assert _held_part_numbers(_listing((1, CHUNK), (1, CHUNK)), CHUNK, TOTAL) == []


def test_a_part_with_no_reported_size_does_not_count():
    assert _held_part_numbers([{"PartNumber": 1, "ETag": '"a"', "Size": None}], CHUNK, TOTAL) == []


# ------------------------------------------------------------ which chunk size

def test_the_recorded_chunk_size_wins():
    version = SimpleNamespace(chunk_size_bytes=8 * MB)
    assert _pinned_chunk_size(version, _listing((1, CHUNK), (2, CHUNK))) == 8 * MB


def test_an_unrecorded_chunk_size_is_read_back_from_the_parts_held():
    # Rows predating the column. A part whose number is below another held part's
    # cannot be the final one, so its size is a whole chunk.
    version = SimpleNamespace(chunk_size_bytes=None)
    assert _pinned_chunk_size(version, _listing((1, 8 * MB), (2, 3 * MB))) == 8 * MB


def test_an_unrecorded_chunk_size_falls_back_to_the_constant_when_nothing_is_held():
    version = SimpleNamespace(chunk_size_bytes=None)
    assert _pinned_chunk_size(version, []) == CHUNK_SIZE_BYTES
    assert _pinned_chunk_size(version, _listing((1, 5 * MB))) == CHUNK_SIZE_BYTES


# ------------------------------------------------------ retired HTTP contracts

@pytest.mark.parametrize("state", list(ProcessingStatus))
def test_resume_retired_for_every_version_state(client, auth_headers, mock_db, test_user, state):
    version = MagicMock(id=uuid.uuid4(), created_by=test_user.id,
                        processing_status=state, upload_id="secret-upload")
    mock_db.first.return_value = version
    response = client.get(f"/upload/{version.id}/parts", headers=auth_headers)
    assert response.status_code == 410
    assert "retired" in response.json()["detail"]
    assert "secret-upload" not in response.text
    mock_db.query.assert_not_called()
    mock_db.commit.assert_not_called()


def test_resume_requires_authentication(client):
    response = client.get(f"/upload/{uuid.uuid4()}/parts")
    assert response.status_code in (401, 403)


def test_resume_of_another_users_upload_never_discloses_details(client, auth_headers, mock_db):
    version = MagicMock(id=uuid.uuid4(), created_by=uuid.uuid4(), upload_id="secret-upload")
    mock_db.first.return_value = version
    response = client.get(f"/upload/{version.id}/parts", headers=auth_headers)
    assert response.status_code == 410
    assert "secret-upload" not in response.text
    mock_db.query.assert_not_called()
    mock_db.commit.assert_not_called()


def test_initiate_retired_without_allocating_parts(client, auth_headers, mock_db, monkeypatch):
    storage = MagicMock()
    monkeypatch.setattr("apps.api.services.s3_service.get_s3_client", storage)
    response = client.post("/upload/initiate", headers=auth_headers, json={
        "project_id": str(uuid.uuid4()), "asset_name": "clip",
        "original_filename": "clip.mp4", "mime_type": "video/mp4", "file_size_bytes": TOTAL,
    })
    assert response.status_code == 410
    storage.assert_not_called()
    mock_db.add.assert_not_called()
    mock_db.commit.assert_not_called()


# ----------------------------------------------- historical S3 safety contracts

@pytest.mark.parametrize("code,expected", [
    ("NoSuchUpload", MultipartUploadGone), ("NoSuchKey", MultipartUploadGone),
    ("404", MultipartUploadGone), ("NotFound", MultipartUploadGone),
    ("NotImplemented", MultipartListingUnsupported),
    ("MethodNotAllowed", MultipartListingUnsupported),
    ("AccessDenied", ClientError), ("InvalidRequest", ClientError),
])
def test_listing_distinguishes_gone_unsupported_and_other_errors(monkeypatch, code, expected):
    from apps.api.services import s3_service
    storage = MagicMock()
    storage.list_parts.side_effect = ClientError({"Error": {"Code": code}}, "ListParts")
    monkeypatch.setattr(s3_service, "get_s3_client", lambda: storage)
    with pytest.raises(expected):
        s3_service.list_upload_parts("raw/key", "upload-1")


def test_listing_uses_backend_marker_and_sorts_parts(monkeypatch):
    from apps.api.services import s3_service
    storage = MagicMock()
    storage.list_parts.side_effect = [
        {"Parts": _listing((3, 3 * MB)), "IsTruncated": True, "NextPartNumberMarker": 3},
        {"Parts": _listing((1, CHUNK)), "IsTruncated": False},
    ]
    monkeypatch.setattr(s3_service, "get_s3_client", lambda: storage)
    assert s3_service.list_upload_parts("raw/key", "upload-1") == _listing((1, CHUNK), (3, 3 * MB))
    assert storage.list_parts.call_args_list[1].kwargs["PartNumberMarker"] == 3


def test_listing_unreachable_storage_is_not_reported_as_gone(monkeypatch):
    from apps.api.services import s3_service
    storage = MagicMock()
    storage.list_parts.side_effect = EndpointConnectionError(endpoint_url="http://storage")
    monkeypatch.setattr(s3_service, "get_s3_client", lambda: storage)
    with pytest.raises(EndpointConnectionError):
        s3_service.list_upload_parts("raw/key", "upload-1")


def test_listing_stops_when_backend_marker_does_not_advance(monkeypatch):
    from apps.api.services import s3_service
    storage = MagicMock()
    storage.list_parts.return_value = {"IsTruncated": True, "NextPartNumberMarker": 3}
    monkeypatch.setattr(s3_service, "get_s3_client", lambda: storage)
    assert s3_service.list_upload_parts("raw/key", "upload-1") == []
    assert storage.list_parts.call_count == 2


@pytest.mark.parametrize("response,expected", [({"ContentLength": TOTAL}, TOTAL), ({"ContentLength": 0}, 0)])
def test_head_reports_object_size_including_empty_object(monkeypatch, response, expected):
    from apps.api.services import s3_service
    storage = MagicMock()
    storage.head_object.return_value = response
    monkeypatch.setattr(s3_service, "_get_probe_client", lambda: storage)
    assert s3_service.head_object_size("raw/key") == expected


@pytest.mark.parametrize("code", ["NoSuchKey", "404", "NotFound"])
def test_head_only_reports_missing_for_gone_codes(monkeypatch, code):
    from apps.api.services import s3_service
    storage = MagicMock()
    storage.head_object.side_effect = ClientError({"Error": {"Code": code}}, "HeadObject")
    monkeypatch.setattr(s3_service, "_get_probe_client", lambda: storage)
    assert s3_service.head_object_size("raw/key") is None


@pytest.mark.parametrize("error", [
    ClientError({"Error": {"Code": "AccessDenied"}}, "HeadObject"),
    EndpointConnectionError(endpoint_url="http://storage"),
])
def test_head_failures_are_not_reported_as_missing(monkeypatch, error):
    from apps.api.services import s3_service
    storage = MagicMock()
    storage.head_object.side_effect = error
    monkeypatch.setattr(s3_service, "_get_probe_client", lambda: storage)
    with pytest.raises(type(error)):
        s3_service.head_object_size("raw/key")


def test_head_without_size_is_not_reported_as_missing(monkeypatch):
    from apps.api.services import s3_service
    storage = MagicMock()
    storage.head_object.return_value = {}
    monkeypatch.setattr(s3_service, "_get_probe_client", lambda: storage)
    with pytest.raises(s3_service.ObjectSizeUnavailable):
        s3_service.head_object_size("raw/key")


@pytest.mark.parametrize("wrong", ["owner", "upload_id", "key"])
def test_abort_rejects_foreign_historical_upload_before_storage(client, auth_headers, mock_db, test_user, monkeypatch, wrong):
    version = MagicMock(id=uuid.uuid4(), created_by=test_user.id, upload_id="upload-1")
    if wrong == "owner":
        version.created_by = uuid.uuid4()
    media = MagicMock(s3_key_raw="raw/p/a/v/original.mp4")
    mock_db.with_for_update.return_value = mock_db
    mock_db.first.side_effect = [version, None if wrong == "key" else media]
    storage = MagicMock()
    monkeypatch.setattr(upload_module, "abort_multipart_upload", storage)
    response = client.post("/upload/abort", headers=auth_headers, json={
        "version_id": str(version.id), "s3_key": "raw/foreign" if wrong == "key" else media.s3_key_raw,
        "upload_id": "foreign" if wrong == "upload_id" else "upload-1",
    })
    assert response.status_code == (404 if wrong == "key" else 403)
    storage.assert_not_called()
    mock_db.commit.assert_not_called()


def test_abort_unreachable_storage_preserves_upload(client, auth_headers, mock_db, test_user, monkeypatch):
    version = MagicMock(id=uuid.uuid4(), created_by=test_user.id, upload_id="upload-1",
                        processing_status=ProcessingStatus.uploading)
    media = MagicMock(s3_key_raw="raw/p/a/v/original.mp4")
    mock_db.with_for_update.return_value = mock_db
    mock_db.first.side_effect = [version, media]
    storage = MagicMock(side_effect=EndpointConnectionError(endpoint_url="http://storage"))
    monkeypatch.setattr(upload_module, "abort_multipart_upload", storage)
    response = client.post("/upload/abort", headers=auth_headers, json={
        "version_id": str(version.id), "s3_key": media.s3_key_raw, "upload_id": "upload-1",
    })
    assert response.status_code == 503
    assert response.headers["Retry-After"] == "5"
    assert version.processing_status == ProcessingStatus.uploading
    mock_db.commit.assert_not_called()
    mock_db.delete.assert_not_called()


@pytest.mark.parametrize("code,expected", [("NoSuchUpload", 204), ("AccessDenied", 500)])
def test_abort_tolerates_gone_but_not_denied_storage(client, auth_headers, mock_db, test_user, monkeypatch, code, expected):
    version = MagicMock(id=uuid.uuid4(), created_by=test_user.id, upload_id="upload-1",
                        processing_status=ProcessingStatus.uploading)
    media = MagicMock(s3_key_raw="raw/p/a/v/original.mp4")
    mock_db.with_for_update.return_value = mock_db
    mock_db.first.side_effect = [version, media]
    storage = MagicMock(side_effect=ClientError({"Error": {"Code": code}}, "AbortMultipartUpload"))
    monkeypatch.setattr(upload_module, "abort_multipart_upload", storage)
    response = client.post("/upload/abort", headers=auth_headers, json={
        "version_id": str(version.id), "s3_key": media.s3_key_raw, "upload_id": "upload-1",
    })
    assert response.status_code == expected
    storage.assert_called_once_with(media.s3_key_raw, version.upload_id)
    if expected == 204:
        assert version.processing_status == ProcessingStatus.failed
        mock_db.commit.assert_called_once()
    else:
        assert version.processing_status == ProcessingStatus.uploading
        mock_db.commit.assert_not_called()
    mock_db.delete.assert_not_called()
