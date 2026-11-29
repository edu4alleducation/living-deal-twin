"""Add source-published PDF references to the protected compliance baseline."""

import json
from pathlib import Path

import sqlalchemy as sa

from alembic import op

revision = "0021_compliance_official_pdfs"
down_revision = "0020_workspace_files"
branch_labels = None
depends_on = None

record_id = "baseline:official-pdfs:v1"
library = sa.table(
    "compliance_library", sa.column("id"), sa.column("kind"), sa.column("payload"),
)


def upgrade() -> None:
    data = Path(__file__).parents[2] / "app" / "data" / "compliance-official-pdfs.json"
    payload = json.dumps({"items": json.loads(data.read_text())}, ensure_ascii=False)
    op.execute(library.insert().values(
        id=op.inline_literal(record_id),
        kind=op.inline_literal("baseline"),
        payload=sa.cast(op.inline_literal(payload), sa.JSON()),
    ))


def downgrade() -> None:
    op.execute(library.delete().where(library.c.id == op.inline_literal(record_id)))
