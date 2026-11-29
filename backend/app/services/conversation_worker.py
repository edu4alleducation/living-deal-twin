"""Drain durable website messages using the same provider client as Feishu."""

from __future__ import annotations

import logging
from datetime import timedelta
from urllib.parse import urlsplit
from uuid import UUID

from sqlalchemy import select

from app.api.routes import _get_deal
from app.auth import Identity
from app.db.conversations import Conversation, ConversationMessage
from app.db.models import Deal, Membership, User, utc_now
from app.errors import APIError
from app.integrations.providers import ProviderRateLimit, UpstreamError
from app.integrations.zhida import name_chat
from app.services import conversations, deal_assistant

LEASE = timedelta(minutes=5)
logger = logging.getLogger(__name__)


def process_one(db, settings, provider, *, position=None):
    query = select(ConversationMessage).where(ConversationMessage.pending_at <= utc_now())
    if position is not None:
        query = query.where(ConversationMessage.position == position)
    job = db.scalar(
        query.order_by(ConversationMessage.pending_at, ConversationMessage.position)
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    if job is None:
        db.rollback()
        return False
    row = db.get(Conversation, job.conversation_id)
    if row is None:
        db.rollback()
        return False
    position, workspace_id = job.position, row.workspace_id
    job.attempts += 1
    attempt = job.attempts
    job.pending_at = utc_now() + LEASE
    db.commit()

    workspace = conversations.lock_workspace(db, workspace_id)
    locked = db.scalar(
        select(ConversationMessage)
        .where(
            ConversationMessage.position == position,
        )
        .execution_options(populate_existing=True)
        .with_for_update()
    )
    if locked is None or locked.attempts != attempt or locked.pending_at is None:
        db.rollback()
        return False
    job = locked
    row = db.get(Conversation, job.conversation_id, populate_existing=True)
    member = db.get(Membership, (workspace_id, job.author_id)) if job.author_id else None
    user = db.get(User, job.author_id) if member else None
    result = None
    if row is not None and user:
        actor = Identity(user.id, workspace_id, member.role, user.auth_subject)
        try:
            with db.begin_nested():
                deal = _get_deal(db, actor, row.deal_id) if row.deal_id else None
                if job.details.get("action") == "report_delay" and deal:
                    result = _report_delay(db, actor, deal, job, provider)
                elif job.details.get("action") == "recovery_research" and deal:
                    from app.integrations.feishu_delivery import refresh_recovery_research

                    researched = refresh_recovery_research(
                        db,
                        actor,
                        deal,
                        provider,
                        job.details["report_id"],
                        exhausted=attempt >= 4,
                    )
                    result = _schedule_reply(researched) if researched else None
                    if result:
                        from app.integrations.feishu import enqueue_delivery_update

                        enqueue_delivery_update(
                            db,
                            settings,
                            deal.workspace_id,
                            deal.id,
                            deal.revision,
                            "delivery.recovery_research_updated",
                        )
                else:
                    history_rows = list(db.scalars(select(ConversationMessage).where(
                        ConversationMessage.conversation_id == row.id,
                        ConversationMessage.position < job.position,
                        ConversationMessage.pending_at.is_(None),
                    ).order_by(ConversationMessage.position.desc()).limit(8)))
                    references = []
                    for turn in history_rows:
                        for source in turn.details.get("sources", []):
                            path = source.get("url", "")
                            if not path.startswith("/twins/"):
                                continue
                            try:
                                target = db.get(Deal, UUID(urlsplit(path).path.removeprefix("/twins/")))
                            except ValueError:
                                continue
                            if target and target.workspace_id == workspace_id and target.lifecycle_state == "active":
                                if target not in references:
                                    references.append(target)
                        if references:
                            break
                    result = deal_assistant.reply(
                        db,
                        settings,
                        actor,
                        provider,
                        deal=deal,
                        text=job.content,
                        request_id=UUID(job.request_key.rsplit(":", 1)[-1]),
                        attachment=(job.details["filename"], job.payload) if job.payload else None,
                        workspace=workspace,
                        confirmed_enquiry=job.details.get("action") == "confirm_enquiry",
                        history=[{"role": turn.role, "content": turn.content[:1000]} for turn in reversed(history_rows)],
                        references=references,
                        allow_workspace_action=job.channel == "web",
                        pending_workspace_action=(
                            history_rows[0].details.get("action_question")
                            if history_rows and history_rows[0].author_id == actor.user_id else None
                        ),
                    )
        except (ProviderRateLimit, UpstreamError) as failure:
            count = max(1, attempt)
            if count < 4:
                delay = max(10 * 2 ** (count - 1), getattr(failure, "retry_after", 0) or 0)
                job.pending_at = utc_now() + timedelta(seconds=delay)
                db.commit()
                return True
            result = deal_assistant.AssistantReply("智能回复暂时不可用，请稍后重新提交。")
        except APIError as failure:
            if failure.status_code >= 500 and attempt < 4:
                delay = max(20, (failure.details or {}).get("retry_after", 0) or 0)
                job.pending_at = utc_now() + timedelta(seconds=delay)
                db.commit()
                return True
            result = deal_assistant.AssistantReply(failure.message)
    if row is not None and row.owner_id is not None:
        first = conversations.first_user_message(db, row.id)
        if first is not None and not first.details.get("chat_title"):
            _set_chat_title(db, provider, first.position)
    if result:
        details = {
            **result.details,
            **({"attachment_position": job.position} if job.payload else {}),
        }
        db.add(
            ConversationMessage(
                conversation_id=job.conversation_id,
                request_key=f"{job.request_key}:answer",
                author_id=(
                    job.author_id
                    if details.get("workspace_action") or details.get("action_question") else None
                ),
                role="assistant",
                content=result.text,
                details=details,
            )
        )
    job.pending_at = None
    keep_pending_pdf = result and (
        result.details.get("workspace_action")
        or (result.details.get("intake_confirmation") and job.attempts < 4)
    )
    if not keep_pending_pdf:
        job.payload = None
    db.commit()
    return True


def _set_chat_title(db, provider, position):
    first = db.scalar(
        select(ConversationMessage)
        .where(ConversationMessage.position == position)
        .execution_options(populate_existing=True)
        .with_for_update(skip_locked=True)
    )
    if first is None or first.details.get("chat_title"):
        return
    title = name_chat(provider, conversations.first_message_text(first))
    first.details = {**first.details, "chat_title": title}


def name_existing_chat(settings, position):
    """Upgrade a saved personal chat when its owner next views the list."""
    from app.db.session import SessionLocal
    from app.integrations.feishu_http import open_feishu_http
    from app.integrations.providers import ProviderClient

    try:
        with SessionLocal.begin() as db, open_feishu_http() as client:
            _set_chat_title(db, ProviderClient(client, settings), position)
    except Exception:
        logger.exception("Website assistant could not name a saved chat")


def process_submitted_message(settings, position):
    """Give a hosted message an immediate attempt; the durable queue owns retries."""
    from app.db.session import SessionLocal
    from app.integrations.feishu_http import open_feishu_http
    from app.integrations.providers import ProviderClient

    try:
        with SessionLocal() as db, open_feishu_http() as client:
            process_one(db, settings, ProviderClient(client, settings), position=position)
    except Exception:
        logger.exception("Website assistant could not process the queued message")


def _schedule_reply(response):
    title, sections, leads = response
    return deal_assistant.AssistantReply(
        "\n".join([title, *(f"{label} {text}".strip() for label, text in sections if text)]),
        {"sources": [{"label": f"知乎 · {lead.title}", "url": str(lead.url)} for lead in leads]},
    )


def _report_delay(db, actor, deal, job, provider):
    from app.integrations.feishu_delivery import active_research_disruption, delivery_reply

    report_id = f"web-{job.position}"
    outcome = delivery_reply(
        db,
        actor,
        deal,
        provider,
        job.content,
        report_id,
        None,
        delay_only=True,
    )
    if outcome is None:
        return deal_assistant.AssistantReply("请说明哪位验收员无法按原定时间到场。排程尚未变更。")
    pending = active_research_disruption(deal, report_id)
    if pending and pending.research_status == "pending":
        db.add(
            ConversationMessage(
                conversation_id=job.conversation_id,
                request_key=f"{job.request_key}:research",
                role="assistant",
                author_id=actor.user_id,
                content="知乎调研中",
                details={"action": "recovery_research", "report_id": report_id},
                pending_at=utc_now(),
            )
        )
    return _schedule_reply(outcome)
