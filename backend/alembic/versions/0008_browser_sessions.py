"""Store revocable browser sessions."""

import sqlalchemy as sa

from alembic import op

revision = "0008_browser_sessions"
down_revision = "0007_manual_leads"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "browser_sessions",
        sa.Column("token_digest", sa.String(64), primary_key=True),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("csrf_token", sa.String(64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["workspace_id", "user_id"],
            ["memberships.workspace_id", "memberships.user_id"],
            name="fk_browser_sessions_membership",
            ondelete="CASCADE",
        ),
    )
    op.create_index("ix_browser_sessions_expires_at", "browser_sessions", ["expires_at"])
    if op.get_context().dialect.name == "postgresql":
        op.execute("ALTER TABLE browser_sessions ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_table("browser_sessions")
