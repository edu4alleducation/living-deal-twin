from datetime import datetime, timedelta
from uuid import uuid4

from app.api import delivery as delivery_api
from app.auth import Identity
from app.db.models import Deal, Workspace
from app.seed import DEMO_WORKSPACE_ID
from app.services import delivery, workspace_chat_actions
from tests.test_delivery_receipt_verification import ROUTE, start_order
from tests.test_feishu import webhooks

__all__ = ["webhooks"]


def at(day, hour, minute=0):
    return datetime.fromisoformat(f"2026-12-{day:02}T{hour:02}:{minute:02}:00+08:00")


def test_initial_schedule_explains_an_occupied_bench_before_confirmation(webhooks, monkeypatch):
    client, _, _, _, sessions = webhooks
    monkeypatch.setattr(delivery, "utc_now", lambda: at(2, 8))
    monkeypatch.setattr(delivery_api, "utc_now", lambda: at(2, 8))
    monkeypatch.setattr(delivery, "quote_checks", lambda *args, **kwargs: ([], []))
    monkeypatch.setattr(delivery, "_screening_checks", lambda *args, **kwargs: ({}, [], {}))
    with sessions.begin() as db:
        deal = start_order(db)
        db.get(Workspace, DEMO_WORKSPACE_ID).test_slots = []
        receipt = delivery.Receipt(actor=deal.created_by, at=at(2, 8))
        other_id = uuid4()
        db.add(Deal(
            id=other_id, workspace_id=deal.workspace_id,
            manufacturer_company_id=deal.manufacturer_company_id, created_by=deal.created_by,
            title="Le Havre", commercial_stage="won", delivery=delivery.DeliveryRecord(
                order=receipt, automatic_from=receipt.at,
                inputs=delivery.DeliveryInputs(
                    ready_at=at(2, 9), due_at=at(3, 17), test_minutes=120, release_minutes=30,
                    freight=[delivery.Freight(label="truck", cutoff=at(2, 11, 30), departure=at(2, 12), arrival=at(3, 15))],
                ),
            ).model_dump(mode="json"),
        ))
        deal_id, revision = deal.id, deal.revision

    body = {"base_revision": revision, "inputs": delivery.DeliveryInputs(
        ready_at=at(2, 9), due_at=at(3, 17), test_minutes=120, release_minutes=30,
        buyer_available_from=at(2, 9), buyer_available_until=at(2, 16),
        freight=[delivery.Freight(label="truck", cutoff=at(2, 14), departure=at(2, 15), arrival=at(3, 16))],
    ).model_dump(mode="json")}
    preview = client.post(f"{ROUTE}/preview", json=body)
    assert preview.status_code == 200, preview.text
    result = preview.json()
    assert result["initial_inspection_conflict"]["occupied_by"] == "Le Havre"
    suggested = next(order for order in result["orders"] if order["deal_id"] == str(deal_id))
    assert datetime.fromisoformat(suggested["assignment"]["slot"]["start"]) == at(2, 11, 30)
    assert suggested["assignment"]["lateness_seconds"] == 0
    assert client.get(ROUTE).json()["record"]["inputs"] is None
    with sessions() as db:
        deal = db.get(Deal, deal_id)
        workspace = db.get(Workspace, deal.workspace_id)
        actor = Identity(deal.created_by, workspace.id, "owner", "local-test")
        reply, _ = workspace_chat_actions.prepare(
            db, actor, workspace, deal, "预览交付安排",
            workspace_chat_actions.WorkspaceActionIntent(kind="delivery_plan", delivery_inputs=body["inputs"]),
        )
        assert "Le Havre" in reply
        assert "间隔 30 分钟" in reply
        assert "建议安排（北京时间）：验收 2026-12-02 11:30" in reply

    confirmed = client.put(ROUTE, json=body)
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["record"]["last_assignment"] == suggested["assignment"]
    assert confirmed.json()["record"]["disruption"] is None
    assert confirmed.json()["record"]["reschedules"] == []
    scheduled = client.get("/api/v1/delivery/schedule").json()["orders"]
    other = next(order for order in scheduled if order["deal_id"] == str(other_id))
    assert datetime.fromisoformat(other["assignment"]["slot"]["start"]) == at(2, 9)


def test_first_booking_keeps_existing_order_and_suggests_later_slot(webhooks, monkeypatch):
    client, _, _, _, sessions = webhooks
    monkeypatch.setattr(delivery, "utc_now", lambda: at(7, 8))
    monkeypatch.setattr(delivery_api, "utc_now", lambda: at(7, 8))
    monkeypatch.setattr(delivery, "quote_checks", lambda *args, **kwargs: ([], []))
    monkeypatch.setattr(delivery, "_screening_checks", lambda *args, **kwargs: ({}, [], {}))
    other_id = uuid4()
    with sessions.begin() as db:
        deal = start_order(db)
        db.get(Workspace, DEMO_WORKSPACE_ID).test_slots = []
        receipt = delivery.Receipt(actor=deal.created_by, at=at(7, 8))
        db.add(Deal(
            id=other_id, workspace_id=deal.workspace_id,
            manufacturer_company_id=deal.manufacturer_company_id, created_by=deal.created_by,
            title="Le Havre", commercial_stage="won", delivery=delivery.DeliveryRecord(
                order=receipt, automatic_from=receipt.at,
                inputs=delivery.DeliveryInputs(
                    ready_at=at(30, 13), due_at=datetime.fromisoformat("2027-01-02T12:00:00+08:00"),
                    buyer_available_from=at(30, 13), buyer_available_until=at(30, 14, 30),
                    test_minutes=90, release_minutes=0, cargo_cutoff=at(30, 17),
                    transit_minutes=1000, departure_at=at(30, 17), freight=[],
                ),
            ).model_dump(mode="json"),
        ))
        deal_id, revision = str(deal.id), deal.revision

    inputs = delivery.DeliveryInputs(
        ready_at=at(30, 13), due_at=at(31, 19), test_minutes=120, release_minutes=30,
        buyer_available_from=at(30, 13), buyer_available_until=at(30, 17, 30),
        cargo_cutoff=at(30, 18), departure_at=at(30, 18, 30), transit_minutes=1440, freight=[],
    ).model_dump(mode="json")
    body = {"base_revision": revision, "inputs": inputs}

    def assignment(response, identifier):
        return next(row["assignment"] for row in response.json()["orders"] if row["deal_id"] == str(identifier))

    before = client.get("/api/v1/delivery/schedule")
    old = assignment(before, other_id)
    assert datetime.fromisoformat(old["slot"]["start"]) == at(30, 13)
    assert assignment(before, deal_id) is None

    too_short = {**body, "inputs": {**inputs, "buyer_available_until": at(30, 16).isoformat()}}
    unavailable = client.post(f"{ROUTE}/preview", json=too_short)
    assert unavailable.status_code == 200
    assert unavailable.json()["initial_inspection_conflict"]["occupied_by"] == "Le Havre"
    assert assignment(unavailable, deal_id) is None
    assert client.put(ROUTE, json=too_short).json()["error"]["code"] == "initial_inspection_conflict"

    preview = client.post(f"{ROUTE}/preview", json=body)
    assert preview.status_code == 200, preview.text
    conflict = preview.json()["initial_inspection_conflict"]
    assert conflict["occupied_by"] == "Le Havre"
    assert datetime.fromisoformat(conflict["requested"]["start"]) == at(30, 13)
    assert assignment(preview, other_id) == old
    proposed = assignment(preview, deal_id)
    assert datetime.fromisoformat(proposed["slot"]["start"]) == at(30, 15)
    assert datetime.fromisoformat(proposed["slot"]["end"]) == at(30, 17)
    assert datetime.fromisoformat(proposed["freight"]["arrival"]) == at(31, 18, 30)
    previous, current, following = preview.json()["inspection_days"]
    assert previous["unavailable_reason"] == "not_ready"
    assert following["unavailable_reason"] == "buyer_window"
    valid = [span for span in current["ranges"] if not span["reasons"]]
    assert len(valid) == 1
    assert datetime.fromisoformat(valid[0]["first"]) == at(30, 15)
    assert datetime.fromisoformat(valid[0]["last"]) == at(30, 15, 30)
    assert any("occupied" in span["reasons"] for span in current["ranges"])
    assert any("bench_gap" in span["reasons"] for span in current["ranges"])
    for blocked in (at(30, 13), at(30, 16)):
        blocked_body = {**body, "inspection_start": blocked.isoformat()}
        assert client.post(f"{ROUTE}/preview", json=blocked_body).status_code == 409
        assert client.put(ROUTE, json=blocked_body).json()["error"]["code"] == "inspection_slot_changed"

    chosen = {**body, "inspection_start": at(30, 15, 15).isoformat()}
    selected = client.post(f"{ROUTE}/preview", json=chosen)
    assert selected.status_code == 200, selected.text
    choice = assignment(selected, deal_id)
    assert datetime.fromisoformat(choice["slot"]["start"]) == at(30, 15, 15)
    saved = client.put(ROUTE, json=chosen)
    assert saved.status_code == 200, saved.text
    after = client.get("/api/v1/delivery/schedule")
    assert assignment(after, other_id) == old
    assert assignment(after, deal_id) == choice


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
    assert datetime.fromisoformat(second["assignment"]["slot"]["start"]) == at(2, 11)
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


def test_elbe_walkthrough_shows_collision_and_confirms_video(webhooks, monkeypatch, tmp_path):
    from uuid import uuid4

    from app.db.models import Deal
    from app.integrations import feishu, feishu_delivery
    from app.integrations.providers import ProviderClient
    from app.services.conversation_worker import process_one
    from tests.test_demo_document_pack import _load_builder

    client, settings, _, _, sessions = webhooks
    walkthrough = _load_builder("validate_website_walkthroughs")
    le_havre = _load_builder("le_havre_gated_replay")
    for module in (delivery, delivery_api, feishu_delivery):
        monkeypatch.setattr(module, "utc_now", lambda: at(2, 10, 45))
    monkeypatch.setattr(delivery, "quote_checks", lambda *args, **kwargs: ([], []))
    monkeypatch.setattr(delivery, "_screening_checks", lambda *args, **kwargs: ({}, [], {}))

    class LocalReplay(walkthrough.Replay):
        def wait_for_reply(self, chat, position):
            with sessions() as db:
                assert process_one(db, settings, self.provider, position=position)
            return next(
                row for row in self.chat_feed(chat)["items"]
                if row["position"] > position and row["role"] == "assistant" and not row["pending"]
            )

    with sessions.begin() as db:
        elbe = start_order(db)
        elbe_id = str(elbe.id)
        elbe.commercial_stage = "evaluating"
        elbe.delivery = {}
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        workspace.test_slots = list(le_havre.BENCH_WINDOWS)
        slot = le_havre.BENCH_WINDOWS[1]
        receipt = {"actor": str(elbe.created_by), "at": at(1, 10).isoformat()}
        db.add(Deal(
            id=uuid4(), workspace_id=elbe.workspace_id,
            manufacturer_company_id=elbe.manufacturer_company_id,
            created_by=elbe.created_by, title=le_havre.TITLE, commercial_stage="won",
            delivery={
                "order": receipt,
                "inputs": {
                    "ready_at": slot["start"], "due_at": at(5, 9).isoformat(),
                    "test_minutes": 90, "release_minutes": 30,
                    "freight": [{
                        "label": "预留交接计划", "cutoff": at(2, 15, 30).isoformat(),
                        "departure": at(2, 17).isoformat(), "arrival": at(5, 9).isoformat(),
                    }],
                },
                "reschedules": [{"previous": slot, "confirmed": slot, "receipt": receipt}],
            },
        ))

    with feishu.open_feishu_http() as http:
        replay = LocalReplay(client, ProviderClient(http, settings), tmp_path, 0)
        chat = replay.chat(elbe_id)
        result = walkthrough.verify_inspection_collision(replay, chat, elbe_id, "EL-26018")
        feed = replay.chat_feed(chat)["items"]
        schedule = replay.request("GET", "/api/v1/delivery/schedule")

    assert result["mode"] == "remote"
    assert result["occupied_by"] == le_havre.TITLE
    assert datetime.fromisoformat(result["slot"]["start"]) == at(2, 11)
    assert datetime.fromisoformat(result["occupied_window_rejected"]["start"]) == at(2, 13)
    assert datetime.fromisoformat(result["onsite_alternative"]["slot"]["start"]) == at(3, 11)
    assert result["onsite_alternative"]["lateness_seconds"] == 24 * 3600
    recovery = next(row for row in feed if row["content"] == "建议改为视频验收")
    sections = {row["label"]: row["text"] for row in recovery["details"]["sections"]}
    assert f"买方首选的 12-02（周三）13:00–15:00 已由「{le_havre.TITLE}」占用" in sections[
        "现场时段冲突（北京时间）"
    ]
    assert "当天没有其他" in sections["现场时段冲突（北京时间）"]
    assert "11:00–15:00" in sections["现场时段冲突（北京时间）"]
    assert "11:00–12:30" in sections["原时段视频验收（北京时间）"]
    assert "预计按时" in sections["原时段视频验收（北京时间）"]
    assert "12-03（周四）11:00" in sections["现场备选（北京时间）"]
    assert "晚 24 小时" in sections["现场备选（北京时间）"]
    assert any("视频验收已确认" in row["content"] for row in feed)
    reserved = next(order for order in schedule["orders"] if order["title"] == le_havre.TITLE)
    assert reserved["assignment"]["mode"] == "onsite"
    assert datetime.fromisoformat(reserved["assignment"]["slot"]["start"]) == at(2, 13)
    confirmed = next(order for order in schedule["orders"] if order["deal_id"] == elbe_id)
    assert datetime.fromisoformat(confirmed["assignment"]["freight"]["arrival"]) == at(4, 9)
    assert confirmed["assignment"]["lateness_seconds"] == 0

    # If the parties later opt for on-site instead, the booking records the late freight.
    alternative = result["onsite_alternative"]
    moved = replay.request("POST", f"/api/v1/deals/{elbe_id}/delivery/recovery", json={
        "base_revision": confirmed["revision"], "decision": "reschedule",
        "current_start": confirmed["assignment"]["slot"]["start"],
        "new_start": alternative["slot"]["start"],
    })
    order = next(row for row in moved["orders"] if row["deal_id"] == elbe_id)
    assert order["assignment"] == alternative
    assert datetime.fromisoformat(order["assignment"]["freight"]["arrival"]) == at(5, 9)


def test_automatic_booking_is_reported_as_taken_in_disrupted_order(webhooks, monkeypatch):
    from uuid import uuid4

    from app.db.models import Deal

    client, _, _, _, sessions = webhooks
    monkeypatch.setattr(delivery, "utc_now", lambda: at(2, 8))
    monkeypatch.setattr(delivery_api, "utc_now", lambda: at(2, 8))
    original = delivery.TestSlot(label="共享验收台", start=at(2, 14, 30), end=at(2, 16, 30))
    with sessions.begin() as db:
        pce = start_order(db)
        pce_id = str(pce.id)
        db.get(Workspace, DEMO_WORKSPACE_ID).test_slots = []
        receipt = delivery.Receipt(actor=pce.created_by, at=at(2, 8))
        inputs = delivery.DeliveryInputs(
            ready_at=original.start, due_at=at(3, 18), test_minutes=120, release_minutes=30,
            freight=[
                delivery.Freight(label="first", cutoff=at(2, 18), departure=at(2, 19), arrival=at(3, 18)),
                delivery.Freight(label="next", cutoff=at(3, 13), departure=at(3, 15), arrival=at(4, 18)),
            ],
        )
        other_inputs = delivery.DeliveryInputs(
            ready_at=at(2, 17), due_at=at(3, 18), test_minutes=120, release_minutes=30,
            freight=[delivery.Freight(label="reserved", cutoff=at(2, 19, 30),
                                     departure=at(2, 20), arrival=at(3, 16))],
        )
        db.add(Deal(
            id=uuid4(), workspace_id=pce.workspace_id, manufacturer_company_id=pce.manufacturer_company_id,
            created_by=pce.created_by, title="Le Havre", commercial_stage="won",
            delivery=delivery.DeliveryRecord(
                order=receipt, inputs=other_inputs, automatic_from=receipt.at,
            ).model_dump(mode="json"),
        ))
        pce.delivery = delivery.DeliveryRecord(
            order=receipt, inputs=inputs, automatic_from=receipt.at,
            disruption=delivery.Disruption(slot=original, reported=receipt),
        ).model_dump(mode="json")

    shared = client.get("/api/v1/delivery/schedule").json()
    assert shared["slots"] == []
    pce = next(row for row in shared["orders"] if row["deal_id"] == pce_id)
    occupied = next(row for row in pce["recovery_windows"] if row["occupied_by"])
    assert occupied["occupied_by"] == "Le Havre"
    assert datetime.fromisoformat(occupied["slot"]["start"]) == at(2, 17)
    assert pce["recommended_recovery"] == "video"
    assert pce["recovery_windows"][-1]["assignment"]["lateness_seconds"] == 24 * 3600
    denied = client.post(f"/api/v1/deals/{pce_id}/delivery/recovery", json={
        "base_revision": pce["revision"], "decision": "reschedule",
        "current_start": original.start.isoformat(), "new_start": occupied["slot"]["start"],
    })
    assert denied.status_code == 409
    assert denied.json()["error"]["code"] == "feishu_delivery_window_taken"
