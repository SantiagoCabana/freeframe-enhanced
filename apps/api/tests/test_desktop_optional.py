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
