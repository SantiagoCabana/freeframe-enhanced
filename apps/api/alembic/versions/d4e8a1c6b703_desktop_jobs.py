"""Desktop conversions and uploads visible to the whole project."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "d4e8a1c6b703"
down_revision = "b7d1e3f5a902"
branch_labels = None
depends_on = None


PHASES = ("waiting", "converting", "uploading", "done", "failed", "cancelled")


def upgrade():
    phase = sa.Enum(*PHASES, name="desktopjobphase")
    op.create_table(
        "desktop_jobs",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("project_id", UUID(as_uuid=True),
                  sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("user_id", UUID(as_uuid=True),
                  sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("client_job_id", sa.String(120), nullable=False),
        sa.Column("label", sa.String(255), nullable=False),
        sa.Column("phase", phase, nullable=False),
        sa.Column("percent", sa.Float(), nullable=True),
        sa.Column("eta_sec", sa.Integer(), nullable=True),
        # The finished video is reachable from the row that announced it; if it
        # is deleted later the row stays, pointing at nothing.
        sa.Column("asset_id", UUID(as_uuid=True),
                  sa.ForeignKey("assets.id", ondelete="SET NULL"), nullable=True),
        sa.Column("version_id", UUID(as_uuid=True),
                  sa.ForeignKey("asset_versions.id", ondelete="SET NULL"), nullable=True),
        sa.Column("error", sa.String(500), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("user_id", "client_job_id", name="uq_desktop_jobs_user_client_job"),
    )
    op.create_index("ix_desktop_jobs_project_id", "desktop_jobs", ["project_id"])
    op.create_index("ix_desktop_jobs_user_id", "desktop_jobs", ["user_id"])
    # The panel asks for one project ordered by the last report received.
    op.create_index("ix_desktop_jobs_project_updated", "desktop_jobs", ["project_id", "updated_at"])


def downgrade():
    op.drop_index("ix_desktop_jobs_project_updated", table_name="desktop_jobs")
    op.drop_index("ix_desktop_jobs_user_id", table_name="desktop_jobs")
    op.drop_index("ix_desktop_jobs_project_id", table_name="desktop_jobs")
    op.drop_table("desktop_jobs")
    sa.Enum(name="desktopjobphase").drop(op.get_bind(), checkfirst=True)
