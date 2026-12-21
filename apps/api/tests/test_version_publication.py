"""Publishing one version of a video through its existing share links.

A new version of a shared video stays private until someone publishes it: every
share link of that video keeps playing what it played, whatever its "show
versions" setting, and publishing never creates, edits or deletes a link.

Real database, not mocks: the rules are queries.
"""
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException


@pytest.fixture
def world(live_db, seed, monkeypatch):
    import apps.api.routers.comments as comments_module
    import apps.api.routers.share as share_module
    from apps.api.models.share import ShareLink, SharePermission

    monkeypatch.setattr(comments_module.event_service, "publish_sync", lambda *a, **k: True)
    owner = seed.user(name="owner")
    project = seed.project(owner)
    asset = seed.asset(project, owner, name="clip")
    v1, _ = seed.version(asset, owner, number=1, s3_keys=True)
    links = {}
    for show in (False, True):
        link = ShareLink(token=f"tok-{uuid.uuid4()}", created_by=owner.id, asset_id=asset.id,
                         title="clip", permission=SharePermission.comment,
                         allow_download=False, show_versions=show)
        live_db.add(link)
        live_db.flush()
        links[show] = link

    by_token = {link.token: link for link in links.values()}
    resolve = lambda db, token, **kw: by_token[token]
    monkeypatch.setattr(share_module, "validate_share_link_with_session", resolve)
    monkeypatch.setattr(comments_module, "validate_share_link_with_session", resolve)
    monkeypatch.setattr(share_module, "create_hls_token", lambda prefix: "hls-token")
    from apps.api.routers import hls_ingest_upload as ingest
    monkeypatch.setattr(ingest, "_enabled", lambda db: None)
    monkeypatch.setattr(ingest, "_validate_hls", lambda prefix: None)
    monkeypatch.setattr(ingest, "_objects", lambda prefix: [
        {"path": "master.m3u8", "size_bytes": 4}, {"path": "0.ts", "size_bytes": 6}])
    return {"db": live_db, "seed": seed, "owner": owner, "project": project, "asset": asset,
            "v1": v1, "hidden": links[False], "history": links[True]}


def _complete_new_version(w, number):
    """A new version arriving through the desktop ingest `complete` step."""
    from apps.api.models.asset import AssetVersion
    from apps.api.routers import hls_ingest_upload as ingest
    from apps.api.schemas.hls_ingest import CompleteIngest

    version, media = w["seed"].version(w["asset"], w["owner"], number=number, s3_keys=False,
                                       status=_uploading())
    prefix = ingest.build_prefix(w["asset"].project_id, w["asset"].id, version.id)
    media.s3_key_raw = f"{prefix}/master.m3u8"
    media.file_size_bytes = 10
    w["db"].flush()
    result = ingest.complete(CompleteIngest(version_id=version.id), w["db"], w["owner"])
    return w["db"].get(AssetVersion, version.id), result


def _uploading():
    from apps.api.models.asset import ProcessingStatus
    return ProcessingStatus.uploading


def _versions(w, link):
    from apps.api.routers.share import get_share_asset_versions
    return get_share_asset_versions(link.token, w["asset"].id, None, w["db"], None)


def _stream_version(w, link, version_id=None):
    from apps.api.routers.share import _share_media_file
    return _share_media_file(w["db"], link, w["asset"], version_id).version_id


def _links_snapshot(w):
    from apps.api.models.share import ShareLink
    rows = w["db"].query(ShareLink).filter(ShareLink.asset_id == w["asset"].id).order_by(ShareLink.token).all()
    return [(r.id, r.token, r.allow_download, r.show_versions, r.permission, r.deleted_at) for r in rows]


def _publish(w, version, user=None):
    from apps.api.routers.assets import publish_asset_version
    from apps.api.schemas.asset import PublishVersionRequest
    return publish_asset_version(w["asset"].id, PublishVersionRequest(version_id=version.id),
                                 w["db"], user or w["owner"])


def test_a_new_version_stays_private_until_published(world):
    w = world
    before = _links_snapshot(w)
    v2, result = _complete_new_version(w, 2)

    assert result["is_private"] is True and v2.is_private is True
    assert v2.ready_at is not None
    for link in (w["hidden"], w["history"]):
        assert [v.version_number for v in _versions(w, link)] == [1]
        assert _stream_version(w, link) == w["v1"].id
        # Naming the private version explicitly does not reach it either.
        assert _stream_version(w, link, v2.id) == w["v1"].id

    _publish(w, v2)

    assert _stream_version(w, w["hidden"]) == v2.id
    assert [v.version_number for v in _versions(w, w["hidden"])] == [2]
    history = _versions(w, w["history"])
    assert [(v.version_number, v.is_published) for v in history] == [(2, True), (1, False)]
    assert _stream_version(w, w["history"], w["v1"].id) == w["v1"].id
    # Same links, same addresses, same settings.
    assert _links_snapshot(w) == before


def test_publishing_an_older_version_moves_links_back_without_a_fallback(world):
    w = world
    v2, _ = _complete_new_version(w, 2)
    _publish(w, v2)
    _publish(w, w["v1"])
    assert _stream_version(w, w["hidden"]) == w["v1"].id
    assert [v.is_published for v in _versions(w, w["history"])] == [False, True]

    # A published version that disappears is not silently replaced by another one.
    w["v1"].deleted_at = datetime.now(timezone.utc)
    w["db"].flush()
    with pytest.raises(HTTPException) as exc:
        _stream_version(w, w["hidden"])
    assert exc.value.status_code == 404
    assert _versions(w, w["hidden"]) == []


def test_the_first_version_of_a_video_is_public(world, live_db, seed):
    w = world
    fresh = seed.asset(w["project"], w["owner"], name="fresh")
    w2 = dict(w, asset=fresh)
    v1, result = _complete_new_version(w2, 1)
    assert result["is_private"] is False and v1.is_private is False


def test_only_editors_publish_and_only_ready_versions(world):
    from apps.api.models.project import ProjectRole
    w = world
    viewer = w["seed"].user(name="viewer")
    w["seed"].member(w["project"], viewer, ProjectRole.viewer)
    v2, _ = _complete_new_version(w, 2)
    with pytest.raises(HTTPException) as exc:
        _publish(w, v2, user=viewer)
    assert exc.value.status_code == 403
    assert _stream_version(w, w["hidden"]) == w["v1"].id

    pending, _ = w["seed"].version(w["asset"], w["owner"], number=3, status=_uploading())
    with pytest.raises(HTTPException) as exc:
        _publish(w, pending)
    assert exc.value.status_code == 409

    other = w["seed"].asset(w["project"], w["owner"], name="clip")
    foreign, _ = w["seed"].version(other, w["owner"], number=1, s3_keys=True)
    with pytest.raises(HTTPException) as exc:
        _publish(w, foreign)
    assert exc.value.status_code == 404


def test_guest_comments_follow_the_versions_a_link_shows(world):
    from apps.api.models.comment import Comment
    from apps.api.routers.comments import guest_comment, list_share_comments
    from apps.api.schemas.comment import GuestCommentCreate
    w = world
    v2, _ = _complete_new_version(w, 2)
    db = w["db"]
    for version, text in ((w["v1"], "on v1"), (v2, "on private v2")):
        db.add(Comment(asset_id=w["asset"].id, version_id=version.id, author_id=w["owner"].id,
                       body=text, visibility="public"))
    db.flush()

    def bodies(link, **kw):
        return [c.body for c in list_share_comments(link.token, share_session=None, db=db,
                                                     current_user=None, **kw)]

    for link in (w["hidden"], w["history"]):
        assert bodies(link) == ["on v1"]
        assert bodies(link, version_id=v2.id) == []
        with pytest.raises(HTTPException) as exc:
            guest_comment(link.token, GuestCommentCreate(body="sneak", version_id=v2.id, guest_name="G",
                                                         guest_email="g@t.local"),
                          share_session=None, db=db, current_user=None)
        assert exc.value.status_code == 400

    saved = guest_comment(w["hidden"].token, GuestCommentCreate(body="default", guest_name="G",
                                                                guest_email="g@t.local"),
                          share_session=None, db=db, current_user=None)
    assert db.get(Comment, saved.id).version_id == w["v1"].id

    _publish(w, v2)
    assert bodies(w["hidden"]) == ["on private v2"]
    assert sorted(bodies(w["history"])) == ["default", "on private v2", "on v1"]


def test_versions_endpoint_marks_private_and_published(world, as_user):
    w = world
    v2, _ = _complete_new_version(w, 2)
    client = as_user(w["owner"])
    body = client.get(f"/assets/{w['asset'].id}/versions").json()
    flags = {v["version_number"]: (v["is_private"], v["is_published"]) for v in body}
    assert flags == {1: (False, True), 2: (True, False)}

    response = client.put(f"/assets/{w['asset'].id}/published-version", json={"version_id": str(v2.id)})
    assert response.status_code == 200, response.text
    assert response.json()["is_published"] is True
    body = client.get(f"/assets/{w['asset'].id}/versions").json()
    flags = {v["version_number"]: (v["is_private"], v["is_published"]) for v in body}
    assert flags == {1: (False, False), 2: (False, True)}


def test_purging_the_published_version_clears_the_pointer(world, monkeypatch):
    from apps.api.models.asset import Asset
    from apps.api.tasks import cleanup_tasks
    from apps.api.tasks.cleanup_tasks import PurgeCounts, _purge_version
    monkeypatch.setattr(cleanup_tasks, "delete_object", lambda *a, **k: None)
    monkeypatch.setattr(cleanup_tasks, "delete_prefix", lambda *a, **k: None)
    w = world
    v2, _ = _complete_new_version(w, 2)
    _publish(w, v2)
    _purge_version(w["db"], v2.id, PurgeCounts())
    w["db"].expire_all()
    assert w["db"].get(Asset, w["asset"].id).published_version_id is None


# ── Recent videos ─────────────────────────────────────────────────────────────

def _ready_at(version, minutes_ago):
    version.ready_at = datetime.now(timezone.utc) - timedelta(minutes=minutes_ago)


def test_recent_videos_follow_the_newest_ready_version(live_db, seed, as_user):
    from apps.api.models.folder import Folder
    from apps.api.models.share import AssetShare
    owner = seed.user(name="owner")
    viewer = seed.user(name="viewer")
    stranger = seed.user(name="stranger")
    project = seed.project(owner)
    seed.member(project, viewer)

    old = seed.asset(project, owner, name="same name")
    twin = seed.asset(project, owner, name="same name")
    newer = seed.asset(project, owner, name="newer")
    old_v1, _ = seed.version(old, owner, number=1)
    twin_v1, _ = seed.version(twin, owner, number=1)
    newer_v1, _ = seed.version(newer, owner, number=1)
    _ready_at(old_v1, 60)
    _ready_at(twin_v1, 50)
    _ready_at(newer_v1, 30)
    seed.version(seed.asset(project, owner, name="never ready"), owner, status=_uploading())

    trash = Folder(project_id=project.id, name="trash", created_by=owner.id,
                   deleted_at=datetime.now(timezone.utc))
    live_db.add(trash); live_db.flush()
    inner = Folder(project_id=project.id, name="inner", parent_id=trash.id, created_by=owner.id)
    live_db.add(inner); live_db.flush()
    hidden = seed.asset(project, owner, name="in trash")
    hidden.folder_id = inner.id
    seed.version(hidden, owner)

    other_project = seed.project(stranger, name="other")
    elsewhere = seed.asset(other_project, stranger, name="elsewhere")
    seed.version(elsewhere, stranger)
    live_db.add(AssetShare(asset_id=elsewhere.id, shared_with_user_id=viewer.id, shared_by=stranger.id))
    gone = seed.project(owner, name="gone", deleted=True)
    seed.version(seed.asset(gone, owner, name="gone"), owner)
    live_db.flush()

    def names(user):
        response = as_user(user).get("/me/recent-videos")
        assert response.status_code == 200, response.text
        return [(item["id"], item["name"]) for item in response.json()]

    listed = names(viewer)
    ids = [i for i, _ in listed]
    assert str(hidden.id) not in ids
    assert ids[-3:] == [str(newer.id), str(twin.id), str(old.id)]
    assert str(elsewhere.id) in ids
    assert all(name != "gone" for _, name in listed)

    # A new ready version of the oldest video brings it back to the front,
    # and its identical twin stays where it was.
    old_v2, _ = seed.version(old, owner, number=2)
    _ready_at(old_v2, 0)
    live_db.flush()
    ids = [i for i, _ in names(viewer)]
    assert ids.index(str(old.id)) < ids.index(str(newer.id)) < ids.index(str(twin.id))

    assert [i for i, _ in names(stranger)] == [str(elsewhere.id)]
    page = as_user(viewer).get("/me/recent-videos?limit=1&skip=1").json()
    assert [item["id"] for item in page] == [ids[1]]
    assert page[0]["project_name"]
