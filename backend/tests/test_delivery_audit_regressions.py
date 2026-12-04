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


def at(day, hour, minute=0):
    return datetime.fromisoformat(f"2026-12-{day:02}T{hour:02}:{minute:02}:00+08:00")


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


def test_working_hours_change_the_recovery_options_without_releasing_a_booking(monkeypatch):
    from app.services import delivery
    from app.services.delivery import WORKING_HOURS_KEY, WorkingHours

    monkeypatch.setattr(delivery, "utc_now", lambda: at(2, 12))

    original = Slot(label="original", start=at(1, 9), end=at(1, 11))
    occupied = Slot(label="occupied", start=at(2, 13), end=at(2, 15))
    later = Slot(label="later", start=at(3, 9), end=at(3, 11))
    night = Slot(label="night", start=at(3, 22), end=at(3, 23))
    receipt = Receipt(actor=uuid4(), at=at(1, 8))
    inputs = DeliveryInputs(ready_at=at(1, 8), due_at=at(6, 12), test_minutes=60, freight=[
        Freight(label="ship", cutoff=at(4, 12), departure=at(4, 14), arrival=at(5, 12)),
    ])
    records = [
        DeliveryRecord(order=receipt, inputs=inputs, disruption=Disruption(slot=original, reported=receipt)),
        DeliveryRecord(order=receipt, inputs=inputs, reschedules=[
            Reschedule(previous=original, confirmed=occupied, receipt=receipt),
        ]),
    ]
    deals = [
        SimpleNamespace(id=uuid4(), title=title, revision=2, delivery=record.model_dump(mode="json"))
        for title, record in zip(("Elbe", "Le Havre"), records, strict=True)
    ]

    class FakeDB:
        def scalars(self, *args):
            return deals

    workspace = SimpleNamespace(id=uuid4(), test_slots=[
        slot.model_dump(mode="json") for slot in (original, occupied, later, night)
    ])
    for weekdays, gap, expected in [
        ([0, 1, 2, 3, 4], 30, later.start), ([1, 2], 0, at(2, 12)), ([1, 2], 30, at(2, 15, 30)),
    ]:
        policy = WorkingHours(timezone="Asia/Shanghai", weekdays=weekdays, starts_at="09:00", ends_at="18:00", gap_minutes=gap)
        workspace.setup = {WORKING_HOURS_KEY: policy.model_dump(mode="json")}
        result = schedule(FakeDB(), workspace)
        elbe, le_havre = result.orders
        assert night not in result.available_slots
        assert le_havre.assignment.slot == occupied
        assert next(window for window in elbe.recovery_windows if window.slot == occupied).occupied_by == "Le Havre"
        alternative = elbe.best_onsite_alternative()
        assert alternative and alternative.slot.start == expected


def test_working_hours_updates_are_saved_and_reject_stale_edits(webhooks):
    client, *_ = webhooks
    route = "/api/v1/delivery/working-hours"
    schedule_route = "/api/v1/delivery/schedule"
    previous = client.get(schedule_route).json()["working_hours"]
    assert previous["gap_minutes"] == 30
    hours = {"timezone": "Europe/Berlin", "weekdays": [0, 2, 4], "starts_at": "08:00", "ends_at": "16:00", "gap_minutes": 0}
    response = client.put(route, json={"working_hours": hours, "previous_working_hours": previous})
    assert response.status_code == 200, response.text
    assert client.get(schedule_route).json()["working_hours"] == hours
    stale = client.put(route, json={"working_hours": {**hours, "ends_at": "17:00"}, "previous_working_hours": previous})
    assert stale.status_code == 409


def test_working_hours_check_the_entire_inspection_in_factory_local_time():
    from app.services.delivery import WorkingHours

    policy = WorkingHours(timezone="Europe/Berlin", weekdays=[1], starts_at="09:00", ends_at="17:00")
    assert policy.contains(at(1, 22), at(2, 0))
    assert not policy.contains(at(1, 23), at(2, 1))
    assert not policy.contains(at(2, 22), at(3, 0))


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


def test_plan_preview_leaves_other_order_untouched_until_confirmed(webhooks):
    from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID
    from app.db.models import Deal, Workspace
    from app.seed import SYNTHETIC_DEAL_ID

    client, _, _, _, sessions = webhooks
    other_id = uuid4()
    receipt = Receipt(actor=DEMO_USER_ID, at=at(4, 9))

    def order(ready, cutoff):
        return DeliveryRecord(order=receipt, automatic_from=at(7, 9), inputs=DeliveryInputs(
            ready_at=ready, due_at=at(8, 19), test_minutes=60, release_minutes=0,
            freight=[Freight(label="ship", cutoff=cutoff, departure=at(7, 18), arrival=at(8, 16))],
        )).model_dump(mode="json")

    with sessions.begin() as db:
        primary = db.get(Deal, SYNTHETIC_DEAL_ID)
        primary.commercial_stage = "won"
        primary.delivery = order(at(7, 10, 30), at(7, 17))
        db.get(Workspace, DEMO_WORKSPACE_ID).test_slots = []
        db.add(Deal(
            id=other_id, title="Other order", workspace_id=DEMO_WORKSPACE_ID,
            manufacturer_company_id=primary.manufacturer_company_id, created_by=DEMO_USER_ID,
            commercial_stage="won", delivery=order(at(7, 9), at(7, 16)),
        ))

    def other_start():
        orders = client.get("/api/v1/delivery/schedule").json()["orders"]
        return datetime.fromisoformat(next(item for item in orders if item["deal_id"] == str(other_id))["assignment"]["slot"]["start"])

    route = f"/api/v1/deals/{SYNTHETIC_DEAL_ID}/delivery"
    original = client.get(route).json()
    body = {"base_revision": original["revision"], "inputs": order(at(7, 9), at(7, 14))["inputs"]}
    assert other_start() == at(7, 9)
    preview = client.put(route, json=body)
    assert preview.status_code == 409, preview.json()
    error = preview.json()["error"]
    assert error["code"] == "schedule_impact_confirmation"
    impact = error["details"]
    assert impact["gap_minutes"] == 30
    assert other_start() == at(7, 9)
    assert client.get(route).json()["revision"] == original["revision"]
    edited_freight = [{**body["inputs"]["freight"][0], "cost": 20}]
    stale = client.put(route, json={
        **body, "inputs": {**body["inputs"], "freight": edited_freight},
        "impact_token": impact["impact_token"], "preview_at": impact["preview_at"],
    })
    assert stale.status_code == 409, stale.json()
    assert stale.json()["error"]["details"]["impact_token"] != impact["impact_token"]
    assert other_start() == at(7, 9)
    accepted = client.put(route, json={
        **body, "impact_token": impact["impact_token"], "preview_at": impact["preview_at"],
    })
    assert accepted.status_code == 200, accepted.json()
    assert other_start() == at(7, 10, 30)
    assert accepted.json()["record"]["schedule_change"]["changes"] == impact["changes"]
