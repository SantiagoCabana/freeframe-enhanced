import hashlib
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from apps.api.routers import desktop_optional as desktop


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(desktop, "desktop_settings", desktop.DesktopSettings(_env_file=None))
    app = FastAPI()
    app.include_router(desktop.router)
    return TestClient(app)


def test_version_optional_and_validated(client):
    assert client.get('/hls-ingest/desktop-version').status_code == 404
    desktop.desktop_settings.desktop_latest_version = '1.2.3'
    desktop.desktop_settings.desktop_download_url = 'https://drive.google.com.evil.test/file'
    assert client.get('/hls-ingest/desktop-version').status_code == 404
    desktop.desktop_settings.desktop_download_url = 'https://drive.google.com/file'
    desktop.desktop_settings.desktop_release_notes = ' hello\n world '
    assert client.get('/hls-ingest/desktop-version').json() == {
        'version': '1.2.3', 'url': 'https://drive.google.com/file', 'notes': 'hello world'
    }


@pytest.mark.parametrize('frontend, expected', [
    ('https://web.example.test/', 'https://web.example.test'),
    ('https://web.example.test/freeframe', 'https://web.example.test/freeframe'),
    ('http://localhost:3000', 'http://localhost:3000'),
    ('', None),
    ('javascript:alert(1)', None),
    ('https://user:secret@web.example.test', None),
    ('https://web.example.test/?next=evil', None),
])
def test_server_identifies_itself_and_its_web(client, monkeypatch, frontend, expected):
    monkeypatch.setattr(desktop.app_settings, 'frontend_url', frontend)
    response = client.get('/hls-ingest/desktop-server')
    assert response.status_code == 200
    assert response.json() == {'name': 'FreeFrame', 'web_url': expected}


@pytest.mark.parametrize('url', [
    'https://github.com/SantiagoCabana/freeframe-enhanced/releases/latest',
    'https://github.com/SantiagoCabana/freeframe-enhanced/releases/tag/desktop-v1.2.3',
    'https://github.com/SantiagoCabana/freeframe-enhanced/releases/latest/download/FreeFrame-Desktop.exe',
])
def test_version_accepts_this_repository_releases(client, url):
    desktop.desktop_settings.desktop_latest_version = '1.2.3'
    desktop.desktop_settings.desktop_download_url = url
    assert client.get('/hls-ingest/desktop-version').json()['url'] == url


@pytest.mark.parametrize('url', [
    'https://github.com/SantiagoCabana/other-repo/releases/latest',
    'https://github.com/SantiagoCabana/freeframe-enhanced',
    'https://github.com/SantiagoCabana/freeframe-enhanced/archive/main.zip',
    'https://github.com/SantiagoCabana/freeframe-enhanced/releases/../../evil/releases',
    'https://github.com/SantiagoCabana/freeframe-enhanced/releases/latest?x=1',
    'https://github.com.evil.test/SantiagoCabana/freeframe-enhanced/releases/latest',
    'http://github.com/SantiagoCabana/freeframe-enhanced/releases/latest',
    'https://user@github.com/SantiagoCabana/freeframe-enhanced/releases/latest',
])
def test_version_rejects_other_github_urls(client, url):
    desktop.desktop_settings.desktop_latest_version = '1.2.3'
    desktop.desktop_settings.desktop_download_url = url
    assert client.get('/hls-ingest/desktop-version').status_code == 404


RELEASE_TAG = 'https://github.com/SantiagoCabana/freeframe-enhanced/releases/tag/desktop-v1.0.42'


@pytest.fixture
def github(monkeypatch):
    """GitHub's latest-release answer, swappable per test; counts calls."""
    state = {'calls': 0, 'status': 200, 'body': {
        'tag_name': 'desktop-v1.0.42', 'html_url': RELEASE_TAG,
        'body': ' Build 42\n de feat/desktop ', 'draft': False, 'prerelease': False,
    }, 'error': None}

    def fake_get(url, **kwargs):
        state['calls'] += 1
        assert url == desktop._GITHUB_LATEST
        assert kwargs.get('follow_redirects') is False
        if state['error']:
            raise state['error']
        return Mock(status_code=state['status'], json=Mock(return_value=state['body']))

    monkeypatch.setattr(desktop.httpx, 'get', fake_get)
    monkeypatch.setattr(desktop, '_github_cache', {'at': None, 'value': None})
    return state


def test_version_follows_github_only_when_asked(client, github):
    assert client.get('/hls-ingest/desktop-version').status_code == 404
    assert github['calls'] == 0, 'without DESKTOP_VERSION_SOURCE=github the API never calls GitHub'
    desktop.desktop_settings.desktop_version_source = 'github'
    assert client.get('/hls-ingest/desktop-version').json() == {
        'version': '1.0.42', 'url': RELEASE_TAG, 'notes': 'Build 42 de feat/desktop'
    }


def test_version_from_github_is_cached(client, github):
    desktop.desktop_settings.desktop_version_source = 'github'
    for _ in range(3):
        assert client.get('/hls-ingest/desktop-version').json()['version'] == '1.0.42'
    assert github['calls'] == 1


def test_version_prefers_the_newest_source(client, github):
    desktop.desktop_settings.desktop_version_source = 'github'
    desktop.desktop_settings.desktop_latest_version = '1.1.0'
    desktop.desktop_settings.desktop_download_url = 'https://github.com/SantiagoCabana/freeframe-enhanced/releases/latest'
    assert client.get('/hls-ingest/desktop-version').json()['version'] == '1.1.0'
    desktop.desktop_settings.desktop_latest_version = '1.0.9'
    assert client.get('/hls-ingest/desktop-version').json()['version'] == '1.0.42'


@pytest.mark.parametrize('change', [
    {'status': 404},
    {'error': desktop.httpx.ConnectError('down')},
    {'body': {'tag_name': 'v1.0.42', 'html_url': RELEASE_TAG}},
    {'body': {'tag_name': 'desktop-v1.0.42', 'html_url': 'https://github.com/evil/repo/releases/tag/x'}},
    {'body': {'tag_name': 'desktop-v1.0.42', 'html_url': RELEASE_TAG, 'draft': True}},
    {'body': {'tag_name': 'desktop-v1.0.42', 'html_url': RELEASE_TAG, 'prerelease': True}},
    {'body': ['not', 'a', 'release']},
])
def test_version_falls_back_when_github_is_unusable(client, github, change):
    github.update(change)
    desktop.desktop_settings.desktop_version_source = 'github'
    assert client.get('/hls-ingest/desktop-version').status_code == 404
    desktop.desktop_settings.desktop_latest_version = '1.0.10'
    desktop.desktop_settings.desktop_download_url = 'https://github.com/SantiagoCabana/freeframe-enhanced/releases/latest'
    assert client.get('/hls-ingest/desktop-version').json()['version'] == '1.0.10'


def test_version_keeps_the_last_good_answer_when_github_fails(client, github, monkeypatch):
    desktop.desktop_settings.desktop_version_source = 'github'
    assert client.get('/hls-ingest/desktop-version').json()['version'] == '1.0.42'
    github['error'] = desktop.httpx.ConnectError('down')
    monkeypatch.setitem(desktop._github_cache, 'at', desktop.datetime(2000, 1, 1, tzinfo=desktop.timezone.utc))
    assert client.get('/hls-ingest/desktop-version').json()['version'] == '1.0.42'
    assert github['calls'] == 2


def test_alert_auth_validation_and_limits(client, monkeypatch):
    token = 'a' * 40
    body = {'kind': 'Prueba manual', 'state': 'prueba', 'test': True, 'occurredAt': '2026-01-01T00:00:00Z'}
    assert client.post('/alerts/critical', json=body).status_code == 404
    desktop.desktop_settings.critical_alert_token_sha256 = hashlib.sha256(token.encode()).hexdigest()
    assert client.post('/alerts/critical', json=body).status_code == 401
    headers = {'Authorization': f'Bearer {token}'}
    redis = Mock()
    redis.eval.return_value = 1
    monkeypatch.setattr(desktop, 'get_redis', lambda: redis)
    assert client.post('/alerts/critical', json={**body, 'unexpected': 1}, headers=headers).status_code == 422
    assert client.post('/alerts/critical', content=b'x' * 4097, headers=headers).status_code == 413
    assert client.post('/alerts/critical', json=body, headers=headers).json() == {'delivered': False, 'reason': 'not_configured'}
    redis.eval.return_value = 11
    assert client.post('/alerts/critical', json=body, headers=headers).status_code == 429
    redis.eval.side_effect = RuntimeError('secret')
    response = client.post('/alerts/critical', json=body, headers=headers)
    assert response.status_code == 503 and 'secret' not in response.text


def test_delivery_rejects_other_hosts_and_omits_detail(monkeypatch):
    alert = {'kind': 'Prueba manual', 'state': 'prueba', 'occurredAt': '2026-01-01T00:00:00Z', 'detail': 'SECRET'}
    with pytest.raises(ValueError):
        desktop._deliver('https://chat.googleapis.com.evil.test/', alert)
    connection = Mock()
    connection.getresponse.return_value.status = 200
    monkeypatch.setattr(desktop.http.client, 'HTTPSConnection', lambda *args, **kwargs: connection)
    desktop._deliver('https://chat.googleapis.com/v1/spaces/test?key=secret', alert)
    assert 'SECRET' not in connection.request.call_args.args[2]
