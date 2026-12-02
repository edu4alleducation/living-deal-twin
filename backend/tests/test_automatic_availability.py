from datetime import datetime, timedelta

from app.api import delivery as delivery_api
from app.db.models import Workspace
from app.seed import DEMO_WORKSPACE_ID
from app.services import delivery
from tests.test_delivery_receipt_verification import ROUTE, start_order
from tests.test_feishu import webhooks

__all__ = ["webhooks"]


def at(day, hour, minute=0):
    return datetime.fromisoformat(f"2026-12-{day:02}T{hour:02}:{minute:02}:00+08:00")


def test_shared_bench_schedules_two_releases_and_keeps_a_confirmed_window_on_closure(webhooks, monkeypatch):
    client, _, _, _, sessions = webhooks
    monkeypatch.setattr(delivery, "utc_now", lambda: at(2, 8))
    monkeypatch.setattr(delivery_api, "utc_now", lambda: at(2, 8))
    monkeypatch.setattr(delivery, "quote_checks", lambda *args, **kwargs: ([], []))
    monkeypatch.setattr(delivery, "_screening_checks", lambda *args, **kwargs: ({}, [], {}))
    with sessions.begin() as db:
        deal = start_order(db, releases=[
            {"number": 1, "items": {"HL-C90": 3}},
            {"number": 2, "items": {"HL-C90": 3}},
        ])
        db.get(Workspace, DEMO_WORKSPACE_ID).test_slots = []
        revision = deal.revision
    inputs = delivery.DeliveryInputs(
        ready_at=at(2, 8), due_at=at(8, 12), test_minutes=90, release_minutes=30,
        freight=[delivery.Freight(label="truck", cutoff=at(7, 12), departure=at(7, 13), arrival=at(8, 10))],
    ).model_dump(mode="json")
    for release in (1, 2):
        response = client.put(ROUTE, json={"base_revision": revision, "release_number": release, "inputs": inputs})
        assert response.status_code == 200, response.text
        revision = response.json()["revision"]

    schedule = client.get("/api/v1/delivery/schedule").json()
    first, second = schedule["orders"]
    assert schedule["slots"] == []
    assert datetime.fromisoformat(first["assignment"]["slot"]["start"]) == at(2, 9)
    assert datetime.fromisoformat(second["assignment"]["slot"]["start"]) == at(2, 10, 30)
    alternative = next(window for window in first["recovery_windows"] if window["assignment"])
    rescheduled = client.post(f"{ROUTE}/recovery", json={
        "base_revision": revision, "release_number": 1, "decision": "reschedule",
        "current_start": first["assignment"]["slot"]["start"], "new_start": alternative["slot"]["start"],
    })
    assert rescheduled.status_code == 200, rescheduled.text

    day = datetime.fromisoformat(alternative["slot"]["start"]).astimezone(at(2, 8).tzinfo).date()
    route = "/api/v1/delivery/availability-day"
    closed = client.put(route, json={"day": day.isoformat(), "unavailable": True})
    assert closed.status_code == 200, closed.text
    first, second = closed.json()["orders"]
    assert closed.json()["unavailable_days"] == [day.isoformat()]
    assert first["assignment"] is None
    assert first["infeasible_slot"] == alternative["slot"]
    assert datetime.fromisoformat(second["assignment"]["slot"]["start"]) >= datetime.combine(
        day + timedelta(days=1), at(2, 9).timetz()
    )
    reopened = client.put(route, json={"day": day.isoformat(), "unavailable": False})
    assert reopened.status_code == 200, reopened.text
    assert reopened.json()["unavailable_days"] == []
    assert reopened.json()["orders"][0]["assignment"]["slot"] == alternative["slot"]


def test_full_inspection_skips_closed_hours_and_does_not_miss_freight_cutoff(webhooks, monkeypatch):
    client, _, _, _, sessions = webhooks
    monkeypatch.setattr(delivery_api, "utc_now", lambda: at(4, 17))
    monkeypatch.setattr(delivery, "utc_now", lambda: at(4, 17))
    monkeypatch.setattr(delivery, "quote_checks", lambda *args, **kwargs: ([], []))
    monkeypatch.setattr(delivery, "_screening_checks", lambda *args, **kwargs: ({}, [], {}))
    with sessions.begin() as db:
        deal = start_order(db)
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        workspace.test_slots = []
        revision = deal.revision
    inputs = delivery.DeliveryInputs(
        ready_at=at(4, 18), due_at=at(8, 12), test_minutes=90, release_minutes=30,
        freight=[delivery.Freight(label="truck", cutoff=at(7, 12), departure=at(7, 13), arrival=at(8, 10))],
    ).model_dump(mode="json")
    updated = client.put(ROUTE, json={"base_revision": revision, "inputs": inputs})
    assert updated.status_code == 200, updated.text
    order = client.get("/api/v1/delivery/schedule").json()["orders"][0]
    assert datetime.fromisoformat(order["assignment"]["slot"]["start"]) == at(7, 9)
    closure = client.put("/api/v1/delivery/availability-day", json={"day": "2026-12-07", "unavailable": True})
    assert closure.status_code == 200, closure.text
    assert closure.json()["orders"][0]["assignment"] is None
