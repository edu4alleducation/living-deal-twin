from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.api.routes import _get_deal
from app.auth import Identity
from app.db.conversations import Conversation, ConversationMessage
from app.db.models import Deal, Workspace, utc_now
from app.errors import APIError
from app.integrations.zhida import fallback_chat_title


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


def mascot_slots(db: Session, workspace_id: UUID, deal_ids: list[UUID]) -> dict[str, int]:
    """Reserve stable colors in creation order, including for deals that have no chat yet."""
    if not deal_ids:
        return {}
    workspace = db.get(Workspace, workspace_id)
    registry = ((workspace.setup if workspace else None) or {}).get("deal_mascots", {})
    slots = registry.get("slots", {})
    if all(str(deal_id) in slots for deal_id in deal_ids):
        return slots

    workspace = lock_workspace(db, workspace_id)
    setup = workspace.setup or {}
    registry = setup.get("deal_mascots", {})
    previous = registry.get("slots", {})
    next_slot = registry.get("next_slot", 0)
    slots = {}
    for deal_id in db.scalars(
        select(Deal.id).where(Deal.workspace_id == workspace_id).order_by(Deal.created_at, Deal.id)
    ):
        key = str(deal_id)
        if key in previous:
            slots[key] = previous[key]
        else:
            slots[key] = next_slot
            next_slot += 1
    if slots != previous:
        workspace.setup = {**setup, "deal_mascots": {"slots": slots, "next_slot": next_slot}}
        db.commit()
    return slots


def first_user_message(db: Session, conversation_id: UUID) -> ConversationMessage | None:
    return db.scalar(
        select(ConversationMessage)
        .where(
            ConversationMessage.conversation_id == conversation_id,
            ConversationMessage.role == "user",
        )
        .order_by(ConversationMessage.position)
        .limit(1)
    )


def chat_title(message: ConversationMessage | None) -> str | None:
    if message is None:
        return None
    return message.details.get("chat_title") or fallback_chat_title(first_message_text(message))


def first_message_text(message: ConversationMessage) -> str:
    return message.content.strip() or message.details.get("filename") or "新对话"
