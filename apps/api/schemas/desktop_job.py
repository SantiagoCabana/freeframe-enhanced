"""What the desktop app reports about its queue, and what the web shows."""
import uuid
from datetime import datetime
from typing import Annotated, Optional

from pydantic import BaseModel, Field, field_validator

from ..models.desktop_job import DesktopJobPhase


class DesktopJobReport(BaseModel):
    """One job of the desktop queue, as the desktop app sees it."""

    client_job_id: Annotated[str, Field(min_length=1, max_length=120)]
    project_id: uuid.UUID
    folder_id: uuid.UUID | None = None
    label: Annotated[str, Field(min_length=1, max_length=255)]
    phase: DesktopJobPhase
    percent: Annotated[float | None, Field(ge=0, le=100)] = None
    eta_sec: Annotated[int | None, Field(ge=0, le=60 * 60 * 24 * 7)] = None
    asset_id: uuid.UUID | None = None
    version_id: uuid.UUID | None = None
    # Truncated rather than rejected: a job that failed must still be reported,
    # and a long message is the server's problem, not the user's.
    error: Annotated[str | None, Field(max_length=500)] = None

    @field_validator("label")
    @classmethod
    def require_nonblank(cls, value):
        if not value.strip():
            raise ValueError("must not be blank")
        return value


class DesktopJobBatch(BaseModel):
    """A whole heartbeat.

    The desktop app sends its complete queue, not a diff: a report lost to a
    flaky network is corrected by the next one instead of leaving the panel
    permanently out of step.
    """

    jobs: Annotated[list[DesktopJobReport], Field(max_length=200)] = []


class DesktopJobResponse(BaseModel):
    id: uuid.UUID
    project_id: uuid.UUID
    project_name: str = ""
    folder_id: Optional[uuid.UUID] = None
    folder_name: Optional[str] = None
    user_id: uuid.UUID
    user_name: str
    label: str
    phase: DesktopJobPhase
    percent: Optional[float] = None
    eta_sec: Optional[int] = None
    asset_id: Optional[uuid.UUID] = None
    version_id: Optional[uuid.UUID] = None
    error: Optional[str] = None
    created_at: datetime
    updated_at: datetime
    # True when an active job stopped reporting: the app was closed, the machine
    # slept or the network dropped. The web says "interrupted" instead of
    # showing a progress bar frozen at 40% as if it were still working.
    is_stalled: bool = False
