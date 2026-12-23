"""Desktop jobs remember the folder they upload into."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "e5f9b2d7c814"
down_revision = "d4e8a1c6b703"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("desktop_jobs", sa.Column(
        "folder_id", UUID(as_uuid=True),
        sa.ForeignKey("folders.id", ondelete="SET NULL", name="fk_desktop_jobs_folder_id"),
        nullable=True,
    ))


def downgrade():
    op.drop_constraint("fk_desktop_jobs_folder_id", "desktop_jobs", type_="foreignkey")
    op.drop_column("desktop_jobs", "folder_id")
