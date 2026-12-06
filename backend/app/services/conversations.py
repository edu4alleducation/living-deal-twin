from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.api.routes import _get_deal
from app.auth import Identity
from app.db.conversations import Conversation, ConversationMessage
from app.db.models import Deal, Workspace, utc_now
from app.db.workspace_read_settings import settings_for_reads
from app.errors import APIError
from app.integrations.zhida import fallback_chat_title


def consume_attachment(message: ConversationMessage, *, saved_file: str | None = None) -> None:
    if saved_file:
        message.details = {**message.details, "attachment_file_id": saved_file}
        message.payload = None
        return
    if message.payload is not None:
        message.details = {**message.details, "attachment_preview_only": True}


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
    if not restart:
        # Existing conversations are read far more often than they are created.
        # The workspace scope on this lookup authorizes the read without loading
        # the workspace setup payload; misses retain the locked path below.
        row = db.scalar(
            select(Conversation).where(
                Conversation.workspace_id == actor.workspace_id,
                Conversation.deal_id == deal_id,
                Conversation.owner_id == (None if deal_id else actor.user_id),
                Conversation.archived_at.is_(None),
            )
        )
        if row is not None:
            if deal_id:
                _get_deal(db, actor, deal_id)
            return row

    # Creation and restart retain the workspace lock and the post-lock
    # recheck, which serializes misses against the partial unique constraints.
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


def retain_enquiry_intake(db: Session, actor: Identity, file_id: UUID, deal: Deal) -> None:
    """Carry the approved upload into its deal without copying the private thread."""
    from app.services.deal_assistant import deal_checklist

    assessment = db.scalar(
        select(ConversationMessage)
        .join(Conversation, Conversation.id == ConversationMessage.conversation_id)
        .where(
            Conversation.workspace_id == actor.workspace_id,
            Conversation.owner_id == actor.user_id,
            ConversationMessage.role == "assistant",
            ConversationMessage.details["assessment_file_id"].as_string() == str(file_id),
        )
        .order_by(ConversationMessage.position.desc())
        .limit(1)
    )
    if assessment is None:
        return
    position = assessment.details.get("attachment_position")
    attachment = db.get(ConversationMessage, position) if isinstance(position, int) else None
    if (
        attachment is None or attachment.conversation_id != assessment.conversation_id
        or attachment.author_id != actor.user_id or attachment.role != "user"
    ):
        return
    original_position = attachment.details.get("original_attachment_position")
    if isinstance(original_position, int):
        original = db.get(ConversationMessage, original_position)
        if (
            original is not None and original.conversation_id == attachment.conversation_id
            and original.author_id == actor.user_id and original.role == "user"
        ):
            attachment = original
    row = open_conversation(db, actor, deal.id)
    key = f"web:enquiry-intake:{file_id}"
    if db.scalar(select(ConversationMessage.position).where(
        ConversationMessage.conversation_id == row.id, ConversationMessage.request_key == key,
    )) is not None:
        return
    filename = attachment.details.get("filename")
    db.add(ConversationMessage(
        conversation_id=row.id, request_key=key, role="user", author_id=actor.user_id,
        content=attachment.content, created_at=attachment.created_at,
        details={"filename": filename} if isinstance(filename, str) else {},
    ))
    db.add(ConversationMessage(
        conversation_id=row.id, request_key=f"{key}:created", role="assistant",
        content="商机已创建。你现在可以在此商机对话中继续处理。",
        details={"enquiry_created": True},
    ))
    db.flush()
    checklist = deal_checklist(db, deal)
    db.add(ConversationMessage(
        conversation_id=row.id, request_key=f"{key}:approved", role="assistant",
        content=checklist.text,
        details={**checklist.details, "enquiry_approval": True},
    ))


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
    query = select(ConversationMessage).where(
        ConversationMessage.conversation_id == row.id,
        ConversationMessage.details["batch_staged"].as_boolean().is_not(True),
        ConversationMessage.details["action"].as_string().is_distinct_from("evidence_batch"),
    )
    if before is not None:
        query = query.where(ConversationMessage.position < before)
    rows = list(db.scalars(query.order_by(ConversationMessage.position.desc()).limit(limit + 1)))
    cursor = rows[limit - 1].position if len(rows) > limit else None
    return list(reversed(rows[:limit])), cursor


def evidence_batch_files(db: Session, conversation_id: UUID, key: str):
    return list(db.scalars(select(ConversationMessage).where(
        ConversationMessage.conversation_id == conversation_id,
        ConversationMessage.request_key.startswith(f"{key}:file:"),
    ).order_by(ConversationMessage.request_key)))


def mascot_slots(db: Session, workspace_id: UUID, deal_ids: list[UUID]) -> dict[str, int]:
    """Reserve stable colors in creation order, including for deals that have no chat yet."""
    if not deal_ids:
        return {}
    dialect_name = db.get_bind().dialect.name
    registry = db.scalar(
        select(settings_for_reads(Workspace, dialect_name=dialect_name)["deal_mascots"])
        .where(Workspace.id == workspace_id)
    ) or {}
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
