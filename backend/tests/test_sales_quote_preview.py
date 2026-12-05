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
