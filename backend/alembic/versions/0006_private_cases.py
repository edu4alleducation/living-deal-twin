"""Protect application tables from public clients and persist idempotent results."""

import sqlalchemy as sa

from alembic import op

revision = "0006_private_cases"
down_revision = "0005_feishu_subscriptions"
branch_labels = None
depends_on = None

APP_TABLES = (
    "actions",
    "case_jobs",
    "companies",
    "deal_events",
    "deal_parties",
    "deals",
    "evidence",
    "evidence_documents",
    "feishu_inbox",
    "feishu_selections",
    "finding_evidence",
    "findings",
    "memberships",
    "opportunities",
    "products",
    "requirements",
    "source_snapshots",
    "users",
    "workspaces",
)


def upgrade() -> None:
    op.add_column("case_jobs", sa.Column("result_payload", sa.JSON()))
    if op.get_context().dialect.name == "postgresql":
        for name in APP_TABLES:
            op.execute(f'ALTER TABLE "{name}" ENABLE ROW LEVEL SECURITY')


def downgrade() -> None:
    if op.get_context().dialect.name == "postgresql":
        for name in APP_TABLES:
            op.execute(f'ALTER TABLE "{name}" DISABLE ROW LEVEL SECURITY')
    op.drop_column("case_jobs", "result_payload")
