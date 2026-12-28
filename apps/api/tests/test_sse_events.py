"""Tests for the SSE event bus's sync emit path and the handlers that use it.

Covers the gap behind #294, where the frontend subscribed to events the backend
never published. These pin what can be checked without a broker: that
publish_sync encodes and routes correctly, that it never propagates a broker
failure into the caller, and that route handlers publish what they change.
"""
import json
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from apps.api.services import event_service

# ── publish_sync ──────────────────────────────────────────────────────────────

def test_publish_sync_sends_typed_envelope_on_the_project_channel():
    """The stream reader parses {"type", "payload"}, so the writer must match it."""
    fake = MagicMock()
    with patch.object(event_service, "_get_sync_redis", return_value=fake):
        assert event_service.publish_sync("proj-1", "new_comment", {"comment_id": "c-1"}) is True

    channel, message = fake.publish.call_args[0]
    assert channel == "project:proj-1"
    assert json.loads(message) == {
        "type": "new_comment",
        "payload": {"comment_id": "c-1"},
    }


def test_publish_sync_accepts_a_uuid_project_id():
    """Call sites pass asset.project_id straight through, which is a UUID."""
    import uuid
    pid = uuid.uuid4()
    fake = MagicMock()
    with patch.object(event_service, "_get_sync_redis", return_value=fake):
        event_service.publish_sync(pid, "approval_updated", {"status": "approved"})

    assert fake.publish.call_args[0][0] == f"project:{pid}"


def test_publish_sync_swallows_a_broker_failure():
    """A live update is not worth failing the request that produced it.

    Every call site publishes after commit, so raising here would turn a
    succeeded write into a 500 for the client.
    """
    fake = MagicMock()
    fake.publish.side_effect = ConnectionError("redis is down")
    with patch.object(event_service, "_get_sync_redis", return_value=fake), \
         patch.object(event_service.logger, "warning") as warn:
        assert event_service.publish_sync("proj-1", "new_comment", {"comment_id": "c-1"}) is False
    # asserted so a regression to a bare `except: pass` fails here rather than
    # leaving a broker outage invisible in production
    assert warn.called


def test_publish_sync_swallows_a_connection_setup_failure():
    """The pool is built lazily, so the first call can fail before publish()."""
    with patch.object(event_service, "_get_sync_redis", side_effect=OSError("no route to host")):
        assert event_service.publish_sync("proj-1", "transcode_failed", {"error": "boom"}) is False


# ── the route handlers actually publish ───────────────────────────────────────

def test_resolve_comment_publishes_the_resulting_state():
    """The endpoint toggles, so the event must carry the state it toggled to."""
    from apps.api.routers import comments as comments_router

    project_id, asset_id, comment_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    comment = SimpleNamespace(id=comment_id, asset_id=asset_id, resolved=False, deleted_at=None)
    asset = SimpleNamespace(id=asset_id, project_id=project_id, deleted_at=None)
    user = SimpleNamespace(id=uuid.uuid4(), name="Alice")

    db = MagicMock()
    db.query.return_value = db
    db.filter.return_value = db
    db.first.return_value = comment

    with patch.object(comments_router, "_get_asset", return_value=asset), \
         patch.object(comments_router, "require_asset_access"), \
         patch.object(comments_router, "_build_comment_response", return_value={}), \
         patch.object(comments_router.event_service, "publish_sync") as pub:
        comments_router.resolve_comment(comment_id, db=db, current_user=user)

    pid, event, payload = pub.call_args[0]
    assert pid == project_id
    assert event == "comment_resolved"
    assert payload == {"comment_id": str(comment_id), "resolved": True}


def test_approve_asset_publishes_approval_updated():
    from apps.api.routers import approvals as approvals_router

    project_id, asset_id = uuid.uuid4(), uuid.uuid4()
    user = SimpleNamespace(id=uuid.uuid4(), name="Alice", email="a@example.com")
    asset = SimpleNamespace(id=asset_id, project_id=project_id, name="clip", created_by=user.id)
    body = SimpleNamespace(version_id=uuid.uuid4(), note=None)

    with patch.object(approvals_router, "_get_asset", return_value=asset), \
         patch.object(approvals_router, "require_project_role"), \
         patch.object(approvals_router, "_upsert_approval", return_value=SimpleNamespace()), \
         patch.object(approvals_router.event_service, "publish_sync") as pub:
        approvals_router.approve_asset(asset_id, body, db=MagicMock(), current_user=user)

    pid, event, payload = pub.call_args[0]
    assert pid == project_id
    assert event == "approval_updated"
    assert payload == {
        "asset_id": str(asset_id),
        "user_id": str(user.id),
        "status": "approved",
    }
