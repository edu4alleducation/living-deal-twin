"""Review and save workspace company and product records."""

from __future__ import annotations

import unicodedata
from typing import Annotated, Literal
from uuid import UUID, uuid4

from pydantic import Field, StrictInt, StringConstraints, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.schemas import StrictModel
from app.auth import Identity
from app.db.models import Company, Product, Workspace
from app.errors import APIError
from app.services.company_knowledge import visible_partner
from app.services.delivery import lock_workspace

Kind = Literal["company", "product"]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]
Region = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Z]{2}$")]
SKU = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
FieldKey = Literal[
    "company_name",
    "jurisdiction",
    "description",
    "registration",
    "address",
    "market",
    "language",
    "industry",
    "website",
    "phone",
    "email",
    "product_model",
    "product_name",
    "capability",
    "certificate",
    "rated_flow",
    "rated_head",
    "rated_power",
    "voltage",
    "material",
]
FieldValue = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
RECORDS = "reviewed_records"
DEFAULT_INSPECTION_MINUTES = 60
COMPANY_DETAILS = {"registration", "address", "market", "language"}
COMPANY_PROFILE_DETAILS = COMPANY_DETAILS | {"industry", "website", "phone", "email"}
PRODUCT_DETAILS = {
    "capability",
    "certificate",
    "rated_flow",
    "rated_head",
    "rated_power",
    "voltage",
    "material",
}


class Citation(StrictModel):
    field: FieldKey
    value: FieldValue
    file_id: UUID
    page: int = Field(ge=1, le=24)
    quote: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=650)]


class RecordFile(StrictModel):
    id: UUID
    filename: str
    url: str


class RecordSummary(StrictModel):
    id: UUID
    name: str
    jurisdiction: str | None = None
    description: str | None = None
    manufacturer_id: UUID | None = None
    sku: str | None = None
    revision: int = 1
    fields: dict[str, str] = Field(default_factory=dict)
    sources: list[Citation] = Field(default_factory=list)
    files: list[RecordFile] = Field(default_factory=list)
    default_inspection_minutes: int | None = None


class RecordMatches(StrictModel):
    items: list[RecordSummary]


class ReviewInput(StrictModel):
    id: UUID | None = None
    revision: int | None = Field(default=None, ge=1)
    name: Name
    fields: dict[FieldKey, FieldValue] = Field(default_factory=dict, max_length=16)
    file_ids: list[UUID] = Field(default_factory=list, max_length=10)
    sources: list[Citation] = Field(default_factory=list, max_length=32)

    @model_validator(mode="after")
    def require_review_revision(self):
        if (self.id is None) != (self.revision is None):
            raise ValueError("A record revision is required when updating an existing record")
        return self


class CompanyReviewInput(ReviewInput):
    jurisdiction: Region | None = None
    description: FieldValue | None = None
    our_company: bool = False
    clear_fields: set[FieldKey] = Field(default_factory=set, max_length=8)
    default_inspection_minutes: StrictInt | None = Field(default=None, ge=1, le=1440)


class ProductReviewInput(ReviewInput):
    manufacturer_id: UUID
    sku: SKU


def normalize(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def registry_item(workspace: Workspace, record_id: UUID) -> dict:
    return (workspace.setup or {}).get(RECORDS, {}).get(str(record_id), {})


def inspection_minutes(registry: dict | None) -> int:
    value = (registry or {}).get("default_inspection_minutes")
    return value if type(value) is int and 1 <= value <= 1440 else DEFAULT_INSPECTION_MINUTES


def workspace_record(
    db: Session,
    workspace_id: UUID,
    kind: Kind,
    record_id: UUID,
) -> Company | Product:
    model = Company if kind == "company" else Product
    row = db.scalar(select(model).where(model.workspace_id == workspace_id, model.id == record_id))
    if row is None:
        raise APIError(404, "not_found", "找不到该公司或产品。")
    return row


def describe(workspace: Workspace, row: Company | Product) -> RecordSummary:
    registry = registry_item(workspace, row.id)
    shared = {
        "id": row.id,
        "revision": registry.get("revision", 1),
        "fields": registry.get("fields", {}),
        "files": registry.get("files", []),
        "sources": registry.get("sources", []),
    }
    if isinstance(row, Company):
        return RecordSummary(
            **shared,
            name=row.legal_name,
            jurisdiction=row.jurisdiction,
            description=row.description,
            default_inspection_minutes=inspection_minutes(registry) if row.is_our_company else None,
        )
    return RecordSummary(
        **shared,
        name=row.name,
        sku=row.sku,
        manufacturer_id=row.manufacturer_company_id,
    )


def company_matches(db: Session, workspace_id: UUID, name: str) -> list[Company]:
    key = normalize(name)
    return [
        row
        for row in db.scalars(
            select(Company).where(
                Company.workspace_id == workspace_id,
                visible_partner(db),
            ).order_by(Company.id)
        )
        if normalize(row.legal_name) == key
    ]


def product_matches(
    db: Session,
    workspace_id: UUID,
    sku: str,
    manufacturer_id: UUID,
) -> list[Product]:
    key = normalize(sku)
    return [
        row
        for row in db.scalars(
            select(Product)
            .where(
                Product.workspace_id == workspace_id,
                Product.manufacturer_company_id == manufacturer_id,
            )
            .order_by(Product.id)
        )
        if normalize(row.sku) == key
    ]


def confirm(
    db: Session,
    actor: Identity,
    body: CompanyReviewInput | ProductReviewInput,
    *,
    commit: bool = True,
) -> RecordSummary:
    from app.services.workspace_record_files import apply_files

    workspace = lock_workspace(db, actor)
    is_company = isinstance(body, CompanyReviewInput)
    row = (
        workspace_record(
            db,
            workspace.id,
            "company" if is_company else "product",
            body.id,
        )
        if body.id is not None
        else None
    )
    old = registry_item(workspace, row.id) if row is not None else {}
    revision = old.get("revision", 1)
    if row is not None and body.revision != revision:
        raise APIError(409, "record_changed", "该记录已有更新，请重新核对后保存。")

    updates: dict[str, str | None] = dict(body.fields)
    cleared_fields = set()
    inspection_default = old.get("default_inspection_minutes")
    if isinstance(body, CompanyReviewInput):
        jurisdiction = body.jurisdiction
        description = body.description
        if isinstance(row, Company):
            if "jurisdiction" not in body.model_fields_set:
                jurisdiction = row.jurisdiction
            if "description" not in body.model_fields_set:
                description = row.description
        own = row.is_our_company if isinstance(row, Company) else body.our_company
        if own and actor.role != "owner":
            raise APIError(403, "owner_required", "只有工作区所有者可以设置本公司资料。")
        if "default_inspection_minutes" in body.model_fields_set:
            if not own:
                raise APIError(422, "invalid_record_fields", "默认验收时长仅可在本公司资料中设置。")
            inspection_default = body.default_inspection_minutes
        if (body.fields.keys() | body.clear_fields) - COMPANY_PROFILE_DETAILS:
            raise APIError(422, "invalid_record_fields", "公司资料包含不适用的字段。")
        if body.fields.keys() & body.clear_fields:
            raise APIError(422, "invalid_record_fields", "同一个公司字段不能同时填写和清除。")
        cleared_fields = body.clear_fields
        updates.update(dict.fromkeys(cleared_fields))
        matches = company_matches(db, workspace.id, body.name)
        if row is None and own:
            matches.extend(
                db.scalars(
                    select(Company).where(
                        Company.workspace_id == workspace.id,
                        Company.is_our_company.is_(True),
                    )
                )
            )
        conflicts = [
            candidate
            for candidate in matches
            if candidate.id != body.id
            and (
                candidate.is_our_company
                and own
                or candidate.jurisdiction is None
                or jurisdiction is None
                or candidate.jurisdiction == jurisdiction
            )
        ]
        if conflicts and (
            row is None or row.legal_name != body.name or row.jurisdiction != jurisdiction
        ):
            raise APIError(
                409,
                "matching_company",
                "找到同名公司，请先核对并选择现有记录。",
                {"matches": [str(item.id) for item in conflicts]},
            )
        if row is None:
            row = Company(id=uuid4(), workspace_id=workspace.id, is_our_company=own)
            db.add(row)
        row.legal_name = body.name
        row.jurisdiction = jurisdiction
        row.description = description
        updates.update(company_name=body.name, jurisdiction=jurisdiction, description=description)
    else:
        workspace_record(db, workspace.id, "company", body.manufacturer_id)
        if body.fields.keys() - PRODUCT_DETAILS:
            raise APIError(422, "invalid_record_fields", "产品资料包含不适用的字段。")
        conflicts = [
            candidate
            for candidate in product_matches(db, workspace.id, body.sku, body.manufacturer_id)
            if candidate.id != body.id
        ]
        if conflicts and (row is None or row.sku != body.sku):
            raise APIError(
                409,
                "matching_product",
                "找到相同型号，请先核对并选择现有产品。",
                {"matches": [str(item.id) for item in conflicts]},
            )
        if row is None:
            row = Product(
                id=uuid4(),
                workspace_id=workspace.id,
                manufacturer_company_id=body.manufacturer_id,
                attributes_json={},
            )
            db.add(row)
        elif row.manufacturer_company_id != body.manufacturer_id:
            raise APIError(422, "invalid_manufacturer", "现有产品的制造商不可在这里修改。")
        row.sku = body.sku
        row.name = body.name
        row.attributes_json = {**row.attributes_json, **body.fields}
        updates.update(product_model=body.sku, product_name=body.name)

    db.flush()
    registry = apply_files(db, actor, row, body, old, updates)
    effective = {**old.get("fields", {}), **body.fields}
    for key in cleared_fields:
        effective.pop(key, None)
    setup = dict(workspace.setup or {})
    if isinstance(row, Company) and row.is_our_company:
        profile = dict(setup.get("profile", {}))
        for key in cleared_fields:
            if key == "industry":
                profile[key] = {"value": "", "sources": []}
            else:
                profile.pop(key, None)
        for key, value in body.fields.items():
            profile[key] = {
                "value": value,
                "sources": [
                    {
                        "document_id": source["file_id"],
                        "filename": next(
                            file["filename"]
                            for file in registry["files"]
                            if file["id"] == source["file_id"]
                        ),
                        "page": source["page"],
                        "quote": source["quote"],
                        "url": next(
                            file["url"]
                            for file in registry["files"]
                            if file["id"] == source["file_id"]
                        ),
                    }
                    for source in registry["sources"]
                    if source["field"] == key
                ],
            }
        setup["profile"] = profile
    setup[RECORDS] = {
        **setup.get(RECORDS, {}),
        str(row.id): {**registry, "fields": effective, "revision": revision + 1 if old else 1},
    }
    if inspection_default is not None:
        setup[RECORDS][str(row.id)]["default_inspection_minutes"] = inspection_default
    if body.id is not None and not old:
        setup[RECORDS][str(row.id)]["revision"] = 2
    workspace.setup = setup
    if isinstance(row, Product) and body.id is not None:
        from app.services.evidence_investigation import catalog_changed

        catalog_changed(db, actor, row.id)
    if commit:
        db.commit()
    return describe(workspace, row)
