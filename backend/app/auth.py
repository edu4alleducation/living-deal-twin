from __future__ import annotations

import uuid
from dataclasses import dataclass

from fastapi import Depends, Header
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db.models import Membership, User
from app.db.session import get_db
from app.errors import APIError

DEMO_USER_ID = uuid.UUID("00000000-0000-4000-8000-000000000002")
DEMO_WORKSPACE_ID = uuid.UUID("00000000-0000-4000-8000-000000000001")


@dataclass(frozen=True)
class Identity:
    user_id: uuid.UUID
    workspace_id: uuid.UUID
    role: str
    auth_subject: str


def _parse_uuid(value: str | None, field_name: str) -> uuid.UUID | None:
    if value is None:
        return None
    try:
        return uuid.UUID(value)
    except ValueError as exc:
        raise APIError(401, "unauthorised", "Authentication required", {}) from exc


def get_identity(
    db: Session,
    x_demo_user: str | None = Header(default=None, alias="X-Demo-User"),
    x_workspace_id: str | None = Header(default=None, alias="X-Workspace-ID"),
    authorization: str | None = Header(default=None),
    settings: Settings | None = None,
) -> Identity:
    """Resolve local demo identity; production deliberately fails closed.

    A Supabase JWT verifier will replace this branch in a later milestone.  We
    never treat an arbitrary bearer token or an arbitrary workspace header as
    proof of access.
    """

    settings = settings or get_settings()
    if authorization:
        raise APIError(401, "unauthorised", "Authentication required", {})
    if not settings.local_fixture_access or settings.app_env not in {"local", "test"}:
        raise APIError(401, "unauthorised", "Authentication required", {})
    if x_demo_user != "demo":
        raise APIError(401, "unauthorised", "Authentication required", {})

    requested_workspace = _parse_uuid(x_workspace_id, "workspace")
    if requested_workspace is not None and requested_workspace != DEMO_WORKSPACE_ID:
        raise APIError(401, "unauthorised", "Authentication required", {})
    user = db.get(User, DEMO_USER_ID)
    if user is None:
        raise APIError(401, "unauthorised", "Authentication required", {})

    membership = db.scalar(
        select(Membership).where(
            Membership.user_id == DEMO_USER_ID,
            Membership.workspace_id == (requested_workspace or DEMO_WORKSPACE_ID),
        )
    )
    if membership is None:
        raise APIError(401, "unauthorised", "Authentication required", {})
    return Identity(user.id, membership.workspace_id, membership.role, user.auth_subject)


def get_current_identity(
    db: Session = Depends(get_db),
    x_demo_user: str | None = Header(default=None, alias="X-Demo-User"),
    x_workspace_id: str | None = Header(default=None, alias="X-Workspace-ID"),
    authorization: str | None = Header(default=None),
) -> Identity:
    return get_identity(db, x_demo_user, x_workspace_id, authorization)
