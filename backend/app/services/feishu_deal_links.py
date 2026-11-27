"""Explicit handoff and conversation mirroring for authorized Feishu discussions."""

from __future__ import annotations

import logging
from types import SimpleNamespace
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import Identity
from app.config import Settings
from app.db.conversations import ConversationMessage
from app.db.models import Deal, Workspace
from app.errors import APIError
from app.integrations.feishu_models import FeishuInbox
from app.services.conversations import open_conversation

HANDOFF = "link_conversation"
SHARED_MESSAGE = "share_conversation_message"
logger = logging.getLogger(__name__)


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
    return _enqueue_outbound(db, anchor, HANDOFF, context)


def mirror(db: Session, actor: Identity, job: FeishuInbox, deal_id: UUID | None) -> None:
    if not deal_id or job.operation == "calendar_sync":
        return
    row = open_conversation(db, actor, deal_id)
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
        db.add(
            ConversationMessage(
                conversation_id=row.id,
                request_key=f"{key}:answer",
                channel="feishu",
                role="assistant",
                content=content,
                details={"sources": sources},
            )
        )
