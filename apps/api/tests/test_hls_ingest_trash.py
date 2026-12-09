import uuid
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

from apps.api.config import settings
from apps.api.models.project import Project, ProjectMember, ProjectRole, ProjectType
from apps.api.models.user import User
from apps.api.routers.hls_ingest import deleted_projects, restore_project


def test_project_trash_requires_owner_and_restores_only_owned(real_db, monkeypatch):
    monkeypatch.setattr(settings, "soft_delete_retention_days", 30)
    owner = User(email=f"trash-{uuid.uuid4()}@test.local", name="owner")
    other = User(email=f"trash-{uuid.uuid4()}@test.local", name="other")
    real_db.add_all([owner, other]); real_db.flush()
    project = Project(name="Deleted", project_type=ProjectType.personal, created_by=owner.id,
                      deleted_at=datetime.now(timezone.utc) - timedelta(days=1))
    real_db.add(project); real_db.flush()
    real_db.add(ProjectMember(project_id=project.id, user_id=owner.id, role=ProjectRole.owner))
    real_db.flush()
    assert len(deleted_projects(db=real_db, current_user=owner)["projects"]) == 1
    assert deleted_projects(db=real_db, current_user=other)["projects"] == []
    with pytest.raises(HTTPException) as exc:
        restore_project(project.id, db=real_db, current_user=other)
    assert exc.value.status_code == 404
    # Avoid committing the fixture's outer transaction.
    real_db.commit = real_db.flush
    assert restore_project(project.id, db=real_db, current_user=owner)["id"] == project.id
    assert project.deleted_at is None


@pytest.mark.parametrize("days,visible", [(30, False), (0, True)])
def test_project_retention_and_disabled_collector(real_db, monkeypatch, days, visible):
    monkeypatch.setattr(settings, "soft_delete_retention_days", days)
    owner = User(email=f"retention-{uuid.uuid4()}@test.local", name="owner")
    real_db.add(owner); real_db.flush()
    project = Project(name="Old", project_type=ProjectType.personal, created_by=owner.id,
                      deleted_at=datetime.now(timezone.utc) - timedelta(days=90))
    real_db.add(project); real_db.flush()
    real_db.add(ProjectMember(project_id=project.id, user_id=owner.id, role=ProjectRole.owner))
    real_db.flush()
    assert bool(deleted_projects(db=real_db, current_user=owner)["projects"]) is visible
    if visible:
        real_db.commit = real_db.flush
        assert restore_project(project.id, db=real_db, current_user=owner)["id"] == project.id
    else:
        with pytest.raises(HTTPException) as exc:
            restore_project(project.id, db=real_db, current_user=owner)
        assert exc.value.status_code == 404
