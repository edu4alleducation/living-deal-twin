"""Store the company onboarding draft and applied workflow versions."""

import sqlalchemy as sa

from alembic import op
from app.config import get_settings

revision = "0016_workspace_onboarding"
down_revision = "0015_product_search_pages"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("workspaces", sa.Column("setup", sa.JSON()))
    op.add_column("deals", sa.Column("workflow", sa.JSON()))
    op.create_table(
        "onboarding_documents",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "workspace_id",
            sa.Uuid(),
            sa.ForeignKey("workspaces.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("filename", sa.String(180), nullable=False),
        sa.Column("digest", sa.String(64), nullable=False),
        sa.Column("data", sa.LargeBinary(), nullable=False),
        sa.Column("review", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("workspace_id", "digest", name="uq_onboarding_document_digest"),
    )
    dialect = op.get_context().dialect
    if dialect.name == "postgresql":
        op.execute("ALTER TABLE onboarding_documents ENABLE ROW LEVEL SECURITY")
        url = sa.make_url(get_settings().database_url)
        if url.username:
            name = (
                url.username.split(".", 1)[0]
                if (url.host or "").endswith(".pooler.supabase.com")
                else url.username
            )
            role = dialect.identifier_preparer.quote_identifier(name)
            op.execute(
                "CREATE POLICY onboarding_workspace ON onboarding_documents "
                f"TO {role} USING (EXISTS (SELECT 1 FROM workspaces "
                "WHERE id = onboarding_documents.workspace_id))"
            )
            op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON onboarding_documents TO {role}")
            op.execute(f"GRANT UPDATE (setup) ON workspaces TO {role}")
            op.execute(f"GRANT DELETE ON companies, products TO {role}")


def downgrade() -> None:
    op.drop_table("onboarding_documents")
    op.drop_column("deals", "workflow")
    op.drop_column("workspaces", "setup")
