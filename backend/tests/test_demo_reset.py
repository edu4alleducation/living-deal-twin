import hashlib
from uuid import uuid4

from pydantic import SecretStr
from sqlalchemy import event, select

from app.auth import DEMO_WORKSPACE_ID
from app.db.models import Company, ComplianceLibrary, Deal, Product, Workspace
from app.integrations.feishu_models import FeishuInbox
from app.seed import SYNTHETIC_DEAL_ID
from app.services.demo_reset import capture_baseline
from tests.test_feishu import DRAIN_AUTH, ROOT, _message, _text_pdf, webhooks

__all__ = ["webhooks"]

RESET = "/api/v1/workspace/demo/reset"
CONFIRMATION = {"confirmation": "重置演示"}


def test_demo_reset_restores_seed_and_allows_identical_feishu_pdfs(webhooks):
    client, settings, deliveries, _, sessions = webhooks
    engine = sessions.kw["bind"]
    if engine.dialect.name == "sqlite":

        @event.listens_for(engine, "checkout")
        def enable_foreign_keys(connection, *_):
            connection.execute("PRAGMA foreign_keys = ON")

    settings.feishu_document_agent = True
    settings.zhihu_access_secret = SecretStr("stub-secret")
    assert client.post(RESET, json=CONFIRMATION).status_code == 409
    archived_id = uuid4()
    with sessions.begin() as db:
        seed = db.get(Deal, SYNTHETIC_DEAL_ID)
        initial_revision = seed.revision
        title = seed.title
        slot = {
            "start": "2026-12-02T11:00:00+08:00",
            "end": "2026-12-02T13:00:00+08:00",
            "label": "产线",
        }
        db.get(Workspace, DEMO_WORKSPACE_ID).test_slots = [slot]
        db.add(
            Deal(
                id=archived_id,
                workspace_id=seed.workspace_id,
                created_by=seed.created_by,
                manufacturer_company_id=seed.manufacturer_company_id,
                title="Archived before demo",
                lifecycle_state="archived",
            )
        )
        db.add(ComplianceLibrary(id="test-official-rule", kind="baseline", payload={}))
        db.flush()
        capture_baseline(db, DEMO_WORKSPACE_ID, [seed.id])

    full_reset = client.post("/api/v1/workspace/reset", json={"confirmation": "清空工作区数据"})
    assert full_reset.status_code == 409

    def upload(buyer, event_id):
        market = f"Buyer: {buyer}. Destination: Germany."
        request = "Please quote an HL-F160 pump."
        criterion = "HL-F160 must deliver water flow of at least 250 gpm at 100 psi."
        file = _text_pdf(["Request for quotation", market, request, criterion])
        from app.services.documents import parse_enquiry_pdf

        passage = parse_enquiry_pdf(file).passage
        settings.document_purposes[passage] = {
            "document_type": "enquiry",
            "purpose_quote": request,
        }
        settings.document_results[passage] = {
            "document_type": "enquiry",
            "enquiry": {
                "buyer": buyer,
                "country": "Germany",
                "market_quote": market,
                "criterion": {
                    "model": "HL-F160",
                    "metric": "water flow",
                    "value": 250,
                    "unit": "gpm",
                    "conditions": ["100 psi"],
                    "quote": criterion,
                },
            },
        }
        settings.files[f"/open-apis/im/v1/messages/om_{event_id}/resources/file_demo"] = file
        event = _message(
            event_id,
            {"file_key": "file_demo", "file_name": "rfq.pdf"},
            message_type="file",
        )
        assert client.post(f"{ROOT}/events", json=event).status_code == 200
        assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
        with sessions() as db:
            job = db.scalar(
                select(FeishuInbox).where(
                    FeishuInbox.parameters["message_id"].as_string() == f"om_{event_id}"
                )
            )
            digest = hashlib.sha256(file).hexdigest()
            assert job.parameters.get("enquiry_sha256") == digest, deliveries[-1]
            return job.parameters["deal_id"], job.parameters["sent_message_id"]

    first = upload("Atlantic Components", "first_atlantic")
    second = upload("Rhine Equipment", "first_rhine")
    assert upload("Atlantic Components", "repeat_atlantic")[0] == first[0]
    with sessions.begin() as db:
        seed = db.get(Deal, SYNTHETIC_DEAL_ID)
        seed.title = "Rehearsal title"
        seed.revision += 1
        seed.lifecycle_state = "archived"
        db.get(Workspace, DEMO_WORKSPACE_ID).test_slots = []
        db.add(
            ComplianceLibrary(
                id="test-rehearsal-rule",
                kind="learned",
                workspace_id=DEMO_WORKSPACE_ID,
                payload={},
            )
        )
    result = client.post(RESET, json=CONFIRMATION)
    assert result.status_code == 200, result.text
    assert result.json()["deleted_deals"] == 2
    with sessions() as db:
        seed = db.get(Deal, SYNTHETIC_DEAL_ID)
        assert seed.title == title and seed.lifecycle_state == "active"
        assert seed.revision == initial_revision + 2
        assert db.get(Workspace, DEMO_WORKSPACE_ID).test_slots == [slot]
        assert set(db.scalars(select(Deal.id))) == {seed.id, archived_id}
        assert db.scalar(select(Company).where(Company.is_our_company))
        assert db.scalar(select(Product))
        assert db.get(ComplianceLibrary, "test-official-rule")
        assert db.get(ComplianceLibrary, "test-rehearsal-rule") is None

    stale = _message("old_rehearsal_thread", {"text": "这单还缺什么？"})
    stale["event"]["message"]["parent_id"] = first[1]
    assert client.post(f"{ROOT}/events", json=stale).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert "商机已清空" in deliveries[-1]["content"]

    assert upload("Atlantic Components", "new_atlantic")[0] != first[0]
    assert upload("Rhine Equipment", "new_rhine")[0] != second[0]
    cleanup = client.post(RESET, json={**CONFIRMATION, "files_only": True})
    assert cleanup.json()["deleted_deals"] == 0
    assert client.post(RESET, json=CONFIRMATION).json()["deleted_deals"] == 2
    assert client.post(RESET, json=CONFIRMATION).json()["deleted_deals"] == 0
    with sessions() as db:
        assert db.get(Deal, SYNTHETIC_DEAL_ID).revision == initial_revision + 2


def test_completed_delivery_survives_demo_reset_and_stays_off_the_schedule(webhooks):
    client, _, _, _, sessions = webhooks
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        buyer_receipt = {
            "actor": str(deal.created_by),
            "at": "2026-11-24T15:20:00+08:00",
        }
        deal.commercial_stage = "won"
        deal.delivery = {
            "order": buyer_receipt,
            "completion": {**buyer_receipt, "document_id": str(uuid4()), "text": "六台已签收"},
        }
        db.flush()
        capture_baseline(db, DEMO_WORKSPACE_ID, [deal.id])

    route = f"/api/v1/deals/{SYNTHETIC_DEAL_ID}"
    delivery = client.get(f"{route}/delivery").json()
    assert delivery["phase"] == "completed"
    assert delivery["record"]["completion"]["text"] == "六台已签收"
    assert client.get("/api/v1/delivery/schedule").json()["orders"] == []
    assert client.get(route).json()["delivery_completed"]
    assert client.get("/api/v1/deals?status=active").json()["items"][0]["delivery_completed"]
    response = client.post(
        f"{route}/delivery/decision",
        json={"base_revision": delivery["revision"], "decision": "reject_deal", "reason": "Cancel"},
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "delivery_completed"

    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        deal.delivery = None
        deal.revision += 1
    assert client.post(RESET, json=CONFIRMATION).status_code == 200
    assert client.get(f"{route}/delivery").json()["phase"] == "completed"
    assert client.get("/api/v1/delivery/schedule").json()["orders"] == []
