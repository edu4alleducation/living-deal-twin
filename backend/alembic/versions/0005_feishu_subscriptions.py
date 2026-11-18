"""Add opt-in case updates to Feishu selections.

Revision ID: 0005_feishu_subscriptions
Revises: 0004_monitoring
"""

import sqlalchemy as sa

from alembic import op

revision = "0005_feishu_subscriptions"
down_revision = "0004_monitoring"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("feishu_selections", sa.Column("actor_open_id", sa.String(160)))
    op.add_column(
        "feishu_selections",
        sa.Column("notify_updates", sa.Boolean(), server_default=sa.false(), nullable=False),
    )
    op.create_index(
        "ix_feishu_selections_case_updates",
        "feishu_selections",
        ["workspace_id", "deal_id", "notify_updates"],
    )


def downgrade() -> None:
    op.drop_index("ix_feishu_selections_case_updates", table_name="feishu_selections")
    op.drop_column("feishu_selections", "notify_updates")
    op.drop_column("feishu_selections", "actor_open_id")
