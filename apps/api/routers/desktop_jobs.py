"""Conversions and uploads in progress on someone's desktop app.

Publishing a video from the desktop app converts and uploads it on the user's
own machine, which for a long video is hours. Until now that work was invisible
to everyone else: the rest of the team could not tell a video on its way from
one nobody started, and the person running it answered by hand.

The desktop app reports its queue to `PUT /desktop-jobs` while it works, and
the web shows it in the uploads panel through `GET /me/desktop-jobs`: the jobs
of every project the reader can see, whoever is running them.
"""
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends
from sqlalchemy import or_
from sqlalchemy.orm import aliased
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.asset import Asset
from ..models.desktop_job import ACTIVE_PHASES, DesktopJob, DesktopJobPhase
from ..models.folder import Folder
from ..models.project import Project, ProjectMember, ProjectRole
from ..models.user import User
from ..schemas.desktop_job import DesktopJobBatch, DesktopJobResponse
from ..services.event_service import publish_desktop_jobs_changed
from ..services.permissions import require_project_role

router = APIRouter(tags=["desktop-jobs"])

# A job whose last report is older than this is shown as interrupted. The
# desktop app reports every 15 seconds, so this tolerates three missed
# heartbeats before giving up on it: a busy machine or a brief network drop
# must not look like a crash.
STALLED_AFTER = timedelta(seconds=60)
# Finished rows are kept only long enough for the person who was watching to
# see how it ended. The desktop queue, not this table, is the history.
KEEP_FINISHED = timedelta(hours=24)


def _is_stalled(job: DesktopJob, now: datetime) -> bool:
    if job.phase not in ACTIVE_PHASES:
        return False
    updated = job.updated_at
    if updated is None:
        return False
    if updated.tzinfo is None:
        updated = updated.replace(tzinfo=timezone.utc)
    return now - updated > STALLED_AFTER


def _response(job: DesktopJob, user_name: str, now: datetime,
              project_name: str = "", folder_name: str | None = None) -> DesktopJobResponse:
    return DesktopJobResponse(
        id=job.id,
        project_id=job.project_id,
        project_name=project_name,
        folder_id=job.folder_id,
        folder_name=folder_name,
        user_id=job.user_id,
        user_name=user_name,
        label=job.label,
        phase=job.phase,
        percent=job.percent,
        eta_sec=job.eta_sec,
        asset_id=job.asset_id,
        version_id=job.version_id,
        error=job.error,
        created_at=job.created_at,
        updated_at=job.updated_at,
        is_stalled=_is_stalled(job, now),
    )


@router.put("/desktop-jobs", response_model=list[DesktopJobResponse])
def report_jobs(
    body: DesktopJobBatch,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Receive the desktop queue of the signed-in user.

    The report replaces what this user had reported before: a job the app no
    longer mentions is gone from its queue (cleared, or the queue was emptied),
    so it stops being shown. Only this user's rows are touched — a report never
    reaches somebody else's work.

    Reporting a job needs the same permission as publishing into the project:
    without the editor role the upload would fail anyway, so announcing it would
    only be a way to write into a project one cannot write to.
    """
    now = datetime.now(timezone.utc)
    allowed: dict[uuid.UUID, bool] = {}
    existing = {
        job.client_job_id: job
        for job in db.query(DesktopJob).filter(DesktopJob.user_id == current_user.id).all()
    }

    kept: set[str] = set()
    for report in body.jobs:
        if report.project_id not in allowed:
            require_project_role(db, report.project_id, current_user, ProjectRole.editor)
            allowed[report.project_id] = True
        # An asset from another project would put the row's link outside the
        # project whose members can see it.
        asset_id = report.asset_id
        if asset_id is not None:
            owned = db.query(Asset.id).filter(
                Asset.id == asset_id,
                Asset.project_id == report.project_id,
            ).first()
            if owned is None:
                asset_id = None
        version_id = report.version_id if asset_id is not None else None
        folder_id = report.folder_id
        if folder_id is not None and db.query(Folder.id).filter(
            Folder.id == folder_id, Folder.project_id == report.project_id,
        ).first() is None:
            folder_id = None

        job = existing.get(report.client_job_id)
        if job is None:
            job = DesktopJob(
                id=uuid.uuid4(),
                project_id=report.project_id,
                user_id=current_user.id,
                client_job_id=report.client_job_id,
            )
            db.add(job)
            existing[report.client_job_id] = job
        job.project_id = report.project_id
        job.folder_id = folder_id
        job.label = report.label
        job.phase = report.phase
        job.percent = report.percent
        job.eta_sec = report.eta_sec
        job.asset_id = asset_id
        job.version_id = version_id
        job.error = report.error
        # Touched on every report even when nothing changed: `updated_at` is
        # what tells a job still running from one that stopped reporting, and
        # onupdate does not fire when no column actually changes.
        job.updated_at = now
        kept.add(report.client_job_id)

    removed = False
    for client_job_id, job in existing.items():
        if client_job_id not in kept:
            db.delete(job)
            removed = True

    db.commit()
    # Open uploads panels refetch on this instead of waiting for their poll, so
    # a cancel or a failure shows up in a second. A quiet heartbeat (nothing
    # reported, nothing removed) has nothing to announce.
    if body.jobs or removed:
        publish_desktop_jobs_changed()
    rows = [existing[client_job_id] for client_job_id in kept]
    for job in rows:
        db.refresh(job)
    rows.sort(key=lambda job: job.created_at)
    return [_response(job, current_user.name, now) for job in rows]


@router.get("/me/desktop-jobs", response_model=list[DesktopJobResponse])
def list_my_jobs(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Desktop work in every project the reader can see, for the uploads panel.

    Members who cannot upload see it too: knowing that a video is on its way is
    the point. Failed and cancelled jobs stay for a day so whoever was waiting
    can read why; a finished one is not listed, the video itself says so.
    """
    now = datetime.now(timezone.utc)

    # Old finished rows are swept here instead of by a worker: this table only
    # exists to be read, and the read is the one moment we know it matters.
    db.query(DesktopJob).filter(
        DesktopJob.phase.in_([DesktopJobPhase.done, DesktopJobPhase.failed, DesktopJobPhase.cancelled]),
        DesktopJob.updated_at < now - KEEP_FINISHED,
    ).delete(synchronize_session=False)
    db.commit()

    member = db.query(ProjectMember.project_id).filter(
        ProjectMember.user_id == current_user.id,
        ProjectMember.deleted_at.is_(None),
    )
    visible = db.query(Project.id).filter(
        Project.deleted_at.is_(None),
        or_(Project.id.in_(member), Project.is_public.is_(True)),
    )
    folder = aliased(Folder)
    rows = (
        db.query(DesktopJob, User.name, Project.name, folder.name)
        .join(User, User.id == DesktopJob.user_id)
        .join(Project, Project.id == DesktopJob.project_id)
        .outerjoin(folder, folder.id == DesktopJob.folder_id)
        .filter(
            DesktopJob.project_id.in_(visible),
            DesktopJob.phase != DesktopJobPhase.done,
        )
        .order_by(DesktopJob.created_at.asc())
        .limit(200)
        .all()
    )
    return [_response(job, user_name, now, project_name, folder_name)
            for job, user_name, project_name, folder_name in rows]
