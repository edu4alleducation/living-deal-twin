"""Track private PDF cleanup after a workspace deal reset."""

import sqlalchemy as sa

from alembic import op
from app.config import get_settings

revision = "0012_workspace_deal_reset"
down_revision = "0011_requirement_versions"
branch_labels = None
depends_on = None

# The application role already has workspace RLS policies on these tables.
RESET_TABLES = "actions, findings, requirements, evidence, deals, opportunities, source_snapshots"


def _runtime_role() -> str | None:
    url = sa.make_url(get_settings().database_url)
    name = url.username
    if name and (url.host or "").endswith(".pooler.supabase.com"):
        name = name.split(".", 1)[0]
    return op.get_context().dialect.identifier_preparer.quote_identifier(name) if name else None


def upgrade() -> None:
    op.create_table(
        "deal_file_cleanup",
        sa.Column(
            "workspace_id", sa.Uuid(), sa.ForeignKey("workspaces.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("storage_key", sa.String(255), primary_key=True),
    )
    if op.get_context().dialect.name != "postgresql":
        return
    op.execute("ALTER TABLE deal_file_cleanup ENABLE ROW LEVEL SECURITY")
    if role := _runtime_role():
        op.execute(
            f"CREATE POLICY deal_file_cleanup_scope ON deal_file_cleanup TO {role} "
            "USING (EXISTS (SELECT 1 FROM workspaces WHERE id = deal_file_cleanup.workspace_id))"
        )
        op.execute(f"GRANT SELECT, INSERT, DELETE ON deal_file_cleanup TO {role}")
        op.execute(f"GRANT DELETE ON {RESET_TABLES} TO {role}")


def downgrade() -> None:
    if op.get_context().dialect.name == "postgresql" and (role := _runtime_role()):
        op.execute(f"REVOKE DELETE ON {RESET_TABLES} FROM {role}")
    op.drop_table("deal_file_cleanup")
