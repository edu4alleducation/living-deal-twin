from datetime import datetime
from types import SimpleNamespace
from uuid import uuid4

from app.db.models import Workspace
from app.seed import DEMO_WORKSPACE_ID
from app.services import delivery
from tests.test_delivery_receipt_verification import ROUTE, attach, singapore_pdfs, start_order
from tests.test_feishu import webhooks

__all__ = ["singapore_pdfs", "webhooks"]



def moment(day, hour):
    return datetime.fromisoformat(f"2026-12-{day:02}T{hour:02}:00:00+08:00")


def test_split_order_reserves_independent_windows_and_recovery_cannot_take_other_release():
    slots = [
        delivery.TestSlot(label=name, start=moment(day, 9), end=moment(day, 11))
        for name, day in (("first", 1), ("second", 2), ("third", 3))
    ]
    receipt = delivery.Receipt(at=moment(1, 8), actor=uuid4())
    plan = delivery.DeliveryInputs(
        ready_at=moment(1, 8), due_at=moment(7, 10), test_minutes=60,
        freight=[delivery.Freight(
            label="road", cutoff=moment(4, 9), departure=moment(4, 11), arrival=moment(7, 9),
        )],
    )
    workspace = SimpleNamespace(id=uuid4(), test_slots=[slot.model_dump() for slot in slots])
    deal = SimpleNamespace(
        id=uuid4(), title="Accepted order", revision=2, delivery={
            "order": receipt.model_dump(),
            "releases": [
                {"number": 1, "items": {"HL-C90": 3}, "inputs": plan.model_dump(),
                 "reschedules": [delivery.Reschedule(
                     previous=slots[2], confirmed=slots[0], receipt=receipt,
                 ).model_dump()]},
                {"number": 2, "items": {"HL-C90": 3}, "inputs": plan.model_dump()},
            ],
        },
    )

    class Database:
        def scalars(self, statement):
            return [deal]

    first, second = delivery.schedule(Database(), workspace).orders
    assert (first.release_number, second.release_number) == (1, 2)
    assert first.assignment.slot == slots[0]
    assert second.assignment.slot == slots[1]
    first_choices = {window.slot.label: window for window in first.recovery_windows}
    assert first_choices["second"].assignment is None
    assert first_choices["second"].occupied_by == second.title
    assert first_choices["third"].assignment.slot == slots[2]


def test_reviewed_buyer_confirmation_identifies_split_quantities():
    from app.services.delivery_receipts import _order_scope

    scope = _order_scope([
        "pandan plant controls pte. ltd.",
        "purchase release confirmation",
        "pp-26073 / po-118",
        "accepted order: 6 hl-c90 cabinets in two releases of 3 each. spare kits excluded.",
    ], "Pandan Plant Controls Pte. Ltd.")
    assert scope is not None
    assert scope.quantities == {"hl-c90": 6}
    assert scope.releases == ({"hl-c90": 3}, {"hl-c90": 3})


def test_completion_waits_for_each_release_and_its_receiving_date(webhooks, singapore_pdfs, monkeypatch):
    client, _, _, _, sessions = webhooks
    monkeypatch.setattr(delivery, "utc_now", lambda: moment(20, 12))
    monkeypatch.setattr(delivery, "quote_checks", lambda *args, **kwargs: ([], []))
    monkeypatch.setattr(delivery, "_screening_checks", lambda *args, **kwargs: ({}, [], {}))
    with sessions.begin() as db:
        deal = start_order(db)
        confirmation = attach(db, deal, "confirmed-order.pdf", singapore_pdfs["buyer-acceptance"])
        receipt = attach(db, deal, "final-receipt.pdf", singapore_pdfs["receipt-consolidated"])
        slots = [
            delivery.TestSlot(label=f"Bench {day}", start=moment(day, 9), end=moment(day, 11))
            for day in (8, 15)
        ]
        db.get(Workspace, DEMO_WORKSPACE_ID).test_slots = [slot.model_dump(mode="json") for slot in slots]
        release_plans = [
            delivery.DeliveryInputs(
                ready_at=moment(ready, 8), due_at=moment(due, 12), test_minutes=60,
                freight=[delivery.Freight(label="Freight", cutoff=moment(ready, 12),
                    departure=moment(ready, 13), arrival=moment(arrival, 10))],
            ).model_dump(mode="json")
            for ready, due, arrival in ((8, 10, 9), (15, 17, 18))
        ]
        start_order(db, confirmation, releases=[
            {"number": 1, "items": {"HL-C90": 3}, "inputs": release_plans[0]},
            {"number": 2, "items": {"HL-C90": 3}},
        ])
        revision = deal.revision

    def complete(rev):
        return client.post(f"{ROUTE}/complete", json={
            "base_revision": rev, "document_id": str(receipt), "reason": "Verified all receipts",
        })

    first_try = complete(revision)
    assert first_try.status_code == 409, first_try.text
    latest_plan = client.put(ROUTE, json={
        "base_revision": revision, "release_number": 2, "inputs": release_plans[1],
    })
    assert latest_plan.status_code == 200, latest_plan.text
    before_second_arrival = complete(latest_plan.json()["revision"])
    assert before_second_arrival.status_code == 409, before_second_arrival.text
    release_plans[1]["freight"][0]["arrival"] = moment(17, 10).isoformat()
    revised = client.put(ROUTE, json={
        "base_revision": latest_plan.json()["revision"], "release_number": 2, "inputs": release_plans[1],
    })
    assert revised.status_code == 200, revised.text
    closed = complete(revised.json()["revision"])
    assert closed.status_code == 200, closed.text
    assert closed.json()["phase"] == "completed"


def test_legacy_confirmed_order_can_enable_split_scheduling_from_reviewed_pdf(webhooks, singapore_pdfs):
    client, _, _, _, sessions = webhooks
    with sessions.begin() as db:
        deal = start_order(db)
        confirmation = attach(db, deal, "accepted-order.pdf", singapore_pdfs["buyer-acceptance"])
        revision = deal.revision
    body = {"base_revision": revision, "confirmation_document_id": str(confirmation)}
    response = client.post(f"{ROUTE}/releases", json=body)
    assert response.status_code == 200, response.text
    updated = response.json()
    assert updated["record"]["order"]["confirmation_document_id"] == str(confirmation)
    assert [item["items"] for item in updated["record"]["releases"]] == [{"HL-C90": 3}, {"HL-C90": 3}]
    after = client.get("/api/v1/delivery/schedule").json()
    batches = [item for item in after["orders"] if item["deal_id"] in ROUTE]
    assert [item["release_number"] for item in batches] == [1, 2]
    assert all(item["assignment"] is None for item in batches)


def test_multi_model_receiving_note_compares_each_release_contents_and_dates():
    from app.services.delivery_receipts import _actual_receipt, _order_scope

    buyer = "Pandan Plant Controls Pte. Ltd."
    order = _order_scope([
        buyer.lower(), "purchase release confirmation", "order reference: po-118",
        "accepted order: 6 hl-c90 cabinets in two releases of 3 each.",
        "accepted order: 2 hl-j25 pumps in two releases of 1 each.",
    ], buyer)
    lines = [
        buyer.lower(), "goods receiving note", "order reference: po-118",
        "receiving staff: sam · receiving acknowledgement", "close-out date: 2026-12-17",
        "release", "receipt date", "model", "quantity", "location",
        "release b", "2026-12-17", "hl-c90", "3 cabinets", "dock",
        "release a", "2026-12-10", "hl-c90", "3 cabinets", "dock",
        "release b", "2026-12-17", "hl-j25", "1 pump", "dock",
        "release a", "2026-12-10", "hl-j25", "1 pump", "dock",
    ]
    assert order is not None
    assert _actual_receipt(lines, buyer, order) == [moment(10, 0).date(), moment(17, 0).date()]
    lines[-4] = "2026-12-09"
    assert _actual_receipt(lines, buyer, order) == []


def test_feishu_keeps_one_event_per_release_and_retires_all_of_them(webhooks):
    from app.integrations.feishu_calendar import reconcile_calendar
    from app.integrations.feishu_models import FeishuInbox

    _, settings, _, _, sessions = webhooks
    settings.feishu_calendar_id = "shared-test-bench"
    settings.web_base_url = "https://example.test"
    creates = []
    removes = []

    class Upstream:
        def put_calendar_event(self, calendar_id, event_id, key, title, link, start, end, *, busy):
            assert calendar_id == settings.feishu_calendar_id
            assert event_id is None and busy
            identifier = str(key)
            creates.append((identifier, title, link, start))
            return identifier

        def remove_calendar_event(self, calendar_id, event_id):
            assert calendar_id == settings.feishu_calendar_id
            removes.append(event_id)

    upstream = Upstream()
    with sessions.begin() as db:
        deal = start_order(db)
        settings.feishu_workspace_id = deal.workspace_id
        slots = [
            delivery.TestSlot(label="Inspection", start=moment(day, 9), end=moment(day, 11))
            for day in (8, 15)
        ]
        db.get(Workspace, deal.workspace_id).test_slots = [slot.model_dump(mode="json") for slot in slots]
        start_order(db, releases=[
            {"number": i, "items": {"HL-C90": 3}, "inputs": delivery.DeliveryInputs(
                ready_at=moment(day, 8), due_at=moment(day + 1, 11), test_minutes=60,
                freight=[delivery.Freight(label="Road", cutoff=moment(day, 13),
                     departure=moment(day, 15), arrival=moment(day + 1, 9))],
            ).model_dump(mode="json")}
            for i, day in enumerate((8, 15), start=1)
        ])

        def calendar_job():
            return FeishuInbox(
                app_id="app", tenant_key="tenant", chat_id="chat", actor_open_id="actor",
                user_id=deal.created_by, workspace_id=deal.workspace_id, event_key=uuid4(),
                operation="calendar_sync", parameters={
                    "calendar_id": settings.feishu_calendar_id, "deal_id": str(deal.id),
                }, received_at=moment(15, 8), available_at=moment(15, 8),
            )

        db.flush()
        original = calendar_job()
        reconcile_calendar(db, settings, upstream, original)
        assert len(creates) == 2
        assert {item[2].rsplit("=", 1)[-1] for item in creates} == {"1", "2"}
        assert set(original.response["releases"]) == {"1", "2"}
        original.finished_at = moment(15, 9)
        db.add(original)
        db.flush()
        duplicate = calendar_job()
        reconcile_calendar(db, settings, upstream, duplicate)
        assert len(creates) == 2 and duplicate.response == original.response
        deal.lifecycle_state = "archived"
        db.flush()
        archived = calendar_job()
        reconcile_calendar(db, settings, upstream, archived)
        assert sorted(removes) == sorted(item[0] for item in creates)
        assert archived.response == {"releases": {"1": {"generation": 1}, "2": {"generation": 1}}}
