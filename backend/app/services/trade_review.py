"""Evidence-backed internal review of the origin and destination trade checks."""

import re
from datetime import UTC, date, datetime, time
from typing import Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.schemas import StrictModel
from app.auth import Identity
from app.db.models import Deal, Evidence, Finding, FindingEvidence, Opportunity, SourceSnapshot, utc_now
from app.db.workflows import EvidenceDocument
from app.errors import APIError
from app.integrations.due_diligence import name_key
from app.services import delivery
from app.services.documents import ParsedEvidence, parse_enquiry_pdf
from app.services.findings import replace_finding
from app.services.mutations import lock_deal, require_editor, require_revision

TradeCheck = Literal["market_export", "market_import", "counterparty_identity"]
REVIEW_CHECKS = ("market_export", "market_import", "counterparty_identity")
SOURCE_SYSTEM = "trade_review_pdf"
LEGAL_NAME = re.compile(r"(?im)^[ \t]*(?:legal name|registered name|法定名称|登记名称)[ \t]*[:：][ \t]*([^\n]+)")
REGISTRATION = re.compile(
    r"(?im)^[ \t]*(?:registration (?:number|id)|LEI|登记编号|注册编号)[ \t]*[:：][ \t]*([^\n]+)"
)
INACTIVE_REGISTRATION = re.compile(r"\b(?:expired|revoked|withdrawn|dissolved)\b|已过期|已撤销|已注销|已吊销", re.I)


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
    finding = next((item for item in _findings(db, deal) if item.check_key == "counterparty_identity"), None)
    doc = _document(db, deal, finding) if finding else None
    if not doc or doc.id != document_id or doc.review_state != "pending":
        raise APIError(409, "trade_evidence_changed", "资料已更新，请重新查看后复核。")
    return _registration_preview(db, deal, parse_enquiry_pdf(doc.local_bytes or b""))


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
        if registration else "新资料待复核。请核对商品编码、适用范围及许可证或限制。"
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
    if not reason and not buyer_acceptance:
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
        if re.search(r"\b(?:expired|revoked|withdrawn)\b|已过期|已吊销", text, re.I):
            raise APIError(422, "trade_evidence_expired", "资料标明已过期或撤销。")
        try:
            declared_expiry = [
                datetime.combine(date.fromisoformat(value), time.max, UTC)
                for value in re.findall(
                    r"(?:valid until|expires on|expiry date|有效期至)\s*[:：]?\s*(\d{4}-\d{2}-\d{2})",
                    text, re.I,
                )
            ]
        except ValueError as exc:
            raise APIError(422, "trade_evidence_expiry_invalid", "请核对文件中的有效期。") from exc
        if declared_expiry:
            valid_until = min([*declared_expiry, *([valid_until] if valid_until else [])])
            if valid_until <= now:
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
