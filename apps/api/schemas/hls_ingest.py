"""Request bodies used by the existing Electron HLS uploader."""
import uuid
from typing import Annotated

from pydantic import BaseModel, Field, field_validator

from ..services.hls_ingest_paths import safe_relative_path


class Rendition(BaseModel):
    playlist_path: str

    @field_validator("playlist_path")
    @classmethod
    def validate_path(cls, value):
        return safe_relative_path(value)


class InitiateIngest(BaseModel):
    project_id: uuid.UUID
    asset_name: Annotated[str, Field(min_length=1, max_length=255)]
    original_filename: Annotated[str, Field(min_length=1, max_length=500)]
    total_bytes: Annotated[int, Field(ge=1)]
    file_count: Annotated[int, Field(ge=1, le=20000)]
    folder_id: uuid.UUID | None = None
    duration_seconds: Annotated[float | None, Field(ge=0)] = None
    width: Annotated[float | None, Field(ge=1, le=16384)] = None
    height: Annotated[float | None, Field(ge=1, le=16384)] = None
    fps: Annotated[float | None, Field(ge=0, le=1000)] = None
    renditions: Annotated[list[Rendition], Field(max_length=10)] = []

    @field_validator("asset_name", "original_filename")
    @classmethod
    def require_nonblank(cls, value):
        if not value.strip():
            raise ValueError("must not be blank")
        return value


class PresignFile(BaseModel):
    path: str
    size_bytes: Annotated[int, Field(ge=0, le=512 * 1024 * 1024)] = 0

    @field_validator("path")
    @classmethod
    def validate_path(cls, value):
        return safe_relative_path(value)


class PresignBatch(BaseModel):
    version_id: uuid.UUID
    files: Annotated[list[PresignFile], Field(min_length=1, max_length=500)]


class VersionRequest(BaseModel):
    version_id: uuid.UUID


class CompleteIngest(VersionRequest):
    uploaded_bytes: Annotated[int, Field(ge=0)] = 0
