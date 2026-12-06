"""Build and save preparation scoped to the accepted order and release."""

from collections import Counter
from datetime import date
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import Identity
from app.config import get_settings
from app.db.models import Company, Deal, Requirement, Workspace, utc_now
from app.db.workflows import EvidenceDocument
from app.errors import APIError
from app.services import delivery, delivery_receipts, quote_catalogue
from app.services.shipment_compliance import provisioned_demo
from app.services.delivery_preparation_models import (
    DeliveryPreparation,
    DispatchDraft,
    DispatchIssue,
    InspectionChecklist,
    InspectionItem,
    PackageItem,
    ShipmentLine,
    ShipmentPackage,
)
from app.services.documents import parse_pdf
from app.services.purchase_schedule import buyer_delivery_parties_payload


def accepted_offer(record: delivery.DeliveryRecord):
    if record.order and record.order.quotation_document_id:
        return next((offer for offer in record.sales_offers
                     if record.order.quotation_document_id in offer.documents.values()), None)
    return None


def seller_address(db: Session, deal: Deal, seller: Company | None) -> str:
    from app.services.company_knowledge import company_profile

    profile = company_profile(db, deal.workspace_id, deal.manufacturer_company_id)
    address = profile.get("details", {}).get("address", {}).get("value", "")
    if address:
        return address
    workspace = db.get(Workspace, deal.workspace_id)
    if seller and workspace and quote_catalogue.is_hualan(workspace, seller) and provisioned_demo(db, deal):
        return "7 Yonggang Works Road, Ningbo, China"
    return ""


def _parties(db: Session, deal: Deal) -> tuple[str, str, str]:
    seller = db.get(Company, deal.manufacturer_company_id)
    return (seller.legal_name if seller else "", delivery_receipts._order_buyer(db, deal) or "",
            seller_address(db, deal, seller))


def dispatch_logo(db: Session, deal: Deal) -> bytes | None:
    seller = db.get(Company, deal.manufacturer_company_id)
    workspace = db.get(Workspace, deal.workspace_id)
    return quote_catalogue.logo(workspace, seller) if workspace and seller else None


def _procedure_options(db: Session, deal: Deal) -> dict[UUID, str]:
    return dict(db.execute(select(EvidenceDocument.id, EvidenceDocument.filename).where(
        EvidenceDocument.workspace_id == deal.workspace_id, EvidenceDocument.deal_id == deal.id,
        EvidenceDocument.review_state == "accepted",
    ).order_by(EvidenceDocument.filename).limit(200)).all())


def suggest_inspection(db: Session, deal: Deal, plan: delivery.DeliveryPlan) -> InspectionChecklist:
    scope = (Requirement.deal_id == deal.id, Requirement.workspace_id == deal.workspace_id)
    replaced = select(Requirement.supersedes_id).where(*scope, Requirement.supersedes_id.is_not(None))
    requirements = db.scalars(select(Requirement).where(
        *scope, Requirement.id.not_in(replaced),
        Requirement.review_status.in_(["accepted", "legacy"]),
        Requirement.applicability == "applicable",
        (Requirement.type == "technical") |
        Requirement.rule_type.in_(["documented_minimum_performance", "documented_product_specification"]),
    ).order_by(Requirement.label, Requirement.id)).all()
    performance = []
    for requirement in requirements:
        model = (requirement.rule_inputs_json.get("model") or "").upper()
        if isinstance(plan, delivery.DeliveryRelease) and model and model not in plan.items:
            continue
        performance.append(InspectionItem(
            title="性能与测试记录", instruction=requirement.label[:500], requirement_id=requirement.id,
        ))
    items = performance or [InspectionItem(
        title="性能与测试记录", instruction="核对本批适用的性能测试结果和记录。",
    )]
    for document_id, filename in _procedure_options(db, deal).items():
        name = filename.casefold().replace(" ", "-").replace("_", "-")
        if any(term in name for term in ("inspection-plan", "inspection-procedure", "witness-test", "验收方案", "验收规程")):
            items.append(InspectionItem(
                title="验收规程", instruction=f"按 {filename} 核对验收步骤、见证点及放行条件。"[:500],
                procedure_document_id=document_id,
            ))
    return InspectionChecklist(items=_full_inspection_items(items))


def _full_inspection_items(items: list[InspectionItem]) -> list[InspectionItem]:
    return [
        InspectionItem(title="型号与数量", instruction="按本批订单核对型号、铭牌和交付数量。"),
        InspectionItem(title="外观与附件", instruction="检查设备外观，并核对随货附件和资料。"),
        InspectionItem(title="运行检查", instruction="按适用验收规程检查启停和运行情况。"),
        *items[:56],
        InspectionItem(title="最终复核", instruction="确认本批检查记录完整，需跟进的事项已记录。"),
    ]


def _inspection_for_review(db: Session, deal: Deal, plan: delivery.DeliveryPlan) -> InspectionChecklist:
    saved = plan.inspection_checklist
    if not saved or not saved.items:
        return suggest_inspection(db, deal, plan)
    if not plan.actual.get("inspection") and len(saved.items) <= 56 and all(
        not item.title and item.requirement_id and item.result == "pending" for item in saved.items
    ):
        technical = [item.model_copy(update={"title": "性能与测试记录"}) for item in saved.items]
        return saved.model_copy(update={"items": _full_inspection_items(technical)})
    return saved


def _order_scope(db: Session, deal: Deal, record: delivery.DeliveryRecord):
    if not record.order:
        return None
    document = delivery_receipts.reviewed_document(db, deal, record.order.confirmation_document_id)
    if not document:
        return None
    try:
        return delivery_receipts.verify_order_document(db, deal, document, get_settings())
    except APIError as error:
        if error.status_code != 422:
            raise
        return None


def _defaults(db: Session, deal: Deal, record: delivery.DeliveryRecord, plan: delivery.DeliveryPlan) -> DispatchDraft:
    seller, _, address = _parties(db, deal)
    offer = accepted_offer(record)
    terms = offer.terms if offer else None
    scope = _order_scope(db, deal, record)
    enquiry = db.scalar(select(buyer_delivery_parties_payload(deal))) or {}
    parties = {**enquiry, **(scope.delivery_parties if scope else {})}
    quantities = (plan.items if isinstance(plan, delivery.DeliveryRelease)
                  else {line.sku.upper(): line.quantity for line in terms.lines} if terms
                  else scope.quantities if scope else {})
    priced = {line.sku.upper(): line for line in terms.lines} if terms else {}
    actual = plan.actual.get("dispatch")
    dispatch_date = None
    if actual and actual.outcome == "dispatched":
        dispatch_date = actual.actual_date or (
            actual.actual_at.astimezone(ZoneInfo("Asia/Shanghai")).date() if actual.actual_at else None
        )
    if dispatch_date is None and plan.last_assignment:
        dispatch_date = plan.last_assignment.freight.departure.astimezone(ZoneInfo("Asia/Shanghai")).date()
    return DispatchDraft(
        seller_address=address,
        shipper=seller,
        buyer_address=parties.get("buyer_address", ""),
        ship_to_address=parties.get("ship_to_address", ""),
        consignee=parties.get("consignee", ""),
        carrier=terms.freight.option.carrier if terms and terms.freight and terms.freight.option else "",
        order_reference=scope.reference if scope else "",
        currency=terms.currency if terms else None,
        delivery_term=terms.delivery_term if terms else "",
        delivery_place=terms.delivery_place if terms else "",
        payment_terms=(f"{terms.deposit_percent}% advance. "
                       f"{100 - terms.deposit_percent}% against "
                       f"{'shipment documents' if terms.balance_due == 'shipment_documents' else 'factory inspection'}.")
                      if terms else "",
        # The accepted freight charge covers the order once.
        freight_charge=(terms.freight.charge if terms and terms.freight
                        and (not record.releases or plan is min(record.releases, key=lambda item: item.number))
                        else None),
        dispatch_date=dispatch_date,
        lines=[ShipmentLine(
            sku=sku.upper(), description=(priced[sku.upper()].description or sku) if sku.upper() in priced else sku,
            quantity=quantity, unit_price=priced[sku.upper()].unit_price if sku.upper() in priced else None,
        ) for sku, quantity in quantities.items()],
    )


def _with_current_defaults(db: Session, deal: Deal, record: delivery.DeliveryRecord,
                           plan: delivery.DeliveryPlan) -> DispatchDraft:
    defaults = _defaults(db, deal, record, plan)
    if not plan.dispatch_draft:
        return defaults
    return plan.dispatch_draft.model_copy(update={
        name: getattr(defaults, name) for name in DISPATCH_FIELDS
        if name not in {"packages", "lines"} and not getattr(plan.dispatch_draft, name)
    })


def view(db: Session, deal: Deal, release_number: int | None) -> DeliveryPreparation:
    record = delivery.record_for(deal)
    if not record.order:
        raise APIError(409, "order_confirmation_required", "请先确认买方已接受。")
    plan = delivery.release_plan(record, release_number)
    offer = accepted_offer(record)
    planned_departure = plan.last_assignment.freight.departure if plan.last_assignment else None
    return DeliveryPreparation(
        revision=deal.revision,
        inspection=_inspection_for_review(db, deal, plan),
        dispatch=_with_current_defaults(db, deal, record, plan),
        quotation_reference=offer.reference if offer else (
            plan.dispatch_issues[-1].quotation_reference if plan.dispatch_issues else ""),
        locked_prices=offer is not None,
        locked_freight=bool(offer and offer.terms.freight),
        planned_dispatch_date=(planned_departure.astimezone(ZoneInfo("Asia/Shanghai")).date()
                               if planned_departure else None),
        issues=plan.dispatch_issues,
        procedures=_procedure_options(db, deal),
    )


def read_packing_sheet(data: bytes, shipment: DispatchDraft) -> list[ShipmentPackage]:
    parsed = parse_pdf(data)
    if parsed.incomplete_pages:
        raise APIError(422, "invalid_packing_sheet", "请重新导出含完整包装行的包装表 PDF。")
    return read_packing_rows([line for _, text in parsed.pages for line in text.splitlines()], shipment)


def read_packing_rows(rows: list[str], shipment: DispatchDraft) -> list[ShipmentPackage]:
    packages = []
    references = set()
    fields = ("mark", "kind", "length_cm", "width_cm", "height_cm", "net_kg", "gross_kg")
    try:
        for line in rows:
            label, _, content = line.strip().replace("：", ":", 1).partition(":")
            label = label.casefold()
            if label in {"purchase order", "采购订单编号"}:
                references.add(content.strip().casefold())
            if label not in {"package", "包装"}:
                continue
            *values, sku, quantity, serials = (part.strip() for part in content.split("|"))
            if not all(values) or not (sku and quantity) or len(packages) >= 60:
                raise ValueError("Missing package fields")
            item = PackageItem(sku=sku.upper(), quantity=quantity, serials=serials)
            packages.append(ShipmentPackage(**dict(zip(fields, values, strict=True)), items=[item]))
    except ValueError as exc:
        raise APIError(422, "invalid_packing_sheet", "请核对包装表的尺寸、重量、型号和数量。") from exc
    if not packages or len({pack.mark.casefold() for pack in packages}) != len(packages):
        raise APIError(422, "invalid_packing_sheet", "请使用含独立包装标记和完整包装行的包装表 PDF。")
    quantities: Counter[str] = Counter()
    for pack in packages:
        for item in pack.items:
            quantities[item.sku] += item.quantity
    if (not shipment.lines or quantities != Counter({line.sku.upper(): line.quantity for line in shipment.lines})
            or (shipment.order_reference and references and references != {shipment.order_reference.casefold()})):
        raise APIError(422, "packing_sheet_order_mismatch", "包装表的型号和数量须与本批订单一致。")
    return packages


def save_inspection(db: Session, deal: Deal, actor: Identity, record: delivery.DeliveryRecord,
                    plan: delivery.DeliveryPlan, checklist: InspectionChecklist) -> None:
    inspection = plan.actual.get("inspection")
    if inspection and inspection.outcome == "passed":
        raise APIError(409, "inspection_already_passed", "验收已交接，可查看已保存的清单。")
    allowed = {item.requirement_id for item in suggest_inspection(db, deal, plan).items}
    allowed.update(item.requirement_id for item in (plan.inspection_checklist or InspectionChecklist()).items)
    procedures = _procedure_options(db, deal)
    if any((item.requirement_id and item.requirement_id not in allowed)
           or (item.procedure_document_id and item.procedure_document_id not in procedures)
           for item in checklist.items):
        raise APIError(422, "inspection_source_unavailable", "请选择本订单的要求及已核对的程序文件。")
    if checklist.reviewed and not checklist.items:
        raise APIError(422, "inspection_checklist_empty", "请先添加验收项目。")
    if any(item.result == "failed" and not item.observation for item in checklist.items):
        raise APIError(422, "inspection_observation_required", "请填写未通过项目的观察记录。")
    approved_now = checklist.reviewed and not (plan.inspection_checklist and plan.inspection_checklist.reviewed)
    plan.inspection_checklist = checklist
    ready = inspection_checklist_ready(plan)
    summary = "已确认验收清单" if approved_now else "已保存验收核对"
    follow_up = "验收项目已核对，可以在右侧记录验收结果。" if ready else "请继续核对剩余验收项目。"
    delivery.save(db, deal, record, delivery.Receipt(
        actor=actor.user_id, at=utc_now(), text=summary), "delivery.inspection_checklist_saved",
        chat_details={"summary": summary, "follow_up": follow_up,
                      **({"release_number": plan.number} if isinstance(plan, delivery.DeliveryRelease) else {})})


def inspection_checklist_ready(plan: delivery.DeliveryPlan) -> bool:
    checklist = plan.inspection_checklist
    return bool(checklist and checklist.reviewed and checklist.items and all(
        item.result in {"passed", "not_applicable"} for item in checklist.items
    ))


DISPATCH_FIELDS = {
    "seller_address": "卖方地址", "buyer_address": "买方地址", "currency": "币种",
    "dispatch_date": "发运日期", "delivery_term": "贸易术语", "delivery_place": "约定交货地点",
    "lines": "本批货物", "packages": "装箱明细",
}


def missing_dispatch_fields(draft: DispatchDraft) -> list[str]:
    return [field for field in DISPATCH_FIELDS if not getattr(draft, field)]


def _document_contents(draft: DispatchDraft) -> DispatchDraft:
    return draft.model_copy(update={
        "packages": [package.model_copy(update={"checked": False}) for package in draft.packages],
    })


def _matches_issued_documents(plan: delivery.DeliveryPlan, draft: DispatchDraft) -> bool:
    issues = plan.dispatch_issues
    return bool(issues and not issues[-1].provisional
                and _document_contents(issues[-1].shipment) == _document_contents(draft))


def dispatch_documents_ready(plan: delivery.DeliveryPlan) -> bool:
    return bool(plan.dispatch_draft and _matches_issued_documents(plan, plan.dispatch_draft))


def packing_verified(plan: delivery.DeliveryPlan) -> bool:
    draft = plan.dispatch_draft
    return bool(draft and draft.packages and all(package.checked for package in draft.packages))


def _validate_issue(draft: DispatchDraft) -> None:
    if fields := missing_dispatch_fields(draft):
        raise APIError(422, "dispatch_fields_required", "请补齐标出的发运资料。", {"fields": fields})
    if any(not line.description or not line.sku or line.unit_price is None for line in draft.lines):
        raise APIError(422, "dispatch_prices_required", "请核对每项货物的型号、品名和成交单价。")
    marks = {package.mark.casefold() for package in draft.packages}
    if len(marks) != len(draft.packages):
        raise APIError(422, "dispatch_duplicate_marks", "每件包装需使用独立的包装标记。")
    quantities = Counter()
    for package in draft.packages:
        if not all((package.mark, package.kind, package.length_cm, package.width_cm, package.height_cm,
                    package.net_kg, package.gross_kg, package.items)):
            raise APIError(422, "dispatch_package_required", "请补齐每件包装的标记、类型、尺寸、净重、毛重及内容。")
        for item in package.items:
            if item.sku:
                quantities[item.sku.upper()] += item.quantity
            elif not item.description:
                raise APIError(422, "dispatch_accessory_description", "请填写无独立报价的随箱物品名称。")
    if quantities != Counter({line.sku.upper(): line.quantity for line in draft.lines}):
        raise APIError(422, "dispatch_package_quantity_mismatch", "包装内的型号及数量须与本批发运明细一致。")


def materialize_issue(*, deal_id: UUID, plan: delivery.DeliveryPlan, draft: DispatchDraft,
                      seller: str, buyer: str, quotation_reference: str, issued_on: date,
                      provisional: bool = False, reference_prefix: str = "", logo: bytes | None = None) -> DispatchIssue:
    """Shared by the live issue action and curated delivery examples."""
    if not provisional:
        if not seller.strip() or not buyer.strip():
            raise APIError(422, "dispatch_parties_required", "请补齐买卖双方的公司名称。")
        _validate_issue(draft)
    from app.services import delivery_preparation_pdf

    number = len(plan.dispatch_issues) + 1
    release = plan.number if isinstance(plan, delivery.DeliveryRelease) else None
    prefix = reference_prefix or f"HPS-{deal_id.hex[:12].upper()}"
    suffix = f"-B{release:02}" if release is not None else ""
    issue = DispatchIssue(
        number=number, reference=f"{prefix}{suffix}-{number:02}", issued_on=issued_on,
        release_number=release, seller=seller, buyer=buyer, quotation_reference=quotation_reference,
        shipment=draft, provisional=provisional,
    )
    # Exercise both renderers before recording the document version.
    for kind in ("invoice", "packing-list"):
        delivery_preparation_pdf.render(issue, kind, logo=logo)
    return issue


def save_dispatch(db: Session, deal: Deal, actor: Identity, record: delivery.DeliveryRecord,
                  plan: delivery.DeliveryPlan, draft: DispatchDraft, *, issue: bool, announce: bool = True) -> None:
    offer = accepted_offer(record)
    effective = _defaults(db, deal, record, plan)
    expected = {line.sku.upper(): line.quantity for line in effective.lines}
    submitted = {line.sku.upper(): line.quantity for line in draft.lines}
    if (len(submitted) != len(draft.lines) or (expected and expected != submitted)):
        raise APIError(422, "dispatch_order_scope_mismatch", "发运明细必须与本批已确认的订单型号和数量一致。")
    if offer:
        prices = {line.sku.upper(): line.unit_price for line in effective.lines}
        draft = draft.model_copy(update={
            "currency": effective.currency,
            **({"freight_charge": effective.freight_charge} if offer.terms.freight else {}),
            "lines": [line.model_copy(update={"unit_price": prices.get(line.sku.upper())}) for line in draft.lines],
        })
    prior = plan.dispatch_draft
    documents_match = _matches_issued_documents(plan, draft)
    if not documents_match:
        draft = _document_contents(draft)
    now = utc_now()
    plan.dispatch_draft = draft
    summary = "已保存发运资料"
    follow_up = "核对发运资料后，可以生成商业发票和装箱单。"
    if documents_match:
        follow_up = "装箱已核对，可以在提货后记录发运。" if packing_verified(plan) else "请继续核对剩余包装。"
        if prior is not None and prior != draft and _document_contents(prior) == _document_contents(draft):
            summary = "已保存装箱核对"
    if issue:
        inspection = plan.actual.get("inspection")
        if plan.dispatch_documents_required and (not inspection or inspection.outcome != "passed"):
            raise APIError(409, "dispatch_before_inspection", "请先记录验收通过，再生成发运单据。")
        if len(plan.dispatch_issues) >= 30:
            raise APIError(409, "dispatch_issue_limit", "本批发运单据已达版本上限。")
        seller, buyer, _ = _parties(db, deal)
        packet = materialize_issue(
            deal_id=deal.id, plan=plan, draft=draft, seller=seller, buyer=buyer,
            quotation_reference=offer.reference if offer else "", issued_on=now.astimezone(ZoneInfo("Asia/Shanghai")).date(),
            logo=dispatch_logo(db, deal),
        )
        plan.dispatch_issues.append(packet)
        summary = f"已生成商业发票及装箱单 · {packet.reference}"
        follow_up = ("装箱已核对，可以在提货后记录发运。" if packing_verified(plan)
                     else "请按装箱单逐件核对右侧包装。")
    delivery.save(db, deal, record, delivery.Receipt(actor=actor.user_id, at=now, text=summary),
                  "delivery.dispatch_documents_issued" if issue else
                  "delivery.dispatch_preparation_saved" if announce else "delivery.dispatch_packing_imported",
                  chat_details={"summary": summary, "follow_up": follow_up,
                                **({"release_number": plan.number} if isinstance(plan, delivery.DeliveryRelease) else {})})
