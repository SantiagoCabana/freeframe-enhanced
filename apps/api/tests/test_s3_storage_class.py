"""S3_STORAGE_CLASS has to reach every media write, and nothing else (#514).

S3 fixes an object's storage class when the object is created, so the API sends
it on each media object it writes itself. Browser presigned PUTs must not carry
one: boto3 signs it into the URL as a header the browser does not send.

Unset sends nothing at all, because backends disagree on what they accept:
MinIO and Silo refuse everything but STANDARD and REDUCED_REDUNDANCY.
"""
from unittest.mock import MagicMock

import pytest
from pydantic import ValidationError

from apps.api.config import Settings, settings
from apps.api.services import s3_service


def _settings(**overrides):
    base = dict(
        database_url="postgresql://u:p@localhost:5432/db",
        redis_url="redis://localhost:6379/0",
        jwt_secret="test-secret",
    )
    base.update(overrides)
    return Settings(_env_file=None, **base)


# ─────────────────────────────────── the setting

def test_unset_means_no_storage_class():
    assert _settings().s3_storage_class is None


@pytest.mark.parametrize("raw", ["", "   "])
def test_a_blank_value_is_the_same_as_unset(raw):
    # `S3_STORAGE_CLASS=` left in an env file must not send an empty header.
    assert _settings(s3_storage_class=raw).s3_storage_class is None


def test_the_value_is_trimmed_and_upper_cased():
    assert _settings(s3_storage_class=" standard_ia ").s3_storage_class == "STANDARD_IA"


@pytest.mark.parametrize("value", ["EXPRESS_ONEZONE", "STANDARD", "REDUCED_REDUNDANCY", "GLACIER_IR"])
def test_classes_freeframe_can_read_directly_are_accepted(value):
    # No allow-list beyond the archive classes: providers name their own tiers.
    assert _settings(s3_storage_class=value).s3_storage_class == value


@pytest.mark.parametrize("value", ["GLACIER", "glacier", "DEEP_ARCHIVE"])
def test_archive_classes_are_refused_at_startup(value):
    # FreeFrame streams and downloads objects directly; these need a restore first.
    with pytest.raises(ValidationError, match="S3_STORAGE_CLASS"):
        _settings(s3_storage_class=value)


# ─────────────────────────────────── server-side small writes

def _put(monkeypatch, **kwargs):
    monkeypatch.setattr(settings, "s3_storage_class", "STANDARD_IA")
    client = MagicMock()
    monkeypatch.setattr(s3_service, "get_s3_client", lambda: client)
    s3_service.put_object("some/key", b"x", "video/mp4", **kwargs)
    return client.put_object.call_args.kwargs


def test_a_media_put_carries_the_class(monkeypatch):
    assert _put(monkeypatch, media=True)["StorageClass"] == "STANDARD_IA"


def test_any_other_put_stays_on_the_bucket_default(monkeypatch):
    # Project posters go through put_object too, and they are not media.
    assert "StorageClass" not in _put(monkeypatch)


def test_a_browser_presigned_put_never_signs_a_class(monkeypatch):
    """Avatars, logos and posters upload straight from the browser.

    A class in the presign params becomes a signed `x-amz-storage-class` header
    the browser does not send, so every such upload would be refused.
    """
    monkeypatch.setattr(settings, "s3_storage_class", "STANDARD_IA")
    client = MagicMock()
    client.generate_presigned_url.return_value = "https://s3.example.com/x"
    monkeypatch.setattr(s3_service, "_get_presign_client", lambda: client)

    s3_service.generate_presigned_put_url("avatars/u/a.png", "image/png")

    assert "StorageClass" not in client.generate_presigned_url.call_args.kwargs["Params"]
