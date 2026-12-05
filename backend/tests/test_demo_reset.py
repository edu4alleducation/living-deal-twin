import hashlib
from uuid import uuid4

import pytest
from pydantic import SecretStr
from sqlalchemy import event, select

from app.auth import DEMO_WORKSPACE_ID
from app.db.models import Company, ComplianceLibrary, Deal, Evidence, Product, Workspace, utc_now
from app.db.workflows import EvidenceDocument
from app.integrations.feishu_models import FeishuInbox
from app.seed import SYNTHETIC_DEAL_ID, SYNTHETIC_EVIDENCE_ID
from app.services.demo_reset import capture_baseline
from tests.test_feishu import DRAIN_AUTH, ROOT, _message, _text_pdf, approve_intake_card, webhooks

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
        card = approve_intake_card(client, deliveries, deliveries[-1])
        with sessions() as db:
            job = db.scalar(
                select(FeishuInbox).where(
                    FeishuInbox.parameters["parent_id"].as_string() == f"om_{event_id}",
                    FeishuInbox.parameters["deal_id"].as_string().is_not(None),
                )
            )
            digest = hashlib.sha256(file).hexdigest()
            assert job is not None, card
            assert job.parameters.get("enquiry_sha256") == digest, card
            return job.parameters["deal_id"], job.parameters["sent_message_id"]

    first = upload("Atlantic Components", "first_atlantic")
    second = upload("Rhine Equipment", "first_rhine")
    repeated = upload("Atlantic Components", "repeat_atlantic")
    assert repeated[0] == first[0]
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

    # A second reset before the worker drains must not drop the first reset's notices.
    assert client.post(RESET, json=CONFIRMATION).json()["deleted_deals"] == 0
    settings.card_update_denied.add(second[1])
    deliveries_before = len(deliveries)
    notices = client.post(f"{ROOT}/drain", headers=DRAIN_AUTH)
    thread_ids = {first[1], second[1], repeated[1]}
    assert notices.json()["delivered"] == len(thread_ids)
    archived_cards = dict(settings.card_updates)
    assert archived_cards.keys() == thread_ids
    assert archived_cards[first[1]]["header"]["title"]["content"] == "商机已清空"
    assert all(item["tag"] != "button" for item in archived_cards[first[1]]["body"]["elements"])
    assert len(deliveries) == deliveries_before + 1
    assert deliveries[-1]["reply_to"] == second[1]
    assert "商机已清空" in deliveries[-1]["content"]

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


def test_completed_delivery_survives_demo_reset_and_stays_off_the_schedule(webhooks, monkeypatch):
    from datetime import datetime

    from app.services import delivery as delivery_service
    from app.db.models import Opportunity
    from tests.test_delivery_receipt_verification import attach, confirm_actuals

    monkeypatch.setattr(
        delivery_service, "utc_now", lambda: datetime.fromisoformat("2026-12-02T10:00:00+08:00"),
    )
    client, _, _, _, sessions = webhooks
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        buyer = "Receiving Test Buyer Ltd."
        db.get(Opportunity, deal.opportunity_id).buyer_label = buyer
        confirmation = attach(db, deal, "purchase-confirmation.pdf", _text_pdf([
            "Purchase confirmation", f"Buyer: {buyer}", "Order reference: PO-101",
            "Order date: 2026-11-24", "Ordered: 6 HL-C90 control cabinets",
        ]))
        buyer_receipt = {
            "actor": str(deal.created_by),
            "at": "2026-11-24T15:20:00+08:00",
        }
        deal.commercial_stage = "won"
        deal.delivery = {"order": buyer_receipt}
        confirm_actuals(deal, at=datetime.fromisoformat("2026-11-25T09:00:00+08:00"))
        evidence = db.get(Evidence, SYNTHETIC_EVIDENCE_ID)
        data = _text_pdf([
            "Goods receipt", f"Buyer: {buyer}", "Purchase order: PO-101",
            "Received on: 2026-11-25", "Received by: K. Zhao / site receiving",
            "Received: 6 HL-C90 control cabinets",
        ])
        db.add(
            EvidenceDocument(
                id=evidence.id,
                workspace_id=deal.workspace_id,
                deal_id=deal.id,
                filename="goods-receipt.pdf",
                digest=hashlib.sha256(data).hexdigest(),
                local_bytes=data,
                review_state="accepted",
            )
        )
        db.flush()
        revision = deal.revision

    route = f"/api/v1/deals/{SYNTHETIC_DEAL_ID}"
    response = client.post(
        f"{route}/delivery/complete",
        json={
            "base_revision": revision,
            "document_id": str(uuid4()),
            "reason": "六台已签收",
        },
    )
    assert response.status_code == 422
    response = client.post(
        f"{route}/delivery/complete",
        json={
            "base_revision": revision,
            "document_id": str(SYNTHETIC_EVIDENCE_ID),
            "confirmation_document_id": str(confirmation),
            "reason": "六台已签收",
        },
    )
    assert response.status_code == 200, response.text
    with sessions.begin() as db:
        capture_baseline(db, DEMO_WORKSPACE_ID, [SYNTHETIC_DEAL_ID])
    delivery = client.get(f"{route}/delivery").json()
    assert delivery["phase"] == "completed"
    assert delivery["record"]["completion"]["text"] == "六台已签收"
    assert delivery["record"]["order"]["confirmation_document_id"] == str(confirmation)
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


def test_reset_restores_generated_dispatch_documents(webhooks):
    from app.services.demo_delivery_preparation import update_existing_baseline

    client, _, _, _, sessions = webhooks
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        deal.commercial_stage = "won"
        deal.delivery = {"order": {"actor": str(deal.created_by), "at": "2026-11-20T09:00:00+08:00"}}
        db.flush()
        capture_baseline(db, DEMO_WORKSPACE_ID, [deal.id])
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        assert update_existing_baseline(db, workspace, {deal.id: "LP-26-063"}) == (1, 1)

    route = f"/api/v1/deals/{SYNTHETIC_DEAL_ID}/delivery/preparation"
    before = [client.get(f"{route}/1/{kind}.pdf") for kind in ("invoice", "packing-list")]
    assert all(response.status_code == 200 for response in before)

    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        deal.delivery = {**deal.delivery, "dispatch_draft": None, "dispatch_issues": [], "inspection_checklist": None}
        deal.revision += 1
    assert client.get(f"{route}/1/invoice.pdf").status_code == 404
    assert client.post(RESET, json=CONFIRMATION).status_code == 200
    assert client.get(route).json()["inspection"]["items"]
    for kind, expected in zip(("invoice", "packing-list"), before, strict=True):
        restored = client.get(f"{route}/1/{kind}.pdf")
        assert restored.status_code == 200 and restored.content == expected.content


def test_demo_reset_updates_the_bot_card_without_editing_the_linked_team_message(webhooks, monkeypatch):
    from app.integrations import feishu, feishu_http

    monkeypatch.setattr(feishu_http, "open_feishu_http", feishu.open_feishu_http)
    client, settings, deliveries, _, sessions = webhooks
    root = "om_linked_team_message"
    settings.messages[root] = {"chat_id": settings.feishu_test_chat_id, "message_id": root}
    with sessions.begin() as db:
        seed = db.get(Deal, SYNTHETIC_DEAL_ID)
        original_title = seed.title
        capture_baseline(db, DEMO_WORKSPACE_ID, [seed.id])
        seed = db.get(Deal, SYNTHETIC_DEAL_ID)
        seed.title = "Temporary seed title"
        seed.revision += 1

    response = client.post(
        f"/api/v1/chat/feishu/deals/{SYNTHETIC_DEAL_ID}", json={"existing_message": root}
    )
    assert response.status_code == 202, response.text
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    card_id = "om_" + deliveries[-1]["uuid"]
    assert deliveries[-1]["reply_to"] == root
    assert "Temporary seed title" in deliveries[-1]["content"]

    assert client.post(RESET, json=CONFIRMATION).status_code == 200
    assert client.post(RESET, json=CONFIRMATION).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert len(deliveries) == 1
    assert len(settings.card_updates) == 1
    updated_id, card = settings.card_updates[0]
    assert updated_id == card_id
    assert card["header"]["title"]["content"] == original_title


def test_demo_reset_restores_seed_chats_and_reference_links(webhooks):
    from app.api.workspace_files import router as workspace_files_router
    from app.db.conversations import Conversation, ConversationMessage

    client, _, _, _, sessions = webhooks
    client.app.include_router(workspace_files_router)
    chats = "/api/v1/chat/conversations"
    files = "/api/v1/files"
    parent_folder = client.post(f"{files}/folders", json={"name": "Seed proofs"}).json()["id"]
    folder = client.post(
        f"{files}/folders",
        json={"name": "Buyer evidence", "parent_id": parent_folder},
    ).json()["id"]
    attachment = _text_pdf(["Original goods receipt"])
    saved_file = client.post(
        files,
        files={"file": ("receipt.pdf", attachment, "application/pdf")},
        data={"folder_id": folder},
    ).json()["id"]
    seed_chat = client.post(chats, json={"deal_id": str(SYNTHETIC_DEAL_ID)}).json()["id"]
    with sessions.begin() as db:
        row = db.scalar(select(Conversation).where(Conversation.deal_id == SYNTHETIC_DEAL_ID))
        db.add(
            ConversationMessage(
                conversation_id=row.id,
                request_key="captured",
                role="assistant",
                content="Original case note",
                details={"source": "shipment record"},
            )
        )
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        workspace.setup = {
            "compliance_reference_ids": ["original"],
            "compliance_document_links": {"original": [str(SYNTHETIC_DEAL_ID)]},
        }
        db.flush()
        capture_baseline(db, DEMO_WORKSPACE_ID, [SYNTHETIC_DEAL_ID])

    delivery_path = f"/api/v1/deals/{SYNTHETIC_DEAL_ID}/delivery"
    before = client.get(delivery_path).json()
    screening_label = "OpenSanctions 筛查 · 买方企业"
    approval = client.post(f"{delivery_path}/screening/approve", json={
        "base_revision": before["revision"], "check": before["screening_tasks"][screening_label],
    })
    assert approval.status_code == 200, approval.text
    assert screening_label in approval.json()["screening_reviewed"]

    home_chat = client.post(chats, json={}).json()["id"]
    added_file = client.post(
        files,
        files={"file": ("new.pdf", _text_pdf(["Rehearsal file"]), "application/pdf")},
    ).json()["id"]
    assert client.patch(f"{files}/{saved_file}", json={"folder_id": None}).status_code == 200
    with sessions.begin() as db:
        row = db.scalar(select(Conversation).where(Conversation.deal_id == SYNTHETIC_DEAL_ID))
        db.add(
            ConversationMessage(
                conversation_id=row.id,
                request_key="rehearsal",
                role="assistant",
                content="New rehearsal note",
            )
        )
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        deal.revision += 1
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        workspace.setup = {
            **workspace.setup,
            "compliance_reference_ids": ["rehearsal"],
            "compliance_document_links": {"rehearsal": []},
        }

    for _ in range(2):
        assert client.post(RESET, json=CONFIRMATION).status_code == 200
        restored = client.get(delivery_path).json()
        assert restored["screening_tasks"] == before["screening_tasks"]
        assert restored["record"]["screening_decisions"] == before["record"]["screening_decisions"]
        assert client.get(f"{chats}/{home_chat}").status_code == 404
        assert client.get(f"{files}/{added_file}/download").status_code == 404
        assert client.get(f"{files}/{saved_file}/download").content == attachment
        assert [
            item["id"] for item in client.get(files, params={"folder_id": folder}).json()["files"]
        ] == [
            saved_file,
        ]
        response = client.get(f"{chats}/{seed_chat}")
        assert response.status_code == 200
        assert [(item["content"], item["details"]) for item in response.json()["items"]] == [
            ("Original case note", {"source": "shipment record"}),
        ]
        with sessions() as db:
            setup = db.get(Workspace, DEMO_WORKSPACE_ID).setup
            assert setup["compliance_reference_ids"] == ["original"]
            assert setup["compliance_document_links"] == {
                "original": [str(SYNTHETIC_DEAL_ID)],
            }


def test_simulation_identity_document_must_match_the_seeded_enquiry(webhooks):
    from app.auth import Identity
    from app.db.models import Finding, Opportunity, Product, SourceSnapshot
    from app.errors import APIError
    from app.integrations.feishu_documents import apply_report
    from app.services.simulation_evidence import BUYER_VERIFICATION

    _, _, _, _, sessions = webhooks
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        opportunity = db.get(Opportunity, deal.opportunity_id)
        source = db.get(SourceSnapshot, opportunity.source_snapshot_id)
        source.provenance = "synthetic"
        workspace = db.get(Workspace, deal.workspace_id)
        workspace.name = "Portfolio (synthetic)"
        product = db.get(Product, deal.product_id)
        product.attributes_json = {"feishu_simulation": True}
        company = db.get(Company, deal.manufacturer_company_id)
        actor = Identity(deal.created_by, deal.workspace_id, "owner", "test")
        db.add(
            Finding(
                id=uuid4(),
                workspace_id=deal.workspace_id,
                deal_id=deal.id,
                check_key="counterparty_identity",
                kind="identity",
                status="unresolved",
                created_revision=deal.revision,
                evaluated_at=utc_now(),
                explanation="Original provider identity check",
            )
        )
        db.flush()
        lines = [
            BUYER_VERIFICATION,
            f"Buyer: {opportunity.buyer_label}",
            f"Destination: {opportunity.market}",
            f"Model: {product.sku}",
            f"Manufacturer: {company.legal_name}",
            "Internal buyer record: SYN-KYB-001",
        ]
        with pytest.raises(APIError, match="scope"):
            apply_report(
                db, actor, deal.id, _text_pdf([*lines, "Destination: elsewhere"]), "bad.pdf", None
            )
        _, finding = apply_report(db, actor, deal.id, _text_pdf(lines), "verified.pdf", None)
        assert finding.status == "met"
        assert finding.check_key == "counterparty_identity"
        assert "SYN-KYB-001" in finding.explanation


def test_clear_restores_default_inspection_hours_and_seed_windows(webhooks, monkeypatch):
    from datetime import datetime

    from app.api import delivery as delivery_api

    monkeypatch.setattr(delivery_api, "utc_now", lambda: datetime.fromisoformat("2026-12-02T12:00:00+08:00"))
    client, _, _, _, sessions = webhooks
    schedule = "/api/v1/delivery/schedule"
    settings = "/api/v1/delivery/working-hours"
    defaults = {"timezone": "Asia/Shanghai", "weekdays": [0, 1, 2, 3, 4], "starts_at": "09:00", "ends_at": "19:00", "gap_minutes": 30}
    seed_slot = {
        "start": "2026-12-02T18:00:00+08:00",
        "end": "2026-12-02T19:00:00+08:00",
        "label": "验收",
    }
    with sessions.begin() as db:
        db.get(Workspace, DEMO_WORKSPACE_ID).test_slots = [seed_slot]
        db.flush()
        capture_baseline(db, DEMO_WORKSPACE_ID, [SYNTHETIC_DEAL_ID])
    before = client.get(schedule).json()
    assert before["working_hours"] == defaults
    assert before["available_slots"][0]["label"] == seed_slot["label"]
    changed = client.put(settings, json={
        "previous_working_hours": defaults, "working_hours": {**defaults, "ends_at": "17:00"},
    })
    assert changed.status_code == 200, changed.text
    assert changed.json()["available_slots"] == []
    unavailable = client.put("/api/v1/delivery/availability-day", json={"day": "2026-12-02", "unavailable": True})
    assert unavailable.status_code == 200, unavailable.text
    assert unavailable.json()["unavailable_days"] == ["2026-12-02"]
    assert client.post(RESET, json=CONFIRMATION).status_code == 200
    restored = client.get(schedule).json()
    assert restored["working_hours"] == defaults
    assert restored["working_hours_configured"] is False
    assert restored["unavailable_days"] == []
    assert restored["available_slots"][0]["label"] == seed_slot["label"]
