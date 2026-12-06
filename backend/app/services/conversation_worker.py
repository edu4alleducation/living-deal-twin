"""Drain durable website messages using the same provider client as Feishu."""

from __future__ import annotations

import logging
import re
from datetime import timedelta
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import ValidationError
from sqlalchemy import select

from app.api.routes import _get_deal
from app.auth import Identity
from app.db.conversations import Conversation, ConversationMessage
from app.db.models import Deal, Membership, User, utc_now
from app.errors import APIError
from app.integrations.feishu_documents import Enquiry
from app.integrations.feishu_workspace_answers import short_requirements_question
from app.integrations.providers import ProviderRateLimit, UpstreamError
from app.services import conversations, deal_assistant, delivery_chat
from app.services.mutations import require_editor
from app.services.onboarding import WORKFLOWS

LEASE = timedelta(minutes=5)
WORKFLOW_CHOICE = re.compile(r"(?P<label>.+)（询盘流程 (?P<reference>[0-9a-f]{32})）")
WORKFLOW_BY_LABEL = {config["label"]: key for key, config in WORKFLOWS.items()}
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
    deal = None
    result = None
    previously_verified = None
    if row is not None and user:
        actor = Identity(user.id, workspace_id, member.role, user.auth_subject)
        try:
            with db.begin_nested():
                deal = _get_deal(db, actor, row.deal_id) if row.deal_id else None
                if deal is not None and job.payload and job.channel == "web":
                    from app.services.delivery import case_view

                    packet = case_view(db, deal).packet
                    previously_verified = {item.label for item in packet.items if item.checklist_status == "verified"} if packet else set()
                preparation = (
                    delivery_chat.preparation_reply(db, deal, job.content, job.details.get("release_number"))
                    if deal is not None and job.channel == "web" and not job.payload
                    and job.details.get("action") == "message" and not job.details.get("task") else None
                )
                if preparation:
                    result = preparation
                elif job.details.get("action") == "report_delay" and deal:
                    result = _report_delay(db, actor, workspace, deal, job, provider)
                elif (
                    job.details.get("action") == "delivery_help" and deal
                    and (delivery_result := _report_delay(db, actor, workspace, deal, job, provider, drawer_help=True))
                ):
                    result = delivery_result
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
                    result = _schedule_reply(researched, db, actor, workspace, deal) if researched else None
                    if result:
                        from app.integrations.feishu import enqueue_delivery_update

                        enqueue_delivery_update(
                            db,
                            settings,
                            deal.workspace_id,
                            deal.id,
                            deal.revision,
                            "delivery.recovery_research_updated",
                            notify=False,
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
                    result = _choose_enquiry_workflow(
                        db, settings, actor, provider, workspace, row, job,
                    ) or deal_assistant.reply(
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
                        allow_workspace_action=job.channel == "web" and job.details.get("action") != "delivery_help",
                        task=job.details.get("task") if job.channel == "web" else None,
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
            message = (
                "无法读取这份 PDF。请重新导出后上传。"
                if failure.code == "invalid_pdf" and job.details.get("task") else failure.message
            )
            result = deal_assistant.AssistantReply(message)
    if result:
        if deal is not None and job.channel == "web":
            selected_task = job.details.get("task")
            if job.payload or (
                selected_task and (not job.content or short_requirements_question(job.content))
            ):
                result = deal_assistant.evidence_checklist_reply(
                    db, deal, result, uploaded=bool(job.payload),
                    previously_verified=previously_verified, mark_unverified=bool(selected_task),
                )
        details = {
            **result.details,
            **({"attachment_position": job.position} if job.payload else {}),
            **({"delivery_help_position": job.position} if job.details.get("action") == "delivery_help" else {}),
            **({"delivery_help_position": job.details["delivery_help_position"]}
               if "delivery_help_position" in job.details else {}),
        }
        answer = ConversationMessage(
                conversation_id=job.conversation_id,
                request_key=f"{job.request_key}:answer",
                author_id=(
                    job.author_id
                    if details.get("workspace_action") or details.get("action_question")
                    or details.get("enquiry_workflow_options") else None
                ),
                role="assistant",
                content=result.text,
                details=details,
        )
        db.add(answer)
    job.pending_at = None
    keep_pending_pdf = result and (
        result.details.get("workspace_action")
        or result.details.get("enquiry_workflow_options")
        or (result.details.get("intake_confirmation") and job.attempts < 4)
    )
    if not keep_pending_pdf:
        conversations.consume_attachment(
            job, saved_file=result.details.get("assessment_file_id") if result and job.payload else None,
        )
    if result and deal is not None and user and job.channel == "web" and not result.details.get("delivery_preparation"):
        from app.services.feishu_deal_links import queue_web_turn

        queue_web_turn(db, settings, actor, workspace, deal, job, answer)
    db.commit()
    return True


def _choose_enquiry_workflow(db, settings, actor, provider, workspace, conversation, job):
    if job.channel != "web" or job.payload or conversation.owner_id != actor.user_id:
        return None
    marker = WORKFLOW_CHOICE.fullmatch(job.content)
    label = marker["label"] if marker else job.content
    key = WORKFLOW_BY_LABEL.get(label)
    if not (marker or key):
        return None
    prompt = db.scalar(
        select(ConversationMessage)
        .where(
            ConversationMessage.conversation_id == conversation.id,
            ConversationMessage.position < job.position,
        )
        .order_by(ConversationMessage.position.desc())
        .limit(1)
    )
    offered = (
        prompt.details.get("enquiry_workflow_options")
        if prompt and prompt.role == "assistant" and prompt.author_id == actor.user_id
        and prompt.pending_at is None
        else None
    )
    if not offered and not marker:
        return None
    stale = deal_assistant.AssistantReply("流程选项已失效，请重新发送询盘。")
    job.content = label
    if (
        not offered or conversation.archived_at is not None
        or key not in offered or key not in deal_assistant.enquiry_workflows(workspace)
        or (workspace.setup or {}).get("default_workflow")
    ):
        return stale
    position = prompt.details.get("attachment_position")
    source = db.get(ConversationMessage, position) if isinstance(position, int) else None
    filename = source.details.get("filename") if source else None
    if (
        source is None or source.conversation_id != conversation.id
        or source.role != "user" or source.author_id != actor.user_id or source.pending_at is not None
        or source.position >= prompt.position or prompt.request_key != f"{source.request_key}:answer"
        or not isinstance(filename, str) or not source.payload
        or source.details.get("attachment_preview_only")
        or (marker and not source.request_key.endswith(f":{UUID(hex=marker['reference'])}"))
    ):
        return stale
    require_editor(actor)
    enquiry = None
    if "enquiry_extraction" in prompt.details:
        try:
            enquiry = Enquiry.model_validate(prompt.details["enquiry_extraction"])
        except ValidationError:
            pass
    result = deal_assistant.upload(
        db, settings, actor, provider, None, UUID(job.request_key.rsplit(":", 1)[-1]),
        (filename, source.payload), workspace, confirmed_enquiry=True, workflow_key=key,
        validated_enquiry=enquiry,
    )
    if not result.details.get("intake_confirmation"):
        conversations.consume_attachment(source, saved_file=result.details.get("assessment_file_id"))
    return deal_assistant.AssistantReply(result.text, {
        **result.details, "attachment_position": source.position,
    })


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


def _schedule_choices(disruption, current_start, revision):
    if not disruption or disruption.buyer_video_declined or current_start is None:
        return []

    actions = [] if disruption.buyer else [("记录买方同意", "buyer")]
    for check, approve, decline in (
        ("time", "确认质检时间", "时间无法配合"),
        ("video", "确认质检视频", "视频无法配合"),
    ):
        if not disruption.qa_receipt(check):
            actions.append((approve, f"qa_{check}"))
            if check not in disruption.qa_blocked:
                actions.append((decline, f"decline_qa_{check}"))
    return [
        {
            "kind": "delivery", "label": label, "value": label,
            "decision": decision, "base_revision": revision,
            "current_start": current_start.isoformat(),
        }
        for label, decision in actions
    ]


def _schedule_reply(response, db=None, actor=None, workspace=None, deal=None):
    title, sections, leads = response
    choices = []
    if deal is not None and actor.role in {"owner", "editor"}:
        from app.services import delivery

        order = next(
            (item for item in delivery.schedule(db, workspace).orders if item.deal_id == deal.id and not item.release_number),
            None,
        )
        if order and order.assignment:
            choices = _schedule_choices(
                order.record.disruption, order.assignment.slot.start, deal.revision,
            )
    return deal_assistant.AssistantReply(
        title,
        {
            "sections": [{"label": label, "text": text} for label, text in sections if text],
            "sources": [{"label": f"知乎 · {lead.title}", "url": str(lead.url)} for lead in leads],
            **({"choices": choices} if choices else {}),
        },
    )


def _report_delay(db, actor, workspace, deal, job, provider, *, drawer_help=False):
    from app.integrations.feishu_delivery import active_research_disruption, compare_recovery_options, delivery_reply

    report_id = f"web-{job.position}"
    outcome = delivery_reply(
        db,
        actor,
        deal,
        provider,
        job.content,
        report_id,
        None,
        delay_only=not drawer_help,
        drawer_help=drawer_help,
    )
    if outcome is None:
        return None if drawer_help else deal_assistant.AssistantReply("请说明哪位验收员无法按原定时间到场。排程尚未变更。")
    pending = active_research_disruption(deal, report_id)
    if pending and pending.research_status == "pending":
        db.add(
            ConversationMessage(
                conversation_id=job.conversation_id,
                request_key=f"{job.request_key}:research",
                role="assistant",
                author_id=actor.user_id,
                content="知乎调研中",
                details={
                    "action": "recovery_research", "report_id": report_id,
                    **({"delivery_help_position": job.position} if drawer_help else {}),
                },
                pending_at=utc_now(),
            )
        )
    if drawer_help:
        title, sections, leads = outcome
        explanations = {
            "原时段视频验收（北京时间）": (
                "优点：保留原验收及发运安排。限制：需买方同意及我方质检确认档期与视频条件。"
            ),
            "现场备选（北京时间）": (
                "优点：买方可以现场见证。限制：需双方确认新时段，并核对新的承运班次及到货时间。"
            ),
        }
        comparison = compare_recovery_options(provider, job.content, dict(sections))
        outcome = (title, tuple(
            (label, f"{value}\n{explanations[label]}" if value and label in explanations else value)
            for label, value in sections
        ) + (("知球比较", comparison),), leads)
    return _schedule_reply(outcome, db, actor, workspace, deal)
