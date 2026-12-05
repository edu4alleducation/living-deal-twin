from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Literal

from fastapi import APIRouter, Depends, Query
from pydantic import Field, HttpUrl
from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.orm import Session

from app.api.pagination import InvalidCursor, decode_cursor, encode_cursor
from app.api.schemas import (
    EVIDENCE_ACTION_TYPES,
    FEISHU_REPORT_ACTION,
    ActionResponse,
    ActivityResponse,
    CommercialStage,
    DealCompany,
    DealDetail,
    DealDocument,
    DealHomeActivity,
    DealHomeContext,
    DealListItem,
    DealListStage,
    DealProduct,
    DealStatus,
    ErrorEnvelope,
    EvidenceDetail,
    EvidenceSourceMetadata,
    FindingResponse,
    FindingStatus,
    OpportunitySummary,
    ProvenanceResponse,
    RecommendationResponse,
    RecommendationState,
    RequirementApplicability,
    RequirementResponse,
    StrictModel,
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
from app.services.news_evidence import news_finding_status
from app.services.company_knowledge import visible_partner
from app.services.purchase_schedule import purchase_schedule_payload

router = APIRouter(prefix="/api/v1", tags=["deals"])

ERROR_RESPONSES = {
    400: {"model": ErrorEnvelope, "description": "Invalid request"},
    401: {"model": ErrorEnvelope, "description": "Authentication required"},
    404: {"model": ErrorEnvelope, "description": "Record not found"},
    422: {"model": ErrorEnvelope, "description": "Request validation failed"},
}

_COUNTERPARTY_ROLES = ("buyer", "counterparty", "partner", "distributor")
_DEAL_CURSOR_SORT_KEYS = ("updated_at", "id")
_ACTIVITY_CURSOR_SORT_KEYS = ("occurred_at", "sequence", "id")


class DealRevisionResponse(StrictModel):
    revision: int = Field(ge=1)


class ActivityListResponse(StrictModel):
    items: list[ActivityResponse]
    next_cursor: str | None = None


class RelationshipCompany(StrictModel):
    id: uuid.UUID
    legal_name: str
    jurisdiction: str | None


class RelationshipDeal(StrictModel):
    id: uuid.UUID
    title: str


class CompanyRelationship(StrictModel):
    company: RelationshipCompany
    deals: list[RelationshipDeal]


class CompanyRelationshipsResponse(StrictModel):
    items: list[CompanyRelationship]


class OfficialCompliancePdf(StrictModel):
    id: str
    market: str
    industries: list[Literal["machinery", "electrical", "textiles"]]
    title: str
    publisher: str
    sourceUrl: HttpUrl
    pdfUrl: HttpUrl


class OfficialCompliancePdfsResponse(StrictModel):
    items: list[OfficialCompliancePdf]


@router.get("/compliance/official-pdfs", response_model=OfficialCompliancePdfsResponse)
def compliance_official_pdfs(
    db: Session = Depends(get_db),
    _identity: Identity = Depends(get_current_identity),
) -> dict:
    from app.integrations.compliance_library import official_pdfs

    return official_pdfs(db)


@router.get("/compliance/{market}/{industry}")
def compliance_catalog(
    market: str,
    industry: str,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> dict:
    from app.integrations.compliance_library import catalog

    return catalog(db, identity.workspace_id, market, industry)


@router.get(
    "/compliance/relationships",
    response_model=CompanyRelationshipsResponse,
    responses=ERROR_RESPONSES,
    summary="List company relationships",
)
def compliance_relationships(
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> CompanyRelationshipsResponse:
    rows = db.execute(
        select(Company, Deal.id, Deal.title)
        .outerjoin(
            DealParty,
            and_(
                DealParty.company_id == Company.id,
                DealParty.workspace_id == Company.workspace_id,
                DealParty.workspace_id == identity.workspace_id,
            ),
        )
        .outerjoin(
            Deal,
            and_(
                Deal.id == DealParty.deal_id,
                Deal.workspace_id == DealParty.workspace_id,
                Deal.lifecycle_state == "active",
            ),
        )
        .where(
            Company.workspace_id == identity.workspace_id,
            Company.is_our_company.is_(False),
            visible_partner(db),
        )
        .order_by(Company.legal_name, Company.id, Deal.updated_at.desc(), Deal.id)
    ).all()
    relationships: dict[uuid.UUID, CompanyRelationship] = {}
    seen_deals: dict[uuid.UUID, set[uuid.UUID]] = {}
    for company, deal_id, title in rows:
        relationship = relationships.setdefault(
            company.id,
            CompanyRelationship(
                company=RelationshipCompany(
                    id=company.id,
                    legal_name=company.legal_name,
                    jurisdiction=company.jurisdiction,
                ),
                deals=[],
            ),
        )
        if deal_id is not None and deal_id not in seen_deals.setdefault(company.id, set()):
            relationship.deals.append(RelationshipDeal(id=deal_id, title=title))
            seen_deals[company.id].add(deal_id)
    return CompanyRelationshipsResponse(items=list(relationships.values()))


def _utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _status(value: str) -> DealStatus:
    if value not in {item.value for item in DealStatus}:
        raise APIError(500, "invalid_state", "Stored deal state is invalid", {})
    return DealStatus(value)


def _decode_cursor(
    cursor: str,
    endpoint: str,
    workspace_id: uuid.UUID,
    filters: dict[str, str | None],
    sort_keys: tuple[str, ...],
) -> dict[str, object]:
    try:
        return decode_cursor(cursor, endpoint, workspace_id, filters, sort_keys)
    except InvalidCursor as exc:
        raise APIError(400, "invalid_parameter", "Cursor is invalid", {}) from exc


def _activity_response(item: DealEvent) -> ActivityResponse:
    return ActivityResponse(
        id=item.id,
        revision=item.revision,
        sequence=item.sequence,
        kind=item.kind,
        actor_id=item.actor_id,
        occurred_at=_utc(item.occurred_at),
        payload=item.payload_json,
    )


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


def _detail(
    db: Session,
    deal: Deal,
    *,
    include_activity: bool = True,
    related: tuple[Opportunity | None, SourceSnapshot | None, Product | None] | None = None,
) -> DealDetail:
    from app.services.delivery import review_owner_role, workflow_owners

    if related is None:
        opportunity_row = (
            db.execute(
                select(Opportunity, SourceSnapshot)
                .outerjoin(
                    SourceSnapshot,
                    (SourceSnapshot.id == Opportunity.source_snapshot_id)
                    & (SourceSnapshot.workspace_id == Opportunity.workspace_id),
                )
                .where(
                    Opportunity.id == deal.opportunity_id,
                    Opportunity.workspace_id == deal.workspace_id,
                )
            ).one_or_none()
            if deal.opportunity_id
            else None
        )
        opportunity, opportunity_snapshot = opportunity_row or (None, None)
    else:
        opportunity, opportunity_snapshot, _product = related
    opportunity_response = (
        opportunity_summary(opportunity, opportunity_snapshot) if opportunity else None
    )

    party_company_ids = select(DealParty.company_id).where(
        DealParty.workspace_id == deal.workspace_id,
        DealParty.deal_id == deal.id,
    )
    party_company_rows = db.execute(
        select(Company, DealParty, purchase_schedule_payload(deal))
        .outerjoin(
            DealParty,
            and_(
                DealParty.company_id == Company.id,
                DealParty.workspace_id == Company.workspace_id,
                DealParty.workspace_id == deal.workspace_id,
                DealParty.deal_id == deal.id,
            ),
        )
        .where(
            Company.workspace_id == deal.workspace_id,
            or_(
                Company.id == deal.manufacturer_company_id,
                Company.id.in_(party_company_ids),
            ),
        )
        .order_by(DealParty.id)
    ).all()
    parties: list[DealParty] = []
    companies: dict[uuid.UUID, Company] = {}
    for company, party, _schedule in party_company_rows:
        companies[company.id] = company
        if party is not None:
            parties.append(party)

    requirements = db.scalars(
        select(Requirement)
        .where(
            Requirement.workspace_id == deal.workspace_id,
            Requirement.deal_id == deal.id,
        )
        .order_by(Requirement.id)
    ).all()
    superseded_ids = {item.supersedes_id for item in requirements if item.supersedes_id is not None}
    finding_rows = db.execute(
        select(Finding, FindingEvidence)
        .outerjoin(
            FindingEvidence,
            and_(
                FindingEvidence.workspace_id == Finding.workspace_id,
                FindingEvidence.deal_id == Finding.deal_id,
                FindingEvidence.finding_id == Finding.id,
            ),
        )
        .where(
            Finding.workspace_id == deal.workspace_id,
            Finding.deal_id == deal.id,
            Finding.is_current.is_(True),
        )
        .order_by(Finding.id, FindingEvidence.id)
    ).all()
    findings = list({finding.id: finding for finding, _link in finding_rows}.values())
    finding_evidence = [link for _finding, link in finding_rows if link is not None]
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
    events = (
        db.scalars(
            select(DealEvent)
            .where(DealEvent.workspace_id == deal.workspace_id, DealEvent.deal_id == deal.id)
            .order_by(DealEvent.occurred_at.desc(), DealEvent.sequence.desc(), DealEvent.id)
        ).all()
        if include_activity
        else []
    )
    evidence_rows = db.execute(
        select(
            Evidence, SourceSnapshot, EvidenceDocument, func.length(EvidenceDocument.local_bytes)
        )
        .outerjoin(
            EvidenceDocument,
            and_(
                EvidenceDocument.id == Evidence.id,
                EvidenceDocument.workspace_id == Evidence.workspace_id,
                EvidenceDocument.deal_id == Evidence.deal_id,
            ),
        )
        .outerjoin(
            SourceSnapshot,
            (SourceSnapshot.id == Evidence.source_snapshot_id)
            & (SourceSnapshot.workspace_id == Evidence.workspace_id),
        )
        .where(Evidence.workspace_id == deal.workspace_id, Evidence.deal_id == deal.id)
    ).all()
    evidence = [item for item, _snapshot, _document, _size in evidence_rows]
    snapshots = {
        snapshot.id: snapshot
        for _item, snapshot, _document, _size in evidence_rows
        if snapshot is not None
    }

    manufacturer = companies.get(deal.manufacturer_company_id)
    if manufacturer is None:
        raise APIError(500, "invalid_state", "Deal manufacturer is not in its workspace", {})
    product = (
        (
            db.scalar(
                select(Product).where(
                    Product.id == deal.product_id,
                    Product.workspace_id == deal.workspace_id,
                )
            )
            if deal.product_id
            else None
        )
        if related is None
        else related[2]
    )

    zhihu_evidence = {
        item.id: item
        for item in evidence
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

    documents = sorted(
        [
            (document, size, snapshot)
            for _evidence, snapshot, document, size in evidence_rows
            if document is not None and snapshot is not None
        ],
        key=lambda row: (-_utc(row[0].created_at).timestamp(), row[0].id),
    )
    evidence_sources = [
        EvidenceSourceMetadata(
            id=item.id,
            document_version_id=document.id if document is not None else None,
            provenance=_provenance(snapshot),
        )
        for item, snapshot, document, _size in evidence_rows
        if snapshot is not None
    ]

    purchase_schedule = (party_company_rows[0][2] or {}).get("items", []) if party_company_rows else []
    return DealDetail(
        id=deal.id,
        purchase_schedule=purchase_schedule,
        revision=deal.revision,
        title=deal.title,
        status=_status(deal.lifecycle_state),
        commercial_stage=CommercialStage(deal.commercial_stage),
        delivery_completed=bool((deal.delivery or {}).get("completion")),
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
        evidence_sources=evidence_sources,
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
                        "documented_minimum_performance": (
                            "model",
                            "metric",
                            "value",
                            "unit",
                            "conditions",
                        ),
                        "buyer_document": ("kind", "model", "language"),
                    }.get(item.rule_type, ())
                },
                test_conditions=[
                    value
                    for value in (item.rule_inputs_json or {}).get("conditions", [])
                    if isinstance(value, str)
                ]
                if item.rule_type == "documented_minimum_performance"
                else [],
            )
            for item in requirements
        ],
        findings=[
            FindingResponse(
                id=item.id,
                requirement_id=item.requirement_id,
                kind=item.kind,
                check_key=item.check_key,
                status=FindingStatus(
                    news_finding_status(item.check_key, item.status, item.explanation)
                ),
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
                item,
                active=deal.lifecycle_state == "active",
                assignee_name=owners.get(roles_by_finding.get(item.finding_id, "bd"), (None, None))[
                    1
                ],
            )
            for item in actions
        ],
        activity=[_activity_response(item) for item in events],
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
    phase: Literal["pre_sale", "fulfillment", "ended"] | None = Query(default=None),
    company_id: uuid.UUID | None = Query(default=None),
    country: str | None = Query(default=None, pattern=r"^[A-Za-z]{2}$"),
    destination_country: str | None = Query(default=None, pattern=r"^[A-Za-z]{2}$"),
    q: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=25, ge=1, le=100),
    include_home: bool = Query(default=False),
    include_home_activity: bool = Query(default=True),
    include_list_state: bool = Query(default=False),
    list_stage: DealListStage | None = Query(default=None),
) -> TwinListResponse:
    from app.services.deal_list import destination_aliases, list_states

    term = q.strip() if q and q.strip() else None
    filters = {
        "status": status.value if status else None,
        "commercial_stage": commercial_stage.value if commercial_stage else None,
        "company_id": str(company_id) if company_id else None,
        "q": term,
    }
    country_code = country.upper() if country else None
    if country_code:
        filters["country"] = country_code
    statement = (
        select(Deal)
        .where(Deal.workspace_id == identity.workspace_id)
        .order_by(Deal.updated_at.desc(), Deal.id)
    )
    if status:
        statement = statement.where(Deal.lifecycle_state == status.value)
    if commercial_stage:
        statement = statement.where(Deal.commercial_stage == commercial_stage.value)
    if phase:
        filters["phase"] = phase
        ended = or_(
            Deal.lifecycle_state == "archived",
            Deal.commercial_stage == "lost",
            Deal.delivery["completion"].as_string().is_not(None),
        )
        if phase == "ended":
            statement = statement.where(ended)
        else:
            stage_match = Deal.commercial_stage == "won"
            statement = statement.where(~ended, stage_match if phase == "fulfillment" else ~stage_match)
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
    if country_code:
        statement = statement.where(
            select(DealParty.id)
            .join(Company, and_(Company.id == DealParty.company_id, Company.workspace_id == DealParty.workspace_id))
            .where(
                DealParty.deal_id == Deal.id,
                DealParty.workspace_id == Deal.workspace_id,
                Company.is_our_company.is_(False),
                func.upper(func.trim(Company.jurisdiction)) == country_code,
            )
            .exists()
        )
    if term:
        matching_company = (
            select(DealParty.id)
            .join(
                Company,
                (Company.id == DealParty.company_id)
                & (Company.workspace_id == DealParty.workspace_id),
            )
            .where(
                DealParty.deal_id == Deal.id,
                DealParty.workspace_id == Deal.workspace_id,
                Company.workspace_id == identity.workspace_id,
                Company.legal_name.icontains(term, autoescape=True),
            )
            .exists()
        )
        statement = statement.where(
            or_(Deal.title.icontains(term, autoescape=True), matching_company)
        )
    if destination_country:
        code = destination_country.upper()
        filters["destination_country"] = code
        statement = statement.where(select(Opportunity.id).where(
            Opportunity.workspace_id == Deal.workspace_id,
            Opportunity.id == Deal.opportunity_id,
            func.upper(func.trim(Opportunity.market)).in_(destination_aliases(code)),
        ).exists())
    states = {}
    if list_stage:
        filters["list_stage"] = list_stage.value
        candidates = list(db.scalars(statement))
        states = list_states(db, identity.workspace_id, candidates)
        statement = statement.where(Deal.id.in_(
            [deal_id for deal_id, state in states.items() if state["list_stage"] == list_stage]
        ))
    # Count the full filtered set before applying the seek cursor, in the same round trip.
    total_count = (
        select(func.count()).select_from(statement.order_by(None).subquery()).scalar_subquery()
    )
    if cursor is not None:
        sort = _decode_cursor(
            cursor,
            "deals",
            identity.workspace_id,
            filters,
            _DEAL_CURSOR_SORT_KEYS,
        )
        try:
            if type(sort["updated_at"]) is not str or type(sort["id"]) is not str:
                raise ValueError("invalid cursor sort types")
            updated_at = datetime.fromisoformat(sort["updated_at"])
            deal_id = uuid.UUID(sort["id"])
        except (TypeError, ValueError) as exc:
            raise APIError(400, "invalid_parameter", "Cursor is invalid", {}) from exc
        if updated_at.tzinfo is None:
            updated_at = updated_at.replace(tzinfo=UTC)
        statement = statement.where(
            or_(
                Deal.updated_at < updated_at,
                and_(Deal.updated_at == updated_at, Deal.id > deal_id),
            )
        )
    counterparty_name = (
        select(Company.legal_name)
        .join(
            DealParty,
            and_(
                Company.id == DealParty.company_id, Company.workspace_id == DealParty.workspace_id
            ),
        )
        .where(
            DealParty.workspace_id == Deal.workspace_id,
            DealParty.deal_id == Deal.id,
            DealParty.role.in_(_COUNTERPARTY_ROLES),
        )
        .order_by(DealParty.id)
        .limit(1)
        .correlate(Deal)
        .scalar_subquery()
    )
    blocking_finding = (
        select(Finding.id)
        .where(
            Finding.workspace_id == Action.workspace_id,
            Finding.deal_id == Action.deal_id,
            Finding.id == Action.finding_id,
            Finding.is_current.is_(True),
            Finding.status == "not_met",
        )
        .correlate(Action)
        .exists()
    )
    risk_finding = (
        select(Finding.id)
        .where(
            Finding.workspace_id == Action.workspace_id,
            Finding.deal_id == Action.deal_id,
            Finding.id == Action.finding_id,
            Finding.is_current.is_(True),
            Finding.kind.in_(("screening", "identity", "adverse_news", "people_adverse_news")),
        )
        .correlate(Action)
        .exists()
    )
    action_priority = case(
        (blocking_finding, 0),
        (Action.action_type.in_(("provide_reference", FEISHU_REPORT_ACTION)), 10),
        (Action.action_type == "clarify_and_prepare", 15),
        (or_(risk_finding, Action.action_type.in_(("screening_review", "verify_buyer"))), 20),
        else_=40,
    )
    first_action_id = (
        select(Action.id)
        .where(
            Action.workspace_id == Deal.workspace_id,
            Action.deal_id == Deal.id,
            Action.state == "open",
        )
        .order_by(action_priority, Action.id)
        .limit(1)
        .correlate(Deal)
        .scalar_subquery()
    )
    page_rows = db.execute(
        statement.add_columns(Action, counterparty_name, total_count)
        .outerjoin(
            Action,
            and_(
                Action.id == first_action_id,
                Action.workspace_id == Deal.workspace_id,
                Action.deal_id == Deal.id,
            ),
        )
        .limit(limit + 1)
    ).all()
    total = page_rows[0][3] if page_rows else (db.scalar(select(total_count)) if cursor else 0)
    has_next = len(page_rows) > limit
    page_rows = page_rows[:limit]
    deals = [deal for deal, _action, _name, _total in page_rows]
    if include_list_state and not list_stage:
        states = list_states(db, identity.workspace_id, deals)
    next_actions = {
        deal.id: _action_response(action)
        for deal, action, _name, _total in page_rows
        if action is not None
    }
    counterparty_names = {deal.id: name for deal, _action, name, _total in page_rows}
    home = (
        _home_contexts(db, identity.workspace_id, deals, next_actions)
        if include_home and deals else {}
    )
    next_cursor = None
    if has_next:
        last = deals[-1]
        next_cursor = encode_cursor(
            "deals",
            identity.workspace_id,
            filters,
            {"updated_at": _utc(last.updated_at).isoformat(), "id": str(last.id)},
        )
    return TwinListResponse(
        total=total,
        items=[
            DealListItem(
                id=deal.id,
                title=deal.title,
                revision=deal.revision,
                status=_status(deal.lifecycle_state),
                commercial_stage=CommercialStage(deal.commercial_stage),
                delivery_completed=bool((deal.delivery or {}).get("completion")),
                recommendation_state=_recommendation(deal).state,
                next_action=next_actions.get(deal.id) if deal.lifecycle_state == "active" else None,
                home_context=home.get(deal.id),
                counterparty_name=counterparty_names.get(deal.id),
                updated_at=_utc(deal.updated_at),
                **states.get(deal.id, {}),
            )
            for deal in deals
        ],
        next_cursor=next_cursor,
        home_activity=_home_activity(db, identity.workspace_id, deals[:6]) if include_home and include_home_activity else None,
    )


def _home_activity(
    db: Session, workspace_id: uuid.UUID, recent_deals: list[Deal],
) -> list[DealHomeActivity]:
    if not recent_deals:
        return []
    order = {deal.id: index for index, deal in enumerate(recent_deals)}
    events = db.scalars(
        select(DealEvent)
        .where(DealEvent.workspace_id == workspace_id, DealEvent.deal_id.in_(order))
        .order_by(
            DealEvent.occurred_at.desc(), case(order, value=DealEvent.deal_id),
            DealEvent.sequence.desc(), DealEvent.id,
        )
        .limit(3)
    )
    return [
        DealHomeActivity(deal_id=event.deal_id, activity=_activity_response(event))
        for event in events
    ]


def _home_contexts(
    db: Session,
    workspace_id: uuid.UUID,
    deals: list[Deal],
    actions: dict[uuid.UUID, ActionResponse],
) -> dict[uuid.UUID, DealHomeContext]:
    ids = [deal.id for deal in deals]
    finding_ids = {action.finding_id for action in actions.values() if action.finding_id}
    explanations = dict(db.execute(
        select(Finding.id, Finding.explanation).where(
            Finding.workspace_id == workspace_id, Finding.deal_id.in_(ids),
            Finding.id.in_(finding_ids), Finding.is_current.is_(True),
        )
    ).all()) if finding_ids else {}
    parties: dict[uuid.UUID, list[tuple[str, uuid.UUID, str]]] = {}
    for deal_id, role, company_id, name in db.execute(
        select(DealParty.deal_id, DealParty.role, Company.id, Company.legal_name)
        .join(Company, and_(
            Company.id == DealParty.company_id, Company.workspace_id == DealParty.workspace_id,
        ))
        .where(
            DealParty.workspace_id == workspace_id,
            DealParty.deal_id.in_(ids),
            DealParty.role != "manufacturer",
        )
        .order_by(DealParty.id)
    ):
        parties.setdefault(deal_id, []).append((role, company_id, name))

    contexts = {}
    delivery_by_deal = {deal.id: deal.delivery or {} for deal in deals}
    for deal_id, market, sku, purchase in db.execute(
        select(Deal.id, Opportunity.market, Product.sku, purchase_schedule_payload(Deal))
        .outerjoin(Opportunity, and_(
            Opportunity.id == Deal.opportunity_id, Opportunity.workspace_id == Deal.workspace_id,
        ))
        .outerjoin(Product, and_(
            Product.id == Deal.product_id, Product.workspace_id == Deal.workspace_id,
        ))
        .where(Deal.workspace_id == workspace_id, Deal.id.in_(ids))
    ):
        models = dict.fromkeys(
            model.strip()
            for item in (purchase or {}).get("items", [])
            if isinstance(item, dict) and isinstance(model := item.get("model"), str) and model.strip()
        )
        contacts = parties.get(deal_id, [])
        record = delivery_by_deal[deal_id]
        action = actions.get(deal_id)
        contexts[deal_id] = DealHomeContext(
            buyer_name=next((name for role, _, name in contacts if role == "buyer"), None),
            model=" / ".join(models) or sku or "",
            market=market,
            company_ids=list(dict.fromkeys(company_id for _, company_id, _ in contacts)),
            action_explanation=explanations.get(action.finding_id) if action else None,
            quotation_started=bool(record.get("quotation_verified") or record.get("quote")),
        )
    return contexts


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
    include_activity: bool = Query(default=True),
) -> DealDetail:
    row = db.execute(
        select(Deal, Opportunity, SourceSnapshot, Product)
        .outerjoin(
            Opportunity,
            and_(
                Opportunity.id == Deal.opportunity_id, Opportunity.workspace_id == Deal.workspace_id
            ),
        )
        .outerjoin(
            SourceSnapshot,
            and_(
                SourceSnapshot.id == Opportunity.source_snapshot_id,
                SourceSnapshot.workspace_id == Opportunity.workspace_id,
            ),
        )
        .outerjoin(
            Product, and_(Product.id == Deal.product_id, Product.workspace_id == Deal.workspace_id)
        )
        .where(Deal.id == deal_id, Deal.workspace_id == identity.workspace_id)
    ).one_or_none()
    if row is None:
        raise APIError(404, "not_found", "Deal not found", {})
    deal, opportunity, snapshot, product = row
    return _detail(
        db, deal, include_activity=include_activity, related=(opportunity, snapshot, product)
    )


@router.get(
    "/deals/{deal_id}/revision",
    response_model=DealRevisionResponse,
    responses=ERROR_RESPONSES,
    summary="Read a deal revision",
)
def get_deal_revision(
    deal_id: uuid.UUID,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> DealRevisionResponse:
    revision = db.scalar(
        select(Deal.revision).where(
            Deal.id == deal_id,
            Deal.workspace_id == identity.workspace_id,
        )
    )
    if revision is None:
        raise APIError(404, "not_found", "Deal not found", {})
    return DealRevisionResponse(revision=revision)


@router.get(
    "/deals/{deal_id}/activity",
    response_model=ActivityListResponse,
    responses=ERROR_RESPONSES,
    summary="List deal activity",
)
def get_deal_activity(
    deal_id: uuid.UUID,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    cursor: str | None = Query(default=None),
    limit: int = Query(default=25, ge=1, le=100),
) -> ActivityListResponse:
    _get_deal(db, identity, deal_id)
    filters = {"deal_id": str(deal_id)}
    statement = (
        select(DealEvent)
        .where(DealEvent.workspace_id == identity.workspace_id, DealEvent.deal_id == deal_id)
        .order_by(
            DealEvent.occurred_at.desc(),
            DealEvent.sequence.desc(),
            DealEvent.id,
        )
    )
    if cursor is not None:
        sort = _decode_cursor(
            cursor,
            "deal_activity",
            identity.workspace_id,
            filters,
            _ACTIVITY_CURSOR_SORT_KEYS,
        )
        try:
            if (
                type(sort["occurred_at"]) is not str
                or type(sort["sequence"]) is not int
                or type(sort["id"]) is not str
                or sort["sequence"] < 1
            ):
                raise ValueError("invalid cursor sort types")
            occurred_at = datetime.fromisoformat(sort["occurred_at"])
            sequence = sort["sequence"]
            event_id = uuid.UUID(sort["id"])
        except (TypeError, ValueError) as exc:
            raise APIError(400, "invalid_parameter", "Cursor is invalid", {}) from exc
        if occurred_at.tzinfo is None:
            occurred_at = occurred_at.replace(tzinfo=UTC)
        statement = statement.where(
            or_(
                DealEvent.occurred_at < occurred_at,
                and_(
                    DealEvent.occurred_at == occurred_at,
                    DealEvent.sequence < sequence,
                ),
                and_(
                    DealEvent.occurred_at == occurred_at,
                    DealEvent.sequence == sequence,
                    DealEvent.id > event_id,
                ),
            )
        )
    events = db.scalars(statement.limit(limit + 1)).all()
    has_next = len(events) > limit
    if has_next:
        events = events[:limit]
    next_cursor = None
    if has_next:
        last = events[-1]
        next_cursor = encode_cursor(
            "deal_activity",
            identity.workspace_id,
            filters,
            {
                "occurred_at": _utc(last.occurred_at).isoformat(),
                "sequence": last.sequence,
                "id": str(last.id),
            },
        )
    return ActivityListResponse(
        items=[_activity_response(item) for item in events],
        next_cursor=next_cursor,
    )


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
