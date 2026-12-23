"""Admins reach every project; everyone else only what they were added to.

Every permission check in the API reads `project_members`, so instead of
teaching each of them about admins, an admin simply holds an owner membership
in every project. This module keeps those memberships in step:

- `grant_admin` when someone becomes an admin (and on each sign-in, so a
  project created while they were away is never missing);
- `grant_project` when a project is created, for every admin at once;
- `revoke_admin` when the admin role is taken away.

A membership the grant created is flagged `admin_grant`, and a role it raised
remembers the old one in `role_before_admin`. Taking the admin role away undoes
exactly that and nothing more: projects the person created, and projects they
were added to by hand, stay as they were before.

Trashed projects are included on purpose: restoring or purging a project from
the trash is an owner action.
"""
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from ..models.project import Project, ProjectMember, ProjectRole
from ..models.user import User


def _is_admin(user: User) -> bool:
    return bool(user.is_superadmin) and user.deleted_at is None


def _promote(member: ProjectMember) -> bool:
    """Make an existing membership an owner one. True when anything changed."""
    if member.deleted_at is not None:
        member.deleted_at = None
        member.role = ProjectRole.owner
        member.admin_grant = True
        member.role_before_admin = None
        return True
    if member.role != ProjectRole.owner:
        member.role_before_admin = member.role
        member.role = ProjectRole.owner
        return True
    return False


def grant_admin(db: Session, user: User) -> bool:
    """Owner of every project for an admin. True when a row was added or changed."""
    if not _is_admin(user):
        return False
    existing = {
        m.project_id: m
        for m in db.query(ProjectMember).filter(ProjectMember.user_id == user.id).all()
    }
    changed = False
    for (project_id,) in db.query(Project.id).all():
        member = existing.get(project_id)
        if member is None:
            db.add(ProjectMember(
                project_id=project_id,
                user_id=user.id,
                role=ProjectRole.owner,
                admin_grant=True,
            ))
            changed = True
        elif _promote(member):
            changed = True
    if changed:
        db.flush()
    return changed


def grant_project(db: Session, project: Project) -> None:
    """Every admin joins a new project as owner."""
    admins = db.query(User).filter(
        User.is_superadmin.is_(True),
        User.deleted_at.is_(None),
    ).all()
    existing = {
        m.user_id: m
        for m in db.query(ProjectMember).filter(ProjectMember.project_id == project.id).all()
    }
    for admin in admins:
        member = existing.get(admin.id)
        if member is None:
            db.add(ProjectMember(
                project_id=project.id,
                user_id=admin.id,
                role=ProjectRole.owner,
                admin_grant=True,
            ))
        else:
            _promote(member)
    db.flush()


def revoke_admin(db: Session, user: User) -> None:
    """Undo what `grant_admin` did; leave created and hand-added projects alone."""
    now = datetime.now(timezone.utc)
    for member in db.query(ProjectMember).filter(ProjectMember.user_id == user.id).all():
        if member.admin_grant:
            if member.deleted_at is None:
                member.deleted_at = now
            member.admin_grant = False
            member.role_before_admin = None
        elif member.role_before_admin is not None:
            member.role = member.role_before_admin
            member.role_before_admin = None
    db.flush()
