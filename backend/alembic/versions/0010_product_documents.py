"""Store versioned product documents inside the owning workspace."""

import sqlalchemy as sa

from alembic import op

revision = "0010_product_documents"
down_revision = "0009_deal_stage"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "product_documents",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("document_key", sa.String(80), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("filename", sa.String(180), nullable=False),
        sa.Column("digest", sa.String(64), nullable=False),
        sa.Column("passage", sa.String(3000), nullable=False),
        sa.Column("page_index", sa.Integer()),
        sa.Column("data", sa.LargeBinary(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["workspace_id", "product_id"],
            ["products.workspace_id", "products.id"],
            name="fk_product_documents_product",
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint(
            "workspace_id",
            "product_id",
            "document_key",
            "version",
            name="uq_product_document_version",
        ),
        sa.CheckConstraint("version > 0", name="ck_product_document_version"),
    )
    if op.get_context().dialect.name == "postgresql":
        op.execute("ALTER TABLE product_documents ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_table("product_documents")
