"""Explicit publication of asset versions and their ready time.

Additive only: existing versions stay public, existing assets keep serving
their newest ready version and no share link is touched.
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "b7d1e3f5a902"
down_revision = "a14b6c8d9e01"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("asset_versions", sa.Column("ready_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        "asset_versions",
        sa.Column("is_private", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column("assets", sa.Column("published_version_id", UUID(as_uuid=True), nullable=True))
    op.create_foreign_key(
        "fk_assets_published_version_id", "assets", "asset_versions",
        ["published_version_id"], ["id"], ondelete="SET NULL",
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_asset_versions_asset_ready "
        "ON asset_versions (asset_id, ready_at) WHERE deleted_at IS NULL"
    )


def downgrade():
    op.execute("DROP INDEX IF EXISTS ix_asset_versions_asset_ready")
    op.drop_constraint("fk_assets_published_version_id", "assets", type_="foreignkey")
    op.drop_column("assets", "published_version_id")
    op.drop_column("asset_versions", "is_private")
    op.drop_column("asset_versions", "ready_at")
