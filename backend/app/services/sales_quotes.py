"""Author, issue and retain versioned seller quotations for a workspace deal."""

import re
from datetime import date, datetime, timedelta
from hashlib import sha256
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth import Identity
from app.db.models import (
    Company,
    Deal,
    DealEvent,
    DealParty,
    Evidence,
    Opportunity,
    Product,
    SourceSnapshot,
    Workspace,
    utc_now,
)
from app.db.workflows import EvidenceDocument
from app.db.workspace_files import WorkspaceFile
from app.errors import APIError
from app.services import delivery, sales_quote_pdf
from app.services import quote_catalogue as catalogue
from app.services.company_knowledge import company_profile
from app.services.delivery_receipts import (
    _order_buyer,
    reviewed_document,
    verify_quotation_document,
)
from app.services.documents import parse_enquiry_pdf
from app.services.mutations import lock_deal, require_revision
from app.services.purchase_schedule import MODEL
from app.services.sales_quote_models import (
    FreightOption,
    QuoteFreight,
    SalesDraft,
    SalesIssue,
    SalesLine,
    SalesOffer,
    SalesTerms,
)
from app.services.shipment_compliance import SHIPMENT_REFERENCE, provisioned_demo

ZONE = ZoneInfo("Asia/Shanghai")
MAX_VERSIONS = 30


def _case(db: Session, identity: Identity, deal_id: UUID, revision: int):
    workspace = delivery.lock_workspace(db, identity)
    deal = lock_deal(db, identity, deal_id)
    require_revision(deal, revision)
    case = delivery.case_view(db, deal)
    if case.phase not in {"review", "awaiting_buyer"} or case.blockers or case.screening_hold:
        raise APIError(409, "quote_blocked", "请先完成报价前的核验。")
    return workspace, deal, case


def _seller(db: Session, deal: Deal) -> Company:
    seller = db.scalar(
        select(Company).where(
            Company.workspace_id == deal.workspace_id,
            Company.id == deal.manufacturer_company_id,
        )
    )
    if seller is None:
        raise APIError(422, "missing_seller", "请先在我方公司补全公司资料。")
    return seller


def _intake(db: Session, deal: Deal) -> tuple[list[dict], str]:
    event = db.scalar(
        select(DealEvent)
        .where(
            DealEvent.workspace_id == deal.workspace_id,
            DealEvent.deal_id == deal.id,
            DealEvent.kind == "enquiry.purchase_schedule",
        )
        .order_by(DealEvent.revision.desc(), DealEvent.sequence.desc())
        .limit(1)
    )
    if event is None:
        return [], ""
    items = event.payload_json.get("items", [])
    if not items:
        return [], ""
    # Evidence excerpts intentionally retain individual clauses. Use the actual approved RFQ
    # to derive commercial defaults such as delivery point and separately supplied accessories.
    file = db.scalar(
        select(WorkspaceFile.data)
        .where(
            WorkspaceFile.workspace_id == deal.workspace_id,
            WorkspaceFile.assessment["deal_id"].as_string() == str(deal.id),
            WorkspaceFile.assessment["status"].as_string() == "approved",
        )
        .order_by(WorkspaceFile.created_at.desc())
        .limit(1)
    )
    if file:
        return items, parse_enquiry_pdf(file).passage or ""
    source = db.scalar(
        select(Evidence).where(
            Evidence.workspace_id == deal.workspace_id,
            Evidence.deal_id == deal.id,
            Evidence.id == UUID(items[0]["evidence_id"]),
        )
    )
    original = (
        db.scalar(
            select(Evidence.quote)
            .where(
                Evidence.workspace_id == deal.workspace_id,
                Evidence.deal_id == deal.id,
                Evidence.source_snapshot_id == source.source_snapshot_id,
                ~Evidence.summary.startswith("询盘采购明细"),
            )
            .order_by(func.length(Evidence.quote).desc(), Evidence.created_at)
            .limit(1)
        )
        if source
        else None
    )
    return items, original or ""


def _products(db: Session, deal: Deal, seller: Company) -> dict[str, Product]:
    return {
        value.sku.upper(): value
        for value in db.scalars(
            select(Product).where(
                Product.workspace_id == deal.workspace_id,
                Product.manufacturer_company_id == seller.id,
            )
        ).all()
    }


def _buyer(db: Session, deal: Deal) -> str:
    return _order_buyer(db, deal) or ""


def _reference(deal: Deal, number: int) -> str:
    return f"Q-{deal.id.hex[:12].upper()}-R{number:02d}"


def _pce_rehearsal_freight(db: Session, deal: Deal, buyer: str, terms: SalesTerms, source: str) -> QuoteFreight | None:
    if (
        buyer.casefold() != "pce deutschland gmbh"
        or terms.market != "DE"
        or terms.currency != "EUR"
        or terms.delivery_term != "DAP"
        or terms.delivery_place.casefold() != "meschede, germany"
        or [(line.sku, line.quantity) for line in terms.lines] != [("HL-F160", 2)]
        or "PCE-2612" not in SHIPMENT_REFERENCE.findall(source)
        or not provisioned_demo(db, deal)
    ):
        return None
    valid_through = utc_now().astimezone(ZONE).date() + timedelta(days=terms.validity_days or 14)
    return QuoteFreight(
        options=[FreightOption(
            carrier="PCE 演练承运方 · DAP Meschede", cost=1850, transit_days=1, valid_to=valid_through,
        )],
        selected=0,
        charge=1850,
    )


def view(db: Session, workspace: Workspace, deal: Deal) -> SalesOffer:
    seller = _seller(db, deal)
    record = delivery.record_for(deal)
    opportunity = db.get(Opportunity, deal.opportunity_id) if deal.opportunity_id else None
    buyer_market = db.scalar(
        select(Company.jurisdiction)
        .join(
            DealParty,
            (DealParty.company_id == Company.id) & (DealParty.workspace_id == Company.workspace_id),
        )
        .where(
            DealParty.workspace_id == deal.workspace_id,
            DealParty.deal_id == deal.id,
            DealParty.role == "buyer",
        )
    )
    market = catalogue.market_code(opportunity.market if opportunity else None, buyer_market)
    primary = db.get(Product, deal.product_id) if deal.product_id else None
    products = _products(db, deal, seller)
    items, source = _intake(db, deal)
    default = catalogue.markets().get(market or "")
    currency = default.currency if default else None
    quotes = {
        code: {
            sku: price.model_dump(mode="json")
            for sku, product in products.items()
            if (price := catalogue.prices(workspace, seller, product, code))
        }
        for code in catalogue.markets()
    }
    lines = {}
    for row in items or ([{"model": primary.sku, "quantity": 1}] if primary else []):
        sku = row["model"].upper()
        price = quotes.get(market or "", {}).get(sku, {})
        description = row.get("description", "")
        # Keep a sourced accessory on the relevant RFQ line, including its exact model.
        accessory = re.search(
            r"Include one\s+(.{1,140}?)\s+per pump\b",
            " ".join(source.split()),
            re.I,
        )
        if accessory and len(items) == 1:
            description = f"{description}\n1 × {accessory[1]}"[:240].strip()
        previous = lines.get(sku)
        lines[sku] = SalesLine(
            sku=sku,
            quantity=row["quantity"] + (previous.quantity if previous else 0),
            description=description,
            unit_price=price.get("unit_price"),
        )
    line_currencies = {
        quotes.get(market or "", {}).get(sku, {}).get("currency") for sku in lines
    } - {None}
    if len(line_currencies) == 1:
        currency = next(iter(line_currencies))
    for sku, line in lines.items():
        if quotes.get(market or "", {}).get(sku, {}).get("currency") != currency:
            line.unit_price = None
    destination = re.search(
        r"Delivery terms:\s*(EXW|FCA|CPT|CIP|DAP|DPU|DDP|FAS|FOB|CFR|CIF)\s+([^\r\n.]+)",
        source,
        re.I,
    )
    buyer = _buyer(db, deal)
    defaults = SalesTerms(
        market=market,
        currency=currency,
        lines=list(lines.values()),
        languages=catalogue.default_languages(market),
        delivery_term=destination[1].upper() if destination else "DAP",
        delivery_place=destination[2].strip() if destination else "",
    )
    defaults.freight = _pce_rehearsal_freight(db, deal, buyer, defaults, source)
    number = record.sales_offers[-1].number + 1 if record.sales_offers else 1
    return SalesOffer(
        base_revision=deal.revision,
        buyer=buyer,
        seller=seller.legal_name,
        reference=_reference(deal, number),
        next_number=number,
        draft=record.sales_draft,
        defaults=defaults,
        offers=record.sales_offers,
        supported_languages=list(sales_quote_pdf.languages()),
        catalogue=quotes,
        default_languages_by_market={
            code: catalogue.default_languages(code) for code in catalogue.markets()
        },
    )


def _validate(terms: SalesTerms, buyer: str, *, for_pdf: bool = False) -> None:
    if set(terms.languages) - sales_quote_pdf.languages().keys():
        raise APIError(422, "unsupported_quote_language", "请选择支持的报价语言。")
    if terms.market and terms.market not in catalogue.markets():
        raise APIError(422, "invalid_quote_market", "请选择有效的报价市场。")
    if any(not re.fullmatch(MODEL, line.sku, re.I) for line in terms.lines):
        raise APIError(422, "invalid_quote_model", "请填写有效的产品型号。")
    if for_pdf and terms.freight is not None:
        freight = terms.freight
        if freight.option is None or freight.charge is None:
            raise APIError(422, "incomplete_quote_freight", "请选定承运报价并填写运费，或移除报价运费后再生成。")
        if freight.option.valid_to < utc_now().astimezone(ZONE).date():
            raise APIError(422, "expired_quote_freight", "所选承运报价已过期，请更新或移除报价运费。")
    if for_pdf and (
        not buyer
        or not terms.currency
        or not terms.lines
        or any(line.unit_price is None for line in terms.lines)
    ):
        raise APIError(422, "incomplete_quote", "请填写买方、币种、型号、数量及每项单价。")


def verify_checks(db: Session, identity: Identity, deal_id: UUID, revision: int):
    _, deal, case = _case(db, identity, deal_id, revision)
    record = case.record
    if not record.quote and not record.quotation_verified:
        receipt = delivery.Receipt(actor=identity.user_id, at=utc_now(), text="已确认核验结果")
        record.quotation_verified = receipt
        delivery.save(db, deal, record, receipt, "delivery.quotation_checks_verified")
    return delivery.case_view(db, deal)


def save_draft(db: Session, identity: Identity, deal_id: UUID, revision: int, terms: SalesTerms):
    workspace, deal, case = _case(db, identity, deal_id, revision)
    if not case.record.quote and not case.record.quotation_verified:
        raise APIError(409, "quote_checks_required", "请先确认核验结果。")
    _validate(terms, _buyer(db, deal))
    draft = SalesDraft(
        terms=terms, catalogue_revision=catalogue.revision(workspace, deal.manufacturer_company_id)
    )
    case.record.sales_draft = draft
    receipt = delivery.Receipt(actor=identity.user_id, at=utc_now(), text="已保存报价草稿")
    delivery.save(db, deal, case.record, receipt, "delivery.sales_quote_drafted")
    return view(db, workspace, deal)


def _pdf_context(db: Session, workspace: Workspace, deal: Deal, draft: SalesDraft) -> dict:
    seller = _seller(db, deal)
    buyer = _buyer(db, deal)
    _validate(draft.terms, buyer, for_pdf=True)
    if draft.catalogue_revision != catalogue.revision(workspace, seller.id):
        raise APIError(409, "catalogue_changed", "公司报价资料已更新，请重新保存草稿并核对。")
    profile = company_profile(db, workspace.id, seller.id)
    address_field = profile.get("details", {}).get("address", {})
    address = address_field.get("value", "") if isinstance(address_field, dict) else ""
    if not address and catalogue.is_hualan(workspace, seller):
        address = "Ningbo, China"
    return {
        "seller": seller.legal_name,
        "buyer": buyer,
        "address": address,
        "logo": catalogue.logo(workspace, seller),
    }


def preview(db: Session, workspace: Workspace, deal: Deal, language: str) -> bytes:
    record = delivery.record_for(deal)
    draft = record.sales_draft
    if draft is None or language not in draft.terms.languages:
        raise APIError(404, "quote_preview_missing", "请先保存报价草稿并选择该语言。")
    number = record.sales_offers[-1].number + 1 if record.sales_offers else 1
    date = utc_now().astimezone(ZONE).date()
    return sales_quote_pdf.render(
        draft.terms,
        language,
        reference=_reference(deal, number),
        issued=date,
        valid_to=_valid_to(date, draft.terms),
        **_pdf_context(db, workspace, deal, draft),
    )


def _save_pdf(
    db: Session,
    identity: Identity,
    deal: Deal,
    ref: str,
    language: str,
    data: bytes,
    now,
    *,
    buyer_signed: bool = False,
) -> UUID:
    snapshot_id, evidence_id = uuid4(), uuid4()
    digest = sha256(data).hexdigest()
    filename = f"{ref}-buyer-signed-{language}.pdf" if buyer_signed else f"{ref}-{language}.pdf"
    parsed = parse_enquiry_pdf(data)
    db.add(
        SourceSnapshot(
            id=snapshot_id,
            workspace_id=deal.workspace_id,
            source_system="buyer_signed_quotation" if buyer_signed else "seller_quotation",
            external_id=ref,
            retrieved_at=now,
            content_sha256=digest,
            provenance="provided",
        )
    )
    db.flush()
    db.add(
        Evidence(
            id=evidence_id,
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            source_snapshot_id=snapshot_id,
            quote=parsed.passage,
            page_index=0,
            summary=f"{'买方已签署报价' if buyer_signed else '我方报价'} · {ref} · {language}",
            locator=f"PDF: {filename}",
        )
    )
    db.flush()
    db.add(
        EvidenceDocument(
            id=evidence_id,
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            digest=digest,
            filename=filename,
            local_bytes=data,
            review_state="accepted",
            reviewed_by=identity.user_id,
            created_at=now,
        )
    )
    return evidence_id


def _valid_to(issued: date, terms: SalesTerms) -> date | None:
    expiry = issued + timedelta(days=terms.validity_days) if terms.validity_days else None
    option = terms.freight.option if terms.freight else None
    return min(expiry, option.valid_to) if expiry and option else option.valid_to if option else expiry


def materialize_issue(
    db: Session,
    identity: Identity,
    deal: Deal,
    terms: SalesTerms,
    *,
    number: int,
    reference: str,
    issued_at: datetime,
    output_context: dict,
) -> SalesIssue:
    _validate(terms, output_context["buyer"], for_pdf=True)
    issued_date = issued_at.astimezone(ZONE).date()
    valid_to = _valid_to(issued_date, terms)
    recorded_at = utc_now()
    documents = {
        language: _save_pdf(
            db,
            identity,
            deal,
            reference,
            language,
            sales_quote_pdf.render(
                terms,
                language,
                reference=reference,
                issued=issued_date,
                valid_to=valid_to,
                **output_context,
            ),
            recorded_at,
        )
        for language in terms.languages
    }
    return SalesIssue(
        reference=reference,
        number=number,
        issued_at=issued_at,
        valid_to=valid_to,
        terms=terms,
        documents=documents,
    )


def issue(db: Session, identity: Identity, deal_id: UUID, revision: int):
    workspace, deal, case = _case(db, identity, deal_id, revision)
    record = case.record
    draft = record.sales_draft
    if draft is None:
        raise APIError(422, "quote_draft_required", "请先保存并核对报价草稿。")
    if len(record.sales_offers) >= MAX_VERSIONS:
        raise APIError(409, "quote_revision_limit", "此商机已达到报价版本上限。")
    context = _pdf_context(db, workspace, deal, draft)
    number = record.sales_offers[-1].number + 1 if record.sales_offers else 1
    ref = _reference(deal, number)
    now = utc_now()
    record.sales_offers.append(
        materialize_issue(
            db,
            identity,
            deal,
            draft.terms,
            number=number,
            reference=ref,
            issued_at=now,
            output_context=context,
        )
    )
    record.sales_draft = None
    record.external_quote_document_id = None
    if case.phase == "review":
        deal.delivery = record.model_dump(mode="json")
        db.flush()
        return delivery.decide_quote(db, identity, deal_id, revision, "approve_quote")
    receipt = delivery.Receipt(actor=identity.user_id, at=now, text=f"已批准报价 {ref}")
    delivery.save(db, deal, record, receipt, "delivery.sales_quote_issued")
    return delivery.case_view(db, deal), "delivery.sales_quote_issued"


def approve_external(
    db: Session, identity: Identity, deal_id: UUID, revision: int, document_id: UUID
):
    _, deal, case = _case(db, identity, deal_id, revision)
    if case.phase == "review":
        return delivery.decide_quote(
            db, identity, deal_id, revision, "approve_quote", quotation_document_id=document_id
        )
    document = reviewed_document(db, deal, document_id)
    if document is None:
        raise APIError(422, "quotation_document_unavailable", "请选择本商机已审核的报价文件。")
    from app.config import get_settings

    verify_quotation_document(db, deal, document, get_settings())
    case.record.external_quote_document_id = document_id
    case.record.sales_draft = None
    receipt = delivery.Receipt(actor=identity.user_id, at=utc_now(), text="已批准上传的我方报价")
    delivery.save(db, deal, case.record, receipt, "delivery.sales_quote_issued")
    return delivery.case_view(db, deal), "delivery.sales_quote_issued"
