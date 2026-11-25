"""Regressions for delivery failures identified in the audit."""

import json
from datetime import datetime
from types import SimpleNamespace
from uuid import uuid4

from app.integrations.feishu_delivery import _reschedule_matches
from app.services.delivery import (
    DeliveryInputs,
    DeliveryRecord,
    Disruption,
    Freight,
    OnsiteRestoration,
    Receipt,
    Reschedule,
    confirm_reschedule,
    schedule,
)
from app.services.delivery import (
    TestSlot as Slot,
)
from tests.test_feishu import webhooks

__all__ = ["webhooks"]


def at(day, hour):
    return datetime.fromisoformat(f"2026-12-{day:02}T{hour:02}:00:00+08:00")


def test_confirmed_slot_becomes_stranded_after_valid_duration_edit():
    original = Slot(label="original", start=at(1, 9), end=at(1, 10))
    confirmed = Slot(label="confirmed", start=at(2, 9), end=at(2, 10))
    later = Slot(label="later and long enough", start=at(3, 9), end=at(3, 12))
    receipt = Receipt(actor=uuid4(), at=at(1, 8))
    record = DeliveryRecord(
        order=receipt,
        inputs=DeliveryInputs(
            ready_at=at(1, 8),
            due_at=at(6, 12),
            test_minutes=60,
            freight=[
                Freight(label="ship", cutoff=at(4, 12), departure=at(4, 14), arrival=at(5, 12))
            ],
        ),
        reschedules=[Reschedule(previous=original, confirmed=confirmed, receipt=receipt)],
    )
    deal = SimpleNamespace(
        id=uuid4(), title="confirmed order", delivery=record.model_dump(mode="json"), revision=2
    )

    class FakeDB:
        def scalars(self, *args):
            return [deal]

    workspace = SimpleNamespace(
        id=uuid4(),
        test_slots=[slot.model_dump(mode="json") for slot in [original, confirmed, later]],
    )
    assert schedule(FakeDB(), workspace).orders[0].assignment.slot.label == "confirmed"
    # This satisfies DeliveryInputs validation and the update route accepts it.
    record.inputs = DeliveryInputs.model_validate(
        {**record.inputs.model_dump(), "test_minutes": 120}
    )
    deal.delivery = record.model_dump(mode="json")
    order = schedule(FakeDB(), workspace).orders[0]
    assert order.assignment is None
    assert [window.slot for window in order.recovery_windows if window.assignment] == [later]
    assert confirm_reschedule(order, later, receipt)


def test_explicit_london_instruction_matches_london_wall_time():
    slots = [
        Slot(label="11 Beijing", start=at(2, 11), end=at(2, 12)),
        Slot(label="11 London", start=at(2, 19), end=at(2, 20)),
    ]
    matches = _reschedule_matches("move to Wednesday at 11 am London time", slots)
    assert [slot.label for slot in matches] == ["11 London"]


def test_archiving_synced_order_enqueues_calendar_cleanup(webhooks):
    from sqlalchemy import select

    from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID
    from app.db.models import Deal, Workspace, utc_now
    from app.integrations.feishu import enqueue_delivery_update
    from app.integrations.feishu_models import FeishuInbox
    from app.seed import SYNTHETIC_DEAL_ID
    from tests.test_feishu import ACTOR, APP, CHAT, DRAIN_AUTH, ROOT, TENANT

    client, settings, deliveries, downloads, sessions = webhooks
    settings.feishu_calendar_id = "audit@group.calendar.feishu.cn"
    slot = Slot(label="inspection", start=at(2, 9), end=at(2, 10))
    receipt = Receipt(actor=DEMO_USER_ID, at=at(1, 8))
    record = DeliveryRecord(
        order=receipt,
        inputs=DeliveryInputs(
            ready_at=at(1, 8),
            due_at=at(6, 12),
            test_minutes=60,
            freight=[
                Freight(label="ship", cutoff=at(4, 12), departure=at(4, 14), arrival=at(5, 12))
            ],
        ),
        onsite_restorations=[OnsiteRestoration(disruption=Disruption(slot=slot, reported=receipt), receipt=receipt)],
        latest_update=receipt,
    )
    with sessions() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        deal.commercial_stage = "won"
        deal.delivery = record.model_dump(mode="json")
        db.get(Workspace, DEMO_WORKSPACE_ID).test_slots = [slot.model_dump(mode="json")]
        now = utc_now()
        db.add(
            FeishuInbox(
                event_key=uuid4(),
                app_id=APP,
                tenant_key=TENANT,
                chat_id=CHAT,
                actor_open_id=ACTOR,
                user_id=DEMO_USER_ID,
                workspace_id=DEMO_WORKSPACE_ID,
                operation="open_deal",
                parameters={"deal_id": str(deal.id), "sent_message_id": "om_audit_anchor"},
                response={"msg_type": "interactive"},
                received_at=now,
                available_at=now,
                finished_at=now,
            )
        )
        db.commit()
        enqueue_delivery_update(
            db, settings, DEMO_WORKSPACE_ID, deal.id, deal.revision, "audit_initial", notify=False
        )
        db.commit()
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert [request.method for request in settings.calendar_calls] == ["POST"]
    path = f"/api/v1/deals/{SYNTHETIC_DEAL_ID}"
    plan = client.get(f"{path}/delivery").json()
    revised = client.put(f"{path}/delivery", json={
        "base_revision": plan["revision"],
        "inputs": {**plan["record"]["inputs"], "ready_at": slot.start.isoformat()},
    })
    assert revised.status_code == 200, revised.json()
    client.post(f"{ROOT}/drain", headers=DRAIN_AUTH)
    assert "验收排程已确定" in deliveries[-1]["content"]
    assert "现场验收已恢复" not in deliveries[-1]["content"]
    plan = revised.json()
    updated = client.put(f"{path}/delivery", json={
        "base_revision": plan["revision"],
        "inputs": {**plan["record"]["inputs"], "ready_at": at(2, 10).isoformat()},
    })
    assert updated.status_code == 200, updated.json()
    client.post(f"{ROOT}/drain", headers=DRAIN_AUTH)
    assert [request.method for request in settings.calendar_calls] == ["POST", "PATCH"]
    held = json.loads(settings.calendar_calls[-1].content)
    assert held["free_busy_status"] == "busy" and "原时段暂留" in held["summary"]
    assert held["start_time"]["timestamp"] == str(int(slot.start.timestamp()))
    revision = client.get(path).json()["revision"]
    with sessions() as db:
        inbox_ids_before = list(db.scalars(select(FeishuInbox.id)))
    archived = client.patch(path, json={"base_revision": revision, "status": "archived"})
    assert archived.status_code == 200, archived.json()
    assert str(SYNTHETIC_DEAL_ID) not in {
        order["deal_id"] for order in client.get("/api/v1/delivery/schedule").json()["orders"]
    }
    with sessions() as db:
        assert set(db.scalars(select(FeishuInbox.id))) > set(inbox_ids_before)
    client.post(f"{ROOT}/drain", headers=DRAIN_AUTH)
    assert [request.method for request in settings.calendar_calls] == ["POST", "PATCH", "DELETE"]


def test_buyer_timezone_and_daylight_saving_fold():
    from datetime import timedelta

    early = datetime.fromisoformat("2026-10-25T00:30:00+00:00")
    late = early + timedelta(hours=1)
    repeated = [
        Slot(label=str(start), start=start, end=start + timedelta(minutes=30))
        for start in (early, late)
    ]
    assert _reschedule_matches("Sunday at 1:30 am London time", repeated) == []
    slots = [Slot(label="11 London", start=at(2, 19), end=at(2, 20))]
    assert (
        _reschedule_matches(
            "Wednesday at 11 am buyer local time", slots, buyer_zone="Europe/London"
        )
        == slots
    )
    assert _reschedule_matches("Wednesday at 11 am buyer local time", slots) == []


def test_numeric_timezone_offset_does_not_select_utc_wall_time():
    start = datetime.fromisoformat("2026-11-27T08:00:00+00:00")
    utc_start = datetime.fromisoformat("2026-11-27T10:00:00+00:00")
    slots = [
        Slot(label="correct", start=start, end=utc_start),
        Slot(
            label="wrong", start=utc_start, end=datetime.fromisoformat("2026-11-27T11:00:00+00:00")
        ),
    ]
    assert _reschedule_matches("2026-11-27 10:00 UTC+2", slots) == [slots[0]]
