from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from uuid import uuid4

import pytest
from PIL import Image

from app.db.models import Deal
from app.errors import APIError
from app.seed import SYNTHETIC_DEAL_ID
from app.services import sales_quote_preview
from tests.test_delivery_receipt_verification import attach
from tests.test_feishu import _text_pdf, webhooks

__all__ = ["webhooks"]


def test_preview_renders_the_real_pdf_and_preserves_page_geometry():
    data = _text_pdf(["Quotation Q-118", "Quantity: 2", "Total: EUR 400"])
    layout = sales_quote_preview.layout(data, SYNTHETIC_DEAL_ID, "en", 4, "Q-118", "/quote.pdf")
    assert layout["pdf"] == "/quote.pdf"
    assert layout["reference"] == "Q-118"
    assert len(layout["pages"]) == 1
    page = layout["pages"][0]
    assert "revision=4" in page["src"]
    png = sales_quote_preview.page_png(data, 0)
    with Image.open(BytesIO(png)) as image:
        assert image.format == "PNG"
        assert image.size == (page["width"], page["height"])
    with pytest.raises(APIError) as error:
        sales_quote_preview.page_png(data, 1)
    assert error.value.status_code == 404


def test_preview_layout_and_page_rendering_can_share_a_process():
    def render(index):
        data = _text_pdf([f"Quotation {index}", "Quantity: 2"])
        if index % 2:
            return sales_quote_preview.page_png(data, 0).startswith(b"\x89PNG")
        result = sales_quote_preview.layout(data, SYNTHETIC_DEAL_ID, "en", index, str(index), "/quote.pdf")
        return len(result["pages"]) == 1

    with ThreadPoolExecutor(max_workers=4) as pool:
        assert all(pool.map(render, range(12)))


def test_uploaded_pdf_preview_is_scoped_and_does_not_require_approval(webhooks):
    client, _, _, _, sessions = webhooks
    from app.api.sales_quotes import router

    client.app.include_router(router)
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        document_id = attach(db, deal, "quote.pdf", _text_pdf(["Quotation Q-118"]), "pending")
    path = f"/api/v1/deals/{SYNTHETIC_DEAL_ID}/seller-quote"
    response = client.get(f"{path}/preview-layout/en?document_id={document_id}")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    page = client.get(response.json()["pages"][0]["src"])
    assert page.status_code == 200
    assert page.headers["content-type"] == "image/png"
    assert page.content.startswith(b"\x89PNG")
    assert client.get(f"{path}/preview-layout/en?document_id={uuid4()}").status_code == 404
    stale = client.get(f"{path}/preview-page/en/0?revision=-1")
    assert stale.status_code == 409


@pytest.mark.parametrize(("freight", "error_code", "total"), [
    ({"charge": "10"}, "incomplete_quote_freight", None),
    ({"options": [{"carrier": "Example Air", "cost": "8", "valid_to": "2099-01-01", "transit_days": 3}],
      "selected": 0}, "incomplete_quote_freight", None),
    ({"options": [{"carrier": "Example Air", "cost": "8", "valid_to": "2000-01-01", "transit_days": 3}],
      "selected": 0, "charge": "10"}, "expired_quote_freight", None),
    ({"options": [{"carrier": "Example Air", "cost": "8", "valid_to": "2099-01-01", "transit_days": 3}],
      "selected": 0, "charge": "10"}, None, "16,410.00"),
    (None, None, "16,400.00"),
])
def test_draft_quote_preview_requires_complete_optional_freight(webhooks, freight, error_code, total):
    from pypdf import PdfReader

    from app.api.sales_quotes import router
    from app.db.models import Workspace
    from app.services import delivery, quote_catalogue
    from app.services.sales_quote_models import SalesDraft, SalesTerms

    client, _, _, _, sessions = webhooks
    client.app.include_router(router)
    terms = SalesTerms(
        market="DE", currency="EUR",
        lines=[{"sku": "HL-F160", "quantity": 2, "unit_price": "8200"}],
        languages=["en"], freight=freight,
    )
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        workspace = db.get(Workspace, deal.workspace_id)
        record = delivery.record_for(deal)
        record.sales_draft = SalesDraft(
            terms=terms, catalogue_revision=quote_catalogue.revision(workspace, deal.manufacturer_company_id),
        )
        deal.delivery = record.model_dump(mode="json")
    path = f"/api/v1/deals/{SYNTHETIC_DEAL_ID}/seller-quote"
    response = client.get(f"{path}/preview-layout/en")
    if error_code:
        assert response.status_code == 422, response.text
        assert response.json()["error"]["code"] == error_code
        assert client.get(f"{path}/preview/en").status_code == 422
        return
    assert response.status_code == 200, response.text
    pdf = client.get(response.json()["pdf"])
    assert pdf.status_code == 200, pdf.text
    text = PdfReader(BytesIO(pdf.content)).pages[0].extract_text()
    assert ("Freight charge" in text) == bool(freight)
    assert total in text


@pytest.mark.parametrize(("lines", "accepted_on"), [
    (["Issue date: 2025-11-01", "Valid through: 2025-12-01", "Accepted on: 2025-11-20"], "2025-11-20"),
    (["Buyer acceptance", "Date signed", "Mara Feldwick", "2025-11-20"], "2025-11-20"),
    (["Buyer acceptance", "Date signed", "2025-11-20", "Accepted on: 2025-11-21"], None),
    (["Issue date: 2025-11-01", "Valid through: 2025-12-01"], None),
])
def test_read_buyer_acceptance_date_while_document_is_pending(webhooks, lines, accepted_on):
    from app.api.delivery import router

    client, _, _, _, sessions = webhooks
    client.app.include_router(router)
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        document = attach(db, deal, "buyer-confirmation.pdf", _text_pdf(lines), "pending")
    url = f"/api/v1/deals/{SYNTHETIC_DEAL_ID}/documents/{document}/buyer-acceptance-date"
    response = client.get(url)
    assert response.status_code == 200, response.text
    assert response.json() == {"accepted_on": accepted_on}
    assert client.get(url.replace(str(document), str(uuid4()))).status_code == 404


def test_generated_previews_and_feishu_buyer_proof_share_the_deal_chat(webhooks, monkeypatch):
    from app.api.sales_quotes import router
    from app.db.models import Workspace, utc_now
    from app.integrations.feishu import enqueue_delivery_update
    from app.services import delivery, quote_catalogue
    from app.services.sales_quote_models import SalesDraft, SalesTerms
    from tests.test_feishu import DRAIN_AUTH, ROOT, _message

    client, settings, deliveries, _, sessions = webhooks
    client.app.include_router(router)
    monkeypatch.setattr(delivery, "quote_checks", lambda *args, **kwargs: ([], []))
    monkeypatch.setattr(delivery, "_screening_checks", lambda *args, **kwargs: ({}, [], {}))
    deal_id = str(SYNTHETIC_DEAL_ID)
    assert client.post(f"/api/v1/chat/feishu/deals/{deal_id}", json={}).status_code == 202
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    origin = "/api/v1/chat/conversations"
    thread = client.post(origin, json={"deal_id": deal_id}).json()["id"]
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        workspace = db.get(Workspace, deal.workspace_id)
        record = delivery.record_for(deal)
        record.quote = None
        record.order = None
        record.completion = None
        record.sales_draft = SalesDraft(
            terms=SalesTerms(
                market="DE", currency="EUR",
                lines=[{"sku": "HL-F160", "quantity": 2, "unit_price": "8200"}],
                languages=["en"],
            ),
            catalogue_revision=quote_catalogue.revision(workspace, deal.manufacturer_company_id),
        )
        deal.delivery = record.model_dump(mode="json")
        revision = deal.revision

    path = f"/api/v1/deals/{deal_id}/seller-quote/preview-layout/en"
    assert client.get(path).status_code == 200
    for key in ("generate", "generate", "regenerate"):
        response = client.post(path, json={"base_revision": revision}, headers={"Idempotency-Key": key})
        assert response.status_code == 200, response.text
    items = client.get(f"{origin}/{thread}").json()["items"]
    messages = [item for item in items if item["details"].get("quote_preview")]
    actions = [item for item in items if item["details"].get("workflow_action") == "quote_preview"]
    assert len(actions) == 2 and all(item["role"] == "user" for item in actions)
    assert all(action["position"] < reply["position"] for action, reply in zip(actions, messages))
    assert ["已生成" in item["content"] for item in messages] == [True, False]
    assert "已重新生成" in messages[-1]["content"]
    assert "EUR 16,400.00" in messages[-1]["content"]
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 4
    assert sum("我已提交生成报价预览。" in item["content"] for item in deliveries) == 2
    assert "已重新生成" in deliveries[-1]["content"]
    assert "stage=quote" in deliveries[-1]["content"]

    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        record = delivery.record_for(deal)
        record.quote = delivery.Receipt(actor=deal.created_by, at=utc_now())
        deal.delivery = record.model_dump(mode="json")
        enqueue_delivery_update(db, settings, deal.workspace_id, deal.id, deal.revision, "delivery.quote_approved")
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert "stage=buyer" in deliveries[-1]["content"]
    buyer_card = "om_" + deliveries[-1]["uuid"]
    event_id = "workflow-buyer-proof"
    event = _message(event_id, {"file_key": "proof", "file_name": "buyer-proof.pdf"}, message_type="file")
    event["event"]["message"].update(parent_id=buyer_card, root_id=buyer_card)
    settings.files[f"/open-apis/im/v1/messages/om_{event_id}/resources/proof"] = _text_pdf([
        "Purchase order confirmation", "Purchase order: PO-PCE-2612", "Accepted on: 2025-11-20",
    ])
    assert client.post(f"{ROOT}/events", json=event).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert "2025-11-20" in deliveries[-1]["content"]
    proof = client.get(f"{origin}/{thread}").json()["items"][-1]["details"]
    assert proof["buyer_proof_accepted_on"] == "2025-11-20"
    assert proof["buyer_proof_document_id"]
    assert client.get(f"/api/v1/deals/{deal_id}/delivery").json()["phase"] == "awaiting_buyer"

    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        record = delivery.record_for(deal)
        record.order = delivery.BuyerAcceptanceReceipt(actor=deal.created_by, at=utc_now())
        record.inputs = None
        record.actual = {}
        record.actual_history = {}
        record.releases = [
            delivery.DeliveryRelease(number=1, items={"HL-F160": 1}),
            delivery.DeliveryRelease(number=2, items={"HL-F160": 1}),
        ]
        deal.delivery = record.model_dump(mode="json")
        revision = deal.revision
    response = client.post(f"/api/v1/deals/{deal_id}/delivery/actual", json={
        "base_revision": revision, "stage": "inspection", "release_number": 2,
        "outcome": "passed", "actual_at": utc_now().isoformat(),
    })
    assert response.status_code == 200, response.text
    assert response.json()["record"]["releases"][0]["actual"] == {}
    reply = client.get(f"{origin}/{thread}").json()["items"][-1]
    assert "第 2 批 · 验收通过" in reply["content"]
    assert "上传仓库包装表 PDF" in reply["content"]
    assert reply["details"]["sources"][0]["url"].endswith("stage=delivery&release=2")
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 2
    assert "第 2 批 · 验收通过" in deliveries[-2]["content"]
    assert "第 2 批 · 验收通过" in deliveries[-1]["content"]
    assert "stage=delivery&release=2" in deliveries[-1]["content"]
