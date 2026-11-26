from __future__ import annotations

import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Workspace
from app.errors import APIError

COMPLIANCE_REFERENCE_IDS_KEY = "compliance_reference_ids"


def saved_reference_ids(db: Session, workspace_id: uuid.UUID) -> set[str]:
    """Return explicitly saved reference IDs without loading the full workspace setup."""
    selected = db.scalar(
        select(Workspace.setup[COMPLIANCE_REFERENCE_IDS_KEY]).where(Workspace.id == workspace_id)
    )
    if not isinstance(selected, list):
        return set()
    return {value for value in selected if isinstance(value, str)}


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
