"""Assess a workspace enquiry and hold the reviewed inputs until approval."""

from dataclasses import dataclass, field
from uuid import UUID

from pydantic import TypeAdapter, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import Identity
from app.config import Settings
from app.db.models import Deal, Finding, Product, Requirement, Workspace
from app.db.workspace_files import WorkspaceFile
from app.errors import APIError
from app.integrations.compliance_library import Scan
from app.integrations.due_diligence import Check
from app.integrations.feishu_documents import (
    DocumentClause, Enquiry, Measurement, classify_website_rfq, create_enquiry,
)
from app.integrations.providers import ProviderClient, ProviderItem, ProviderResult
from app.services.documents import ParsedEvidence, parse_enquiry_pdf
from app.services.enquiry_intake import prepare_enquiry
from app.services.product_documents import current_documents


@dataclass
class EnquiryInputs:
    enquiry: Enquiry
    research: ProviderResult[ProviderItem]
    product_ids: list[UUID]
    document_ids: list[UUID]
    checks: list[Check] | None = None
    catalog_reports: dict[UUID, Measurement | DocumentClause] = field(default_factory=dict)
    simulated: bool = False
    compliance_scan: Scan | None = None
    workflow_key: str | None = None


inputs_adapter = TypeAdapter(EnquiryInputs)


def _documents(db: Session, actor: Identity, product_ids: list[UUID]) -> list[UUID]:
    return sorted({
        document.id for product_id in product_ids
        for document in current_documents(db, actor.workspace_id, product_id)
    })


def _create(
    db: Session, actor: Identity, file: WorkspaceFile, inputs: EnquiryInputs,
    *, parsed: ParsedEvidence | None = None,
) -> Deal:
    products = [db.get(Product, product_id) for product_id in inputs.product_ids]
    if any(product is None or product.workspace_id != actor.workspace_id for product in products):
        raise APIError(409, "assessment_stale", "产品资料已变更，请重新评估。")
    if _documents(db, actor, inputs.product_ids) != inputs.document_ids:
        raise APIError(409, "assessment_stale", "产品资料已变更，请重新评估。")
    return create_enquiry(
        db, actor, file.id, file.filename, file.data, parsed or parse_enquiry_pdf(file.data),
        inputs.enquiry, inputs.research, checks=inputs.checks,
        catalog_product=products[0] if products else None,
        other_catalog_products=tuple(products[1:]), catalog_reports=inputs.catalog_reports,
        simulated=inputs.simulated, compliance_scan=inputs.compliance_scan,
        workflow_key=inputs.workflow_key,
        confirmed_in_website=True,
    )


def approved_enquiry_deal(db: Session, workspace_id: UUID, digest: str) -> Deal | None:
    previous = db.scalars(select(WorkspaceFile).where(
        WorkspaceFile.workspace_id == workspace_id,
        WorkspaceFile.digest == digest,
        WorkspaceFile.assessment["status"].as_string() == "approved",
        WorkspaceFile.private_to.is_(None),
    ).order_by(WorkspaceFile.created_at)).all()
    for document in previous:
        deal = db.get(Deal, UUID(document.assessment["deal_id"]))
        if deal and deal.workspace_id == workspace_id and deal.lifecycle_state == "active":
            return deal
    return None


def _mark_approved(file: WorkspaceFile, twin: Deal) -> None:
    entry = {"kind": "deal", "id": str(twin.id)}
    if entry not in file.links:
        file.links = [*file.links, entry]
    file.private_to = None
    file.assessment = {
        key: value for key, value in (file.assessment or {}).items() if key != "inputs"
    } | {"status": "approved", "deal_id": str(twin.id), "title": twin.title}


def assess_file(
    db: Session, settings: Settings, actor: Identity, provider: ProviderClient,
    file: WorkspaceFile, workspace: Workspace, *, enquiry: Enquiry | None = None,
    workflow_key: str | None = None, parsed: ParsedEvidence | None = None,
) -> dict:
    previous = file.assessment or {}
    if previous.get("deal_id"):
        return previous
    if enquiry is None and previous.get("status") == "ready":
        try:
            inputs = inputs_adapter.validate_python(previous.get("inputs"))
        except ValidationError:
            pass
        else:
            enquiry = inputs.enquiry
            workflow_key = workflow_key or inputs.workflow_key
    parsed = parsed or parse_enquiry_pdf(file.data)
    if enquiry is None:
        purpose, enquiry = (
            classify_website_rfq(provider, parsed) if parsed.passage else ("other", None)
        )
        if purpose != "enquiry" or enquiry is None:
            file.assessment = {"status": "needs_input", "purpose": purpose}
            return file.assessment
    research, prepared = prepare_enquiry(db, settings, actor, provider, parsed, enquiry, workspace)
    products = (prepared.get("catalog_product"), *prepared.get("other_catalog_products", ()))
    ids = [product.id for product in products if product is not None]
    inputs = EnquiryInputs(
        enquiry=enquiry, research=research, product_ids=ids, document_ids=_documents(db, actor, ids),
        checks=prepared.get("checks"), catalog_reports=prepared.get("catalog_reports") or {},
        simulated=bool(prepared.get("simulated")), compliance_scan=prepared.get("compliance_scan"),
        workflow_key=workflow_key,
    )
    with db.begin_nested() as preview:
        twin = _create(db, actor, file, inputs, parsed=parsed)
        db.flush()
        requirements = list(db.scalars(select(Requirement.label).where(Requirement.deal_id == twin.id)))
        findings = [
            {"kind": item.kind, "status": item.status, "explanation": item.explanation}
            for item in db.scalars(select(Finding).where(Finding.deal_id == twin.id, Finding.is_current.is_(True)))
        ]
        assessment = {
            "status": "ready", "title": twin.title, "buyer": enquiry.buyer,
            "market": enquiry.country, "requirements": requirements, "findings": findings,
            "products": [{"id": str(product.id), "name": product.sku} for product in products if product],
            "sources": [item.source_url for item in research.items if item.source_url] + [
                item.source_url
                for check in inputs.checks or []
                for source in (check.source, *check.additional_sources)
                if source
                for item in source.items if item.source_url
            ],
        }
        preview.rollback()
    file.assessment = {**assessment, "inputs": inputs_adapter.dump_python(inputs, mode="json")}
    return file.assessment


def approve_file(db: Session, actor: Identity, file: WorkspaceFile, title: str | None = None) -> Deal:
    draft = file.assessment or {}
    if deal_id := draft.get("deal_id"):
        twin = db.get(Deal, UUID(deal_id))
        if twin is None or twin.workspace_id != actor.workspace_id:
            raise APIError(409, "enquiry_deal_unavailable", "此询盘关联的商机已不可用。")
        return twin
    if draft.get("status") != "ready":
        raise APIError(409, "enquiry_assessment_required", "请先评估询盘。")
    twin = approved_enquiry_deal(db, file.workspace_id, file.digest)
    if twin is None:
        twin = _create(db, actor, file, inputs_adapter.validate_python(draft["inputs"]))
        if title:
            twin.title = title
    _mark_approved(file, twin)
    return twin
