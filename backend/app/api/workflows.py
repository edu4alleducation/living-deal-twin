from __future__ import annotations

import hashlib
import uuid
from datetime import UTC, datetime
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, Header, Query, UploadFile
from fastapi.responses import Response
from pydantic import Field, HttpUrl, StringConstraints, field_validator, model_validator
from sqlalchemy import String, and_, cast, func, or_, select, true
from sqlalchemy.orm import Session

from app.api.pagination import InvalidCursor, decode_cursor, encode_cursor
from app.api.providers import get_provider_client
from app.api.routes import ERROR_RESPONSES, _detail, _get_deal, opportunity_summary
from app.api.schemas import (
    CommercialStage,
    DealDetail,
    DealStatus,
    JobStatus,
    OpportunitySummary,
    ScenarioPreview,
    ScenarioPreviewRequest,
    StrictModel,
    UpdatedTwin,
)
from app.auth import Identity, get_current_identity
from app.config import Settings, get_settings
from app.db.models import (
    Company,
    Deal,
    DealEvent,
    DealParty,
    Evidence,
    Opportunity,
    Product,
    Requirement,
    SourceSnapshot,
    Workspace,
    utc_now,
)
from app.db.session import get_db
from app.db.workflows import CaseJob, EvidenceDocument
from app.errors import APIError
from app.integrations.providers import ProviderClient
from app.services import mutations
from app.services.company_knowledge import (
    COMPANY_KNOWLEDGE_KEY,
    HIDDEN_PARTNER_COMPANY_IDS,
    company_profile_from_registry,
    company_records,
    visible_partner,
)
from app.services.deal_reset import calendar_cleanup_status, cleanup_deal_files, reset_deals
from app.services.demo_reset import BASELINE, reset_demo
from app.services.documents import MAX_PDF_BYTES, PrivateStorage
from app.services.monitoring import fetch_notice
from app.services.onboarding import WorkflowKey, pinned_workflow

router = APIRouter(prefix="/api/v1", tags=["workflow"], responses=ERROR_RESPONSES)


class RevisionRequest(StrictModel):
    base_revision: int = Field(ge=1)


class DealResetRequest(StrictModel):
    confirmation: Literal["清空商机"]
    files_only: bool = False


class DealResetResult(StrictModel):
    deleted_deals: int
    pending_files: int


class WorkspaceResetResult(DealResetResult):
    pending_calendar: int = 0


class FeishuUploadQueued(StrictModel):
    queued: Literal[True] = True
    job_id: uuid.UUID


class FeishuUploadReceipt(StrictModel):
    status: Literal["queued", "checked", "rejected", "failed"]
    revision: int | None = None
    finding_status: str | None = None
    message: str | None = None


class WorkspaceResetRequest(StrictModel):
    confirmation: Literal["清空工作区数据"]
    files_only: bool = False


@router.post("/workspace/deals/reset", response_model=DealResetResult)
def reset_workspace_deals(
    body: DealResetRequest,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
) -> DealResetResult:
    deleted, pending = reset_deals(db, identity, settings, files_only=body.files_only)
    return DealResetResult(deleted_deals=deleted, pending_files=pending)


@router.post("/workspace/reset", response_model=WorkspaceResetResult)
def reset_workspace(
    body: WorkspaceResetRequest,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
) -> WorkspaceResetResult:
    deleted, pending = reset_deals(db, identity, settings, files_only=body.files_only, full=True)
    calendar = calendar_cleanup_status(db, identity.workspace_id, retry=body.files_only)
    return WorkspaceResetResult(deleted_deals=deleted, pending_files=pending, pending_calendar=calendar)


class DemoResetRequest(StrictModel):
    confirmation: Literal["重置演示"]
    files_only: bool = False


@router.post("/workspace/demo/reset", response_model=WorkspaceResetResult)
def reset_workspace_demo(
    body: DemoResetRequest,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
) -> WorkspaceResetResult:
    if identity.role != "owner":
        raise APIError(403, "owner_required", "只有工作区所有者可以重置演示。")
    workspace = db.get(Workspace, identity.workspace_id)
    if not workspace or not (workspace.setup or {}).get(BASELINE):
        raise APIError(409, "demo_unconfigured", "此工作区尚未配置演示基线。")
    deleted = 0 if body.files_only else reset_demo(db, identity, settings)
    pending = cleanup_deal_files(db, settings, identity.workspace_id)
    calendar = calendar_cleanup_status(db, identity.workspace_id, retry=body.files_only)
    return WorkspaceResetResult(deleted_deals=deleted, pending_files=pending, pending_calendar=calendar)


class DealEdit(RevisionRequest):
    title: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
        | None
    ) = None
    commercial_stage: CommercialStage | None = None
    status: DealStatus | None = None


class ActionResolution(RevisionRequest):
    command: Literal["acknowledge", "dismiss"]
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


class DocumentReview(RevisionRequest):
    decision: Literal["accept", "reject"]
    reference_id: str | None = Field(default=None, max_length=100)
    units: int | None = Field(default=None, ge=1, le=99_999_999)
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)] | None = None


class QuantityRuleRequest(RevisionRequest):
    clause_evidence_id: uuid.UUID
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    scope_note: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)
    ]
    threshold_units: int = Field(ge=1, le=99_999_999)
    applicability: Literal["applicable", "unresolved"]
    lot_ref: str | None = Field(default=None, max_length=120)


class DocumentSummary(StrictModel):
    id: uuid.UUID
    filename: str
    review_state: Literal["pending", "accepted", "rejected"]
    reference_id: str | None
    units: int | None


class DocumentList(StrictModel):
    items: list[DocumentSummary]


class OpportunityList(StrictModel):
    items: list[OpportunitySummary]
    next_cursor: str | None = None


class CompanySummary(StrictModel):
    id: uuid.UUID
    legal_name: str
    jurisdiction: str | None
    description: str | None = None


class LinkedDeal(StrictModel):
    id: uuid.UUID
    title: str


class CompanyLinkedProduct(StrictModel):
    id: uuid.UUID
    name: str
    sku: str


class CompanyIdentifier(StrictModel):
    scheme: str
    jurisdiction: str | None = None
    value: str
    evidence_id: uuid.UUID


class CompanyDetail(CompanySummary):
    description: str | None
    deal_ids: list[uuid.UUID]
    linked_deals: list[LinkedDeal] = Field(default_factory=list)
    identifiers: list[CompanyIdentifier] = Field(default_factory=list)


class CompanyListItem(CompanySummary):
    linked_deal_count: int = Field(ge=0)
    active_deal_count: int = Field(ge=0)
    linked_products: list[CompanyLinkedProduct] = Field(default_factory=list)


class CompanyList(StrictModel):
    items: list[CompanyListItem]
    total: int = Field(ge=0)
    next_cursor: str | None = None
    countries: list[str] | None = None


def _company_visibility_filter(db: Session, workspace_id: uuid.UUID):
    """Read hidden partner IDs once, then reuse the bounded SQL predicate."""
    hidden_ids = db.scalar(
        select(Workspace.setup[HIDDEN_PARTNER_COMPANY_IDS]).where(Workspace.id == workspace_id)
    )
    if not isinstance(hidden_ids, list):
        return true()

    normalized_ids = [
        value.replace("-", "")
        for value in hidden_ids
        if isinstance(value, str)
    ]
    if not normalized_ids:
        return true()
    return func.replace(cast(Company.id, String), "-", "").not_in(normalized_ids)


def _company_linked_products(
    db: Session,
    workspace_id: uuid.UUID,
    company_ids: list[uuid.UUID],
) -> dict[uuid.UUID, list[CompanyLinkedProduct]]:
    """Load products for one company-list page in bounded batches.

    A deal stores its primary catalog product as ``product_id``.  Enquiry
    purchase schedules can also contain additional catalog SKUs, so resolve
    those exact SKUs against products owned by the deal's manufacturer.  The
    schedule subquery mirrors the current deal detail read path and avoids a
    query per deal or company.
    """
    if not company_ids:
        return {}

    latest_schedule = (
        select(DealEvent.payload_json)
        .where(
            DealEvent.workspace_id == Deal.workspace_id,
            DealEvent.deal_id == Deal.id,
            DealEvent.kind == "enquiry.purchase_schedule",
        )
        .order_by(DealEvent.revision.desc(), DealEvent.sequence.desc(), DealEvent.id.desc())
        .limit(1)
        .correlate(Deal)
        .scalar_subquery()
    )
    linked_rows = db.execute(
        select(
            DealParty.company_id,
            Deal.id,
            Deal.manufacturer_company_id,
            Product.id,
            Product.name,
            Product.sku,
            latest_schedule,
        )
        .join(
            Deal,
            and_(Deal.id == DealParty.deal_id, Deal.workspace_id == DealParty.workspace_id),
        )
        .outerjoin(
            Product,
            and_(Product.id == Deal.product_id, Product.workspace_id == Deal.workspace_id),
        )
        .where(
            DealParty.workspace_id == workspace_id,
            DealParty.company_id.in_(company_ids),
        )
    ).all()

    products_by_company: dict[uuid.UUID, dict[uuid.UUID, CompanyLinkedProduct]] = {
        company_id: {} for company_id in company_ids
    }
    schedule_pairs_by_company: dict[uuid.UUID, set[tuple[uuid.UUID, str]]] = {
        company_id: set() for company_id in company_ids
    }
    for (
        company_id,
        _deal_id,
        manufacturer_company_id,
        product_id,
        product_name,
        product_sku,
        schedule_payload,
    ) in linked_rows:
        if product_id is not None:
            products_by_company[company_id][product_id] = CompanyLinkedProduct(
                id=product_id,
                name=product_name,
                sku=product_sku,
            )
        if not isinstance(schedule_payload, dict):
            continue
        items = schedule_payload.get("items", [])
        if not isinstance(items, list):
            continue
        for item in items:
            if not isinstance(item, dict):
                continue
            model = item.get("model")
            if isinstance(model, str) and model.strip():
                schedule_pairs_by_company[company_id].add(
                    (manufacturer_company_id, model.strip().casefold())
                )

    schedule_pairs = {
        pair
        for pairs in schedule_pairs_by_company.values()
        for pair in pairs
    }
    if schedule_pairs:
        manufacturer_ids = {manufacturer_id for manufacturer_id, _sku in schedule_pairs}
        sku_keys = {sku for _manufacturer_id, sku in schedule_pairs}
        schedule_products = db.execute(
            select(Product.id, Product.name, Product.sku, Product.manufacturer_company_id).where(
                Product.workspace_id == workspace_id,
                Product.manufacturer_company_id.in_(manufacturer_ids),
                func.lower(Product.sku).in_(sku_keys),
            )
        ).all()
        products_by_pair = {
            (product.manufacturer_company_id, product.sku.casefold()): product
            for product in schedule_products
        }
        for company_id, pairs in schedule_pairs_by_company.items():
            for pair in pairs:
                product = products_by_pair.get(pair)
                if product is not None:
                    products_by_company[company_id][product.id] = CompanyLinkedProduct(
                        id=product.id,
                        name=product.name,
                        sku=product.sku,
                    )

    return {
        company_id: sorted(
            products.values(),
            key=lambda product: (product.sku.casefold(), product.name.casefold(), str(product.id)),
        )
        for company_id, products in products_by_company.items()
    }


class ManualLead(StrictModel):
    submission_id: uuid.UUID
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    market: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    counterparty_name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)
    ]
    counterparty_role: Literal["buyer", "distributor", "partner"]
    source_url: HttpUrl | None = None

    @field_validator("source_url")
    @classmethod
    def require_shareable_url(cls, value: HttpUrl | None) -> HttpUrl | None:
        if value and (
            value.scheme != "https" or value.username is not None or value.password is not None
        ):
            raise ValueError("Use an HTTPS source link without embedded credentials")
        return value


class CreateDeal(StrictModel):
    opportunity_id: uuid.UUID | None = None
    lead: ManualLead | None = None
    manufacturer_company_id: uuid.UUID | None = None
    counterparty_company_id: uuid.UUID | None = None
    product_id: uuid.UUID | None = None
    workflow_key: WorkflowKey | None = None

    @model_validator(mode="after")
    def require_one_source(self) -> CreateDeal:
        if (self.opportunity_id is None) == (self.lead is None):
            raise ValueError("Choose a saved opportunity or supply one new lead")
        return self


def _record_manual_lead(
    db: Session,
    workspace_id: uuid.UUID,
    lead: ManualLead,
    *,
    provenance: Literal["provided", "synthetic"],
    deadline: datetime | None,
) -> Opportunity:
    external_id = str(lead.submission_id)
    digest = hashlib.sha256(lead.model_dump_json().encode()).hexdigest()
    existing = db.execute(
        select(Opportunity, SourceSnapshot)
        .join(
            SourceSnapshot,
            (SourceSnapshot.id == Opportunity.source_snapshot_id)
            & (SourceSnapshot.workspace_id == Opportunity.workspace_id),
        )
        .where(
            Opportunity.workspace_id == workspace_id,
            Opportunity.source_system == "manual",
            Opportunity.external_id == external_id,
        )
    ).one_or_none()
    if existing:
        opportunity, source = existing
        if source.content_sha256 != digest:
            raise APIError(
                409, "idempotency_conflict", "This submission has different lead details"
            )
        return opportunity

    source = SourceSnapshot(
        id=uuid.uuid4(),
        workspace_id=workspace_id,
        source_system="manual",
        external_id=external_id,
        retrieved_at=utc_now(),
        content_sha256=digest,
        source_url=str(lead.source_url) if lead.source_url else None,
        provenance=provenance,
    )
    db.add(source)
    db.flush()
    opportunity = Opportunity(
        id=uuid.uuid4(),
        workspace_id=workspace_id,
        source_system="manual",
        external_id=external_id,
        source_snapshot_id=source.id,
        status="recorded",
        title=lead.title,
        market=lead.market,
        buyer_label=lead.counterparty_name,
        counterparty_role=lead.counterparty_role,
        deadline_at=deadline.astimezone(UTC) if deadline and deadline.tzinfo else deadline,
    )
    db.add(opportunity)
    db.flush()
    return opportunity


@router.get("/opportunities", response_model=OpportunityList)
def opportunities(
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> OpportunityList:
    rows = db.execute(
        select(Opportunity, SourceSnapshot)
        .outerjoin(
            SourceSnapshot,
            (SourceSnapshot.id == Opportunity.source_snapshot_id)
            & (SourceSnapshot.workspace_id == Opportunity.workspace_id),
        )
        .where(Opportunity.workspace_id == identity.workspace_id)
        .order_by(Opportunity.created_at.desc(), Opportunity.id)
        .limit(100)
    )
    return OpportunityList(items=[opportunity_summary(lead, source) for lead, source in rows])


@router.get("/companies", response_model=CompanyList)
def companies(
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    q: str | None = Query(default=None, max_length=200),
    cursor: str | None = Query(default=None),
    limit: int = Query(default=25, ge=1, le=100),
    country: str | None = Query(default=None, pattern=r"^[A-Za-z]{2}$"),
    include_countries: bool = False,
) -> CompanyList:
    company_visibility = _company_visibility_filter(db, identity.workspace_id)
    workspace_companies = (
        Company.workspace_id == identity.workspace_id,
        Company.is_our_company.is_(False),
        company_visibility,
    )
    jurisdiction = func.upper(func.trim(Company.jurisdiction))
    statement = select(Company).where(*workspace_companies)
    term = q.strip() if q and q.strip() else None
    filters = {"q": term}
    if term:
        statement = statement.where(Company.legal_name.icontains(term, autoescape=True))
    if country:
        filters["country"] = country.upper()
        statement = statement.where(jurisdiction == filters["country"])
    total_count = select(func.count()).select_from(statement.subquery()).scalar_subquery()
    linked_deal_count = (
        select(func.count(func.distinct(DealParty.deal_id)))
        .where(DealParty.company_id == Company.id, DealParty.workspace_id == Company.workspace_id)
        .correlate(Company)
        .scalar_subquery()
    )
    active_deal_count = (
        select(func.count(func.distinct(DealParty.deal_id)))
        .select_from(DealParty)
        .join(
            Deal,
            and_(Deal.id == DealParty.deal_id, Deal.workspace_id == DealParty.workspace_id),
        )
        .where(
            DealParty.company_id == Company.id,
            DealParty.workspace_id == Company.workspace_id,
            Deal.lifecycle_state == "active",
        )
        .correlate(Company)
        .scalar_subquery()
    )
    schedule_exists = (
        select(1)
        .where(
            DealEvent.workspace_id == Deal.workspace_id,
            DealEvent.deal_id == Deal.id,
            DealEvent.kind == "enquiry.purchase_schedule",
        )
        .correlate(Deal)
        .exists()
    )
    linked_product_candidates = (
        select(func.count())
        .select_from(DealParty)
        .join(
            Deal,
            and_(Deal.id == DealParty.deal_id, Deal.workspace_id == DealParty.workspace_id),
        )
        .where(
            DealParty.company_id == Company.id,
            DealParty.workspace_id == Company.workspace_id,
            or_(Deal.product_id.is_not(None), schedule_exists),
        )
        .correlate(Company)
        .scalar_subquery()
    )
    if cursor is not None:
        try:
            sort = decode_cursor(
                cursor,
                "companies",
                identity.workspace_id,
                filters,
                ("legal_name", "id"),
            )
        except InvalidCursor as exc:
            raise APIError(400, "invalid_parameter", "Cursor is invalid", {}) from exc
        try:
            if type(sort["legal_name"]) is not str or type(sort["id"]) is not str:
                raise ValueError("invalid cursor sort types")
            legal_name = sort["legal_name"]
            company_id = uuid.UUID(sort["id"])
        except (TypeError, ValueError) as exc:
            raise APIError(400, "invalid_parameter", "Cursor is invalid", {}) from exc
        statement = statement.where(
            or_(
                Company.legal_name > legal_name,
                and_(Company.legal_name == legal_name, Company.id > company_id),
            )
        )
    page_rows = db.execute(
        statement.add_columns(
            total_count, linked_deal_count, active_deal_count, linked_product_candidates
        )
        .order_by(Company.legal_name, Company.id)
        .limit(limit + 1)
    ).all()
    total = page_rows[0][1] if page_rows else (db.scalar(select(total_count)) if cursor else 0)
    countries = None
    if include_countries:
        countries = [
            value
            for value in db.scalars(
                select(jurisdiction).where(*workspace_companies).distinct().order_by(jurisdiction)
            )
            if value and len(value) == 2 and value.isascii() and value.isalpha()
        ]
    next_cursor = None
    if len(page_rows) > limit:
        page_rows = page_rows[:limit]
        last = page_rows[-1][0]
        next_cursor = encode_cursor(
            "companies",
            identity.workspace_id,
            filters,
            {"legal_name": last.legal_name, "id": str(last.id)},
        )
    linked_products = _company_linked_products(
        db,
        identity.workspace_id,
        [company.id for company, _total, _linked, _active, candidates in page_rows if candidates],
    )
    return CompanyList(
        total=total,
        countries=countries,
        items=[
            CompanyListItem(
                id=row.id,
                legal_name=row.legal_name,
                jurisdiction=row.jurisdiction,
                description=row.description,
                linked_deal_count=count,
                active_deal_count=active_count,
                linked_products=linked_products.get(row.id, []),
            )
            for row, _total, count, active_count, _candidates in page_rows
        ],
        next_cursor=next_cursor,
    )


@router.get("/companies/{company_id}", response_model=CompanyDetail)
def company_detail(
    company_id: uuid.UUID,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> CompanyDetail:
    company_row = db.execute(
        select(Company, Workspace.setup[COMPANY_KNOWLEDGE_KEY])
        .join(Workspace, Workspace.id == Company.workspace_id)
        .where(Company.id == company_id, Company.workspace_id == identity.workspace_id)
    ).one_or_none()
    if company_row is None:
        raise APIError(404, "not_found", "Company not found", {})
    company, profiles = company_row
    party_deals = (
        select(DealParty.deal_id)
        .where(
            DealParty.company_id == company_id,
            DealParty.workspace_id == identity.workspace_id,
        )
        .distinct()
        .order_by(DealParty.deal_id)
        .limit(100)
        .subquery()
    )
    linked_rows = db.execute(
        select(party_deals.c.deal_id, Deal.id, Deal.title)
        .outerjoin(
            Deal, and_(Deal.id == party_deals.c.deal_id, Deal.workspace_id == identity.workspace_id)
        )
        .order_by(Deal.updated_at.desc(), Deal.id)
    ).all()
    return CompanyDetail(
        id=company.id,
        legal_name=company.legal_name,
        jurisdiction=company.jurisdiction,
        description=company.description,
        deal_ids=sorted(row.deal_id for row in linked_rows),
        linked_deals=[
            LinkedDeal(id=row.id, title=row.title) for row in linked_rows if row.id is not None
        ],
        identifiers=company_records(
            db, identity.workspace_id, company_id, "identifiers",
            profile=company_profile_from_registry(profiles, company_id),
        ),
    )


@router.post("/deals", status_code=201, response_model=DealDetail)
def create_deal(
    body: CreateDeal,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
    providers: ProviderClient = Depends(get_provider_client),
) -> DealDetail:
    from app.services.feishu_deal_links import link_web_deal
    from app.services.enquiry_intake import reassess_deal_rules

    deal = open_deal(db, identity, body)
    reassess_deal_rules(db, deal, providers)
    link_web_deal(db, settings, identity, deal)
    outcome = _detail(db, deal)
    db.commit()
    return outcome


def open_deal(
    db: Session,
    identity: Identity,
    body: CreateDeal,
    *,
    manual_provenance: Literal["provided", "synthetic"] = "provided",
    manual_deadline: datetime | None = None,
) -> Deal:
    mutations.require_editor(identity)
    workspace_id = identity.workspace_id
    workspace = db.scalar(
        select(Workspace).where(Workspace.id == workspace_id).with_for_update()
        .execution_options(populate_existing=True)
    )
    workflow = pinned_workflow(workspace, body.workflow_key)
    opportunity = (
        _record_manual_lead(
            db,
            workspace_id,
            body.lead,
            provenance=manual_provenance,
            deadline=manual_deadline,
        )
        if body.lead
        else db.scalar(
            select(Opportunity).where(
                Opportunity.workspace_id == workspace_id,
                Opportunity.id == body.opportunity_id,
            )
        )
    )
    if not opportunity:
        raise APIError(404, "not_found", "Opportunity not found", {})
    company_id = body.manufacturer_company_id or db.scalar(
        select(Company.id).where(Company.workspace_id == workspace_id, Company.is_our_company)
    )
    company = db.scalar(
        select(Company).where(
            Company.id == company_id,
            Company.workspace_id == workspace_id,
        )
    )
    if not company:
        raise APIError(422, "manufacturer_required", "Select a manufacturer in this workspace", {})
    if body.product_id and not db.scalar(
        select(Product.id).where(
            Product.workspace_id == workspace_id,
            Product.id == body.product_id,
            Product.manufacturer_company_id == company.id,
        )
    ):
        raise APIError(
            422, "invalid_product", "The product does not belong to the manufacturer", {}
        )
    counterparty = None
    if body.counterparty_company_id is not None:
        counterparty = db.scalar(select(Company).where(
            Company.workspace_id == workspace_id, Company.id == body.counterparty_company_id,
            Company.id != company.id, Company.is_our_company.is_(False),
            visible_partner(db),
        ))
        if counterparty is None:
            raise APIError(404, "not_found", "The partner is not available in this workspace.", {})
    existing = db.scalar(
        select(Deal).where(
            Deal.workspace_id == workspace_id,
            Deal.opportunity_id == opportunity.id,
            Deal.manufacturer_company_id == company.id,
            Deal.product_id == body.product_id,
        )
    )
    if existing:
        if counterparty and not db.scalar(select(DealParty.id).where(
            DealParty.workspace_id == workspace_id,
            DealParty.deal_id == existing.id,
            DealParty.company_id == counterparty.id,
            DealParty.role != "manufacturer",
        )):
            raise APIError(
                409, "existing_deal_partner", "This deal has a different partner.", {},
            )
        return existing
    source = (
        db.get(SourceSnapshot, opportunity.source_snapshot_id)
        if opportunity.source_snapshot_id
        else None
    )
    deal = Deal(
        id=uuid.uuid4(),
        workspace_id=workspace_id,
        opportunity_id=opportunity.id,
        manufacturer_company_id=company.id,
        product_id=body.product_id,
        workflow=workflow,
        title=opportunity.title,
        revision=1,
        lifecycle_state="active",
        created_by=identity.user_id,
        recommendation_state="investigate",
        recommendation_summary="Review source documents to identify requirements.",
        recommendation_main_blocker=(
            "Confirm the counterparty's identity and the deal terms."
            if opportunity.source_system == "manual"
            else "Tender conditions and buyer identity are unverified."
        ),
        notice_sha256=source.content_sha256 if source and source.source_system == "ted" else None,
    )
    db.add(deal)
    db.flush()
    if source:
        db.add(
            Evidence(
                id=uuid.uuid4(),
                workspace_id=workspace_id,
                deal_id=deal.id,
                source_snapshot_id=source.id,
                summary=opportunity.title,
                locator="Opportunity source",
            )
        )
    db.add(
        DealParty(
            id=uuid.uuid4(),
            workspace_id=workspace_id,
            deal_id=deal.id,
            company_id=company.id,
            role="manufacturer",
        )
    )
    if counterparty is None and opportunity.buyer_label:
        counterparty = Company(
            id=uuid.uuid4(), workspace_id=workspace_id, legal_name=opportunity.buyer_label,
        )
        db.add(counterparty)
        db.flush()
    if counterparty is not None:
        db.add(
            DealParty(
                id=uuid.uuid4(),
                workspace_id=workspace_id,
                deal_id=deal.id,
                company_id=counterparty.id,
                role=opportunity.counterparty_role or "buyer",
                authority_status="unverified",
            )
        )
    db.add(
        DealEvent(
            id=uuid.uuid4(),
            workspace_id=workspace_id,
            deal_id=deal.id,
            revision=1,
            sequence=1,
            kind="deal.opened",
            actor_id=identity.user_id,
            payload_json={"source": opportunity.source_system},
            occurred_at=utc_now(),
        )
    )
    db.flush()
    return deal


@router.patch("/deals/{deal_id}", response_model=DealDetail)
def edit_case(
    deal_id: uuid.UUID,
    body: DealEdit,
    key: str | None = Header(default=None, alias="Idempotency-Key"),
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
) -> DealDetail:
    return mutations.edit_deal(
        db,
        identity,
        deal_id,
        body.base_revision,
        body.title,
        body.commercial_stage,
        body.status,
        idempotency_key=key,
        settings=settings,
    ).deal


@router.post("/deals/{deal_id}/actions/{action_id}/resolve", response_model=DealDetail)
def resolve_case_action(
    deal_id: uuid.UUID,
    action_id: uuid.UUID,
    body: ActionResolution,
    key: str | None = Header(default=None, alias="Idempotency-Key"),
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> DealDetail:
    return mutations.resolve_action(
        db,
        identity,
        deal_id,
        action_id,
        body.base_revision,
        body.command,
        body.reason,
        idempotency_key=key,
    ).deal


@router.post("/deals/{deal_id}/scenarios/preview", response_model=ScenarioPreview)
def preview_scenario(
    deal_id: uuid.UUID,
    body: ScenarioPreviewRequest,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> ScenarioPreview:
    return mutations.preview(db, identity, deal_id, body)


@router.get("/deals/{deal_id}/documents", response_model=DocumentList)
def list_documents(
    deal_id: uuid.UUID,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> DocumentList:
    _get_deal(db, identity, deal_id)
    rows = db.scalars(
        select(EvidenceDocument)
        .where(
            EvidenceDocument.workspace_id == identity.workspace_id,
            EvidenceDocument.deal_id == deal_id,
        )
        .order_by(EvidenceDocument.created_at.desc(), EvidenceDocument.id)
        .limit(100)
    )
    return DocumentList(
        items=[
            DocumentSummary(
                id=r.id,
                filename=r.filename,
                review_state=r.review_state,
                reference_id=r.reference_id,
                units=r.units,
            )
            for r in rows
        ]
    )


@router.post("/deals/{deal_id}/documents", response_model=UpdatedTwin)
def upload_document(
    deal_id: uuid.UUID,
    file: UploadFile = File(),
    base_revision: int = Form(ge=1),
    key: str | None = Header(default=None, alias="Idempotency-Key"),
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> UpdatedTwin:
    data = file.file.read(MAX_PDF_BYTES + 1)
    if len(data) > MAX_PDF_BYTES:
        raise APIError(413, "pdf_too_large", "Upload a PDF of at most 3 MiB", {})
    return mutations.accept_pdf(
        db,
        identity,
        deal_id,
        base_revision,
        data,
        file.filename or "evidence.pdf",
        idempotency_key=key,
    )


@router.post(
    "/deals/{deal_id}/requirements/{requirement_id}/evaluate-document",
    response_model=DealDetail,
)
def evaluate_requirement_document(
    deal_id: uuid.UUID,
    requirement_id: uuid.UUID,
    file: UploadFile = File(),
    base_revision: int = Form(ge=1),
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    providers: ProviderClient = Depends(get_provider_client),
) -> DealDetail:
    from app.integrations.feishu_documents import apply_report
    from app.services.evidence_investigation import evidence_changed

    data = file.file.read(MAX_PDF_BYTES + 1)
    if len(data) > MAX_PDF_BYTES:
        raise APIError(413, "pdf_too_large", "请选择 3 MB 以内的 PDF 文件。")
    if not data.startswith(b"%PDF-"):
        raise APIError(422, "invalid_pdf", "请选择有效的 PDF 文件。")
    mutations.require_editor(identity)
    deal = _get_deal(db, identity, deal_id)
    if deal.lifecycle_state != "active" or deal.commercial_stage == "lost":
        raise APIError(409, "deal_closed", "此商机当前无法提交文件。")
    mutations.require_revision(deal, base_revision)
    filename = (file.filename or "evidence.pdf").replace("\\", "/").rsplit("/", 1)[-1]
    updated, finding = apply_report(
        db, identity, deal_id, data, filename, providers,
        requirement_id=requirement_id, expected_revision=base_revision,
    )
    evidence_changed(db, identity, updated, finding)
    result = _detail(db, updated, include_activity=False)
    db.commit()
    return result


@router.post("/deals/{deal_id}/feishu-evidence", status_code=202, response_model=FeishuUploadQueued)
def submit_feishu_evidence(
    deal_id: uuid.UUID,
    file: UploadFile = File(),
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
) -> FeishuUploadQueued:
    from app.integrations.feishu import enqueue_web_report

    data = file.file.read(MAX_PDF_BYTES + 1)
    if len(data) > MAX_PDF_BYTES:
        raise APIError(413, "pdf_too_large", "请选择 3 MB 以内的 PDF 文件。")
    if not data.startswith(b"%PDF-"):
        raise APIError(422, "invalid_pdf", "请选择有效的 PDF 文件。")
    job_id = enqueue_web_report(db, settings, identity, deal_id, data, file.filename or "evidence.pdf")
    db.commit()
    return FeishuUploadQueued(job_id=job_id)


@router.get("/deals/{deal_id}/feishu-evidence/{job_id}", response_model=FeishuUploadReceipt)
def feishu_upload_receipt(
    deal_id: uuid.UUID, job_id: uuid.UUID, db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> FeishuUploadReceipt:
    from app.integrations.feishu import WEB_REPORT
    from app.integrations.feishu_models import FeishuInbox

    job = db.scalar(select(FeishuInbox).where(
        FeishuInbox.event_key == job_id, FeishuInbox.workspace_id == identity.workspace_id,
        FeishuInbox.operation == WEB_REPORT,
        FeishuInbox.parameters["deal_id"].as_string() == str(deal_id),
        FeishuInbox.parameters["uploader_id"].as_string() == str(identity.user_id),
    ))
    if job is None:
        raise APIError(404, "not_found", "未找到这份文件的核验记录。")
    parameters = job.parameters
    if parameters.get("result_error"):
        return FeishuUploadReceipt(status="rejected", message=parameters.get("result_message"))
    if revision := parameters.get("result_revision"):
        return FeishuUploadReceipt(status="checked", revision=revision,
                                  finding_status=parameters.get("result_finding"),
                                  message=parameters.get("result_message"))
    if job.finished_at:
        return FeishuUploadReceipt(status="failed", message="核验未完成，请重试或联系管理员。")
    return FeishuUploadReceipt(status="queued")


@router.post("/deals/{deal_id}/documents/{document_id}/review", response_model=UpdatedTwin)
def review_document(
    deal_id: uuid.UUID,
    document_id: uuid.UUID,
    body: DocumentReview,
    key: str | None = Header(default=None, alias="Idempotency-Key"),
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
) -> UpdatedTwin:
    return mutations.review_pdf(
        db,
        identity,
        deal_id,
        document_id,
        body.base_revision,
        body.decision,
        body.reference_id,
        body.units,
        idempotency_key=key,
        review_reason=body.reason,
        settings=settings,
    )


@router.get("/deals/{deal_id}/documents/{document_id}/file", response_class=Response)
def download_document(
    deal_id: uuid.UUID,
    document_id: uuid.UUID,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> Response:
    doc = db.scalar(
        select(EvidenceDocument).where(
            EvidenceDocument.id == document_id,
            EvidenceDocument.deal_id == deal_id,
            EvidenceDocument.workspace_id == identity.workspace_id,
        )
    )
    if doc is None:
        raise APIError(404, "not_found", "Document not found", {})
    data = (
        PrivateStorage(get_settings()).get(doc.storage_key) if doc.storage_key else doc.local_bytes
    )
    return Response(
        data,
        media_type="application/pdf",
        headers={
            "Content-Disposition": "inline; filename*=UTF-8''" + quote(doc.filename, safe=""),
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
        },
    )


@router.post("/deals/{deal_id}/refresh", response_model=UpdatedTwin)
def refresh_deal(
    deal_id: uuid.UUID,
    body: RevisionRequest,
    key: str | None = Header(default=None, alias="Idempotency-Key"),
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    providers: ProviderClient = Depends(get_provider_client),
) -> UpdatedTwin:
    mutations.require_editor(identity)
    case = _get_deal(db, identity, deal_id)
    notice = fetch_notice(db, providers, case)
    return mutations.refresh(
        db, identity, deal_id, body.base_revision, idempotency_key=key, notice=notice
    )


class InvestigationStep(StrictModel):
    action: str
    summary: str
    source: uuid.UUID | None = None
    name: str | None = None
    page: int | None = None
    version: str | None = None
    url: str | None = None


class InvestigationRun(StrictModel):
    id: uuid.UUID
    mode: Literal["fixed", "zhida"]
    goal: str
    status: Literal["queued", "running", "waiting", "succeeded", "needs_review", "cancelled"]
    question: str | None = None
    outcome: str | None = None
    steps: list[InvestigationStep]
    revision: int


class InvestigationList(StrictModel):
    enabled: bool
    items: list[InvestigationRun]


class InvestigationStart(StrictModel):
    requirement_id: uuid.UUID | None = None


class InvestigationReply(StrictModel):
    answer: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


@router.get("/deals/{deal_id}/investigations", response_model=InvestigationList)
def investigations(deal_id: uuid.UUID, db: Session = Depends(get_db),
                   identity: Identity = Depends(get_current_identity)) -> InvestigationList:
    from app.services import evidence_investigation

    deal = _get_deal(db, identity, deal_id)
    return InvestigationList(
        enabled=evidence_investigation.available(db, db.get(Workspace, deal.workspace_id), deal),
        items=[InvestigationRun.model_validate(evidence_investigation.public_run(run))
               for run in evidence_investigation.list_runs(db, deal)],
    )


@router.post("/deals/{deal_id}/investigations", response_model=InvestigationRun, status_code=202)
def start_investigation(deal_id: uuid.UUID, body: InvestigationStart, db: Session = Depends(get_db),
                        identity: Identity = Depends(get_current_identity)) -> InvestigationRun:
    from app.services import evidence_investigation

    deal = _get_deal(db, identity, deal_id)
    run = evidence_investigation.start(db, identity, deal, body.requirement_id)
    if run is None:
        raise APIError(409, "investigation_unavailable", "请选择一项待核验且已审核的实测要求。")
    result = InvestigationRun.model_validate(evidence_investigation.public_run(run))
    db.commit()
    return result


@router.post("/deals/{deal_id}/investigations/{run_id}/reply", response_model=InvestigationRun)
def reply_to_investigation(deal_id: uuid.UUID, run_id: uuid.UUID, body: InvestigationReply,
                           db: Session = Depends(get_db),
                           identity: Identity = Depends(get_current_identity)) -> InvestigationRun:
    from app.services import evidence_investigation

    deal = _get_deal(db, identity, deal_id)
    mutations.require_editor(identity)
    run = evidence_investigation.wake(db, identity, deal, answer=body.answer, run_id=run_id)
    if run is None:
        raise APIError(409, "investigation_not_waiting", "此核查已更新，请刷新后重试。")
    result = InvestigationRun.model_validate(evidence_investigation.public_run(run))
    db.commit()
    return result


class RequirementReviewRequest(RevisionRequest):
    decision: Literal["accept", "reject", "correct", "retire"]
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)] | None = None
    correction: dict[str, str | float | list[str] | None] | None = None


@router.post("/deals/{deal_id}/requirements/{requirement_id}/review", response_model=DealDetail)
def review_buyer_requirement(
    deal_id: uuid.UUID,
    requirement_id: uuid.UUID,
    body: RequirementReviewRequest,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
    providers: ProviderClient = Depends(get_provider_client),
) -> DealDetail:
    from app.services import delivery, evidence_investigation
    from app.services.documents import parse_enquiry_pdf
    from app.services.enquiry_intake import reassess_deal_rules
    from app.services.purchase_scope_revision import SCOPE_RULE
    from app.services.requirement_review import review_requirement

    delivery.lock_workspace(db, identity)
    proposal = db.scalar(select(Requirement).where(
        Requirement.id == requirement_id, Requirement.deal_id == deal_id,
        Requirement.workspace_id == identity.workspace_id,
    ))
    revised_document_id = (
        proposal.clause_evidence_id
        if proposal and body.decision in {"accept", "correct"}
        and (proposal.proposed_replacement_for or proposal.rule_type == SCOPE_RULE)
        else None
    )
    detail = review_requirement(
        db, identity, deal_id, requirement_id, body.base_revision, body.decision,
        body.reason, body.correction,
    )
    deal = _get_deal(db, identity, deal_id)
    if body.decision in {"accept", "correct"} and evidence_investigation.policy(db.get(Workspace, deal.workspace_id)):
        recorded = db.scalar(select(DealEvent).where(
            DealEvent.workspace_id == deal.workspace_id, DealEvent.deal_id == deal.id,
            DealEvent.revision == detail.revision, DealEvent.sequence == 1,
        ))
        if recorded:
            evidence_investigation.start(db, identity, deal, uuid.UUID(recorded.payload_json["requirement_id"]))
    if revised_document_id:
        document = db.scalar(select(EvidenceDocument).where(
            EvidenceDocument.id == revised_document_id,
            EvidenceDocument.deal_id == deal.id, EvidenceDocument.workspace_id == deal.workspace_id,
        ))
        if document:
            data = PrivateStorage(settings).get(document.storage_key) if document.storage_key else document.local_bytes
            reassess_deal_rules(db, deal, providers, parsed=parse_enquiry_pdf(data),
                                evidence=db.get(Evidence, document.id))
            detail = _detail(db, deal)
    label = next(item.label for item in detail.requirements if item.id == requirement_id)
    decision = {"accept": "接受要求", "correct": "修改并接受", "reject": "拒绝提议", "retire": "停用要求"}[body.decision]
    delivery.record_checklist_turn(
        db, identity, deal, delivery.case_view(db, deal), "requirement_reviewed", settings,
        prompt=f"{decision} · {label}", reply=f"已记录买方要求审核结果 · {decision}。",
    )
    db.commit()
    return detail


@router.post("/deals/{deal_id}/requirements/quantity", response_model=UpdatedTwin)
def add_quantity_rule(
    deal_id: uuid.UUID,
    body: QuantityRuleRequest,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> UpdatedTwin:
    return mutations.add_quantity_rule(
        db,
        identity,
        deal_id,
        body.base_revision,
        body.clause_evidence_id,
        body.label,
        body.threshold_units,
        body.scope_note,
        body.applicability,
        body.lot_ref,
    )


@router.get("/jobs/{job_id}", response_model=JobStatus)
def job_status(
    job_id: uuid.UUID,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> JobStatus:
    item = db.scalar(
        select(CaseJob).where(
            CaseJob.id == job_id,
            CaseJob.workspace_id == identity.workspace_id,
        )
    )
    if item is None:
        raise APIError(404, "not_found", "Job not found", {})
    return JobStatus(
        id=item.id,
        status=item.status,
        deal_id=item.deal_id,
        result_revision=item.result_revision,
        document_id=item.related_document_id,
        kind=item.kind,
    )
