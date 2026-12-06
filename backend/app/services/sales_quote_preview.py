"""Render the persisted quotation PDF for the existing page-image preview UI."""

from io import BytesIO
from math import ceil
from threading import Lock
from urllib.parse import quote, urlencode
from uuid import UUID

import pypdfium2 as pdfium
from sqlalchemy import select

from app.db.models import Workspace
from app.db.workflows import EvidenceDocument
from app.errors import APIError
from app.services import delivery, sales_quotes
from app.services.documents import PrivateStorage


# PDFium shares native font and document state across requests within each process.
_PDFIUM_LOCK = Lock()


def source(db, identity, settings, deal, language, document_id=None):
    if document_id is None:
        workspace = db.get(Workspace, identity.workspace_id)
        data = sales_quotes.preview(db, workspace, deal, language)
        offer = sales_quotes.view(db, workspace, deal)
        return data, offer.reference, f"/api/v1/deals/{deal.id}/seller-quote/preview/{quote(language)}"
    document = db.scalar(select(EvidenceDocument).where(
        EvidenceDocument.id == document_id,
        EvidenceDocument.workspace_id == identity.workspace_id,
        EvidenceDocument.deal_id == deal.id,
    ))
    if document is None:
        raise APIError(404, "not_found", "Document not found")
    data = PrivateStorage(settings).get(document.storage_key) if document.storage_key else document.local_bytes
    record = delivery.record_for(deal)
    issue = next((offer for offer in record.sales_offers if document_id in offer.documents.values()), None)
    reference = issue.reference if issue else document.filename
    return data, reference, f"/api/v1/deals/{deal.id}/documents/{document_id}/file"


def _scale(page):
    width, height = page.get_size()
    if width <= 0 or height <= 0:
        raise APIError(422, "invalid_pdf", "无法预览此 PDF。")
    return min(1.6, 2048 / width, 2048 / height)


def layout(data: bytes, deal_id: UUID, language: str, revision: int, reference: str,
           pdf_url: str, document_id: UUID | None = None):
    pages = []
    query = {"revision": revision}
    if document_id:
        query["document_id"] = str(document_id)
    try:
        with _PDFIUM_LOCK, pdfium.PdfDocument(data) as document:
            if not 0 < len(document) <= 24:
                raise APIError(422, "invalid_pdf", "请选择不超过 24 页的 PDF。")
            for index in range(len(document)):
                page = document[index]
                try:
                    scale = _scale(page)
                    pages.append({
                        "src": f"/api/v1/deals/{deal_id}/seller-quote/preview-page/{quote(language)}/{index}?{urlencode(query)}",
                        "width": ceil(page.get_width() * scale),
                        "height": ceil(page.get_height() * scale),
                    })
                finally:
                    page.close()
    except pdfium.PdfiumError as error:
        raise APIError(422, "invalid_pdf", "无法预览此 PDF。") from error
    return {"pdf": pdf_url, "pages": pages, "reference": reference}


def page_png(data: bytes, index: int) -> bytes:
    try:
        with _PDFIUM_LOCK, pdfium.PdfDocument(data) as document:
            if index < 0 or index >= min(len(document), 24):
                raise APIError(404, "not_found", "PDF page not found")
            page = document[index]
            try:
                bitmap = page.render(scale=_scale(page))
                try:
                    image = bitmap.to_pil()
                    try:
                        output = BytesIO()
                        image.save(output, format="PNG")
                        return output.getvalue()
                    finally:
                        image.close()
                finally:
                    bitmap.close()
            finally:
                page.close()
    except pdfium.PdfiumError as error:
        raise APIError(422, "invalid_pdf", "无法预览此 PDF。") from error
