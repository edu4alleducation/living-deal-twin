from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Query
from pydantic import StringConstraints
from sqlalchemy.orm import Session

from app.api.compliance_search import (
    ComplianceLibraryItem,
    ComplianceSearchResponse,
    Industry,
    _reference_entries,
    deduplicate_references,
)
from app.api.schemas import StrictModel
from app.auth import Identity, get_current_identity
from app.db.session import get_db
from app.errors import APIError
from app.services.compliance_selections import add_saved_reference
from app.services.mutations import require_editor

router = APIRouter(prefix="/api/v1/compliance/library", tags=["compliance library"])

ReferenceId = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=256),
]


class ComplianceReferenceSaveRequest(StrictModel):
    reference_id: ReferenceId


class ComplianceReferenceSaveResponse(StrictModel):
    item: ComplianceLibraryItem
    already_added: bool


@router.get("/references", response_model=ComplianceSearchResponse)
def compliance_references(
    q: str | None = Query(default=None, max_length=200),
    country: str | None = Query(default=None, max_length=120),
    industry: Industry | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=10, ge=1, le=50),
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> ComplianceSearchResponse:
    normalized_q = q.strip() if q and q.strip() else None
    references = deduplicate_references(
        _reference_entries(
            db,
            identity.workspace_id,
            q=normalized_q,
            country=country,
            industry=industry,
        )
    )
    offset = (page - 1) * page_size
    return ComplianceSearchResponse(
        items=references[offset : offset + page_size],
        total=len(references),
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
    item = next(
        (
            reference
            for reference in _reference_entries(
                db,
                identity.workspace_id,
                q=None,
                country=None,
                industry=None,
            )
            if reference.id == body.reference_id
        ),
        None,
    )
    if item is None:
        raise APIError(404, "not_found", "Compliance reference not found", {})

    if item.in_workspace:
        return ComplianceReferenceSaveResponse(item=item, already_added=True)

    added = add_saved_reference(db, identity.workspace_id, body.reference_id)
    db.commit()
    item.in_workspace = True
    return ComplianceReferenceSaveResponse(item=item, already_added=not added)
