from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from sqlalchemy.orm import Session

from app.api.compliance_search import ComplianceLibraryItem, _item
from app.api.providers import get_provider_client
from app.api.schemas import StrictModel
from app.auth import Identity, get_current_identity
from app.db.models import Workspace
from app.db.session import get_db
from app.integrations.providers import ProviderClient
from app.services import workspace_compliance
from app.services import workspace_record_files as record_files
from app.services import workspace_records as records
from app.services.documents import MAX_PDF_BYTES, parse_enquiry_pdf
from app.services.mutations import require_editor

router = APIRouter(prefix="/workspace/records")


class RecordFileReviewInput(StrictModel):
    kind: Literal["company", "product", "compliance"]
    file_id: UUID


@router.get("/company/matches", response_model=records.RecordMatches)
def company_matches(
    name: str = Query(min_length=1, max_length=255),
    identity: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
) -> records.RecordMatches:
    workspace = db.get(Workspace, identity.workspace_id)
    return records.RecordMatches(
        items=[
            records.describe(workspace, row)
            for row in records.company_matches(db, workspace.id, name)
        ]
    )


@router.get("/product/matches", response_model=records.RecordMatches)
def product_matches(
    sku: str = Query(min_length=1, max_length=100),
    manufacturer_id: UUID = Query(),
    identity: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
) -> records.RecordMatches:
    workspace = db.get(Workspace, identity.workspace_id)
    return records.RecordMatches(
        items=[
            records.describe(workspace, row)
            for row in records.product_matches(db, workspace.id, sku, manufacturer_id)
        ]
    )


@router.get("/{kind}/{record_id}", response_model=records.RecordSummary)
def workspace_record(
    kind: records.Kind,
    record_id: UUID,
    identity: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
) -> records.RecordSummary:
    row = records.workspace_record(db, identity.workspace_id, kind, record_id)
    return records.describe(db.get(Workspace, identity.workspace_id), row)


@router.post("/company", response_model=records.RecordSummary)
def confirm_company_record(
    body: records.CompanyReviewInput,
    identity: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
) -> records.RecordSummary:
    return records.confirm(db, identity, body)


@router.post("/product", response_model=records.RecordSummary)
def confirm_product_record(
    body: records.ProductReviewInput,
    identity: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
) -> records.RecordSummary:
    return records.confirm(db, identity, body)


@router.post("/review", response_model=record_files.FileReview)
def review_record_file(
    body: RecordFileReviewInput,
    identity: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    provider: ProviderClient = Depends(get_provider_client),
) -> record_files.FileReview:
    return record_files.review_file(db, identity, body.kind, body.file_id, provider)


@router.post("/compliance", response_model=ComplianceLibraryItem)
def confirm_compliance_pdf(
    body: workspace_compliance.CompliancePdfInput,
    identity: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
) -> ComplianceLibraryItem:
    return _item(workspace_compliance.confirm(db, identity, body))


@router.post("/compliance/preview", response_model=record_files.CompliancePreview)
def preview_compliance_upload(
    file: UploadFile = File(),
    identity: Identity = Depends(get_current_identity),
    provider: ProviderClient = Depends(get_provider_client),
) -> record_files.CompliancePreview:
    require_editor(identity)
    parsed = parse_enquiry_pdf(file.file.read(MAX_PDF_BYTES + 1))
    return record_files.preview_compliance(parsed, provider)


@router.post("/compliance/pdf", response_model=ComplianceLibraryItem)
def publish_compliance_upload(
    title: Annotated[records.Name, Form()],
    file: UploadFile = File(),
    jurisdiction: Annotated[records.Region | None, Form()] = None,
    description: str = Form(default="", max_length=1200),
    identity: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
) -> ComplianceLibraryItem:
    require_editor(identity)
    filename = (file.filename or "资料.pdf").replace("\\", "/").rsplit("/", 1)[-1][:180]
    fields = workspace_compliance.CompliancePdfFields(
        title=title, jurisdiction=jurisdiction, description=description,
    )
    return _item(workspace_compliance.confirm_upload(
        db, identity, fields, filename, file.file.read(MAX_PDF_BYTES + 1),
    ))
