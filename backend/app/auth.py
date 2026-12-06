from __future__ import annotations

import uuid
from dataclasses import dataclass
from urllib.parse import urlsplit

import httpx
import jwt
from fastapi import Depends, Header, Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.browser_auth import COOKIE, read_browser_session_context
from app.config import Settings, get_settings
from app.db.models import Membership, User, UserAuthIdentity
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


def _parse_uuid(value: str | None, _field_name: str) -> uuid.UUID | None:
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
    """Resolve a verified Supabase subject or the isolated local fixture actor."""
    settings = settings or get_settings()
    if authorization:
        subject = verify_supabase_session(authorization, settings)
        requested = _parse_uuid(x_workspace_id, "workspace")
        return identity_for_subject(db, subject, requested)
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


def verify_supabase_session(authorization: str, settings: Settings) -> str:
    unauthorized = APIError(401, "unauthorised", "Authentication required", {})
    scheme, _, token = authorization.partition(" ")
    project = (settings.supabase_url or "").rstrip("/")
    parsed = urlsplit(project)
    if (
        scheme.lower() != "bearer"
        or not token
        or len(token) > 8192
        or parsed.scheme != "https"
        or not parsed.hostname
        or not settings.supabase_publishable_key
    ):
        raise unauthorized
    try:
        claims = jwt.decode(token, options={"verify_signature": False})
        subject = str(uuid.UUID(claims["sub"]))
        if claims.get("iss") != f"{project}/auth/v1":
            raise unauthorized
        audiences = claims.get("aud")
        if claims.get("role") != "authenticated" or not (
            audiences == "authenticated"
            or (isinstance(audiences, list) and "authenticated" in audiences)
        ):
            raise unauthorized
        response = httpx.get(
            f"{project}/auth/v1/user",
            headers={
                "apikey": settings.supabase_publishable_key,
                "Authorization": f"Bearer {token}",
            },
            timeout=5,
        )
        if response.status_code in {400, 401, 403, 404}:
            raise unauthorized
        response.raise_for_status()
        if not isinstance(response.json(), dict) or response.json().get("id") != subject:
            raise unauthorized
    except (jwt.PyJWTError, KeyError, TypeError, ValueError) as exc:
        raise unauthorized from exc
    except httpx.HTTPError as exc:
        raise APIError(503, "auth_unavailable", "Sign-in could not be verified", {}) from exc
    return subject


def membership_for_subject(db: Session, subject: str, requested: uuid.UUID | None) -> Membership:
    direct_user_id = select(User.id).where(User.auth_subject == subject).scalar_subquery()
    linked_user_id = (
        select(UserAuthIdentity.user_id)
        .where(UserAuthIdentity.subject == subject)
        .scalar_subquery()
    )
    query = select(Membership).where(
        Membership.user_id == func.coalesce(direct_user_id, linked_user_id)
    )
    if requested:
        query = query.where(Membership.workspace_id == requested)
    memberships = db.scalars(query.order_by(Membership.workspace_id).limit(2)).all()
    if not memberships:
        raise APIError(
            403, "workspace_access_required", "Workspace access has not been assigned", {}
        )
    if len(memberships) != 1:
        raise APIError(409, "workspace_selection_required", "Select a workspace", {})
    return memberships[0]


def identity_for_subject(db: Session, subject: str, requested: uuid.UUID | None) -> Identity:
    membership = membership_for_subject(db, subject, requested)
    return Identity(membership.user_id, membership.workspace_id, membership.role, subject)


def get_current_identity(
    request: Request,
    db: Session = Depends(get_db),
    x_demo_user: str | None = Header(default=None, alias="X-Demo-User"),
    x_workspace_id: str | None = Header(default=None, alias="X-Workspace-ID"),
    authorization: str | None = Header(default=None),
    settings: Settings = Depends(get_settings),
) -> Identity:
    if not authorization and COOKIE in request.cookies:
        context = read_browser_session_context(db, request, settings)
        if context.user is None:
            raise APIError(401, "unauthorised", "Authentication required")
        return Identity(
            context.user.id,
            context.membership.workspace_id,
            context.membership.role,
            context.user.auth_subject,
        )
    return get_identity(db, x_demo_user, x_workspace_id, authorization, settings)
