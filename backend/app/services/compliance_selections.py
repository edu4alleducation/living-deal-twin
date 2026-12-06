from __future__ import annotations

import uuid
from collections.abc import Iterable

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Workspace
from app.db.workspace_read_settings import settings_for_reads
from app.errors import APIError

COMPLIANCE_REFERENCE_IDS_KEY = "compliance_reference_ids"
COMPLIANCE_DOCUMENT_LINKS_KEY = "compliance_document_links"


def saved_reference_ids(db: Session, workspace_id: uuid.UUID) -> set[str]:
    """Return explicitly saved reference IDs without loading the full workspace setup."""
    settings = settings_for_reads(Workspace, dialect_name=db.get_bind().dialect.name)
    selected = db.scalar(
        select(settings[COMPLIANCE_REFERENCE_IDS_KEY]).where(Workspace.id == workspace_id)
    )
    if not isinstance(selected, list):
        return set()
    return {value for value in selected if isinstance(value, str)}


def saved_document_links(
    db: Session, workspace_id: uuid.UUID
) -> dict[str, list[uuid.UUID]]:
    """Read canonical document link overrides from the workspace JSON subtree."""
    settings = settings_for_reads(Workspace, dialect_name=db.get_bind().dialect.name)
    selected = db.scalar(
        select(settings[COMPLIANCE_DOCUMENT_LINKS_KEY]).where(
            Workspace.id == workspace_id
        )
    )
    if not isinstance(selected, dict):
        return {}
    result: dict[str, list[uuid.UUID]] = {}
    for document_id, raw_ids in selected.items():
        if not isinstance(document_id, str) or not isinstance(raw_ids, list):
            continue
        values: list[uuid.UUID] = []
        for value in raw_ids:
            try:
                values.append(uuid.UUID(value))
            except (TypeError, ValueError):
                continue
        result[document_id] = list(dict.fromkeys(values))
    return result


def _workspace_setup(db: Session, workspace_id: uuid.UUID) -> Workspace:
    workspace = db.scalar(
        select(Workspace)
        .where(Workspace.id == workspace_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if workspace is None:
        raise APIError(404, "not_found", "Workspace not found", {})
    return workspace


def lock_workspace(db: Session, workspace_id: uuid.UUID) -> Workspace:
    """Lock and refresh workspace setup before a compliance selection mutation."""
    return _workspace_setup(db, workspace_id)


def _normalize_twin_ids(twin_ids: Iterable[uuid.UUID]) -> list[str]:
    return list(dict.fromkeys(str(twin_id) for twin_id in twin_ids))


def set_document_links(
    db: Session,
    workspace_id: uuid.UUID,
    document_id: str,
    twin_ids: Iterable[uuid.UUID],
) -> None:
    """Replace one canonical document's displayed Twin associations."""
    workspace = _workspace_setup(db, workspace_id)
    setup = dict(workspace.setup or {})
    raw_links = setup.get(COMPLIANCE_DOCUMENT_LINKS_KEY)
    links = dict(raw_links) if isinstance(raw_links, dict) else {}
    links[document_id] = _normalize_twin_ids(twin_ids)
    setup[COMPLIANCE_DOCUMENT_LINKS_KEY] = links
    workspace.setup = setup
    db.flush()


def add_saved_reference(db: Session, workspace_id: uuid.UUID, reference_id: str) -> bool:
    """Add a reference ID to a workspace and return whether it was newly added.

    The caller owns the transaction commit. Locking the workspace row makes the
    read-modify-write safe for concurrent editors on databases that support row
    locks.
    """
    workspace = db.scalar(
        select(Workspace)
        .where(Workspace.id == workspace_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if workspace is None:
        raise APIError(404, "not_found", "Workspace not found", {})

    setup = dict(workspace.setup or {})
    raw_ids = setup.get(COMPLIANCE_REFERENCE_IDS_KEY)
    reference_ids = list(raw_ids) if isinstance(raw_ids, list) else []
    if reference_id in reference_ids:
        return False

    reference_ids.append(reference_id)
    setup[COMPLIANCE_REFERENCE_IDS_KEY] = reference_ids
    workspace.setup = setup
    db.flush()
    return True
