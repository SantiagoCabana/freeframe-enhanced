"""`head_object_size`: an object's size, None when absent, and no guessing.

Avatars, cover thumbnails and downloads size an object through it, and a missing
object must not be confused with one whose size the store did not report.
"""
import pytest
from unittest.mock import MagicMock
from botocore.exceptions import ClientError

from apps.api.services import s3_service


def _client_error(code: str):
    return ClientError({"Error": {"Code": code, "Message": code}}, "HeadObject")


def test_head_object_size_returns_content_length(monkeypatch):
    fake = MagicMock()
    fake.head_object.return_value = {"ContentLength": 4096}
    monkeypatch.setattr(s3_service, "_get_probe_client", lambda: fake)
    assert s3_service.head_object_size("raw/k") == 4096


def test_head_object_size_returns_none_when_absent(monkeypatch):
    fake = MagicMock()
    fake.head_object.side_effect = _client_error("404")
    monkeypatch.setattr(s3_service, "_get_probe_client", lambda: fake)
    assert s3_service.head_object_size("raw/k") is None


def test_head_object_size_refuses_to_guess_when_no_size_is_reported(monkeypatch):
    """A 200 carrying no ContentLength is an unanswered question, not a missing object.

    HeadObjectOutput has no required members, so botocore omits the key when the
    header is absent -- which happens behind proxies that strip or chunk-encode HEAD
    responses. Subscripting raised KeyError, which is neither a ClientError nor a
    BotoCoreError and so escaped every caller's handling as a 500.
    """
    fake = MagicMock()
    fake.head_object.return_value = {"ETag": '"abc"'}
    monkeypatch.setattr(s3_service, "_get_probe_client", lambda: fake)

    with pytest.raises(s3_service.ObjectSizeUnavailable):
        s3_service.head_object_size("raw/k")
