"""Read-only compliance library search and filter endpoints."""

from __future__ import annotations

import json
import uuid
from collections import defaultdict
from dataclasses import dataclass
from typing import Any, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Query
from pydantic import Field
from sqlalchemy import and_, exists, func, not_, or_, select, union_all
from sqlalchemy.orm import Session

from app.api.schemas import StrictModel
from app.auth import Identity, get_current_identity
from app.db.models import (
    Company,
    ComplianceLibrary,
    Deal,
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
from app.integrations.due_diligence import MARKETS, market_key, market_label
from app.integrations.import_clearance import EU
from app.integrations.providers import API_RESPONSE_LOCATOR
from app.services.compliance_selections import saved_reference_ids

router = APIRouter(prefix="/api/v1/compliance/library", tags=["compliance library"])

ComplianceScope = Literal["deals", "all"]
ComplianceKind = Literal["requirements", "documents"]
DocumentType = Literal["uploaded_pdf", "external_reference", "source_excerpt"]
ReviewStatus = Literal["pending", "accepted", "rejected"]
Industry = Literal["machinery", "electrical", "textiles"]


class ComplianceOption(StrictModel):
    id: str
    label: str


class ComplianceSource(StrictModel):
    id: str
    label: str
    url: str | None = None
    quote: str | None = None
    page_index: int | None = None
    document_id: str | None = None


class ComplianceLibraryItem(StrictModel):
    id: str
    kind: Literal["requirement", "document", "reference"]
    title: str
    description: str
    status: str | None = None
    review_status: ReviewStatus | None = None
    country: str | None = None
    document_type: DocumentType | None = None
    twin: ComplianceOption | None = None
    product: ComplianceOption | None = None
    companies: list[ComplianceOption] = Field(default_factory=list)
    sources: list[ComplianceSource] = Field(default_factory=list)
    reference: dict[str, Any] | None = None
    finding_key: str | None = None
    in_workspace: bool = True


class ComplianceSearchResponse(StrictModel):
    items: list[ComplianceLibraryItem]
    total: int = Field(ge=0)
    page: int = Field(ge=1)
    page_size: int = Field(ge=1, le=50)


class ComplianceFiltersResponse(StrictModel):
    companies: list[ComplianceOption]
    products: list[ComplianceOption]
    twins: list[ComplianceOption]
    countries: list[ComplianceOption]


_COMPLIANCE_KINDS = {
    "buyer_import_clearance",
    "market_import_clearance",
    "supplier_compliance_evidence",
    "market_compliance_review",
    "compliance",
    "certificate",
    "certification",
}
_COMPLIANCE_CHECK_KEYS = {
    "market_product_compliance",
    "buyer_import_clearance",
    "market_import_clearance",
}
_NON_COMPLIANCE_KINDS = {
    "context",
    "screening",
    "screening.checked",
    "research.evidence_added",
}
_NON_COMPLIANCE_CHECK_KEYS = {"market_import", "market_export"}

# The existing market normalizer accepts common names and two-letter codes but
# not alpha-3 ISO values. Deal data already contains DEU, so keep these aliases
# local to this read-only projection rather than changing unrelated integrations.
_MARKET_ALIASES = {
    "AUS": "AU",
    "CAN": "CA",
    "CHN": "CN",
    "DEU": "DE",
    "GBR": "GB",
    "HKG": "HK",
    "MAC": "MO",
    "MYS": "MY",
    "SGP": "SG",
    "USA": "US",
}


@dataclass(frozen=True)
class _SourceRow:
    finding_id: uuid.UUID
    evidence_id: uuid.UUID
    summary: str | None
    quote: str | None
    page_index: int | None
    locator: str | None
    snapshot_id: uuid.UUID
    source_system: str
    source_url: str | None
    provenance: str
    document_id: uuid.UUID | None
    document_filename: str | None
    review_state: str | None


@dataclass(frozen=True)
class _DealContext:
    finding: Finding
    requirement: Requirement | None
    deal: Deal
    opportunity: Opportunity | None
    product: Product | None


def _country_key(value: str | None) -> str | None:
    if value is None:
        return None
    text = value.strip()
    if not text:
        return None
    key = market_key(_MARKET_ALIASES.get(text.upper(), text))
    return key.upper() if len(key) == 2 and key.isalpha() else key


def _country_values(value: str | None) -> set[str]:
    """Return raw values that can represent a normalized country in SQL."""
    key = _country_key(value)
    if key is None:
        return set()
    values = {key.casefold(), str(value).strip().casefold()}
    for code, names in MARKETS.items():
        if _country_key(code) == key:
            values.add(code.casefold())
            values.update(name.casefold() for name in names)
    for alias, code in _MARKET_ALIASES.items():
        if _country_key(code) == key:
            values.add(alias.casefold())
    if key in EU:
        values.update({"eu", "european union", "欧盟"})
    return values


def _finding_is_compliance() -> Any:
    check_key = func.lower(Finding.check_key)
    explicit = or_(
        Finding.kind.in_(_COMPLIANCE_KINDS),
        Finding.check_key.in_(_COMPLIANCE_CHECK_KEYS),
        check_key.like("%compliance%"),
        check_key.like("%certif%"),
    )
    excluded = or_(
        Finding.kind.in_(_NON_COMPLIANCE_KINDS),
        Finding.check_key.in_(_NON_COMPLIANCE_CHECK_KEYS),
    )
    return and_(explicit, not_(excluded))


def _deal_scope(
    workspace_id: uuid.UUID,
    *,
    company_id: uuid.UUID | None,
    product_id: uuid.UUID | None,
    twin_id: uuid.UUID | None,
    country: str | None,
) -> tuple[Any, Any, Any, Any, Any]:
    finding = Finding
    deal = Deal
    requirement = Requirement
    opportunity = Opportunity
    clauses: list[Any] = [
        finding.workspace_id == workspace_id,
        finding.is_current.is_(True),
        deal.workspace_id == workspace_id,
        _finding_is_compliance(),
    ]
    if company_id is not None:
        party = exists(
            select(DealParty.id).where(
                DealParty.workspace_id == workspace_id,
                DealParty.deal_id == deal.id,
                DealParty.company_id == company_id,
            )
        )
        clauses.append(or_(deal.manufacturer_company_id == company_id, party))
    if product_id is not None:
        clauses.append(deal.product_id == product_id)
    if twin_id is not None:
        clauses.append(deal.id == twin_id)
    if country is not None:
        values = _country_values(country)
        requirement_country = func.lower(func.nullif(func.trim(requirement.jurisdiction), ""))
        clauses.append(
            or_(
                and_(requirement_country.is_not(None), requirement_country.in_(values)),
                and_(requirement_country.is_(None), func.lower(opportunity.market).in_(values)),
            )
        )
    return finding, deal, requirement, opportunity, and_(*clauses)


def _base_requirement_query(
    workspace_id: uuid.UUID,
    *,
    q: str | None,
    company_id: uuid.UUID | None,
    product_id: uuid.UUID | None,
    twin_id: uuid.UUID | None,
    country: str | None,
    document_type: DocumentType | None,
    review_status: ReviewStatus | None,
) -> Any:
    finding, deal, requirement, opportunity, scope = _deal_scope(
        workspace_id,
        company_id=company_id,
        product_id=product_id,
        twin_id=twin_id,
        country=country,
    )
    query = (
        select(
            finding.id.label("item_id"),
            func.lower(func.coalesce(requirement.label, finding.check_key)).label("sort_text"),
        )
        .select_from(finding)
        .join(
            deal,
            and_(deal.id == finding.deal_id, deal.workspace_id == finding.workspace_id),
        )
        .outerjoin(
            requirement,
            and_(
                requirement.id == finding.requirement_id,
                requirement.workspace_id == finding.workspace_id,
                requirement.deal_id == finding.deal_id,
            ),
        )
        .outerjoin(
            opportunity,
            and_(
                opportunity.id == deal.opportunity_id,
                opportunity.workspace_id == deal.workspace_id,
            ),
        )
        .outerjoin(
            Product,
            and_(Product.id == deal.product_id, Product.workspace_id == deal.workspace_id),
        )
        .where(scope)
    )
    if q:
        needle = f"%{q}%"
        source_q = _finding_source_exists(
            workspace_id,
            q=q,
            finding=finding,
            requirement=requirement,
        )
        query = query.where(
            or_(
                requirement.label.ilike(needle),
                requirement.rule_type.ilike(needle),
                finding.check_key.ilike(needle),
                finding.explanation.ilike(needle),
                deal.title.ilike(needle),
                Product.name.ilike(needle),
                Product.sku.ilike(needle),
                _deal_company_matches(workspace_id, deal, needle),
                source_q,
            )
        )
    if document_type is not None or review_status is not None:
        query = query.where(
            _finding_source_exists(
                workspace_id,
                document_type=document_type,
                review_status=review_status,
                finding=finding,
                requirement=requirement,
            )
        )
    return query


def _finding_source_exists(
    workspace_id: uuid.UUID,
    *,
    finding: Any,
    requirement: Any,
    q: str | None = None,
    document_type: DocumentType | None = None,
    review_status: ReviewStatus | None = None,
) -> Any:
    direct = select(FindingEvidence.evidence_id).where(
        FindingEvidence.workspace_id == workspace_id,
        FindingEvidence.deal_id == finding.deal_id,
        FindingEvidence.finding_id == finding.id,
    )
    source_query = (
        select(Evidence.id)
        .select_from(Evidence)
        .join(
            SourceSnapshot,
            and_(
                SourceSnapshot.id == Evidence.source_snapshot_id,
                SourceSnapshot.workspace_id == Evidence.workspace_id,
            ),
        )
        .outerjoin(
            EvidenceDocument,
            and_(
                EvidenceDocument.id == Evidence.id,
                EvidenceDocument.workspace_id == Evidence.workspace_id,
                EvidenceDocument.deal_id == Evidence.deal_id,
            ),
        )
        .where(
            Evidence.workspace_id == workspace_id,
            Evidence.deal_id == finding.deal_id,
            or_(Evidence.id.in_(direct), Evidence.id == requirement.clause_evidence_id),
            or_(Evidence.locator.is_(None), Evidence.locator != API_RESPONSE_LOCATOR),
        )
    )
    if document_type is not None:
        source_type = _source_type_sql(document_type)
        if source_type is not None:
            source_query = source_query.where(source_type)
    if review_status is not None:
        source_query = source_query.where(EvidenceDocument.review_state == review_status)
    if q:
        needle = f"%{q}%"
        source_query = source_query.where(
            or_(
                Evidence.summary.ilike(needle),
                Evidence.quote.ilike(needle),
                Evidence.locator.ilike(needle),
                SourceSnapshot.source_system.ilike(needle),
                SourceSnapshot.external_id.ilike(needle),
                SourceSnapshot.source_url.ilike(needle),
                EvidenceDocument.filename.ilike(needle),
            )
        )
    return exists(source_query)


def _source_type_sql(document_type: DocumentType | None) -> Any | None:
    if document_type is None:
        return None
    is_pdf = EvidenceDocument.id.is_not(None)
    source_url = func.coalesce(SourceSnapshot.source_url, "")
    is_external = and_(
        EvidenceDocument.id.is_(None),
        or_(source_url.ilike("http://%"), source_url.ilike("https://%")),
    )
    if document_type == "uploaded_pdf":
        return is_pdf
    if document_type == "external_reference":
        return is_external
    return and_(EvidenceDocument.id.is_(None), not_(is_external))


def _deal_company_matches(workspace_id: uuid.UUID, deal: Any, needle: str) -> Any:
    manufacturer = exists(
        select(Company.id).where(
            Company.workspace_id == workspace_id,
            Company.id == deal.manufacturer_company_id,
            Company.legal_name.ilike(needle),
        )
    )
    party = exists(
        select(Company.id)
        .select_from(DealParty)
        .join(
            Company,
            and_(
                Company.id == DealParty.company_id, Company.workspace_id == DealParty.workspace_id
            ),
        )
        .where(
            DealParty.workspace_id == workspace_id,
            DealParty.deal_id == deal.id,
            Company.legal_name.ilike(needle),
        )
    )
    return or_(manufacturer, party)


def _base_document_query(
    workspace_id: uuid.UUID,
    *,
    q: str | None,
    company_id: uuid.UUID | None,
    product_id: uuid.UUID | None,
    twin_id: uuid.UUID | None,
    country: str | None,
    document_type: DocumentType | None,
    review_status: ReviewStatus | None,
) -> Any:
    finding, deal, requirement, opportunity, scope = _deal_scope(
        workspace_id,
        company_id=company_id,
        product_id=product_id,
        twin_id=twin_id,
        country=country,
    )
    query = (
        select(
            Evidence.id.label("item_id"),
            func.lower(
                func.coalesce(
                    EvidenceDocument.filename, Evidence.summary, SourceSnapshot.source_system
                )
            ).label("sort_text"),
        )
        .select_from(Evidence)
        .join(
            SourceSnapshot,
            and_(
                SourceSnapshot.id == Evidence.source_snapshot_id,
                SourceSnapshot.workspace_id == Evidence.workspace_id,
            ),
        )
        .outerjoin(
            EvidenceDocument,
            and_(
                EvidenceDocument.id == Evidence.id,
                EvidenceDocument.workspace_id == Evidence.workspace_id,
                EvidenceDocument.deal_id == Evidence.deal_id,
            ),
        )
        .join(
            finding,
            and_(
                finding.workspace_id == Evidence.workspace_id,
                finding.deal_id == Evidence.deal_id,
            ),
        )
        .join(
            deal,
            and_(deal.id == finding.deal_id, deal.workspace_id == finding.workspace_id),
        )
        .outerjoin(
            requirement,
            and_(
                requirement.id == finding.requirement_id,
                requirement.workspace_id == finding.workspace_id,
                requirement.deal_id == finding.deal_id,
            ),
        )
        .outerjoin(
            opportunity,
            and_(
                opportunity.id == deal.opportunity_id,
                opportunity.workspace_id == deal.workspace_id,
            ),
        )
        .outerjoin(
            Product,
            and_(Product.id == deal.product_id, Product.workspace_id == deal.workspace_id),
        )
        .outerjoin(
            FindingEvidence,
            and_(
                FindingEvidence.workspace_id == Evidence.workspace_id,
                FindingEvidence.deal_id == Evidence.deal_id,
                FindingEvidence.finding_id == finding.id,
            ),
        )
        .where(
            Evidence.workspace_id == workspace_id,
            finding.is_current.is_(True),
            _finding_is_compliance(),
            scope,
            or_(
                FindingEvidence.evidence_id == Evidence.id,
                requirement.clause_evidence_id == Evidence.id,
            ),
            or_(Evidence.locator.is_(None), Evidence.locator != API_RESPONSE_LOCATOR),
        )
        .group_by(
            Evidence.id,
            EvidenceDocument.filename,
            Evidence.summary,
            SourceSnapshot.source_system,
        )
    )
    if q:
        needle = f"%{q}%"
        query = query.where(
            or_(
                Evidence.summary.ilike(needle),
                Evidence.quote.ilike(needle),
                Evidence.locator.ilike(needle),
                SourceSnapshot.source_system.ilike(needle),
                SourceSnapshot.external_id.ilike(needle),
                SourceSnapshot.source_url.ilike(needle),
                EvidenceDocument.filename.ilike(needle),
                finding.check_key.ilike(needle),
                finding.explanation.ilike(needle),
                requirement.label.ilike(needle),
                deal.title.ilike(needle),
                Product.name.ilike(needle),
                Product.sku.ilike(needle),
                _deal_company_matches(workspace_id, deal, needle),
            )
        )
    if document_type is not None:
        source_type = _source_type_sql(document_type)
        if source_type is not None:
            query = query.where(source_type)
    if review_status is not None:
        query = query.where(EvidenceDocument.review_state == review_status)
    return query


def _count_candidates(db: Session, query: Any) -> int:
    return int(db.scalar(select(func.count()).select_from(query.order_by(None).subquery())) or 0)


def _page_candidate_ids(db: Session, query: Any, offset: int, limit: int) -> list[uuid.UUID]:
    if limit <= 0:
        return []
    candidates = query.order_by(None).subquery()
    page_query = (
        select(candidates.c.item_id)
        .order_by(candidates.c.sort_text, candidates.c.item_id)
        .offset(offset)
        .limit(limit)
    )
    return list(db.scalars(page_query))


def _source_rows(
    db: Session,
    workspace_id: uuid.UUID,
    *,
    finding_ids: list[uuid.UUID] | None = None,
    evidence_ids: list[uuid.UUID] | None = None,
) -> list[_SourceRow]:
    direct = (
        select(
            FindingEvidence.finding_id.label("finding_id"),
            Evidence.id.label("evidence_id"),
            Evidence.summary,
            Evidence.quote,
            Evidence.page_index,
            Evidence.locator,
            SourceSnapshot.id.label("snapshot_id"),
            SourceSnapshot.source_system,
            SourceSnapshot.source_url,
            SourceSnapshot.provenance,
            EvidenceDocument.id.label("document_id"),
            EvidenceDocument.filename.label("document_filename"),
            EvidenceDocument.review_state,
        )
        .select_from(FindingEvidence)
        .join(
            Evidence,
            and_(
                Evidence.id == FindingEvidence.evidence_id,
                Evidence.workspace_id == FindingEvidence.workspace_id,
                Evidence.deal_id == FindingEvidence.deal_id,
            ),
        )
        .join(
            SourceSnapshot,
            and_(
                SourceSnapshot.id == Evidence.source_snapshot_id,
                SourceSnapshot.workspace_id == Evidence.workspace_id,
            ),
        )
        .outerjoin(
            EvidenceDocument,
            and_(
                EvidenceDocument.id == Evidence.id,
                EvidenceDocument.workspace_id == Evidence.workspace_id,
                EvidenceDocument.deal_id == Evidence.deal_id,
            ),
        )
        .where(
            FindingEvidence.workspace_id == workspace_id,
            or_(Evidence.locator.is_(None), Evidence.locator != API_RESPONSE_LOCATOR),
        )
    )
    clause = (
        select(
            Finding.id.label("finding_id"),
            Evidence.id.label("evidence_id"),
            Evidence.summary,
            Evidence.quote,
            Evidence.page_index,
            Evidence.locator,
            SourceSnapshot.id.label("snapshot_id"),
            SourceSnapshot.source_system,
            SourceSnapshot.source_url,
            SourceSnapshot.provenance,
            EvidenceDocument.id.label("document_id"),
            EvidenceDocument.filename.label("document_filename"),
            EvidenceDocument.review_state,
        )
        .select_from(Finding)
        .join(
            Requirement,
            and_(
                Requirement.id == Finding.requirement_id,
                Requirement.workspace_id == Finding.workspace_id,
                Requirement.deal_id == Finding.deal_id,
            ),
        )
        .join(
            Evidence,
            and_(
                Evidence.id == Requirement.clause_evidence_id,
                Evidence.workspace_id == Requirement.workspace_id,
                Evidence.deal_id == Requirement.deal_id,
            ),
        )
        .join(
            SourceSnapshot,
            and_(
                SourceSnapshot.id == Evidence.source_snapshot_id,
                SourceSnapshot.workspace_id == Evidence.workspace_id,
            ),
        )
        .outerjoin(
            EvidenceDocument,
            and_(
                EvidenceDocument.id == Evidence.id,
                EvidenceDocument.workspace_id == Evidence.workspace_id,
                EvidenceDocument.deal_id == Evidence.deal_id,
            ),
        )
        .where(
            Finding.workspace_id == workspace_id,
            or_(Evidence.locator.is_(None), Evidence.locator != API_RESPONSE_LOCATOR),
        )
    )
    if finding_ids is not None:
        direct = direct.where(FindingEvidence.finding_id.in_(finding_ids))
        clause = clause.where(Finding.id.in_(finding_ids))
    if evidence_ids is not None:
        direct = direct.where(FindingEvidence.evidence_id.in_(evidence_ids))
        clause = clause.where(Evidence.id.in_(evidence_ids))
    rows = db.execute(union_all(direct, clause)).all()
    seen: set[tuple[uuid.UUID, uuid.UUID]] = set()
    result: list[_SourceRow] = []
    for row in rows:
        key = (row.finding_id, row.evidence_id)
        if key in seen:
            continue
        seen.add(key)
        result.append(
            _SourceRow(
                finding_id=row.finding_id,
                evidence_id=row.evidence_id,
                summary=row.summary,
                quote=row.quote,
                page_index=row.page_index,
                locator=row.locator,
                snapshot_id=row.snapshot_id,
                source_system=row.source_system,
                source_url=row.source_url,
                provenance=row.provenance,
                document_id=row.document_id,
                document_filename=row.document_filename,
                review_state=row.review_state,
            )
        )
    result.sort(
        key=lambda item: (str(item.finding_id), str(item.evidence_id), str(item.snapshot_id))
    )
    return result


def _source_type(row: _SourceRow) -> DocumentType:
    if row.document_id is not None:
        return "uploaded_pdf"
    parsed = urlsplit(row.source_url) if row.source_url else None
    if parsed is not None and parsed.scheme in {"http", "https"} and parsed.hostname:
        return "external_reference"
    return "source_excerpt"


def _source_response(row: _SourceRow) -> ComplianceSource:
    label = row.document_filename or row.summary or row.source_system or str(row.evidence_id)
    return ComplianceSource(
        id=str(row.evidence_id),
        label=label,
        url=row.source_url,
        quote=row.quote,
        page_index=row.page_index,
        document_id=str(row.document_id) if row.document_id is not None else None,
    )


def _representative_type(rows: list[_SourceRow]) -> DocumentType | None:
    if not rows:
        return None
    priority = {"uploaded_pdf": 0, "external_reference": 1, "source_excerpt": 2}
    return min((_source_type(row) for row in rows), key=lambda value: priority[value])


def _representative_review(rows: list[_SourceRow]) -> ReviewStatus | None:
    states = sorted(
        {
            row.review_state
            for row in rows
            if row.document_id is not None
            and row.review_state in {"pending", "accepted", "rejected"}
        }
    )
    return states[0] if states else None


def _option(id_value: uuid.UUID | str, label: str) -> ComplianceOption:
    return ComplianceOption(id=str(id_value), label=label)


def _company_links(
    db: Session,
    workspace_id: uuid.UUID,
    deal_ids: list[uuid.UUID],
) -> dict[uuid.UUID, list[ComplianceOption]]:
    if not deal_ids:
        return {}
    links = union_all(
        select(Deal.id.label("deal_id"), Deal.manufacturer_company_id.label("company_id")).where(
            Deal.workspace_id == workspace_id,
            Deal.id.in_(deal_ids),
        ),
        select(DealParty.deal_id.label("deal_id"), DealParty.company_id.label("company_id")).where(
            DealParty.workspace_id == workspace_id,
            DealParty.deal_id.in_(deal_ids),
        ),
    ).subquery()
    rows = db.execute(
        select(links.c.deal_id, Company.id, Company.legal_name)
        .join(
            Company,
            and_(Company.id == links.c.company_id, Company.workspace_id == workspace_id),
        )
        .order_by(links.c.deal_id, Company.legal_name, Company.id)
    ).all()
    result: dict[uuid.UUID, list[ComplianceOption]] = defaultdict(list)
    seen: dict[uuid.UUID, set[uuid.UUID]] = defaultdict(set)
    for deal_id, company_id, legal_name in rows:
        if company_id in seen[deal_id]:
            continue
        seen[deal_id].add(company_id)
        result[deal_id].append(_option(company_id, legal_name))
    return result


def _context_rows(
    db: Session,
    workspace_id: uuid.UUID,
    finding_ids: list[uuid.UUID],
) -> list[_DealContext]:
    if not finding_ids:
        return []
    rows = db.execute(
        select(Finding, Requirement, Deal, Opportunity, Product)
        .join(
            Deal,
            and_(Deal.id == Finding.deal_id, Deal.workspace_id == Finding.workspace_id),
        )
        .outerjoin(
            Requirement,
            and_(
                Requirement.id == Finding.requirement_id,
                Requirement.workspace_id == Finding.workspace_id,
                Requirement.deal_id == Finding.deal_id,
            ),
        )
        .outerjoin(
            Opportunity,
            and_(
                Opportunity.id == Deal.opportunity_id, Opportunity.workspace_id == Deal.workspace_id
            ),
        )
        .outerjoin(
            Product,
            and_(Product.id == Deal.product_id, Product.workspace_id == Deal.workspace_id),
        )
        .where(Finding.workspace_id == workspace_id, Finding.id.in_(finding_ids))
    ).all()
    by_id = {
        finding.id: _DealContext(finding, requirement, deal, opportunity, product)
        for finding, requirement, deal, opportunity, product in rows
    }
    return [by_id[item] for item in finding_ids if item in by_id]


def _context_item_fields(
    context: _DealContext,
    companies: dict[uuid.UUID, list[ComplianceOption]],
    source_rows: list[_SourceRow],
) -> dict[str, Any]:
    requirement = context.requirement
    country = _country_key(requirement.jurisdiction if requirement else None)
    if country is None and context.opportunity is not None:
        country = _country_key(context.opportunity.market)
    product = (
        _option(context.product.id, context.product.name) if context.product is not None else None
    )
    return {
        "country": country,
        "twin": _option(context.deal.id, context.deal.title),
        "product": product,
        "companies": companies.get(context.deal.id, []),
        "sources": [_source_response(row) for row in source_rows],
        "document_type": _representative_type(source_rows),
        "review_status": _representative_review(source_rows),
    }


def _requirement_item(
    context: _DealContext,
    companies: dict[uuid.UUID, list[ComplianceOption]],
    sources_by_finding: dict[uuid.UUID, list[_SourceRow]],
) -> ComplianceLibraryItem:
    sources = sources_by_finding.get(context.finding.id, [])
    requirement = context.requirement
    if requirement is not None:
        title = requirement.label
    else:
        titles = {
            "market_product_compliance": "产品市场合规",
            "buyer_import_clearance": "买方进口清关资料",
            "market_import_clearance": "进口清关资料",
            "market_compliance_gap_scan": "市场合规资料复核",
        }
        title = titles.get(context.finding.check_key)
        if title is None:
            lead = context.finding.explanation.partition("｜")[0].strip()
            title = lead if lead and lead != context.finding.explanation else "合规资料核验"
    fields = _context_item_fields(context, companies, sources)
    return ComplianceLibraryItem(
        id=str(context.finding.id),
        kind="requirement",
        title=title,
        description=context.finding.explanation,
        status=context.finding.status,
        review_status=None,
        country=fields["country"],
        document_type=None,
        twin=fields["twin"],
        product=fields["product"],
        companies=fields["companies"],
        sources=fields["sources"],
        reference=None,
        finding_key=context.finding.check_key,
    )


def _document_items(
    db: Session,
    workspace_id: uuid.UUID,
    evidence_ids: list[uuid.UUID],
    country: str | None,
) -> list[ComplianceLibraryItem]:
    if not evidence_ids:
        return []
    rows = db.execute(
        select(
            Evidence,
            SourceSnapshot,
            EvidenceDocument,
            Finding,
            Requirement,
            Deal,
            Opportunity,
            Product,
        )
        .join(
            SourceSnapshot,
            and_(
                SourceSnapshot.id == Evidence.source_snapshot_id,
                SourceSnapshot.workspace_id == Evidence.workspace_id,
            ),
        )
        .outerjoin(
            EvidenceDocument,
            and_(
                EvidenceDocument.id == Evidence.id,
                EvidenceDocument.workspace_id == Evidence.workspace_id,
                EvidenceDocument.deal_id == Evidence.deal_id,
            ),
        )
        .join(
            Finding,
            and_(
                Finding.workspace_id == Evidence.workspace_id, Finding.deal_id == Evidence.deal_id
            ),
        )
        .outerjoin(
            FindingEvidence,
            and_(
                FindingEvidence.workspace_id == Finding.workspace_id,
                FindingEvidence.deal_id == Finding.deal_id,
                FindingEvidence.finding_id == Finding.id,
            ),
        )
        .outerjoin(
            Requirement,
            and_(
                Requirement.id == Finding.requirement_id,
                Requirement.workspace_id == Finding.workspace_id,
                Requirement.deal_id == Finding.deal_id,
            ),
        )
        .join(Deal, and_(Deal.id == Finding.deal_id, Deal.workspace_id == Finding.workspace_id))
        .outerjoin(
            Opportunity,
            and_(
                Opportunity.id == Deal.opportunity_id, Opportunity.workspace_id == Deal.workspace_id
            ),
        )
        .outerjoin(
            Product,
            and_(Product.id == Deal.product_id, Product.workspace_id == Deal.workspace_id),
        )
        .where(
            Evidence.workspace_id == workspace_id,
            Evidence.id.in_(evidence_ids),
            _deal_scope(
                workspace_id, company_id=None, product_id=None, twin_id=None, country=country
            )[-1],
            Finding.is_current.is_(True),
            _finding_is_compliance(),
            or_(
                FindingEvidence.evidence_id == Evidence.id,
                Requirement.clause_evidence_id == Evidence.id,
            ),
            or_(Evidence.locator.is_(None), Evidence.locator != API_RESPONSE_LOCATOR),
        )
        .order_by(Evidence.id, Finding.id)
    ).all()
    companies = _company_links(db, workspace_id, list({row[5].id for row in rows}))
    selected: dict[
        uuid.UUID,
        tuple[Evidence, SourceSnapshot, EvidenceDocument | None, _DealContext],
    ] = {}
    for evidence, snapshot, document, finding, requirement, deal, opportunity, product in rows:
        selected.setdefault(
            evidence.id,
            (
                evidence,
                snapshot,
                document,
                _DealContext(finding, requirement, deal, opportunity, product),
            ),
        )
    result: list[ComplianceLibraryItem] = []
    for evidence_id in evidence_ids:
        selected_row = selected.get(evidence_id)
        if selected_row is None:
            continue
        evidence, snapshot, document, context = selected_row
        source = _SourceRow(
            finding_id=context.finding.id,
            evidence_id=evidence.id,
            summary=evidence.summary,
            quote=evidence.quote,
            page_index=evidence.page_index,
            locator=evidence.locator,
            snapshot_id=snapshot.id,
            source_system=snapshot.source_system,
            source_url=snapshot.source_url,
            provenance=snapshot.provenance,
            document_id=document.id if document is not None else None,
            document_filename=document.filename if document is not None else None,
            review_state=document.review_state if document is not None else None,
        )
        fields = _context_item_fields(context, companies, [source])
        title = (
            document.filename
            if document is not None
            else evidence.summary or snapshot.source_system
        )
        description = evidence.summary or evidence.quote or ""
        result.append(
            ComplianceLibraryItem(
                id=str(evidence.id),
                kind="document",
                title=title,
                description=description,
                status=None,
                review_status=fields["review_status"],
                country=fields["country"],
                document_type=fields["document_type"],
                twin=fields["twin"],
                product=fields["product"],
                companies=fields["companies"],
                sources=fields["sources"],
                reference=None,
                finding_key=None,
            )
        )
    return result


def _reference_source(item_id: str, source: Any, index: int) -> ComplianceSource | None:
    if not isinstance(source, (list, tuple)) or not source:
        return None
    label = str(source[0])
    url = str(source[1]) if len(source) > 1 and source[1] is not None else None
    return ComplianceSource(
        id=f"{item_id}:source:{index}",
        label=label,
        url=url,
        quote=None,
        page_index=None,
        document_id=None,
    )


def _reference_item(
    item_id: str, entry: dict[str, Any], country: str | None
) -> ComplianceLibraryItem:
    sources: list[ComplianceSource] = []
    for index, key in enumerate(("source", "alternate", "discoveredBy")):
        source = _reference_source(item_id, entry.get(key), index)
        if source is not None:
            sources.append(source)
    title = str(entry.get("title") or item_id)
    description = str(entry.get("detail") or entry.get("scope") or "")
    return ComplianceLibraryItem(
        id=item_id,
        kind="reference",
        title=title,
        description=description,
        status=None,
        review_status=None,
        country=country,
        document_type="external_reference",
        twin=None,
        product=None,
        companies=[],
        sources=sources,
        reference=entry,
        finding_key=None,
        in_workspace=not item_id.startswith("baseline:"),
    )


def _reference_identity(country: str | None, entry: dict[str, Any]) -> tuple[str | None, str]:
    return country, json.dumps(entry, ensure_ascii=False, sort_keys=True)


def deduplicate_references(items: list[ComplianceLibraryItem]) -> list[ComplianceLibraryItem]:
    unique: dict[tuple[str | None, str], ComplianceLibraryItem] = {}
    for item in items:
        key = _reference_identity(item.country, item.reference or {})
        previous = unique.get(key)
        if previous is None or (item.in_workspace and not previous.in_workspace):
            unique[key] = item
    return list(unique.values())


def _entry_matches(entry: dict[str, Any], q: str) -> bool:
    needle = q.casefold()
    values: list[str] = []
    for value in entry.values():
        if isinstance(value, str):
            values.append(value)
        elif isinstance(value, (list, tuple)):
            values.extend(str(item) for item in value)
    return needle in " ".join(values).casefold()


def _reference_entries(
    db: Session,
    workspace_id: uuid.UUID,
    *,
    q: str | None,
    country: str | None,
    industry: Industry | None,
) -> list[ComplianceLibraryItem]:
    rows = db.scalars(
        select(ComplianceLibrary)
        .where(
            or_(
                and_(
                    ComplianceLibrary.id == "baseline:v1",
                    ComplianceLibrary.kind == "baseline",
                    ComplianceLibrary.workspace_id.is_(None),
                ),
                and_(
                    ComplianceLibrary.workspace_id == workspace_id,
                    ComplianceLibrary.kind == "learned",
                ),
            )
        )
        .order_by(ComplianceLibrary.id)
    ).all()
    baseline = next((row for row in rows if row.id == "baseline:v1"), None)
    learned_rows = [row for row in rows if row.kind == "learned"]
    result: list[ComplianceLibraryItem] = []
    saved = saved_reference_ids(db, workspace_id)
    saved_keys: set[tuple[str | None, str]] = set()
    country_key = _country_key(country)
    if baseline is not None and isinstance(baseline.payload, dict):
        entries = baseline.payload.get("entries", {})
        if isinstance(entries, dict):
            for key, values in entries.items():
                if not isinstance(key, str) or ":" not in key or not isinstance(values, list):
                    continue
                market, entry_industry = key.split(":", 1)
                normalized_market = _country_key(market)
                for index, value in enumerate(values):
                    item_id = f"baseline:v1:{normalized_market or market}:{entry_industry}:{index}"
                    if item_id in saved and isinstance(value, dict):
                        saved_keys.add(_reference_identity(normalized_market, value))
            for market_industry, values in entries.items():
                if not isinstance(market_industry, str) or ":" not in market_industry:
                    continue
                market, entry_industry = market_industry.split(":", 1)
                normalized_market = _country_key(market)
                if country_key is not None and normalized_market != country_key:
                    continue
                if industry is not None and entry_industry != industry:
                    continue
                if not isinstance(values, list):
                    continue
                for index, value in enumerate(values):
                    if not isinstance(value, dict) or (q and not _entry_matches(value, q)):
                        continue
                    item_id = f"baseline:v1:{normalized_market or market}:{entry_industry}:{index}"
                    item = _reference_item(item_id, dict(value), normalized_market)
                    item.in_workspace = _reference_identity(normalized_market, value) in saved_keys
                    result.append(item)
    for row in learned_rows:
        payload = row.payload if isinstance(row.payload, dict) else {}
        normalized_market = (
            _country_key(str(payload["jurisdiction"])) if payload.get("jurisdiction") else None
        )
        if (
            country_key is not None
            and normalized_market != country_key
            and not (normalized_market == "EU" and country_key in EU)
        ):
            continue
        if q and not _entry_matches(payload, q):
            continue
        entry = {
            key: payload[key]
            for key in ("title", "scope", "responsibility", "detail", "documents", "source")
            if key in payload
        }
        if payload.get("standard"):
            entry["alternate"] = payload["standard"]
        if payload.get("zhihu_url"):
            entry["discoveredBy"] = ["知乎发现", payload["zhihu_url"]]
        result.append(_reference_item(f"learned:{row.id}", entry, normalized_market))
    for item in result:
        if item.id in saved:
            item.in_workspace = True
    result.sort(key=lambda item: (item.country or "", item.title.casefold(), item.id))
    return result


def _search_deals(
    db: Session,
    workspace_id: uuid.UUID,
    *,
    kind: ComplianceKind,
    q: str | None,
    company_id: uuid.UUID | None,
    product_id: uuid.UUID | None,
    twin_id: uuid.UUID | None,
    country: str | None,
    document_type: DocumentType | None,
    review_status: ReviewStatus | None,
    offset: int,
    limit: int,
) -> tuple[int, list[ComplianceLibraryItem]]:
    if kind == "requirements":
        query = _base_requirement_query(
            workspace_id,
            q=q,
            company_id=company_id,
            product_id=product_id,
            twin_id=twin_id,
            country=country,
            document_type=document_type,
            review_status=review_status,
        )
        total = _count_candidates(db, query)
        ids = _page_candidate_ids(db, query, offset, limit)
        if not ids:
            return total, []
        contexts = _context_rows(db, workspace_id, ids)
        companies = _company_links(db, workspace_id, [context.deal.id for context in contexts])
        source_rows = _source_rows(db, workspace_id, finding_ids=ids)
        grouped: dict[uuid.UUID, list[_SourceRow]] = defaultdict(list)
        for row in source_rows:
            grouped[row.finding_id].append(row)
        items_by_id = {
            context.finding.id: _requirement_item(context, companies, grouped)
            for context in contexts
        }
        return total, [items_by_id[item_id] for item_id in ids if item_id in items_by_id]

    query = _base_document_query(
        workspace_id,
        q=q,
        company_id=company_id,
        product_id=product_id,
        twin_id=twin_id,
        country=country,
        document_type=document_type,
        review_status=review_status,
    )
    total = _count_candidates(db, query)
    ids = _page_candidate_ids(db, query, offset, limit)
    if not ids:
        return total, []
    return total, _document_items(db, workspace_id, ids, country)


def _filters(db: Session, workspace_id: uuid.UUID) -> ComplianceFiltersResponse:
    scope = _finding_is_compliance()
    finding_deals = (
        select(Finding.deal_id)
        .where(
            Finding.workspace_id == workspace_id,
            Finding.is_current.is_(True),
            scope,
        )
        .subquery()
    )
    company_links = union_all(
        select(Deal.id.label("deal_id"), Deal.manufacturer_company_id.label("company_id"))
        .join(finding_deals, finding_deals.c.deal_id == Deal.id)
        .where(Deal.workspace_id == workspace_id),
        select(DealParty.deal_id, DealParty.company_id)
        .join(finding_deals, finding_deals.c.deal_id == DealParty.deal_id)
        .where(DealParty.workspace_id == workspace_id),
    ).subquery()
    company_rows = db.execute(
        select(Company.id, Company.legal_name)
        .join(company_links, company_links.c.company_id == Company.id)
        .where(Company.workspace_id == workspace_id)
        .distinct()
        .order_by(Company.legal_name, Company.id)
    ).all()
    product_rows = db.execute(
        select(Product.id, Product.name)
        .join(Deal, and_(Deal.product_id == Product.id, Deal.workspace_id == Product.workspace_id))
        .join(finding_deals, finding_deals.c.deal_id == Deal.id)
        .where(Product.workspace_id == workspace_id)
        .distinct()
        .order_by(Product.name, Product.id)
    ).all()
    twin_rows = db.execute(
        select(Deal.id, Deal.title)
        .join(finding_deals, finding_deals.c.deal_id == Deal.id)
        .where(Deal.workspace_id == workspace_id)
        .distinct()
        .order_by(Deal.title, Deal.id)
    ).all()
    country_rows = db.execute(
        select(Requirement.jurisdiction, Opportunity.market)
        .select_from(Finding)
        .join(Deal, and_(Deal.id == Finding.deal_id, Deal.workspace_id == Finding.workspace_id))
        .outerjoin(
            Requirement,
            and_(
                Requirement.id == Finding.requirement_id,
                Requirement.workspace_id == Finding.workspace_id,
                Requirement.deal_id == Finding.deal_id,
            ),
        )
        .outerjoin(
            Opportunity,
            and_(
                Opportunity.id == Deal.opportunity_id, Opportunity.workspace_id == Deal.workspace_id
            ),
        )
        .where(
            Finding.workspace_id == workspace_id,
            Finding.is_current.is_(True),
            scope,
        )
    ).all()
    countries = {
        key
        for jurisdiction, market in country_rows
        if (key := _country_key(jurisdiction or market)) is not None
    }
    countries.update(
        item.country
        for item in _reference_entries(db, workspace_id, q=None, country=None, industry=None)
        if item.in_workspace and item.country
    )
    return ComplianceFiltersResponse(
        companies=[_option(company_id, label) for company_id, label in company_rows],
        products=[_option(product_id, label) for product_id, label in product_rows],
        twins=[_option(twin_id, label) for twin_id, label in twin_rows],
        countries=[ComplianceOption(id=key, label=market_label(key)) for key in sorted(countries)],
    )


@router.get("/search", response_model=ComplianceSearchResponse)
def search_compliance(
    scope: ComplianceScope = Query(default="deals"),
    kind: ComplianceKind = Query(default="requirements"),
    q: str | None = Query(default=None, max_length=200),
    company_id: uuid.UUID | None = Query(default=None),
    product_id: uuid.UUID | None = Query(default=None),
    twin_id: uuid.UUID | None = Query(default=None),
    country: str | None = Query(default=None, max_length=120),
    document_type: DocumentType | None = Query(default=None),
    review_status: ReviewStatus | None = Query(default=None),
    industry: Industry | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=10, ge=1, le=50),
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> ComplianceSearchResponse:
    normalized_q = q.strip() if q and q.strip() else None
    offset = (page - 1) * page_size
    include_references = (
        kind == "requirements"
        and company_id is None
        and product_id is None
        and twin_id is None
        and document_type in {None, "external_reference"}
        and review_status is None
    )
    references = (
        _reference_entries(
            db,
            identity.workspace_id,
            q=normalized_q,
            country=country,
            industry=industry,
        )
        if include_references
        else []
    )
    if scope == "deals":
        references = [item for item in references if item.in_workspace]
    references = deduplicate_references(references)
    deal_total, deal_items = _search_deals(
        db,
        identity.workspace_id,
        kind=kind,
        q=normalized_q,
        company_id=company_id,
        product_id=product_id,
        twin_id=twin_id,
        country=country,
        document_type=document_type,
        review_status=review_status,
        offset=offset,
        limit=page_size,
    )
    total = deal_total + len(references)
    if not references:
        items = deal_items
    elif offset < deal_total:
        remaining = page_size - len(deal_items)
        items = [*deal_items, *references[:remaining]] if remaining > 0 else deal_items
    else:
        start = offset - deal_total
        items = references[start : start + page_size]
    return ComplianceSearchResponse(items=items, total=total, page=page, page_size=page_size)


@router.get("/filters", response_model=ComplianceFiltersResponse)
def compliance_filters(
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> ComplianceFiltersResponse:
    return _filters(db, identity.workspace_id)
