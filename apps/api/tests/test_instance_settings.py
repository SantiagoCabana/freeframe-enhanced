"""Tests for instance_settings model, storage service, router, and cap enforcement."""
from apps.api.models.instance_settings import InstanceSettings


def test_instance_settings_table_shape():
    cols = InstanceSettings.__table__.columns
    assert InstanceSettings.__tablename__ == "instance_settings"
    assert "storage_limit_bytes" in cols
    # 0 = unlimited default
    assert cols["storage_limit_bytes"].server_default.arg == "0"
    assert cols["storage_limit_bytes"].nullable is False


from unittest.mock import MagicMock
from apps.api.services import storage as storage_service


def test_get_storage_limit_no_row_is_unlimited(mock_db):
    mock_db.first.return_value = None
    assert storage_service.get_storage_limit(mock_db) == 0


def test_get_storage_limit_reads_row(mock_db):
    mock_db.first.return_value = MagicMock(storage_limit_bytes=5_000)
    assert storage_service.get_storage_limit(mock_db) == 5_000


def test_put_settings_requires_admin(client, auth_headers, mock_db, test_user):
    test_user.is_superadmin = False
    r = client.put("/instance/settings", headers=auth_headers, json={"storage_limit_bytes": 1000})
    assert r.status_code == 403


def test_put_settings_admin_updates(client, auth_headers, mock_db, test_user, monkeypatch):
    test_user.is_superadmin = True
    mock_db.first.return_value = None                     # get_or_create → creates row
    monkeypatch.setattr(storage_service, "instance_storage_used_bytes", lambda db: 42)

    def _refresh(obj):
        obj.storage_limit_bytes = getattr(obj, "storage_limit_bytes", 0)
    mock_db.refresh.side_effect = _refresh

    r = client.put("/instance/settings", headers=auth_headers, json={"storage_limit_bytes": 9000})
    assert r.status_code == 200
    body = r.json()
    assert body["storage_limit_bytes"] == 9000
    assert body["storage_used_bytes"] == 42


def test_put_settings_rejects_negative(client, auth_headers, mock_db, test_user):
    test_user.is_superadmin = True
    r = client.put("/instance/settings", headers=auth_headers, json={"storage_limit_bytes": -1})
    assert r.status_code == 422


def test_put_settings_rejects_over_bigint_max(client, auth_headers, mock_db, test_user):
    test_user.is_superadmin = True
    # 2**63 exceeds PostgreSQL BigInteger; reject at validation (422), never overflow into a 500.
    r = client.put("/instance/settings", headers=auth_headers, json={"storage_limit_bytes": 9223372036854775808})
    assert r.status_code == 422


def test_get_settings_member(client, auth_headers, mock_db, test_user, monkeypatch):
    test_user.is_superadmin = False
    mock_db.first.return_value = MagicMock(storage_limit_bytes=8000)
    monkeypatch.setattr(storage_service, "instance_storage_used_bytes", lambda db: 100)
    r = client.get("/instance/settings", headers=auth_headers)
    assert r.status_code == 200
    assert r.json() == {"storage_limit_bytes": 8000, "storage_used_bytes": 100}


def test_get_settings_no_row_is_read_only_and_unlimited(client, auth_headers, mock_db, test_user, monkeypatch):
    # No row exists yet — GET must NOT create one; it should default to unlimited (0).
    test_user.is_superadmin = False
    mock_db.first.return_value = None
    monkeypatch.setattr(storage_service, "instance_storage_used_bytes", lambda db: 100)
    r = client.get("/instance/settings", headers=auth_headers)
    assert r.status_code == 200
    assert r.json() == {"storage_limit_bytes": 0, "storage_used_bytes": 100}
    mock_db.add.assert_not_called()
    mock_db.commit.assert_not_called()


# ── allow_original_downloads ────────────────────────────────────────────────
# Off by default: before there was a choice, people outside a project could only
# download the transcode, and an upgrade must not change that on its own.

def test_original_downloads_are_off_by_default():
    col = InstanceSettings.__table__.columns["allow_original_downloads"]
    assert col.server_default.arg == "false"
    assert col.nullable is False


def test_admin_can_turn_original_downloads_on(client, auth_headers, mock_db, test_user, monkeypatch):
    test_user.is_superadmin = True
    row = MagicMock(storage_limit_bytes=0, allow_original_downloads=False)
    mock_db.first.return_value = row
    monkeypatch.setattr(storage_service, "instance_storage_used_bytes", lambda db: 0)

    r = client.put("/instance/settings", headers=auth_headers, json={"allow_original_downloads": True})

    assert r.status_code == 200, r.text
    assert row.allow_original_downloads is True
    assert r.json()["allow_original_downloads"] is True
    assert storage_service.get_allow_original_downloads(mock_db) is True


def test_a_member_cannot_change_or_see_original_downloads(
    client, auth_headers, mock_db, test_user, monkeypatch,
):
    mock_db.first.return_value = MagicMock(
        storage_limit_bytes=0, allow_original_downloads=True,
    )
    monkeypatch.setattr(storage_service, "instance_storage_used_bytes", lambda db: 0)
    test_user.is_superadmin = False

    assert client.put(
        "/instance/settings", headers=auth_headers, json={"allow_original_downloads": False}
    ).status_code == 403
    assert "allow_original_downloads" not in client.get(
        "/instance/settings", headers=auth_headers).json()
