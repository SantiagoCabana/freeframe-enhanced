"""The uploads panel hears about desktop work within a second, not a poll later.

PUT /desktop-jobs publishes a bare "something changed" notice on one
instance-wide channel, and GET /events/desktop-jobs streams it to any signed-in
user. The notice carries nothing: the panel refetches GET /me/desktop-jobs,
which is where the per-project permissions live.
"""
import asyncio
import json
import uuid

import pytest
from fastapi import HTTPException

from apps.api.database import SessionLocal
from apps.api.models.project import ProjectRole
from apps.api.models.user import User, UserStatus
from apps.api.routers import desktop_jobs as jobs
from apps.api.routers import events
from apps.api.schemas.desktop_job import DesktopJobBatch
from apps.api.services import event_service
from apps.api.services.auth_service import create_access_token
from apps.api.services.permissions import EVENTS_ACCESS_REVOKED, EVENTS_TOKEN_REVOKED, user_events_denial


class _FakePubSub:
    def __init__(self, broker):
        self.broker = broker
        self.queue: asyncio.Queue = asyncio.Queue()
        self.channels: set[str] = set()

    async def subscribe(self, channel):
        self.channels.add(channel)
        self.broker.subscribers.append(self)

    async def get_message(self, ignore_subscribe_messages=False, timeout=0.0):
        await asyncio.sleep(0)
        try:
            if timeout is None:
                return await self.queue.get()
            if timeout <= 0:
                return self.queue.get_nowait()
            return await asyncio.wait_for(self.queue.get(), timeout)
        except (asyncio.QueueEmpty, asyncio.TimeoutError):
            return None

    async def unsubscribe(self, channel):
        self.channels.discard(channel)

    async def aclose(self):
        pass


class _FakeBroker:
    def __init__(self):
        self.subscribers = []

    def pubsub(self):
        return _FakePubSub(self)

    def publish(self, channel, data):
        for sub in self.subscribers:
            if channel in sub.channels:
                sub.queue.put_nowait({"type": "message", "channel": channel, "data": data})


@pytest.fixture
def broker(monkeypatch):
    b = _FakeBroker()
    monkeypatch.setattr(event_service, "_get_redis", lambda: b)
    monkeypatch.setattr(event_service, "_get_sync_redis", lambda: b)
    monkeypatch.setattr(events.settings, "sse_auth_max_age_seconds", 0.0)
    monkeypatch.setattr(events.settings, "sse_auth_recheck_seconds", 30.0)
    return b


@pytest.fixture
def committed_user():
    s = SessionLocal()
    user = User(id=uuid.uuid4(), email=f"live-{uuid.uuid4().hex[:8]}@example.test", name="Live",
                status=UserStatus.active, is_superadmin=False)
    s.add(user)
    s.commit()
    try:
        yield user.id
    finally:
        s.query(User).filter(User.id == user.id).delete(synchronize_session=False)
        s.commit()
        s.close()


def test_a_report_announces_the_change(live_db, seed, broker):
    owner = seed.user()
    project = seed.project(owner)
    sub = broker.pubsub()
    asyncio.run(sub.subscribe(event_service.DESKTOP_JOBS_CHANNEL))

    jobs.report_jobs(DesktopJobBatch(jobs=[{
        "client_job_id": "j1", "project_id": project.id, "label": "Clase 1", "phase": "uploading",
    }]), live_db, owner)

    message = sub.queue.get_nowait()
    assert json.loads(message["data"]) == {"type": "desktop_jobs_changed", "payload": {}}, \
        "el aviso no lleva nombres ni ids: la web vuelve a pedir la lista con sus permisos"


def test_an_idle_heartbeat_announces_nothing(live_db, seed, broker):
    owner = seed.user()
    sub = broker.pubsub()
    asyncio.run(sub.subscribe(event_service.DESKTOP_JOBS_CHANNEL))

    jobs.report_jobs(DesktopJobBatch(jobs=[]), live_db, owner)

    assert sub.queue.empty()


def test_clearing_the_last_job_is_announced(live_db, seed, broker):
    owner = seed.user()
    project = seed.project(owner)
    jobs.report_jobs(DesktopJobBatch(jobs=[{
        "client_job_id": "j1", "project_id": project.id, "label": "Clase 1", "phase": "cancelled",
    }]), live_db, owner)
    sub = broker.pubsub()
    asyncio.run(sub.subscribe(event_service.DESKTOP_JOBS_CHANNEL))

    jobs.report_jobs(DesktopJobBatch(jobs=[]), live_db, owner)

    assert not sub.queue.empty(), "quitar un trabajo de la lista también se ve al instante"


def test_a_broken_broker_does_not_fail_the_report(live_db, seed, monkeypatch):
    owner = seed.user()
    project = seed.project(owner)

    def down():
        raise ConnectionError("redis is down")

    monkeypatch.setattr(event_service, "_get_sync_redis", down)
    rows = jobs.report_jobs(DesktopJobBatch(jobs=[{
        "client_job_id": "j1", "project_id": project.id, "label": "Clase 1", "phase": "waiting",
    }]), live_db, owner)
    assert len(rows) == 1


def test_a_signed_in_user_receives_the_notice(committed_user, broker):
    async def scenario():
        response = await events.stream_desktop_jobs(token=create_access_token(str(committed_user)),
                                                    credentials=None)
        gen = response.body_iterator
        pending = asyncio.ensure_future(gen.__anext__())
        await asyncio.sleep(0.05)
        assert event_service.publish_desktop_jobs_changed() is True
        chunk = await asyncio.wait_for(pending, 3.0)
        assert chunk.startswith("event: desktop_jobs_changed")
        await gen.aclose()

    asyncio.run(scenario())


def test_the_stream_needs_a_valid_token(broker):
    async def scenario():
        for token in ("not-a-jwt", None):
            with pytest.raises(HTTPException) as exc:
                await events.stream_desktop_jobs(token=token, credentials=None)
            assert exc.value.status_code == 403

    asyncio.run(scenario())
    assert broker.subscribers == []


def test_the_desktop_jobs_route_is_not_taken_for_a_project_id():
    paths = [route.path for route in events.router.routes]
    assert paths.index("/events/desktop-jobs") < paths.index("/events/{project_id}")


def test_account_rules_for_the_instance_stream(live_db, seed):
    user = seed.user()
    assert user_events_denial(live_db, user.id, user.token_version) is None
    assert user_events_denial(live_db, user.id, user.token_version + 1) == EVENTS_TOKEN_REVOKED
    user.status = UserStatus.deactivated
    live_db.flush()
    assert user_events_denial(live_db, user.id, user.token_version) == EVENTS_ACCESS_REVOKED
    assert user_events_denial(live_db, uuid.uuid4(), 1) == EVENTS_ACCESS_REVOKED
