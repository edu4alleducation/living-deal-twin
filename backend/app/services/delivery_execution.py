"""Record actual fulfilment milestones independently of scheduling."""

from datetime import datetime
from zoneinfo import ZoneInfo

from app.db.models import utc_now
from app.errors import APIError
from app.services import delivery
from app.services.delivery_receipts import _field, _lines, _order_buyer, _order_scope, reviewed_document

ACTUAL_LABELS = {"inspection": "实际验收", "dispatch": "实际发运"}
EVIDENCE_FIELDS = ("actual inspection at", "inspection completed at", "实际验收时间",
                   "actual dispatch at", "actual departure", "实际发运时间")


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


def evidence_milestones(db, deal, record, lines, settings):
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
    dispatch = _time(_field(lines, *EVIDENCE_FIELDS[3:]))
    candidates = {}
    known_dispatch = plan.actual.get("dispatch")
    known_inspection = plan.actual.get("inspection")
    if (inspection and result in {"passed", "pass", "failed", "fail", "通过", "未通过"}
            and (not known_dispatch or not known_dispatch.actual_at or inspection <= known_dispatch.actual_at)):
        candidates["inspection"] = (inspection, "passed" if result in {"passed", "pass", "通过"} else "failed")
    inspection_at = known_inspection.actual_at if known_inspection else inspection
    failed_inspection = known_inspection.outcome == "failed" if known_inspection else result in {"failed", "fail", "未通过"}
    if dispatch and (not inspection_at or dispatch >= inspection_at) and not failed_inspection:
        candidates["dispatch"] = (dispatch, "dispatched")
    return plan, {
        stage: value for stage, value in candidates.items()
        if stage not in plan.actual and valid_time(record, plan, value[0])
    }


def valid_time(record, plan, at):
    zone = ZoneInfo((plan.inputs.buyer_timezone if plan.inputs else None) or "Asia/Shanghai")
    first = record.order.accepted_on or record.order.at.astimezone(zone).date()
    return first <= at.astimezone(zone).date() and at <= utc_now()


def record_actual(db, deal, actor, record, plan, milestones, *, reason, document_id=None):
    receipt = delivery.Receipt(actor=actor.user_id, at=utc_now(), text=reason)
    before = {}
    for stage, (at, outcome) in milestones.items():
        if previous := plan.actual.get(stage):
            before[stage] = previous.model_dump(mode="json")
        plan.actual[stage] = delivery.ActualMilestone(
            actual_at=at, outcome=outcome, receipt=receipt, document_id=document_id,
        )
    record.latest_update = receipt
    labels = {"passed": "验收通过", "failed": "验收未通过，请先处理并记录复验", "dispatched": "已发运"}
    summary = "。".join(
        f"{labels[outcome]} · {at.astimezone(ZoneInfo('Asia/Shanghai')):%m-%d %H:%M}（北京时间）"
        for at, outcome in milestones.values()
    )
    delivery.save(db, deal, record, receipt, "delivery.actual_recorded", chat_details={
        "actual_summary": summary, "before": before,
        "actual": {stage: plan.actual[stage].model_dump(mode="json") for stage in milestones},
        **({"evidence_id": str(document_id)} if document_id else {}),
    })
