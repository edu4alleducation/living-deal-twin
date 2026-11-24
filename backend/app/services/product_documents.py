from __future__ import annotations

import hashlib
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session, defer

from app.auth import Identity
from app.db.models import Product
from app.db.workflows import ProductDocument
from app.errors import APIError
from app.services.documents import ParsedEvidence, parse_pdf
from app.services.mutations import require_editor


def product_search_text(parsed: ParsedEvidence) -> str | None:
    """Store page boundaries, including intervening pages with no selectable text."""
    if not parsed.pages:
        return None
    pages = dict(parsed.pages)
    return "\f".join(
        pages.get(index, "").replace("\f", "\n").replace("\x00", "")
        for index in range(parsed.pages[-1][0] + 1)
    )


def current_documents(db: Session, workspace_id: UUID, product_id: UUID) -> list[ProductDocument]:
    scope = (
        ProductDocument.workspace_id == workspace_id,
        ProductDocument.product_id == product_id,
    )
    versions = (
        select(ProductDocument.document_key, func.max(ProductDocument.version).label("latest"))
        .where(*scope)
        .group_by(ProductDocument.document_key)
        .subquery()
    )
    return list(
        db.scalars(
            select(ProductDocument)
            .options(defer(ProductDocument.data))
            .join(
                versions,
                (ProductDocument.document_key == versions.c.document_key)
                & (ProductDocument.version == versions.c.latest),
            )
            .where(*scope)
            .order_by(ProductDocument.created_at.desc(), ProductDocument.id)
            .limit(20)
        )
    )


def ingest_product_document(
    db: Session,
    actor: Identity,
    product_id: UUID,
    document_key: str,
    filename: str,
    data: bytes,
) -> ProductDocument:
    require_editor(actor)
    product = db.scalar(
        select(Product.id)
        .where(
            Product.workspace_id == actor.workspace_id,
            Product.id == product_id,
        )
        .with_for_update()
    )
    if product is None:
        raise APIError(404, "not_found", "Product not found")
    parsed = parse_pdf(data)
    if not parsed.passage:
        raise APIError(422, "document_text_required", "Upload a PDF with selectable text")
    latest = db.scalar(
        select(ProductDocument)
        .options(defer(ProductDocument.data))
        .where(
            ProductDocument.workspace_id == actor.workspace_id,
            ProductDocument.product_id == product_id,
            ProductDocument.document_key == document_key,
        )
        .order_by(ProductDocument.version.desc())
        .limit(1)
    )
    digest = hashlib.sha256(data).hexdigest()
    if latest and latest.digest == digest:
        return latest
    row = ProductDocument(
        id=uuid4(),
        workspace_id=actor.workspace_id,
        product_id=product_id,
        document_key=document_key,
        version=latest.version + 1 if latest else 1,
        filename=filename[:180],
        digest=digest,
        passage=parsed.passage,
        page_index=parsed.page_index,
        search_text=product_search_text(parsed),
        data=data,
    )
    db.add(row)
    db.flush()
    return row
