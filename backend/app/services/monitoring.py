"""Recheck a pinned TED publication and expiry dates without rewriting prior evidence."""

from __future__ import annotations

from datetime import timedelta
from uuid import UUID, uuid4

from sqlalchemy import String, func, or_, select
from sqlalchemy.orm import Session

from app.api.routes import _utc
from app.config import Settings, get_settings
from app.db.models import (
    Deal,
    DealEvent,
    Evidence,
    Finding,
    FindingEvidence,
    Opportunity,
    SourceSnapshot,
    utc_now,
)
from app.integrations.providers import ProviderClient, ProviderResult, TedNotice
from app.integrations.feishu_models import FeishuInbox
from app.services.findings import replace_finding

NOTICE_CHECK = "source_notice_review"


def enqueue_readiness_escalations(db: Session, settings: Settings, *, limit: int = 3) -> int:
    from app.integrations.feishu import enqueue_delivery_update
    from app.services.delivery import case_view

    if not settings.feishu_workspace_id:
        return 0
    threshold = utc_now()
    previous = select(FeishuInbox.id).where(
        FeishuInbox.workspace_id == Deal.workspace_id,
        FeishuInbox.operation == "delivery_update",
        func.replace(FeishuInbox.parameters["deal_id"].as_string(), "-", "")
        == func.replace(Deal.id.cast(String), "-", ""),
        FeishuInbox.parameters["kind"].as_string() == "readiness_escalation",
        FeishuInbox.parameters["revision"].as_integer() == Deal.revision,
    )
    candidates = db.scalars(select(Deal).where(
        Deal.workspace_id == settings.feishu_workspace_id, Deal.lifecycle_state == "active",
        Deal.commercial_stage.in_(("evaluating", "preparing_quote", "negotiating")),
        Deal.workflow["escalation_hours"].as_integer().is_not(None),
        Deal.updated_at <= threshold - timedelta(hours=1),
        ~previous.exists(),
    ).order_by(Deal.updated_at, Deal.id).limit(50)).all()
    queued = 0
    for deal in candidates:
        hours = (deal.workflow or {}).get("escalation_hours")
        if not hours or _utc(deal.updated_at) > threshold - timedelta(hours=hours):
            continue
        if not case_view(db, deal).blockers:
            continue
        enqueue_delivery_update(
            db, settings, deal.workspace_id, deal.id, deal.revision, "readiness_escalation",
        )
        queued += 1
        if queued >= limit:
            break
    db.commit()
    return queued


def fetch_notice(
    db: Session, providers: ProviderClient, deal: Deal
) -> ProviderResult[TedNotice] | None:
    if not deal.opportunity_id:
        return None
    opportunity = db.get(Opportunity, deal.opportunity_id)
    if opportunity is None or opportunity.source_system != "ted":
        return None
    publication_number = opportunity.external_id
    db.rollback()
    return providers.ted(publication_number, 1)


def _stash_notice(db: Session, deal: Deal, result: ProviderResult[TedNotice]) -> Evidence | None:
    if deal.source_checked_at and _utc(deal.source_checked_at) >= result.retrieved_at:
        return None
    deal.source_checked_at = result.retrieved_at
    deal.source_check_status = result.status
    if result.status != "ok" or not result.items:
        return None
    notice = result.items[0]
    opportunity = db.get(Opportunity, deal.opportunity_id) if deal.opportunity_id else None
    if opportunity is None or notice.external_id != opportunity.external_id:
        deal.source_check_status = "unavailable"
        return None
    prior, deal.notice_sha256 = deal.notice_sha256, notice.content_sha256
    if not prior or prior == notice.content_sha256:
        return None
    source = SourceSnapshot(
        id=uuid4(),
        workspace_id=deal.workspace_id,
        source_system="ted",
        external_id=notice.external_id,
        source_url=notice.source_url,
        retrieved_at=result.retrieved_at,
        published_at=notice.published_at,
        content_sha256=notice.content_sha256,
        provenance="live",
    )
    db.add(source)
    db.flush()
    return Evidence(
        id=uuid4(),
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        source_snapshot_id=source.id,
        locator="TED publication metadata",
        summary=notice.title,
    )


def apply_observations(
    db: Session,
    deal: Deal,
    result: ProviderResult[TedNotice] | None,
    *,
    actor_id: UUID | None = None,
) -> bool:
    now = utc_now()
    expired = db.scalars(
        select(Finding).where(
            Finding.workspace_id == deal.workspace_id,
            Finding.deal_id == deal.id,
            Finding.is_current,
            Finding.valid_until <= now,
            Finding.status != "stale",
        )
    ).all()
    evidence = _stash_notice(db, deal, result) if result else None
    if not expired and evidence is None:
        return False
    deal.revision += 1
    deal.updated_at = now
    deal.recommendation_state = "clarify_and_prepare"
    touched = []
    for check in expired:
        updated = replace_finding(
            db,
            deal,
            check,
            status="stale",
            explanation=f"Evidence validity has ended. Previous result: {check.explanation}",
        )
        touched.append(str(updated.id))
    blocker = "Refresh expired evidence before proceeding."
    if evidence is not None:
        db.add(evidence)
        db.flush()
        old = db.scalar(
            select(Finding).where(
                Finding.workspace_id == deal.workspace_id,
                Finding.deal_id == deal.id,
                Finding.is_current,
                Finding.check_key == NOTICE_CHECK,
            )
        )
        if old:
            old.is_current = False
            db.flush()
        blocker = "TED publication metadata changed. Review the source before proceeding."
        finding = Finding(
            id=uuid4(),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            kind="source",
            check_key=NOTICE_CHECK,
            status="stale",
            explanation=blocker,
            evaluated_at=now,
            created_revision=deal.revision,
            is_current=True,
        )
        db.add(finding)
        db.flush()
        db.add(
            FindingEvidence(
                id=uuid4(),
                workspace_id=deal.workspace_id,
                deal_id=deal.id,
                finding_id=finding.id,
                evidence_id=evidence.id,
                relation="context",
            )
        )
        touched.append(str(finding.id))
    deal.recommendation_main_blocker = blocker
    db.add(
        DealEvent(
            id=uuid4(),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            revision=deal.revision,
            sequence=1,
            kind="source.changed" if evidence else "evidence.expired",
            actor_id=actor_id,
            payload_json={
                "finding_ids": touched,
                **({"evidence_id": str(evidence.id)} if evidence else {}),
            },
            occurred_at=now,
        )
    )
    from app.integrations.feishu import enqueue_case_update

    enqueue_case_update(db, get_settings(), deal)
    return True


def due_deals(db: Session, limit: int) -> list[UUID]:
    now = utc_now()
    expired = (
        select(Finding.id)
        .where(
            Finding.workspace_id == Deal.workspace_id,
            Finding.deal_id == Deal.id,
            Finding.is_current,
            Finding.valid_until <= now,
            Finding.status != "stale",
        )
        .exists()
    )
    due = select(Opportunity.id).where(
        Opportunity.workspace_id == Deal.workspace_id,
        Opportunity.id == Deal.opportunity_id,
        Opportunity.source_system == "ted",
    ).exists() & or_(
        Deal.source_checked_at.is_(None),
        Deal.source_checked_at < now - timedelta(hours=24),
    )
    return list(
        db.scalars(
            select(Deal.id)
            .where(Deal.lifecycle_state == "active", or_(expired, due))
            .order_by(Deal.source_checked_at.asc().nulls_first(), Deal.id)
            .limit(limit)
        )
    )
