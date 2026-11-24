from __future__ import annotations

from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from typing import Annotated, Any, Literal
from uuid import UUID, uuid4

import httpx
from fastapi import APIRouter, Depends
from pydantic import Field, StringConstraints
from sqlalchemy import case, select
from sqlalchemy.orm import Session

from app.api.routes import ERROR_RESPONSES, _get_deal, _provenance, _utc
from app.api.schemas import EvidenceDetail, OpportunitySummary, StrictModel
from app.auth import DEMO_WORKSPACE_ID, Identity, get_current_identity
from app.config import Settings, get_settings
from app.db.models import (
    Company,
    Deal,
    DealEvent,
    DealParty,
    Evidence,
    Finding,
    FindingEvidence,
    Opportunity,
    SourceSnapshot,
    Workspace,
    utc_now,
)
from app.db.session import get_db
from app.db.workflows import EvidenceDocument
from app.errors import APIError
from app.integrations.providers import (
    ProviderClient,
    ProviderItem,
    ProviderName,
    ProviderResult,
    ProviderStatus,
    TedNotice,
)
from app.integrations.zhida import (
    AnalysisEvidence,
    AnalysisMode,
    PdfProposalResult,
    ResearchAnalysis,
    extract_pdf_proposal,
    synthesize,
)

router = APIRouter(prefix="/api/v1", tags=["live sources"])
QueryText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=250)]
ResearchProvider = Literal["gleif", "zhihu", "zhihu_global", "zhihu_rag", "eping"]


class DiscoverSearchRequest(StrictModel):
    query: QueryText
    limit: int = Field(default=8, ge=1, le=25)


class DiscoveredOpportunity(OpportunitySummary):
    source_url: str | None
    published_at: datetime | None
    retrieved_at: datetime
    provenance: Literal["live"]
    deadline_date: date | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class DiscoverSearchResponse(StrictModel):
    status: ProviderStatus
    message: str
    items: list[DiscoveredOpportunity] = Field(default_factory=list)


class ScreenRequest(StrictModel):
    query: QueryText | None = None
    limit: int = Field(default=5, ge=1, le=10)
    base_revision: int | None = Field(default=None, ge=1)


class ResearchRequest(ScreenRequest):
    providers: list[ResearchProvider] = Field(
        default_factory=lambda: ["gleif", "zhihu"], min_length=1, max_length=5
    )
    synthesize: bool = False
    analysis_mode: AnalysisMode = "fast"


class ResearchEvidence(EvidenceDetail):
    title: str
    metadata: dict[str, Any] = Field(default_factory=dict)


class ProviderSection(StrictModel):
    provider: ProviderName
    status: ProviderStatus
    message: str
    retrieved_at: datetime
    evidence: list[ResearchEvidence] = Field(default_factory=list)


class DealResearchResponse(StrictModel):
    deal_id: UUID
    revision: int
    providers: list[ProviderSection]
    analysis: ResearchAnalysis | None = None


class DocumentProposalRequest(StrictModel):
    base_revision: int = Field(ge=1)
    share_excerpt: Literal[True]


class DocumentProposalResponse(PdfProposalResult):
    document_id: UUID
    evidence_id: UUID
    page_index: int | None


def get_provider_client(settings: Settings = Depends(get_settings)) -> Iterator[ProviderClient]:
    with httpx.Client(
        timeout=settings.provider_timeout_seconds,
        follow_redirects=False,
        headers={"User-Agent": "LivingDealTwin/0.1", "Accept": "application/json"},
    ) as client:
        yield ProviderClient(client, settings)


def _require_editor(identity: Identity) -> None:
    if identity.role not in {"owner", "editor"}:
        raise APIError(403, "read_only", "An editor is required to save source evidence", {})


def _snapshot(
    db: Session, workspace_id: UUID, item: ProviderItem, result: ProviderResult
) -> SourceSnapshot:
    snapshot = SourceSnapshot(
        id=uuid4(),
        workspace_id=workspace_id,
        source_system=result.provider,
        external_id=item.external_id,
        source_url=item.source_url,
        retrieved_at=result.retrieved_at,
        published_at=item.published_at,
        content_sha256=item.content_sha256,
        provenance="provided" if (item.metadata or {}).get("curated_reference") else "live",
    )
    db.add(snapshot)
    db.flush()
    return snapshot


def _discovered(
    db: Session, workspace_id: UUID, result: ProviderResult[TedNotice]
) -> list[DiscoveredOpportunity]:
    # The workspace row serializes inserts for the same publication number.
    db.scalar(select(Workspace.id).where(Workspace.id == workspace_id).with_for_update())
    external_ids = {item.external_id for item in result.items}
    rows = db.execute(
        select(Opportunity, SourceSnapshot)
        .outerjoin(
            SourceSnapshot,
            (SourceSnapshot.id == Opportunity.source_snapshot_id)
            & (SourceSnapshot.workspace_id == Opportunity.workspace_id),
        )
        .where(
            Opportunity.workspace_id == workspace_id,
            Opportunity.source_system == "ted",
            Opportunity.external_id.in_(external_ids),
        )
    )
    saved = {opportunity.external_id: (opportunity, snapshot) for opportunity, snapshot in rows}
    items = []
    notices = {notice.external_id: notice for notice in result.items}
    for notice in notices.values():
        opportunity, snapshot = saved.get(notice.external_id, (None, None))
        current_projection = (
            snapshot is not None
            and snapshot.provenance == "live"
            and snapshot.content_sha256 != notice.content_sha256
            and _utc(snapshot.retrieved_at) > result.retrieved_at
        )
        if not current_projection and (
            snapshot is None
            or snapshot.provenance != "live"
            or snapshot.content_sha256 != notice.content_sha256
        ):
            snapshot = _snapshot(db, workspace_id, notice, result)
        if opportunity is None:
            opportunity = Opportunity(
                id=uuid4(),
                workspace_id=workspace_id,
                source_system="ted",
                external_id=notice.external_id,
            )
            db.add(opportunity)
        if not current_projection:
            opportunity.source_snapshot_id = snapshot.id
            opportunity.title = notice.title
            opportunity.buyer_label = notice.buyer_label
            opportunity.market = notice.market
            opportunity.deadline_at = notice.deadline_at
            opportunity.status = _notice_status(notice, result.retrieved_at)
        items.append(
            DiscoveredOpportunity(
                id=opportunity.id,
                source_system="ted",
                external_id=notice.external_id,
                title=opportunity.title,
                buyer_label=opportunity.buyer_label,
                market=opportunity.market,
                deadline_at=_utc(opportunity.deadline_at) if opportunity.deadline_at else None,
                deadline_date=None if current_projection else notice.deadline_date,
                status=opportunity.status,
                source_url=snapshot.source_url,
                published_at=_utc(snapshot.published_at) if snapshot.published_at else None,
                retrieved_at=_utc(snapshot.retrieved_at),
                provenance="live",
                metadata={} if current_projection else notice.metadata or {},
            )
        )
    db.commit()
    return items


def _notice_status(notice: TedNotice, now: datetime) -> str:
    if notice.deadline_at is not None:
        return "open" if notice.deadline_at > now else "closed"
    if notice.deadline_date is not None and notice.deadline_date < now.date():
        return "closed"
    return "published"


@router.post(
    "/discover/search",
    response_model=DiscoverSearchResponse,
    responses=ERROR_RESPONSES,
)
def search_discover(
    body: DiscoverSearchRequest,
    identity: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    providers: ProviderClient = Depends(get_provider_client),
) -> DiscoverSearchResponse:
    _require_editor(identity)
    db.rollback()
    result = providers.ted(body.query, body.limit)
    items = _discovered(db, identity.workspace_id, result) if result.items else []
    return DiscoverSearchResponse(status=result.status, message=result.message, items=items)


def _counterparty(db: Session, deal: Deal) -> tuple[str | None, str | None]:
    row = db.execute(
        select(Company.legal_name, Company.jurisdiction)
        .join(
            DealParty,
            (Company.workspace_id == DealParty.workspace_id) & (Company.id == DealParty.company_id),
        )
        .where(
            DealParty.deal_id == deal.id,
            DealParty.workspace_id == deal.workspace_id,
            DealParty.role != "manufacturer",
        )
        .order_by(
            case((DealParty.role == "buyer", 0), (DealParty.role == "counterparty", 1), else_=2),
            DealParty.id,
        )
        .limit(1)
    ).first()
    return (row.legal_name, row.jurisdiction) if row else (None, None)


def _starting_deal(
    db: Session, identity: Identity, deal_id: UUID, requested_revision: int | None
) -> Deal:
    _require_editor(identity)
    deal = _get_deal(db, identity, deal_id)
    _check_case(deal, requested_revision)
    return deal


def _check_case(deal: Deal, expected_revision: int | None) -> None:
    if deal.lifecycle_state != "active":
        raise APIError(409, "archived_case", "This case is archived", {})
    if expected_revision is not None and deal.revision != expected_revision:
        raise APIError(
            409,
            "stale_revision",
            "Refresh to see the latest case before retrying",
            {"current_revision": deal.revision},
        )


def _research_results(
    provider_client: ProviderClient,
    identity: Identity,
    body: ResearchRequest,
    title: str,
    counterparty: str | None,
) -> list[ProviderResult[ProviderItem]]:
    def run(provider: ResearchProvider) -> ProviderResult[ProviderItem]:
        search = body.query or title
        limit = body.limit
        if provider == "gleif":
            target = body.query or counterparty
            if not target:
                return provider_client.unconfigured(provider, "Supply a company name or LEI.")
            return provider_client.gleif(target, limit)
        if provider == "eping":
            return provider_client.eping(search, limit)
        if provider == "zhihu_rag":
            settings = provider_client.settings
            configured_workspace = settings.zhihu_knowledge_base_workspace_id
            if configured_workspace is None and settings.local_fixture_access:
                configured_workspace = DEMO_WORKSPACE_ID
            if identity.workspace_id != configured_workspace:
                return provider_client.unconfigured(
                    provider, "This workspace has no assigned Zhihu knowledge base."
                )
            return provider_client.zhihu_rag(search, limit)
        return provider_client.zhihu(search, limit, global_search=provider == "zhihu_global")

    selected = list(dict.fromkeys(body.providers))
    with ThreadPoolExecutor(max_workers=len(selected)) as executor:
        return list(executor.map(run, selected))


def _research_evidence(
    db: Session, deal: Deal, item: ProviderItem, result: ProviderResult
) -> tuple[ResearchEvidence, bool]:
    existing = db.execute(
        select(Evidence, SourceSnapshot)
        .join(
            SourceSnapshot,
            (Evidence.source_snapshot_id == SourceSnapshot.id)
            & (Evidence.workspace_id == SourceSnapshot.workspace_id),
        )
        .where(
            Evidence.workspace_id == deal.workspace_id,
            Evidence.deal_id == deal.id,
            SourceSnapshot.source_system == result.provider,
            SourceSnapshot.external_id == item.external_id,
            SourceSnapshot.content_sha256 == item.content_sha256,
            SourceSnapshot.provenance == (
                "provided" if (item.metadata or {}).get("curated_reference") else "live"
            ),
        )
        .order_by(Evidence.id)
        .limit(1)
    ).first()
    if existing:
        evidence, snapshot = existing
    else:
        snapshot = _snapshot(db, deal.workspace_id, item, result)
        evidence = Evidence(
            id=uuid4(),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            source_snapshot_id=snapshot.id,
            quote=item.quote,
            summary=item.summary,
            locator=item.locator,
        )
        db.add(evidence)
        db.flush()
    return ResearchEvidence(
        id=evidence.id,
        title=item.title,
        quote=evidence.quote,
        summary=evidence.summary,
        locator=evidence.locator,
        provenance=_provenance(snapshot),
        source_url=snapshot.source_url,
        metadata=item.metadata or {},
    ), existing is None


def _record_screening(
    db: Session, deal: Deal, result: ProviderSection, subject: str, jurisdiction: str | None
) -> bool:
    if result.status not in {"ok", "no_results"}:
        return False
    caption = subject if jurisdiction is None else f"{subject} ({jurisdiction})"
    explanation = f"Screened entity: {caption}. {result.message}"
    old = db.scalar(
        select(Finding).where(
            Finding.workspace_id == deal.workspace_id,
            Finding.deal_id == deal.id,
            Finding.check_key == "screening_availability",
            Finding.is_current.is_(True),
        )
    )
    if old and old.explanation == explanation:
        old_ids = set(
            db.scalars(
                select(FindingEvidence.evidence_id).where(
                    FindingEvidence.workspace_id == deal.workspace_id,
                    FindingEvidence.deal_id == deal.id,
                    FindingEvidence.finding_id == old.id,
                )
            )
        )
        if old_ids == {evidence.id for evidence in result.evidence}:
            return False
    if old:
        old.is_current = False
        db.flush()
    finding = Finding(
        id=uuid4(),
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        kind="screening",
        check_key="screening_availability",
        status="unresolved",
        explanation=explanation,
        evaluated_at=result.retrieved_at,
        created_revision=deal.revision + 1,
        is_current=True,
    )
    db.add(finding)
    db.flush()
    db.add_all(
        FindingEvidence(
            id=uuid4(),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            finding_id=finding.id,
            evidence_id=evidence_id,
            relation="context",
        )
        for evidence_id in {evidence.id for evidence in result.evidence}
    )
    return True


def _persist_results(
    db: Session,
    identity: Identity,
    deal_id: UUID,
    revision: int,
    results: list[ProviderResult[ProviderItem]],
    *,
    screening_subject: tuple[str, str | None] | None = None,
) -> DealResearchResponse:
    deal = db.scalar(
        select(Deal)
        .where(Deal.id == deal_id, Deal.workspace_id == identity.workspace_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if deal is None:
        raise APIError(404, "not_found", "Deal not found", {})
    _check_case(deal, revision)
    sections = []
    new_evidence = []
    for result in results:
        evidence_items = []
        for item in result.items:
            evidence, created = _research_evidence(db, deal, item, result)
            evidence_items.append(evidence)
            if created:
                new_evidence.append(str(evidence.id))
        sections.append(
            ProviderSection(
                provider=result.provider,
                message=result.message,
                status=result.status,
                retrieved_at=result.retrieved_at,
                evidence=evidence_items,
            )
        )
    screening_changed = bool(
        screening_subject and _record_screening(db, deal, sections[0], *screening_subject)
    )
    if new_evidence or screening_changed:
        deal.revision += 1
        deal.updated_at = utc_now()
        is_screening = sections[0].provider == "opensanctions"
        db.add(
            DealEvent(
                id=uuid4(),
                workspace_id=deal.workspace_id,
                deal_id=deal.id,
                revision=deal.revision,
                sequence=1,
                kind="screening.checked" if is_screening else "research.evidence_added",
                actor_id=identity.user_id,
                occurred_at=deal.updated_at,
                payload_json={
                    "evidence_ids": new_evidence,
                    "sources": {section.provider: section.status for section in sections},
                },
            )
        )
    response = DealResearchResponse(deal_id=deal.id, revision=deal.revision, providers=sections)
    db.commit()
    return response


@router.post(
    "/deals/{deal_id}/research",
    response_model=DealResearchResponse,
    responses=ERROR_RESPONSES,
)
def research_deal(
    deal_id: UUID,
    body: ResearchRequest,
    identity: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    providers: ProviderClient = Depends(get_provider_client),
) -> DealResearchResponse:
    deal = _starting_deal(db, identity, deal_id, body.base_revision)
    title, revision = deal.title[:250], deal.revision
    counterparty, _ = _counterparty(db, deal)
    db.rollback()
    results = _research_results(providers, identity, body, title, counterparty)
    response = _persist_results(db, identity, deal_id, revision, results)
    if body.synthesize:
        eligible = {"gleif", "zhihu", "zhihu_global"}
        if body.analysis_mode != "agent":
            eligible.add("zhihu_rag")
        evidence = {
            item.id: AnalysisEvidence(item.id, item.title, item.quote or item.summary)
            for section in response.providers
            if section.provider in eligible
            for item in section.evidence
            if item.quote or item.summary
        }
        response.analysis = synthesize(
            providers, body.query or title, list(evidence.values()), mode=body.analysis_mode
        )
    return response


@router.post(
    "/deals/{deal_id}/screen",
    response_model=DealResearchResponse,
    responses=ERROR_RESPONSES,
)
def screen_deal(
    deal_id: UUID,
    body: ScreenRequest,
    identity: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    providers: ProviderClient = Depends(get_provider_client),
) -> DealResearchResponse:
    deal = _starting_deal(db, identity, deal_id, body.base_revision)
    counterparty, jurisdiction = _counterparty(db, deal)
    revision = deal.revision
    db.rollback()
    if body.query is not None and body.query.casefold() != (counterparty or "").casefold():
        subject = None
        result = providers.opensanctions(body.query, body.limit)
    elif counterparty:
        subject = (counterparty, jurisdiction)
        result = providers.opensanctions(counterparty, body.limit, jurisdiction)
    else:
        subject = None
        result = providers.unconfigured("opensanctions", "Supply a company name to screen.")
    return _persist_results(db, identity, deal_id, revision, [result], screening_subject=subject)


@router.post(
    "/deals/{deal_id}/documents/{document_id}/proposal",
    response_model=DocumentProposalResponse,
    responses=ERROR_RESPONSES,
)
def propose_document_fields(
    deal_id: UUID,
    document_id: UUID,
    body: DocumentProposalRequest,
    identity: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    providers: ProviderClient = Depends(get_provider_client),
) -> DocumentProposalResponse:
    deal = _starting_deal(db, identity, deal_id, body.base_revision)
    evidence = db.scalar(
        select(Evidence)
        .join(
            EvidenceDocument,
            (EvidenceDocument.workspace_id == Evidence.workspace_id)
            & (EvidenceDocument.deal_id == Evidence.deal_id)
            & (EvidenceDocument.id == Evidence.id),
        )
        .where(
            Evidence.workspace_id == deal.workspace_id,
            Evidence.deal_id == deal.id,
            Evidence.id == document_id,
        )
    )
    if evidence is None:
        raise APIError(404, "not_found", "Document not found", {})
    excerpt, page_index = evidence.quote, evidence.page_index
    db.rollback()
    result = extract_pdf_proposal(providers, excerpt if page_index is not None else None)
    return DocumentProposalResponse(
        document_id=document_id,
        evidence_id=document_id,
        page_index=page_index,
        **result.model_dump(),
    )
