"""Record and propose actual fulfilment milestones independently of scheduling."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import utc_now
from app.db.workflows import EvidenceDocument
from app.errors import APIError
from app.services import delivery
from app.services.delivery_receipts import _field, _lines, _order_buyer, _order_scope, reviewed_document

ACTUAL_LABELS = {
    "inspection": "实际验收",
    "dispatch": "实际发运",
    "arrival": "实际到货",
}
EVIDENCE_FIELDS = (
    "actual inspection at", "inspection completed at", "实际验收时间",
    "actual dispatch at", "actual departure", "实际发运时间",
    "actual arrival at", "actual received at", "actual receipt at", "实际到货时间", "实际签收时间",
)
STAGE_OUTCOMES = {
    "inspection": {"passed", "failed"},
    "dispatch": {"dispatched", "failed"},
    "arrival": {"received", "issue"},
}


def execution_lines(parsed):
    if parsed.incomplete_pages:
        return []
    return [" ".join(line.split()).casefold() for _, page in parsed.pages
            for line in page.splitlines() if line.strip()]


def is_execution_evidence(lines):
    return any(_field(lines, label) for label in EVIDENCE_FIELDS)


def _time(value):
    if value:
        try:
            at = datetime.fromisoformat(value.replace("z", "+00:00").replace(" 北京时间", "+08:00"))
            if at.utcoffset() is not None:
                return at
        except ValueError:
            pass
    return None


def _latest(plan, stage):
    return plan.actual.get(stage)


def _history(plan, stage):
    return plan.actual_history.setdefault(stage, [])


def _actual_times(plan, stage) -> list[datetime]:
    return [item.actual_at for item in _history(plan, stage) if item.actual_at is not None]


def evidence_milestones(db, deal, record, lines, settings):
    """Extract candidate milestones from a document without recording actual progress."""
    if not record.order or record.completion or not is_execution_evidence(lines):
        return None, {}
    confirmation = reviewed_document(db, deal, record.order.confirmation_document_id)
    buyer = _order_buyer(db, deal)
    scope = _order_scope(_lines(confirmation, settings), buyer) if confirmation and buyer else None
    if not scope or _field(lines, "order reference", "purchase order", "order", "订单号") != scope.reference:
        return None, {}
    stated_buyer = _field(lines, "buyer", "consignee", "买方", "收货人")
    if stated_buyer and stated_buyer != " ".join(buyer.split()).casefold():
        return None, {}
    release = _field(lines, "release", "release number", "批次")
    if record.releases and (not release or not release.isascii() or not release.isdigit()):
        return None, {}
    try:
        plan = delivery.release_plan(record, int(release) if record.releases else None)
    except APIError:
        return None, {}
    result = _field(lines, "inspection result", "验收结果")
    inspection = _time(_field(lines, *EVIDENCE_FIELDS[:3]))
    dispatch = _time(_field(lines, *EVIDENCE_FIELDS[3:6]))
    arrival = _time(_field(lines, *EVIDENCE_FIELDS[6:]))
    candidates = {}
    known_dispatch = _latest(plan, "dispatch")
    known_inspection = _latest(plan, "inspection")
    if (inspection and result in {"passed", "pass", "failed", "fail", "通过", "未通过"}
            and (not known_dispatch or not known_dispatch.actual_at or inspection <= known_dispatch.actual_at)):
        candidates["inspection"] = (
            inspection, "passed" if result in {"passed", "pass", "通过"} else "failed"
        )
    inspection_at = known_inspection.actual_at if known_inspection else inspection
    failed_inspection = known_inspection.outcome == "failed" if known_inspection else result in {"failed", "fail", "未通过"}
    if dispatch and (not inspection_at or dispatch >= inspection_at) and not failed_inspection:
        candidates["dispatch"] = (dispatch, "dispatched")
    arrival_result = _field(
        lines, "arrival result", "receiving result", "receipt result", "到货结果", "签收结果"
    )
    dispatch_at = known_dispatch.actual_at if known_dispatch else dispatch
    if arrival and dispatch_at and arrival >= dispatch_at and (
        arrival_result in {"received", "receive", "received in full", "已签收", "签收", "issue", "damaged", "有问题"}
    ):
        candidates["arrival"] = (
            arrival,
            "received" if arrival_result in {"received", "receive", "received in full", "已签收", "签收"}
            else "issue",
        )
    return plan, {
        stage: value for stage, value in candidates.items()
        if (
            (stage not in plan.actual or plan.actual[stage].outcome in {"failed", "issue"})
            and valid_time(record, plan, value[0])
        )
    }


def valid_time(record, plan, at):
    zone = ZoneInfo((plan.inputs.buyer_timezone if plan.inputs else None) or "Asia/Shanghai")
    first = record.order.accepted_on or record.order.at.astimezone(zone).date()
    return first <= at.astimezone(zone).date() and at <= utc_now()


def _scoped_document(db: Session, deal, document_id: UUID | None) -> EvidenceDocument | None:
    if document_id is None:
        return None
    document = db.scalar(select(EvidenceDocument).where(
        EvidenceDocument.id == document_id,
        EvidenceDocument.workspace_id == deal.workspace_id,
        EvidenceDocument.deal_id == deal.id,
    ))
    if document is None:
        raise APIError(422, "delivery_document_unavailable", "请选择本商机中的交付文件。")
    return document


def _invalid_time(message: str = "实际时间须在买方接受后、当前时间之前，并保持里程碑顺序。"):
    raise APIError(422, "invalid_delivery_actual_time", message)


def _validate_milestone(record, plan, stage: str, outcome: str, at: datetime, receipt_confirmed: bool) -> None:
    if stage not in STAGE_OUTCOMES or outcome not in STAGE_OUTCOMES[stage]:
        raise APIError(422, "invalid_delivery_actual", "请选择与阶段匹配的实际结果。")
    if stage == "arrival" and outcome == "received" and not receipt_confirmed:
        raise APIError(422, "arrival_receipt_confirmation_required", "确认实际到货为已收货时必须确认签收。")
    if not valid_time(record, plan, at):
        _invalid_time()

    own_times = _actual_times(plan, stage)
    if own_times and at < max(own_times):
        _invalid_time("同一阶段的复验或重试时间不能早于此前记录。")

    stages = ("inspection", "dispatch", "arrival")
    position = stages.index(stage)
    for previous_stage in stages[:position]:
        previous_times = _actual_times(plan, previous_stage)
        if previous_times and at < max(previous_times):
            _invalid_time()
    for later_stage in stages[position + 1:]:
        later_times = _actual_times(plan, later_stage)
        if later_times and at > min(later_times):
            _invalid_time("实际里程碑须按验收、发运、到货顺序记录。")

    if stage == "inspection" and outcome == "passed" and (
        plan.dispatch_documents_required or (plan.inspection_checklist and plan.inspection_checklist.reviewed)
    ):
        from app.services.delivery_preparation import inspection_checklist_ready

        if not inspection_checklist_ready(plan):
            raise APIError(409, "inspection_checklist_incomplete", "请先确认验收清单，并完成所有必需的检查。")
    if stage == "dispatch":
        inspection = _latest(plan, "inspection")
        if inspection is None or inspection.outcome != "passed":
            raise APIError(409, "dispatch_before_inspection", "请先记录通过的验收，再确认发运。")
        if outcome == "dispatched" and plan.dispatch_documents_required:
            from app.services.delivery_preparation import dispatch_documents_ready, packing_verified

            if not dispatch_documents_ready(plan):
                raise APIError(409, "dispatch_documents_required", "请先生成本批商业发票与装箱单，再核对包装。")
            if not packing_verified(plan):
                raise APIError(409, "dispatch_packages_unchecked", "请按装箱单核对所有包装后，再记录发运。")
    elif stage == "arrival":
        dispatch = _latest(plan, "dispatch")
        if dispatch is None or dispatch.outcome != "dispatched":
            raise APIError(409, "arrival_before_dispatch", "请先记录已发运，再确认到货。")


def record_actual(
    db: Session,
    deal,
    actor,
    record,
    plan,
    milestones: dict[str, tuple[datetime, str] | tuple[datetime, str, bool]],
    *,
    reason: str = "",
    document_id: UUID | None = None,
    receipt_confirmed: bool = False,
):
    """Append confirmed attempts and keep ``actual`` as the latest compatibility map."""
    _scoped_document(db, deal, document_id)
    for stage, raw in milestones.items():
        at, outcome = raw[:2]
        confirmed = raw[2] if len(raw) == 3 else receipt_confirmed
        _validate_milestone(record, plan, stage, outcome, at, confirmed)

    receipt = delivery.Receipt(
        actor=actor.user_id,
        at=utc_now(),
        text=reason.strip() or "已确认实际" + "、".join(ACTUAL_LABELS.get(stage, stage) for stage in milestones),
    )
    before = {}
    recorded = {}
    for stage, raw in milestones.items():
        at, outcome = raw[:2]
        confirmed = raw[2] if len(raw) == 3 else receipt_confirmed
        if previous := plan.actual.get(stage):
            before[stage] = previous.model_dump(mode="json")
        zone = ZoneInfo((plan.inputs.buyer_timezone if plan.inputs else None) or "Asia/Shanghai")
        milestone = delivery.ActualMilestone(
            actual_at=at,
            actual_date=at.astimezone(zone).date(),
            outcome=outcome,
            receipt=receipt,
            document_id=document_id,
            receipt_confirmed=confirmed,
        )
        _history(plan, stage).append(milestone)
        plan.actual[stage] = milestone
        recorded[stage] = milestone
    record.latest_update = receipt
    labels = {
        ("inspection", "passed"): "验收通过",
        ("inspection", "failed"): "验收未通过",
        ("dispatch", "dispatched"): "已发运",
        ("dispatch", "failed"): "未能发运",
        ("arrival", "received"): "已确认收货",
        ("arrival", "issue"): "到货存在问题",
    }
    summary = "。".join(
        f"{labels[(stage, raw[1])]} · {raw[0].astimezone(ZoneInfo('Asia/Shanghai')):%m-%d %H:%M}（北京时间）"
        for stage, raw in milestones.items()
    )
    if isinstance(plan, delivery.DeliveryRelease):
        summary = f"第 {plan.number} 批 · {summary}"
    if plan.actual.get("arrival") and plan.actual["arrival"].outcome == "received":
        readiness = all(
            batch.actual.get("arrival") and batch.actual["arrival"].outcome == "received"
            for batch in record.releases
        )
        follow_up = "请核对并完成交付。" if readiness else "请继续跟进其余批次。"
    elif plan.actual.get("arrival") and plan.actual["arrival"].outcome == "issue":
        follow_up = "请处理到货问题后再记录收货。"
    elif plan.actual.get("dispatch") and plan.actual["dispatch"].outcome == "dispatched":
        follow_up = "收到买方收货确认后，请记录实际到货。"
    elif plan.actual.get("dispatch") and plan.actual["dispatch"].outcome == "failed":
        follow_up = "请处理发运问题后再记录发运。"
    elif plan.actual.get("inspection") and plan.actual["inspection"].outcome == "passed":
        from app.services.delivery_chat import preparation_reply

        preparation = preparation_reply(db, deal, "准备发运单据", plan.number if isinstance(plan, delivery.DeliveryRelease) else None)
        follow_up = preparation.text if preparation else "请核对发运资料并生成商业发票与装箱单。"

    else:
        follow_up = "请处理验收问题后再记录复验。"
    delivery.save(db, deal, record, receipt, "delivery.actual_recorded", chat_details={
        "actual_summary": summary,
        "follow_up": follow_up,
        **({"release_number": plan.number} if isinstance(plan, delivery.DeliveryRelease) else {}),
        "before": before,
        "actual": {stage: milestone.model_dump(mode="json") for stage, milestone in recorded.items()},
        "actual_history": {
            stage: [item.model_dump(mode="json") for item in _history(plan, stage)]
            for stage in recorded
        },
        **({"evidence_id": str(document_id), "evidence_verified": False} if document_id else {}),
    })


def append_actual_proposals(
    record,
    plan,
    milestones: dict[str, tuple[datetime, str]],
    *,
    actor_id: UUID,
    document_id: UUID | None,
    reason: str = "",
) -> dict[str, list[delivery.ActualMilestone]]:
    """Persist extracted candidates for a later explicit human confirmation."""
    receipt = delivery.Receipt(
        actor=actor_id,
        at=utc_now(),
        text=reason.strip() or "已从上传文件提取实际履约候选，待人工确认",
    )
    proposals: dict[str, list[delivery.ActualMilestone]] = {}
    zone = ZoneInfo((plan.inputs.buyer_timezone if plan.inputs else None) or "Asia/Shanghai")
    for stage, (at, outcome) in milestones.items():
        proposal = delivery.ActualMilestone(
            actual_at=at,
            actual_date=at.astimezone(zone).date(),
            outcome=outcome,
            receipt=receipt,
            document_id=document_id,
            receipt_confirmed=False,
        )
        plan.actual_proposals.setdefault(stage, []).append(proposal)
        proposals.setdefault(stage, []).append(proposal)
    return proposals
