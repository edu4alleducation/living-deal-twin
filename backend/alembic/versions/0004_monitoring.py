"""Persist source monitor status and identify the workspace's own company."""

import sqlalchemy as sa

from alembic import op

revision = "0004_monitoring"
down_revision = "0003_feishu"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "companies",
        sa.Column("is_our_company", sa.Boolean(), server_default=sa.false(), nullable=False),
    )
    op.execute(
        "UPDATE companies SET is_our_company = true "
        "WHERE id = '00000000-0000-4000-8000-000000000010' "
        "AND workspace_id = '00000000-0000-4000-8000-000000000001'"
    )
    op.create_index(
        "uq_companies_workspace_manufacturer",
        "companies",
        ["workspace_id"],
        unique=True,
        postgresql_where=sa.text("is_our_company"),
        sqlite_where=sa.text("is_our_company = 1"),
    )
    op.add_column("deals", sa.Column("notice_sha256", sa.String(64)))
    op.add_column("deals", sa.Column("source_checked_at", sa.DateTime(timezone=True)))
    op.add_column("deals", sa.Column("source_check_status", sa.String(24)))


def downgrade() -> None:
    op.drop_column("deals", "source_check_status")
    op.drop_column("deals", "source_checked_at")
    op.drop_column("deals", "notice_sha256")
    op.drop_index("uq_companies_workspace_manufacturer", table_name="companies")
    op.drop_column("companies", "is_our_company")
