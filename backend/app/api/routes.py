from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.api.schemas import (
    EVIDENCE_ACTION_TYPES,
    FEISHU_REPORT_ACTION,
    ActionResponse,
    ActivityResponse,
    CommercialStage,
    DealCompany,
    DealDetail,
    DealDocument,
    DealListItem,
    DealProduct,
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
    Product,
    Requirement,
    SourceSnapshot,
)
from app.db.session import get_db
from app.db.workflows import EvidenceDocument
from app.errors import APIError
from app.integrations.providers import API_RESPONSE_LOCATOR

router = APIRouter(prefix="/api/v1", tags=["deals"])

ERROR_RESPONSES = {
    400: {"model": ErrorEnvelope, "description": "Invalid request"},
    401: {"model": ErrorEnvelope, "description": "Authentication required"},
    404: {"model": ErrorEnvelope, "description": "Record not found"},
    422: {"model": ErrorEnvelope, "description": "Request validation failed"},
}


@router.get("/compliance/{market}/{industry}")
def compliance_catalog(
    market: str,
    industry: str,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> dict:
    from app.integrations.compliance_library import catalog

    return catalog(db, identity.workspace_id, market, industry)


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


def _action_response(
    action: Action, *, active: bool = True, assignee_name: str | None = None,
) -> ActionResponse:
    commands = []
    if active and action.state == "open" and action.action_type != FEISHU_REPORT_ACTION:
        commands = (
            ["supply_evidence"]
            if action.action_type in EVIDENCE_ACTION_TYPES
            else ["acknowledge", "dismiss"]
        )
    return ActionResponse(
        id=action.id,
        title=action.title,
        action_type=action.action_type,
        state=action.state,
        finding_id=action.finding_id,
        assignee_name=assignee_name,
        allowed_commands=commands,
    )


def _detail(db: Session, deal: Deal) -> DealDetail:
    from app.services.delivery import review_owner_role, workflow_owners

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

    superseded = select(Requirement.supersedes_id).where(
        Requirement.workspace_id == deal.workspace_id,
        Requirement.deal_id == deal.id,
        Requirement.supersedes_id.is_not(None),
    )
    requirements = db.scalars(
        select(Requirement)
        .where(
            Requirement.workspace_id == deal.workspace_id,
            Requirement.deal_id == deal.id,
        )
        .order_by(Requirement.id)
    ).all()
    superseded_ids = set(db.scalars(superseded))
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
    owners = workflow_owners(db, deal)
    requirement_types = {item.id: item.type for item in requirements}
    roles_by_finding = {
        item.id: review_owner_role(item, requirement_types.get(item.requirement_id))
        for item in findings
    }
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

    zhihu_evidence = {
        item.id: item for item in evidence
        if (snapshot := snapshots.get(item.source_snapshot_id)) is not None
        and snapshot.source_system in {"zhihu", "zhihu_global"}
        and snapshot.provenance == "live"
    }
    response_evidence_ids = {item.id for item in evidence if item.locator == API_RESPONSE_LOCATOR}
    provider_response_by_finding: dict[uuid.UUID, uuid.UUID] = {}
    zhihu_search_by_finding: dict[uuid.UUID, uuid.UUID] = {}
    zhihu_discovery_by_finding: dict[uuid.UUID, uuid.UUID] = {}
    for link in finding_evidence:
        if link.evidence_id in response_evidence_ids:
            provider_response_by_finding.setdefault(link.finding_id, link.evidence_id)
        if (item := zhihu_evidence.get(link.evidence_id)) is None:
            continue
        zhihu_search_by_finding.setdefault(link.finding_id, link.evidence_id)
        if (item.summary or "").startswith("知乎发现 · "):
            zhihu_discovery_by_finding.setdefault(link.finding_id, link.evidence_id)

    manufacturer = db.get(Company, deal.manufacturer_company_id)
    product = db.get(Product, deal.product_id) if deal.product_id else None
    documents = db.execute(
        select(EvidenceDocument, func.length(EvidenceDocument.local_bytes), SourceSnapshot)
        .join(Evidence, Evidence.id == EvidenceDocument.id)
        .join(SourceSnapshot, SourceSnapshot.id == Evidence.source_snapshot_id)
        .where(
            EvidenceDocument.workspace_id == deal.workspace_id,
            EvidenceDocument.deal_id == deal.id,
        )
        .order_by(EvidenceDocument.created_at.desc(), EvidenceDocument.id)
    )

    return DealDetail(
        id=deal.id,
        revision=deal.revision,
        title=deal.title,
        status=_status(deal.lifecycle_state),
        commercial_stage=CommercialStage(deal.commercial_stage),
        manufacturer=DealCompany(
            id=manufacturer.id,
            legal_name=manufacturer.legal_name,
            jurisdiction=manufacturer.jurisdiction,
            description=manufacturer.description,
        ),
        product=DealProduct(
            id=product.id,
            manufacturer_company_id=product.manufacturer_company_id,
            sku=product.sku,
            name=product.name,
        )
        if product
        else None,
        documents=[
            DealDocument(
                id=document.id,
                filename=document.filename,
                created_at=_utc(document.created_at),
                size_bytes=size,
                provenance=_provenance(snapshot),
                review_state=document.review_state,
                reference_id=document.reference_id,
                units=document.units,
            )
            for document, size, snapshot in documents
        ],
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
                supersedes_id=item.supersedes_id,
                review_status="superseded" if item.id in superseded_ids else item.review_status,
                proposed_replacement_for=item.proposed_replacement_for,
                review_fields={
                    key: item.rule_inputs_json.get(key)
                    for key in {
                        "documented_minimum_performance": ("model", "metric", "value", "unit", "conditions"),
                        "buyer_document": ("kind", "model", "language"),
                    }.get(item.rule_type, ())
                },
                test_conditions=[
                    value for value in (item.rule_inputs_json or {}).get("conditions", [])
                    if isinstance(value, str)
                ] if item.rule_type == "documented_minimum_performance" else [],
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
                zhihu_discovery_evidence_id=zhihu_discovery_by_finding.get(item.id),
                zhihu_search_evidence_id=zhihu_search_by_finding.get(item.id),
                provider_response_evidence_id=provider_response_by_finding.get(item.id),
            )
            for item in findings
        ],
        recommendation=_recommendation(deal),
        actions=[
            _action_response(
                item, active=deal.lifecycle_state == "active",
                assignee_name=owners.get(roles_by_finding.get(item.finding_id, "bd"), (None, None))[1],
            ) for item in actions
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
    commercial_stage: CommercialStage | None = Query(default=None),
    company_id: uuid.UUID | None = Query(default=None),
    q: str | None = Query(default=None, max_length=200),
    limit: int | None = Query(default=None, ge=1, le=100),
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
    if commercial_stage:
        statement = statement.where(Deal.commercial_stage == commercial_stage.value)
    if company_id:
        statement = statement.where(
            select(DealParty.id)
            .where(
                DealParty.deal_id == Deal.id,
                DealParty.workspace_id == Deal.workspace_id,
                DealParty.company_id == company_id,
            )
            .exists()
        )
    if q and (term := q.strip()):
        matching_company = (
            select(DealParty.id)
            .join(Company, Company.id == DealParty.company_id)
            .where(
                DealParty.deal_id == Deal.id,
                DealParty.workspace_id == Deal.workspace_id,
                Company.legal_name.icontains(term, autoescape=True),
            )
            .exists()
        )
        statement = statement.where(
            or_(Deal.title.icontains(term, autoescape=True), matching_company)
        )
    deals = db.scalars(statement.limit(limit) if limit else statement).all()
    actions = db.scalars(
        select(Action)
        .where(
            Action.workspace_id == identity.workspace_id,
            Action.deal_id.in_([deal.id for deal in deals]),
            Action.state == "open",
        )
        .order_by(Action.id)
    )
    next_actions: dict[uuid.UUID, ActionResponse] = {}
    for action in actions:
        next_actions.setdefault(action.deal_id, _action_response(action))
    return TwinListResponse(
        items=[
            DealListItem(
                id=deal.id,
                title=deal.title,
                revision=deal.revision,
                status=_status(deal.lifecycle_state),
                commercial_stage=CommercialStage(deal.commercial_stage),
                recommendation_state=_recommendation(deal).state,
                next_action=next_actions.get(deal.id) if deal.lifecycle_state == "active" else None,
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
