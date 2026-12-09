import uuid

import pytest
from fastapi import HTTPException

from apps.api.models.asset import Asset, AssetType
from apps.api.models.project import Project, ProjectType
from apps.api.models.user import User
from apps.api.routers.hls_ingest import search


def test_search_only_returns_accessible_projects_and_videos(real_db):
    owner = User(email=f"search-{uuid.uuid4()}@test.local", name="owner")
    other = User(email=f"search-{uuid.uuid4()}@test.local", name="other")
    real_db.add_all([owner, other]); real_db.flush()
    own = Project(name="needle project", project_type=ProjectType.personal, created_by=owner.id)
    private = Project(name="needle private", project_type=ProjectType.personal, created_by=other.id)
    real_db.add_all([own, private]); real_db.flush()
    real_db.add(Asset(project_id=own.id, name="needle video", asset_type=AssetType.video, created_by=owner.id))
    real_db.flush()

    results = search(q="needle", db=real_db, current_user=owner)["results"]
    assert [(r["kind"], r["name"]) for r in results] == [
        ("project", "needle project"), ("video", "needle video")
    ]
    assert all(r["project_id"] == own.id for r in results)


def test_search_rejects_short_terms(mock_db, test_user):
    with pytest.raises(HTTPException) as exc:
        search(q=" x ", db=mock_db, current_user=test_user)
    assert exc.value.status_code == 422
    mock_db.execute.assert_not_called()


def test_search_requires_authentication(client):
    assert client.get("/hls-ingest/search?q=needle").status_code in (401, 403)
