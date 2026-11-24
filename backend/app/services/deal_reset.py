"""Delete one workspace's deals and retry private file removal independently."""

from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from app.auth import Identity
from app.config import Settings
from app.db.models import (
    Action,
    ComplianceLibrary,
    Deal,
    Evidence,
    Finding,
    Opportunity,
    Requirement,
    SourceSnapshot,
    Workspace,
)
from app.db.workflows import DealFileCleanup, EvidenceDocument
from app.errors import APIError
from app.integrations.feishu_models import FeishuInbox
from app.services.documents import PrivateStorage


def reset_deals(
    db: Session, actor: Identity, settings: Settings, *, files_only: bool
) -> tuple[int, int]:
    if actor.role != "owner":
        raise APIError(403, "owner_required", "只有工作区所有者可以清空商机。")
    workspace = actor.workspace_id
    removed = 0
    if not files_only:
        db.execute(select(Workspace.id).where(Workspace.id == workspace).with_for_update())
        if db.scalar(
            select(FeishuInbox.id)
            .where(FeishuInbox.workspace_id == workspace, FeishuInbox.finished_at.is_(None))
            .limit(1)
        ):
            raise APIError(409, "feishu_busy", "飞书正在处理消息，请稍候再清空商机。")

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
        from app.integrations.feishu import CALENDAR_SYNC
        from app.integrations.feishu_calendar import enqueue_calendar_reset

        if settings.feishu_calendar_id:
            enqueue_calendar_reset(db, settings, workspace)
        # Retain event IDs for replay protection and remove old cards from routing and dedupe.
        db.execute(
            update(FeishuInbox)
            .where(
                FeishuInbox.workspace_id == workspace,
                FeishuInbox.finished_at.is_not(None),
                FeishuInbox.operation != CALENDAR_SYNC,
            )
            .values(parameters={}, response=None)
        )
        db.commit()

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
    return removed, remaining
