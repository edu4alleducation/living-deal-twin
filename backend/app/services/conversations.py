from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.api.routes import _get_deal
from app.auth import Identity
from app.db.conversations import Conversation, ConversationMessage
from app.db.models import Workspace, utc_now
from app.errors import APIError


def lock_workspace(db: Session, workspace_id: UUID) -> Workspace:
    workspace = db.scalar(
        select(Workspace)
        .where(Workspace.id == workspace_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if workspace is None:
        raise APIError(404, "workspace_not_found", "工作区不可用。")
    return workspace


def open_conversation(
    db: Session, actor: Identity, deal_id: UUID | None = None, *, restart: bool = False
) -> Conversation:
    lock_workspace(db, actor.workspace_id)
    if deal_id:
        _get_deal(db, actor, deal_id)
    row = db.scalar(
        select(Conversation).where(
            Conversation.workspace_id == actor.workspace_id,
            Conversation.deal_id == deal_id,
            Conversation.owner_id == (None if deal_id else actor.user_id),
            Conversation.archived_at.is_(None),
        )
    )
    if row and restart:
        row.archived_at = utc_now()
        db.flush()
        row = None
    if row is None:
        row = Conversation(
            workspace_id=actor.workspace_id,
            deal_id=deal_id,
            owner_id=None if deal_id else actor.user_id,
        )
        db.add(row)
        db.flush()
    return row


def get_conversation(db: Session, actor: Identity, conversation_id: UUID) -> Conversation:
    row = db.scalar(
        select(Conversation).where(
            Conversation.workspace_id == actor.workspace_id,
            Conversation.id == conversation_id,
            or_(Conversation.deal_id.is_not(None), Conversation.owner_id == actor.user_id),
        )
    )
    if row is None:
        raise APIError(404, "conversation_not_found", "对话不可用。")
    if row.deal_id:
        _get_deal(db, actor, row.deal_id)
    return row


def messages(db: Session, row: Conversation, before: int | None, limit: int = 40):
    query = select(ConversationMessage).where(ConversationMessage.conversation_id == row.id)
    if before is not None:
        query = query.where(ConversationMessage.position < before)
    rows = list(db.scalars(query.order_by(ConversationMessage.position.desc()).limit(limit + 1)))
    cursor = rows[limit - 1].position if len(rows) > limit else None
    return list(reversed(rows[:limit])), cursor
