from pydantic import BaseModel, Field


class InstanceSettingsUpdate(BaseModel):
    # Upper bound = PostgreSQL BigInteger max (2**63 - 1); rejects overflow with 422 instead of a 500.
    storage_limit_bytes: int | None = Field(default=None, ge=0, le=9223372036854775807)
    # Lets share-link visitors, public-project visitors and direct shares download
    # originals. Project members always can.
    allow_original_downloads: bool | None = None


class InstanceSettingsResponse(BaseModel):
    # Curated per role. Members and admins see the storage fields; admin-only
    # fields are left None for members rather than dumping the row.
    storage_limit_bytes: int
    storage_used_bytes: int
    # Admin only.
    allow_original_downloads: bool | None = None
