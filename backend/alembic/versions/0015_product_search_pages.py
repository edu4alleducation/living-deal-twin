"""Index selectable text from all pages of each versioned company PDF."""

import sqlalchemy as sa

from alembic import context, op
from app.errors import APIError
from app.services.documents import parse_pdf
from app.services.product_documents import product_search_text

revision = "0015_product_search_pages"
down_revision = "0014_compliance_library"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("product_documents", sa.Column("search_text", sa.Text(), nullable=True))
    if context.is_offline_mode():
        return
    documents = sa.table(
        "product_documents", sa.column("id", sa.Uuid()), sa.column("data", sa.LargeBinary()),
        sa.column("search_text", sa.Text()),
    )
    db = op.get_bind()
    last = None
    while True:
        batch = sa.select(documents.c.id, documents.c.data).order_by(documents.c.id).limit(20)
        if last is not None:
            batch = batch.where(documents.c.id > last)
        rows = db.execute(batch).all()
        if not rows:
            break
        for identifier, data in rows:
            try:
                searchable = product_search_text(parse_pdf(data))
            except APIError:
                continue  # Preserve older files that no longer pass current parser limits.
            db.execute(
                documents.update()
                .where(documents.c.id == identifier)
                .values(search_text=searchable)
            )
        last = rows[-1].id


def downgrade() -> None:
    op.drop_column("product_documents", "search_text")
