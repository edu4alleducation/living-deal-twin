"""Drain durable website messages using the same provider client as Feishu."""

from __future__ import annotations

from datetime import timedelta
from uuid import UUID

from sqlalchemy import select

from app.api.routes import _get_deal
from app.auth import Identity
from app.db.conversations import Conversation, ConversationMessage
from app.db.models import Membership, User, utc_now
from app.errors import APIError
from app.integrations.providers import ProviderRateLimit, UpstreamError
from app.services import conversations, deal_assistant

LEASE = timedelta(minutes=5)


def process_one(db, settings, provider):
    job = db.scalar(
        select(ConversationMessage)
        .where(
            ConversationMessage.pending_at <= utc_now(),
        )
        .order_by(ConversationMessage.pending_at, ConversationMessage.position)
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
    if row is not None and row.archived_at is None and user:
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
    if result:
        details = {
            **result.details,
            **({"attachment_position": job.position} if job.payload else {}),
        }
        db.add(
            ConversationMessage(
                conversation_id=job.conversation_id,
                request_key=f"{job.request_key}:answer",
                role="assistant",
                content=result.text,
                details=details,
            )
        )
    job.pending_at = None
    if not (result and result.details.get("intake_confirmation") and job.attempts < 4):
        job.payload = None
    db.commit()
    return True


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
