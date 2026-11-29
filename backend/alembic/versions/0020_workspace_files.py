"""Workspace files and nested folders."""

from alembic import op
from sqlalchemy import (
    JSON, Column, DateTime, ForeignKey, ForeignKeyConstraint, LargeBinary, String,
    UniqueConstraint, Uuid, make_url,
)
from app.config import get_settings

revision = "0020_workspace_files"
down_revision = "0019_conversations"
branch_labels = None
depends_on = None


def _application_role():
    dialect = op.get_context().dialect
    if dialect.name != "postgresql":
        return None
    url = make_url(get_settings().database_url)
    if not url.username:
        return None
    name = (url.username.split(".", 1)[0]
            if (url.host or "").endswith(".pooler.supabase.com") else url.username)
    return dialect.identifier_preparer.quote_identifier(name)


def upgrade():
    op.create_table(
        "workspace_folders",
        Column("id", Uuid, primary_key=True),
        Column("workspace_id", Uuid, ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        Column("parent_id", Uuid),
        Column("name", String(120), nullable=False),
        Column("created_at", DateTime, nullable=False),
        UniqueConstraint("workspace_id", "id", name="uq_workspace_folder_scope"),
        ForeignKeyConstraint(
            ["workspace_id", "parent_id"],
            ["workspace_folders.workspace_id", "workspace_folders.id"],
            name="fk_workspace_folder_parent", ondelete="CASCADE",
        ),
    )
    op.create_index("ix_workspace_folders_workspace_id", "workspace_folders", ["workspace_id"])
    op.create_table(
        "workspace_files",
        Column("id", Uuid, primary_key=True),
        Column("workspace_id", Uuid, ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        Column("uploaded_by", Uuid, ForeignKey("users.id", ondelete="SET NULL")),
        Column("folder_id", Uuid),
        Column("private_to", Uuid, ForeignKey("users.id", ondelete="CASCADE")),
        Column("filename", String(180), nullable=False),
        Column("digest", String(64), nullable=False),
        Column("data", LargeBinary, nullable=False),
        Column("created_at", DateTime, nullable=False),
        Column("assessment", JSON),
        Column("links", JSON, nullable=False),
        ForeignKeyConstraint(
            ["workspace_id", "folder_id"],
            ["workspace_folders.workspace_id", "workspace_folders.id"],
            name="fk_workspace_file_folder",
        ),
    )
    op.create_index("ix_workspace_files_workspace_id", "workspace_files", ["workspace_id"])
    if op.get_context().dialect.name == "postgresql":
        role = _application_role()
        for table in ("workspace_files", "workspace_folders"):
            op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
            if role:
                op.execute(
                    f"CREATE POLICY workspace_file_access ON {table} TO {role} "
                    f"USING (EXISTS (SELECT 1 FROM workspaces WHERE workspaces.id = {table}.workspace_id))"
                )
                op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON {table} TO {role}")
        if role:
            # The existing workspace restrictive policy still applies to partner and supplier rows.
            company_scope = "EXISTS (SELECT 1 FROM workspaces WHERE workspaces.id = companies.workspace_id)"
            for name in ("onboarding_company_update", "onboarding_company_update_scope"):
                op.execute(
                    f"ALTER POLICY {name} ON companies TO {role} "
                    f"USING ({company_scope}) WITH CHECK ({company_scope})"
                )
            op.execute(f"GRANT UPDATE (description) ON companies TO {role}")
            op.execute(f"GRANT UPDATE (sku) ON products TO {role}")


def downgrade():
    if role := _application_role():
        for name in ("onboarding_company_update", "onboarding_company_update_scope"):
            op.execute(
                f"ALTER POLICY {name} ON companies TO {role} "
                "USING (is_our_company) WITH CHECK (is_our_company)"
            )
        op.execute(f"REVOKE UPDATE (description) ON companies FROM {role}")
        op.execute(f"REVOKE UPDATE (sku) ON products FROM {role}")
    op.drop_table("workspace_files")
    op.drop_table("workspace_folders")
