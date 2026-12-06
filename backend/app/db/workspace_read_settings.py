"""Small, bounded workspace settings used by latency-sensitive reads."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from sqlalchemy import JSON, Text, case, cast, func, literal, literal_column
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.sql.elements import ColumnElement

READ_SETTINGS_KEYS = (
    "profile",
    "inspection_working_hours",
    "inspection_unavailable_days",
    "feishu_connection_enabled",
    "deal_mascots",
    # Keep this value aligned with app.services.workspace_records.RECORDS.
    "reviewed_records",
    "compliance_reference_ids",
    "compliance_document_links",
    "evidence_investigation",
    "demo_baseline",
)
EVIDENCE_INVESTIGATION_KEY = "evidence_investigation"
DEMO_BASELINE_KEY = "demo_baseline"
SOURCE_XMIN_KEY = "__source_xmin"


def project_read_settings(setup: object) -> dict[str, Any] | None:
    """Return the small read projection for a workspace setup payload.

    The projection deliberately shares nested values with ``setup``.  It is
    built only when ``setup`` is assigned and never serializes or traverses the
    baseline payload.  An absent setting stays absent, while an explicit JSON
    null stays null, except for the intentionally normalized baseline flag.
    """

    if setup is None:
        return None
    if not isinstance(setup, Mapping):
        return {}

    projection: dict[str, Any] = {}
    for key in READ_SETTINGS_KEYS:
        if key not in setup:
            continue
        value = setup[key]
        if key == EVIDENCE_INVESTIGATION_KEY:
            if value is None:
                projection[key] = None
            elif isinstance(value, Mapping):
                projection[key] = {"mode": value["mode"]} if "mode" in value else {}
            else:
                projection[key] = None
        elif key == DEMO_BASELINE_KEY:
            projection[key] = isinstance(value, Mapping) and bool(value)
        else:
            projection[key] = value
    return projection


def _workspace_model(workspace_model: Any | None) -> Any:
    if workspace_model is None:
        from app.db.models import Workspace

        workspace_model = Workspace
    return workspace_model


def compact_settings_current(
    workspace_model: Any | None = None,
    *,
    dialect_name: str | None = None,
):
    """Return whether a compact projection belongs to this row version."""

    workspace_model = _workspace_model(workspace_model)
    if dialect_name != "postgresql":
        return workspace_model.read_settings.is_not(None)
    source_xmin = workspace_model.read_settings[SOURCE_XMIN_KEY].as_string()
    row_xmin = cast(literal_column('"workspaces"."xmin"'), Text)
    return source_xmin == row_xmin


def postgres_read_settings_expression(value: object) -> ColumnElement[Any]:
    """Stamp a compact JSON value with the current PostgreSQL row version."""

    if isinstance(value, ColumnElement):
        compact = value
    elif hasattr(value, "__clause_element__"):
        compact = value.__clause_element__()
    else:
        compact = literal(
            value,
            type_=JSON(none_as_null=True) if value is None else JSON(),
        )
    compact_jsonb = cast(compact, JSONB)
    marker = func.jsonb_build_object(
        SOURCE_XMIN_KEY,
        cast(func.txid_current() % literal(2**32), Text),
    )
    empty_jsonb = cast(literal({}, type_=JSON()), JSONB)
    return cast(func.coalesce(compact_jsonb, empty_jsonb).op("||")(marker), JSON())


def settings_for_reads(
    workspace_model: Any | None = None,
    *,
    dialect_name: str | None = None,
):
    """Build the compatibility expression for reads during rollout.

    Older rows may not have a populated projection yet.  Falling back to the
    original setup keeps those rows readable while the migration or a later
    write fills ``read_settings``.
    """

    workspace_model = _workspace_model(workspace_model)
    if dialect_name == "postgresql":
        return case(
            (
                compact_settings_current(workspace_model, dialect_name=dialect_name),
                workspace_model.read_settings,
            ),
            else_=workspace_model.setup,
        )
    return func.coalesce(workspace_model.read_settings, workspace_model.setup)
