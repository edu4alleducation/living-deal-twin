"""Delete one workspace's deals and retry private file removal independently."""

from datetime import UTC
from uuid import UUID, uuid4

from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from app.auth import Identity
from app.config import Settings
from app.db.conversations import Conversation, ConversationMessage
from app.db.models import (
    Action,
    ComplianceLibrary,
    Company,
    Deal,
    Evidence,
    Finding,
    Opportunity,
    Product,
    Requirement,
    SourceSnapshot,
    Workspace,
    utc_now,
)
from app.db.workflows import DealFileCleanup, EvidenceDocument, OnboardingDocument
from app.db.workspace_files import WorkspaceFile, WorkspaceFolder
from app.errors import APIError
from app.integrations.feishu_models import FeishuInbox
from app.services.documents import PrivateStorage


def reset_deals(
    db: Session, actor: Identity, settings: Settings, *, files_only: bool, full: bool = False,
) -> tuple[int, int]:
    if actor.role != "owner":
        raise APIError(403, "owner_required", "只有工作区所有者可以清空商机。")
    workspace = actor.workspace_id
    removed = 0
    if not files_only:
        from app.integrations.feishu import CALENDAR_SYNC

        workspace_row = db.scalar(select(Workspace).where(Workspace.id == workspace).with_for_update())
        if (workspace_row.setup or {}).get("demo_baseline"):
            raise APIError(409, "demo_reset_required", "请使用「重置演示」恢复演示基线。")
        pending = db.scalars(select(FeishuInbox).where(
            FeishuInbox.workspace_id == workspace, FeishuInbox.finished_at.is_(None),
            FeishuInbox.operation != CALENDAR_SYNC,
        ).with_for_update()).all()
        now = utc_now()
        if pending and (not full or any(
            job.parameters.get("lease_claimed") and
            (job.available_at if job.available_at.tzinfo else job.available_at.replace(tzinfo=UTC)) > now
            for job in pending
        )):
            raise APIError(409, "feishu_busy", "飞书正在处理消息，请稍候再清空商机。")
        for job in pending:
            job.finished_at = now
            job.last_error = "workspace_cleared"
        db.flush()

        # Wait for edits and uploads already holding a deal lock.
        db.execute(
            select(Deal.id)
            .where(Deal.workspace_id == workspace)
            .order_by(Deal.id)
            .with_for_update()
        ).all()
        documents = db.execute(
            select(EvidenceDocument.deal_id, EvidenceDocument.storage_key)
            .where(
                EvidenceDocument.workspace_id == workspace,
                EvidenceDocument.storage_key.is_not(None),
            )
            .distinct()
        ).all()
        for deal_id, key in documents:
            if key is None or not key.startswith(f"{workspace}/{deal_id}/"):
                raise APIError(
                    409, "pdf_storage_scope", "商机附件的存储路径异常，请联系管理员处理。"
                )
            db.add(DealFileCleanup(workspace_id=workspace, storage_key=key))
        manual = Opportunity.workspace_id == workspace, Opportunity.source_system == "manual"
        linked_opportunities = select(Deal.opportunity_id).where(Deal.workspace_id == workspace)
        manual_ids = db.scalars(
            select(Opportunity.id).where(*manual, Opportunity.id.in_(linked_opportunities))
        ).all()
        snapshots = db.scalars(
            select(Evidence.source_snapshot_id)
            .where(Evidence.workspace_id == workspace)
            .union(
                select(Opportunity.source_snapshot_id).where(
                    *manual, Opportunity.id.in_(manual_ids),
                    Opportunity.source_snapshot_id.is_not(None),
                )
            )
        ).all()

        for model in (Action, Finding, Requirement, Evidence):
            db.execute(delete(model).where(model.workspace_id == workspace))
        db.execute(delete(ComplianceLibrary).where(
            ComplianceLibrary.workspace_id == workspace, ComplianceLibrary.kind == "learned",
        ))
        removed = db.execute(delete(Deal).where(Deal.workspace_id == workspace)).rowcount
        db.execute(delete(Opportunity).where(*manual, Opportunity.id.in_(manual_ids)))
        db.execute(
            delete(SourceSnapshot).where(
                SourceSnapshot.workspace_id == workspace,
                SourceSnapshot.id.in_(snapshots),
                ~select(Opportunity.id)
                .where(
                    Opportunity.workspace_id == workspace,
                    Opportunity.source_snapshot_id == SourceSnapshot.id,
                )
                .exists(),
            )
        )
        from app.integrations.feishu_calendar import enqueue_calendar_reset

        if settings.feishu_calendar_id:
            enqueue_calendar_reset(db, settings, workspace)
        # Retain event IDs for replay protection and remove old cards from routing and dedupe.
        finished = (
            FeishuInbox.workspace_id == workspace,
            FeishuInbox.finished_at.is_not(None),
            FeishuInbox.operation != CALENDAR_SYNC,
        )
        if full:
            for job in db.scalars(select(FeishuInbox).where(*finished)):
                old = job.parameters
                identifiers = {
                    key: old[key] for key in ("sent_message_id", "message_id", "parent_id")
                    if old.get(key)
                } if old.get("deal_id") or old.get("document_context") else {}
                if not old.get("reset_thread"):
                    job.parameters = {"reset_thread": True, **identifiers} if identifiers else {}
                job.response = None
            db.execute(delete(ConversationMessage).where(
                ConversationMessage.conversation_id.in_(
                    select(Conversation.id).where(Conversation.workspace_id == workspace)
                )
            ))
            for model in (Conversation, WorkspaceFile, WorkspaceFolder):
                db.execute(delete(model).where(model.workspace_id == workspace))
            db.execute(delete(OnboardingDocument).where(OnboardingDocument.workspace_id == workspace))
            for model in (Product, Company, Opportunity, SourceSnapshot):
                db.execute(delete(model).where(model.workspace_id == workspace))
            workspace_row.setup = {
                "generation": str(uuid4()), "setup_required": True,
                "reset_at_ms": int(now.timestamp() * 1000),
            }
            workspace_row.test_slots = []
        else:
            db.execute(update(FeishuInbox).where(
                *finished, FeishuInbox.parameters["reset_thread"].as_boolean().is_not(True),
            ).values(parameters={}, response=None))
        db.commit()

    return removed, cleanup_deal_files(db, settings, workspace)


def cleanup_deal_files(db: Session, settings: Settings, workspace: UUID) -> int:
    scope = DealFileCleanup.workspace_id == workspace
    keys = db.scalars(
        select(DealFileCleanup.storage_key)
        .where(scope)
        .order_by(DealFileCleanup.storage_key)
        .limit(1000)
    ).all()
    if keys:
        try:
            PrivateStorage(settings).remove(list(keys))
        except APIError:
            pass  # Keep the keys so the owner can retry just the file cleanup.
        else:
            db.execute(delete(DealFileCleanup).where(scope, DealFileCleanup.storage_key.in_(keys)))
            db.commit()
    remaining = db.scalar(select(func.count()).select_from(DealFileCleanup).where(scope)) or 0
    return remaining


def calendar_cleanup_status(db: Session, workspace_id: UUID, *, retry: bool = False) -> int:
    from app.integrations.feishu import CALENDAR_SYNC

    jobs = db.scalars(select(FeishuInbox).where(
        FeishuInbox.workspace_id == workspace_id, FeishuInbox.operation == CALENDAR_SYNC,
        FeishuInbox.parameters["reset"].as_boolean().is_(True),
        (FeishuInbox.finished_at.is_(None) | FeishuInbox.last_error.is_not(None)),
    )).all()
    if retry:
        for job in jobs:
            if job.finished_at is not None:
                job.attempts = 0
                job.available_at = utc_now()
                job.finished_at = None
                job.last_error = None
        db.commit()
    return len(jobs)
