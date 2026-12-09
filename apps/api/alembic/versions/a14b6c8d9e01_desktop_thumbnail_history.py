"""Adopt the sidecar's thumbnail history without replacing existing data."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "a14b6c8d9e01"
down_revision = "f4b9c2a7d105"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "desktop_thumbnail_history",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("asset_id", UUID(as_uuid=True), nullable=False),
        sa.Column("version_id", UUID(as_uuid=True), nullable=False),
        sa.Column("media_file_id", UUID(as_uuid=True), nullable=False),
        sa.Column("object_key", sa.String(1000), nullable=False, unique=True),
        sa.Column("size_bytes", sa.BigInteger, nullable=False, server_default="0"),
        sa.Column("source", sa.String(20), nullable=False, server_default="upload"),
        sa.Column("is_active", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        if_not_exists=True,
    )
    op.execute("CREATE INDEX IF NOT EXISTS idx_desktop_thumbnail_asset ON desktop_thumbnail_history (asset_id, created_at DESC)")


def downgrade():
    # The sidecar may own this table and its data predates this migration.
    pass
