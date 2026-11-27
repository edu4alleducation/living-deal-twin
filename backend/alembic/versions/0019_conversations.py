"""Workspace and Twin conversations."""

from alembic import op
from sqlalchemy import (
    JSON,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)

revision = "0019_conversations"
down_revision = "0018_requirement_review"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "user_auth_identities",
        Column("subject", String(36), primary_key=True),
        Column(
            "user_id", Uuid, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, unique=True
        ),
    )
    op.create_table(
        "conversations",
        Column("id", Uuid, primary_key=True),
        Column(
            "workspace_id", Uuid, ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
        ),
        Column("deal_id", Uuid),
        Column("owner_id", Uuid, ForeignKey("users.id", ondelete="CASCADE")),
        Column("archived_at", DateTime(timezone=True)),
        Column("created_at", DateTime(timezone=True), nullable=False),
        ForeignKeyConstraint(
            ["workspace_id", "deal_id"],
            ["deals.workspace_id", "deals.id"],
            ondelete="CASCADE",
        ),
        CheckConstraint("(deal_id IS NULL) <> (owner_id IS NULL)", name="ck_conversation_scope"),
    )
    for name, columns, predicate in (
        ("uq_deal_conversation", ["workspace_id", "deal_id"], "deal_id IS NOT NULL"),
        (
            "uq_active_home_conversation",
            ["workspace_id", "owner_id"],
            "owner_id IS NOT NULL AND archived_at IS NULL",
        ),
    ):
        op.create_index(
            name,
            "conversations",
            columns,
            unique=True,
            postgresql_where=text(predicate),
            sqlite_where=text(predicate),
        )
    op.create_table(
        "conversation_messages",
        Column("position", Integer, primary_key=True),
        Column(
            "conversation_id",
            Uuid,
            ForeignKey("conversations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        Column("author_id", Uuid, ForeignKey("users.id", ondelete="SET NULL")),
        Column("request_key", String(190), nullable=False),
        Column("role", String(16), nullable=False),
        Column("channel", String(16), nullable=False),
        Column("content", Text, nullable=False),
        Column("payload", LargeBinary),
        Column("pending_at", DateTime(timezone=True)),
        Column("attempts", Integer, server_default="0", nullable=False),
        Column("details", JSON, nullable=False),
        Column("created_at", DateTime(timezone=True), nullable=False),
        UniqueConstraint("conversation_id", "request_key", name="uq_conversation_request"),
    )
    op.create_index(
        "ix_conversation_messages_feed", "conversation_messages", ["conversation_id", "position"]
    )

    op.create_index(
        "ix_conversation_pending",
        "conversation_messages",
        ["pending_at"],
        postgresql_where=text("pending_at IS NOT NULL"),
        sqlite_where=text("pending_at IS NOT NULL"),
    )


def downgrade():
    op.drop_table("conversation_messages")
    op.drop_table("conversations")
    op.drop_table("user_auth_identities")
