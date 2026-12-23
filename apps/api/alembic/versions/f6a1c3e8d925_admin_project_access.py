"""Admins own every project.

Adds the bookkeeping that lets the admin grant be undone (`admin_grant`,
`role_before_admin`) and grants every current admin an owner membership in
every project, trashed ones included.
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "f6a1c3e8d925"
down_revision = "e5f9b2d7c814"
branch_labels = None
depends_on = None


def upgrade():
    project_role = postgresql.ENUM(
        "owner", "editor", "reviewer", "viewer", name="projectrole", create_type=False,
    )
    op.add_column("project_members", sa.Column(
        "admin_grant", sa.Boolean(), nullable=False, server_default=sa.text("false"),
    ))
    op.add_column("project_members", sa.Column("role_before_admin", project_role, nullable=True))

    # Revive or raise the memberships admins already have...
    op.execute("""
        UPDATE project_members pm
        SET role_before_admin = CASE
                WHEN pm.deleted_at IS NULL AND pm.role <> 'owner' THEN pm.role
                ELSE NULL
            END,
            admin_grant = (pm.deleted_at IS NOT NULL),
            deleted_at = NULL,
            role = 'owner'
        FROM users u
        WHERE u.id = pm.user_id
          AND u.is_superadmin
          AND u.deleted_at IS NULL
          AND (pm.deleted_at IS NOT NULL OR pm.role <> 'owner')
    """)
    # ...and add the ones they lack.
    op.execute("""
        INSERT INTO project_members (id, project_id, user_id, role, invited_at, admin_grant)
        SELECT gen_random_uuid(), p.id, u.id, 'owner', now(), true
        FROM projects p
        CROSS JOIN users u
        WHERE u.is_superadmin
          AND u.deleted_at IS NULL
          AND NOT EXISTS (
              SELECT 1 FROM project_members pm
              WHERE pm.project_id = p.id AND pm.user_id = u.id
          )
    """)


def downgrade():
    op.execute("DELETE FROM project_members WHERE admin_grant")
    op.execute("""
        UPDATE project_members SET role = role_before_admin
        WHERE role_before_admin IS NOT NULL
    """)
    op.drop_column("project_members", "role_before_admin")
    op.drop_column("project_members", "admin_grant")
