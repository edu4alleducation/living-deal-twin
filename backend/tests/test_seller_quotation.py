from decimal import Decimal
from hashlib import sha256
from io import BytesIO
from uuid import UUID

from PIL import Image
from pypdf import PdfReader
from sqlalchemy import select

from app.auth import Identity
from app.db.models import Company, Deal, DealParty, Evidence, Opportunity, Product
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


def test_issued_quote_is_frozen_and_passes_to_buyer_acceptance(webhooks, monkeypatch):
    client, _, _, _, sessions = webhooks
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
                "Include one Moxa AWK-1137C-EU bridge per pump.",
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
    draft = call(
        "PUT", quote_url, json={"base_revision": verified["revision"], "terms": terms}
    ).json()
    for code in terms["languages"]:
        file = call("GET", f"{quote_url}/preview/{code}")
        assert file.headers["content-type"] == "application/pdf"
        text = "".join(page.extract_text() for page in PdfReader(BytesIO(file.content)).pages)
        assert BUYER in text and draft["reference"] in text
    result = call(
        "POST", f"{quote_url}/issue", json={"base_revision": draft["base_revision"]}
    ).json()
    assert result["phase"] == "awaiting_buyer"
    issue = result["record"]["sales_offers"][0]
    assert issue["reference"] == draft["reference"]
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
    assert decision["record"]["order"]["quotation_document_id"] in issue["documents"].values()
    assert call("GET", f"{DEAL_PATH}/documents/{saved_id}/file").content == saved_file

    with sessions() as db:
        assert db.get(EvidenceDocument, UUID(saved_id)).review_state == "accepted"
        assert (
            db.get(Deal, SYNTHETIC_DEAL_ID).delivery["sales_offers"][0]["terms"]["lines"][0][
                "unit_price"
            ]
            == "8000"
        )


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
