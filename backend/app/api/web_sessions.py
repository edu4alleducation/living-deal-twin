"""Web sign-in and session routes. Bot callbacks use their own authentication."""

from __future__ import annotations

import base64
import hashlib
import hmac
import re
import secrets
import uuid
from datetime import datetime, timedelta
from typing import Literal
from urllib.parse import urlencode

import httpx
import jwt
from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import RedirectResponse
from sqlalchemy import and_, select
from sqlalchemy.orm import Session

from app.api.schemas import StrictModel
from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID
from app.browser_auth import (
    COOKIE,
    read_browser_session_context,
    require_web_origin,
    start_browser_session,
    web_origin,
)
from app.config import Settings, get_settings
from app.db.models import Company, Membership, Workspace, utc_now
from app.db.session import get_db
from app.errors import APIError
from app.integrations.feishu_http import open_feishu_http, secret_value
from app.services.demo_reset import BASELINE

router = APIRouter(prefix="/api/v1", tags=["web session"])
STATE_COOKIE = "ldt_feishu_oauth"
STATE_TTL = timedelta(minutes=10)
CALLBACK = "/api/v1/auth/feishu/callback"


class SessionUser(StrictModel):
    id: uuid.UUID
    display_name: str


class SessionWorkspace(StrictModel):
    id: uuid.UUID
    name: str
    primary_company_id: uuid.UUID | None


class WebSession(StrictModel):
    user: SessionUser
    workspace: SessionWorkspace
    role: Literal["owner", "editor", "viewer"]
    mode: Literal["team"] = "team"
    capabilities: list[str]
    csrf_token: str
    expires_at: datetime


def _return_path(path: str) -> str:
    if path == "/":
        return path
    if not re.fullmatch(
        r"/(?:twins(?:/[a-zA-Z0-9-]+(?:\?(?:finding=[a-zA-Z0-9_-]{1,120}"
        r"|view=(?:upload|trade|evidence|delivery|requirements)|from_company=[0-9a-fA-F]{8}"
        r"(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}))?)?"
        r"|companies(?:/[a-zA-Z0-9-]+)?|knowledge(?:/products/[0-9a-fA-F]{8}"
        r"(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})?|schedule|compliance"
        r"|settings(?:/(?:connections|team|responsibilities|rules|workspace))?)",
        path,
    ):
        raise APIError(400, "invalid_return_path", "Invalid workspace return path")
    return path


@router.get("/session", response_model=WebSession)
def current_session(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> WebSession:
    context = read_browser_session_context(db, request, settings)
    if context.user is None:
        raise APIError(401, "unauthorised", "Authentication required")
    workspace_row = db.execute(
        select(Workspace, Company.id)
        .outerjoin(
            Company,
            and_(Company.workspace_id == Workspace.id, Company.is_our_company),
        )
        .where(Workspace.id == context.membership.workspace_id)
    ).first()
    if workspace_row is None:
        raise APIError(401, "unauthorised", "Authentication required")
    workspace, company_id = workspace_row
    response.headers["Cache-Control"] = "no-store"
    capabilities = (
        ["deal_write", "evidence_upload", "fact_review", "refresh"]
        if context.membership.role in {"owner", "editor"}
        else []
    )
    if context.membership.role == "owner" and (workspace.setup or {}).get(BASELINE):
        capabilities.append("demo_reset")
    from app.services.evidence_investigation import policy as investigation_policy

    if investigation_policy(workspace):
        capabilities.append("evidence_investigation")
    return WebSession(
        user=SessionUser(
            id=context.user.id, display_name=context.user.display_name or "工作区成员"
        ),
        workspace=SessionWorkspace(
            id=workspace.id, name=workspace.name, primary_company_id=company_id
        ),
        role=context.membership.role,
        capabilities=capabilities,
        csrf_token=context.session.csrf_token,
        expires_at=context.session.expires_at,
    )


@router.delete("/session", status_code=204)
def logout(
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Response:
    context = read_browser_session_context(db, request, settings)
    db.delete(context.session)
    db.commit()
    response = Response(status_code=204, headers={"Cache-Control": "no-store"})
    response.delete_cookie(
        COOKIE, httponly=True, secure=web_origin(settings).startswith("https:"), samesite="lax"
    )
    return response


@router.get("/auth/local/start", response_class=RedirectResponse, status_code=303)
def local_start(
    request: Request,
    return_to: str = "/",
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> RedirectResponse:
    if not settings.local_fixture_access or settings.app_env not in {"local", "test"}:
        raise APIError(404, "not_found", "Local sign-in is unavailable")
    origin = web_origin(settings)
    if settings.app_env == "local" and not origin.startswith(
        ("http://127.0.0.1:", "http://localhost:", "http://[::1]:")
    ):
        raise APIError(404, "not_found", "Local sign-in is unavailable")
    require_web_origin(request, settings, navigation=True)
    membership = db.get(Membership, (DEMO_WORKSPACE_ID, DEMO_USER_ID))
    if membership is None:
        raise APIError(503, "workspace_unavailable", "Seed the local workspace first")
    response = RedirectResponse(_return_path(return_to), status_code=303)
    start_browser_session(db, request, response, membership, settings)
    return response


def _oauth_key(settings: Settings) -> bytes:
    secret = secret_value(settings.feishu_app_secret)
    if not settings.feishu_app_id or not secret or settings.feishu_workspace_id is None:
        raise APIError(503, "feishu_disabled", "Feishu web sign-in is not configured")
    return hmac.digest(secret.encode(), b"living-deal-twin-web-oauth", "sha256")


@router.get("/auth/feishu/start", response_class=RedirectResponse, status_code=303)
def feishu_start(
    request: Request,
    return_to: str = "/",
    settings: Settings = Depends(get_settings),
) -> RedirectResponse:
    require_web_origin(request, settings, navigation=True)
    origin = web_origin(settings)
    state = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(48)
    key = _oauth_key(settings)
    cookie = jwt.encode(
        {
            "state": state,
            "verifier": verifier,
            "return_to": _return_path(return_to),
            "exp": utc_now() + STATE_TTL,
        },
        key,
        algorithm="HS256",
    )
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
    query = urlencode(
        {
            "client_id": settings.feishu_app_id,
            "redirect_uri": origin + CALLBACK,
            "response_type": "code",
            "scope": "contact:user.base:readonly",
            **({"target_tenant": settings.feishu_tenant_key} if settings.feishu_tenant_key else {}),
            "state": state,
            "code_challenge": challenge.rstrip(b"=").decode(),
            "code_challenge_method": "S256",
        }
    )
    response = RedirectResponse(
        f"https://accounts.feishu.cn/open-apis/authen/v1/authorize?{query}",
        status_code=303,
        headers={"Cache-Control": "no-store"},
    )
    response.set_cookie(
        STATE_COOKIE,
        cookie,
        max_age=int(STATE_TTL.total_seconds()),
        path=CALLBACK,
        httponly=True,
        secure=origin.startswith("https:"),
        samesite="lax",
    )
    return response


def _feishu_open_id(code: str, verifier: str, settings: Settings) -> str:
    try:
        with open_feishu_http() as client:
            token_response = client.post(
                "/open-apis/authen/v2/oauth/token",
                json={
                    "grant_type": "authorization_code",
                    "client_id": settings.feishu_app_id,
                    "client_secret": secret_value(settings.feishu_app_secret),
                    "code": code,
                    "redirect_uri": web_origin(settings) + CALLBACK,
                    "code_verifier": verifier,
                },
            )
            token_response.raise_for_status()
            token_body = token_response.json()
            if token_body.get("code", 0) != 0:
                raise ValueError
            token = token_body["access_token"]
            profile = client.get(
                "/open-apis/authen/v1/user_info", headers={"Authorization": f"Bearer {token}"}
            )
            profile.raise_for_status()
            profile_body = profile.json()
            if profile_body.get("code") != 0:
                raise ValueError
            open_id = profile_body["data"]["open_id"]
            if not isinstance(open_id, str) or not open_id:
                raise ValueError
            return open_id
    except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError) as exc:
        raise APIError(
            401, "feishu_sign_in_failed", "Feishu sign-in could not be verified"
        ) from exc


@router.get("/auth/feishu/callback", response_class=RedirectResponse, status_code=303)
def feishu_callback(
    request: Request,
    state: str = "",
    code: str = "",
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> RedirectResponse:
    try:
        oauth = jwt.decode(
            request.cookies.get(STATE_COOKIE, ""),
            _oauth_key(settings),
            algorithms=["HS256"],
            options={"require": ["state", "verifier", "exp", "return_to"]},
        )
        if not code or not hmac.compare_digest(state.encode(), oauth["state"].encode()):
            raise ValueError
    except (jwt.PyJWTError, ValueError, TypeError, AttributeError) as exc:
        raise APIError(401, "invalid_oauth_state", "Start Feishu sign-in again") from exc
    user_id = settings.feishu_user_bindings.get(_feishu_open_id(code, oauth["verifier"], settings))
    membership = db.get(Membership, (settings.feishu_workspace_id, user_id)) if user_id else None
    if membership is None:
        raise APIError(
            403, "workspace_access_required", "This Feishu account has no workspace access"
        )
    response = RedirectResponse(_return_path(oauth["return_to"]), status_code=303)
    response.delete_cookie(
        STATE_COOKIE,
        path=CALLBACK,
        httponly=True,
        secure=web_origin(settings).startswith("https:"),
        samesite="lax",
    )
    start_browser_session(db, request, response, membership, settings)
    return response
