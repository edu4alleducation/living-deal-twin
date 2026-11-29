"""Document-only team compliance library search and filters."""

from __future__ import annotations

import uuid
from dataclasses import replace
from typing import Any, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Query
from pydantic import Field
from sqlalchemy.orm import Session

from app.api.schemas import StrictModel
from app.auth import Identity, get_current_identity
from app.db.session import get_db
from app.errors import APIError
from app.integrations.due_diligence import market_label
from app.integrations.import_clearance import EU
from app.services.compliance_documents import (
    ComplianceDocument,
    collect_documents,
    country_key,
    hydrate_quotes,
)

router = APIRouter(prefix="/api/v1/compliance/library", tags=["compliance library"])

DocumentType = Literal["uploaded_pdf", "external_reference", "source_excerpt"]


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
    twin_id: str | None = None


class ComplianceLibraryItem(StrictModel):
    id: str
    title: str
    description: str
    document_type: DocumentType
    countries: list[str] = Field(default_factory=list)
    twins: list[ComplianceOption] = Field(default_factory=list)
    products: list[ComplianceOption] = Field(default_factory=list)
    companies: list[ComplianceOption] = Field(default_factory=list)
    sources: list[ComplianceSource] = Field(default_factory=list)
    reference: dict[str, Any] | None = None
    in_workspace: bool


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


def _option(id_value: str, label: str) -> ComplianceOption:
    return ComplianceOption(id=id_value, label=label)


def _item(record: ComplianceDocument) -> ComplianceLibraryItem:
    return ComplianceLibraryItem(
        id=record.id,
        title=record.title,
        description=record.description,
        document_type=record.document_type,  # type: ignore[arg-type]
        countries=sorted(record.countries),
        twins=[
            _option(id_value, label)
            for id_value, label in sorted(
                record.twins.items(), key=lambda item: (item[1].casefold(), item[0])
            )
        ],
        products=[
            _option(id_value, label)
            for id_value, label in sorted(
                record.products.items(), key=lambda item: (item[1].casefold(), item[0])
            )
        ],
        companies=[
            _option(id_value, label)
            for id_value, label in sorted(
                record.companies.items(), key=lambda item: (item[1].casefold(), item[0])
            )
        ],
        sources=[
            ComplianceSource(
                id=source.id,
                label=source.label,
                url=source.url,
                quote=source.quote,
                page_index=source.page_index,
                document_id=source.document_id,
                twin_id=source.twin_id,
            )
            for source in sorted(record.sources, key=lambda source: source.id)
        ],
        reference=record.reference,
        in_workspace=record.in_workspace,
    )


def _record_text(record: ComplianceDocument) -> str:
    values: list[str] = [record.id, record.title, record.description, *record.countries]
    values.extend(record.industries)
    values.extend(record.twins.values())
    values.extend(record.products.values())
    values.extend(record.companies.values())
    for source in record.sources:
        values.extend(value for value in (source.label, source.url, source.quote) if value)
    if record.reference:
        values.extend(str(value) for value in record.reference.values())
    return " ".join(values).casefold()


def _matches(
    record: ComplianceDocument,
    *,
    q: str | None,
    company_id: uuid.UUID | None = None,
    product_id: uuid.UUID | None = None,
    twin_id: uuid.UUID | None = None,
    country: str | None = None,
    document_type: DocumentType | None = None,
    industry: str | None = None,
) -> bool:
    if q and not record.search_matched and q.casefold() not in _record_text(record):
        return False
    if company_id is not None and str(company_id) not in record.companies:
        return False
    if product_id is not None and str(product_id) not in record.products:
        return False
    if twin_id is not None and str(twin_id) not in record.twins:
        return False
    if country is not None:
        normalized = country_key(country)
        if normalized is None or (
            normalized not in record.countries
            and not (normalized in EU and "EU" in record.countries)
        ):
            return False
    if document_type is not None and record.document_type != document_type:
        return False
    if industry is not None and industry.casefold() not in {
        value.casefold() for value in record.industries
    }:
        return False
    return True


def _page(
    db: Session,
    identity: Identity,
    records: list[ComplianceDocument],
    *,
    page: int,
    page_size: int,
    pdf_first: bool = False,
) -> ComplianceSearchResponse:
    records.sort(key=lambda record: (
        pdf_first and (record.reference or {}).get("kind") != "pdf",
        record.title.casefold(), record.id,
    ))
    total = len(records)
    offset = (page - 1) * page_size
    selected = records[offset : offset + page_size]
    hydrate_quotes(db, identity.workspace_id, selected)
    return ComplianceSearchResponse(
        items=[_item(record) for record in selected],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.get("/search", response_model=ComplianceSearchResponse)
def search_compliance(
    scope: str | None = Query(default=None),
    q: str | None = Query(default=None, max_length=200),
    company_id: uuid.UUID | None = Query(default=None),
    product_id: uuid.UUID | None = Query(default=None),
    twin_id: uuid.UUID | None = Query(default=None),
    country: str | None = Query(default=None, max_length=120),
    document_type: DocumentType | None = Query(default=None),
    industry: Literal["machinery", "electrical", "textiles", "unclassified"] | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=10, ge=1, le=50),
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> ComplianceSearchResponse:
    if scope == "all":
        raise APIError(
            400,
            "invalid_parameter",
            "Global compliance browsing is not available; submit an explicit reference search.",
            {},
        )
    if scope not in {None, "deals"}:
        raise APIError(400, "invalid_parameter", "Invalid compliance scope", {})
    normalized_q = q.strip() if q and q.strip() else None
    normalized_country = country.strip() if country and country.strip() else None
    records = collect_documents(
        db,
        identity.workspace_id,
        q=normalized_q,
    )
    records = [
        record
        for record in records
        if record.in_workspace
        and (industry != "unclassified" or not record.industries)
        and _matches(
            record,
            q=normalized_q,
            company_id=company_id,
            product_id=product_id,
            twin_id=twin_id,
            country=normalized_country,
            document_type=document_type,
            industry=industry if industry != "unclassified" else None,
        )
    ]
    return _page(db, identity, records, page=page, page_size=page_size)


@router.get("/filters", response_model=ComplianceFiltersResponse)
def compliance_filters(
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> ComplianceFiltersResponse:
    records = [
        record
        for record in collect_documents(db, identity.workspace_id)
        if record.in_workspace
    ]
    companies: dict[str, str] = {}
    products: dict[str, str] = {}
    twins: dict[str, str] = {}
    countries: set[str] = set()
    for record in records:
        companies.update(record.companies)
        products.update(record.products)
        twins.update(record.twins)
        countries.update(record.countries)
    return ComplianceFiltersResponse(
        companies=[
            _option(id_value, label)
            for id_value, label in sorted(
                companies.items(), key=lambda item: (item[1].casefold(), item[0])
            )
        ],
        products=[
            _option(id_value, label)
            for id_value, label in sorted(
                products.items(), key=lambda item: (item[1].casefold(), item[0])
            )
        ],
        twins=[
            _option(id_value, label)
            for id_value, label in sorted(
                twins.items(), key=lambda item: (item[1].casefold(), item[0])
            )
        ],
        countries=[_option(country, market_label(country)) for country in sorted(countries)],
    )


def _library_reference(reference: dict[str, Any]) -> bool:
    if reference.get("kind") == "pdf":
        return True
    title = str(reference.get("title") or "").casefold()
    source = reference.get("source", [])
    path = urlsplit(source[1]).path.casefold() if (
        isinstance(source, (list, tuple)) and len(source) > 1 and isinstance(source[1], str)
    ) else ""
    return (
        not title.endswith("准入查询") and "常见问题" not in title
        and "/access-to-markets/" not in path
        and not any(part.startswith("faq") for part in path.split("/"))
    )


def search_reference_documents(
    db: Session,
    identity: Identity,
    *,
    q: str | None,
    country: str | None,
    industry: str | None,
    page: int,
    page_size: int,
    official: bool = False,
) -> ComplianceSearchResponse:
    records = collect_documents(
        db,
        identity.workspace_id,
        q=q,
    )
    if official:
        market = country_key(country)
        sector = industry.casefold() if industry else None
        projected = []
        for record in records:
            variants = [
                (scope != market, reference)
                for (scope, kind), reference in record.official_variants.items()
                if (sector is None or kind in (None, sector))
                and (market is None or scope == market or (scope == "EU" and market in EU))
                and _library_reference(reference)
            ]
            if variants:
                _, primary = min(variants, key=lambda item: item[0])
                projected.append(replace(
                    record, reference=primary, title=str(primary.get("title") or record.title),
                    description=str(primary.get("detail") or primary.get("scope") or ""),
                ))
        records = [record for record in projected if _matches(record, q=q)]
    else:
        records = [
            record for record in records if _matches(record, q=q, country=country, industry=industry)
        ]
    return _page(db, identity, records, page=page, page_size=page_size, pdf_first=official)
