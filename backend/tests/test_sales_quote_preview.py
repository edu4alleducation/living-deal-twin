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
