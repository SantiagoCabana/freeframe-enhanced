"""Admins reach every project; everyone else only what they were added to.

An invited teammate made admin used to see nothing: access is decided by
project membership alone, and being an admin never created one. These tests
pin the rule the workspace module keeps: an admin owns every project (the ones
that exist and the ones created later), a non-admin sees only projects they
were added to, adding people still works, and taking the admin role away
leaves exactly what the person had before.
"""
import pytest
from fastapi import HTTPException

from apps.api.models.project import Project, ProjectMember, ProjectRole
from apps.api.routers import admin as admin_router
from apps.api.routers import auth as auth_router
from apps.api.routers import projects as projects_router
from apps.api.schemas.auth import LoginRequest, UpdateUserRoleRequest
from apps.api.schemas.project import AddProjectMemberRequest, ProjectCreate, UpdateProjectMemberRequest
from apps.api.services import workspace
from apps.api.services.auth_service import hash_password
from apps.api.services.permissions import require_project_role


def live_member(db, project, user):
    return db.query(ProjectMember).filter(
        ProjectMember.project_id == project.id,
        ProjectMember.user_id == user.id,
        ProjectMember.deleted_at.is_(None),
    ).first()


def visible_ids(db, user):
    return {p.id for p in projects_router.list_projects(db, user)}


@pytest.fixture(autouse=True)
def _no_emails(monkeypatch):
    monkeypatch.setattr(projects_router, "send_task_safe", lambda *a, **k: None)


def test_making_someone_admin_opens_every_project(live_db, seed):
    """The reported case: invited, made admin, and still an empty library."""
    owner = seed.user(superadmin=True)
    first = seed.project(owner, name="CLASES")
    second = seed.project(owner, name="MASTER")
    trashed = seed.project(owner, name="Prueba", deleted=True)
    invited = seed.user()
    assert visible_ids(live_db, invited) & {first.id, second.id} == set()

    admin_router.update_user_role(invited.id, UpdateUserRoleRequest(is_admin=True), live_db, owner)

    assert {first.id, second.id} <= visible_ids(live_db, invited)
    for project in (first, second):
        require_project_role(live_db, project.id, invited, ProjectRole.owner)
    # Restoring or purging a trashed project is an owner action too.
    assert live_member(live_db, trashed, invited).role == ProjectRole.owner


def test_a_user_who_is_not_admin_sees_nothing_they_were_not_added_to(live_db, seed):
    owner = seed.user(superadmin=True)
    project = seed.project(owner)
    plain = seed.user()

    assert project.id not in visible_ids(live_db, plain)
    with pytest.raises(HTTPException) as denied:
        projects_router.get_project(project.id, live_db, plain)
    assert denied.value.status_code == 403


def test_adding_a_person_to_a_project_still_works(live_db, seed):
    owner = seed.user(superadmin=True)
    project = seed.project(owner)
    plain = seed.user()

    projects_router.add_project_member(
        project.id, AddProjectMemberRequest(user_id=plain.id, role=ProjectRole.editor), live_db, owner,
    )

    assert visible_ids(live_db, plain) == {project.id}
    require_project_role(live_db, project.id, plain, ProjectRole.editor)
    with pytest.raises(HTTPException):
        require_project_role(live_db, project.id, plain, ProjectRole.owner)


def test_a_project_created_later_reaches_every_admin(live_db, seed):
    creator = seed.user()
    admin = seed.user(superadmin=True)
    workspace.grant_admin(live_db, admin)

    created = projects_router.create_project(ProjectCreate(name="Nuevo"), live_db, creator)

    assert live_member(live_db, created, creator).role == ProjectRole.owner
    assert live_member(live_db, created, admin).role == ProjectRole.owner
    assert created.id in visible_ids(live_db, admin)


def test_an_admin_signing_in_picks_up_projects_they_lacked(live_db, seed):
    """A project that slipped past the grant (made before the role existed, or
    by some other path) shows up on the admin's next sign-in."""
    admin = seed.user(superadmin=True)
    admin.password_hash = hash_password("a-long-password")
    live_db.flush()
    other = seed.user()
    project = seed.project(other)
    assert live_member(live_db, project, admin) is None

    auth_router.login(LoginRequest.model_construct(email=admin.email, password="a-long-password"), live_db)

    assert live_member(live_db, project, admin).role == ProjectRole.owner


def test_signing_in_as_a_plain_user_grants_nothing(live_db, seed):
    plain = seed.user()
    plain.password_hash = hash_password("a-long-password")
    live_db.flush()
    project = seed.project(seed.user())

    auth_router.login(LoginRequest.model_construct(email=plain.email, password="a-long-password"), live_db)

    assert live_member(live_db, project, plain) is None


def test_removing_the_admin_role_restores_what_the_person_had(live_db, seed):
    """Projects they created and projects they were added to stay as they were;
    only what being admin gave them goes away."""
    boss = seed.user(superadmin=True)
    person = seed.user()
    theirs = projects_router.create_project(ProjectCreate(name="Suyo"), live_db, person)
    shared = seed.project(boss, name="Compartido")
    projects_router.add_project_member(
        shared.id, AddProjectMemberRequest(user_id=person.id, role=ProjectRole.viewer), live_db, boss,
    )
    unrelated = seed.project(boss, name="Ajeno")

    admin_router.update_user_role(person.id, UpdateUserRoleRequest(is_admin=True), live_db, boss)
    assert live_member(live_db, shared, person).role == ProjectRole.owner
    assert live_member(live_db, unrelated, person).role == ProjectRole.owner

    admin_router.update_user_role(person.id, UpdateUserRoleRequest(is_admin=False), live_db, boss)

    assert live_member(live_db, theirs, person).role == ProjectRole.owner
    assert live_member(live_db, shared, person).role == ProjectRole.viewer
    assert live_member(live_db, unrelated, person) is None
    assert visible_ids(live_db, person) == {theirs.id, shared.id}


def test_granting_twice_changes_nothing(live_db, seed):
    admin = seed.user(superadmin=True)
    seed.project(seed.user())
    workspace.grant_admin(live_db, admin)
    count = live_db.query(ProjectMember).filter(ProjectMember.user_id == admin.id).count()

    assert workspace.grant_admin(live_db, admin) is False
    assert live_db.query(ProjectMember).filter(ProjectMember.user_id == admin.id).count() == count


def test_an_admin_membership_cannot_be_edited_away(live_db, seed):
    """Changing or removing it would only come back on the next sign-in, so the
    project owner is told to remove the admin role instead."""
    owner = seed.user(superadmin=True)
    project = seed.project(owner)
    admin = seed.user(superadmin=True)
    workspace.grant_admin(live_db, admin)

    with pytest.raises(HTTPException) as changed:
        projects_router.update_project_member(
            project.id, admin.id, UpdateProjectMemberRequest(role=ProjectRole.viewer), live_db, owner,
        )
    assert changed.value.status_code == 400
    with pytest.raises(HTTPException) as removed:
        projects_router.remove_project_member(project.id, admin.id, live_db, owner)
    assert removed.value.status_code == 400
    assert live_member(live_db, project, admin).role == ProjectRole.owner


def test_a_deleted_admin_gets_nothing(live_db, seed):
    ghost = seed.user(superadmin=True, deleted=True)
    project = seed.project(seed.user())

    assert workspace.grant_admin(live_db, ghost) is False
    workspace.grant_project(live_db, project)
    assert live_member(live_db, project, ghost) is None
