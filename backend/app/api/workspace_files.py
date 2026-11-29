from datetime import datetime
from hashlib import sha256
from typing import Annotated, Literal
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, UploadFile
from fastapi.responses import Response
from pydantic import Field, StringConstraints
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.api.routes import _get_deal
from app.api.schemas import StrictModel
from app.auth import Identity, get_current_identity
from app.config import Settings, get_settings
from app.db.models import Company, Product
from app.db.session import get_db
from app.db.workspace_files import WorkspaceFile, WorkspaceFolder
from app.errors import APIError
from app.services.conversations import lock_workspace
from app.services.documents import MAX_PDF_BYTES, parse_enquiry_pdf
from app.services.mutations import require_editor

router = APIRouter(prefix="/api/v1/files", tags=["workspace files"])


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
    if row is None or row.workspace_id != actor.workspace_id or row.private_to not in (None, actor.user_id):
        raise APIError(404, "workspace_file_not_found", "文件不可用。")
    return row


def file_view(row: WorkspaceFile) -> FileView:
    return FileView(
        id=row.id, filename=row.filename, folder_id=row.folder_id, created_at=row.created_at,
        links=row.links, assessment={k: v for k, v in row.assessment.items() if k != "inputs"} if row.assessment else None,
    )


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


@router.post("/folders", response_model=FolderView, status_code=201)
def create_folder(
    body: FolderCreate, actor: Identity = Depends(get_current_identity), db: Session = Depends(get_db),
):
    require_editor(actor)
    lock_workspace(db, actor.workspace_id)
    get_folder(db, actor, body.parent_id)
    row = WorkspaceFolder(workspace_id=actor.workspace_id, **body.model_dump())
    db.add(row)
    db.flush()
    result = FolderView(id=row.id, **body.model_dump())
    db.commit()
    return result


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
    parse_enquiry_pdf(data)
    filename = (file.filename or "资料.pdf").replace("\\", "/").rsplit("/", 1)[-1][:180]
    lock_workspace(db, actor.workspace_id)
    get_folder(db, actor, folder_id)
    row = WorkspaceFile(
        workspace_id=actor.workspace_id, uploaded_by=actor.user_id, folder_id=folder_id,
        filename=filename, digest=sha256(data).hexdigest(), data=data, links=[],
        private_to=actor.user_id if private_draft else None,
    )
    db.add(row)
    db.flush()
    result = file_view(row)
    db.commit()
    return result


@router.patch("/{file_id}", response_model=FileView)
def move_file(
    file_id: UUID, body: FileMove, actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
    require_editor(actor)
    lock_workspace(db, actor.workspace_id)
    row = get_workspace_file(db, actor, file_id)
    get_folder(db, actor, body.folder_id)
    row.folder_id = body.folder_id
    result = file_view(row)
    db.commit()
    return result


@router.put("/{file_id}/links", response_model=FileView)
def link_file(
    file_id: UUID, body: WorkspaceFileLink, actor: Identity = Depends(get_current_identity),
    db: Session = Depends(get_db),
):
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
    result = file_view(row)
    db.commit()
    return result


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
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)] | None = None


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
):
    from app.services.enquiry_drafts import approve_file

    require_editor(actor)
    lock_workspace(db, actor.workspace_id)
    row = get_workspace_file(db, actor, file_id)
    approve_file(db, actor, row, body.title)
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
