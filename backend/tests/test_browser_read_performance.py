from __future__ import annotations

import hashlib
from collections.abc import Generator
from contextlib import contextmanager
from datetime import timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import get_current_identity
from app.browser_auth import COOKIE
from app.config import Settings, get_settings
from app.db.base import Base
from app.db.models import Company, Membership, User, Workspace, utc_now
from app.db.session import get_db
from app.db.workflows import BrowserSession
from app.main import create_app

WORKSPACE_ID = UUID("10000000-0000-4000-8000-000000000001")
USER_ID = UUID("10000000-0000-4000-8000-000000000002")
TOKEN = "t" * 43
CSRF = "csrf-token"


@contextmanager
def count_selects(engine: Engine) -> Generator[list[str]]:
    statements: list[str] = []

    def before_execute(
        _connection: Any,
        _cursor: Any,
        statement: str,
        _parameters: Any,
        _context: Any,
        _executemany: bool,
    ) -> None:
        if statement.lstrip().upper().startswith("SELECT"):
            statements.append(statement)

    event.listen(engine, "before_cursor_execute", before_execute)
    try:
        yield statements
    finally:
        event.remove(engine, "before_cursor_execute", before_execute)


@pytest.fixture
def browser_context() -> Generator[dict[str, Any]]:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    settings = Settings(
        app_env="test",
        local_fixture_access=True,
        web_base_url="http://testserver",
    )
    with factory.begin() as db:
        db.add_all(
            [
                Workspace(id=WORKSPACE_ID, name="Test workspace"),
                User(id=USER_ID, auth_subject="test-subject", display_name="Test user"),
                Membership(workspace_id=WORKSPACE_ID, user_id=USER_ID, role="owner"),
                Company(
                    id=uuid4(),
                    workspace_id=WORKSPACE_ID,
                    legal_name="Test company",
                    is_our_company=True,
                ),
                BrowserSession(
                    token_digest=hashlib.sha256(TOKEN.encode()).hexdigest(),
                    workspace_id=WORKSPACE_ID,
                    user_id=USER_ID,
                    csrf_token=CSRF,
                    expires_at=utc_now() + timedelta(hours=1),
                ),
            ]
        )

    app = create_app()

    def override_db() -> Generator[Session]:
        with factory() as db:
            yield db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_settings] = lambda: settings
    try:
        yield {
            "app": app,
            "engine": engine,
            "factory": factory,
            "settings": settings,
        }
    finally:
        app.dependency_overrides.clear()
        engine.dispose()


def _request_for_token(token: str = TOKEN) -> Request:
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/api/v1/deals",
            "headers": [(b"cookie", f"{COOKIE}={token}".encode())],
            "query_string": b"",
            "scheme": "http",
            "server": ("testserver", 80),
            "client": ("testclient", 50000),
        }
    )


def _session_digest() -> str:
    return hashlib.sha256(TOKEN.encode()).hexdigest()


def test_browser_identity_uses_one_joined_lookup(browser_context: dict[str, Any]) -> None:
    with browser_context["factory"]() as db, count_selects(browser_context["engine"]) as selects:
        identity = get_current_identity(
            _request_for_token(),
            db,
            x_demo_user=None,
            x_workspace_id=None,
            authorization=None,
            settings=browser_context["settings"],
        )

    assert identity.user_id == USER_ID
    assert identity.workspace_id == WORKSPACE_ID
    assert identity.role == "owner"
    assert identity.auth_subject == "test-subject"
    assert len(selects) == 1


def test_session_endpoint_keeps_regular_session_with_two_selects(
    browser_context: dict[str, Any],
) -> None:
    with count_selects(browser_context["engine"]) as selects:
        with TestClient(browser_context["app"]) as client:
            response = client.get("/api/v1/session", cookies={COOKIE: TOKEN})

    assert response.status_code == 200
    assert response.json()["user"]["id"] == str(USER_ID)
    assert response.json()["workspace"]["id"] == str(WORKSPACE_ID)
    assert response.json()["workspace"]["primary_company_id"]
    assert len(selects) == 2


def test_existing_mascot_slot_reads_only_its_settings_entry(
    browser_context: dict[str, Any],
) -> None:
    from app.services.conversations import mascot_slots

    deal_id = uuid4()
    with browser_context["factory"]() as db:
        workspace = db.get(Workspace, WORKSPACE_ID)
        assert workspace is not None
        workspace.setup = {
            "demo_baseline": {"snapshot": "large" * 10_000},
            "deal_mascots": {"slots": {str(deal_id): 1}, "next_slot": 2},
        }
        db.commit()
        workspace.read_settings = {
            "deal_mascots": {"slots": {str(deal_id): 3}, "next_slot": 4},
        }
        db.commit()
    with browser_context["factory"]() as db, count_selects(browser_context["engine"]) as selects:
        assert mascot_slots(db, WORKSPACE_ID, [deal_id]) == {str(deal_id): 3}
    assert len(selects) == 1
    statement = selects[0].lower()
    assert "json_extract" in statement
    assert "coalesce(workspaces.read_settings, workspaces.setup)" in statement
    assert "workspaces.test_slots" not in selects[0].lower()


def test_head_session_uses_one_auth_select_without_workspace_payload(
    browser_context: dict[str, Any],
) -> None:
    with count_selects(browser_context["engine"]) as selects:
        with TestClient(browser_context["app"]) as client:
            response = client.head("/api/v1/session", cookies={COOKIE: TOKEN})

    assert response.status_code == 200
    assert response.content == b""
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-session-status"] == "valid"
    assert len(selects) == 1
    statement = selects[0].lower()
    assert "from browser_sessions" in statement
    assert "join memberships" in statement
    assert "outer join users" in statement
    assert "from workspaces" not in statement
    assert "join workspaces" not in statement
    assert "setup" not in statement
    assert "capabilities" not in response.text


@pytest.mark.parametrize("invalid_state", ["expired", "revoked", "missing_user"])
def test_head_session_rejects_invalid_browser_context(
    browser_context: dict[str, Any], invalid_state: str,
) -> None:
    with browser_context["factory"].begin() as db:
        if invalid_state == "expired":
            session = db.get(BrowserSession, _session_digest())
            assert session is not None
            session.expires_at = utc_now() - timedelta(seconds=1)
        elif invalid_state == "revoked":
            session = db.get(BrowserSession, _session_digest())
            assert session is not None
            db.delete(session)
        else:
            user = db.get(User, USER_ID)
            assert user is not None
            db.delete(user)

    with count_selects(browser_context["engine"]) as selects:
        with TestClient(browser_context["app"]) as client:
            response = client.head("/api/v1/session", cookies={COOKIE: TOKEN})

    assert response.status_code == 401
    assert len(selects) == 1


@pytest.mark.parametrize(
    ("role", "baseline", "investigation", "expected"),
    [
        ("owner", {"snapshot": "large"}, {"mode": "fixed"}, {"demo_reset", "evidence_investigation"}),
        ("owner", {}, {"mode": "unknown"}, set()),
        ("owner", False, None, set()),
        ("editor", {"snapshot": "large"}, {"mode": "zhida"}, {"evidence_investigation"}),
        ("viewer", {"snapshot": "large"}, {"mode": "fixed"}, {"evidence_investigation"}),
        ("owner", None, "fixed", set()),
    ],
)
def test_session_reads_flags_without_fetching_workspace_snapshots(
    browser_context: dict[str, Any], role, baseline, investigation, expected,
) -> None:
    with browser_context["factory"].begin() as db:
        workspace = db.get(Workspace, WORKSPACE_ID)
        workspace.setup = {
            "demo_baseline": baseline,
            "evidence_investigation": investigation,
            "unrelated_document_records": "private-document-payload" * 100_000,
        }
        db.get(Membership, (WORKSPACE_ID, USER_ID)).role = role

    columns: list[str] = []

    def record_columns(_connection, cursor, _statement, _parameters, _context, _executemany):
        if cursor.description:
            columns.extend(column[0] for column in cursor.description)

    event.listen(browser_context["engine"], "after_cursor_execute", record_columns)
    try:
        with TestClient(browser_context["app"]) as client:
            response = client.get("/api/v1/session", cookies={COOKIE: TOKEN})
    finally:
        event.remove(browser_context["engine"], "after_cursor_execute", record_columns)

    assert response.status_code == 200
    assert set(response.json()["capabilities"]) & {"demo_reset", "evidence_investigation"} == expected
    assert "setup" not in columns
    assert "test_slots" not in columns
    assert "unrelated_document_records" not in response.text


@pytest.mark.parametrize(
    ("role", "read_settings", "expected"),
    [
        ("owner", {"demo_baseline": True, "evidence_investigation": {"mode": "fixed"}},
         {"demo_reset", "evidence_investigation"}),
        ("owner", {"demo_baseline": False, "evidence_investigation": {"mode": "zhida"}},
         {"evidence_investigation"}),
        ("owner", {}, set()),
        ("owner", {"demo_baseline": None, "evidence_investigation": {"mode": None}}, set()),
        ("editor", {"demo_baseline": True, "evidence_investigation": {"mode": "fixed"}},
         {"evidence_investigation"}),
        ("viewer", {"demo_baseline": True, "evidence_investigation": {"mode": "zhida"}},
         {"evidence_investigation"}),
    ],
)
def test_session_prefers_compact_flags_and_preserves_capability_parity(
    browser_context: dict[str, Any], role, read_settings, expected,
) -> None:
    with browser_context["factory"]() as db:
        workspace = db.get(Workspace, WORKSPACE_ID)
        assert workspace is not None
        workspace.setup = {
            "demo_baseline": {"snapshot": "large" * 10_000},
            "evidence_investigation": {"mode": "fixed"},
            "unrelated_document_records": "private-document-payload" * 100_000,
        }
        db.commit()
        workspace.read_settings = read_settings
        db.get(Membership, (WORKSPACE_ID, USER_ID)).role = role
        db.commit()

    with count_selects(browser_context["engine"]) as selects:
        with TestClient(browser_context["app"]) as client:
            response = client.get("/api/v1/session", cookies={COOKIE: TOKEN})

    assert response.status_code == 200
    assert (
        set(response.json()["capabilities"]) & {"demo_reset", "evidence_investigation"}
        == expected
    )
    workspace_query = next(query for query in selects if "from workspaces" in query.lower())
    assert "coalesce(workspaces.read_settings, workspaces.setup)" in workspace_query.lower()
    assert "unrelated_document_records" not in response.text


def test_expired_session_is_rejected_with_one_select(browser_context: dict[str, Any]) -> None:
    with browser_context["factory"].begin() as db:
        session = db.get(BrowserSession, _session_digest())
        assert session is not None
        session.expires_at = utc_now() - timedelta(seconds=1)

    with count_selects(browser_context["engine"]) as selects:
        with TestClient(browser_context["app"]) as client:
            response = client.get("/api/v1/session", cookies={COOKIE: TOKEN})

    assert response.status_code == 401
    assert len(selects) == 1


def test_revoked_session_is_rejected_with_one_select(browser_context: dict[str, Any]) -> None:
    with browser_context["factory"].begin() as db:
        session = db.get(BrowserSession, _session_digest())
        assert session is not None
        db.delete(session)

    with count_selects(browser_context["engine"]) as selects:
        with TestClient(browser_context["app"]) as client:
            response = client.get("/api/v1/session", cookies={COOKIE: TOKEN})

    assert response.status_code == 401
    assert len(selects) == 1


def test_removed_membership_is_rejected_with_one_select(browser_context: dict[str, Any]) -> None:
    with browser_context["factory"].begin() as db:
        membership = db.get(Membership, (WORKSPACE_ID, USER_ID))
        assert membership is not None
        db.delete(membership)

    with count_selects(browser_context["engine"]) as selects:
        with TestClient(browser_context["app"]) as client:
            response = client.get("/api/v1/session", cookies={COOKIE: TOKEN})

    assert response.status_code == 401
    assert len(selects) == 1


def test_missing_user_is_rejected_with_one_select(browser_context: dict[str, Any]) -> None:
    with browser_context["factory"].begin() as db:
        user = db.get(User, USER_ID)
        assert user is not None
        db.delete(user)

    with count_selects(browser_context["engine"]) as selects:
        with TestClient(browser_context["app"]) as client:
            response = client.get("/api/v1/session", cookies={COOKIE: TOKEN})

    assert response.status_code == 401
    assert len(selects) == 1


def test_csrf_mismatch_is_rejected_after_one_auth_select(
    browser_context: dict[str, Any],
) -> None:
    with count_selects(browser_context["engine"]) as selects:
        with TestClient(browser_context["app"]) as client:
            response = client.delete(
                "/api/v1/session",
                cookies={COOKIE: TOKEN},
                headers={"Origin": "http://testserver", "X-CSRF-Token": "wrong"},
            )

    assert response.status_code == 403
    assert len(selects) == 1
