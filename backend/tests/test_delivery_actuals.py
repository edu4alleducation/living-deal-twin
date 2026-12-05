from datetime import datetime
from uuid import uuid4

from app.services import delivery
from app.services.delivery import ActualMilestone, DeliveryPlan, Receipt, ScheduledOrder
from tests.test_delivery_receipt_verification import ROUTE, start_order
from tests.test_feishu import webhooks

__all__ = ["webhooks"]


def moment(day: int, hour: int, minute: int = 0) -> datetime:
    return datetime.fromisoformat(f"2026-12-{day:02}T{hour:02}:{minute:02}:00+08:00")


def test_legacy_actual_is_upgraded_once_and_latest_map_is_retained():
    receipt = Receipt(actor=uuid4(), at=moment(2, 8))
    milestone = ActualMilestone(actual_at=moment(3, 9), outcome="passed", receipt=receipt)
    plan = DeliveryPlan.model_validate({"actual": {"inspection": milestone.model_dump(mode="json")}})

    assert plan.actual["inspection"] == milestone
    assert plan.actual_history["inspection"] == [milestone]
    round_trip = DeliveryPlan.model_validate(plan.model_dump(mode="json"))
    assert round_trip.actual_history["inspection"] == [milestone]
    duplicated = DeliveryPlan.model_validate({
        "actual": {"inspection": milestone.model_dump(mode="json")},
        "actual_history": {"inspection": [milestone.model_dump(mode="json")] * 2},
    })
    assert duplicated.actual_history["inspection"] == [milestone]


def test_dynamic_freight_uses_inspection_ready_and_buyer_window():
    inputs = delivery.DeliveryInputs(
        ready_at=moment(2, 8), due_at=moment(8, 18), test_minutes=60, release_minutes=30,
        freight=[], transit_minutes=120,
        buyer_available_from=moment(2, 9), buyer_available_until=moment(2, 12),
    )
    order = ScheduledOrder(
        deal_id=uuid4(), title="Dynamic", revision=1,
        record=delivery.DeliveryRecord(order=Receipt(actor=uuid4(), at=moment(1, 8)), inputs=inputs),
    )
    slot = delivery.TestSlot(label="bench", start=moment(2, 9), end=moment(2, 10))
    assignment = delivery.candidate(order, slot)
    assert assignment is not None
    assert assignment.freight.cutoff == moment(2, 10, 30)
    assert assignment.freight.departure == moment(2, 10, 30)
    assert assignment.freight.arrival == moment(2, 12, 30)
    assert assignment.freight.cost == 0
    assert delivery.candidate(order, delivery.TestSlot(label="early", start=moment(2, 8), end=moment(2, 9))) is None


def test_dynamic_freight_uses_fixed_departure_as_default_cutoff():
    inputs = delivery.DeliveryInputs(
        ready_at=moment(2, 8), due_at=moment(8, 18), test_minutes=60,
        freight=[], transit_minutes=120, departure_at=moment(2, 14),
    )
    order = ScheduledOrder(
        deal_id=uuid4(), title="Fixed departure", revision=1,
        record=delivery.DeliveryRecord(order=Receipt(actor=uuid4(), at=moment(1, 8)), inputs=inputs),
    )
    assignment = delivery.candidate(
        order, delivery.TestSlot(label="bench", start=moment(2, 9), end=moment(2, 10)),
    )
    assert assignment is not None
    assert assignment.freight.cutoff == moment(2, 14)
    assert assignment.freight.departure == moment(2, 14)


def test_actual_flow_keeps_failures_and_requires_all_three_confirmations(webhooks, monkeypatch):
    from app.services import delivery_execution

    client, _, _, _, sessions = webhooks
    now = moment(20, 12)
    monkeypatch.setattr(delivery, "utc_now", lambda: now)
    monkeypatch.setattr(delivery_execution, "utc_now", lambda: now)
    with sessions.begin() as db:
        deal = start_order(db)
        revision = deal.revision

    def actual(revision, stage, outcome, at, **extra):
        return client.post(f"{ROUTE}/actual", json={
            "base_revision": revision,
            "stage": stage,
            "outcome": outcome,
            "actual_at": at.isoformat(),
            **extra,
        })

    failed = actual(revision, "inspection", "failed", moment(10, 9))
    assert failed.status_code == 200, failed.text
    revision = failed.json()["revision"]
    blocked = actual(revision, "dispatch", "dispatched", moment(11, 9))
    assert blocked.status_code == 409
    retried = actual(revision, "inspection", "passed", moment(11, 10))
    assert retried.status_code == 200, retried.text
    revision = retried.json()["revision"]
    dispatched = actual(revision, "dispatch", "dispatched", moment(12, 9))
    assert dispatched.status_code == 200, dispatched.text
    revision = dispatched.json()["revision"]
    issue = actual(revision, "arrival", "issue", moment(13, 9))
    assert issue.status_code == 200, issue.text
    revision = issue.json()["revision"]
    received = actual(revision, "arrival", "received", moment(14, 9), receipt_confirmed=True)
    assert received.status_code == 200, received.text
    state = received.json()
    assert len(state["record"]["actual_history"]["inspection"]) == 2
    assert len(state["record"]["actual_history"]["arrival"]) == 2
    assert state["record"]["actual"]["arrival"]["outcome"] == "received"

    completed = client.post(f"{ROUTE}/complete", json={"base_revision": state["revision"]})
    assert completed.status_code == 200, completed.text
    assert completed.json()["record"]["completion"]["document_id"] is None


def test_delivery_preview_does_not_persist_plan_inputs(webhooks, monkeypatch):
    client, _, _, _, sessions = webhooks
    monkeypatch.setattr(delivery, "utc_now", lambda: moment(2, 8))
    monkeypatch.setattr(delivery, "quote_checks", lambda *args, **kwargs: ([], []))
    monkeypatch.setattr(delivery, "_screening_checks", lambda *args, **kwargs: ({}, [], {}))
    with sessions.begin() as db:
        deal = start_order(db)
        revision = deal.revision

    inputs = {
        "ready_at": moment(2, 8).isoformat(), "due_at": moment(8, 18).isoformat(),
        "test_minutes": 60, "release_minutes": 30, "freight": [], "transit_minutes": 120,
    }
    preview = client.post(f"{ROUTE}/preview", json={"base_revision": revision, "inputs": inputs})
    assert preview.status_code == 200, preview.text
    persisted = client.get(ROUTE).json()
    assert persisted["revision"] == revision
    assert persisted["record"].get("inputs") is None


def test_completion_retains_last_planned_assignment(webhooks, monkeypatch):
    from app.auth import Identity
    from tests.test_delivery_receipt_verification import confirm_actuals

    client, settings, _, _, sessions = webhooks
    monkeypatch.setattr(delivery, "utc_now", lambda: moment(20, 12))
    assignment = delivery.Assignment(
        slot=delivery.TestSlot(label="bench", start=moment(10, 9), end=moment(10, 10)),
        test_end=moment(10, 10),
        freight=delivery.Freight(
            label="road", cutoff=moment(10, 11), departure=moment(10, 12),
            arrival=moment(12, 12), cost=0,
        ), mode="onsite", lateness_seconds=0,
    )
    with sessions.begin() as db:
        deal = start_order(db)
        confirm_actuals(deal, at=moment(10, 9))
        order = ScheduledOrder(
            deal_id=deal.id, title=deal.title, revision=deal.revision,
            record=delivery.record_for(deal), assignment=assignment,
        )
        result = delivery.complete_order(
            db, Identity(deal.created_by, deal.workspace_id, "owner", str(deal.created_by)),
            deal, deal.revision, None, "已确认全部实际结果", settings=settings,
            scheduled_orders=[order],
        )
        assert result.record.last_assignment == assignment
    persisted = client.get(ROUTE).json()
    assert persisted["phase"] == "completed"
    assert persisted["record"]["last_assignment"]["freight"]["departure"] == moment(10, 12).isoformat()
