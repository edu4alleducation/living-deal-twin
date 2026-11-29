from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from pydantic import Field, StringConstraints
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.compliance_search import (
    ComplianceLibraryItem,
    ComplianceSearchResponse,
    _item,
    search_reference_documents,
)
from app.api.schemas import StrictModel
from app.auth import Identity, get_current_identity
from app.db.models import Deal
from app.db.session import get_db
from app.errors import APIError
from app.services.compliance_documents import collect_documents, hydrate_quotes
from app.services.compliance_selections import (
    add_saved_reference,
    lock_workspace,
    set_document_links,
)
from app.services.mutations import require_editor

router = APIRouter(prefix="/api/v1/compliance/library", tags=["compliance library"])

ReferenceId = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=256),
]


class ComplianceReferenceSaveRequest(StrictModel):
    reference_id: ReferenceId
    twin_ids: list[uuid.UUID] = Field(default_factory=list)


class ComplianceReferenceLinksRequest(StrictModel):
    reference_id: ReferenceId
    twin_ids: list[uuid.UUID]


class ComplianceReferenceSaveResponse(StrictModel):
    item: ComplianceLibraryItem
    already_added: bool


class ComplianceReferenceLinksResponse(StrictModel):
    item: ComplianceLibraryItem


def _resolve_document(db: Session, identity: Identity, reference_id: str):
    records = collect_documents(db, identity.workspace_id)
    for record in records:
        if reference_id == record.id or reference_id in record.aliases:
            return records, record
    raise APIError(404, "not_found", "Compliance reference not found", {})


def _validate_twins(db: Session, identity: Identity, twin_ids: list[uuid.UUID]) -> list[uuid.UUID]:
    normalized = list(dict.fromkeys(twin_ids))
    if not normalized:
        return []
    available = set(
        db.scalars(
            select(Deal.id).where(
                Deal.workspace_id == identity.workspace_id,
                Deal.id.in_(normalized),
            )
        )
    )
    if available != set(normalized):
        raise APIError(404, "not_found", "One or more Twin records were not found", {})
    return normalized


def _current_twin_ids(record) -> list[uuid.UUID]:
    if record.link_override is not None:
        return list(record.link_override)
    values: list[uuid.UUID] = []
    for value in record.twins:
        try:
            values.append(uuid.UUID(value))
        except ValueError:
            continue
    return values


@router.get("/references", response_model=ComplianceSearchResponse)
def compliance_references(
    q: str | None = Query(default=None, max_length=200),
    country: str | None = Query(default=None, max_length=120),
    industry: str | None = Query(default=None, max_length=120),
    official: bool = Query(default=False),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=10, ge=1, le=50),
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> ComplianceSearchResponse:
    normalized_q = q.strip() if q and q.strip() else None
    normalized_country = country.strip() if country and country.strip() else None
    normalized_industry = industry.strip() if industry and industry.strip() else None
    if not official and normalized_q is None and normalized_country is None and normalized_industry is None:
        return ComplianceSearchResponse(items=[], total=0, page=page, page_size=page_size)
    return search_reference_documents(
        db,
        identity,
        q=normalized_q,
        country=normalized_country,
        industry=normalized_industry,
        official=official,
        page=page,
        page_size=page_size,
    )


@router.post("/references", response_model=ComplianceReferenceSaveResponse)
def save_compliance_reference(
    body: ComplianceReferenceSaveRequest,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> ComplianceReferenceSaveResponse:
    require_editor(identity)
    lock_workspace(db, identity.workspace_id)
    _records, record = _resolve_document(db, identity, body.reference_id)
    twin_ids = _validate_twins(db, identity, body.twin_ids)
    already_added = record.in_workspace
    if not already_added:
        add_saved_reference(db, identity.workspace_id, record.id)
        # A first save with the default [] is deliberately a general reference.
        set_document_links(db, identity.workspace_id, record.id, twin_ids)
    elif twin_ids:
        merged = list(dict.fromkeys([*_current_twin_ids(record), *twin_ids]))
        set_document_links(db, identity.workspace_id, record.id, merged)
    db.commit()
    refreshed = next(
        item
        for item in collect_documents(db, identity.workspace_id)
        if item.id == record.id
    )
    hydrate_quotes(db, identity.workspace_id, [refreshed])
    return ComplianceReferenceSaveResponse(item=_item(refreshed), already_added=already_added)


@router.put("/references/links", response_model=ComplianceReferenceLinksResponse)
def update_compliance_links(
    body: ComplianceReferenceLinksRequest,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> ComplianceReferenceLinksResponse:
    require_editor(identity)
    lock_workspace(db, identity.workspace_id)
    _records, record = _resolve_document(db, identity, body.reference_id)
    if not record.in_workspace:
        raise APIError(404, "not_found", "Compliance reference is not in this workspace", {})
    twin_ids = _validate_twins(db, identity, body.twin_ids)
    set_document_links(db, identity.workspace_id, record.id, twin_ids)
    db.commit()
    refreshed = next(
        item
        for item in collect_documents(db, identity.workspace_id)
        if item.id == record.id
    )
    hydrate_quotes(db, identity.workspace_id, [refreshed])
    return ComplianceReferenceLinksResponse(item=_item(refreshed))
