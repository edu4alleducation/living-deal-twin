from datetime import datetime
from hashlib import sha256
from typing import Annotated, Literal
from urllib.parse import quote
from uuid import UUID, uuid5

from fastapi import APIRouter, Depends, File, Form, UploadFile
from fastapi.responses import Response
from pydantic import Field, StringConstraints
from sqlalchemy import String, cast, or_, select
from sqlalchemy.orm import Session

from app.api.routes import _get_deal
from app.api.schemas import StrictModel
from app.auth import Identity, get_current_identity
from app.config import Settings, get_settings
from app.db.models import Company, Product, Workspace
from app.db.session import get_db
from app.db.workspace_files import WorkspaceFile, WorkspaceFolder
from app.errors import APIError
from app.services.compliance_documents import COMPLIANCE_UPLOADS
from app.services.conversations import lock_workspace
from app.services.documents import MAX_PDF_BYTES, parse_enquiry_pdf
from app.services.mutations import require_editor

router = APIRouter(prefix="/api/v1/files", tags=["workspace files"])
CompanyFileCategory = Literal["compliance", "risk", "product", "other"]
COMPANY_FOLDERS: dict[CompanyFileCategory, str] = {
    "compliance": "合规资料",
    "risk": "风险资料",
    "product": "产品资料",
    "other": "其他文件",
}


class FolderCreate(StrictModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    parent_id: UUID | None = None


class FolderView(FolderCreate):
    id: UUID


class WorkspaceFileLink(StrictModel):
    kind: Literal["deal", "company", "product"]
    id: UUID


class FileMove(StrictModel):
    folder_id: UUID | None


class FileView(StrictModel):
    id: UUID
    filename: str
    folder_id: UUID | None
    created_at: datetime
    links: list[WorkspaceFileLink] = Field(default_factory=list)
    assessment: dict | None = None


class FileList(StrictModel):
    folders: list[FolderView]
    files: list[FileView]


def get_folder(db: Session, actor: Identity, folder_id: UUID | None) -> WorkspaceFolder | None:
    if folder_id is None:
        return None
    row = db.get(WorkspaceFolder, folder_id)
    if row is None or row.workspace_id != actor.workspace_id:
        raise APIError(404, "folder_not_found", "文件夹不可用。")
    return row


def get_workspace_file(db: Session, actor: Identity, file_id: UUID) -> WorkspaceFile:
    row = db.get(WorkspaceFile, file_id)
    if (
        row is None
        or row.workspace_id != actor.workspace_id
        or row.private_to not in (None, actor.user_id)
    ):
        raise APIError(404, "workspace_file_not_found", "文件不可用。")
    return row


def file_view(row: WorkspaceFile) -> FileView:
    assessment = (
        {key: value for key, value in row.assessment.items() if key != "inputs"}
        if row.assessment else None
    )
    return FileView(
        id=row.id, filename=row.filename, folder_id=row.folder_id, created_at=row.created_at,
        links=row.links, assessment=assessment,
    )


@router.get("/folders/{folder_id}/path", response_model=list[FolderView])
def folder_path(
    folder_id: UUID,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
) -> list[FolderView]:
    path = []
    visited = set()
    while folder_id is not None:
        if folder_id in visited:
            raise APIError(409, "invalid_folder_path", "文件夹路径不可用。")
        visited.add(folder_id)
        row = get_folder(db, actor, folder_id)
        path.append(FolderView(id=row.id, name=row.name, parent_id=row.parent_id))
        folder_id = row.parent_id
    return list(reversed(path))


@router.get("", response_model=FileList)
def list_files(
    folder_id: UUID | None = None,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
    get_folder(db, actor, folder_id)
    folders = db.scalars(select(WorkspaceFolder).where(
        WorkspaceFolder.workspace_id == actor.workspace_id, WorkspaceFolder.parent_id == folder_id,
    ).order_by(WorkspaceFolder.name, WorkspaceFolder.id))
    files = db.scalars(select(WorkspaceFile).where(
        WorkspaceFile.workspace_id == actor.workspace_id, WorkspaceFile.folder_id == folder_id,
        or_(WorkspaceFile.private_to.is_(None), WorkspaceFile.private_to == actor.user_id),
    ).order_by(WorkspaceFile.created_at.desc(), WorkspaceFile.id))
    return FileList(
        folders=[FolderView(id=row.id, name=row.name, parent_id=row.parent_id) for row in folders],
        files=[file_view(row) for row in files],
    )


def file_company(db: Session, actor: Identity, company_id: UUID) -> Company:
    company = db.get(Company, company_id)
    if company is None or company.workspace_id != actor.workspace_id:
        raise APIError(404, "not_found", "找不到该公司。")
    return company


def company_folder_id(company_id: UUID, category: CompanyFileCategory | None = None) -> UUID:
    root = uuid5(company_id, "workspace-company-files")
    return uuid5(root, category) if category else root


def add_company_file_associations(
    db: Session,
    actor: Identity,
    company_id: UUID,
    listing: FileList,
    category: CompanyFileCategory | None = None,
) -> FileList:
    product_ids = {
        str(identifier)
        for identifier in db.scalars(
            select(Product.id).where(
                Product.workspace_id == actor.workspace_id,
                Product.manufacturer_company_id == company_id,
            )
        )
    }
    targets = set()
    filters = []
    if category is None:
        targets.add(("company", str(company_id)))
        filters.append(cast(WorkspaceFile.links, String).contains(str(company_id)))
    if category != "compliance" and product_ids:
        targets.update(("product", identifier) for identifier in product_ids)
        filters.append(cast(WorkspaceFile.links, String).contains('"product"'))
    compliance_files = set()
    if category == "compliance":
        setup = db.get(Workspace, actor.workspace_id).setup or {}
        compliance_files = {
            UUID(record["workspace_file_id"])
            for record in setup.get(COMPLIANCE_UPLOADS, {}).values()
            if str(company_id) in record.get("company_ids", [])
            or product_ids.intersection(record.get("product_ids", []))
        }
    if compliance_files:
        filters.append(WorkspaceFile.id.in_(compliance_files))
    if not filters:
        return listing

    linked = db.scalars(
        select(WorkspaceFile).where(
            WorkspaceFile.workspace_id == actor.workspace_id,
            or_(WorkspaceFile.private_to.is_(None), WorkspaceFile.private_to == actor.user_id),
            or_(*filters),
        ).order_by(WorkspaceFile.created_at.desc(), WorkspaceFile.id)
    )
    files = {file.id: file for file in listing.files}
    for row in linked:
        if row.id in compliance_files or any(
            (link["kind"], link["id"]) in targets for link in row.links
        ):
            files.setdefault(row.id, file_view(row))
    return FileList(folders=listing.folders, files=list(files.values()))


@router.get("/company/{company_id}", response_model=FileList)
def list_company_files(
    company_id: UUID,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
    file_company(db, actor, company_id)
    root_id = company_folder_id(company_id)
    root = db.get(WorkspaceFolder, root_id)
    listing = list_files(root_id, actor, db) if root is not None else FileList(folders=[], files=[])
    categories = {company_folder_id(company_id, category) for category in COMPANY_FOLDERS}
    listing.folders = [folder for folder in listing.folders if folder.id not in categories]
    return add_company_file_associations(db, actor, company_id, listing)


@router.get("/company/{company_id}/{category}", response_model=FileList)
def list_company_category(
    company_id: UUID,
    category: CompanyFileCategory,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
    file_company(db, actor, company_id)
    folder_id = company_folder_id(company_id, category)
    if db.get(WorkspaceFolder, folder_id) is not None:
        listing = list_files(folder_id, actor, db)
    else:
        listing = FileList(folders=[], files=[])
    if category in ("compliance", "product"):
        return add_company_file_associations(db, actor, company_id, listing, category)
    return listing


@router.put("/company/{company_id}", response_model=FolderView)
@router.put("/company/{company_id}/{category}", response_model=FolderView)
def ensure_company_folder(
    company_id: UUID,
    category: CompanyFileCategory | None = None,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
    require_editor(actor)
    lock_workspace(db, actor.workspace_id)
    company = file_company(db, actor, company_id)
    root_id = company_folder_id(company_id)
    root_name = f"{company.legal_name[:108]} · 公司文件"
    root = db.get(WorkspaceFolder, root_id)
    if root is None:
        db.add(WorkspaceFolder(id=root_id, workspace_id=actor.workspace_id, name=root_name))
        db.flush()
    else:
        root_name = root.name
    folder = FolderView(id=root_id, name=root_name, parent_id=None)
    if category:
        folder = FolderView(
            id=company_folder_id(company_id, category), name=COMPANY_FOLDERS[category],
            parent_id=root_id,
        )
        if db.get(WorkspaceFolder, folder.id) is None:
            db.add(WorkspaceFolder(workspace_id=actor.workspace_id, **folder.model_dump()))
    db.commit()
    return folder


@router.post("/folders", response_model=FolderView, status_code=201)
def create_folder(
    body: FolderCreate,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
    result = create_workspace_folder(body, actor, db)
    db.commit()
    return result


def create_workspace_folder(body: FolderCreate, actor: Identity, db: Session) -> FolderView:
    require_editor(actor)
    lock_workspace(db, actor.workspace_id)
    get_folder(db, actor, body.parent_id)
    row = WorkspaceFolder(workspace_id=actor.workspace_id, **body.model_dump())
    db.add(row)
    db.flush()
    return FolderView(id=row.id, **body.model_dump())


@router.post("", response_model=FileView, status_code=201)
def upload_file(
    file: UploadFile = File(),
    folder_id: UUID | None = Form(default=None),
    private_draft: bool = Form(default=False),
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
    require_editor(actor)
    data = file.file.read(MAX_PDF_BYTES + 1)
    filename = (file.filename or "资料.pdf").replace("\\", "/").rsplit("/", 1)[-1][:180]
    result = save_workspace_pdf(db, actor, data, filename, folder_id, private_draft=private_draft)
    db.commit()
    return result


def save_workspace_pdf(
    db: Session, actor: Identity, data: bytes, filename: str, folder_id: UUID | None,
    *, private_draft: bool = False,
) -> FileView:
    require_editor(actor)
    parse_enquiry_pdf(data)
    lock_workspace(db, actor.workspace_id)
    get_folder(db, actor, folder_id)
    row = WorkspaceFile(
        workspace_id=actor.workspace_id, uploaded_by=actor.user_id, folder_id=folder_id,
        filename=filename, digest=sha256(data).hexdigest(), data=data, links=[],
        private_to=actor.user_id if private_draft else None,
    )
    db.add(row)
    db.flush()
    return file_view(row)


@router.patch("/{file_id}", response_model=FileView)
def move_file(
    file_id: UUID, body: FileMove, actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
    result = move_workspace_file(file_id, body, actor, db)
    db.commit()
    return result


def move_workspace_file(file_id: UUID, body: FileMove, actor: Identity, db: Session) -> FileView:
    require_editor(actor)
    lock_workspace(db, actor.workspace_id)
    row = get_workspace_file(db, actor, file_id)
    get_folder(db, actor, body.folder_id)
    row.folder_id = body.folder_id
    return file_view(row)


@router.put("/{file_id}/links", response_model=FileView)
def link_file(
    file_id: UUID, body: WorkspaceFileLink, actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
    result = link_workspace_file(file_id, body, actor, db)
    db.commit()
    return result


def link_workspace_file(
    file_id: UUID, body: WorkspaceFileLink, actor: Identity, db: Session,
) -> FileView:
    require_editor(actor)
    lock_workspace(db, actor.workspace_id)
    row = get_workspace_file(db, actor, file_id)
    if body.kind == "deal":
        _get_deal(db, actor, body.id)
    else:
        target = db.get(Company if body.kind == "company" else Product, body.id)
        if target is None or target.workspace_id != actor.workspace_id:
            raise APIError(404, "file_target_not_found", "关联记录不可用。")
    entry = body.model_dump(mode="json")
    if entry not in row.links:
        row.links = [*row.links, entry]
    return file_view(row)


@router.get("/{file_id}", response_model=FileView)
def read_file(
    file_id: UUID, actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
    return file_view(get_workspace_file(db, actor, file_id))


@router.get("/{file_id}/download", response_class=Response)
def download_file(
    file_id: UUID, inline: bool = False, actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
    row = get_workspace_file(db, actor, file_id)
    disposition = "inline" if inline else "attachment"
    return Response(row.data, media_type="application/pdf", headers={
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
        "Content-Disposition": f"{disposition}; filename*=UTF-8''{quote(row.filename)}",
    })


class Approval(StrictModel):
    title: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)
    ] | None = None


@router.post("/{file_id}/assess-enquiry", response_model=FileView)
def assess_enquiry(
    file_id: UUID,
    actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    from app.integrations.feishu_http import open_feishu_http
    from app.integrations.providers import ProviderClient
    from app.services.enquiry_drafts import assess_file

    require_editor(actor)
    workspace = lock_workspace(db, actor.workspace_id)
    row = get_workspace_file(db, actor, file_id)
    with open_feishu_http() as client:
        assess_file(db, settings, actor, ProviderClient(client, settings), row, workspace)
    result = file_view(row)
    db.commit()
    return result


@router.post("/{file_id}/approve-enquiry", response_model=FileView)
def approve_enquiry(
    file_id: UUID, body: Approval, actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    from app.services.compliance_retry import enqueue
    from app.services.conversations import retain_enquiry_intake
    from app.services.enquiry_drafts import approve_file
    from app.services.feishu_deal_links import link_web_deal

    require_editor(actor)
    lock_workspace(db, actor.workspace_id)
    row = get_workspace_file(db, actor, file_id)
    was_approved = (row.assessment or {}).get("status") == "approved"
    deal = approve_file(db, actor, row, body.title)
    if not was_approved and settings.feishu_due_diligence:
        enqueue(db, actor, deal, row)
    retain_enquiry_intake(db, actor, row.id, deal)
    link_web_deal(db, settings, actor, deal)
    result = file_view(row)
    db.commit()
    return result


class ApplyEvidence(StrictModel):
    deal_id: UUID
    requirement_id: UUID
    base_revision: int = Field(ge=1)


@router.post("/{file_id}/apply-evidence", response_model=FileView)
def apply_evidence(
    file_id: UUID, body: ApplyEvidence, actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db), settings: Settings = Depends(get_settings),
):
    from app.integrations.feishu_documents import apply_report
    from app.integrations.feishu_http import open_feishu_http
    from app.integrations.providers import ProviderClient
    from app.services.evidence_investigation import evidence_changed
    from app.services.mutations import require_revision

    require_editor(actor)
    lock_workspace(db, actor.workspace_id)
    row = get_workspace_file(db, actor, file_id)
    deal = _get_deal(db, actor, body.deal_id)
    if deal.lifecycle_state != "active" or deal.commercial_stage == "lost":
        raise APIError(409, "deal_closed", "此商机当前无法提交文件。")
    require_revision(deal, body.base_revision)
    with open_feishu_http() as client:
        updated, finding = apply_report(
            db, actor, deal.id, row.data, row.filename, ProviderClient(client, settings),
            requirement_id=body.requirement_id, expected_revision=body.base_revision,
        )
    evidence_changed(db, actor, updated, finding)
    target = {"kind": "deal", "id": str(updated.id)}
    if target not in row.links:
        row.links = [*row.links, target]
    row.private_to = None
    result = file_view(row)
    db.commit()
    return result
