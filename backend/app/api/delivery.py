"""Delivery planning reads and editor-only changes."""

from datetime import date, timedelta
from hashlib import sha256
import json
from typing import Annotated, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from fastapi.responses import Response
from pydantic import AwareDatetime, Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.providers import get_provider_client
from app.api.routes import _get_deal
from app.api.schemas import StrictModel
from app.api.workflows import RevisionRequest
from app.auth import Identity, get_current_identity
from app.config import Settings, get_settings
from app.db.models import Deal, User, Workspace, utc_now
from app.db.session import get_db
from app.db.workflows import EvidenceDocument
from app.errors import APIError
from app.integrations.feishu import enqueue_changed_delivery_orders, enqueue_delivery_update
from app.integrations.providers import ProviderClient
from app.services import delivery, delivery_preparation, delivery_receipts, trade_review
from app.services.delivery_preparation_models import DeliveryPreparation, DispatchDraft, InspectionChecklist, ShipmentPackage
from app.services.delivery_preparation_pdf import DocumentKind, render
from app.services.documents import MAX_PDF_BYTES
from app.services.mutations import lock_deal, require_editor, require_revision

router = APIRouter(prefix="/api/v1", tags=["delivery"])


class HomeAttentionState(StrictModel):
    deal_id: UUID
    phase: Literal["review", "awaiting_buyer", "ongoing", "completed", "rejected"]
    has_quote: bool
    has_order: bool
    ready: bool


@router.get("/delivery/home-attention", response_model=list[HomeAttentionState])
def home_attention(
    deal_ids: Annotated[list[UUID], Query(min_length=1, max_length=3)],
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> list[HomeAttentionState]:
    cases = db.scalars(select(Deal).where(
        Deal.workspace_id == identity.workspace_id,
        Deal.id.in_(deal_ids),
        Deal.lifecycle_state == "active",
    ))
    results = []
    for deal in cases:
        view = delivery.case_view(db, deal, include_details=False)
        results.append(HomeAttentionState(
            deal_id=deal.id,
            phase=view.phase,
            has_quote=bool(view.record.quote),
            has_order=bool(view.record.order),
            ready=not view.screening_hold and not view.blockers,
        ))
    return results


class BuyerAcceptanceDate(StrictModel):
    accepted_on: date | None


@router.get("/deals/{deal_id}/documents/{document_id}/buyer-acceptance-date", response_model=BuyerAcceptanceDate)
def read_buyer_acceptance_date(
    deal_id: UUID,
    document_id: UUID,
    response: Response,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
) -> BuyerAcceptanceDate:
    deal = _get_deal(db, identity, deal_id)
    document = db.scalar(select(EvidenceDocument).where(
        EvidenceDocument.id == document_id,
        EvidenceDocument.workspace_id == deal.workspace_id,
        EvidenceDocument.deal_id == deal.id,
        EvidenceDocument.review_state.in_(("pending", "accepted")),
    ))
    if document is None:
        raise APIError(404, "not_found", "Document not found")
    response.headers["Cache-Control"] = "private, no-store"
    return BuyerAcceptanceDate(accepted_on=delivery_receipts.buyer_acceptance_date(document, settings))


class QuoteDecision(RevisionRequest):
    decision: Literal["approve_quote", "confirm_buyer", "reject_deal"]
    reason: str | None = Field(default=None, max_length=500)
    accepted_on: date | None = None
    confirmation_document_id: UUID | None = None
    quotation_document_id: UUID | None = None


class DeliveryCompletion(RevisionRequest):
    document_id: UUID | None = None
    confirmation_document_id: UUID | None = None
    reason: str = Field(default="团队已确认全部实际交付里程碑", max_length=500)


class ActualDeliveryUpdate(RevisionRequest):
    stage: Literal["inspection", "dispatch", "arrival"]
    outcome: Literal["passed", "failed", "dispatched", "received", "issue"]
    actual_at: AwareDatetime
    release_number: int | None = Field(default=None, ge=1, le=100)
    reason: str = Field(default="", max_length=500)
    document_id: UUID | None = None
    receipt_confirmed: bool = False

    @model_validator(mode="after")
    def validate_stage_outcome(self):
        expected = {
            "inspection": {"passed", "failed"},
            "dispatch": {"dispatched", "failed"},
            "arrival": {"received", "issue"},
        }
        if self.outcome not in expected[self.stage]:
            raise ValueError("实际结果必须与当前阶段匹配。")
        if self.stage == "arrival" and self.outcome == "received" and not self.receipt_confirmed:
            raise ValueError("确认已收货时必须确认签收。")
        return self


class RiskDecision(RevisionRequest):
    finding_id: UUID
    reason: str = Field(min_length=1, max_length=500)


class ScreeningApproval(RevisionRequest):
    check: delivery.ScreeningCheck


class ComplianceDiscoveryDecision(RevisionRequest):
    evidence_id: UUID
    decision: Literal["accept", "dismiss"]
    reason: str | None = Field(default=None, max_length=500)


class TradeDecision(RevisionRequest):
    document_id: UUID
    decision: Literal["accept", "reject"]
    reason: str | None = Field(default=None, min_length=1, max_length=500)
    commodity_code: str | None = Field(default=None, max_length=24)
    registration_number: str | None = Field(default=None, max_length=80)
    valid_until: AwareDatetime | None = None


class DeliveryPlanEdit(RevisionRequest):
    inputs: delivery.DeliveryInputs
    release_number: int | None = Field(default=None, ge=1, le=100)
    impact_token: str | None = Field(default=None, min_length=64, max_length=64)
    preview_at: AwareDatetime | None = None
    inspection_day: date | None = None
    inspection_start: AwareDatetime | None = None


# Keep the name used by the delivery planner while preserving the existing
# generated contract name for current clients.
PlanInputChange = DeliveryPlanEdit


class ReleaseScheduleSetup(RevisionRequest):
    confirmation_document_id: UUID | None = None
    replace_draft: bool = False


class CalendarEdit(delivery.BenchCalendar):
    previous_slots: list[delivery.TestSlot]


class WorkingHoursEdit(StrictModel):
    working_hours: delivery.WorkingHours
    previous_working_hours: delivery.WorkingHours


class AvailabilityDayEdit(StrictModel):
    day: date
    unavailable: bool


class RecoveryDecision(RevisionRequest):
    decision: Literal[
        "buyer", "qa", "qa_time", "qa_video", "decline_qa_time", "decline_qa_video",
        "reschedule", "restore_onsite", "keep_schedule", "decline_video", "reopen_video",
    ]
    current_start: AwareDatetime
    new_start: AwareDatetime | None = None
    release_number: int | None = Field(default=None, ge=1, le=100)


@router.get("/deals/{deal_id}/delivery", response_model=delivery.DeliveryCase)
def delivery_case(
    deal_id: UUID,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> delivery.DeliveryCase:
    return delivery.case_view(db, _get_deal(db, identity, deal_id))


class InspectionPreparationEdit(RevisionRequest):
    release_number: int | None = Field(default=None, ge=1, le=100)
    checklist: InspectionChecklist


class DispatchPreparationEdit(RevisionRequest):
    release_number: int | None = Field(default=None, ge=1, le=100)
    shipment: DispatchDraft
    issue: bool = False


@router.get("/deals/{deal_id}/delivery/preparation", response_model=DeliveryPreparation)
def get_delivery_preparation(
    deal_id: UUID, release_number: Annotated[int | None, Query(ge=1, le=100)] = None,
    db: Session = Depends(get_db), identity: Identity = Depends(get_current_identity),
):
    return delivery_preparation.view(db, _get_deal(db, identity, deal_id), release_number)


@router.post("/deals/{deal_id}/delivery/preparation/packing-sheet", response_model=list[ShipmentPackage])
def preview_packing_sheet(
    deal_id: UUID, release_number: Annotated[int | None, Query(ge=1, le=100)] = None,
    file: UploadFile = File(), db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
):
    require_editor(identity)
    deal = _get_deal(db, identity, deal_id)
    preparation = delivery_preparation.view(db, deal, release_number)
    return delivery_preparation.read_packing_sheet(file.file.read(MAX_PDF_BYTES + 1), preparation.dispatch)


def _editable_preparation(db, identity, deal_id, revision, release_number):
    deal = lock_deal(db, identity, deal_id)
    require_revision(deal, revision)
    record = delivery.record_for(deal)
    if not record.order or record.completion or deal.lifecycle_state != "active":
        raise APIError(409, "delivery_preparation_unavailable", "只可编辑履约中的订单。")
    return deal, record, delivery.release_plan(record, release_number)


@router.put("/deals/{deal_id}/delivery/preparation/inspection", response_model=delivery.DeliveryCase)
def update_inspection_checklist(
    deal_id: UUID, body: InspectionPreparationEdit, db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity), settings: Settings = Depends(get_settings),
):
    from app.services.feishu_deal_links import queue_workflow_action

    deal, record, plan = _editable_preparation(db, identity, deal_id, body.base_revision, body.release_number)
    delivery_preparation.save_inspection(db, deal, identity, record, plan, body.checklist)
    queue_workflow_action(db, settings, identity, deal.id, deal.revision, "delivery.inspection_checklist_saved")
    result = delivery.case_view(db, deal)
    db.commit()
    return result


@router.put("/deals/{deal_id}/delivery/preparation/dispatch", response_model=delivery.DeliveryCase)
def update_dispatch_preparation(
    deal_id: UUID, body: DispatchPreparationEdit, db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity), settings: Settings = Depends(get_settings),
):
    deal, record, plan = _editable_preparation(db, identity, deal_id, body.base_revision, body.release_number)
    delivery_preparation.save_dispatch(db, deal, identity, record, plan, body.shipment, issue=body.issue)
    if body.issue:
        enqueue_delivery_update(db, settings, identity.workspace_id, deal.id, deal.revision, "delivery.dispatch_documents_issued", web_actor=identity)
    result = delivery.case_view(db, deal)
    db.commit()
    return result


@router.get("/deals/{deal_id}/delivery/preparation/{number}/{kind}.pdf", response_class=Response,
            responses={200: {"content": {"application/pdf": {}}}})
def download_dispatch_document(
    deal_id: UUID, number: int, kind: DocumentKind,
    release_number: Annotated[int | None, Query(ge=1, le=100)] = None,
    db: Session = Depends(get_db), identity: Identity = Depends(get_current_identity),
):
    deal = _get_deal(db, identity, deal_id)
    plan = delivery.release_plan(delivery.record_for(deal), release_number)
    issue = next((entry for entry in plan.dispatch_issues if entry.number == number), None)
    if issue is None:
        raise APIError(404, "dispatch_document_missing", "未找到本批发运单据。")
    return Response(
        render(issue, kind, logo=delivery_preparation.dispatch_logo(db, deal)), media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{issue.reference}-{kind}.pdf"',
                 "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


class CarrierEtaUpdate(RevisionRequest):
    expected_arrival: AwareDatetime
    release_number: int | None = Field(default=None, ge=1, le=100)


@router.put("/deals/{deal_id}/delivery/carrier-eta", response_model=delivery.DeliveryCase)
def update_carrier_eta(
    deal_id: UUID, body: CarrierEtaUpdate, db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity), settings: Settings = Depends(get_settings),
):
    delivery.lock_workspace(db, identity)
    deal = lock_deal(db, identity, deal_id)
    require_revision(deal, body.base_revision)
    record = delivery.record_for(deal)
    plan = delivery.release_plan(record, body.release_number)
    dispatch = plan.actual.get("dispatch")
    if (not record.order or record.completion or not dispatch or dispatch.outcome != "dispatched"
            or plan.actual.get("arrival")):
        raise APIError(409, "carrier_eta_unavailable", "仅可更新已发运、尚未登记到货的批次。")
    if not dispatch.actual_at or body.expected_arrival <= dispatch.actual_at:
        raise APIError(422, "carrier_eta_before_dispatch", "预计到货须晚于实际发运时间。")
    if plan.carrier_eta == body.expected_arrival:
        return delivery.case_view(db, deal)
    plan.carrier_eta = body.expected_arrival
    eta = body.expected_arrival.astimezone(ZoneInfo("Asia/Shanghai"))
    batch = f"第 {body.release_number} 批 · " if body.release_number else ""
    impact = "，晚于买方到货期限" if plan.inputs and body.expected_arrival > plan.inputs.due_at else ""
    receipt = delivery.Receipt(actor=identity.user_id, at=utc_now(), text=f"{batch}承运方预计 {eta:%m-%d %H:%M} 到货（北京时间）{impact}。")
    record.latest_update = receipt
    delivery.save(db, deal, record, receipt, "delivery.eta_updated", chat_details={"release_number": body.release_number})
    enqueue_delivery_update(db, settings, deal.workspace_id, deal.id, deal.revision, "delivery.eta_updated")
    result = delivery.case_view(db, deal)
    db.commit()
    return result


DeliveryResearchTopic = Literal["inspection_failed", "carrier_changed", "not_ready", "arrival_delayed", "receipt_issue"]
DELIVERY_RESEARCH = {
    "inspection_failed": "工业设备 工厂验收 FAT 未通过 不符合项 整改 复验 流程",
    "carrier_changed": "国际货运 承运班次取消 航次改配 加急运输 处理",
    "not_ready": "外贸 货物未备好 错过截货 改配 延期 处理",
    "arrival_delayed": "国际货运 预计到货延误 核对承运方 ETA 通知收货人",
    "receipt_issue": "国际货运 签收异常 货损 短少 记录 证据 照片",
}


class DeliveryResearch(StrictModel):
    status: Literal["ready", "unavailable"]
    leads: list[delivery.RecoveryLead] = Field(default_factory=list)


@router.get("/deals/{deal_id}/delivery/research", response_model=DeliveryResearch)
def research_delivery_action(
    deal_id: UUID, topic: DeliveryResearchTopic, db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity), provider: ProviderClient = Depends(get_provider_client),
):
    _get_deal(db, identity, deal_id)
    result = provider.zhihu(DELIVERY_RESEARCH[topic], 5, global_search=True)
    if result.status not in {"ok", "no_results"}:
        return DeliveryResearch(status="unavailable")
    leads = [
        delivery.RecoveryLead(title=item.title[:150], url=item.source_url, action=item.quote[:150])
        for item in result.items if item.source_url and item.quote
    ]
    return DeliveryResearch(status="ready", leads=leads[:3])


@router.post("/deals/{deal_id}/delivery/actual", response_model=delivery.DeliveryCase)
def record_delivery_actual(
    deal_id: UUID, body: ActualDeliveryUpdate, db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
):
    from app.services import delivery_execution

    deal = lock_deal(db, identity, deal_id)
    require_revision(deal, body.base_revision)
    record = delivery.record_for(deal)
    if not record.order or record.completion:
        raise APIError(409, "delivery_actual_unavailable", "只可登记履约中的订单进度。")
    plan = delivery.release_plan(record, body.release_number)
    if body.reason and len(body.reason) > 500:
        raise APIError(422, "invalid_delivery_actual", "实际记录说明最多 500 字。")
    delivery_execution.record_actual(db, deal, identity, record, plan,
                                     {body.stage: (body.actual_at, body.outcome, body.receipt_confirmed)},
                                     reason=body.reason, document_id=body.document_id,
                                     receipt_confirmed=body.receipt_confirmed)
    enqueue_delivery_update(db, settings, identity.workspace_id, deal.id, deal.revision, "delivery.actual_recorded", web_actor=identity)
    result = delivery.case_view(db, deal)
    db.commit()
    return result


@router.post("/deals/{deal_id}/delivery/complete", response_model=delivery.DeliveryCase)
def complete_delivery(
    deal_id: UUID,
    body: DeliveryCompletion,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
) -> delivery.DeliveryCase:
    workspace = delivery.lock_workspace(db, identity)
    deal = lock_deal(db, identity, deal_id)
    before = delivery.schedule(db, workspace)
    scheduled_orders = [order for order in before.orders if order.deal_id == deal.id]
    result = delivery.complete_order(
        db, identity, deal, body.base_revision, body.document_id, body.reason,
        settings=settings, scheduled_orders=scheduled_orders,
        confirmation_document_id=body.confirmation_document_id,
    )
    kind = "delivery.completed"
    enqueue_delivery_update(db, settings, workspace.id, deal.id, deal.revision, kind, web_actor=identity)
    enqueue_changed_delivery_orders(db, settings, workspace.id, before, delivery.schedule(db, workspace),
                                    exclude=deal.id)
    db.commit()
    return result


@router.post("/deals/{deal_id}/delivery/decision", response_model=delivery.DeliveryCase)
def delivery_decision(
    deal_id: UUID,
    body: QuoteDecision,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
) -> delivery.DeliveryCase:
    result = apply_delivery_decision(deal_id, body, db, identity, settings)
    db.commit()
    return result


def apply_delivery_decision(
    deal_id: UUID, body: QuoteDecision, db: Session, identity: Identity, settings: Settings,
) -> delivery.DeliveryCase:
    result, kind = delivery.decide_quote(
        db, identity, deal_id, body.base_revision, body.decision, body.reason,
        accepted_on=body.accepted_on, confirmation_document_id=body.confirmation_document_id,
        quotation_document_id=body.quotation_document_id, settings=settings,
    )
    if kind:
        enqueue_delivery_update(db, settings, identity.workspace_id, deal_id, result.revision, kind, web_actor=identity)
    return result


@router.post("/deals/{deal_id}/delivery/risk", response_model=delivery.DeliveryCase)
def accept_delivery_risk(
    deal_id: UUID, body: RiskDecision, db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity), settings: Settings = Depends(get_settings),
) -> delivery.DeliveryCase:
    result = delivery.accept_reviewed_risk(
        db, identity, deal_id, body.base_revision, body.finding_id, body.reason, settings=settings,
    )
    db.commit()
    return result


@router.post("/deals/{deal_id}/delivery/screening/approve", response_model=delivery.DeliveryCase)
def approve_screening(
    deal_id: UUID, body: ScreeningApproval, db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity), settings: Settings = Depends(get_settings),
) -> delivery.DeliveryCase:
    result = delivery.approve_screening(db, identity, deal_id, body.base_revision, body.check, settings=settings)
    db.commit()
    return result


@router.post("/deals/{deal_id}/delivery/compliance/discovery", response_model=delivery.DeliveryCase)
def decide_compliance_discovery(
    deal_id: UUID, body: ComplianceDiscoveryDecision, db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity), settings: Settings = Depends(get_settings),
) -> delivery.DeliveryCase:
    from app.integrations.compliance_library import review_discovery

    result = review_discovery(db, identity, deal_id, body.base_revision, body.evidence_id, body.decision,
                              reason=body.reason, settings=settings)
    db.commit()
    return result


@router.post("/deals/{deal_id}/delivery/trade/{check}/evidence", response_model=delivery.DeliveryCase)
def submit_trade_evidence(
    deal_id: UUID,
    check: trade_review.TradeCheck,
    file: UploadFile = File(),
    base_revision: int = Form(ge=1),
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
) -> delivery.DeliveryCase:
    result = trade_review.submit(db, identity, deal_id, base_revision, check,
                                 file.file.read(MAX_PDF_BYTES + 1), file.filename or "evidence.pdf")
    enqueue_delivery_update(db, settings, identity.workspace_id, deal_id, result.revision, "trade_review")
    db.commit()
    return result


@router.get(
    "/deals/{deal_id}/delivery/trade/counterparty_identity/evidence/{document_id}/preview",
    response_model=trade_review.BuyerRegistrationPreview,
)
def preview_buyer_registration(
    deal_id: UUID, document_id: UUID, db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> trade_review.BuyerRegistrationPreview:
    return trade_review.registration_preview(db, _get_deal(db, identity, deal_id), document_id)


@router.get(
    "/deals/{deal_id}/delivery/trade/{check}/evidence/{document_id}/preview",
    response_model=trade_review.ShipmentTradePreview,
)
def preview_shipment_trade(
    deal_id: UUID, check: trade_review.ShipmentCheck, document_id: UUID, db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> trade_review.ShipmentTradePreview:
    return trade_review.shipment_preview(db, _get_deal(db, identity, deal_id), check, document_id)


@router.post("/deals/{deal_id}/delivery/trade/{check}/decision", response_model=delivery.DeliveryCase)
def decide_trade_evidence(
    deal_id: UUID,
    check: trade_review.TradeCheck,
    body: TradeDecision,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
) -> delivery.DeliveryCase:
    result = trade_review.review(db, identity, deal_id, body.base_revision, check, body.document_id,
                                 body.decision, body.reason, body.commodity_code, body.valid_until,
                                 registration_number=body.registration_number)
    label = delivery.CHECK_LABELS[check]
    verdict = "复核通过" if body.decision == "accept" else "复核未通过"
    buyer = check == "counterparty_identity"
    delivery.record_checklist_turn(
        db, identity, _get_deal(db, identity, deal_id), result,
        "buyer_identity_reviewed" if buyer else "trade_reviewed", settings if buyer else None,
        prompt=f"{verdict} · {label}", reply=f"{label}已{verdict}。",
    )
    if not buyer:
        enqueue_delivery_update(db, settings, identity.workspace_id, deal_id, result.revision, "trade_review")
    db.commit()
    return result


@router.post("/deals/{deal_id}/delivery/recovery", response_model=delivery.SharedSchedule)
def update_recovery(
    deal_id: UUID,
    body: RecoveryDecision,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
) -> delivery.SharedSchedule:
    result = apply_recovery_decision(deal_id, body, db, identity, settings)
    order = next((item for item in result.orders if item.key == (deal_id, body.release_number)), None)
    if order and order.revision != body.base_revision:
        _record_recovery_chat(db, identity, deal_id, result, order.revision, body.release_number)
    db.commit()
    return result


def _record_recovery_chat(db, actor, deal_id, schedule, revision, release_number=None) -> None:
    from app.db.conversations import Conversation, ConversationMessage
    from app.integrations.feishu_delivery import describe_schedule
    from app.services.conversation_worker import _schedule_reply

    row = db.scalar(select(Conversation).where(
        Conversation.workspace_id == actor.workspace_id,
        Conversation.deal_id == deal_id,
        Conversation.archived_at.is_(None),
    ))
    if row is None:
        return
    order = next(item for item in schedule.orders if item.key == (deal_id, release_number))
    receipt = order.record.latest_update
    if receipt and receipt.text:
        db.add(ConversationMessage(
            conversation_id=row.id, request_key=f"web:delivery:{revision}:decision",
            role="user", author_id=actor.user_id, content=receipt.text, details={},
        ))
        db.flush()
    reply = _schedule_reply(describe_schedule(
        schedule, deal_id, show_move=bool(receipt and "同意改期" in (receipt.text or "")), simple_conflict=True,
    ))
    db.add(ConversationMessage(
        conversation_id=row.id, request_key=f"web:delivery:{revision}:status",
        role="assistant", content=reply.text, details=reply.details,
    ))


def apply_recovery_decision(
    deal_id: UUID, body: RecoveryDecision, db: Session, identity: Identity, settings: Settings,
) -> delivery.SharedSchedule:
    workspace = delivery.lock_workspace(db, identity)
    deal = lock_deal(db, identity, deal_id)
    require_revision(deal, body.base_revision)
    schedule = delivery.schedule(db, workspace)
    record = delivery.record_for(deal)
    plan = delivery.release_plan(record, body.release_number)
    order = next((item for item in schedule.orders if item.key == (deal_id, body.release_number)), None)
    previous = (
        order.assignment.slot if order and order.assignment else
        delivery.fixed_slot(order) if order and body.decision == "reschedule" else None
    )
    if not order or not previous or previous.start != body.current_start:
        raise APIError(409, "delivery_plan_changed", "验收排程已变更，请刷新后再确认。")
    receipt = delivery.Receipt(actor=identity.user_id, at=utc_now())
    if body.decision == "reschedule":
        target = next(
            (window.slot for window in order.recovery_windows if window.slot.start == body.new_start),
            previous if previous.start == body.new_start else None,
        )
        if target is None:
            raise APIError(422, "delivery_new_window_required", "请选择共享排程中的新时段。")
        receipt.text = "已记录买方和我方质检同意改期现场验收"
        changed = delivery.confirm_reschedule(order, target, receipt)
        kind = "delivery.test_rescheduled"
    elif body.decision in {"keep_schedule", "restore_onsite"}:
        receipt.text = (delivery.KEEP_SCHEDULE_TEXT if body.decision == "keep_schedule"
                        else "已确认验收员可到场，恢复原时段现场验收")
        changed = delivery.restore_onsite(order, receipt)
        kind = "delivery.onsite_restored"
    elif body.decision == "decline_video":
        receipt.text = "已记录买方拒绝视频验收"
        changed = delivery.decline_remote(order, receipt)
        kind = "delivery.remote_buyer_declined"
    else:
        party = {
            "qa": "qa", "qa_time": "qa_time", "qa_video": "qa_video",
            "decline_qa_time": "qa_time", "decline_qa_video": "qa_video",
        }.get(body.decision, "buyer")
        decline_qa = body.decision.startswith("decline_qa_")
        receipt.text = {
            "buyer": "已记录买方同意视频验收", "qa": "已记录我方质检确认视频验收",
            "qa_time": "质检档期无法配合" if decline_qa else "质检档期已确认",
            "qa_video": "质检无法安排视频见证" if decline_qa else "质检视频见证已确认",
        }[party]
        changed = delivery.confirm_remote(
            order, party, receipt, reopen=body.decision == "reopen_video", decline_qa=decline_qa,
        )
        kind = f"delivery.remote_{party}_{'declined' if decline_qa else 'confirmed'}"
    if changed:
        plan.inputs = order.record.inputs
        plan.disruption = order.record.disruption
        plan.reschedules = order.record.reschedules
        plan.onsite_restorations = order.record.onsite_restorations
        record.latest_update = receipt
        if body.release_number:
            receipt.text = f"第 {body.release_number} 批 · {receipt.text}"
        delivery.save(db, deal, record, receipt, kind)
        updated = delivery.schedule(db, workspace)
        enqueue_delivery_update(db, settings, workspace.id, deal.id, deal.revision, kind)
        enqueue_changed_delivery_orders(db, settings, workspace.id, schedule, updated, exclude=deal.id)
        schedule = updated
    return schedule


@router.post("/deals/{deal_id}/delivery/preview", response_model=delivery.SharedSchedule)
def preview_delivery(
    deal_id: UUID,
    body: PlanInputChange,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> delivery.SharedSchedule:
    """Return a proposed shared schedule without persisting the input change."""
    workspace = delivery.lock_workspace(db, identity)
    case = lock_deal(db, identity, deal_id)
    require_revision(case, body.base_revision)
    record = delivery.record_for(case)
    if record.completion:
        raise APIError(409, "delivery_completed", "订单已交付。")
    if not record.order or case.commercial_stage != "won":
        raise APIError(409, "order_confirmation_required", "请先确认买方已接受。")
    plan = delivery.release_plan(record, body.release_number)
    if plan.inputs is None:
        pending = delivery.case_view(db, case).exceptions
        if pending:
            raise APIError(409, "delivery_checks_pending", "请先完成待处理的核验事项，再安排验收。", {
                "items": pending,
            })
    now = utc_now()
    proposed_at = body.preview_at if body.preview_at and now - timedelta(minutes=10) <= body.preview_at <= now else now
    plan.inputs = body.inputs
    plan.automatic_from = plan.automatic_from or proposed_at
    return delivery.propose_delivery_schedule(
        db, workspace, case.id, record, body.release_number, inspection_day=body.inspection_day,
        inspection_start=body.inspection_start, include_inspection_days=True,
    )


@router.put("/deals/{deal_id}/delivery", response_model=delivery.DeliveryCase)
def update_delivery(
    deal_id: UUID,
    body: DeliveryPlanEdit,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
) -> delivery.DeliveryCase:
    workspace = delivery.lock_workspace(db, identity)
    case = lock_deal(db, identity, deal_id)
    require_revision(case, body.base_revision)
    record = delivery.record_for(case)
    if record.completion:
        raise APIError(409, "delivery_completed", "订单已交付。")
    if not record.order or case.commercial_stage != "won":
        raise APIError(409, "order_confirmation_required", "请先确认买方已接受。")
    plan = delivery.release_plan(record, body.release_number)
    if plan.inputs is None:
        pending = delivery.case_view(db, case).exceptions
        if pending:
            raise APIError(409, "delivery_checks_pending", "请先完成待处理的核验事项，再安排验收。", {
                "items": pending,
            })
    if plan.inputs == body.inputs and plan.automatic_from is not None and body.inspection_start is None:
        return delivery.case_view(db, case)
    before = delivery.schedule(db, workspace)
    now = utc_now()
    proposed_at = body.preview_at if body.preview_at and now - timedelta(minutes=10) <= body.preview_at <= now else now
    if plan.inputs is None and not plan.actual:
        plan.dispatch_documents_required = True
    plan.inputs = body.inputs
    receipt = delivery.Receipt(
        actor=identity.user_id, at=now, text=(
            f"已更新第 {body.release_number} 批交付条件" if body.release_number else "已更新交付条件"
        ),
    )
    plan.automatic_from = plan.automatic_from or proposed_at
    record.latest_update = receipt
    proposed = delivery.propose_delivery_schedule(
        db, workspace, case.id, record, body.release_number, before=before,
        inspection_start=body.inspection_start,
    )
    current_order = next((item for item in proposed.orders if item.key == (case.id, body.release_number)), None)
    assignment = current_order.assignment if current_order else None
    if proposed.initial_inspection_conflict or body.inspection_start is not None:
        if not assignment:
            raise APIError(409, "initial_inspection_conflict", "暂无可用验收时段，请调整条件后重新预览。")
        plan.initial_booking = assignment.slot
    previous = {order.key: order for order in before.orders}
    changes = []
    for order in proposed.orders:
        old = previous.get(order.key)
        if old is None or (old.assignment == order.assignment and old.infeasible_slot == order.infeasible_slot):
            continue
        changes.append({
            "deal_id": str(order.deal_id), "title": order.title, "release_number": order.release_number,
            "revision": old.revision, "confirmed": delivery.fixed_slot(old) is not None,
            "before": old.assignment.model_dump(mode="json") if old.assignment else None,
            "after": order.assignment.model_dump(mode="json") if order.assignment else None,
        })
    if any(change["deal_id"] != str(case.id) for change in changes):
        if any(change["confirmed"] and change["deal_id"] != str(case.id) for change in changes):
            raise APIError(409, "confirmed_schedule_protected", "此变更影响其他已确认订单。请先取得买方及质检同意，再通过改期流程处理。")
        token = sha256(json.dumps({
            "revision": case.revision, "inputs": body.inputs.model_dump(mode="json"),
            "release": body.release_number, "at": proposed_at.isoformat(), "changes": changes,
            "hours": before.working_hours.model_dump(mode="json") if before.working_hours else None,
        }, sort_keys=True).encode()).hexdigest()
        if body.impact_token != token:
            raise APIError(409, "schedule_impact_confirmation", "请核对并确认受影响订单的排程变更。", {
                "changes": changes, "impact_token": token, "preview_at": proposed_at.isoformat(),
                "gap_minutes": before.working_hours.gap_minutes if before.working_hours else 30,
            })
        record.schedule_change = {
            "changes": changes, "confirmed_at": now.isoformat(), "confirmed_by": str(identity.user_id),
            "confirmed_by_name": db.scalar(select(User.display_name).where(User.id == identity.user_id)),
            "gap_minutes": before.working_hours.gap_minutes if before.working_hours else 30,
            "reason": "按共享验收台间隔、截货时间和到货期限重新安排。",
        }
    elif body.impact_token:
        raise APIError(409, "schedule_impact_changed", "排程已更新，请重新保存以核对最新结果。")
    plan.last_assignment = assignment
    if assignment:
        beijing = ZoneInfo("Asia/Shanghai")
        start = assignment.slot.start.astimezone(beijing)
        end = assignment.test_end.astimezone(beijing)
        departure = assignment.freight.departure.astimezone(beijing)
        arrival = assignment.freight.arrival.astimezone(beijing)
        receipt.text += (
            f"。当前排程（北京时间）· 验收 {start:%m-%d %H:%M} 至 {end:%m-%d %H:%M}"
            f" · 计划发运 {departure:%m-%d %H:%M} · 预计到货 {arrival:%m-%d %H:%M}。"
        )
    else:
        receipt.text += "。暂无可行排程，请核对验收条件和截货时间。"
    delivery.save(db, case, record, receipt, "delivery.inputs_updated")
    enqueue_delivery_update(db, settings, workspace.id, case.id, case.revision, "delivery.inputs_updated", web_actor=identity)
    enqueue_changed_delivery_orders(db, settings, workspace.id, before, delivery.schedule(db, workspace), exclude=case.id)
    result = delivery.case_view(db, case)
    db.commit()
    return result


@router.post("/deals/{deal_id}/delivery/releases", response_model=delivery.DeliveryCase)
def enable_release_schedule(
    deal_id: UUID,
    body: ReleaseScheduleSetup,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
) -> delivery.DeliveryCase:
    from app.services.delivery_receipts import reviewed_document

    workspace = delivery.lock_workspace(db, identity)
    deal = lock_deal(db, identity, deal_id)
    require_revision(deal, body.base_revision)
    record = delivery.record_for(deal)
    if record.completion or deal.commercial_stage != "won" or not record.order:
        raise APIError(409, "release_schedule_order_required", "只能为尚未交付的已确认订单设置分批验收。")
    if record.releases:
        return delivery.case_view(db, deal)
    if any((record.disruption, record.reschedules, record.onsite_restorations)):
        raise APIError(409, "release_schedule_confirmed", "已有已确认或暂留的时段，须先核对原排程。")
    if record.inputs and not body.replace_draft:
        raise APIError(409, "release_schedule_draft_exists", "请确认使用分批交付条件替换现有排程。")
    document = reviewed_document(
        db, deal, record.order.confirmation_document_id or body.confirmation_document_id,
    )
    if not document:
        raise APIError(422, "confirmation_document_unavailable", "请选择本商机已核对的采购确认文件。")
    releases = delivery.release_records(db, deal, document, settings)
    if not releases:
        raise APIError(422, "release_schedule_scope_required", "买方确认单须列明已接受的分批数量。")
    before = delivery.schedule(db, workspace)
    record.order.confirmation_document_id = document.id
    record.releases = releases
    record.inputs = None
    record.automatic_from = None
    receipt = delivery.Receipt(actor=identity.user_id, at=utc_now(), text="已按买方确认单设置分批交付")
    record.latest_update = receipt
    kind = "delivery.releases_configured"
    delivery.save(db, deal, record, receipt, kind)
    enqueue_delivery_update(db, settings, workspace.id, deal.id, deal.revision, kind)
    enqueue_changed_delivery_orders(db, settings, workspace.id, before, delivery.schedule(db, workspace), exclude=deal.id)
    result = delivery.case_view(db, deal)
    db.commit()
    return result


@router.get("/delivery/schedule", response_model=delivery.SharedSchedule)
def delivery_schedule(
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> delivery.SharedSchedule:
    workspace = delivery.load_schedule_workspace(db, identity.workspace_id)
    if workspace is None:
        raise APIError(404, "not_found", "工作区不存在。")
    return delivery.schedule(db, workspace)


@router.put("/delivery/calendar", response_model=delivery.SharedSchedule)
def update_calendar(
    body: CalendarEdit,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
) -> delivery.SharedSchedule:
    workspace = delivery.lock_workspace(db, identity)
    current = delivery.BenchCalendar(slots=workspace.test_slots or [])
    if body.previous_slots != current.slots:
        raise APIError(409, "calendar_changed", "验收时段已更新，请重新打开编辑。")
    before = delivery.schedule(db, workspace)
    for order in before.orders:
        if fixed := delivery.fixed_slot(order):
            if any(slot.same_window(fixed) for slot in current.slots) and not any(
                slot.same_window(fixed) for slot in body.slots
            ):
                raise APIError(409, "confirmed_window", "请先为订单确认新的验收时段。")
    workspace.test_slots = body.model_dump(mode="json")["slots"]
    result = delivery.schedule(db, workspace)
    enqueue_changed_delivery_orders(db, settings, workspace.id, before, result)
    db.commit()
    return result


@router.put("/delivery/working-hours", response_model=delivery.SharedSchedule)
def update_working_hours(
    body: WorkingHoursEdit,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
) -> delivery.SharedSchedule:
    workspace = delivery.lock_workspace(db, identity)
    if body.previous_working_hours != delivery.working_hours_for(workspace):
        raise APIError(409, "working_hours_changed", "验收工作时间已更新，请重新打开编辑。")
    before = delivery.schedule(db, workspace)
    workspace.setup = {
        **(workspace.setup or {}),
        delivery.WORKING_HOURS_KEY: body.working_hours.model_dump(mode="json"),
    }
    result = delivery.schedule(db, workspace)
    enqueue_changed_delivery_orders(db, settings, workspace.id, before, result)
    db.commit()
    return result


@router.put("/delivery/availability-day", response_model=delivery.SharedSchedule)
def update_availability_day(
    body: AvailabilityDayEdit,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
) -> delivery.SharedSchedule:
    workspace = delivery.lock_workspace(db, identity)
    days = delivery.unavailable_days_for(workspace)
    if (body.day in days) == body.unavailable:
        return delivery.schedule(db, workspace)
    zone = ZoneInfo(delivery.working_hours_for(workspace).timezone)
    if body.unavailable and body.day < utc_now().astimezone(zone).date():
        raise APIError(422, "inspection_day_in_past", "请选择今天或之后的日期。")
    before = delivery.schedule(db, workspace)
    if body.unavailable:
        days.add(body.day)
    else:
        days.discard(body.day)
    workspace.setup = {
        **(workspace.setup or {}),
        delivery.UNAVAILABLE_DAYS_KEY: [day.isoformat() for day in sorted(days)],
    }
    result = delivery.schedule(db, workspace)
    enqueue_changed_delivery_orders(db, settings, workspace.id, before, result)
    db.commit()
    return result
