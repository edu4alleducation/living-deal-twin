"""Canonical document collection for the team compliance library."""

from __future__ import annotations

import hashlib
import json
import uuid
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit, urlunsplit

from sqlalchemy import and_, exists, func, literal, not_, or_, select, union_all
from sqlalchemy.orm import Session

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
    Workspace,
)
from app.db.workflows import EvidenceDocument
from app.integrations.due_diligence import market_key
from app.integrations.providers import API_RESPONSE_LOCATOR
from app.services.compliance_selections import (
    saved_document_links,
    saved_reference_ids,
)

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
_TRADE_CHECK_KEYS = {"market_import", "market_export"}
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
COMPLIANCE_UPLOADS = "compliance_uploads"

_REFERENCE_PRIORITIES = {"baseline": 0, "authority": 1, "learned": 2, "evidence": 3}
_MARKET_AUTHORITY_REFERENCES = json.loads(
    (Path(__file__).resolve().parents[1] / "data" / "compliance-market-authorities.json")
    .read_text(encoding="utf-8")
)


@dataclass
class DocumentSource:
    id: str
    label: str
    url: str | None = None
    quote: str | None = None
    page_index: int | None = None
    document_id: str | None = None
    twin_id: str | None = None
    evidence_id: uuid.UUID | None = None


@dataclass
class ComplianceDocument:
    id: str
    title: str
    description: str
    document_type: str
    countries: set[str] = field(default_factory=set)
    twins: dict[str, str] = field(default_factory=dict)
    products: dict[str, str] = field(default_factory=dict)
    companies: dict[str, str] = field(default_factory=dict)
    sources: list[DocumentSource] = field(default_factory=list)
    reference: dict[str, Any] | None = None
    official_variants: dict[tuple[str | None, str | None], dict[str, Any]] = field(default_factory=dict)
    aliases: set[str] = field(default_factory=set)
    industries: set[str] = field(default_factory=set)
    base_in_workspace: bool = False
    base_twin_ids: set[uuid.UUID] = field(default_factory=set)
    link_override: list[uuid.UUID] | None = None
    direct_companies: set[str] = field(default_factory=set)
    direct_products: set[str] = field(default_factory=set)
    origins: set[str] = field(default_factory=set)
    search_matched: bool = False
    in_workspace: bool = False


def normalize_url(value: str | None) -> str | None:
    """Trim a source URL and drop only its fragment for stable identity."""
    if value is None:
        return None
    text = value.strip()
    if not text:
        return None
    parsed = urlsplit(text)
    if not parsed.scheme or not parsed.netloc:
        return text.split("#", 1)[0]
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, parsed.query, ""))


def country_key(value: str | None) -> str | None:
    if value is None:
        return None
    text = value.strip()
    if not text:
        return None
    try:
        key = market_key(_MARKET_ALIASES.get(text.upper(), text))
    except (KeyError, ValueError):
        key = _MARKET_ALIASES.get(text.upper(), text.upper())
    if key and len(key) == 2 and key.isalpha():
        return key.upper()
    return key.upper() if key else None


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
        Finding.check_key.in_(_TRADE_CHECK_KEYS),
    )
    return and_(explicit, not_(excluded))


def _sha256(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def reference_identity(entry: dict[str, Any]) -> str:
    values = [
        entry.get(key)
        for key in (
            "title",
            "scope",
            "responsibility",
            "detail",
            "documents",
            "source",
            "alternate",
            "discoveredBy",
            "kind",
        )
    ]
    serialized = json.dumps(values, ensure_ascii=False, separators=(",", ":"))
    return "reference:" + _sha256(serialized)


def canonical_document_id(
    *,
    digest: str | None = None,
    url: str | None = None,
    source_system: str | None = None,
    external_id: str | None = None,
    snapshot_id: uuid.UUID | str | None = None,
    content_sha256: str | None = None,
    reference: dict[str, Any] | None = None,
) -> str:
    if digest:
        return f"pdf:{digest}"
    normalized_url = normalize_url(url)
    if normalized_url:
        return f"url:{_sha256(normalized_url)}"
    if reference is not None:
        return reference_identity(reference)
    source = source_system or ""
    external = external_id or str(snapshot_id or "")
    return "source:" + _sha256(f"{source}:{external}:{content_sha256 or ''}")


def _source_parts(value: Any) -> tuple[str, str | None] | None:
    if isinstance(value, (list, tuple)) and value:
        label = str(value[0])
        url = str(value[1]).strip() if len(value) > 1 and value[1] is not None else None
        return label, normalize_url(url)
    if isinstance(value, str) and value.strip():
        return value.strip(), None
    if isinstance(value, dict):
        label = value.get("label") or value.get("title") or value.get("name")
        url = value.get("url") or value.get("source_url")
        if label:
            return str(label), normalize_url(str(url)) if url else None
    return None


def _public_reference(payload: dict[str, Any]) -> dict[str, Any]:
    keys = (
        "title",
        "scope",
        "responsibility",
        "detail",
        "documents",
        "source",
        "alternate",
        "discoveredBy",
        "jurisdiction",
        "industry",
        "standard",
        "zhihu_url",
        "kind",
    )
    return {key: payload[key] for key in keys if key in payload}


def _reference_sources(item_id: str, payload: dict[str, Any]) -> list[DocumentSource]:
    result: list[DocumentSource] = []
    for index, key in enumerate(("source", "alternate", "discoveredBy")):
        parts = _source_parts(payload.get(key))
        if parts is None:
            continue
        label, url = parts
        result.append(DocumentSource(id=f"{item_id}:source:{index}", label=label, url=url))
    if payload.get("zhihu_url") and not any(
        source.url == normalize_url(str(payload["zhihu_url"])) for source in result
    ):
        result.append(
            DocumentSource(
                id=f"{item_id}:source:zhihu",
                label=str(payload.get("zhihu_title") or "知乎发现"),
                url=normalize_url(str(payload["zhihu_url"])),
            )
        )
    return result


def _reference_record(
    *,
    item_id: str,
    payload: dict[str, Any],
    country: str | None,
    industry: str | None,
    alias: str,
    origin: str,
) -> ComplianceDocument:
    public = _public_reference(payload)
    source_url = next(
        (source.url for source in _reference_sources(item_id, public) if source.url), None
    )
    retained_url = payload.get("zhihu_url") if origin == "learned" and payload.get("accepted_by") else None
    canonical_id = (
        alias if origin == "learned" and payload.get("rule_discovery")
        else canonical_document_id(url=retained_url or source_url, reference=public)
    )
    source_items = _reference_sources(alias, public)
    record = ComplianceDocument(
        id=canonical_id,
        title=str(public.get("title") or item_id),
        description=str(public.get("detail") or public.get("scope") or ""),
        document_type="external_reference" if source_url else "source_excerpt",
        reference=public,
        aliases={alias, item_id, canonical_id},
        industries={industry} if industry else set(),
        base_in_workspace=origin == "learned",
        origins={origin},
        sources=source_items,
    )
    if country:
        record.countries.add(country)
    if origin in {"baseline", "authority"}:
        record.official_variants[country, industry] = public
    return record


def _merge_reference(record: ComplianceDocument, incoming: ComplianceDocument) -> None:
    record_priority = min(
        (_REFERENCE_PRIORITIES.get(origin, 99) for origin in record.origins),
        default=99,
    )
    incoming_priority = min(
        (_REFERENCE_PRIORITIES.get(origin, 99) for origin in incoming.origins),
        default=99,
    )
    should_replace_reference = incoming.reference is not None and (
        record.reference is None or incoming_priority < record_priority
    )
    record.aliases.update(incoming.aliases)
    record.countries.update(incoming.countries)
    record.industries.update(incoming.industries)
    for key, reference in incoming.official_variants.items():
        record.official_variants.setdefault(key, reference)
    record.base_in_workspace = record.base_in_workspace or incoming.base_in_workspace
    record.origins.update(incoming.origins)
    record.sources.extend(
        source
        for source in incoming.sources
        if not any(existing.id == source.id for existing in record.sources)
    )
    if should_replace_reference:
        record.reference = incoming.reference
        record.title = incoming.title
        record.description = incoming.description
        record.document_type = incoming.document_type


def _catalogue_records(rows: list[ComplianceLibrary]) -> list[ComplianceDocument]:
    result: list[ComplianceDocument] = []
    for row in rows:
        payload = row.payload if isinstance(row.payload, dict) else {}
        if row.id.startswith("baseline:official-pdfs:"):
            for pdf in payload.get("items", []):
                pdf_id = pdf["id"]
                countries = pdf.get("markets") or [pdf["market"]]
                reference = {
                    "title": pdf["title"],
                    "kind": "pdf",
                    "source": [pdf["publisher"], pdf["pdfUrl"]],
                    "alternate": [pdf["publisher"], pdf["sourceUrl"]],
                }
                record = _reference_record(
                    item_id=pdf_id, payload=reference, country=None, industry=None,
                    alias=f"{row.id}:{pdf_id}", origin="baseline",
                )
                record.countries.update(countries)
                record.industries.update(pdf["industries"])
                record.official_variants = {
                    (country, industry): reference
                    for country in countries for industry in pdf["industries"]
                }
                result.append(record)
            continue
        if row.kind == "baseline":
            entries = payload.get("entries")
            if not isinstance(entries, dict):
                continue
            for key, values in entries.items():
                if not isinstance(key, str) or ":" not in key or not isinstance(values, list):
                    continue
                market, industry = key.split(":", 1)
                normalized_market = country_key(market) or market
                for index, value in enumerate(values):
                    if not isinstance(value, dict):
                        continue
                    alias = f"baseline:v1:{normalized_market}:{industry}:{index}"
                    result.append(
                        _reference_record(
                            item_id=alias,
                            payload=dict(value),
                            country=normalized_market,
                            industry=industry,
                            alias=alias,
                            origin="baseline",
                        )
                    )
        elif row.kind == "authority":
            alias = row.id if row.id.startswith("authority:") else f"authority:{row.id}"
            payload = dict(payload)
            result.append(
                _reference_record(
                    item_id=alias,
                    payload=payload,
                    country=country_key(str(payload["jurisdiction"]))
                    if payload.get("jurisdiction")
                    else None,
                    industry=str(payload["industry"]) if payload.get("industry") else None,
                    alias=alias,
                    origin="authority",
                )
            )
    return result


def _learned_records(rows: list[ComplianceLibrary]) -> list[ComplianceDocument]:
    result: list[ComplianceDocument] = []
    for row in rows:
        payload = row.payload if isinstance(row.payload, dict) else {}
        raw_id = row.id.strip()
        alias = raw_id if raw_id.startswith("learned:") else f"learned:{raw_id}"
        record = _reference_record(
            item_id=alias,
            payload=dict(payload),
            country=country_key(str(payload["jurisdiction"]))
            if payload.get("jurisdiction")
            else None,
            industry=str(payload["industry"]) if payload.get("industry") else None,
            alias=alias,
            origin="learned",
        )
        record.aliases.add(raw_id)
        if raw_id.startswith("learned:"):
            # Older picker IDs prepended learned: even when the stored ID
            # already had that namespace.
            record.aliases.add(f"learned:{raw_id}")
        result.append(record)
    return result


def _uploaded_records(db: Session, workspace_id: uuid.UUID) -> list[ComplianceDocument]:
    uploads = db.scalar(
        select(Workspace.setup[COMPLIANCE_UPLOADS]).where(
            Workspace.id == workspace_id,
        )
    )
    if not isinstance(uploads, dict):
        return []
    result = []
    for canonical_id, payload in uploads.items():
        file_id = payload["workspace_file_id"]
        country = country_key(payload.get("jurisdiction"))
        result.append(
            ComplianceDocument(
                id=canonical_id,
                title=payload["title"],
                description=payload["detail"],
                document_type="uploaded_pdf",
                countries={country} if country else set(),
                aliases={canonical_id},
                base_in_workspace=True,
                origins={"upload"},
                direct_companies=set(payload.get("company_ids", [])),
                direct_products=set(payload.get("product_ids", [])),
                sources=[
                    DocumentSource(
                        id=file_id,
                        label=payload["filename"],
                        url=f"/api/v1/files/{file_id}/download?inline=true",
                        document_id=file_id,
                        quote=payload.get("quote"),
                        page_index=payload.get("page_index"),
                    )
                ],
            )
        )
    return result


@dataclass(frozen=True)
class _EvidenceRow:
    evidence_id: uuid.UUID
    deal_id: uuid.UUID
    source_snapshot_id: uuid.UUID
    summary: str | None
    page_index: int | None
    source_system: str
    external_id: str | None
    source_url: str | None
    content_sha256: str | None
    document_id: uuid.UUID | None
    digest: str | None
    filename: str | None
    deal_title: str
    product_id: uuid.UUID | None
    product_name: str | None
    market: str | None
    requirement_country: str | None
    search_matched: bool


def _company_matches(workspace_id: uuid.UUID, deal_id: Any, needle: str) -> Any:
    manufacturer = exists(
        select(Company.id).where(
            Company.workspace_id == workspace_id,
            Company.id
            == select(Deal.manufacturer_company_id)
            .where(Deal.workspace_id == workspace_id, Deal.id == deal_id)
            .scalar_subquery(),
            Company.legal_name.ilike(needle),
        )
    )
    party = exists(
        select(Company.id)
        .select_from(DealParty)
        .join(
            Company,
            and_(
                Company.id == DealParty.company_id,
                Company.workspace_id == DealParty.workspace_id,
            ),
        )
        .where(
            DealParty.workspace_id == workspace_id,
            DealParty.deal_id == deal_id,
            Company.legal_name.ilike(needle),
        )
    )
    return or_(manufacturer, party)


def _evidence_rows(
    db: Session,
    workspace_id: uuid.UUID,
    *,
    q: str | None = None,
) -> list[_EvidenceRow]:
    finding_link = select(FindingEvidence.id).where(
        FindingEvidence.workspace_id == workspace_id,
        FindingEvidence.deal_id == Evidence.deal_id,
        FindingEvidence.finding_id == Finding.id,
        FindingEvidence.evidence_id == Evidence.id,
    )
    accepted_trade_document = and_(
        Finding.check_key.in_(_TRADE_CHECK_KEYS),
        Finding.is_current.is_(True),
        Finding.status == "met",
        EvidenceDocument.review_state == "accepted",
        finding_link.where(FindingEvidence.relation == "supports").exists(),
    )
    q_match = None
    if q:
        needle = f"%{q}%"
        q_match = or_(
            Evidence.summary.ilike(needle),
            Evidence.quote.ilike(needle),
            SourceSnapshot.source_system.ilike(needle),
            SourceSnapshot.external_id.ilike(needle),
            SourceSnapshot.source_url.ilike(needle),
            EvidenceDocument.filename.ilike(needle),
            Deal.title.ilike(needle),
            Product.name.ilike(needle),
            Product.sku.ilike(needle),
            Opportunity.market.ilike(needle),
            Requirement.jurisdiction.ilike(needle),
            Requirement.label.ilike(needle),
            Requirement.rule_type.ilike(needle),
            Finding.check_key.ilike(needle),
            Finding.explanation.ilike(needle),
            _company_matches(workspace_id, Deal.id, needle),
        )
    query = (
        select(
            Evidence.id,
            Evidence.deal_id,
            Evidence.source_snapshot_id,
            Evidence.summary,
            Evidence.page_index,
            SourceSnapshot.source_system,
            SourceSnapshot.external_id,
            SourceSnapshot.source_url,
            SourceSnapshot.content_sha256,
            EvidenceDocument.id,
            EvidenceDocument.digest,
            EvidenceDocument.filename,
            Deal.title,
            Product.id,
            Product.name,
            Opportunity.market,
            Requirement.jurisdiction,
            q_match if q_match is not None else literal(False),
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
            Finding,
            and_(
                Finding.workspace_id == Evidence.workspace_id,
                Finding.deal_id == Evidence.deal_id,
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
        .join(Deal, and_(Deal.id == Evidence.deal_id, Deal.workspace_id == Evidence.workspace_id))
        .outerjoin(
            Opportunity,
            and_(
                Opportunity.id == Deal.opportunity_id,
                Opportunity.workspace_id == Deal.workspace_id,
            ),
        )
        .outerjoin(
            Product,
            and_(Product.id == Deal.product_id, Product.workspace_id == Deal.workspace_id),
        )
        .where(
            Evidence.workspace_id == workspace_id,
            or_(
                and_(
                    _finding_is_compliance(),
                    or_(finding_link.exists(), Requirement.clause_evidence_id == Evidence.id),
                ),
                accepted_trade_document,
            ),
            or_(Evidence.locator.is_(None), Evidence.locator != API_RESPONSE_LOCATOR),
        )
    )
    rows = db.execute(query.order_by(Evidence.id, Finding.id)).all()
    seen: set[tuple[uuid.UUID, uuid.UUID, str | None]] = set()
    result: list[_EvidenceRow] = []
    for row in rows:
        key = (row[0], row[1], row[16])
        if key in seen:
            continue
        seen.add(key)
        result.append(
            _EvidenceRow(
                evidence_id=row[0],
                deal_id=row[1],
                source_snapshot_id=row[2],
                summary=row[3],
                page_index=row[4],
                source_system=row[5],
                external_id=row[6],
                source_url=normalize_url(row[7]),
                content_sha256=row[8],
                document_id=row[9],
                digest=row[10],
                filename=row[11],
                deal_title=row[12],
                product_id=row[13],
                product_name=row[14],
                market=row[15],
                requirement_country=row[16],
                search_matched=bool(row[17]),
            )
        )
    return result


def _deal_metadata(
    db: Session,
    workspace_id: uuid.UUID,
    deal_ids: Iterable[uuid.UUID],
) -> dict[
    uuid.UUID,
    tuple[str, str | None, str | None, str | None, list[tuple[str, str]]],
]:
    ids = list(dict.fromkeys(deal_ids))
    if not ids:
        return {}
    rows = db.execute(
        select(Deal.id, Deal.title, Product.id, Product.name, Opportunity.market)
        .outerjoin(
            Product,
            and_(Product.id == Deal.product_id, Product.workspace_id == Deal.workspace_id),
        )
        .outerjoin(
            Opportunity,
            and_(
                Opportunity.id == Deal.opportunity_id,
                Opportunity.workspace_id == Deal.workspace_id,
            ),
        )
        .where(Deal.workspace_id == workspace_id, Deal.id.in_(ids))
    ).all()
    company_links = union_all(
        select(Deal.id.label("deal_id"), Company.id.label("company_id"), Company.legal_name)
        .join(
            Company,
            and_(
                Company.id == Deal.manufacturer_company_id,
                Company.workspace_id == Deal.workspace_id,
            ),
        )
        .where(Deal.workspace_id == workspace_id, Deal.id.in_(ids)),
        select(DealParty.deal_id, Company.id, Company.legal_name)
        .join(
            Company,
            and_(
                Company.id == DealParty.company_id,
                Company.workspace_id == DealParty.workspace_id,
            ),
        )
        .where(DealParty.workspace_id == workspace_id, DealParty.deal_id.in_(ids)),
    ).subquery()
    company_rows = db.execute(
        select(
            company_links.c.deal_id, company_links.c.company_id, company_links.c.legal_name
        ).order_by(company_links.c.deal_id, company_links.c.legal_name, company_links.c.company_id)
    ).all()
    companies: dict[uuid.UUID, list[tuple[str, str]]] = {}
    for deal_id, company_id, label in company_rows:
        values = companies.setdefault(deal_id, [])
        pair = (str(company_id), label)
        if pair not in values:
            values.append(pair)
    return {
        deal_id: (
            title,
            str(product_id) if product_id else None,
            product_name,
            market,
            companies.get(deal_id, []),
        )
        for deal_id, title, product_id, product_name, market in rows
    }


def _add_evidence_records(
    records: dict[str, ComplianceDocument],
    rows: list[_EvidenceRow],
    deal_metadata: dict[
        uuid.UUID,
        tuple[str, str | None, str | None, str | None, list[tuple[str, str]]],
    ],
) -> None:
    for row in rows:
        document_id = canonical_document_id(
            digest=row.digest,
            url=row.source_url,
            source_system=row.source_system,
            external_id=row.external_id,
            snapshot_id=row.source_snapshot_id,
            content_sha256=row.content_sha256,
        )
        document_type = (
            "uploaded_pdf"
            if row.document_id
            else ("external_reference" if row.source_url else "source_excerpt")
        )
        title = row.filename or row.summary or row.source_system or str(row.evidence_id)
        record = records.get(document_id)
        # Deal-linked research can be previewed without automatically saving the reference.
        in_workspace = row.source_system not in {"zhihu", "zhihu_global"}
        if record is None:
            record = ComplianceDocument(
                id=document_id,
                title=title,
                description=row.summary or "",
                document_type=document_type,
                aliases={document_id, str(row.evidence_id), str(row.source_snapshot_id)},
                base_in_workspace=in_workspace,
                origins={"evidence"},
            )
            records[document_id] = record
        else:
            record.aliases.update({str(row.evidence_id), str(row.source_snapshot_id)})
            record.base_in_workspace = record.base_in_workspace or in_workspace
            record.origins.add("evidence")
            if record.description == "" and row.summary:
                record.description = row.summary
            if record.document_type != "uploaded_pdf" and document_type == "uploaded_pdf":
                record.document_type = document_type
        if row.requirement_country:
            record.countries.add(
                country_key(row.requirement_country) or row.requirement_country.upper()
            )
        elif row.market:
            market = country_key(row.market)
            if market:
                record.countries.add(market)
        record.base_twin_ids.add(row.deal_id)
        record.twins.setdefault(str(row.deal_id), row.deal_title)
        _title, product_id, product_name, _market, companies = deal_metadata.get(
            row.deal_id, (row.deal_title, None, None, None, [])
        )
        if product_id and product_name:
            record.products.setdefault(product_id, product_name)
        for company_id, company_name in companies:
            record.companies.setdefault(company_id, company_name)
        source = DocumentSource(
            id=str(row.evidence_id),
            label=title,
            url=row.source_url,
            page_index=row.page_index,
            document_id=str(row.document_id) if row.document_id else None,
            twin_id=str(row.deal_id),
            evidence_id=row.evidence_id,
        )
        if not any(existing.id == source.id for existing in record.sources):
            record.sources.append(source)
        record.search_matched = record.search_matched or row.search_matched


def _merge_records(records: dict[str, ComplianceDocument], incoming: ComplianceDocument) -> None:
    existing = records.get(incoming.id)
    if existing is None:
        records[incoming.id] = incoming
        return
    _merge_reference(existing, incoming)
    existing.base_twin_ids.update(incoming.base_twin_ids)
    existing.twins.update(incoming.twins)
    existing.products.update(incoming.products)
    existing.companies.update(incoming.companies)
    existing.direct_companies.update(incoming.direct_companies)
    existing.direct_products.update(incoming.direct_products)
    existing.search_matched = existing.search_matched or incoming.search_matched


def _load_reference_rows(
    db: Session, workspace_id: uuid.UUID
) -> tuple[list[ComplianceLibrary], list[ComplianceLibrary]]:
    rows = db.scalars(
        select(ComplianceLibrary)
        .where(
            or_(
                and_(
                    ComplianceLibrary.workspace_id.is_(None),
                    ComplianceLibrary.kind.in_(("baseline", "authority")),
                ),
                and_(
                    ComplianceLibrary.workspace_id == workspace_id,
                    ComplianceLibrary.kind == "learned",
                ),
            )
        )
        .order_by(ComplianceLibrary.id)
    ).all()
    return [row for row in rows if row.workspace_id is None], [
        row for row in rows if row.workspace_id == workspace_id
    ]


def _apply_links(
    db: Session,
    workspace_id: uuid.UUID,
    records: dict[str, ComplianceDocument],
) -> None:
    saved = saved_reference_ids(db, workspace_id)
    links = saved_document_links(db, workspace_id)
    for record in records.values():
        record.in_workspace = record.base_in_workspace or bool(record.aliases & saved)
        override = links.get(record.id)
        if override is None:
            for alias in record.aliases:
                if alias in links:
                    override = links[alias]
                    break
        if override is not None:
            record.link_override = list(dict.fromkeys(override))
            record.twins = {}
            record.products = {}
            record.companies = {}
    linked_ids = [
        twin_id
        for record in records.values()
        if record.link_override is not None
        for twin_id in record.link_override
    ]
    metadata = _deal_metadata(db, workspace_id, linked_ids)
    company_ids = {
        uuid.UUID(value) for record in records.values() for value in record.direct_companies
    }
    product_ids = {
        uuid.UUID(value) for record in records.values() for value in record.direct_products
    }
    company_names = (
        dict(
            (str(identifier), name)
            for identifier, name in db.execute(
                select(Company.id, Company.legal_name).where(
                    Company.workspace_id == workspace_id,
                    Company.id.in_(company_ids),
                )
            )
        )
        if company_ids
        else {}
    )
    product_names = (
        dict(
            (str(identifier), name)
            for identifier, name in db.execute(
                select(Product.id, Product.name).where(
                    Product.workspace_id == workspace_id,
                    Product.id.in_(product_ids),
                )
            )
        )
        if product_ids
        else {}
    )
    for record in records.values():
        record.companies.update(
            {key: company_names[key] for key in record.direct_companies if key in company_names}
        )
        record.products.update(
            {key: product_names[key] for key in record.direct_products if key in product_names}
        )
        if record.link_override is None:
            continue
        for twin_id in record.link_override:
            item = metadata.get(twin_id)
            if item is None:
                continue
            title, product_id, product_name, market, companies = item
            record.twins[str(twin_id)] = title
            normalized_market = country_key(market)
            if normalized_market:
                record.countries.add(normalized_market)
            if product_id and product_name:
                record.products[product_id] = product_name
            for company_id, company_name in companies:
                record.companies[company_id] = company_name


def collect_documents(
    db: Session,
    workspace_id: uuid.UUID,
    *,
    q: str | None = None,
) -> list[ComplianceDocument]:
    """Collect the stored corpus with bounded metadata queries and no blobs."""
    records: dict[str, ComplianceDocument] = {}
    global_rows, learned_rows = _load_reference_rows(db, workspace_id)
    for item in _catalogue_records(global_rows):
        _merge_records(records, item)
    for country, reference in _MARKET_AUTHORITY_REFERENCES.items():
        alias = f"baseline:market-authority:{country}"
        item = _reference_record(
            item_id=alias, payload=reference, country=country, industry=None,
            alias=alias, origin="baseline",
        )
        item.industries.update(("machinery", "electrical", "textiles"))
        _merge_records(records, item)
    for item in [*_learned_records(learned_rows), *_uploaded_records(db, workspace_id)]:
        _merge_records(records, item)

    evidence_rows = _evidence_rows(db, workspace_id, q=q)
    deal_metadata = _deal_metadata(db, workspace_id, [row.deal_id for row in evidence_rows])
    _add_evidence_records(records, evidence_rows, deal_metadata)
    _apply_links(db, workspace_id, records)
    return list(records.values())


def hydrate_quotes(
    db: Session,
    workspace_id: uuid.UUID,
    records: Iterable[ComplianceDocument],
) -> None:
    evidence_ids = {
        source.evidence_id
        for record in records
        for source in record.sources
        if source.evidence_id is not None
    }
    if not evidence_ids:
        return
    rows = db.execute(
        select(Evidence.id, Evidence.quote).where(
            Evidence.workspace_id == workspace_id, Evidence.id.in_(evidence_ids)
        )
    ).all()
    quotes = {evidence_id: quote for evidence_id, quote in rows}
    for record in records:
        for source in record.sources:
            if source.evidence_id is not None:
                source.quote = quotes.get(source.evidence_id)
