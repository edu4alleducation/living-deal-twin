"""Evidence-backed internal review of the origin and destination trade checks."""

import re
from datetime import UTC, date, datetime, time
from typing import Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.schemas import StrictModel
from app.auth import Identity
from app.db.models import Company, Deal, Evidence, Finding, FindingEvidence, Opportunity, SourceSnapshot, utc_now
from app.db.workflows import EvidenceDocument
from app.errors import APIError
from app.integrations.due_diligence import MARKETS, market_key, name_key
from app.services import delivery
from app.services.documents import ParsedEvidence, parse_enquiry_pdf
from app.services.findings import replace_finding
from app.services.mutations import lock_deal, require_editor, require_revision

ShipmentCheck = Literal["market_export", "market_import"]
TradeCheck = Literal["market_export", "market_import", "counterparty_identity"]
REVIEW_CHECKS = ("market_export", "market_import", "counterparty_identity")
SOURCE_SYSTEM = "trade_review_pdf"
LEGAL_NAME = re.compile(r"(?im)^[ \t]*(?:legal name|registered name|法定名称|登记名称)[ \t]*[:：][ \t]*([^\n]+)")
REGISTRATION = re.compile(
    r"(?im)^[ \t]*(?:registration (?:number|id)|LEI|登记编号|注册编号)[ \t]*[:：][ \t]*([^\n]+)"
)
INACTIVE_REGISTRATION = re.compile(r"\b(?:expired|revoked|withdrawn|dissolved)\b|已过期|已撤销|已注销|已吊销", re.I)

CODE_FIELD = re.compile(
    r"(?im)^[ \t]*(?:commodity code|HS(?: code)?|tariff (?:code|classification)|商品编码|税则号列)"
    r"[ \t]*[:：][ \t]*([0-9]{6,12}|[0-9]{4}(?:[ .-]?[0-9]{2}){1,4})[.。]?[ \t]*$"
)
SHIPMENT_FIELD = re.compile(r"(?im)^[ \t]*(?:shipment|goods|shipment scope|货物|本批货物)[ \t]*[:：][ \t]*(.+)$")
DESTINATION_COUNTRY = re.compile(
    r"(?im)^[ \t]*(?:destination country|country of destination|目的国|目的地国家)[ \t]*[:：][ \t]*(.+)$"
)
PARTY_FIELDS: dict[ShipmentCheck, re.Pattern[str]] = {
    "market_export": re.compile(r"(?im)^[ \t]*(?:exporter|export declarant|出口方|出口申报方)[ \t]*[:：][ \t]*(.+)$"),
    "market_import": re.compile(r"(?im)^[ \t]*(?:importer(?: of record)?|import declarant|进口方|进口申报方)[ \t]*[:：][ \t]*(.+)$"),
}
REVIEW_FIELD = re.compile(
    r"(?im)^[ \t]*(?:(?:review (?:result|conclusion)|broker (?:review|conclusion)|复核结论|报关行意见)"
    r"[ \t]*[:：][ \t]*(.+)|"
    r"(reviewed by [^\n]*|[^\n.]*accepted the declaration handover[^.\n]*\.?)[^\n]*)$"
)
CLEARED_RESTRICTION = re.compile(
    r"\b(?:no (?:additional )?(?:licen[cs]es?|permits?) (?:(?:is|are) )?required|"
    r"not (?:prohibited|subject to approval))\b|无(?:需|须)(?:申请|办理|提供|提交)",
    re.I,
)
OPEN_REVIEW = re.compile(
    r"\b(?:pending|unconfirmed|incomplete|under review|not yet|to be confirmed|not (?:issued|approved|verified|reviewed)|"
    r"still (?:needs?|requires?)|missing (?:[\w-]+ ){0,3}(?:licen[cs]e|permit)|"
    r"permit applications?|(?:licen[cs]e|permit) (?:is )?required|requires? (?:an? )?(?:licen[cs]e|permit)|"
    r"prohibited|not eligible|rejected|denied|cannot|subject to approval)\b|"
    r"待确认|待复核|待审批|待补|尚未|禁止|不通过|未通过|未获|需(?:要)?(?:申请|办理|提供|提交)",
    re.I,
)
TRADE_INACTIVE = re.compile(r"\b(?:expired|revoked|withdrawn)\b|已过期|已吊销", re.I)
TRADE_EXPIRY = re.compile(
    r"(?:valid until|expires on|expiry date|有效期至)\s*[:：]?\s*(\d{4}-\d{2}-\d{2})", re.I,
)


class ShipmentTradePreview(StrictModel):
    commodity_code: str | None = None
    responsible_party: str | None = None
    shipment: str | None = None
    review_basis: str | None = None
    page_indexes: list[int]
    valid_until: datetime | None = None
    can_accept: bool
    warning: str | None = None


def document_check(parsed: ParsedEvidence) -> TradeCheck | None:
    text = parsed.passage or ""
    checks: list[TradeCheck] = []
    if LEGAL_NAME.search(text) and REGISTRATION.search(text):
        checks.append("counterparty_identity")
    if CODE_FIELD.search(text) and SHIPMENT_FIELD.search(text):
        checks.extend(key for key, pattern in PARTY_FIELDS.items() if pattern.search(text))
    return checks[0] if len(checks) == 1 else None


def _declared_expiry(text: str) -> datetime | None:
    try:
        return min(
            (datetime.combine(date.fromisoformat(value), time.max, UTC) for value in TRADE_EXPIRY.findall(text)),
            default=None,
        )
    except ValueError as exc:
        raise APIError(422, "trade_evidence_expiry_invalid", "请核对文件中的有效期。") from exc


def _shipment_preview(
    db: Session, deal: Deal, parsed: ParsedEvidence, key: ShipmentCheck, now: datetime,
) -> ShipmentTradePreview:
    def unique(pattern: re.Pattern, *, code: bool = False) -> tuple[str | None, int | None]:
        values: dict[str, tuple[str, int]] = {}
        for index, page in parsed.pages:
            for match in pattern.finditer(page):
                value = " ".join(match[match.lastindex or 0].split())
                if code:
                    value = re.sub(r"[ .-]", "", value)
                if 0 < len(value) <= 500:
                    values.setdefault(value.casefold(), (value, index))
        return next(iter(values.values())) if len(values) == 1 else (None, None)

    code, code_page = unique(CODE_FIELD, code=True)
    party, party_page = unique(PARTY_FIELDS[key])
    shipment, shipment_page = unique(SHIPMENT_FIELD)
    basis, basis_page = unique(REVIEW_FIELD)
    text = parsed.passage or ""
    opportunity = db.get(Opportunity, deal.opportunity_id)
    expected_market = market_key(opportunity.market or "") if opportunity else ""
    destinations = {market_key(match[1].strip(" .。")) for match in DESTINATION_COUNTRY.finditer(text)}
    known_countries = MARKETS.keys() - {"EU"}
    expiry = None
    warning = None
    if parsed.incomplete_pages or not text:
        warning = "部分页面无法读取，请重新上传清晰的 PDF。"
    elif TRADE_INACTIVE.search(text):
        warning = "资料标明已过期或撤销，请上传有效资料。"
    else:
        try:
            expiry = _declared_expiry(text)
        except APIError as exc:
            warning = exc.message
        if expiry and expiry <= now:
            warning = "资料已过有效期，请上传有效资料。"
    if warning is None:
        missing = [
            label for value, label in [
                (code, "唯一的商品编码"), (party, "出口方" if key == "market_export" else "进口申报方"),
                (shipment, "本批货物"), (basis, "书面复核结论"),
            ] if not value
        ]
        if expected_market in known_countries and (destinations & known_countries) - {expected_market}:
            warning = "资料所列目的国与商机目的地不一致，请上传本批货物对应的 PDF。"
        elif OPEN_REVIEW.search(CLEARED_RESTRICTION.sub("", text)):
            warning = "资料提到尚待核对的事项或许可要求，请上传写明处理结果的资料。"
        elif missing:
            warning = f"资料缺少明确的{'、'.join(missing)}，请补充后上传。"
    return ShipmentTradePreview(
        commodity_code=code, responsible_party=party, shipment=shipment, review_basis=basis,
        page_indexes=sorted({page for page in (code_page, party_page, shipment_page, basis_page) if page is not None}),
        valid_until=expiry, can_accept=warning is None, warning=warning,
    )


class BuyerRegistrationPreview(StrictModel):
    buyer_name: str | None = None
    name_page_index: int | None = None
    registration_number: str | None = None
    registration_page_index: int | None = None
    can_accept: bool = False
    warning: str | None = None


def _findings(db: Session, deal: Deal):
    return db.scalars(select(Finding).where(
        Finding.workspace_id == deal.workspace_id, Finding.deal_id == deal.id,
        Finding.check_key.in_(REVIEW_CHECKS),
        Finding.is_current.is_(True), Finding.status != "not_applicable",
    ).order_by(Finding.check_key.desc()))


def _document(db: Session, deal: Deal, finding: Finding) -> EvidenceDocument | None:
    return db.scalar(
        select(EvidenceDocument)
        .join(FindingEvidence, (FindingEvidence.evidence_id == EvidenceDocument.id)
              & (FindingEvidence.workspace_id == EvidenceDocument.workspace_id)
              & (FindingEvidence.deal_id == EvidenceDocument.deal_id))
        .join(Evidence, Evidence.id == EvidenceDocument.id)
        .join(SourceSnapshot, SourceSnapshot.id == Evidence.source_snapshot_id)
        .where(FindingEvidence.finding_id == finding.id,
               EvidenceDocument.workspace_id == deal.workspace_id,
               EvidenceDocument.deal_id == deal.id,
               SourceSnapshot.source_system == SOURCE_SYSTEM)
        .order_by(EvidenceDocument.created_at.desc(), EvidenceDocument.id.desc()).limit(1)
    )


def _batch_documents(
    db: Session, deal: Deal, findings: list[Finding]
) -> dict[UUID, EvidenceDocument]:
    if not findings:
        return {}
    documents: dict[UUID, EvidenceDocument] = {}
    for finding_id, document in db.execute(
        select(FindingEvidence.finding_id, EvidenceDocument)
        .join(
            EvidenceDocument,
            (FindingEvidence.evidence_id == EvidenceDocument.id)
            & (FindingEvidence.workspace_id == EvidenceDocument.workspace_id)
            & (FindingEvidence.deal_id == EvidenceDocument.deal_id),
        )
        .join(Evidence, Evidence.id == EvidenceDocument.id)
        .join(SourceSnapshot, SourceSnapshot.id == Evidence.source_snapshot_id)
        .where(
            FindingEvidence.workspace_id == deal.workspace_id,
            FindingEvidence.deal_id == deal.id,
            FindingEvidence.finding_id.in_([finding.id for finding in findings]),
            EvidenceDocument.workspace_id == deal.workspace_id,
            EvidenceDocument.deal_id == deal.id,
            SourceSnapshot.source_system == SOURCE_SYSTEM,
        )
        .order_by(
            FindingEvidence.finding_id,
            EvidenceDocument.created_at.desc(),
            EvidenceDocument.id.desc(),
        )
    ):
        documents.setdefault(finding_id, document)
    return documents


def review_items(
    db: Session,
    deal: Deal,
    *,
    current_findings: list[Finding] | None = None,
) -> list[delivery.TradeReviewItem]:
    if deal.lifecycle_state != "active":
        return []
    if current_findings is None:
        findings = list(_findings(db, deal))
        documents = None
    else:
        findings = sorted(
            [
                finding
                for finding in current_findings
                if (
                    finding.workspace_id == deal.workspace_id
                    and finding.deal_id == deal.id
                    and finding.check_key in REVIEW_CHECKS
                    and finding.is_current
                    and finding.status != "not_applicable"
                )
            ],
            key=lambda finding: finding.check_key,
            reverse=True,
        )
        documents = _batch_documents(db, deal, findings)
    return [
        delivery.TradeReviewItem(
            key=finding.check_key,
            status="stale" if (finding.status == "met" and finding.valid_until
                               and delivery._utc(finding.valid_until) <= utc_now()) else finding.status,
            document_id=doc.id if doc and doc.review_state == "pending" else None,
            filename=doc.filename if doc and doc.review_state == "pending" else None,
        )
        for finding in findings
        if finding.check_key != "counterparty_identity" or finding.status != "met"
        for doc in [
            documents.get(finding.id) if documents is not None else _document(db, deal, finding)
        ]
    ]


def _target(db: Session, actor: Identity, deal_id: UUID, revision: int, key: TradeCheck):
    delivery.lock_workspace(db, actor)
    deal = lock_deal(db, actor, deal_id)
    require_revision(deal, revision)
    if deal.lifecycle_state != "active" or deal.commercial_stage == "lost":
        raise APIError(409, "trade_review_closed", "此商机已关闭。")
    finding = next((item for item in _findings(db, deal) if item.check_key == key), None)
    if finding is None:
        raise APIError(409, "trade_check_unavailable", "此商机没有这项适用的贸易核验。")
    return deal, finding


def _buyer_registration(db: Session, deal: Deal, parsed: ParsedEvidence):
    names: dict[str, tuple[str, int]] = {}
    numbers: dict[str, tuple[str, int]] = {}
    for page, text in parsed.pages:
        for match in LEGAL_NAME.finditer(text):
            name = match[1].strip()
            if name_key(name):
                names.setdefault(name_key(name), (name, page))
        for match in REGISTRATION.finditer(text):
            number = " ".join(match[1].split())
            if number:
                numbers.setdefault(number.casefold(), (number, page))
    opportunity = db.get(Opportunity, deal.opportunity_id)
    buyer = name_key(opportunity.buyer_label or "") if opportunity else ""
    return names, numbers, buyer


def registration_preview(db: Session, deal: Deal, document_id: UUID) -> BuyerRegistrationPreview:
    doc = _pending_document(db, deal, "counterparty_identity", document_id)
    return _registration_preview(db, deal, parse_enquiry_pdf(doc.local_bytes or b""))


def shipment_preview(db: Session, deal: Deal, key: ShipmentCheck, document_id: UUID) -> ShipmentTradePreview:
    doc = _pending_document(db, deal, key, document_id)
    return _shipment_preview(db, deal, parse_enquiry_pdf(doc.local_bytes or b""), key, utc_now())


def _pending_document(db: Session, deal: Deal, key: TradeCheck, document_id: UUID) -> EvidenceDocument:
    finding = next((item for item in _findings(db, deal) if item.check_key == key), None)
    doc = _document(db, deal, finding) if finding else None
    if not doc or doc.id != document_id or doc.review_state != "pending":
        raise APIError(409, "trade_evidence_changed", "资料已更新，请重新查看后复核。")
    return doc


def _registration_preview(db: Session, deal: Deal, parsed: ParsedEvidence) -> BuyerRegistrationPreview:
    names, numbers, buyer = _buyer_registration(db, deal, parsed)
    name, name_page = next(iter(names.values())) if len(names) == 1 else (None, None)
    number, number_page = next(iter(numbers.values())) if len(numbers) == 1 else (None, None)
    warning = None
    if parsed.incomplete_pages or not parsed.passage:
        warning = "部分页面无法读取，请核对原件。"
    elif not buyer or set(names) != {buyer}:
        warning = "未能核对唯一的买方法定名称，请核对原件。"
    elif not number or len(number) > 80:
        warning = "未能识别唯一的登记编号或 LEI，请核对原件。"
    elif INACTIVE_REGISTRATION.search(parsed.passage):
        warning = "资料标明已过期、撤销或注销。"
    return BuyerRegistrationPreview(
        buyer_name=name, name_page_index=name_page, registration_number=number,
        registration_page_index=number_page, can_accept=warning is None, warning=warning,
    )


def _can_review(actor: Identity, deal: Deal) -> bool:
    owner = (deal.workflow or {}).get("owners", {}).get("compliance")
    return actor.role == "owner" or str(owner) == str(actor.user_id)


def verify_registration_from_clearance(
    db: Session, actor: Identity, deal: Deal, parsed: ParsedEvidence, source: Evidence,
) -> Finding | None:
    # A clearance confirmation can support buyer registration when the same
    # cited page identifies the legal entity and its separate registration number.
    if not _can_review(actor, deal) or source.page_index is None:
        return None
    finding = next((row for row in _findings(db, deal)
                    if row.check_key == "counterparty_identity" and row.status == "unresolved"), None)
    if finding is None or _document(db, deal, finding):
        return None
    registration = _registration_preview(db, deal, parsed)
    if not registration.can_accept or (
        registration.name_page_index != source.page_index
        or registration.registration_page_index != source.page_index
    ):
        return None
    return replace_finding(
        db, deal, finding, status="met",
        explanation=(
            f"登记资料与商机买方一致。法定名称：{registration.buyer_name}。"
            f"登记编号或 LEI：{registration.registration_number}。"
        ),
        added_evidence=(source.id, "supports"),
    )


def reuse_misrouted_clearance(
    db: Session, deal: Deal, parsed: ParsedEvidence, digest: str,
) -> Evidence | None:
    if CODE_FIELD.search(parsed.passage or ""):
        return None
    finding = next((row for row in _findings(db, deal)
                    if row.check_key == "market_import" and row.status == "unresolved"), None)
    doc = _document(db, deal, finding) if finding else None
    if doc is None or doc.digest != digest or doc.review_state != "pending":
        return None
    link = db.scalar(select(FindingEvidence).where(
        FindingEvidence.workspace_id == deal.workspace_id,
        FindingEvidence.deal_id == deal.id,
        FindingEvidence.finding_id == finding.id,
        FindingEvidence.evidence_id == doc.id,
        FindingEvidence.relation == "context",
    ))
    if link is None:
        return None
    doc.review_state = "accepted"
    replace_finding(
        db, deal, finding, status="unresolved",
        explanation="请提供本批货物的商品编码、进口申报方及书面核对结论。",
        exclude_evidence_id=doc.id,
    )
    return db.get(Evidence, doc.id)


def submit(
    db: Session, actor: Identity, deal_id: UUID, revision: int, key: TradeCheck,
    data: bytes, filename: str,
) -> delivery.DeliveryCase:
    from app.integrations.feishu_documents import _pdf

    require_editor(actor)
    parsed = parse_enquiry_pdf(data)
    if not parsed.passage or parsed.incomplete_pages:
        raise APIError(422, "trade_evidence_unreadable", "请提供各页均可读的贸易资料 PDF。")
    deal, finding = _target(db, actor, deal_id, revision, key)
    previous = _document(db, deal, finding)
    filename = filename.replace("\\", "/").rsplit("/", 1)[-1][:180] or "trade-evidence.pdf"
    registration = _registration_preview(db, deal, parsed) if key == "counterparty_identity" else None
    verified = bool(registration and registration.can_accept and _can_review(actor, deal))
    explanation = (
        "新资料待复核。请核对买方法定名称和登记编号。"
        if registration else "已收到贸易资料，等待确认书面核对结果。"
    )
    quote = parsed.pages[0][1][:650]
    if registration:
        explanation = registration.warning or explanation
        if registration.registration_page_index is not None:
            page = dict(parsed.pages)[registration.registration_page_index]
            if line := REGISTRATION.search(page):
                quote = line[0].strip()
        if verified:
            explanation = (
                f"登记资料与商机买方一致。法定名称：{registration.buyer_name}。"
                f"登记编号或 LEI：{registration.registration_number}。"
            )
    elif key in ("market_export", "market_import"):
        preview = _shipment_preview(db, deal, parsed, key, utc_now())
        party_label = "出口方" if key == "market_export" else "进口申报方"
        extracted = " · ".join(f"{label} {value}" for label, value in (
            ("商品编码", preview.commodity_code), (party_label, preview.responsible_party),
            ("货物", preview.shipment), ("书面结论", preview.review_basis),
        ) if value)
        outcome = preview.warning or "资料字段齐全，可直接确认书面复核结果。"
        explanation = f"PDF 提取结果 · {extracted}。\n{outcome}" if extracted else outcome
        if preview.page_indexes:
            quote = dict(parsed.pages)[preview.page_indexes[0]][:650]
    evidence = _pdf(
        db, deal, data, filename, parsed,
        quote=quote, summary=delivery.CHECK_LABELS[key] + ("资料 · 自动核对通过" if verified else "资料 · 待人工复核"),
        source_system=SOURCE_SYSTEM, review_state="accepted" if verified else "pending",
    )
    if previous and previous.review_state == "pending":
        previous.review_state = "rejected"
    receipt = delivery.Receipt(
        actor=actor.user_id, at=utc_now(),
        text=f"自动核对 · {filename} · {explanation}" if verified else f"提交{delivery.CHECK_LABELS[key]}资料 · {filename}",
    )
    delivery.save(db, deal, delivery.record_for(deal), receipt, "trade.identity_verified" if verified else "trade.evidence_submitted")
    current = replace_finding(
        db, deal, finding, status="met" if verified else "unresolved",
        explanation=explanation, added_evidence=(evidence.id, "supports" if verified else "context"),
    )
    current.valid_until = None
    db.flush()
    return delivery.case_view(db, deal)


def verify_trade_from_customs_packet(db: Session, deal: Deal, parsed: ParsedEvidence, evidence_id: UUID) -> list[str]:
    """Reuse a verified customs packet for the directional findings it actually supports."""
    opportunity = db.get(Opportunity, deal.opportunity_id)
    manufacturer = db.get(Company, deal.manufacturer_company_id)
    if not opportunity or not manufacturer or not opportunity.buyer_label:
        return []
    expected = {
        "market_export": name_key(manufacturer.legal_name),
        "market_import": name_key(opportunity.buyer_label),
    }
    text = parsed.passage or ""
    route = {
        field.casefold(): market_key(value.strip()).upper()
        for field, value in re.findall(r"(?im)^ *(Origin|Destination) country: *([^\n]+)$", text)
    }
    if route != {"origin": market_key(manufacturer.jurisdiction or "").upper(),
                 "destination": market_key(opportunity.market or "").upper()} or "" in route.values():
        return []
    closed = []
    for finding in _findings(db, deal):
        key = finding.check_key
        if key not in expected or finding.status != "unresolved":
            continue
        direction = "Export" if key == "market_export" else "Import"
        review = re.search(rf"(?im)^ *{direction} review: *([^\n]+)$", text)
        preview = _shipment_preview(db, deal, parsed, key, utc_now())
        if (not preview.can_accept or name_key(preview.responsible_party or "") != expected[key] or not review
                or not CLEARED_RESTRICTION.search(review[1])):
            continue
        current = replace_finding(
            db, deal, finding, status="met",
            explanation=f"本批报关资料已核对 · {preview.responsible_party} · 商品编码 {preview.commodity_code} · {review[1]}",
            added_evidence=(evidence_id, "supports"),
        )
        current.valid_until = preview.valid_until
        closed.append(delivery.CHECK_LABELS[key])
    db.flush()
    return closed


def review(
    db: Session, actor: Identity, deal_id: UUID, revision: int, key: TradeCheck,
    document_id: UUID, decision: Literal["accept", "reject"], reason: str | None,
    commodity_code: str | None, valid_until: datetime | None,
    *, registration_number: str | None = None,
) -> delivery.DeliveryCase:
    deal, finding = _target(db, actor, deal_id, revision, key)
    if not _can_review(actor, deal):
        raise APIError(403, "trade_reviewer_required", "请由工作区所有者或指定的合规负责人复核。")
    doc = _document(db, deal, finding)
    if not doc or doc.id != document_id or doc.review_state != "pending":
        raise APIError(409, "trade_evidence_changed", "资料已更新，请重新查看后复核。")
    reason = (reason or "").strip()
    accepted = decision == "accept"
    buyer_acceptance = accepted and key == "counterparty_identity"
    sourced_trade_acceptance = (
        accepted and not buyer_acceptance and not reason and commodity_code is None and valid_until is None
    )
    if not reason and not (buyer_acceptance or sourced_trade_acceptance):
        raise APIError(422, "trade_reason_required", "请记录核对结论和依据。")

    now = utc_now()
    if buyer_acceptance:
        if valid_until and valid_until <= now:
            raise APIError(422, "trade_evidence_expired", "资料已过有效期。")
        parsed = parse_enquiry_pdf(doc.local_bytes or b"")
        names, numbers, buyer = _buyer_registration(db, deal, parsed)
        if not buyer or set(names) != {buyer}:
            raise APIError(422, "buyer_name_unsupported", "登记资料的法定名称须与此商机的买方一致。")
        number = " ".join((registration_number or "").split())
        if not number and not reason and len(numbers) == 1:
            number = next(iter(numbers.values()))[0]
        if not number or len(number) > 80 or number.casefold() not in numbers:
            raise APIError(422, "buyer_registration_unsupported", "请填写资料所列的买方登记编号或 LEI。")
        if INACTIVE_REGISTRATION.search(parsed.passage or ""):
            raise APIError(422, "trade_evidence_expired", "资料标明已过期、撤销或注销。")
        if not reason:
            if parsed.incomplete_pages or len(numbers) != 1:
                raise APIError(422, "trade_reason_required", "请记录核对结论和依据。")
            name, name_page = names[buyer]
            _, number_page = numbers[number.casefold()]
            pages = f"第 {name_page + 1} 页" if name_page == number_page else f"第 {name_page + 1}、{number_page + 1} 页"
            reason = f"已核对《{doc.filename}》{pages}的法定名称 {name} 和登记编号。"
        explanation = f"人工复核通过 · 买方登记编号 {number} · {reason}"
    elif sourced_trade_acceptance:
        preview = _shipment_preview(db, deal, parse_enquiry_pdf(doc.local_bytes or b""), key, now)
        if not preview.can_accept:
            raise APIError(422, "trade_preview_incomplete", preview.warning or "请上传完整的贸易资料。")
        valid_until = preview.valid_until
        pages = "、".join(str(index + 1) for index in preview.page_indexes)
        explanation = (
            f"复核通过 · 商品编码 {preview.commodity_code} · 《{doc.filename}》第 {pages} 页 · "
            f"{preview.responsible_party} · {preview.shipment} · {preview.review_basis}"
        )
    elif accepted:
        if valid_until and valid_until <= now:
            raise APIError(422, "trade_evidence_expired", "资料已过有效期。")
        code = re.sub(r"[ .-]", "", commodity_code or "")
        if not re.fullmatch(r"[0-9]{6,12}", code):
            raise APIError(422, "trade_code_required", "请填写资料中的 HS 或商品编码。")
        parsed = parse_enquiry_pdf(doc.local_bytes or b"")
        pattern = r"(?<!\d)" + r"[ .-]*".join(code) + r"(?![ .-]*\d)"
        if not re.search(pattern, parsed.passage or ""):
            raise APIError(422, "trade_code_unsupported", "资料中找不到该商品编码，请核对后重试。")
        text = parsed.passage or ""
        if TRADE_INACTIVE.search(text):
            raise APIError(422, "trade_evidence_expired", "资料标明已过期或撤销。")
        if declared_expiry := _declared_expiry(text):
            valid_until = min(declared_expiry, valid_until) if valid_until else declared_expiry
        if valid_until and valid_until <= now:
            raise APIError(422, "trade_evidence_expired", "资料已过有效期。")
        explanation = f"人工复核通过 · 商品编码 {code} · {reason}"
    else:
        explanation = f"人工复核未通过 · {reason}"

    doc.review_state = "accepted" if accepted else "rejected"
    doc.reviewed_by = actor.user_id
    receipt = delivery.Receipt(actor=actor.user_id, at=now, text=explanation)
    delivery.save(db, deal, delivery.record_for(deal), receipt, f"trade.{doc.review_state}")
    current = replace_finding(
        db, deal, finding, status="met" if accepted else "not_met", explanation=explanation,
        added_evidence=(doc.id, "supports" if accepted else "contradicts"),
    )
    current.valid_until = valid_until if accepted else None
    db.flush()
    return delivery.case_view(db, deal)
