"""Delivery planning reads and editor-only changes."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.api.routes import _get_deal
from app.api.workflows import RevisionRequest
from app.auth import Identity, get_current_identity
from app.db.models import Workspace, utc_now
from app.db.session import get_db
from app.errors import APIError
from app.services import delivery
from app.services.mutations import lock_deal, require_revision

router = APIRouter(prefix="/api/v1", tags=["delivery"])


class QuoteDecision(RevisionRequest):
    decision: Literal["approve_quote", "confirm_buyer"]


class DeliveryPlanEdit(RevisionRequest):
    inputs: delivery.DeliveryInputs


class CalendarEdit(delivery.BenchCalendar):
    previous_slots: list[delivery.TestSlot]


@router.get("/deals/{deal_id}/delivery", response_model=delivery.DeliveryCase)
def delivery_case(
    deal_id: UUID,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> delivery.DeliveryCase:
    return delivery.case_view(db, _get_deal(db, identity, deal_id))


@router.post("/deals/{deal_id}/delivery/decision", response_model=delivery.DeliveryCase)
def delivery_decision(
    deal_id: UUID,
    body: QuoteDecision,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> delivery.DeliveryCase:
    result = delivery.decide_quote(db, identity, deal_id, body.base_revision, body.decision)
    db.commit()
    return result


@router.put("/deals/{deal_id}/delivery", response_model=delivery.DeliveryCase)
def update_delivery(
    deal_id: UUID,
    body: DeliveryPlanEdit,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> delivery.DeliveryCase:
    delivery.lock_workspace(db, identity)
    case = lock_deal(db, identity, deal_id)
    require_revision(case, body.base_revision)
    record = delivery.record_for(case)
    if not record.order or case.commercial_stage != "won":
        raise APIError(409, "order_confirmation_required", "请先确认买方已接受。")
    record.inputs = body.inputs
    receipt = delivery.Receipt(actor=identity.user_id, at=utc_now(), text="已更新交付条件")
    delivery.save(db, case, record, receipt, "delivery.inputs_updated")
    result = delivery.case_view(db, case)
    db.commit()
    return result


@router.get("/delivery/schedule", response_model=delivery.SharedSchedule)
def delivery_schedule(
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> delivery.SharedSchedule:
    workspace = db.get(Workspace, identity.workspace_id)
    if workspace is None:
        raise APIError(404, "not_found", "工作区不存在。")
    return delivery.schedule(db, workspace)


@router.put("/delivery/calendar", response_model=delivery.SharedSchedule)
def update_calendar(
    body: CalendarEdit,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
) -> delivery.SharedSchedule:
    workspace = delivery.lock_workspace(db, identity)
    current = delivery.BenchCalendar(slots=workspace.test_slots or [])
    if body.previous_slots != current.slots:
        raise APIError(409, "calendar_changed", "验收时段已更新，请重新打开编辑。")
    for order in delivery.schedule(db, workspace).orders:
        if order.record.reschedules:
            fixed = order.record.reschedules[-1].confirmed
            if not any(slot.same_window(fixed) for slot in body.slots):
                raise APIError(409, "confirmed_window", "请先为订单确认新的验收时段。")
    workspace.test_slots = body.model_dump(mode="json")["slots"]
    result = delivery.schedule(db, workspace)
    db.commit()
    return result
