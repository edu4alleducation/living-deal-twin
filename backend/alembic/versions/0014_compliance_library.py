"""Store protected compliance baseline, official research sources and workspace discoveries."""

import json
from pathlib import Path

import sqlalchemy as sa

from alembic import op

revision = "0014_compliance_library"
down_revision = "0013_delivery_planning"
branch_labels = None
depends_on = None


def upgrade() -> None:
    table = op.create_table(
        "compliance_library",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("workspace_id", sa.Uuid(), sa.ForeignKey("workspaces.id", ondelete="CASCADE")),
        sa.Column("kind", sa.String(12), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.CheckConstraint(
            "(workspace_id IS NULL AND kind IN ('baseline', 'authority')) "
            "OR (workspace_id IS NOT NULL AND kind = 'learned')",
            name="ck_compliance_library_scope",
        ),
        sa.Index("ix_compliance_library_workspace", "workspace_id"),
    )
    data_dir = Path(__file__).parents[2] / "app" / "data"
    seeds = [
        ("baseline:v1", "baseline", json.loads((data_dir / "compliance-baseline.json").read_text()))
    ]
    for source in json.loads((data_dir / "compliance-authority.json").read_text()):
        seeds.append(("authority:" + source["key"], "authority", source))
    # Use literals so this revision can also generate SQL for the Supabase console.
    for identifier, kind, payload in seeds:
        op.execute(
            table.insert().values(
                id=op.inline_literal(identifier),
                kind=op.inline_literal(kind),
                payload=sa.cast(
                    op.inline_literal(json.dumps(payload, ensure_ascii=False)), sa.JSON()
                ),
            )
        )
    if op.get_context().dialect.name == "postgresql":
        op.execute("ALTER TABLE compliance_library ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_table("compliance_library")
