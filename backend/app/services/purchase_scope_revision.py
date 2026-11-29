"""Stage and review a buyer's revised supply scope without changing product thresholds."""

from collections import Counter
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import Identity
from app.db.models import (
    Company,
    Deal,
    DealEvent,
    DealParty,
    Evidence,
    Opportunity,
    Requirement,
    utc_now,
)
from app.db.workflows import EvidenceDocument
from app.errors import APIError
from app.integrations.due_diligence import market_key
from app.integrations.feishu_documents import (
    Enquiry,
    Measurement,
    _current_requirements,
    _matches_requirement,
    _new_finding,
    _normalized,
    _pdf,
    _record_event,
    _require_complete_pdf,
)
from app.services.documents import ParsedEvidence, parse_enquiry_pdf
from app.services.mutations import lock_deal
from app.services.purchase_schedule import parse_purchase_lines, record_purchase_schedule

SCOPE_RULE = "buyer_purchase_scope"


def _current_schedule(db: Session, deal: Deal) -> DealEvent | None:
    return db.scalar(
        select(DealEvent)
        .where(
            DealEvent.workspace_id == deal.workspace_id,
            DealEvent.deal_id == deal.id,
            DealEvent.kind == "enquiry.purchase_schedule",
        )
        .order_by(DealEvent.revision.desc(), DealEvent.sequence.desc())
        .limit(1)
    )


def _line_key(line):
    return (
        _normalized(line["model"]),
        line["quantity"],
        _normalized(line["unit"]).rstrip("s"),
    )


def _descriptions(items):
    return sorted((_line_key(line), _normalized(line.get("description") or "")) for line in items)


def _display_lines(items):
    return "\n".join(
        f"• {line['model']} × {line['quantity']} · {line.get('description') or '未列供货内容'}"
        for line in items
    )


def propose_scope_revision(
    db: Session,
    actor: Identity,
    deal_id: UUID,
    data: bytes,
    filename: str,
    parsed: ParsedEvidence,
    enquiry: Enquiry,
) -> tuple[Deal, str, str] | None:
    lines = parse_purchase_lines(parsed)
    if not lines:
        return None
    deal = lock_deal(db, actor, deal_id)
    schedule = _current_schedule(db, deal)
    previous = schedule.payload_json.get("items", []) if schedule else []
    if schedule is None or not previous or _descriptions(previous) == _descriptions(lines):
        return None
    _require_complete_pdf(parsed)
    opportunity = db.get(Opportunity, deal.opportunity_id)
    buyer = db.scalar(
        select(Company.legal_name)
        .join(DealParty, DealParty.company_id == Company.id)
        .where(
            DealParty.workspace_id == deal.workspace_id,
            DealParty.deal_id == deal.id,
            DealParty.role == "buyer",
        )
    )
    if (
        not buyer
        or _normalized(buyer).rstrip(".。") != _normalized(enquiry.buyer).rstrip(".。")
        or not opportunity
        or market_key(opportunity.market or "") != market_key(enquiry.country)
    ):
        raise APIError(422, "scope_buyer_mismatch", "修订 PDF 的买方或市场与当前商机不一致。")
    if sorted(map(_line_key, previous)) != sorted(map(_line_key, lines)):
        raise APIError(422, "scope_line_items_changed", "型号或数量有变更。请单独提交核对。")
    requirements = [requirement for _, requirement in _current_requirements(db, deal)]
    criteria = [enquiry.criterion] if enquiry.criterion else []
    for item in [*criteria, *enquiry.additional_criteria, *enquiry.documents]:
        matched = [
            requirement for requirement in requirements if _matches_requirement(requirement, item)
        ]
        if len(matched) != 1 or (
            isinstance(item, Measurement)
            and Measurement.model_validate(matched[0].rule_inputs_json).value != item.value
        ):
            raise APIError(
                422, "scope_other_requirements_changed", "请分别提交范围和其他要求的变更。"
            )

    scope = (
        Requirement.workspace_id == deal.workspace_id,
        Requirement.deal_id == deal.id,
        Requirement.rule_type == SCOPE_RULE,
    )
    existing = list(db.scalars(select(Requirement).where(*scope)))
    if any(item.review_status == "proposed" for item in existing):
        raise APIError(409, "scope_review_pending", "请先审核上一份采购范围修订。")
    superseded = {item.supersedes_id for item in existing}
    prior = next(
        (
            item.id
            for item in existing
            if item.review_status == "accepted" and item.id not in superseded
        ),
        None,
    )
    new_descriptions = Counter(_descriptions(lines)) - Counter(_descriptions(previous))
    changed = [
        line
        for line in lines
        if (_line_key(line), _normalized(line.get("description") or "")) in new_descriptions
    ]
    source = _pdf(
        db,
        deal,
        data,
        filename,
        parsed,
        quote=changed[0]["quote"],
        summary="买方采购范围修订。",
        review_state="pending",
    )
    label = ("采购范围修订 · " + _display_lines(changed).replace("• ", "").replace("\n", "；"))[
        :500
    ]
    proposal = Requirement(
        id=uuid4(),
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        type="evidence",
        label=label,
        applicability="applicable",
        rule_type=SCOPE_RULE,
        rule_inputs_json={"base_schedule_id": str(schedule.id)},
        clause_evidence_id=source.id,
        proposed_replacement_for=prior,
        review_status="proposed",
    )
    db.add(proposal)
    deal.revision += 1
    deal.updated_at = utc_now()
    _record_event(
        db,
        deal,
        actor,
        "requirement.proposed",
        {
            "requirement_id": str(proposal.id),
            "evidence_ids": [str(source.id)],
            "summary": f"待审核 · {label}",
        },
    )
    db.flush()
    return deal, _display_lines(previous), _display_lines(lines)


def apply_scope_review(
    db: Session,
    actor: Identity,
    deal: Deal,
    requirement: Requirement,
    decision: str,
) -> None:
    scope = (
        EvidenceDocument.workspace_id == deal.workspace_id,
        EvidenceDocument.deal_id == deal.id,
        EvidenceDocument.id == requirement.clause_evidence_id,
    )
    document = db.scalar(select(EvidenceDocument).where(*scope))
    if document is None:
        raise APIError(409, "scope_pdf_unavailable", "修订询盘原件已不可用，请重新提交。")
    if decision == "reject":
        document.review_state = "rejected"
        return

    schedule = _current_schedule(db, deal)
    if not schedule or str(schedule.id) != requirement.rule_inputs_json["base_schedule_id"]:
        raise APIError(409, "scope_schedule_changed", "采购明细已变更，请拒绝此修订后重新提交。")
    source = db.get(Evidence, requirement.clause_evidence_id)
    if source is None or not document.local_bytes or document.review_state == "rejected":
        raise APIError(409, "scope_pdf_unavailable", "修订询盘原件已不可用，请重新提交。")
    parsed = parse_enquiry_pdf(document.local_bytes)
    _require_complete_pdf(parsed)
    if not parse_purchase_lines(parsed):
        raise APIError(409, "scope_pdf_unavailable", "无法读取修订采购明细，请重新提交。")

    document.review_state = "accepted"
    record_purchase_schedule(db, deal, actor, source, parsed)
    if not requirement.supersedes_id:
        _new_finding(
            db,
            deal,
            check="buyer_purchase_scope",
            kind="requirement",
            status="met",
            requirement=requirement,
            evidence=[source.id],
            explanation="已按审核后的买方询盘记录采购范围。",
        )
