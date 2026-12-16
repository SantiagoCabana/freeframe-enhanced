import uuid
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock

from apps.api.routers import assets, notifications
from apps.api.schemas.asset import AssetUpdate
from apps.api.models.activity import ActivityLog


def test_asset_update_records_actor_and_changed_fields(monkeypatch):
    db = MagicMock()
    user = SimpleNamespace(id=uuid.uuid4())
    asset = SimpleNamespace(id=uuid.uuid4(), project_id=uuid.uuid4(), name='Old')
    db.query.return_value.filter.return_value.first.return_value = asset
    monkeypatch.setattr(assets, 'require_project_role', lambda *args: None)
    monkeypatch.setattr(assets, '_build_asset_response', lambda *args: asset)
    assets.update_asset(asset.id, AssetUpdate(name='New'), db, user)
    entry = db.add.call_args.args[0]
    assert isinstance(entry, ActivityLog)
    assert entry.user_id == user.id and entry.asset_id == asset.id
    assert entry.action == 'asset_updated' and entry.payload == {'fields': ['name']}
    db.commit.assert_called_once()


def test_personal_activity_hides_names_without_access(monkeypatch):
    db = MagicMock()
    user = SimpleNamespace(id=uuid.uuid4())
    entry = SimpleNamespace(id=uuid.uuid4(), asset_id=uuid.uuid4(), action='asset_updated', created_at=datetime.now(timezone.utc))
    query = db.query.return_value
    query.filter.return_value.order_by.return_value.limit.return_value.all.return_value = [entry]
    query.filter.return_value.first.return_value = SimpleNamespace(name='Private')
    monkeypatch.setattr(notifications, 'can_access_asset', lambda *args: False)
    result = notifications.list_my_activity(db, user)
    assert result[0]['asset_name'] is None
    assert 'Private' not in str(result)
