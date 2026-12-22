"""Conversions and uploads in progress on someone's desktop app.

Publishing a video from the desktop app converts and uploads it on the user's
own machine, which for a long video is hours. Until now that work was invisible
to everyone else: the rest of the team could not tell a video on its way from
one nobody started, and the person running it answered by hand.

The desktop app reports its queue to `PUT /desktop-jobs` while it works, and
every member of the project reads it from `GET /projects/{id}/desktop-jobs`.
"""
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Query
from sqlalchemy import or_
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.asset import Asset
from ..models.desktop_job import ACTIVE_PHASES, DesktopJob, DesktopJobPhase
from ..models.project import ProjectRole
from ..models.user import User
from ..schemas.desktop_job import DesktopJobBatch, DesktopJobResponse
from ..services.permissions import require_project_role, require_project_visible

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


def _response(job: DesktopJob, user_name: str, now: datetime) -> DesktopJobResponse:
    return DesktopJobResponse(
        id=job.id,
        project_id=job.project_id,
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

    for client_job_id, job in existing.items():
        if client_job_id not in kept:
            db.delete(job)

    db.commit()
    rows = [existing[client_job_id] for client_job_id in kept]
    for job in rows:
        db.refresh(job)
    rows.sort(key=lambda job: job.created_at)
    return [_response(job, current_user.name, now) for job in rows]


@router.get("/projects/{project_id}/desktop-jobs", response_model=list[DesktopJobResponse])
def list_project_jobs(
    project_id: uuid.UUID,
    include_finished: bool = Query(default=False),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """What is being prepared for this project right now.

    Anyone who can see the project sees it, including the members who cannot
    upload: knowing that a video is on its way is the point.

    Finished, failed and cancelled jobs are left out unless asked for, so the
    panel shows work in progress and not a log.
    """
    require_project_visible(db, project_id, current_user)
    now = datetime.now(timezone.utc)

    # Old finished rows are swept here instead of by a worker: this table only
    # exists to be read, and the read is the one moment we know it matters.
    db.query(DesktopJob).filter(
        DesktopJob.project_id == project_id,
        DesktopJob.phase.in_([DesktopJobPhase.done, DesktopJobPhase.failed, DesktopJobPhase.cancelled]),
        DesktopJob.updated_at < now - KEEP_FINISHED,
    ).delete(synchronize_session=False)
    db.commit()

    query = db.query(DesktopJob, User.name).join(User, User.id == DesktopJob.user_id).filter(
        DesktopJob.project_id == project_id,
    )
    if not include_finished:
        query = query.filter(DesktopJob.phase.in_(ACTIVE_PHASES))
    rows = query.order_by(DesktopJob.created_at.asc()).limit(200).all()
    return [_response(job, name, now) for job, name in rows]
