from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.schemas import (
    ActionResponse,
    ActivityResponse,
    DealDetail,
    DealListItem,
    DealStatus,
    ErrorEnvelope,
    EvidenceDetail,
    FindingResponse,
    FindingStatus,
    OpportunitySummary,
    ProvenanceResponse,
    RecommendationResponse,
    RecommendationState,
    RequirementApplicability,
    RequirementResponse,
    TwinListResponse,
)
from app.auth import Identity, get_current_identity
from app.db.models import (
    Action,
    Company,
    Deal,
    DealEvent,
    DealParty,
    Evidence,
    Finding,
    FindingEvidence,
    Opportunity,
    Requirement,
    SourceSnapshot,
)
from app.db.session import get_db
from app.db.workflows import EvidenceDocument
from app.errors import APIError

router = APIRouter(prefix="/api/v1", tags=["deals"])

ERROR_RESPONSES = {
    400: {"model": ErrorEnvelope, "description": "Invalid request"},
    401: {"model": ErrorEnvelope, "description": "Authentication required"},
    404: {"model": ErrorEnvelope, "description": "Record not found"},
    422: {"model": ErrorEnvelope, "description": "Request validation failed"},
}


def _utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _status(value: str) -> DealStatus:
    if value not in {item.value for item in DealStatus}:
        raise APIError(500, "invalid_state", "Stored deal state is invalid", {})
    return DealStatus(value)


def _counterparty_name(db: Session, workspace_id: uuid.UUID, deal_id: uuid.UUID) -> str | None:
    statement = (
        select(Company.legal_name)
        .join(
            DealParty,
            (DealParty.company_id == Company.id) & (DealParty.workspace_id == Company.workspace_id),
        )
        .where(
            DealParty.workspace_id == workspace_id,
            DealParty.deal_id == deal_id,
            DealParty.role.in_(["buyer", "counterparty", "partner", "distributor"]),
        )
        .order_by(DealParty.id)
        .limit(1)
    )
    return db.scalar(statement)


def _provenance(snapshot: SourceSnapshot) -> ProvenanceResponse:
    if snapshot.provenance not in {"live", "replay", "synthetic", "provided"}:
        raise APIError(500, "invalid_provenance", "Stored provenance is invalid", {})
    provenance = snapshot.provenance
    return ProvenanceResponse(
        source_snapshot_id=snapshot.id,
        source_system=snapshot.source_system,
        external_id=snapshot.external_id,
        source_url=snapshot.source_url,
        published_at=_utc(snapshot.published_at) if snapshot.published_at else None,
        retrieved_at=_utc(snapshot.retrieved_at),
        provenance=provenance,
    )


def _get_deal(db: Session, identity: Identity, deal_id: uuid.UUID) -> Deal:
    deal = db.scalar(
        select(Deal).where(Deal.id == deal_id, Deal.workspace_id == identity.workspace_id)
    )
    if deal is None:
        raise APIError(404, "not_found", "Deal not found", {})
    return deal


def _recommendation(deal: Deal) -> RecommendationResponse:
    if not all(
        value is not None
        for value in (
            deal.recommendation_state,
            deal.recommendation_summary,
            deal.recommendation_main_blocker,
        )
    ):
        return RecommendationResponse(
            state=RecommendationState.investigate,
            summary="Recommendation has not been evaluated for this deal.",
            main_blocker="No persisted recommendation is available.",
        )
    try:
        state = RecommendationState(deal.recommendation_state)
    except ValueError as exc:
        raise APIError(500, "invalid_state", "Stored recommendation state is invalid", {}) from exc
    return RecommendationResponse(
        state=state,
        summary=deal.recommendation_summary,
        main_blocker=deal.recommendation_main_blocker,
    )


def opportunity_summary(
    opportunity: Opportunity, snapshot: SourceSnapshot | None
) -> OpportunitySummary:
    provenance = _provenance(snapshot) if snapshot else None
    return OpportunitySummary(
        id=opportunity.id,
        source_system=opportunity.source_system,
        external_id=opportunity.external_id,
        title=opportunity.title,
        buyer_label=opportunity.buyer_label,
        market=opportunity.market,
        deadline_at=_utc(opportunity.deadline_at) if opportunity.deadline_at else None,
        status=opportunity.status,
        source_url=provenance.source_url if provenance else None,
        provenance=provenance.provenance if provenance else None,
        published_at=provenance.published_at if provenance else None,
        retrieved_at=provenance.retrieved_at if provenance else None,
    )


def _detail(db: Session, deal: Deal) -> DealDetail:
    opportunity = (
        db.scalar(
            select(Opportunity).where(
                Opportunity.id == deal.opportunity_id,
                Opportunity.workspace_id == deal.workspace_id,
            )
        )
        if deal.opportunity_id
        else None
    )
    opportunity_snapshot = (
        db.get(SourceSnapshot, opportunity.source_snapshot_id)
        if opportunity and opportunity.source_snapshot_id
        else None
    )
    opportunity_response = (
        opportunity_summary(opportunity, opportunity_snapshot) if opportunity else None
    )

    parties = db.scalars(
        select(DealParty).where(
            DealParty.workspace_id == deal.workspace_id, DealParty.deal_id == deal.id
        )
    ).all()
    company_ids = [party.company_id for party in parties]
    companies = (
        {
            company.id: company
            for company in db.scalars(
                select(Company).where(
                    Company.workspace_id == deal.workspace_id, Company.id.in_(company_ids)
                )
            ).all()
        }
        if company_ids
        else {}
    )

    requirements = db.scalars(
        select(Requirement)
        .where(Requirement.workspace_id == deal.workspace_id, Requirement.deal_id == deal.id)
        .order_by(Requirement.id)
    ).all()
    findings = db.scalars(
        select(Finding)
        .where(
            Finding.workspace_id == deal.workspace_id,
            Finding.deal_id == deal.id,
            Finding.is_current.is_(True),
        )
        .order_by(Finding.id)
    ).all()
    finding_ids = [item.id for item in findings]
    finding_evidence = (
        db.scalars(
            select(FindingEvidence).where(
                FindingEvidence.workspace_id == deal.workspace_id,
                FindingEvidence.deal_id == deal.id,
                FindingEvidence.finding_id.in_(finding_ids),
            )
        ).all()
        if finding_ids
        else []
    )
    evidence_by_finding: dict[uuid.UUID, list[uuid.UUID]] = {}
    for link in finding_evidence:
        evidence_by_finding.setdefault(link.finding_id, []).append(link.evidence_id)
    actions = db.scalars(
        select(Action)
        .where(Action.workspace_id == deal.workspace_id, Action.deal_id == deal.id)
        .order_by(Action.id)
    ).all()
    events = db.scalars(
        select(DealEvent)
        .where(DealEvent.workspace_id == deal.workspace_id, DealEvent.deal_id == deal.id)
        .order_by(DealEvent.occurred_at.desc(), DealEvent.sequence.desc())
    ).all()
    evidence = db.scalars(
        select(Evidence).where(
            Evidence.workspace_id == deal.workspace_id, Evidence.deal_id == deal.id
        )
    ).all()
    snapshot_ids = {item.source_snapshot_id for item in evidence}
    snapshots = (
        {
            snapshot.id: snapshot
            for snapshot in db.scalars(
                select(SourceSnapshot).where(
                    SourceSnapshot.workspace_id == deal.workspace_id,
                    SourceSnapshot.id.in_(snapshot_ids),
                )
            ).all()
        }
        if snapshot_ids
        else {}
    )

    return DealDetail(
        id=deal.id,
        revision=deal.revision,
        title=deal.title,
        status=_status(deal.lifecycle_state),
        updated_at=_utc(deal.updated_at),
        source_checked_at=_utc(deal.source_checked_at) if deal.source_checked_at else None,
        source_check_status=deal.source_check_status,
        opportunity=opportunity_response,
        parties=[
            {
                "id": party.id,
                "company_id": party.company_id,
                "company_name": companies[party.company_id].legal_name,
                "role": party.role,
                "authority_status": party.authority_status,
            }
            for party in parties
            if party.company_id in companies
        ],
        requirements=[
            RequirementResponse(
                id=item.id,
                type=item.type,
                label=item.label,
                applicability=RequirementApplicability(item.applicability),
                jurisdiction=item.jurisdiction,
                lot_ref=item.lot_ref,
                rule_type=item.rule_type,
                clause_evidence_id=item.clause_evidence_id,
            )
            for item in requirements
        ],
        findings=[
            FindingResponse(
                id=item.id,
                requirement_id=item.requirement_id,
                kind=item.kind,
                check_key=item.check_key,
                status=FindingStatus(item.status),
                explanation=item.explanation,
                evaluated_at=_utc(item.evaluated_at),
                created_revision=item.created_revision,
                is_current=item.is_current,
                evidence_ids=evidence_by_finding.get(item.id, []),
            )
            for item in findings
        ],
        recommendation=_recommendation(deal),
        actions=[
            ActionResponse(
                id=item.id, title=item.title, action_type=item.action_type, state=item.state
            )
            for item in actions
        ],
        activity=[
            ActivityResponse(
                id=item.id,
                revision=item.revision,
                sequence=item.sequence,
                kind=item.kind,
                actor_id=item.actor_id,
                occurred_at=_utc(item.occurred_at),
                payload=item.payload_json,
            )
            for item in events
        ],
        provenance=[
            _provenance(snapshots[item.source_snapshot_id])
            for item in evidence
            if item.source_snapshot_id in snapshots
        ],
    )


@router.get(
    "/deals",
    response_model=TwinListResponse,
    responses=ERROR_RESPONSES,
    summary="List accessible deal twins",
)
def list_deals(
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    cursor: str | None = Query(default=None),
    status: DealStatus | None = Query(default=None),
) -> TwinListResponse:
    if cursor is not None:
        raise APIError(
            400,
            "invalid_parameter",
            "Cursor pagination is not enabled in the bootstrap read path",
            {},
        )
    statement = (
        select(Deal)
        .where(Deal.workspace_id == identity.workspace_id)
        .order_by(Deal.updated_at.desc(), Deal.id)
    )
    if status:
        statement = statement.where(Deal.lifecycle_state == status.value)
    deals = db.scalars(statement).all()
    return TwinListResponse(
        items=[
            DealListItem(
                id=deal.id,
                title=deal.title,
                revision=deal.revision,
                status=_status(deal.lifecycle_state),
                counterparty_name=_counterparty_name(db, identity.workspace_id, deal.id),
                updated_at=_utc(deal.updated_at),
            )
            for deal in deals
        ],
        next_cursor=None,
    )


@router.get(
    "/deals/{deal_id}",
    response_model=DealDetail,
    responses=ERROR_RESPONSES,
    summary="Read a deal twin",
)
def get_deal(
    deal_id: uuid.UUID,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> DealDetail:
    return _detail(db, _get_deal(db, identity, deal_id))


@router.get(
    "/deals/{deal_id}/evidence/{evidence_id}",
    response_model=EvidenceDetail,
    responses=ERROR_RESPONSES,
    summary="Read evidence belonging to a deal twin",
)
def get_evidence(
    deal_id: uuid.UUID,
    evidence_id: uuid.UUID,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> EvidenceDetail:
    _get_deal(db, identity, deal_id)
    evidence = db.scalar(
        select(Evidence).where(
            Evidence.id == evidence_id,
            Evidence.deal_id == deal_id,
            Evidence.workspace_id == identity.workspace_id,
        )
    )
    if evidence is None:
        raise APIError(404, "not_found", "Evidence not found", {})
    snapshot = db.scalar(
        select(SourceSnapshot).where(
            SourceSnapshot.id == evidence.source_snapshot_id,
            SourceSnapshot.workspace_id == identity.workspace_id,
        )
    )
    if snapshot is None:
        raise APIError(404, "not_found", "Evidence not found", {})
    provenance = _provenance(snapshot)
    return EvidenceDetail(
        id=evidence.id,
        quote=evidence.quote,
        summary=evidence.summary,
        page_index=evidence.page_index,
        box=evidence.box,
        locator=evidence.locator,
        provenance=provenance,
        source_url=provenance.source_url,
        document_version_id=evidence.id if db.get(EvidenceDocument, evidence.id) else None,
    )
