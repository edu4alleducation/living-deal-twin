"""Add the Feishu inbox and active twin selection.

Revision ID: 0003_feishu
Revises: 0002_case_workflows
"""

import sqlalchemy as sa

from alembic import op

revision = "0003_feishu"
down_revision = "0002_case_workflows"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "feishu_selections",
        sa.Column("app_id", sa.String(160), primary_key=True),
        sa.Column("tenant_key", sa.String(160), primary_key=True),
        sa.Column("chat_id", sa.String(160), primary_key=True),
        sa.Column(
            "user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
        ),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("deal_id", sa.Uuid(), nullable=False),
        sa.ForeignKeyConstraint(
            ["workspace_id", "deal_id"],
            ["deals.workspace_id", "deals.id"],
            name="fk_feishu_selection_workspace_deal",
            ondelete="CASCADE",
        ),
    )
    op.create_table(
        "feishu_inbox",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("event_key", sa.Uuid(), unique=True, nullable=False),
        sa.Column("app_id", sa.String(160), nullable=False),
        sa.Column("tenant_key", sa.String(160), nullable=False),
        sa.Column("chat_id", sa.String(160), nullable=False),
        sa.Column("actor_open_id", sa.String(160), nullable=False),
        sa.Column(
            "user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column(
            "workspace_id",
            sa.Uuid(),
            sa.ForeignKey("workspaces.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("operation", sa.String(32), nullable=False),
        sa.Column("parameters", sa.JSON(), nullable=False),
        sa.Column("response", sa.JSON(none_as_null=True)),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("available_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("last_error", sa.String(80)),
    )
    op.create_index(
        "ix_feishu_inbox_pending", "feishu_inbox", ["finished_at", "available_at", "id"]
    )
    op.create_index(
        "ix_feishu_inbox_actor_order",
        "feishu_inbox",
        ["app_id", "tenant_key", "chat_id", "user_id", "finished_at", "id"],
    )


def downgrade() -> None:
    op.drop_table("feishu_inbox")
    op.drop_table("feishu_selections")
