from contextlib import closing
from datetime import datetime, timedelta
from decimal import Decimal
from hashlib import sha256
from io import BytesIO
from os import getenv
from uuid import UUID, uuid4

import pytest
from PIL import Image
from pydantic import SecretStr
from pypdf import PdfReader
from sqlalchemy import select

from app.auth import Identity
from app.config import get_settings
from app.db.conversations import Conversation, ConversationMessage
from app.db.models import Company, Deal, DealParty, Evidence, Opportunity, Product, Workspace
from app.db.workflows import EvidenceDocument
from app.db.workspace_files import WorkspaceFile
from app.seed import SYNTHETIC_DEAL_ID, SYNTHETIC_EVIDENCE_ID
from app.services import delivery, quote_catalogue
from app.services.demo_reset import capture_baseline
from app.services.documents import parse_enquiry_pdf
from app.services.purchase_schedule import record_purchase_schedule
from tests.test_delivery_receipt_verification import attach
from tests.test_feishu import _text_pdf, webhooks

__all__ = ["webhooks"]
DEAL_PATH = f"/api/v1/deals/{SYNTHETIC_DEAL_ID}"
BUYER = "PCE Deutschland GmbH"


def test_pce_demo_freight_defaults_after_reset_without_replacing_saved_choice(webhooks, monkeypatch):
    from app.api.sales_quotes import router

    client, _, _, _, sessions = webhooks
    client.app.include_router(router)
    monkeypatch.setattr(delivery, "quote_checks", lambda *_args, **_kwargs: ([], set()))
    monkeypatch.setattr(delivery, "_screening_checks", lambda *_args, **_kwargs: ([], set(), {}))
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        deal.commercial_stage = "evaluating"
        deal.delivery = None
        seller = db.get(Company, deal.manufacturer_company_id)
        seller.legal_name = "Hualan Pump Systems Ltd."
        db.get(Product, deal.product_id).sku = "HL-F160"
        opportunity = db.get(Opportunity, deal.opportunity_id)
        opportunity.market = "Germany"
        opportunity.buyer_label = BUYER
        party = db.scalar(select(DealParty).where(DealParty.deal_id == deal.id, DealParty.role == "buyer"))
        if party:
            db.get(Company, party.company_id).legal_name = BUYER
        workspace = db.get(Workspace, deal.workspace_id)
        workspace.setup = {**(workspace.setup or {}), "demo_catalog_company_id": str(seller.id)}
        db.flush()
        capture_baseline(db, deal.workspace_id, [deal.id])

    reset = client.post("/api/v1/workspace/demo/reset", json={"confirmation": "重置演示"})
    assert reset.status_code == 200, reset.text
    url = f"{DEAL_PATH}/seller-quote"
    assert client.get(url).json()["defaults"]["freight"] is None
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        rfq = _text_pdf([
            "Request for quotation",
            "Packing unit reference: PCE-2612",
            "Please quote 2 units of HL-F160 Electric vertical turbine fire pump assembly.",
            "Delivery terms: DAP Meschede, Germany.",
        ])
        source = db.get(Evidence, SYNTHETIC_EVIDENCE_ID)
        identity = Identity(deal.created_by, deal.workspace_id, "owner", str(deal.created_by))
        record_purchase_schedule(db, deal, identity, source, parse_enquiry_pdf(rfq))
        db.add(WorkspaceFile(
            workspace_id=deal.workspace_id, filename="00-RFQ.pdf", digest=sha256(rfq).hexdigest(), data=rfq,
            assessment={"status": "approved", "deal_id": str(deal.id)},
        ))

    offer = client.get(url).json()
    freight = offer["defaults"]["freight"]
    assert freight["selected"] == 0
    assert freight["options"][0]["carrier"] == "PCE 演练承运方 · DAP Meschede"
    assert Decimal(freight["charge"]) == Decimal(1850)
    assert Decimal(freight["options"][0]["cost"]) == Decimal(1600)
    assert sum(
        Decimal(line["unit_price"]) * line["quantity"] for line in offer["defaults"]["lines"]
    ) + Decimal(freight["charge"]) == Decimal(18250)

    checked = client.post(f"{url}/verify", json={"base_revision": offer["base_revision"]})
    assert checked.status_code == 200, checked.text
    offer = client.get(url).json()
    saved = client.put(url, json={"base_revision": offer["base_revision"], "terms": offer["defaults"]})
    assert saved.status_code == 200, saved.text
    preview = client.get(f"{url}/preview/en")
    assert preview.status_code == 200, preview.text
    text = " ".join(page.extract_text() for page in PdfReader(BytesIO(preview.content)).pages)
    assert "Freight charge" in text and "18,250.00" in text
    offer = saved.json()
    terms = {**offer["defaults"], "freight": None}
    saved = client.put(url, json={"base_revision": offer["base_revision"], "terms": terms})
    assert saved.status_code == 200, saved.text
    assert client.get(url).json()["draft"]["terms"]["freight"] is None


@pytest.mark.parametrize("with_freight", [False, True])
def test_issued_quote_is_frozen_and_passes_to_buyer_acceptance(webhooks, monkeypatch, with_freight):
    client, config, _, _, sessions = webhooks
    from app.api.sales_quotes import router

    client.app.include_router(router)
    monkeypatch.setattr(delivery, "quote_checks", lambda *_args, **_kwargs: ([], set()))
    monkeypatch.setattr(delivery, "_screening_checks", lambda *_args, **_kwargs: ([], set(), {}))
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        deal.commercial_stage = "evaluating"
        deal.delivery = None
        company = db.get(Company, deal.manufacturer_company_id)
        company.legal_name = "Hualan Pump Systems Ltd."
        db.get(Product, deal.product_id).sku = "HL-F160"
        opportunity = db.get(Opportunity, deal.opportunity_id)
        opportunity.market = "Germany"
        opportunity.buyer_label = BUYER
        party = db.scalar(
            select(DealParty).where(DealParty.deal_id == deal.id, DealParty.role == "buyer")
        )
        if party:
            db.get(Company, party.company_id).legal_name = BUYER
        rfq = _text_pdf(
            [
                "Request for quotation",
                "Please quote 2 units of HL-F160 Electric vertical turbine fire pump assembly.",
                "Delivery terms: DAP Meschede, Germany.",
                "Buyer / Bill-to address: Buying Office 10, Meschede, Germany",
                "Ship-to address: Proposed Logistics Yard, Meschede, Germany",
                f"Consignee: {BUYER}",
                "Include one Moxa AWK-1137C-EU bridge per pump.",
                "Buyer delivery deadline: 2026-12-30 17:00+08:00",
                "Buyer witness window: 2026-12-28 15:00+08:00 to 16:30",
                "Backup buyer inspection window: 2026-12-29 15:00+08:00 to 16:30",
            ]
        )
        source = db.get(Evidence, SYNTHETIC_EVIDENCE_ID)
        identity = Identity(deal.created_by, deal.workspace_id, "owner", str(deal.created_by))
        record_purchase_schedule(db, deal, identity, source, parse_enquiry_pdf(rfq))
        db.add(
            WorkspaceFile(
                workspace_id=deal.workspace_id,
                filename="Buyer-RFQ.pdf",
                digest=sha256(rfq).hexdigest(),
                data=rfq,
                assessment={"status": "approved", "deal_id": str(deal.id)},
            )
        )
        mismatched_order = attach(
            db,
            deal,
            "bad-order.pdf",
            _text_pdf(
                [
                    "Purchase order confirmation",
                    f"Buyer: {BUYER}",
                    "Purchase order: PO-PCE-2612",
                    "Ordered: 3 HL-F160 pumps",
                ]
            ),
        )
        accepted_order = attach(
            db,
            deal,
            "order.pdf",
            _text_pdf(
                [
                    "Purchase order confirmation",
                    f"Buyer: {BUYER}",
                    "Purchase order: PO-PCE-2612",
                    "Ordered: 2 HL-F160 pumps",
                    "Ship-to address: Confirmed Warehouse 4, Meschede, Germany",
                ]
            ),
        )

    def call(method, path, status=200, **kwargs):
        response = client.request(method, path, **kwargs)
        assert response.status_code == status, response.text
        return response

    quote_url = f"{DEAL_PATH}/seller-quote"
    view = call("GET", quote_url).json()
    assert view["defaults"]["languages"] == ["de", "en", "zh-Hans"]
    assert Decimal(view["defaults"]["lines"][0]["unit_price"]) == Decimal(8200)
    assert "AWK-1137C-EU" in view["defaults"]["lines"][0]["description"]
    assert view["defaults"]["delivery_place"] == "Meschede, Germany"
    call(
        "PUT",
        quote_url,
        409,
        json={"base_revision": view["base_revision"], "terms": view["defaults"]},
    )
    verified = call(
        "POST", f"{quote_url}/verify", json={"base_revision": view["base_revision"]}
    ).json()
    assert verified["phase"] == "review"
    terms = view["defaults"]
    terms["lines"][0]["unit_price"] = "8000"
    terms["languages"] = ["de", "en", "zh-Hans", "fr"]
    if with_freight:
        from app.services.sales_quotes import ZONE, utc_now

        today = utc_now().astimezone(ZONE).date()
        freight_expiry = (today + timedelta(days=4)).isoformat()
        terms["freight"] = {
            "options": [{"carrier": "Internal Carrier", "cost": "137.42", "transit_days": 5, "valid_to": freight_expiry}],
            "selected": 0, "charge": "225",
        }
    draft = call(
        "PUT", quote_url, json={"base_revision": verified["revision"], "terms": terms}
    ).json()
    call("POST", f"{quote_url}/preview-layout/en", json={"base_revision": draft["base_revision"]})
    for code in terms["languages"]:
        file = call("GET", f"{quote_url}/preview/{code}")
        assert file.headers["content-type"] == "application/pdf"
        text = "".join(page.extract_text() for page in PdfReader(BytesIO(file.content)).pages)
        assert BUYER in text and draft["reference"] in text
        assert "Internal Carrier" not in text and "137.42" not in text
        if code == "en":
            assert ("16,225.00" if with_freight else "16,000.00") in text
            assert ("Freight charge" in text) == with_freight
    result = call(
        "POST", f"{quote_url}/issue", json={"base_revision": draft["base_revision"]}
    ).json()
    assert result["phase"] == "awaiting_buyer"
    issue = result["record"]["sales_offers"][0]
    assert issue["reference"] == draft["reference"]
    if with_freight:
        assert issue["valid_to"] == freight_expiry
    saved_id = issue["documents"]["de"]
    saved_file = call("GET", f"{DEAL_PATH}/documents/{saved_id}/file").content
    call(
        "POST",
        f"{DEAL_PATH}/delivery/decision",
        422,
        json={
            "base_revision": result["revision"],
            "decision": "confirm_buyer",
            "quotation_document_id": saved_id,
            "confirmation_document_id": str(mismatched_order),
        },
    )
    decision = call(
        "POST",
        f"{DEAL_PATH}/delivery/decision",
        json={
            "base_revision": result["revision"],
            "decision": "confirm_buyer",
            "confirmation_document_id": str(accepted_order),
        },
    ).json()
    assert decision["phase"] == "ongoing"
    assert decision["plan_defaults"] == {
        "test_minutes": 60,
        "due_at": "2026-12-30T17:00:00+08:00",
        "buyer_available_from": "2026-12-28T15:00:00+08:00",
        "buyer_available_until": "2026-12-28T16:30:00+08:00",
        "buyer_backup_from": "2026-12-29T15:00:00+08:00",
        "buyer_backup_until": "2026-12-29T16:30:00+08:00",
    }
    assert decision["record"]["order"]["quotation_document_id"] in issue["documents"].values()
    assert call("GET", f"{DEAL_PATH}/documents/{saved_id}/file").content == saved_file

    with sessions() as db:
        company_id = db.get(Deal, SYNTHETIC_DEAL_ID).manufacturer_company_id
        product_id = db.get(Deal, SYNTHETIC_DEAL_ID).product_id
        messages = db.scalars(select(ConversationMessage).join(Conversation).where(
            Conversation.deal_id == SYNTHETIC_DEAL_ID,
        )).all()
        issued = next(message for message in messages if message.details.get("delivery_event") == "quote_issued")
        assert issued.details["quote_reference"] == issue["reference"]
        assert any(message.details.get("delivery_event") == "buyer_confirmed" for message in messages)
    catalogue_url = f"/api/v1/companies/{company_id}/quote-catalogue"
    catalogue = call("GET", catalogue_url).json()
    call("PUT", f"{catalogue_url}/price", json={
        "revision": catalogue["revision"], "product_id": str(product_id), "market": "DE",
        "currency": "EUR", "unit_price": "9000",
    })
    preparation_url = f"{DEAL_PATH}/delivery/preparation"
    preparation = call("GET", preparation_url).json()
    assert preparation["locked_prices"]
    assert preparation["locked_freight"] == with_freight
    assert preparation["dispatch"]["freight_charge"] == ("225" if with_freight else None)
    assert Decimal(preparation["dispatch"]["lines"][0]["unit_price"]) == 8000
    assert preparation["dispatch"]["order_reference"] == "po-pce-2612"
    assert preparation["dispatch"]["buyer_address"] == "Buying Office 10, Meschede, Germany"
    assert preparation["dispatch"]["ship_to_address"] == "Confirmed Warehouse 4, Meschede, Germany"
    assert preparation["dispatch"]["consignee"] == BUYER
    assert preparation["dispatch"]["carrier"] == ("Internal Carrier" if with_freight else "")
    packing_rows = [
        "Purchase order: PO-PCE-2612",
        "Package: PCE-SK01 | Plywood crate | 220 | 120 | 125 | 910 | 970 | HL-F160 | 1 | PCE-160-01",
    ]
    packing_url = f"{preparation_url}/packing-sheet"
    call("POST", packing_url, 422, files={"file": ("packing.pdf", _text_pdf(packing_rows), "application/pdf")})
    packing_rows.append("Package: PCE-SK02 | Plywood crate | 220 | 120 | 125 | 910 | 970 | HL-F160 | 1 | PCE-160-02")
    packages = call("POST", packing_url, files={"file": ("packing.pdf", _text_pdf(packing_rows), "application/pdf")}).json()
    assert [package["items"][0]["serials"] for package in packages] == ["PCE-160-01", "PCE-160-02"]
    assert all(not package["checked"] for package in packages)
    assert call("GET", preparation_url).json()["dispatch"]["packages"] == []
    checklist = call("PUT", f"{preparation_url}/inspection", json={
        "base_revision": preparation["revision"],
        "checklist": {"reviewed": True, "items": [{"instruction": "Verify the duty point",
                                                  "observation": "Measured at the required duty point",
                                                  "result": "passed"}]},
    }).json()
    assert checklist["record"]["actual"] == {}
    shipment = preparation["dispatch"]
    shipment.update({
        "seller_address": "Ningbo, China", "buyer_address": "Meschede, Germany",
        "dispatch_date": "2026-12-18",
        "packages": [{
            "mark": "PCE-SK01", "kind": "Steel frame", "length_cm": 220,
            "width_cm": 120, "height_cm": 125, "net_kg": 910, "gross_kg": 970,
            "checked": True, "items": [{"sku": "HL-F160", "quantity": 1}],
        }],
    })
    request = {"base_revision": checklist["revision"], "shipment": shipment, "issue": True}
    call("PUT", f"{preparation_url}/dispatch", 422, json=request)
    shipment["packages"][0]["items"][0]["quantity"] = 2
    shipment["lines"][0]["unit_price"] = "9000"
    if with_freight:
        shipment["freight_charge"] = "555"
    generated = call("PUT", f"{preparation_url}/dispatch", json=request).json()
    assert generated["record"]["actual"] == {}
    assert generated["record"]["dispatch_issues"][0]["shipment"]["lines"][0]["unit_price"] == "8000"
    invoice = call("GET", f"{preparation_url}/1/invoice.pdf")
    packing = call("GET", f"{preparation_url}/1/packing-list.pdf")

    def document_text(file):
        return "".join(page.extract_text() for page in PdfReader(BytesIO(file.content)).pages)

    assert ("16,225.00" if with_freight else "16,000.00") in document_text(invoice)
    assert "555.00" not in document_text(invoice)
    assert issue["reference"] in document_text(invoice)
    assert "PCE-SK01" in document_text(packing)
    assert "Confirmed Warehouse 4" in document_text(packing)
    assert "16,000.00" not in document_text(packing)
    assert call("GET", f"{preparation_url}/1/invoice.pdf").content == invoice.content

    with sessions() as db:
        assert db.get(EvidenceDocument, UUID(saved_id)).review_state == "accepted"
        assert (
            db.get(Deal, SYNTHETIC_DEAL_ID).delivery["sales_offers"][0]["terms"]["lines"][0][
                "unit_price"
            ]
            == "8000"
        )


    if not with_freight:
        return

    def at(day, hour, minute=0):
        return f"2026-12-{day}T{hour:02}:{minute:02}:00+08:00"

    now = datetime.fromisoformat(at(27, 12))
    monkeypatch.setattr(delivery, "utc_now", lambda: now)
    from app.api import delivery as delivery_api
    from app.services import delivery_execution

    monkeypatch.setattr(delivery_api, "utc_now", lambda: now)
    monkeypatch.setattr(delivery_execution, "utc_now", lambda: now)
    call("PUT", f"{DEAL_PATH}/delivery", json={
        "base_revision": generated["revision"],
        "inputs": {
            **decision["plan_defaults"], "ready_at": at(28, 15), "release_minutes": 30,
            "freight": [{
                "label": label, "cutoff": at(day, 17), "departure": at(day, 18),
                "arrival": at(day + 1, 18),
            } for day, label in [(28, "Primary"), (29, "Backup")]],
        },
    }).json()

    def order():
        return next(item for item in call("GET", "/api/v1/delivery/schedule").json()["orders"]
                    if item["deal_id"] == str(SYNTHETIC_DEAL_ID))

    initial_order = order()
    assert initial_order["assignment"]["freight"]["arrival"] == at(29, 18)
    assert any(window["assignment"] and window["assignment"]["freight"]["arrival"] == at(30, 18)
               for window in initial_order["recovery_windows"])
    thread = call("POST", "/api/v1/chat/conversations", json={"deal_id": str(SYNTHETIC_DEAL_ID)}).json()["id"]
    use_action_prompt = getenv("FEISHU_LIVE_ACTION_PROMPT") == "1"
    question = ("买方验收员无法按原定时间到场。到货期限不变。" if use_action_prompt
                else "原定那场工厂见证，采购方刚通知代表当天过不来。有哪些办法来得及？")
    config.zhihu_access_secret = (
        get_settings().zhihu_access_secret if getenv("FEISHU_LIVE_DRAWER") == "1" else SecretStr("test-secret")
    )
    assert config.zhihu_access_secret
    config.delivery_intents[question] = ("delay", "采购方刚通知代表当天过不来", "matches")
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        workspace = db.get(Workspace, deal.workspace_id)
        workspace.test_slots = [{"label": "共享验收台", "start": at(30, 15), "end": at(30, 16)}]

    chat_url = f"/api/v1/chat/conversations/{thread}"
    call("POST", f"{chat_url}/messages", 202, data={
        "request_id": str(uuid4()), "action": "report_delay" if use_action_prompt else "delivery_help", "text": question,
    })
    from app.api.providers import get_provider_client
    from app.services.conversation_worker import process_one

    with sessions() as db, closing(client.app.dependency_overrides[get_provider_client]()) as providers:
        provider = next(providers)
        assert process_one(db, config, provider)
        assert process_one(db, config, provider)
    reply = call("GET", chat_url).json()["items"]
    assert any(item["role"] == "assistant" and "视频" in item["content"] for item in reply)
    if not use_action_prompt:
        assert any(section["label"] == "知球比较" and "视频" in section["text"]
                   for item in reply for section in item["details"].get("sections", []))
    scheduled = order()
    disruption = scheduled["record"]["disruption"]
    assert disruption["research_status"] == "ready" and disruption["leads"]
    if getenv("FEISHU_LIVE_DRAWER") == "1":
        assert all("example.test" not in lead["url"] for lead in disruption["leads"])
    original = scheduled["assignment"]
    assert original["mode"] == "remote_pending" and original["lateness_seconds"] == 0
    backup = next(item for item in scheduled["recovery_windows"] if item["assignment"])
    assert datetime.fromisoformat(backup["slot"]["start"]) == datetime.fromisoformat(at(29, 15))
    assert backup["assignment"]["freight"]["arrival"] == at(30, 18)
    assert backup["assignment"]["lateness_seconds"] == 3600
    assert scheduled["recommended_recovery"] == "video"
    outside = next(item for item in scheduled["recovery_windows"] if item["slot"]["start"] == at(30, 15))
    assert outside["assignment"] is None and outside["unavailable_reason"] == "buyer_window"

    for confirmation in ("buyer", "qa_time", "qa_video"):
        current = order()
        call("POST", f"{DEAL_PATH}/delivery/recovery", json={
            "base_revision": current["revision"], "current_start": current["assignment"]["slot"]["start"],
            "decision": confirmation,
        })
    assert order()["assignment"]["mode"] == "remote"
    assert any("视频验收已确认" == item["content"] for item in call("GET", chat_url).json()["items"])

    now = datetime.fromisoformat(at(29, 19))
    state = call("GET", f"{DEAL_PATH}/delivery").json()
    for stage, outcome, timestamp in [
        ("inspection", "passed", at(28, 16)),
        ("dispatch", "dispatched", at(28, 18)),
        ("arrival", "received", at(29, 18)),
    ]:
        if stage == "dispatch":
            delayed_inputs = {**state["record"]["inputs"], "ready_at": at(29, 16)}
            preview = call("POST", f"{DEAL_PATH}/delivery/preview", json={
                "base_revision": state["revision"], "inputs": delayed_inputs,
            }).json()
            revised = next(item for item in preview["orders"] if item["deal_id"] == str(SYNTHETIC_DEAL_ID))
            assert revised["assignment"]["slot"] == original["slot"]
            assert revised["assignment"]["freight"]["departure"] == at(29, 18)
        if stage == "arrival":
            state = call("PUT", f"{DEAL_PATH}/delivery/carrier-eta", json={
                "base_revision": state["revision"], "expected_arrival": at(30, 18),
            }).json()
            assert state["record"]["carrier_eta"] == at(30, 18)
            assert "arrival" not in state["record"]["actual"]
            assert any("晚于买方到货期限" in item["content"] for item in call("GET", chat_url).json()["items"])
        state = call("POST", f"{DEAL_PATH}/delivery/actual", json={
            "base_revision": state["revision"], "stage": stage, "outcome": outcome,
            "actual_at": timestamp, "receipt_confirmed": stage == "arrival",
        }).json()
    closed = call("POST", f"{DEAL_PATH}/delivery/complete", json={
        "base_revision": state["revision"], "reason": "Rehearsal milestones confirmed",
    }).json()
    assert closed["phase"] == "completed"


def test_logo_and_market_prices_are_workspace_edits_restored_by_reset(webhooks):
    client, _, _, _, sessions = webhooks
    from app.api.sales_quotes import router

    client.app.include_router(router)
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        seller = db.get(Company, deal.manufacturer_company_id)
        seller.legal_name = "Hualan Pump Systems Ltd."
        seller.is_our_company = True
        product = db.get(Product, deal.product_id)
        product.sku = "HL-F160"
        company_id, product_id = seller.id, product.id
        db.flush()
        capture_baseline(db, deal.workspace_id, [deal.id])
    url = f"/api/v1/companies/{company_id}/quote-catalogue"
    baseline = client.get(url).json()
    assert baseline["seeded"] and baseline["default_logo"]
    assert len(baseline["markets"]) == 66
    assert all(len(entry["prices"]) == 6 for entry in baseline["markets"])
    image = client.get(f"{url}/logo").content
    changed = client.put(
        f"{url}/price",
        json={
            "revision": baseline["revision"],
            "product_id": str(product_id),
            "market": "DE",
            "currency": "USD",
            "unit_price": "7777.25",
        },
    )
    assert changed.status_code == 200, changed.text
    data = changed.json()
    override = data["products"][0]["overrides"]["DE"]
    assert override == {"currency": "USD", "unit_price": "7777.25"}
    replacement = BytesIO()
    Image.new("RGB", (24, 12), "red").save(replacement, "PNG")
    uploaded = client.put(
        f"{url}/logo",
        files={"file": ("replacement.png", replacement.getvalue(), "image/png")},
        data={"revision": data["revision"]},
    )
    assert uploaded.status_code == 200, uploaded.text
    assert client.get(f"{url}/logo").content != image
    reset = client.post("/api/v1/workspace/demo/reset", json={"confirmation": "重置演示"})
    assert reset.status_code == 200, reset.text
    restored = client.get(url).json()
    assert restored["default_logo"] and restored["products"][0]["overrides"] == {}
    assert client.get(f"{url}/logo").content == image
    assert restored["revision"] != baseline["revision"]
    assert quote_catalogue.default_languages("CN") == ["zh-Hans", "en"]
    assert quote_catalogue.default_languages("US") == ["en", "zh-Hans"]


def test_original_uploaded_quote_stays_supported(webhooks, monkeypatch):
    client, _, _, _, sessions = webhooks
    from app.api.sales_quotes import router
    from app.services.delivery_receipts import _order_buyer

    client.app.include_router(router)
    monkeypatch.setattr(delivery, "quote_checks", lambda *_args, **_kwargs: ([], set()))
    monkeypatch.setattr(delivery, "_screening_checks", lambda *_args, **_kwargs: ([], set(), {}))
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        deal.commercial_stage = "evaluating"
        deal.delivery = None
        document = attach(
            db,
            deal,
            "seller-quote.pdf",
            _text_pdf(
                ["Quotation", f"Buyer: {_order_buyer(db, deal)}", "Quote reference: Q-REFERENCE"]
            ),
        )
        revision = deal.revision
    verified = client.post(
        f"{DEAL_PATH}/seller-quote/verify", json={"base_revision": revision}
    ).json()
    approved = client.post(
        f"{DEAL_PATH}/seller-quote/external",
        json={
            "base_revision": verified["revision"],
            "document_id": str(document),
        },
    )
    assert approved.status_code == 200, approved.text
    accepted = client.post(
        f"{DEAL_PATH}/delivery/decision",
        json={
            "base_revision": approved.json()["revision"],
            "decision": "confirm_buyer",
        },
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["phase"] == "ongoing"
    assert accepted.json()["record"]["order"]["quotation_document_id"] == str(document)


def test_seeded_generated_quotation_survives_demo_reset(webhooks, monkeypatch):
    from app.db.models import Workspace
    from tests.test_demo_document_pack import _load_builder

    client, _, _, _, sessions = webhooks
    le_havre = _load_builder("seed_le_havre_quotation")
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        seller = db.get(Company, deal.manufacturer_company_id)
        seller.legal_name = "Hualan Pump Systems Ltd."
        db.get(Product, deal.product_id).sku = "HL-F160D"
        db.get(Opportunity, deal.opportunity_id).buyer_label = le_havre.BUYER
        party = db.scalar(
            select(DealParty).where(DealParty.deal_id == deal.id, DealParty.role == "buyer")
        )
        if party:
            db.get(Company, party.company_id).legal_name = le_havre.BUYER
        order = attach(
            db,
            deal,
            "buyer-confirmation.pdf",
            _text_pdf(
                [
                    "Purchase order confirmation",
                    f"Buyer: {le_havre.BUYER}",
                    "Purchase order: LP-26-063",
                    "Ordered: 1 HL-F160D pumps",
                ]
            ),
        )
        attach(
            db,
            deal,
            le_havre.SOURCE,
            _text_pdf(
                [
                    "Quotation",
                    f"Buyer: {le_havre.BUYER}",
                    le_havre.REFERENCE,
                    "2026-11-14",
                    "EUR 14,800.00",
                    "CPT Le Havre terminal",
                    "30 percent advance; 70 percent against the agreed shipment document pack",
                ]
            ),
        )
        stamp = {"actor": str(deal.created_by), "at": "2026-11-20T10:00:00+08:00"}
        deal.commercial_stage = "won"
        deal.delivery = {"quote": stamp, "order": {**stamp, "confirmation_document_id": str(order)}}
        workspace = db.get(Workspace, deal.workspace_id)
        workspace.setup = {**(workspace.setup or {}), "demo_catalog_company_id": str(seller.id)}
        workspace_id = workspace.id
        db.flush()
        capture_baseline(db, workspace_id, [deal.id])

    with monkeypatch.context() as patch:
        patch.setattr(
            le_havre,
            "TERMS",
            le_havre.TERMS.model_copy(update={"notes": le_havre.DATED_PRESENTATION_NOTES}),
        )
        with sessions.begin() as db:
            prior = le_havre.seed(db, workspace_id, SYNTHETIC_DEAL_ID)
            accepted_pdf = db.get(EvidenceDocument, prior.documents["fr"]).local_bytes

    with sessions.begin() as db:
        seeded = le_havre.seed(db, workspace_id, SYNTHETIC_DEAL_ID, refresh_presentation=True)
        assert seeded.documents != prior.documents
        assert set(seeded.documents) == {"fr", "en", "zh-Hans"}
        english = db.get(EvidenceDocument, seeded.documents["en"]).local_bytes
        text = "".join(page.extract_text() for page in PdfReader(BytesIO(english)).pages)
        assert "70% against the agreed shipment documents" in text
        assert "CPT Terminal du Havre" in text
        assert "Performance and documents" in text
        assert "Inspection and dispatch schedules will be agreed after order acceptance." in text
        assert "2026-11-14" in text
        assert "Buyer acceptance" in text and "Signature / company stamp" in text
        chinese = db.get(EvidenceDocument, seeded.documents["zh-Hans"]).local_bytes
        assert b"NotoSansSC-Bold" in chinese and b"NotoSansSC-Regular" in chinese
        for identifier in seeded.documents.values():
            document = db.get(EvidenceDocument, identifier)
            assert (
                PdfReader(BytesIO(document.local_bytes)).metadata.subject
                == "Quotation with buyer acceptance section"
            )
            quote_fields = PdfReader(BytesIO(document.local_bytes)).get_fields()
            assert set(quote_fields) == {"representative", "title", "signature", "acceptance_date"}
            pdf_text = "".join(
                page.extract_text() for page in PdfReader(BytesIO(document.local_bytes)).pages
            )
            assert not any(
                date_or_time in pdf_text
                for date_or_time in (
                    "2 December 2026",
                    "2 décembre 2026",
                    "2026 年 12 月 2 日",
                    "13:00",
                    "13 h",
                )
            )

    with sessions.begin() as db:
        assert (
            le_havre.seed(db, workspace_id, SYNTHETIC_DEAL_ID, refresh_presentation=True) == seeded
        )

    class ZhidaDate:
        def zhida_completion(self, model, instructions, content):
            assert "Date signed" in content and "2026-11-20" in content
            return '{"signed_on": "2026-11-20"}'

    with sessions.begin() as db:
        signed_id = le_havre.attach_signed_acceptance(
            db, workspace_id, SYNTHETIC_DEAL_ID, seeded, ZhidaDate()
        )
        signed = db.get(EvidenceDocument, signed_id)
        assert db.get(EvidenceDocument, seeded.documents["en"]).local_bytes == english
        pdf = PdfReader(BytesIO(signed.local_bytes))
        assert not pdf.get_fields()
        assert len(pdf.pages[-1].images) > 1
        assert "2026-11-20" in pdf.pages[-1].extract_text()

    reset = client.post("/api/v1/workspace/demo/reset", json={"confirmation": "重置演示"})
    assert reset.status_code == 200, reset.text
    with sessions() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        record = delivery.record_for(deal)
        assert deal.commercial_stage == "won"
        assert record.sales_offers == [seeded]
        assert record.order.confirmation_document_id == order
        assert record.order.signed_quotation_document_id == signed_id
        assert record.order.accepted_on.isoformat() == "2026-11-20"
        assert db.get(EvidenceDocument, signed_id).review_state == "accepted"
        assert record.order.quotation_document_id == prior.documents["fr"]
        assert db.get(EvidenceDocument, prior.documents["fr"]).local_bytes == accepted_pdf
        for identifier in seeded.documents.values():
            assert db.get(EvidenceDocument, identifier).review_state == "accepted"
