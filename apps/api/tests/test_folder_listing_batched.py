"""GET /projects/{id}/folders answers a whole level in a fixed number of queries.

Each folder used to cost two count queries, and each folder card then fetched
its folder's full asset list just to draw three covers. The listing now returns
the counts and up to three cover URLs per folder in batched queries.

Real Postgres: the covers come from window functions the mock session cannot run.
"""
from unittest.mock import patch

from sqlalchemy import event

from apps.api.models.asset import AssetType, ProcessingStatus
from apps.api.models.folder import Folder


def _folder(db, project, owner, name, parent=None):
    f = Folder(project_id=project.id, parent_id=parent.id if parent else None, name=name, created_by=owner.id)
    db.add(f)
    db.flush()
    return f


def _in(db, asset, folder):
    asset.folder_id = folder.id
    db.flush()
    return asset


def test_counts_and_covers_come_batched(live_db, seed, as_user):
    owner = seed.user()
    project = seed.project(owner)
    full = _folder(live_db, project, owner, "full")
    empty = _folder(live_db, project, owner, "empty")
    _folder(live_db, project, owner, "child", parent=full)
    for i in range(4):
        _in(live_db, seed.media(project, owner, name=f"clip{i}"), full)
    # A failed newer version must not hide the viewable cover, as on the asset card.
    retried = _in(live_db, seed.asset(project, owner, name="retried"), empty)
    seed.version(retried, owner, number=1, s3_keys=True)
    seed.version(retried, owner, number=2, status=ProcessingStatus.failed, s3_keys=True)
    audio = _in(live_db, seed.media(project, owner, name="song"), empty)
    audio.asset_type = AssetType.audio
    trashed = _in(live_db, seed.media(project, owner, name="gone"), empty)
    seed.trash(trashed)
    for i in range(30):
        _folder(live_db, project, owner, f"extra{i}")

    queries = []
    listener = lambda *a, **k: queries.append(1)
    event.listen(live_db.bind, "before_cursor_execute", listener)
    try:
        with patch("apps.api.routers.folders.generate_presigned_get_url", side_effect=lambda k: f"signed:{k}", create=True):
            resp = as_user(owner).get(f"/projects/{project.id}/folders?parent_id=root")
    finally:
        event.remove(live_db.bind, "before_cursor_execute", listener)

    assert resp.status_code == 200, resp.text
    by_name = {f["name"]: f for f in resp.json()}
    assert len(by_name) == 32
    assert by_name["full"]["item_count"] == 5  # 4 assets + 1 subfolder
    assert len(by_name["full"]["thumbnail_urls"]) == 3
    assert by_name["empty"]["item_count"] == 2  # trashed asset not counted
    retried_v1 = seed.versions_of(retried)[0]
    assert by_name["empty"]["thumbnail_urls"] == [f"signed:processed/{retried_v1.id}/poster.jpg"]
    assert by_name["extra0"] == {**by_name["extra0"], "item_count": 0, "thumbnail_urls": []}
    # Independent of the number of folders: was 2 per folder (60+ here).
    assert len(queries) <= 10, len(queries)
