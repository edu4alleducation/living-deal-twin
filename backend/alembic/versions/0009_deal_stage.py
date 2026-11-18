"""Persist the commercial stage separately from deal lifecycle."""

import sqlalchemy as sa

from alembic import op

revision = "0009_deal_stage"
down_revision = "0008_browser_sessions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("deals") as batch:
        batch.add_column(
            sa.Column(
                "commercial_stage", sa.String(24), server_default="evaluating", nullable=False
            )
        )
        batch.create_check_constraint(
            "ck_deals_commercial_stage",
            "commercial_stage IN ('evaluating', 'preparing_quote', 'negotiating', 'won', 'lost')",
        )


def downgrade() -> None:
    with op.batch_alter_table("deals") as batch:
        batch.drop_constraint("ck_deals_commercial_stage", type_="check")
        batch.drop_column("commercial_stage")
