"""Persist delivery milestones and a shared factory test calendar."""

import sqlalchemy as sa

from alembic import op

revision = "0013_delivery_planning"
down_revision = "0012_workspace_deal_reset"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("workspaces", sa.Column("test_slots", sa.JSON(), nullable=True))
    op.add_column("deals", sa.Column("delivery", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("deals", "delivery")
    op.drop_column("workspaces", "test_slots")
