"""Publish a reviewed team compliance PDF and its workspace associations."""

from __future__ import annotations

from hashlib import sha256
from typing import Annotated
from uuid import UUID

from pydantic import Field, StringConstraints
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.schemas import StrictModel
from app.auth import Identity
from app.db.models import Company, Deal, Product, Workspace, utc_now
from app.db.workspace_files import WorkspaceFile
from app.errors import APIError
from app.services.compliance_documents import (
    COMPLIANCE_UPLOADS,
    ComplianceDocument,
    canonical_document_id,
    collect_documents,
    hydrate_quotes,
)
from app.services.compliance_selections import set_document_links
from app.services.delivery import lock_workspace
from app.services.documents import ParsedEvidence, parse_enquiry_pdf
from app.services.workspace_record_files import excerpt, link_file_to_record, workspace_pdf
from app.services.workspace_records import Name, Region


class CompliancePdfFields(StrictModel):
    title: Name
    jurisdiction: Region | None = None
    description: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1200)] = ""
    twin_ids: list[UUID] = Field(default_factory=list, max_length=20)
    company_ids: list[UUID] = Field(default_factory=list, max_length=20)
    product_ids: list[UUID] = Field(default_factory=list, max_length=20)


class CompliancePdfInput(CompliancePdfFields):
    file_id: UUID


def confirm(db: Session, actor: Identity, body: CompliancePdfInput) -> ComplianceDocument:
    workspace = lock_workspace(db, actor)
    file, parsed = workspace_pdf(db, actor, body.file_id)
    return _publish(db, actor, body, workspace, file, parsed)


def confirm_upload(
    db: Session, actor: Identity, body: CompliancePdfFields, filename: str, data: bytes
) -> ComplianceDocument:
    parsed = parse_enquiry_pdf(data)
    workspace = lock_workspace(db, actor)
    digest = sha256(data).hexdigest()
    existing = (workspace.setup or {}).get(COMPLIANCE_UPLOADS, {}).get(
        canonical_document_id(digest=digest), {}
    )
    file_id = existing.get("workspace_file_id")
    file = db.scalar(select(WorkspaceFile).where(
        WorkspaceFile.id == UUID(file_id), WorkspaceFile.workspace_id == workspace.id,
    )) if file_id else None
    if file is None:
        file = WorkspaceFile(
            workspace_id=workspace.id, uploaded_by=actor.user_id, filename=filename,
            digest=digest, data=data, links=[],
        )
        db.add(file)
        db.flush()
    return _publish(db, actor, body, workspace, file, parsed)


def _publish(
    db: Session, actor: Identity, body: CompliancePdfFields, workspace: Workspace,
    file: WorkspaceFile, parsed: ParsedEvidence,
) -> ComplianceDocument:
    file.private_to = None
    associations = (
        (Deal, "deal", body.twin_ids),
        (Company, "company", body.company_ids),
        (Product, "product", body.product_ids),
    )
    for model, kind, ids in associations:
        if not ids:
            continue
        available = set(
            db.scalars(
                select(model.id).where(
                    model.workspace_id == workspace.id,
                    model.id.in_(ids),
                )
            )
        )
        if available != set(ids):
            raise APIError(404, "not_found", "关联记录不在此工作区。")
        for identifier in available:
            link_file_to_record(file, kind, identifier)

    document_id = canonical_document_id(digest=file.digest)
    setup = dict(workspace.setup or {})
    documents = dict(setup.get(COMPLIANCE_UPLOADS, {}))
    old = documents.get(document_id, {})
    quote = excerpt(parsed)
    documents[document_id] = {
        "title": body.title,
        "detail": body.description,
        "jurisdiction": body.jurisdiction,
        "workspace_file_id": str(file.id),
        "filename": file.filename,
        "reviewed_by": str(actor.user_id),
        "reviewed_at": utc_now().isoformat(),
        "quote": quote.quote if quote else None,
        "page_index": quote.page - 1 if quote else None,
        "company_ids": list(
            dict.fromkeys([*old.get("company_ids", []), *map(str, body.company_ids)])
        ),
        "product_ids": list(
            dict.fromkeys([*old.get("product_ids", []), *map(str, body.product_ids)])
        ),
    }
    workspace.setup = {**setup, COMPLIANCE_UPLOADS: documents}
    db.flush()
    if body.twin_ids:
        current = next(
            record for record in collect_documents(db, workspace.id) if record.id == document_id
        )
        set_document_links(
            db, workspace.id, document_id, [*map(UUID, current.twins), *body.twin_ids]
        )
    result = next(
        record for record in collect_documents(db, workspace.id) if record.id == document_id
    )
    hydrate_quotes(db, workspace.id, [result])
    db.commit()
    return result
