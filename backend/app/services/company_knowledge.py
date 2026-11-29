"""Workspace-scoped company knowledge backed by persisted profile metadata and PDFs.

Profile metadata lives alongside the workspace's other knowledge configuration.
Document bytes and quoted passages use the existing private evidence store.
"""

from __future__ import annotations

from copy import deepcopy
from uuid import UUID

from sqlalchemy import String, case, cast, exists, func, select
from sqlalchemy.orm import Session

from app.db.models import Company, DealParty, Evidence, Workspace
from app.db.workflows import EvidenceDocument
from app.errors import APIError

COMPANY_KNOWLEDGE_KEY = "company_knowledge"
HIDDEN_PARTNER_COMPANY_IDS = "hidden_partner_company_ids"


def visible_partner(db: Session):
    archived = Workspace.setup[HIDDEN_PARTNER_COMPANY_IDS]
    if db.get_bind().dialect.name == "sqlite":
        values = func.json_each(
            case((func.json_type(archived) == "array", archived), else_="[]")
        )
    else:
        values = func.json_array_elements_text(
            case((func.json_typeof(archived) == "array", archived), else_=func.json_build_array())
        )
    identifiers = values.table_valued("value", joins_implicitly=True)
    return ~exists(
        select(1)
        .select_from(Workspace, identifiers)
        .where(
            Workspace.id == Company.workspace_id,
            func.replace(identifiers.c.value, "-", "")
            == func.replace(cast(Company.id, String), "-", ""),
        )
        .correlate(Company)
    )


def company_profile(db: Session, workspace_id: UUID, company_id: UUID) -> dict:
    company = db.scalar(
        select(Company.id).where(
            Company.workspace_id == workspace_id,
            Company.id == company_id,
        )
    )
    if company is None:
        raise APIError(404, "not_found", "Company not found", {})
    profiles = db.scalar(
        select(Workspace.setup[COMPANY_KNOWLEDGE_KEY]).where(
            Workspace.id == workspace_id,
        )
    )
    return company_profile_from_registry(profiles, company_id)


def company_profile_from_registry(profiles: object, company_id: UUID) -> dict:
    profile = profiles.get(str(company_id)) if isinstance(profiles, dict) else None
    return deepcopy(profile) if isinstance(profile, dict) else {}


def company_records(
    db: Session,
    workspace_id: UUID,
    company_id: UUID,
    collection: str,
    status: str | None = None,
    *,
    profile: dict | None = None,
) -> list[dict]:
    if profile is None:
        profile = company_profile(db, workspace_id, company_id)
    items = profile.get(collection, [])
    if not isinstance(items, list):
        return []
    records = [item for item in items if isinstance(item, dict)]
    if collection == "claims":
        records = [item for item in records if status is None or item.get("status") == status]
    if collection in {"claims", "documents"}:
        for item in records:
            item["subject"] = {"type": "company", "id": str(company_id)}
    if collection == "documents":
        records = [item for item in records if isinstance(item.get("latest_version"), dict)]
        ids = []
        for item in records:
            try:
                ids.append(UUID(item["latest_version"]["id"]))
            except (KeyError, TypeError, ValueError):
                continue
        accessible = (
            set(
                db.scalars(
                    select(EvidenceDocument.id).where(
                        EvidenceDocument.workspace_id == workspace_id,
                        EvidenceDocument.id.in_(ids),
                        _company_party(workspace_id, company_id),
                    )
                )
            )
            if ids
            else set()
        )
        records = [
            item
            for item in records
            if str(item.get("latest_version", {}).get("id")) in {str(value) for value in accessible}
        ]
    return records


def _company_party(workspace_id: UUID, company_id: UUID):
    return exists(
        select(DealParty.id).where(
            DealParty.workspace_id == workspace_id,
            DealParty.company_id == company_id,
            DealParty.deal_id == EvidenceDocument.deal_id,
        )
    )


def company_document(
    db: Session,
    workspace_id: UUID,
    company_id: UUID,
    document_id: UUID,
) -> EvidenceDocument:
    records = company_records(db, workspace_id, company_id, "documents")
    if not any(
        str(item.get("latest_version", {}).get("id")) == str(document_id) for item in records
    ):
        raise APIError(404, "not_found", "Company document not found", {})
    document = db.scalar(
        select(EvidenceDocument).where(
            EvidenceDocument.workspace_id == workspace_id,
            EvidenceDocument.id == document_id,
            _company_party(workspace_id, company_id),
        )
    )
    if document is None:
        raise APIError(404, "not_found", "Company document not found", {})
    return document


def company_for_document(db: Session, workspace_id: UUID, document_id: UUID) -> UUID:
    profiles = db.scalar(
        select(Workspace.setup[COMPANY_KNOWLEDGE_KEY]).where(
            Workspace.id == workspace_id,
        )
    )
    for key, profile in profiles.items() if isinstance(profiles, dict) else []:
        if not isinstance(profile, dict):
            continue
        records = profile.get("documents", [])
        if isinstance(records, list) and any(
            isinstance(item, dict)
            and isinstance(item.get("latest_version"), dict)
            and item["latest_version"].get("id") == str(document_id)
            for item in records
        ):
            try:
                company_id = UUID(key)
            except (TypeError, ValueError):
                continue
            company_document(db, workspace_id, company_id, document_id)
            return company_id
    raise APIError(404, "not_found", "Company document not found", {})


def company_evidence(
    db: Session, workspace_id: UUID, company_id: UUID, evidence_id: UUID
) -> Evidence:
    document = company_document(db, workspace_id, company_id, evidence_id)
    evidence = db.scalar(
        select(Evidence).where(
            Evidence.workspace_id == workspace_id,
            Evidence.id == evidence_id,
            Evidence.deal_id == document.deal_id,
        )
    )
    if evidence is None:
        raise APIError(404, "not_found", "Company evidence not found", {})
    return evidence
