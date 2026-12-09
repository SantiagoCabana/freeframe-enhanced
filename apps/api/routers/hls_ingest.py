"""Electron's Ingest-compatible endpoints, served by the FreeFrame API."""
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import text
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.user import User
from ..config import settings
from ..models.project import Project, ProjectMember, ProjectRole

router = APIRouter(prefix="/hls-ingest", tags=["hls-ingest"])


@router.get("/projects/trash")
def deleted_projects(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    days = max(0, settings.soft_delete_retention_days)
    query = db.query(Project).join(ProjectMember, ProjectMember.project_id == Project.id).filter(
        ProjectMember.user_id == current_user.id, ProjectMember.role == ProjectRole.owner,
        ProjectMember.deleted_at.is_(None), Project.deleted_at.isnot(None),
    )
    if days:
        query = query.filter(Project.deleted_at >= datetime.now(timezone.utc) - timedelta(days=days))
    projects = query.order_by(Project.deleted_at.desc()).all()
    return {"retention_days": days, "purged_asset_ids": [], "purged_folder_ids": [],
            "projects": [{"id": p.id, "name": p.name, "role": "owner", "deleted_at": p.deleted_at}
                         for p in projects]}


@router.post("/projects/{project_id}/restore")
def restore_project(project_id: uuid.UUID, db: Session = Depends(get_db),
                    current_user: User = Depends(get_current_user)):
    project = db.query(Project).join(ProjectMember, ProjectMember.project_id == Project.id).filter(
        Project.id == project_id, Project.deleted_at.isnot(None),
        ProjectMember.user_id == current_user.id, ProjectMember.role == ProjectRole.owner,
        ProjectMember.deleted_at.is_(None),
    ).with_for_update(of=Project).first()
    if project is None:
        raise HTTPException(status_code=404, detail="Deleted project not found or owner role required")
    days = max(0, settings.soft_delete_retention_days)
    if days and project.deleted_at < datetime.now(timezone.utc) - timedelta(days=days):
        raise HTTPException(status_code=404, detail="Deleted project not found or owner role required")
    project.deleted_at = None
    db.commit()
    return {"id": project.id, "name": project.name, "role": "owner"}


@router.get("/search")
def search(q: str = Query(..., max_length=120), db: Session = Depends(get_db),
           current_user: User = Depends(get_current_user)):
    term = q.strip()
    if len(term) < 2:
        raise HTTPException(status_code=422, detail="q must contain at least 2 characters")
    rows = db.execute(text("""
        WITH RECURSIVE folder_paths AS (
          SELECT f.id, f.project_id, f.parent_id, f.name,
                 jsonb_build_array(jsonb_build_object('id', f.id, 'name', f.name)) AS path
          FROM folders f WHERE f.deleted_at IS NULL AND f.parent_id IS NULL
          UNION ALL
          SELECT f.id, f.project_id, f.parent_id, f.name,
                 fp.path || jsonb_build_object('id', f.id, 'name', f.name)
          FROM folders f JOIN folder_paths fp ON fp.id = f.parent_id
          WHERE f.deleted_at IS NULL AND f.project_id = fp.project_id
        ), accessible AS (
          SELECT DISTINCT p.id, p.name, p.created_at AS updated_at
          FROM projects p LEFT JOIN project_members pm ON pm.project_id = p.id
            AND pm.user_id = :user_id AND pm.deleted_at IS NULL
          WHERE p.deleted_at IS NULL AND (p.created_by = :user_id OR pm.user_id IS NOT NULL)
        )
        SELECT * FROM (
          SELECT 'project' AS kind, p.id, p.name, '' AS status, p.id AS project_id,
                 p.name AS project_name, NULL::uuid AS folder_id, NULL::text AS folder_name,
                 '[]'::jsonb AS folder_path, p.updated_at, 0 AS rank
          FROM accessible p WHERE p.name ILIKE :term
          UNION ALL
          SELECT 'folder', f.id, f.name, '', f.project_id, p.name, f.id, f.name,
                 f.path, p.updated_at, 1
          FROM folder_paths f JOIN accessible p ON p.id = f.project_id WHERE f.name ILIKE :term
          UNION ALL
          SELECT 'video', a.id, a.name, a.status::text, a.project_id, p.name, a.folder_id,
                 f.name, COALESCE(f.path, '[]'::jsonb), a.updated_at, 2
          FROM assets a JOIN accessible p ON p.id = a.project_id
          LEFT JOIN folder_paths f ON f.id = a.folder_id AND f.project_id = a.project_id
          WHERE a.deleted_at IS NULL AND a.asset_type = 'video' AND a.name ILIKE :term
        ) results ORDER BY rank, updated_at DESC LIMIT 30
    """), {"user_id": current_user.id, "term": f"%{term}%"}).mappings().all()
    return {"results": [dict(row) for row in rows]}
