import json
import re
from datetime import datetime
from hashlib import sha256
from typing import Annotated, Literal
from urllib.parse import quote
from uuid import NAMESPACE_URL, UUID, uuid5

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, Header, Query, UploadFile
from fastapi.responses import Response
from pydantic import Field, StringConstraints, ValidationError
from sqlalchemy import and_, delete, func, select
from sqlalchemy.orm import Session

from app.api.providers import get_provider_client
from app.api.routes import _get_deal
from app.api.schemas import FEISHU_REPORT_ACTION, StrictModel
from app.auth import Identity, get_current_identity
from app.config import Settings, get_settings
from app.db.conversations import Conversation, ConversationMessage
from app.db.models import Action, Deal, Finding, Requirement, utc_now
from app.db.session import get_db
from app.errors import APIError
from app.integrations.providers import ProviderClient
from app.services import conversations
from app.services.documents import MAX_PDF_BYTES
from app.services.mutations import require_editor

router = APIRouter(prefix="/api/v1/chat", tags=["assistant"])


class OpenConversation(StrictModel):
    deal_id: UUID | None = None


class ChatMessage(StrictModel):
    position: int
    role: Literal["user", "assistant"]
    channel: Literal["web", "feishu"]
    content: str
    details: dict = Field(default_factory=dict)
    created_at: datetime
    pending: bool = False


class ConversationFeed(StrictModel):
    id: UUID
    deal_id: UUID | None
    items: list[ChatMessage]
    next_cursor: int | None
    title: str | None = None
    mascot_slot: int | None = None


class TaskGuidance(StrictModel):
    text: str


class RenameConversation(StrictModel):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


class SavedConversation(StrictModel):
    id: UUID
    title: str
    active: bool
    deal_id: UUID | None = None
    mascot_slot: int | None = None
    closed: bool = False
    completed: bool = False


def feed(db, row, actor, before=None):
    from app.services.feishu_deal_links import legacy_card_sections

    slots = conversations.mascot_slots(db, row.workspace_id, [row.deal_id] if row.deal_id else [])
    first = conversations.first_user_message(db, row.id) if row.owner_id else None
    rows, cursor = conversations.messages(db, row, before)
    legacy_cards = {
        item.position: legacy_card_sections(item.content)
        for item in rows
        if item.channel == "feishu" and item.role == "assistant" and not item.details.get("sections")
        and "**" in item.content
    }
    batch_pending = any(item.details.get("batch_waiting") for item in rows)
    refreshed = _current_checklist_details(db, row, actor, rows) if row.deal_id and before is None and not batch_pending else {}
    labels = {
        label for item in rows for label in _pending_labels(item.details)
    } if row.deal_id else set()
    aliases = _report_aliases(db, row, labels) if labels else {}
    manuals = set()
    check_keys = set()
    if labels and any(item.details.get("steps") for item in rows):
        from app.services.delivery import SCREENING_LABELS

        manuals = {label for label, rule in db.execute(
            select(Requirement.label, Requirement.rule_inputs_json)
            .where(Requirement.workspace_id == row.workspace_id, Requirement.deal_id == row.deal_id,
                   Requirement.label.in_(labels), Requirement.rule_type == "buyer_document")
        ) if (rule or {}).get("kind") == "manual"}
        check_keys = set(db.scalars(select(Finding.check_key).where(
            Finding.workspace_id == row.workspace_id, Finding.deal_id == row.deal_id,
            Finding.check_key.in_((*SCREENING_LABELS, "counterparty_identity")),
        )))
    upload_prefix = f"web:{actor.user_id}:"
    return ConversationFeed(
        id=row.id,
        deal_id=row.deal_id,
        next_cursor=cursor,
        title=conversations.chat_title(first),
        mascot_slot=slots.get(str(row.deal_id)),
        items=[
            ChatMessage(
                position=item.position,
                role=item.role,
                channel=item.channel,
                content=legacy_cards[item.position][0] if item.position in legacy_cards else item.content,
                details={
                    **({"evidence_batch": True} if item.details.get("batch_waiting") else {}),
                    **({"upload_request_id": item.request_key.removeprefix(upload_prefix).partition(":")[0]}
                       if item.request_key.startswith(upload_prefix)
                       and (item.role == "user" and item.details.get("filename")
                            or item.role == "assistant" and item.details.get("attachment_positions")) else {}),
                    **({"delivery_event": "buyer_confirmed"} if item.role == "assistant"
                       and item.request_key.startswith("web:delivery:")
                       and item.request_key.endswith(":delivery.buyer_confirmed") else {}),
                    **{
                        key: value for key, value in {
                            **_linked_checklist(item.details, row.deal_id, aliases, manuals, check_keys),
                            **({"sections": legacy_cards[item.position][1]}
                               if item.position in legacy_cards and legacy_cards[item.position][1] else {}),
                            **refreshed.get(item.position, {}),
                        }.items()
                        if key not in {
                            "action_proposal", "action_question", "chat_title",
                            "attachment_preview_only", "attachment_file_id",
                            "enquiry_extraction",
                            "batch_total", "batch_digest", "batch_staged", "batch_waiting", "batch_result",
                        }
                        and (key != "workspace_action" or item.author_id == actor.user_id)
                    },
                },
                created_at=item.created_at,
                pending=item.pending_at is not None or bool(item.details.get("batch_waiting")),
            )
            for item in rows
        ],
    )


def _current_checklist_details(db, row, actor, messages):
    """Project the current deal onto the newest checklist. Stored replies are snapshots."""
    from app.integrations.feishu_workspace_answers import (
        CHECKLIST_HEADINGS,
        COMPLIANCE_CHECKLIST_HEADING,
        LEGACY_CHECKLIST_REFERENCE,
        LEGACY_EORI_HEADING,
        RESEARCH_CHECKLIST_HEADING,
        compliance_checklist_sources,
        progress_checklist,
    )
    from app.services.delivery import case_view

    for item in reversed(messages):
        if item.role != "assistant":
            continue
        sections = item.details.get("sections", [])
        headings = {section.get("label") for section in sections}
        language = next((chinese for chinese, labels in CHECKLIST_HEADINGS.items()
                         if headings.issuperset(labels[:2])), None)
        if language is None:
            continue

        deal = _get_deal(db, actor, row.deal_id)
        view = case_view(db, deal)
        if view.packet is None:
            break
        sources = item.details.get("sources", [])
        known_urls = {source.get("url") for source in sources}
        return {item.position: {
            "checklist_revision": view.revision,
            "sources": [*sources, *(source for source in compliance_checklist_sources(view)
                                     if source["url"] not in known_urls)],
            "compliance_discoveries": [entry.model_dump(mode="json") for entry in view.packet.compliance_discoveries],
            "sections": [
                *({"label": label, "text": text} for label, text in progress_checklist(view, chinese=language)),
                *(section for section in sections if section.get("label") not in (
                    *CHECKLIST_HEADINGS[language], COMPLIANCE_CHECKLIST_HEADING[language],
                    LEGACY_EORI_HEADING[language], LEGACY_CHECKLIST_REFERENCE[language],
                    RESEARCH_CHECKLIST_HEADING[language],
                )),
            ],
        }}
    return {}


def _report_aliases(db, row, titles):
    from app.integrations.import_clearance import CHECK_KEY as CLEARANCE_CHECK
    from app.services.delivery import CHECK_LABELS

    aliases = {}
    for title, kind, label, check_key in db.execute(
        select(Action.title, Action.action_type, Requirement.label, Finding.check_key)
        .outerjoin(Finding, and_(
            Action.workspace_id == Finding.workspace_id, Action.deal_id == Finding.deal_id,
            Action.finding_id == Finding.id,
        ))
        .outerjoin(Requirement, and_(
            Finding.workspace_id == Requirement.workspace_id, Finding.deal_id == Requirement.deal_id,
            Finding.requirement_id == Requirement.id,
        ))
        .where(Action.workspace_id == row.workspace_id, Action.deal_id == row.deal_id, Action.title.in_(titles))
    ):
        if check_key == CLEARANCE_CHECK:
            label = CHECK_LABELS[CLEARANCE_CHECK]
        aliases.setdefault(title, set()).add(label if kind == FEISHU_REPORT_ACTION else None)
    return aliases


def _pending_labels(details):
    return {
        line.removeprefix("• ") for section in details.get("sections", [])
        if section.get("label") in {"待处理", "Still open"}
        for line in section["text"].splitlines() if line.startswith("• ")
    }


def _linked_checklist(details, deal_id, aliases, manuals, check_keys):
    from app.integrations.feishu_workspace_answers import CHECKLIST_HEADINGS, RESEARCH_CHECKLIST_HEADING
    from app.services.delivery import CHECK_LABELS, SCREENING_LABELS

    if deal_id:
        details = _merge_legacy_reference_checklist(details)
        if sections := details.get("sections"):
            coverage = set(RESEARCH_CHECKLIST_HEADING.values())
            verified = {headings[0] for headings in CHECKLIST_HEADINGS.values()}
            details = {**details, "sections": [
                {**section, "text": "\n".join(
                    line for line in section["text"].splitlines()
                    if line.removeprefix("• ").strip() not in coverage
                ) or ("暂无已通过的核验项。" if section["label"] == "已核对" else "No checks are recorded as passed.")}
                if section.get("label") in verified else section
                for section in sections if section.get("label") not in coverage
            ]}
    if not (labels := _pending_labels(details)):
        return details
    sections = details["sections"]
    redundant = {f"• {title}" for title, targets in aliases.items()
                 if title in labels and targets.issubset(labels - {title})}
    if redundant:
        sections = [
            {**section, "text": "\n".join(line for line in section["text"].splitlines() if line not in redundant)}
            if section.get("label") in {"待处理", "Still open"} else section
            for section in sections
        ]
        details = {**details, "sections": sections}

    # The old status-card producer emitted these task types in this order, capped
    # at two, and wrapped each in a reply choice. Other producers keep their steps.
    steps = details.get("steps", [])
    choices = details.get("choices", [])
    if steps and len(choices) == len(steps) and all(
        choice.get("label") == (step if len(step) <= 26 else step[:25] + "…")
        for step, choice in zip(steps, choices, strict=True)
    ):
        verified_section = any(section.get("label") in {"已核对", "Verified"} for section in sections)
        has_deal_source = any(source.get("url", "").partition("?")[0] == f"/twins/{deal_id}"
                              for source in details.get("sources", []))
        linked_step_count = min(2, sum((
            any(key in check_keys and name in labels for key, name in SCREENING_LABELS.items()),
            bool(labels.intersection(manuals)),
            "counterparty_identity" in check_keys and CHECK_LABELS["counterparty_identity"] in labels,
        )))
        if verified_section and has_deal_source and len(steps) == linked_step_count:
            details = {**details, "steps": [], "choices": []}
    return details


def _merge_legacy_reference_checklist(details):
    from app.integrations.feishu_workspace_answers import CHECKLIST_HEADINGS, LEGACY_CHECKLIST_REFERENCE

    sections = details.get("sections", [])
    for chinese, legacy_heading in LEGACY_CHECKLIST_REFERENCE.items():
        reference = next((section for section in sections if section.get("label") == legacy_heading), None)
        if reference is None:
            continue
        pending_heading = CHECKLIST_HEADINGS[chinese][1]
        pending = next((section for section in sections if section.get("label") == pending_heading), None)
        lines = (pending["text"].splitlines() if pending else []) + reference["text"].splitlines()
        merged = {"label": pending_heading, "text": "\n".join(dict.fromkeys(
            line for line in lines if line.startswith("• ")
        )) or reference["text"]}
        sections = [
            merged if section is (pending or reference) else section
            for section in sections if section is not reference or pending is None
        ]
        return {**details, "sections": sections}
    return details


def queued_feed(db, row, actor, background, settings, position):
    result = feed(db, row, actor)
    db.rollback()
    if position is not None and hosted_chat(settings):
        from app.services.conversation_worker import process_submitted_message

        background.add_task(process_submitted_message, settings, position)
    return result


def hosted_chat(settings: Settings) -> bool:
    return bool(settings.vercel == "1" or settings.vercel_env)


def _conversation_version(db, row, actor):
    """Read small change markers before rebuilding the full checklist/feed."""
    messages = ConversationMessage.conversation_id == row.id
    revision = select(Deal.revision).where(
        Deal.id == row.deal_id, Deal.workspace_id == row.workspace_id,
    ).scalar_subquery()
    expired = select(func.count()).select_from(Finding).where(
        Finding.workspace_id == row.workspace_id, Finding.deal_id == row.deal_id,
        Finding.is_current.is_(True), Finding.valid_until <= utc_now(),
    ).scalar_subquery()
    title = select(ConversationMessage.details["chat_title"].as_string()).where(
        messages, ConversationMessage.role == "user",
    ).order_by(ConversationMessage.position).limit(1).correlate(None).scalar_subquery()
    due = (
        select(ConversationMessage.position)
        .where(messages, ConversationMessage.pending_at <= utc_now())
        .order_by(ConversationMessage.pending_at, ConversationMessage.position)
        .limit(1).correlate(None).scalar_subquery()
    )
    last, pending, revision, expired, title, due = db.execute(select(
        func.max(ConversationMessage.position),
        func.count(ConversationMessage.pending_at), revision, expired, title, due,
    ).where(messages)).one()
    value = [str(actor.user_id), actor.role, str(row.id), str(row.archived_at),
             last, pending, revision, expired, title]
    version = '"' + sha256(json.dumps(value).encode()).hexdigest()[:24] + '"'
    headers = {"ETag": version, "Cache-Control": "no-store"}
    if revision is not None:
        headers["X-Deal-Revision"] = str(revision)
    return headers, due


@router.post("/conversations", response_model=ConversationFeed)
def open_chat(
    body: OpenConversation,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
    row = conversations.open_conversation(db, actor, body.deal_id)
    db.commit()
    return feed(db, row, actor)


@router.post(
    "/conversations/{conversation_id}/workspace-actions/{position}/confirm",
    response_model=ConversationFeed,
)
def confirm_workspace_action(
    conversation_id: UUID,
    position: int,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> ConversationFeed:
    from app.services import workspace_chat_actions

    require_editor(actor)
    conversations.lock_workspace(db, actor.workspace_id)
    row = conversations.get_conversation(db, actor, conversation_id)
    message = db.get(ConversationMessage, position)
    if (
        row.archived_at is not None or message is None or message.conversation_id != row.id
        or message.author_id != actor.user_id or message.role != "assistant"
        or message.channel != "web" or message.pending_at is not None
    ):
        raise APIError(404, "action_proposal_unavailable", "变更草稿不可用。")
    key = f"web:workspace-action:{position}"
    if db.scalar(select(ConversationMessage.position).where(
        ConversationMessage.conversation_id == row.id, ConversationMessage.request_key == key,
    )) is not None:
        return feed(db, row, actor)
    try:
        proposal = workspace_chat_actions.WorkspaceActionProposal.model_validate(
            message.details.get("action_proposal")
        )
    except ValidationError as error:
        raise APIError(404, "action_proposal_unavailable", "变更草稿不可用。") from error
    source = None
    if proposal.kind == "save_workspace_pdf":
        attachment_position = message.details.get("attachment_position")
        source = db.get(ConversationMessage, attachment_position) if attachment_position else None
        if (
            not source or source.conversation_id != row.id or source.author_id != actor.user_id
            or f"{source.request_key}:answer" != message.request_key
            or source.details.get("attachment_preview_only")
        ):
            raise APIError(409, "action_pdf_unavailable", "PDF 已失效，请重新添加。")
    path = workspace_chat_actions.apply(
        db, actor, settings, proposal, key, payload=source.payload if source else None,
    )
    if source:
        conversations.consume_attachment(source)
    message.details = {
        name: value for name, value in message.details.items()
        if name not in {"workspace_action", "action_proposal"}
    }
    details: dict = {"sources": [{"label": "查看更新后的记录", "url": path}]}
    if proposal.kind == "edit_deal":
        details["deal_id"] = str(proposal.target_id)
    db.add(ConversationMessage(
        conversation_id=row.id, request_key=key, role="assistant",
        content=f"已保存：{proposal.subject}。", details=details,
    ))
    db.commit()
    return feed(db, row, actor)


@router.post("/conversations/new-home", response_model=ConversationFeed)
def restart_chat(actor: Identity = Depends(get_current_identity), db: Session = Depends(get_db)):
    row = conversations.open_conversation(db, actor, restart=True)
    db.commit()
    return feed(db, row, actor)


@router.get("/conversations", response_model=list[SavedConversation])
def saved_conversations(
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
    first_position = (
        select(ConversationMessage.position)
        .where(
            ConversationMessage.conversation_id == Conversation.id,
            ConversationMessage.role == "user",
        )
        .order_by(ConversationMessage.position)
        .limit(1)
        .correlate(Conversation)
        .scalar_subquery()
    )
    personal = db.execute(
        select(Conversation, ConversationMessage)
        .join(ConversationMessage, ConversationMessage.position == first_position)
        .where(
            Conversation.workspace_id == actor.workspace_id,
            Conversation.owner_id == actor.user_id,
        )
        .order_by(Conversation.created_at.desc(), Conversation.id)
    ).all()
    deals = db.execute(
        select(Deal, Conversation.id)
        .outerjoin(Conversation, and_(
            Conversation.workspace_id == Deal.workspace_id, Conversation.deal_id == Deal.id,
        ))
        .where(Deal.workspace_id == actor.workspace_id)
        .order_by(Deal.updated_at.desc(), Deal.id)
    ).all()
    slots = conversations.mascot_slots(db, actor.workspace_id, [deal.id for deal, _ in deals])
    return [
        SavedConversation(
            id=row.id, title=conversations.chat_title(first) or "新对话",
            active=row.archived_at is None,
        )
        for row, first in personal
    ] + [
        SavedConversation(
            id=conversation_id or deal.id,
            title=deal.title,
            active=deal.lifecycle_state == "active",
            deal_id=deal.id,
            mascot_slot=slots.get(str(deal.id)),
            completed=bool((deal.delivery or {}).get("completion")),
            closed=(deal.lifecycle_state != "active" or deal.commercial_stage == "lost"
                    or bool((deal.delivery or {}).get("completion"))),
        )
        for deal, conversation_id in deals
    ]


@router.patch("/conversations/{conversation_id}", response_model=SavedConversation)
def rename_conversation(
    conversation_id: UUID, body: RenameConversation,
    actor: Identity = Depends(get_current_identity), db: Session = Depends(get_db),
):
    conversations.lock_workspace(db, actor.workspace_id)
    row = conversations.get_conversation(db, actor, conversation_id)
    if row.deal_id:
        raise APIError(409, "deal_chat_title_managed", "商机对话名称与商机名称同步。")
    first = conversations.first_user_message(db, row.id)
    if first is None:
        raise APIError(409, "conversation_empty", "请先发送一条消息。")
    db.refresh(first, with_for_update=True)
    title = " ".join(body.title.split())
    first.details = {**first.details, "chat_title": title}
    db.commit()
    return SavedConversation(id=row.id, title=title, active=row.archived_at is None)


@router.delete("/conversations/{conversation_id}", status_code=204)
def delete_conversation(
    conversation_id: UUID,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
    conversations.lock_workspace(db, actor.workspace_id)
    row = conversations.get_conversation(db, actor, conversation_id)
    if row.deal_id:
        raise APIError(409, "deal_chat_cannot_be_deleted", "商机对话不可删除。")
    if db.get_bind().dialect.name == "sqlite":
        db.execute(delete(ConversationMessage).where(ConversationMessage.conversation_id == row.id))
    db.delete(row)
    db.commit()


@router.post("/conversations/{conversation_id}/reopen", response_model=ConversationFeed)
def reopen_conversation(
    conversation_id: UUID,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
    conversations.lock_workspace(db, actor.workspace_id)
    row = conversations.get_conversation(db, actor, conversation_id)
    if row.owner_id != actor.user_id:
        raise APIError(404, "conversation_not_found", "对话不可用。")
    if row.archived_at is not None:
        current = db.scalar(select(Conversation).where(
            Conversation.workspace_id == actor.workspace_id,
            Conversation.owner_id == actor.user_id,
            Conversation.archived_at.is_(None),
        ))
        if current:
            current.archived_at = utc_now()
            db.flush()
        row.archived_at = None
    db.commit()
    return feed(db, row, actor)


@router.get("/conversations/{conversation_id}", response_model=ConversationFeed,
            responses={304: {"description": "Conversation unchanged"}})
def conversation_feed(
    conversation_id: UUID,
    background: BackgroundTasks,
    response: Response,
    before: int | None = Query(None, gt=0),
    if_none_match: str | None = Header(None),
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    row = conversations.get_conversation(db, actor, conversation_id)
    if before is not None:
        return feed(db, row, actor, before)
    headers, due_position = _conversation_version(db, row, actor)
    response.headers.update(headers)
    if if_none_match == headers["ETag"]:
        resume = due_position is not None and not row.archived_at and hosted_chat(settings)
        db.rollback()
        if resume:
            from app.services.conversation_worker import process_submitted_message

            background.add_task(process_submitted_message, settings, due_position)
        return Response(status_code=304, headers=headers)
    if row.archived_at or not hosted_chat(settings):
        return feed(db, row, actor)
    return queued_feed(db, row, actor, background, settings, due_position)


@router.get("/conversations/{conversation_id}/task-guidance", response_model=TaskGuidance)
def conversation_task_guidance(
    conversation_id: UUID,
    task: Annotated[str, Query(min_length=1, max_length=500)],
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
    from app.services.deal_assistant import task_guidance
    from app.services.delivery import case_view

    row = conversations.get_conversation(db, actor, conversation_id)
    if row.deal_id is None:
        raise APIError(404, "task_requires_deal", "此对话没有关联商机。")
    deal = _get_deal(db, actor, row.deal_id)
    return TaskGuidance(text=task_guidance(db, deal, task, case_view(db, deal)))


@router.post(
    "/conversations/{conversation_id}/messages", response_model=ConversationFeed, status_code=202
)
def send_message(
    conversation_id: UUID,
    background: BackgroundTasks,
    request_id: UUID = Form(),
    text: str = Form(default="", max_length=4000),
    task: str = Form(default="", max_length=500),
    action: Literal["message", "report_delay", "delivery_help", "quick_question"] = Form(default="message"),
    release_number: int | None = Form(default=None, ge=1, le=9999),
    file: UploadFile | None = File(default=None),
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    conversation = conversations.get_conversation(db, actor, conversation_id)
    if conversation.archived_at:
        raise APIError(409, "conversation_archived", "此对话已归档，请开启新对话。")
    text = text.strip()
    task = task.strip()
    if task and (not conversation.deal_id or action != "message"):
        raise APIError(422, "task_requires_deal", "请在对应商机对话中选择待处理事项。")
    if action == "quick_question" and (not conversation.deal_id or not text or file):
        raise APIError(422, "quick_question_requires_deal", "请在商机对话中选择快捷提问。")
    attachment = None
    if file:
        require_editor(actor)
        data = file.file.read(MAX_PDF_BYTES + 1)
        if len(data) > MAX_PDF_BYTES or not data.startswith(b"%PDF-"):
            raise APIError(422, "invalid_pdf", "请上传 3 MB 以内的 PDF。")
        filename = (file.filename or "资料.pdf").replace("\\", "/").rsplit("/", 1)[-1][:180]
        attachment = (filename, data)
    if action in {"report_delay", "delivery_help"}:
        require_editor(actor)
        if not conversation.deal_id or not text or attachment:
            raise APIError(422, "delay_report_required", "请在商机对话中说明验收变更。")
    if not text and attachment is None and not task:
        raise APIError(422, "empty_message", "请输入问题或添加 PDF。")
    conversations.lock_workspace(db, actor.workspace_id)
    row = conversations.get_conversation(db, actor, conversation_id)
    if row.archived_at:
        raise APIError(409, "conversation_archived", "此对话已归档，请开启新对话。")
    key = f"web:{actor.user_id}:{request_id}"
    previous = db.scalar(
        select(ConversationMessage.position).where(
            ConversationMessage.conversation_id == row.id,
            ConversationMessage.request_key == key,
        )
    )
    if previous is None:
        message = ConversationMessage(
            conversation_id=row.id,
            request_key=key,
            author_id=actor.user_id,
            role="user",
            content=text,
            details={
                **({"filename": attachment[0]} if attachment else {"action": action}),
                **({"task": task} if task else {}),
                **({"release_number": release_number} if release_number is not None and row.deal_id else {}),
            },
            payload=attachment[1] if attachment else None,
            pending_at=utc_now(),
        )
        db.add(message)
        db.flush()
        previous = message.position
    db.commit()
    return queued_feed(db, row, actor, background, settings, previous)


@router.post(
    "/conversations/{conversation_id}/messages/batch", response_model=ConversationFeed, status_code=202
)
def send_evidence_batch(
    conversation_id: UUID,
    background: BackgroundTasks,
    request_id: UUID = Form(),
    total_files: int = Form(ge=2, le=40),
    offset: int = Form(ge=0, le=39),
    text: str = Form(default="", max_length=4000),
    files: list[UploadFile] = File(min_length=1, max_length=40),
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    require_editor(actor)
    conversations.lock_workspace(db, actor.workspace_id)
    row = conversations.get_conversation(db, actor, conversation_id)
    if row.archived_at or not row.deal_id:
        raise APIError(409, "evidence_batch_requires_deal", "请在使用中的商机对话上传多份 PDF。")
    if offset + len(files) > total_files:
        raise APIError(422, "evidence_batch_invalid", "批次文件数量不一致。")
    attachments = []
    size = 0
    for file in files:
        data = file.file.read(MAX_PDF_BYTES + 1)
        if len(data) > MAX_PDF_BYTES or not data.startswith(b"%PDF-"):
            raise APIError(422, "invalid_pdf", "请上传 3 MB 以内的 PDF。")
        size += len(data)
        if size > 4_000_000:
            raise APIError(413, "evidence_batch_too_large", "此批文件过大，请分批上传。")
        filename = (file.filename or "资料.pdf").replace("\\", "/").rsplit("/", 1)[-1][:180]
        attachments.append((filename, data, sha256(data).hexdigest()))

    key = f"web:{actor.user_id}:{request_id}"
    records = conversations.evidence_batch_files(db, row.id, key)
    if len(records) < offset or any(record.details["batch_total"] != total_files for record in records):
        raise APIError(409, "evidence_batch_conflict", "批次已变化，请重新发送。")
    for index, (filename, data, digest) in enumerate(attachments, offset):
        if index < len(records):
            existing = records[index]
            if existing.details["batch_digest"] != digest or existing.details["filename"] != filename:
                raise APIError(409, "evidence_batch_conflict", "批次已变化，请重新发送。")
            continue
        record = ConversationMessage(
            conversation_id=row.id, request_key=f"{key}:file:{index:02d}",
            author_id=actor.user_id, role="user", content=text.strip() if index == 0 else "",
            details={"filename": filename, "batch_total": total_files, "batch_digest": digest, "batch_staged": True},
            payload=data,
        )
        db.add(record)
        records.append(record)
    position = None
    if len(records) == total_files:
        batch = db.scalar(select(ConversationMessage).where(
            ConversationMessage.conversation_id == row.id, ConversationMessage.request_key == key,
        ))
        if batch is None:
            for record in records:
                record.details = {**record.details, "batch_staged": False, "batch_waiting": True}
            batch = ConversationMessage(
                conversation_id=row.id, request_key=key, author_id=actor.user_id,
                role="user", content="", details={"action": "evidence_batch"}, pending_at=utc_now(),
            )
            db.add(batch)
            db.flush()
        position = batch.position if batch.pending_at is not None else None
    db.commit()
    return queued_feed(db, row, actor, background, settings, position)


class FeishuChatConnection(StrictModel):
    configured: bool
    connected: bool
    group: str | None = None


class ConnectionDecision(StrictModel):
    connected: bool


class FeishuLinkReceipt(StrictModel):
    job_id: UUID


class ConnectDealRequest(StrictModel):
    existing_message: str | None = Field(default=None, max_length=160)


class FeishuDealState(StrictModel):
    linked: bool
    url: str | None = None


def connection_state(db, settings, actor):
    from app.db.models import Workspace
    from app.db.workspace_read_settings import settings_for_reads
    from app.services.feishu_deal_links import configured

    ready = configured(settings, actor.workspace_id)
    connected = False
    if ready:
        dialect_name = db.get_bind().dialect.name
        workspace_settings = settings_for_reads(Workspace, dialect_name=dialect_name)
        flag = workspace_settings["feishu_connection_enabled"]
        kind = (func.json_typeof(flag) if dialect_name == "postgresql"
                else func.json_type(workspace_settings, "$.feishu_connection_enabled"))
        row = db.execute(select(Workspace.id, flag, kind).where(
            Workspace.id == actor.workspace_id,
        )).one_or_none()
        # Missing means enabled by default; an explicit JSON null remains disabled.
        connected = bool(row and (True if row[2] is None else row[1]))
    return FeishuChatConnection(
        configured=ready,
        connected=connected,
        group="已配置的团队群" if ready else None,
    )


@router.get("/feishu", response_model=FeishuChatConnection)
def get_feishu_connection(
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    return connection_state(db, settings, actor)


@router.put("/feishu", response_model=FeishuChatConnection)
def update_feishu_connection(
    body: ConnectionDecision,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    from app.services.feishu_deal_links import configured

    if actor.role != "owner":
        raise APIError(403, "owner_required", "只有工作区所有者可以管理飞书连接。")
    if not configured(settings, actor.workspace_id):
        raise APIError(409, "feishu_not_configured", "此工作区尚未配置飞书团队群。")
    if body.connected:
        raise APIError(409, "feishu_authorization_required", "请使用飞书授权连接。")
    workspace = conversations.lock_workspace(db, actor.workspace_id)
    workspace.setup = {**(workspace.setup or {}), "feishu_connection_enabled": False}
    db.commit()
    return connection_state(db, settings, actor)


@router.post("/feishu/deals/{deal_id}", response_model=FeishuLinkReceipt, status_code=202)
def link_feishu_deal(
    deal_id: UUID,
    body: ConnectDealRequest,
    background: BackgroundTasks,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    from app.services.feishu_deal_links import deliver_submitted_message, link

    require_editor(actor)
    workspace = conversations.lock_workspace(db, actor.workspace_id)
    job_id = link(
        db, settings, actor, workspace, _get_deal(db, actor, deal_id), body.existing_message
    )
    db.commit()
    if settings.vercel == "1" or settings.vercel_env:
        background.add_task(deliver_submitted_message, settings, job_id)
    return FeishuLinkReceipt(job_id=job_id)


@router.get("/feishu/deals/{deal_id}", response_model=FeishuDealState)
def get_feishu_deal(
    deal_id: UUID,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    from app.integrations.feishu import _delivery_thread
    from app.services.feishu_deal_links import discussion_url

    _get_deal(db, actor, deal_id)
    thread = _delivery_thread(db, settings, actor.workspace_id, deal_id)
    active = connection_state(db, settings, actor).connected
    return FeishuDealState(
        linked=thread is not None,
        url=discussion_url(settings, thread) if thread and active else None,
    )


@router.post(
    "/conversations/{conversation_id}/messages/{position}/share",
    response_model=FeishuLinkReceipt,
    status_code=202,
)
def share_deal_message(
    conversation_id: UUID,
    position: int,
    background: BackgroundTasks,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    from app.integrations.feishu import _delivery_thread
    from app.services.feishu_deal_links import deliver_submitted_message, queue_message

    require_editor(actor)
    conversations.lock_workspace(db, actor.workspace_id)
    row = conversations.get_conversation(db, actor, conversation_id)
    if row.deal_id is None:
        raise APIError(409, "private_conversation", "工作区私聊不可转发到飞书。")
    message = db.get(ConversationMessage, position)
    if (
        message is None
        or message.conversation_id != row.id
        or message.role != "assistant"
        or message.channel != "web"
    ):
        raise APIError(404, "chat_message_not_found", "没有可发送的回复。")
    thread = _delivery_thread(db, settings, actor.workspace_id, row.deal_id)
    if not thread:
        raise APIError(409, "feishu_thread_unavailable", "请先关联此商机的飞书讨论。")
    job_id = queue_message(db, thread, message)
    db.commit()
    if settings.vercel == "1" or settings.vercel_env:
        background.add_task(deliver_submitted_message, settings, job_id)
    return FeishuLinkReceipt(job_id=job_id)


@router.get("/conversations/{conversation_id}/attachments/{position}/file", response_class=Response)
def chat_attachment(
    conversation_id: UUID,
    position: int,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
    from app.api.workspace_files import download_file
    from app.api.workflows import download_document

    row = conversations.get_conversation(db, actor, conversation_id)
    message = db.get(ConversationMessage, position)
    filename = message.details.get("filename") if message else None
    if (
        message is None or message.conversation_id != row.id or message.role != "user"
        or message.channel != "web" or not isinstance(filename, str)
    ):
        raise APIError(404, "attachment_not_found", "附件已失效。")
    if data := message.payload:
        return Response(data, media_type="application/pdf", headers={
            "Content-Disposition": "inline; filename*=UTF-8''" + quote(filename, safe=""),
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
        })
    if file_id := message.details.get("attachment_file_id"):
        return download_file(UUID(file_id), inline=True, actor=actor, db=db)

    # Older uploads retained their accepted evidence or enquiry file.
    if row.deal_id and message.request_key.startswith("web:enquiry-intake:"):
        file_id = UUID(message.request_key.removeprefix("web:enquiry-intake:"))
        return download_file(file_id, inline=True, actor=actor, db=db)
    reply = db.scalar(select(ConversationMessage).where(
        ConversationMessage.conversation_id == row.id,
        ConversationMessage.request_key == f"{message.request_key}:answer",
        ConversationMessage.role == "assistant",
    ))
    if reply:
        file_id = reply.details.get("assessment_file_id")
        if isinstance(file_id, str):
            return download_file(UUID(file_id), inline=True, actor=actor, db=db)
        for source in reply.details.get("sources", []):
            document = re.fullmatch(
                rf"/api/v1/deals/{row.deal_id}/documents/([0-9a-f-]{{36}})/file",
                source.get("url", ""),
            )
            if row.deal_id and document and source.get("label") == filename:
                return download_document(row.deal_id, UUID(document[1]), identity=actor, db=db)
    raise APIError(404, "attachment_not_found", "此附件的原件已不可用。")


@router.post(
    "/conversations/{conversation_id}/attachments/{position}/confirm-enquiry",
    response_model=ConversationFeed,
    status_code=202,
)
def confirm_enquiry(
    conversation_id: UUID,
    position: int,
    background: BackgroundTasks,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    require_editor(actor)
    conversations.lock_workspace(db, actor.workspace_id)
    row = conversations.get_conversation(db, actor, conversation_id)
    source = db.get(ConversationMessage, position)
    if (
        row.deal_id is not None
        or row.archived_at
        or source is None
        or source.conversation_id != row.id
        or source.author_id != actor.user_id
    ):
        raise APIError(404, "attachment_not_found", "附件已失效。")
    request = uuid5(NAMESPACE_URL, f"{row.id}:{position}:confirmed-enquiry")
    key = f"web:{actor.user_id}:{request}"
    previous = db.scalar(
        select(ConversationMessage.position).where(
            ConversationMessage.conversation_id == row.id,
            ConversationMessage.request_key == key,
        )
    )
    if previous is None:
        if not source.payload or source.pending_at is not None or source.details.get("attachment_preview_only"):
            raise APIError(409, "attachment_not_ready", "此附件当前无法确认。")
        message = ConversationMessage(
            conversation_id=row.id,
            author_id=actor.user_id,
            request_key=key,
            role="user",
            content="将这份询盘建成商机",
            details={
                **source.details, "action": "confirm_enquiry",
                "original_attachment_position": source.position,
            },
            payload=source.payload,
            pending_at=utc_now(),
        )
        db.add(message)
        conversations.consume_attachment(source)
        db.flush()
        previous = message.position
    db.commit()
    return queued_feed(db, row, actor, background, settings, previous)


@router.post(
    "/conversations/{conversation_id}/lead-proposals/{position}/confirm",
    response_model=ConversationFeed,
)
def confirm_manual_lead(
    conversation_id: UUID,
    position: int,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
    providers: ProviderClient = Depends(get_provider_client),
) -> ConversationFeed:
    from app.api.workflows import ManualLead
    from app.services.deal_assistant import create_assessed_manual_lead, manual_lead_assessment
    from app.services.enquiry_intake import reassess_deal_rules
    from app.services.feishu_deal_links import link_web_deal

    require_editor(actor)
    conversations.lock_workspace(db, actor.workspace_id)
    row = conversations.get_conversation(db, actor, conversation_id)
    proposal = db.get(ConversationMessage, position)
    if (
        row.deal_id is not None
        or row.archived_at is not None
        or proposal is None
        or proposal.conversation_id != row.id
        or proposal.role != "assistant"
        or proposal.channel != "web"
        or proposal.pending_at is not None
    ):
        raise APIError(404, "lead_proposal_not_found", "商机草稿已失效。")
    key = f"web:lead-proposal:{position}"
    previous = db.scalar(
        select(ConversationMessage.position).where(
            ConversationMessage.conversation_id == row.id,
            ConversationMessage.request_key == key,
        )
    )
    if previous is None:
        draft = proposal.details.get("manual_lead")
        if not isinstance(draft, dict):
            raise APIError(404, "lead_proposal_not_found", "商机草稿已失效。")
        if not proposal.details.get("manual_lead_assessment"):
            raise APIError(409, "enquiry_assessment_required", "请重新提交询盘，完成评估后再确认。")
        try:
            assessment = manual_lead_assessment.validate_python(
                proposal.details["manual_lead_assessment"]
            )
            lead = ManualLead.model_validate({
                **draft,
                "submission_id": uuid5(NAMESPACE_URL, f"{row.id}:{position}:manual-lead"),
            })
        except ValidationError as error:
            raise APIError(422, "invalid_lead_proposal", "商机草稿资料不完整。") from error
        related = db.scalars(select(ConversationMessage).where(
            ConversationMessage.conversation_id == row.id,
            ConversationMessage.role == "assistant",
            ConversationMessage.position != position,
            ConversationMessage.details["manual_lead_assessment"]["original_text"].as_string()
            == assessment.original_text,
        ))
        for candidate in related:
            if not candidate.details.get("manual_lead"):
                raise APIError(409, "lead_already_confirmed", "这份询盘已创建商机。")
            if candidate.position > position:
                raise APIError(409, "lead_proposal_superseded", "请确认最新的商机评估草稿。")
        created = create_assessed_manual_lead(db, actor, lead, assessment)
        reassess_deal_rules(db, created, providers, enquiry_text=assessment.source_text)
        link_web_deal(db, settings, actor, created)
        proposal.details = {
            name: value for name, value in proposal.details.items() if name != "manual_lead"
        }
        db.add(ConversationMessage(
            conversation_id=row.id,
            request_key=key,
            role="assistant",
            content=f"已创建商机：{created.title}。交易方、贸易及产品适配评估已记录。",
            details={"deal_id": str(created.id), "revision": created.revision},
        ))
    db.commit()
    return feed(db, row, actor)
