from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Uuid,
    false,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class FeishuSelection(Base):
    __tablename__ = "feishu_selections"
    __table_args__ = (
        Index("ix_feishu_selections_case_updates", "workspace_id", "deal_id", "notify_updates"),
        ForeignKeyConstraint(
            ["workspace_id", "deal_id"],
            ["deals.workspace_id", "deals.id"],
            name="fk_feishu_selection_workspace_deal",
            ondelete="CASCADE",
        ),
    )

    app_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    tenant_key: Mapped[str] = mapped_column(String(160), primary_key=True)
    chat_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    deal_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    actor_open_id: Mapped[str | None] = mapped_column(String(160))
    notify_updates: Mapped[bool] = mapped_column(Boolean, server_default=false(), nullable=False)


class FeishuInbox(Base):
    __tablename__ = "feishu_inbox"
    __table_args__ = (
        Index("ix_feishu_inbox_pending", "finished_at", "available_at", "id"),
        Index(
            "ix_feishu_inbox_actor_order",
            "app_id",
            "tenant_key",
            "chat_id",
            "user_id",
            "finished_at",
            "id",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    event_key: Mapped[uuid.UUID] = mapped_column(Uuid, unique=True, nullable=False)
    app_id: Mapped[str] = mapped_column(String(160), nullable=False)
    tenant_key: Mapped[str] = mapped_column(String(160), nullable=False)
    chat_id: Mapped[str] = mapped_column(String(160), nullable=False)
    actor_open_id: Mapped[str] = mapped_column(String(160), nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    operation: Mapped[str] = mapped_column(String(32), nullable=False)
    parameters: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    response: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True))
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    available_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    last_error: Mapped[str | None] = mapped_column(String(80))
