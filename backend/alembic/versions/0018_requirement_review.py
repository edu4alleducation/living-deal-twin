"""Store buyer requirement review state and pending replacements."""

import sqlalchemy as sa
from alembic import op
from app.config import get_settings

revision = "0018_requirement_review"
down_revision = "0017_workspace_onboarding_writes"
branch_labels = None
depends_on = None


def _runtime_role() -> str | None:
    dialect = op.get_context().dialect
    if dialect.name != "postgresql":
        return None
    url = sa.make_url(get_settings().database_url)
    if not url.username:
        return None
    name = url.username.split(".", 1)[0] if (url.host or "").endswith(".pooler.supabase.com") else url.username
    return dialect.identifier_preparer.quote_identifier(name)


def upgrade() -> None:
    op.add_column("requirements", sa.Column(
        "review_status", sa.String(20), server_default="legacy", nullable=False,
    ))
    op.add_column("requirements", sa.Column("proposed_replacement_for", sa.Uuid()))
    if role := _runtime_role():
        op.execute(f"GRANT UPDATE (review_status, supersedes_id) ON requirements TO {role}")


def downgrade() -> None:
    if role := _runtime_role():
        op.execute(f"REVOKE UPDATE (review_status, supersedes_id) ON requirements FROM {role}")
    op.drop_column("requirements", "proposed_replacement_for")
    op.drop_column("requirements", "review_status")
