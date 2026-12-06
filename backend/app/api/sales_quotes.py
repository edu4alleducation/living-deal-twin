from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, Header, UploadFile
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.routes import _get_deal
from app.api.schemas import StrictModel
from app.api.workflows import RevisionRequest
from app.auth import Identity, get_current_identity
from app.config import Settings, get_settings
from app.db.conversations import ConversationMessage
from app.db.models import Workspace
from app.db.session import get_db
from app.integrations.feishu import _delivery_thread, enqueue_delivery_update
from app.services.conversations import open_conversation
from app.services.feishu_deal_links import queue_message, queue_web_turn
from app.services import delivery, sales_quote_preview, sales_quotes
from app.services import quote_catalogue as catalogue
from app.services.mutations import lock_deal, require_revision
from app.services.sales_quote_models import SalesOffer, SalesTerms

router = APIRouter(prefix="/api/v1", tags=["seller quotations"])


class SaveSalesQuote(RevisionRequest):
    terms: SalesTerms


class ApproveExternalQuote(RevisionRequest):
    document_id: UUID


class QuotePreviewPage(StrictModel):
    src: str
    width: int
    height: int


class QuotePreviewLayout(StrictModel):
    pdf: str
    pages: list[QuotePreviewPage]
    reference: str


@router.get("/deals/{deal_id}/seller-quote/preview-layout/{language}", response_model=QuotePreviewLayout)
def preview_layout(
    deal_id: UUID,
    language: str,
    response: Response,
    document_id: UUID | None = None,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
):
    response.headers["Cache-Control"] = "private, no-store"
    deal = _get_deal(db, identity, deal_id)
    data, reference, pdf_url = sales_quote_preview.source(db, identity, settings, deal, language, document_id)
    return sales_quote_preview.layout(data, deal.id, language, deal.revision, reference, pdf_url, document_id)


@router.post("/deals/{deal_id}/seller-quote/preview-layout/{language}", response_model=QuotePreviewLayout)
def generate_preview_layout(
    deal_id: UUID,
    language: str,
    body: RevisionRequest,
    response: Response,
    key: Annotated[str | None, Header(alias="Idempotency-Key", max_length=120)] = None,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
):
    response.headers["Cache-Control"] = "private, no-store"
    delivery.lock_workspace(db, identity)
    deal = lock_deal(db, identity, deal_id)
    require_revision(deal, body.base_revision)
    data, reference, pdf_url = sales_quote_preview.source(db, identity, settings, deal, language)
    layout = sales_quote_preview.layout(data, deal.id, language, deal.revision, reference, pdf_url)

    chat = open_conversation(db, identity, deal.id)
    request_key = f"web:quote-preview:{key or uuid4()}"
    if db.scalar(select(ConversationMessage.position).where(
        ConversationMessage.conversation_id == chat.id, ConversationMessage.request_key == request_key,
    )) is None:
        previous = db.scalar(select(ConversationMessage.position).where(
            ConversationMessage.conversation_id == chat.id,
            ConversationMessage.details["quote_reference"].as_string() == reference,
            ConversationMessage.details["quote_preview"].as_boolean().is_(True),
        ).limit(1))
        draft = delivery.record_for(deal).sales_draft
        terms = draft.terms
        total = sum(line.unit_price * line.quantity for line in terms.lines)
        if terms.freight and terms.freight.charge is not None:
            total += terms.freight.charge
        formatted = f"{total:,.3f}"
        if formatted.endswith("0"):
            formatted = formatted[:-1]
        request = ConversationMessage(
            conversation_id=chat.id, role="user", author_id=identity.user_id,
            request_key=f"{request_key}:action", content="我已提交生成报价预览。",
            details={"workflow_action": "quote_preview", "revision": deal.revision},
        )
        db.add(request)
        db.flush()
        message = ConversationMessage(
            conversation_id=chat.id, role="assistant", request_key=request_key,
            content=f"{'已重新生成' if previous is not None else '已生成'}报价 PDF · {reference} · {terms.currency} {formatted} · 待批准",
            details={
                "quote_preview": True, "quote_reference": reference, "quote_language": language,
                "revision": deal.revision, "workflow_instruction": "quote",
                "sources": [{"label": "打开对话中的报价", "url": f"/?deal={deal.id}&stage=quote"}],
            },
        )
        db.add(message)
        thread = _delivery_thread(db, settings, deal.workspace_id, deal.id)
        if thread:
            queue_web_turn(db, settings, identity, db.get(Workspace, deal.workspace_id), deal, request)
            db.flush()
            queue_message(db, thread, message)
    db.commit()
    return layout


@router.get("/deals/{deal_id}/seller-quote/preview-page/{language}/{page}", response_class=Response)
def preview_page(
    deal_id: UUID,
    language: str,
    page: int,
    revision: int | None = None,
    document_id: UUID | None = None,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
):
    deal = _get_deal(db, identity, deal_id)
    if document_id is None and revision is not None:
        require_revision(deal, revision)
    data, _, _ = sales_quote_preview.source(db, identity, settings, deal, language, document_id)
    return Response(
        sales_quote_preview.page_png(data, page), media_type="image/png",
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.get("/companies/{company_id}/quote-catalogue", response_model=catalogue.Catalogue)
def company_catalogue(
    company_id: UUID,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
):
    workspace = db.get(Workspace, identity.workspace_id)
    return catalogue.view(db, workspace, catalogue.company(db, workspace, company_id))


@router.put("/companies/{company_id}/quote-catalogue/price", response_model=catalogue.Catalogue)
def update_company_price(
    company_id: UUID,
    body: catalogue.PriceChange,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
):
    workspace = delivery.lock_workspace(db, identity)
    result = catalogue.save_price(db, workspace, catalogue.company(db, workspace, company_id), body)
    db.commit()
    return result


@router.get("/companies/{company_id}/quote-catalogue/logo", response_class=Response)
def company_logo(
    company_id: UUID,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
):
    workspace = db.get(Workspace, identity.workspace_id)
    data = catalogue.logo(workspace, catalogue.company(db, workspace, company_id))
    return Response(
        data,
        media_type="image/png",
        status_code=200 if data else 404,
        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.put("/companies/{company_id}/quote-catalogue/logo", response_model=catalogue.Catalogue)
def update_company_logo(
    company_id: UUID,
    revision: Annotated[str, Form()],
    file: Annotated[UploadFile, File()],
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
):
    workspace = delivery.lock_workspace(db, identity)
    seller = catalogue.company(db, workspace, company_id)
    catalogue.save_logo(workspace, seller, revision, file.file.read(2_000_001))
    result = catalogue.view(db, workspace, seller)
    db.commit()
    return result


@router.get("/deals/{deal_id}/seller-quote", response_model=SalesOffer)
def get_seller_quote(
    deal_id: UUID, db: Session = Depends(get_db), identity: Identity = Depends(get_current_identity)
):
    return sales_quotes.view(
        db, db.get(Workspace, identity.workspace_id), _get_deal(db, identity, deal_id)
    )


@router.post("/deals/{deal_id}/seller-quote/verify", response_model=delivery.DeliveryCase)
def verify_quote_checks(
    deal_id: UUID,
    body: RevisionRequest,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
):
    result = sales_quotes.verify_checks(db, identity, deal_id, body.base_revision)
    if result.revision != body.base_revision:
        enqueue_delivery_update(db, settings, identity.workspace_id, deal_id, result.revision, "delivery.quotation_checks_verified", web_actor=identity)
    db.commit()
    return result


@router.put("/deals/{deal_id}/seller-quote", response_model=SalesOffer)
def update_quote_draft(
    deal_id: UUID,
    body: SaveSalesQuote,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
):
    result = sales_quotes.save_draft(db, identity, deal_id, body.base_revision, body.terms)
    db.commit()
    return result


@router.get("/deals/{deal_id}/seller-quote/preview/{language}", response_class=Response)
def preview_quote(
    deal_id: UUID,
    language: str,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
):
    data = sales_quotes.preview(
        db, db.get(Workspace, identity.workspace_id), _get_deal(db, identity, deal_id), language
    )
    return Response(
        data,
        media_type="application/pdf",
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": "inline",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.post("/deals/{deal_id}/seller-quote/issue", response_model=delivery.DeliveryCase)
def issue_quote(
    deal_id: UUID,
    body: RevisionRequest,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
):
    result, kind = sales_quotes.issue(db, identity, deal_id, body.base_revision)
    if kind:
        enqueue_delivery_update(db, settings, identity.workspace_id, deal_id, result.revision, kind, web_actor=identity)
    db.commit()
    return result


@router.post("/deals/{deal_id}/seller-quote/external", response_model=delivery.DeliveryCase)
def approve_uploaded_quote(
    deal_id: UUID,
    body: ApproveExternalQuote,
    db: Session = Depends(get_db),
    identity: Identity = Depends(get_current_identity),
    settings: Settings = Depends(get_settings),
):
    result, kind = sales_quotes.approve_external(
        db, identity, deal_id, body.base_revision, body.document_id
    )
    if kind:
        enqueue_delivery_update(db, settings, identity.workspace_id, deal_id, result.revision, kind, web_actor=identity)
    db.commit()
    return result
