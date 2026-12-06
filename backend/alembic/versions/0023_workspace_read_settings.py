"""Add and backfill the bounded workspace read-settings projection."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision = "0023_workspace_read_settings"
down_revision = "0022_industry_compliance_pdfs"
branch_labels = None
depends_on = None

# One setup JSON document can be very large; keep the backfill's live memory
# bounded by one source row and its small projection.
_BATCH_SIZE = 1
_READ_SETTINGS_KEYS = (
    "profile",
    "inspection_working_hours",
    "inspection_unavailable_days",
    "feishu_connection_enabled",
    "deal_mascots",
    "reviewed_records",
    "compliance_reference_ids",
    "compliance_document_links",
    "evidence_investigation",
    "demo_baseline",
)
_SOURCE_XMIN_KEY = "__source_xmin"


def _project_setup(setup: object) -> dict[str, Any] | None:
    """Frozen copy of the projection rules used for existing rows."""

    if setup is None:
        return None
    if not isinstance(setup, Mapping):
        return {}

    projection: dict[str, Any] = {}
    for key in _READ_SETTINGS_KEYS:
        if key not in setup:
            continue
        value = setup[key]
        if key == "evidence_investigation":
            if value is None:
                projection[key] = None
            elif isinstance(value, Mapping):
                projection[key] = {"mode": value["mode"]} if "mode" in value else {}
            else:
                projection[key] = None
        elif key == "demo_baseline":
            projection[key] = isinstance(value, Mapping) and bool(value)
        else:
            projection[key] = value
    return projection


def _postgres_stamped_value() -> sa.ColumnElement[Any]:
    compact = sa.cast(sa.bindparam("_read_settings", type_=sa.JSON(none_as_null=True)), JSONB)
    marker = sa.func.jsonb_build_object(
        _SOURCE_XMIN_KEY,
        sa.cast(sa.func.txid_current() % sa.literal(2**32), sa.Text),
    )
    empty = sa.cast(sa.literal({}, type_=sa.JSON()), JSONB)
    return sa.cast(sa.func.coalesce(compact, empty).op("||")(marker), sa.JSON())


def upgrade() -> None:
    op.add_column("workspaces", sa.Column("read_settings", sa.JSON(), nullable=True))

    bind = op.get_bind()
    postgres = bind.dialect.name == "postgresql"
    workspaces = sa.table(
        "workspaces",
        sa.column("id", sa.Uuid()),
        sa.column("setup", sa.JSON()),
        sa.column("read_settings", sa.JSON()),
    )
    source_xmin = sa.cast(sa.literal_column('"workspaces"."xmin"'), sa.Text).label("_source_xmin")
    last_id: Any | None = None
    while True:
        query = (
            sa.select(workspaces.c.id, workspaces.c.setup, *(source_xmin,) if postgres else ())
            .order_by(workspaces.c.id)
            .limit(_BATCH_SIZE)
        )
        if last_id is not None:
            query = query.where(workspaces.c.id > last_id)
        rows = bind.execute(query).mappings().fetchmany(_BATCH_SIZE)
        if not rows:
            break

        updates = [
            {
                "_workspace_id": row["id"],
                "_read_settings": _project_setup(row["setup"]),
                **({"_source_xmin": row["_source_xmin"]} if postgres else {}),
            }
            for row in rows
        ]
        update = workspaces.update().where(workspaces.c.id == sa.bindparam("_workspace_id"))
        if postgres:
            update = update.where(
                sa.cast(sa.literal_column('"workspaces"."xmin"'), sa.Text)
                == sa.bindparam("_source_xmin", type_=sa.Text())
            )
            update = update.values(read_settings=_postgres_stamped_value())
        else:
            update = update.values(read_settings=sa.bindparam("_read_settings"))
        result = bind.execute(update, updates)
        if postgres and result.rowcount != len(rows):
            raise RuntimeError("workspace changed during read-settings backfill; retry migration")
        last_id = rows[-1]["id"]


def downgrade() -> None:
    op.drop_column("workspaces", "read_settings")
