"""Web sign-in and session routes. Bot callbacks use their own authentication."""

from __future__ import annotations

import base64
import hashlib
import hmac
import re
import secrets
import uuid
from datetime import datetime, timedelta
from typing import Annotated, Literal
from urllib.parse import urlencode, urlsplit

import httpx
import jwt
from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import SecretStr, StringConstraints
from sqlalchemy import and_, case, func, literal, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.schemas import StrictModel
from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, identity_for_subject
from app.browser_auth import (
    COOKIE,
    read_browser_session_context,
    require_web_origin,
    start_browser_session,
    web_origin,
)
from app.config import Settings, get_settings
from app.db.models import Company, Membership, User, UserAuthIdentity, Workspace, utc_now
from app.db.session import get_db
from app.db.workspace_read_settings import compact_settings_current, settings_for_reads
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
    if path == "/" or re.fullmatch(
        r"/\?(?:deal=[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"
        r"(?:&stage=(?:verification|quote|buyer|delivery))?(?:&release=(?:[1-9][0-9]?|100))?"
        r"|chat=[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})", path,
    ):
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


@router.head("/session", response_class=Response)
def verify_session(
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Response:
    context = read_browser_session_context(db, request, settings)
    if context.user is None:
        raise APIError(401, "unauthorised", "Authentication required")
    return Response(headers={"Cache-Control": "no-store", "X-Session-Status": "valid"})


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
    from app.services.evidence_investigation import PILOT

    # A baseline contains large document snapshots. Prefer the compact read
    # settings column; only inspect the legacy baseline when that column is NULL.
    read_settings = Workspace.read_settings
    dialect_name = db.get_bind().dialect.name
    baseline = Workspace.setup[BASELINE]
    postgres = dialect_name == "postgresql"
    baseline_type = func.json_typeof(baseline) if postgres else func.json_type(baseline)
    keys = (
        func.json_object_keys(baseline).table_valued("key")
        if postgres else func.json_each(baseline).table_valued("key")
    )
    has_legacy_demo_baseline = case(
        (baseline_type == "object", select(literal(1)).select_from(keys).exists()),
        else_=False,
    )
    has_demo_baseline = case(
        (
            compact_settings_current(Workspace, dialect_name=dialect_name),
            read_settings[BASELINE].as_boolean(),
        ),
        else_=has_legacy_demo_baseline,
    )
    workspace_settings = settings_for_reads(Workspace, dialect_name=dialect_name)
    workspace_row = db.execute(
        select(
            Workspace.id,
            Workspace.name,
            Company.id,
            has_demo_baseline.label("has_demo_baseline"),
            workspace_settings[PILOT]["mode"].as_string().label("investigation_mode"),
        )
        .outerjoin(
            Company,
            and_(Company.workspace_id == Workspace.id, Company.is_our_company),
        )
        .where(Workspace.id == context.membership.workspace_id)
    ).first()
    if workspace_row is None:
        raise APIError(401, "unauthorised", "Authentication required")
    workspace_id, workspace_name, company_id, has_demo_baseline, investigation_mode = workspace_row
    response.headers["Cache-Control"] = "no-store"
    capabilities = (
        ["deal_write", "evidence_upload", "fact_review", "refresh"]
        if context.membership.role in {"owner", "editor"}
        else []
    )
    if context.membership.role == "owner" and has_demo_baseline:
        capabilities.append("demo_reset")
    if investigation_mode in {"fixed", "zhida"}:
        capabilities.append("evidence_investigation")
    return WebSession(
        user=SessionUser(
            id=context.user.id, display_name=context.user.display_name or "工作区成员"
        ),
        workspace=SessionWorkspace(
            id=workspace_id, name=workspace_name, primary_company_id=company_id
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


class PasswordSignIn(StrictModel):
    email: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=254)]
    password: SecretStr
    return_to: str = "/"
    workspace_id: uuid.UUID | None = None


class SignInResult(StrictModel):
    return_to: str


def _password_subject(body: PasswordSignIn, settings: Settings) -> str:
    project = (settings.supabase_url or "").rstrip("/")
    url = urlsplit(project)
    if url.scheme != "https" or not url.hostname or not settings.supabase_publishable_key:
        raise APIError(503, "password_sign_in_unavailable", "邮箱登录暂时不可用。")
    password = body.password.get_secret_value()
    invalid = APIError(401, "invalid_credentials", "邮箱或密码有误，或邮箱尚未验证。")
    if "@" not in body.email or not 1 <= len(password) <= 1024:
        raise invalid
    try:
        result = httpx.post(
            f"{project}/auth/v1/token",
            params={"grant_type": "password"},
            json={"email": body.email, "password": password},
            headers={"apikey": settings.supabase_publishable_key},
            timeout=10,
        )
        if result.status_code in {400, 401, 403, 422}:
            raise invalid
        if result.status_code == 429:
            raise APIError(429, "sign_in_rate_limit", "登录尝试过多，请稍后再试。")
        result.raise_for_status()
        user = result.json()["user"]
        if not user.get("email_confirmed_at"):
            raise invalid
        return str(uuid.UUID(user["id"]))
    except (httpx.HTTPError, KeyError, TypeError, ValueError) as error:
        raise APIError(503, "password_sign_in_unavailable", "邮箱登录暂时不可用。") from error


@router.post("/auth/password", response_model=SignInResult)
def password_sign_in(
    body: PasswordSignIn,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> SignInResult:
    require_web_origin(request, settings)
    destination = _return_path(body.return_to)
    actor = identity_for_subject(db, _password_subject(body, settings), body.workspace_id)
    membership = db.get(Membership, (actor.workspace_id, actor.user_id))
    if membership is None:
        raise APIError(403, "workspace_access_required", "此账号暂无工作区权限。")
    start_browser_session(db, request, response, membership, settings)
    return SignInResult(return_to=destination)


@router.post("/auth/password/link", status_code=204)
def link_password_sign_in(
    body: PasswordSignIn, request: Request,
    db: Session = Depends(get_db), settings: Settings = Depends(get_settings),
) -> Response:
    context = read_browser_session_context(db, request, settings)
    if context.user is None:
        raise APIError(401, "unauthorised", "请先登录。")
    subject = _password_subject(body, settings)
    user = db.scalar(select(User).where(User.id == context.user.id).with_for_update())
    assert user is not None
    if user.auth_subject != subject:
        legacy_account = db.scalar(select(User.id).where(User.auth_subject == subject))
        link = db.scalar(select(UserAuthIdentity).where(UserAuthIdentity.user_id == user.id))
        if legacy_account or (link is not None and link.subject != subject):
            raise APIError(409, "email_already_linked", "此邮箱或用户已关联登录。")
        if link is None:
            db.add(UserAuthIdentity(subject=subject, user_id=user.id))
    try:
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise APIError(409, "email_already_linked", "此邮箱已关联其他用户。") from error
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


class RecoveryRequest(StrictModel):
    email: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=254)]


class PasswordChange(StrictModel):
    code: Annotated[str, StringConstraints(min_length=1, max_length=1024)]
    password: SecretStr


def _password_api(settings: Settings) -> tuple[str, str]:
    base = (settings.supabase_url or "").rstrip("/")
    parsed = urlsplit(base)
    if parsed.scheme != "https" or not parsed.hostname or not settings.supabase_publishable_key:
        raise APIError(503, "password_sign_in_unavailable", "邮箱登录暂时不可用。")
    return f"{base}/auth/v1", settings.supabase_publishable_key


@router.post("/auth/password/recover", status_code=204)
def send_password_recovery(
    body: RecoveryRequest, request: Request, settings: Settings = Depends(get_settings),
) -> Response:
    require_web_origin(request, settings)
    base, key = _password_api(settings)
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    try:
        result = httpx.post(
            f"{base}/recover", headers={"apikey": key},
            params={"redirect_to": f"{web_origin(settings)}/sign-in/recover"},
            json={"email": body.email, "code_challenge": challenge, "code_challenge_method": "s256"},
            timeout=10,
        )
        if result.status_code not in {400, 404, 422}:
            result.raise_for_status()
    except httpx.HTTPError as error:
        raise APIError(503, "password_recovery_unavailable", "暂时无法发送恢复邮件，请稍后重试。") from error
    response = Response(status_code=204, headers={"Cache-Control": "no-store"})
    response.set_cookie(
        "ldt_password_recovery", verifier, max_age=30 * 60, httponly=True,
        secure=web_origin(settings).startswith("https:"), samesite="lax",
        path="/api/v1/auth/password",
    )
    return response


@router.post("/auth/password/update", status_code=204)
def change_recovered_password(
    body: PasswordChange, request: Request, settings: Settings = Depends(get_settings),
) -> Response:
    require_web_origin(request, settings)
    verifier = request.cookies.get("ldt_password_recovery")
    if not verifier or not re.fullmatch(r"[A-Za-z0-9_-]{43,100}", verifier):
        raise APIError(400, "recovery_session_expired", "请在请求恢复邮件的同一浏览器重新打开链接。")
    base, key = _password_api(settings)
    password = body.password.get_secret_value()
    if not 8 <= len(password) <= 1024:
        raise APIError(422, "password_policy", "新密码须至少包含 8 个字符。")
    try:
        result = httpx.post(
            f"{base}/token", headers={"apikey": key}, params={"grant_type": "pkce"},
            json={"auth_code": body.code, "code_verifier": verifier}, timeout=10,
        )
        if result.status_code in {400, 401, 403}:
            raise APIError(400, "recovery_code_invalid", "恢复链接已失效，请重新发送。")
        result.raise_for_status()
        token = result.json()["access_token"]
        changed = httpx.put(f"{base}/user", headers={"apikey": key, "Authorization": f"Bearer {token}"},
                            json={"password": password}, timeout=10)
        if changed.status_code in {400, 422}:
            raise APIError(422, "password_policy", "新密码未通过检查，请重新发送恢复邮件后再试。")
        changed.raise_for_status()
    except (httpx.HTTPError, KeyError, TypeError, ValueError) as error:
        raise APIError(503, "password_recovery_unavailable", "暂时无法更新密码，请重试。") from error
    response = Response(status_code=204, headers={"Cache-Control": "no-store"})
    response.delete_cookie("ldt_password_recovery", path="/api/v1/auth/password")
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
        raise APIError(503, "feishu_disabled", "飞书连接尚未配置。")
    return hmac.digest(secret.encode(), b"living-deal-twin-web-oauth", "sha256")


def _feishu_web_origin(request: Request, settings: Settings) -> str:
    primary = web_origin(settings)
    # The web proxy sets this from its own request URL. Only configured origins
    # can receive an authorization code, even on direct requests to the API.
    origin = request.headers.get("x-workspace-web-origin", primary)
    if origin != primary and (
        not primary.startswith("https:") or origin not in settings.web_additional_origins
    ):
        raise APIError(403, "origin_rejected", "Open this action from the workspace")
    return origin


@router.get("/auth/feishu/start", response_class=RedirectResponse, status_code=303)
def feishu_start(
    request: Request,
    return_to: str = "/",
    connect_workspace: bool = False,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Response:
    from app.services.feishu_deal_links import configured

    require_web_origin(request, settings, navigation=True)
    if not connect_workspace:
        raise APIError(404, "not_found", "请登录后从工作区连接飞书。")
    context = read_browser_session_context(db, request, settings)
    if context.membership.role != "owner":
        raise APIError(403, "owner_required", "只有工作区所有者可以连接飞书。")
    if not configured(settings, context.membership.workspace_id):
        raise APIError(409, "feishu_not_configured", "此工作区尚未配置飞书团队群。")
    origin = _feishu_web_origin(request, settings)
    state = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(48)
    key = _oauth_key(settings)
    cookie = jwt.encode(
        {
            "state": state,
            "verifier": verifier,
            "origin": origin,
            "return_to": _return_path(return_to),
            "connect_session": context.session.token_digest,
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
            "prompt": "consent",
            **({"target_tenant": settings.feishu_tenant_key} if settings.feishu_tenant_key else {}),
            "state": state,
            "code_challenge": challenge.rstrip(b"=").decode(),
            "code_challenge_method": "S256",
        }
    )
    url = f"https://accounts.feishu.cn/open-apis/authen/v1/authorize?{query}"
    headers = {"Cache-Control": "no-store"}
    response = (
        JSONResponse({"authorization_url": url}, headers=headers)
        if request.headers.get("accept") == "application/json"
        else RedirectResponse(url, status_code=303, headers=headers)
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


def _feishu_open_id(code: str, verifier: str, origin: str, settings: Settings) -> str:
    try:
        with open_feishu_http() as client:
            token_response = client.post(
                "/open-apis/authen/v2/oauth/token",
                json={
                    "grant_type": "authorization_code",
                    "client_id": settings.feishu_app_id,
                    "client_secret": secret_value(settings.feishu_app_secret),
                    "code": code,
                    "redirect_uri": origin + CALLBACK,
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
            401, "feishu_authorization_failed", "无法验证飞书授权，请重新连接。"
        ) from exc


@router.get("/auth/feishu/callback", response_class=RedirectResponse, status_code=303)
def feishu_callback(
    request: Request,
    state: str = "",
    code: str = "",
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> RedirectResponse:
    from app.services.feishu_deal_links import configured

    origin = _feishu_web_origin(request, settings)
    try:
        oauth = jwt.decode(
            request.cookies.get(STATE_COOKIE, ""),
            _oauth_key(settings),
            algorithms=["HS256"],
            options={"require": ["state", "verifier", "exp", "return_to", "connect_session"]},
        )
        if (
            not code
            or not hmac.compare_digest(state.encode(), oauth["state"].encode())
            or oauth.get("origin", web_origin(settings)) != origin
            or not isinstance(oauth["connect_session"], str)
        ):
            raise ValueError
    except (jwt.PyJWTError, ValueError, TypeError, AttributeError) as exc:
        raise APIError(401, "invalid_oauth_state", "请回到工作区重新连接飞书。") from exc
    context = read_browser_session_context(db, request, settings)
    if not hmac.compare_digest(context.session.token_digest, oauth["connect_session"]):
        raise APIError(403, "feishu_connection_identity_mismatch", "请从原浏览器会话重新连接。")
    user_id = settings.feishu_user_bindings.get(
        _feishu_open_id(code, oauth["verifier"], origin, settings)
    )
    membership = db.get(Membership, (settings.feishu_workspace_id, user_id)) if user_id else None
    if membership is None:
        raise APIError(
            403, "workspace_access_required", "This Feishu account has no workspace access"
        )
    if (
        context.membership.workspace_id != membership.workspace_id
        or context.membership.user_id != membership.user_id
        or membership.role != "owner"
    ):
        raise APIError(403, "feishu_connection_identity_mismatch", "请使用当前工作区所有者的飞书账号授权。")
    if not configured(settings, membership.workspace_id):
        raise APIError(409, "feishu_not_configured", "此工作区尚未配置飞书团队群。")
    workspace = db.get(Workspace, membership.workspace_id, with_for_update=True)
    workspace.setup = {**(workspace.setup or {}), "feishu_connection_enabled": True}
    db.commit()
    response = RedirectResponse(
        _return_path(oauth["return_to"]), status_code=303, headers={"Cache-Control": "no-store"},
    )
    response.delete_cookie(
        STATE_COOKIE, path=CALLBACK, httponly=True, secure=origin.startswith("https:"), samesite="lax",
    )
    return response
