"""Conversions and uploads running on someone's desktop app.

A video published from the desktop app is converted and uploaded on the user's
own machine, which can take hours. Until it finished, nobody else saw anything:
teammates asked "is this coming?" and the person running it had to answer by
hand, and an upload cut short by a reboot looked exactly like one still going.

The desktop app reports its queue here while it works, so every member of the
project can see what is being prepared and whether it is still moving. These
rows mirror a queue that lives on the desktop: they are a progress report, not
the source of truth, and losing them costs nothing but the view.
"""
import uuid
from datetime import datetime
from enum import Enum as PyEnum
from typing import Optional

from sqlalchemy import DateTime, Enum, Float, ForeignKey, Index, Integer, String, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

try:
    from ..database import Base
except ImportError:
    from database import Base


class DesktopJobPhase(str, PyEnum):
    """The phases of the desktop queue worth showing to the rest of the team.

    The desktop app also knows 'queued' and 'paused'; both arrive here as
    `waiting`, because from the outside they are the same thing: the file is in
    line and nothing is happening to it yet.
    """

    waiting = "waiting"
    converting = "converting"
    uploading = "uploading"
    done = "done"
    failed = "failed"
    cancelled = "cancelled"


ACTIVE_PHASES = (DesktopJobPhase.waiting, DesktopJobPhase.converting, DesktopJobPhase.uploading)


class DesktopJob(Base):
    __tablename__ = "desktop_jobs"
    __table_args__ = (
        # One row per job of the desktop queue. The desktop app sends its own id
        # on every report, so repeating a report updates the row instead of
        # piling up duplicates.
        UniqueConstraint("user_id", "client_job_id", name="uq_desktop_jobs_user_client_job"),
        Index("ix_desktop_jobs_project_updated", "project_id", "updated_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    project_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # Identifier of the job inside the desktop queue. Scoped to the user, never
    # trusted as a database key.
    client_job_id: Mapped[str] = mapped_column(String(120), nullable=False)
    # What the user sees on their machine, normally the file name.
    label: Mapped[str] = mapped_column(String(255), nullable=False)
    phase: Mapped[DesktopJobPhase] = mapped_column(Enum(DesktopJobPhase), nullable=False)
    percent: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    eta_sec: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    # Where the video lands, so the web can say "Project › Folder".
    folder_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("folders.id", ondelete="SET NULL"), nullable=True
    )
    # Filled in once the upload reserves them, so the finished video can be
    # reached from the row that announced it.
    asset_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("assets.id", ondelete="SET NULL"), nullable=True
    )
    version_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("asset_versions.id", ondelete="SET NULL"), nullable=True
    )
    # Short, human message when the job failed. Never a stack trace.
    error: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    # Last report received. A job still in an active phase whose report stopped
    # coming is shown as interrupted: the app was closed or lost the network.
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
