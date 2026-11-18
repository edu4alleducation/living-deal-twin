"""Revocable, same-origin sessions for the web workspace."""

from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import timedelta
from urllib.parse import urlsplit

from fastapi import Request, Response
from sqlalchemy import delete
from sqlalchemy.orm import Session

from app.config import Settings
from app.db.models import Membership, utc_now
from app.db.workflows import BrowserSession
from app.errors import APIError

COOKIE = "ldt_session"
SESSION_TTL = timedelta(hours=8)


def web_origin(settings: Settings) -> str:
    site = urlsplit(settings.web_base_url)
    loopback = site.hostname in {"localhost", "127.0.0.1", "::1"}
    allowed = site.scheme == "https" or (
        site.scheme == "http" and (loopback or settings.app_env == "test")
    )
    if not allowed or not site.hostname or site.username or site.password:
        raise APIError(503, "web_origin_required", "Configure the workspace web origin")
    return f"{site.scheme}://{site.netloc}"


def require_web_origin(request: Request, settings: Settings, *, navigation: bool = False) -> None:
    origin = request.headers.get("origin")
    if navigation and origin is None:
        if request.headers.get("sec-fetch-site") in {None, "none", "same-origin"}:
            return
    if origin != web_origin(settings):
        raise APIError(403, "origin_rejected", "Open this action from the workspace")


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def start_browser_session(
    db: Session,
    request: Request,
    response: Response,
    membership: Membership,
    settings: Settings,
) -> None:
    secure = web_origin(settings).startswith("https:")
    now = utc_now()
    db.execute(delete(BrowserSession).where(BrowserSession.expires_at <= now))
    old_token = request.cookies.get(COOKIE)
    if old_token:
        db.execute(delete(BrowserSession).where(BrowserSession.token_digest == _digest(old_token)))
    token = secrets.token_urlsafe(32)
    db.add(
        BrowserSession(
            token_digest=_digest(token),
            workspace_id=membership.workspace_id,
            user_id=membership.user_id,
            csrf_token=secrets.token_urlsafe(32),
            expires_at=now + SESSION_TTL,
        )
    )
    db.commit()
    response.set_cookie(
        COOKIE,
        token,
        max_age=int(SESSION_TTL.total_seconds()),
        httponly=True,
        secure=secure,
        samesite="lax",
    )
    response.headers["Cache-Control"] = "no-store"


def read_browser_session(
    db: Session, request: Request, settings: Settings
) -> tuple[BrowserSession, Membership]:
    token = request.cookies.get(COOKIE)
    session = db.get(BrowserSession, _digest(token)) if token and len(token) == 43 else None
    if session is None or session.expires_at <= utc_now():
        raise APIError(401, "unauthorised", "Authentication required")
    membership = db.get(Membership, (session.workspace_id, session.user_id))
    if membership is None:
        raise APIError(401, "unauthorised", "Authentication required")
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        require_web_origin(request, settings)
        csrf = request.headers.get("x-csrf-token", "")
        if not hmac.compare_digest(csrf.encode(), session.csrf_token.encode()):
            raise APIError(403, "csrf_rejected", "Reload the workspace before retrying")
    return session, membership
