"""Keep buyer requirement versions linked to their original findings."""

import sqlalchemy as sa

from alembic import op

revision = "0011_requirement_versions"
down_revision = "0010_product_documents"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("requirements") as batch:
        batch.add_column(sa.Column("supersedes_id", sa.Uuid()))
        batch.create_unique_constraint(
            "uq_requirements_successor", ["workspace_id", "deal_id", "supersedes_id"]
        )
        batch.create_foreign_key(
            "fk_requirements_predecessor",
            "requirements",
            ["workspace_id", "deal_id", "supersedes_id"],
            ["workspace_id", "deal_id", "id"],
        )


def downgrade() -> None:
    with op.batch_alter_table("requirements") as batch:
        batch.drop_constraint("fk_requirements_predecessor", type_="foreignkey")
        batch.drop_constraint("uq_requirements_successor", type_="unique")
        batch.drop_column("supersedes_id")
