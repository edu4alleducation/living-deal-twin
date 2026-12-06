"""Explicit handoff and conversation mirroring for authorized Feishu discussions."""

from __future__ import annotations

import logging
import re
from types import SimpleNamespace
from urllib.parse import urlencode, urlsplit
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.orm import Session

from app.auth import Identity
from app.config import Settings
from app.db.conversations import Conversation, ConversationMessage
from app.db.models import Deal, Workspace
from app.errors import APIError
from app.integrations.feishu_models import FeishuInbox
from app.services.conversations import open_conversation

HANDOFF = "link_conversation"
SHARED_MESSAGE = "share_conversation_message"
logger = logging.getLogger(__name__)


def queue_message(db: Session, thread: FeishuInbox, message: ConversationMessage) -> UUID:
    from app.integrations.feishu import _enqueue_outbound

    return _enqueue_outbound(db, thread, SHARED_MESSAGE, {
        "deal_id": thread.parameters["deal_id"],
        "position": message.position,
    })


def queue_web_turn(db, settings, actor, workspace, deal, request, answer=None, *, additional_requests=()) -> None:
    from app.integrations.feishu import _delivery_thread

    if (
        actor.role not in {"owner", "editor"}
        or actor.user_id not in settings.feishu_user_bindings.values()
        or not configured(settings, workspace.id) or not enabled(workspace)
    ):
        return
    thread = _delivery_thread(db, settings, workspace.id, deal.id)
    if thread is None and (event_key := link_web_deal(db, settings, actor, deal)):
        thread = db.scalar(select(FeishuInbox).where(FeishuInbox.event_key == event_key))
    if thread:
        db.flush()
        for message in (request, *additional_requests, answer):
            if message is not None:
                queue_message(db, thread, message)


def queue_workflow_action(
    db: Session, settings: Settings, actor: Identity, deal_id: UUID, revision: int, kind: str,
) -> None:
    if not configured(settings, actor.workspace_id):
        return
    deal = db.get(Deal, deal_id)
    if deal is None or deal.workspace_id != actor.workspace_id:
        return
    request = db.scalar(select(ConversationMessage).join(Conversation).where(
        Conversation.workspace_id == actor.workspace_id,
        Conversation.deal_id == deal_id,
        Conversation.archived_at.is_(None),
        ConversationMessage.request_key == f"web:delivery-action:{revision}:{kind}",
        ConversationMessage.author_id == actor.user_id,
        ConversationMessage.role == "user",
        ConversationMessage.channel == "web",
    ))
    if request is not None:
        queue_web_turn(db, settings, actor, db.get(Workspace, actor.workspace_id), deal, request)


def link_web_deal(db: Session, settings: Settings, actor: Identity, deal: Deal) -> UUID | None:
    if (
        actor.role not in {"owner", "editor"} or deal.lifecycle_state != "active"
        or not configured(settings, actor.workspace_id)
        or actor.user_id not in settings.feishu_user_bindings.values()
    ):
        return None
    from app.services.conversations import lock_workspace

    workspace = lock_workspace(db, actor.workspace_id)
    if (workspace.setup or {}).get("feishu_connection_enabled") is not True:
        return None
    try:
        with db.begin_nested():
            return link(db, settings, actor, workspace, deal)
    except ProgrammingError as failure:
        if getattr(failure.orig, "sqlstate", None) != "42501":
            raise
        logger.warning("Feishu outbox write is unavailable for workspace %s", workspace.id)
        return None


def render_reply(settings: Settings, text: str, details: dict, *, title: str = "知球") -> dict:
    from app.integrations.feishu import _button, _card, _text

    sections = [(section["label"], section["text"]) for section in details.get("sections", [])]
    if steps := details.get("steps"):
        sections.append(("下一步", "\n".join(f"• {step}" for step in steps)))
    if choices := details.get("choices"):
        sections.append(("可选回复", "\n".join(f"• {choice['label']}" for choice in choices)))
    buttons = []
    for source in details.get("sources", []):
        url = source["url"]
        parsed = urlsplit(url)
        if url.startswith("/") and not parsed.netloc and not url.startswith("//"):
            url = settings.web_base_url.rstrip("/") + url
            parsed = urlsplit(url)
        if parsed.scheme == "https" and parsed.hostname and not parsed.username:
            buttons.append(_button(source["label"], {"type": "open_url", "default_url": url}))
    if not sections and not buttons and title == "知球":
        return _text(text)
    return _card(title, text, buttons=buttons, sections=tuple(sections), full_sections=True)


def handoff_reply(db: Session, settings: Settings, deal: Deal) -> dict:
    from app.integrations.feishu import _case_link
    from app.services.deal_assistant import deal_checklist

    reply = deal_checklist(db, deal)
    details = {
        **reply.details,
        "sources": [{"label": "查看商机", "url": _case_link(settings, deal.id)}],
    }
    return {
        **render_reply(settings, reply.text, details, title=deal.title),
        "website_reply": {"text": reply.text, "details": details},
    }


def legacy_card_sections(content: str) -> tuple[str, list[dict[str, str]]]:
    """Recover structured sections from flattened card headings in saved replies."""
    introduction: list[str] = []
    sections: list[dict[str, str]] = []
    current = introduction
    heading = None
    for line in content.splitlines():
        match = re.fullmatch(r"\*\*([^*]+)\*\*", line.strip())
        if not match:
            current.append(line)
            continue
        if heading is not None:
            sections.append({"label": heading, "text": "\n".join(current).strip()})
        heading = match[1]
        current = []
    if heading is None:
        return content, []
    sections.append({"label": heading, "text": "\n".join(current).strip()})
    return "\n".join(introduction).strip(), sections


def render_queued_message(db: Session, settings: Settings, deal: Deal, job: FeishuInbox) -> dict | None:
    from app.integrations.feishu import _text

    message = db.get(ConversationMessage, job.parameters["position"])
    if message is None:
        return None
    conversation = db.get(Conversation, message.conversation_id)
    if (
        conversation is None or conversation.workspace_id != job.workspace_id
        or conversation.deal_id != deal.id or message.channel != "web"
    ):
        return None
    if message.role == "assistant":
        return render_reply(settings, message.content, message.details)
    details = {}
    if filename := message.details.get("filename"):
        details["sources"] = [{
            "label": filename,
            "url": f"/api/v1/chat/conversations/{conversation.id}/attachments/{message.position}/file",
        }]
    if not message.content and not details:
        return _text("已从网站提交操作。")
    return render_reply(settings, message.content, details, title="用户")


def shared_thread_reply(db, settings, identity, deal, job, provider, *, plan=None) -> dict:
    from app.services import deal_assistant

    conversation = open_conversation(db, identity, deal.id)
    previous = list(db.scalars(select(ConversationMessage).where(
        ConversationMessage.conversation_id == conversation.id,
        ConversationMessage.pending_at.is_(None),
    ).order_by(ConversationMessage.position.desc()).limit(8)))
    question = job.parameters["question"]
    result = deal_assistant.reply(
        db, settings, identity, provider, deal=deal, text=question, request_id=job.event_key,
        attachment=None, workspace=db.get(Workspace, identity.workspace_id),
        history=[{"role": item.role, "content": item.content[:1000]} for item in reversed(previous)],
        allow_workspace_action=True, workspace_plan=plan,
    )
    return {
        **render_reply(settings, result.text, result.details),
        "website_reply": {"text": result.text, "details": result.details},
    }


def deliver_submitted_message(settings: Settings, event_key: UUID) -> None:
    from app.db.session import SessionLocal
    from app.integrations.feishu import _claim, _run_job
    from app.integrations.feishu_http import FeishuClient, open_feishu_http

    try:
        with SessionLocal() as db, open_feishu_http() as client:
            row = _claim(db, outbound_event=event_key)
            if row is not None:
                _run_job(db, settings, FeishuClient(client, settings), row)
    except Exception:
        logger.exception("Could not deliver the queued Feishu chat message")


def configured(settings: Settings, workspace_id: UUID) -> bool:
    return workspace_id == settings.feishu_workspace_id and all(
        (
            settings.feishu_app_id,
            settings.feishu_app_secret,
            settings.feishu_tenant_key,
            settings.feishu_test_chat_id,
            settings.feishu_user_bindings,
        )
    )


def enabled(workspace: Workspace | None) -> bool:
    return bool(workspace and (workspace.setup or {}).get("feishu_connection_enabled", True))


def discussion_url(settings: Settings, thread: FeishuInbox) -> str | None:
    import httpx

    from app.integrations.feishu import _identifier, open_feishu_http
    from app.integrations.feishu_http import FeishuClient, FeishuUpstreamError

    message_id = _identifier(thread.parameters.get("sent_message_id"))
    if not message_id:
        return None
    try:
        with open_feishu_http() as client:
            message = FeishuClient(client, settings).get_message(message_id)
    except (APIError, FeishuUpstreamError, httpx.HTTPError):
        return None
    if message.get("deleted") or message.get("chat_id") != thread.chat_id:
        return None

    def position(key: str, minimum: int = 0) -> str | None:
        value = message.get(key)
        if isinstance(value, (int, str)) and re.fullmatch(r"-?[0-9]{1,20}", str(value)):
            return str(value) if int(value) >= minimum else None
        return None

    topic = _identifier(message.get("thread_id"))
    # Feishu reports position -1 for the root of a topic.
    topic_position = position("thread_message_position", minimum=-1)
    if topic and topic_position is not None:
        return "https://applink.feishu.cn/client/thread/open?" + urlencode({
            "openthreadid": topic, "openchatid": thread.chat_id,
            "open_thread_id": topic, "open_chat_id": thread.chat_id,
            "thread_position": topic_position,
        })
    if (message_position := position("message_position")) is not None:
        return "https://applink.feishu.cn/client/chat/open?" + urlencode({
            "openChatId": thread.chat_id, "position": message_position,
        })
    return None


def link(
    db: Session,
    settings: Settings,
    actor: Identity,
    workspace: Workspace,
    deal: Deal,
    existing_message: str | None = None,
) -> UUID:
    import httpx

    from app.integrations.feishu import _delivery_thread, _enqueue_outbound, _identifier
    from app.integrations.feishu_http import FeishuClient, FeishuUpstreamError, open_feishu_http

    if not configured(settings, actor.workspace_id) or not enabled(workspace):
        raise APIError(409, "feishu_not_connected", "请先连接飞书。")
    if deal.lifecycle_state != "active":
        raise APIError(409, "deal_closed", "仅可关联进行中的商机。")
    previous = _delivery_thread(db, settings, actor.workspace_id, deal.id)
    if previous:
        return previous.event_key
    last_handoff = db.scalar(
        select(FeishuInbox)
        .where(
            FeishuInbox.workspace_id == workspace.id,
            FeishuInbox.chat_id == settings.feishu_test_chat_id,
            FeishuInbox.operation == HANDOFF,
            FeishuInbox.parameters["deal_id"].as_string() == str(deal.id),
        )
        .order_by(FeishuInbox.id.desc())
        .limit(1)
    )
    if last_handoff and last_handoff.finished_at is None:
        return last_handoff.event_key
    open_id = next(
        (key for key, user_id in settings.feishu_user_bindings.items() if user_id == actor.user_id),
        None,
    )
    if open_id is None:
        raise APIError(403, "feishu_member_required", "请先绑定有权限的飞书成员。")
    anchor = SimpleNamespace(
        workspace_id=actor.workspace_id,
        user_id=actor.user_id,
        actor_open_id=open_id,
        app_id=settings.feishu_app_id,
        tenant_key=settings.feishu_tenant_key,
        chat_id=settings.feishu_test_chat_id,
    )
    reply_to = None
    if existing_message:
        if not _identifier(existing_message):
            raise APIError(422, "feishu_message_invalid", "请提供有效的飞书消息 ID。")
        try:
            with open_feishu_http() as client:
                message = FeishuClient(client, settings).get_message(existing_message)
        except (FeishuUpstreamError, httpx.HTTPError) as failure:
            raise APIError(422, "feishu_message_unavailable", "无法读取此飞书讨论。") from failure
        if message.get("chat_id") != settings.feishu_test_chat_id or message.get("deleted"):
            raise APIError(422, "feishu_wrong_group", "请选择已授权团队群中的讨论。")
        reply_to = _identifier(message.get("root_id")) or _identifier(message.get("message_id"))
        if not reply_to:
            raise APIError(422, "feishu_message_invalid", "无法识别飞书讨论。")
        prior = db.scalar(
            select(FeishuInbox.id)
            .where(
                FeishuInbox.workspace_id == workspace.id,
                FeishuInbox.chat_id == settings.feishu_test_chat_id,
                (FeishuInbox.finished_at.is_(None)) | (FeishuInbox.last_error.is_(None)),
                (FeishuInbox.parameters["sent_message_id"].as_string() == reply_to)
                | (FeishuInbox.parameters["linked_root"].as_string() == reply_to),
            )
            .limit(1)
        )
        if prior is not None:
            raise APIError(409, "feishu_thread_in_use", "此讨论已使用，请选择其他讨论。")
    context = {"deal_id": str(deal.id), "workflow": "performance"}
    if last_handoff:
        context["previous_handoff"] = str(last_handoff.event_key)
    if reply_to:
        context.update({"reply_to": reply_to, "linked_root": reply_to})
    event_key = _enqueue_outbound(db, anchor, HANDOFF, context)
    thread = db.scalars(select(FeishuInbox).where(FeishuInbox.event_key == event_key)).one()
    db.flush()
    history = db.scalars(
        select(ConversationMessage)
        .join(Conversation, Conversation.id == ConversationMessage.conversation_id)
        .where(
            Conversation.workspace_id == workspace.id,
            Conversation.deal_id == deal.id,
            Conversation.owner_id.is_(None),
            ConversationMessage.channel == "web",
            ConversationMessage.role.in_(("user", "assistant")),
            ConversationMessage.pending_at.is_(None),
        )
        .order_by(ConversationMessage.position)
    )
    for message in history:
        queue_message(db, thread, message)
    return event_key


def mirror(db: Session, actor: Identity, job: FeishuInbox, deal_id: UUID | None) -> None:
    if not deal_id or job.operation in {"calendar_sync", SHARED_MESSAGE}:
        return
    # Delivery notifications are outbound status cards. A reset handoff carries
    # an explicit website reply because it establishes the new chat's checklist.
    if job.operation == "delivery_update" and not (job.response or {}).get("website_reply"):
        return
    row = open_conversation(db, actor, deal_id)
    if job.operation == HANDOFF and db.scalar(
        select(ConversationMessage.position).where(
            ConversationMessage.conversation_id == row.id,
            ConversationMessage.details["enquiry_approval"].as_boolean().is_(True),
        ).limit(1)
    ) is not None:
        return
    key = f"feishu:{job.event_key}"
    if (
        db.scalar(
            select(ConversationMessage.position).where(
                ConversationMessage.conversation_id == row.id,
                ConversationMessage.request_key == f"{key}:answer",
            )
        )
        is not None
    ):
        return
    question = (
        job.parameters.get("question")
        if job.operation in {"conversation", "ask", "greeting"}
        else ""
    )
    filename = (
        job.parameters.get("filename") if job.operation in {"attach", "create_enquiry"} else None
    )
    if question or filename:
        db.add(
            ConversationMessage(
                conversation_id=row.id,
                request_key=key,
                channel="feishu",
                role="user",
                author_id=actor.user_id,
                content=question or "",
                details={"filename": filename} if filename else {},
            )
        )
    if canonical := (job.response or {}).get("website_reply"):
        details = canonical["details"]
        db.add(ConversationMessage(
            conversation_id=row.id, request_key=f"{key}:answer", channel="feishu",
            role="assistant", content=canonical["text"], details=details,
            author_id=actor.user_id if details.get("workspace_action") or details.get("action_question") else None,
        ))
        return
    body = (job.response or {}).get("content", {})
    content = body.get("text", "")
    sources = []
    if isinstance(body.get("body"), dict):
        title = body.get("header", {}).get("title", {}).get("content", "")
        elements = body["body"].get("elements", [])
        lines = [title]
        for item in elements:
            if item.get("tag") in {"div", "markdown"}:
                lines.append(item.get("content") or item.get("text", {}).get("content", ""))
            for behavior in item.get("behaviors", []):
                if behavior.get("type") == "open_url" and behavior.get("default_url"):
                    sources.append(
                        {
                            "label": item.get("text", {}).get("content", "查看来源"),
                            "url": behavior["default_url"],
                        }
                    )
        content = "\n".join(line for line in lines if line)
    if content:
        content, sections = legacy_card_sections(content)
        db.add(
            ConversationMessage(
                conversation_id=row.id,
                request_key=f"{key}:answer",
                channel="feishu",
                role="assistant",
                content=content,
                details={"sources": sources, **({"sections": sections} if sections else {})},
            )
        )
