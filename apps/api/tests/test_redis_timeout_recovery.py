from unittest.mock import patch

import redis

from apps.api.services import redis_service


def test_redis_client_has_bounded_timeouts(monkeypatch):
    monkeypatch.setattr(redis_service, "_redis_client", None)
    with patch.object(redis_service.redis, "from_url") as factory:
        redis_service.get_redis()
    assert factory.call_args.kwargs["socket_timeout"] == 2.0
    assert factory.call_args.kwargs["socket_connect_timeout"] == 2.0


def test_only_timeout_pauses_global_limiter(monkeypatch):
    monkeypatch.setattr(redis_service, "_limiter_paused_until", 0.0)
    monkeypatch.setattr(redis_service.time, "monotonic", lambda: 100.0)
    redis_service.pause_limiter_after(redis.exceptions.ConnectionError())
    assert not redis_service.limiter_paused()
    redis_service.pause_limiter_after(redis.exceptions.TimeoutError())
    assert redis_service.limiter_paused()
    monkeypatch.setattr(redis_service.time, "monotonic", lambda: 111.0)
    assert not redis_service.limiter_paused()


def test_redis_error_handler_returns_retryable_503(client):
    import asyncio
    from apps.api.main import redis_unavailable

    response = asyncio.run(redis_unavailable(None, redis.exceptions.TimeoutError()))
    assert response.status_code == 503
    assert response.headers["Retry-After"] == "5"
