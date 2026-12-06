from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session

from app.api.web_sessions import router
from app.config import Settings, get_settings
from app.db.models import Membership, User, UserAuthIdentity, Workspace
from app.db.session import get_db
from app.db.workflows import BrowserSession
from app.errors import APIError, api_error_handler


@pytest.mark.parametrize("origin", ["https://workspace.example", "https://custom.example"])
def test_password_sign_in_uses_existing_workspace_membership(monkeypatch, origin):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=__import__("sqlalchemy").pool.StaticPool,
    )
    for model in (Workspace, User, UserAuthIdentity, Membership, BrowserSession):
        model.__table__.create(engine)
    subject = str(uuid4())
    user_id, workspace_id = uuid4(), uuid4()
    with Session(engine) as db:
        db.add(Workspace(id=workspace_id, name="Password flow"))
        db.add(User(id=user_id, auth_subject=subject))
        db.flush()
        db.add(Membership(workspace_id=workspace_id, user_id=user_id, role="editor"))
        db.commit()
    app = FastAPI()
    app.include_router(router)
    app.add_exception_handler(APIError, api_error_handler)

    def session():
        with Session(engine) as db:
            yield db

    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_settings] = lambda: Settings(
        web_base_url="https://workspace.example",
        web_additional_origins=("https://custom.example",),
        supabase_url="https://project.supabase.co",
        supabase_publishable_key="publishable",
    )
    import httpx

    def sign_in(url, **kwargs):
        assert url == "https://project.supabase.co/auth/v1/token"
        assert kwargs["params"] == {"grant_type": "password"}
        return httpx.Response(
            200,
            json={"user": {"id": subject, "email_confirmed_at": "2026-01-01"}},
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(httpx, "post", sign_in)
    client = TestClient(app, base_url=origin)
    payload = {"email": "buyer@example.org", "password": "member-pass", "return_to": "/twins"}
    for headers in (
        {"Origin": "https://untrusted.example", "Sec-Fetch-Site": "same-origin"},
        {"Origin": "https://custom.example", "Sec-Fetch-Site": "cross-site"},
    ):
        rejected = client.post("/api/v1/auth/password", json=payload, headers=headers)
        assert rejected.status_code == 403
        assert rejected.json()["error"]["code"] == "origin_rejected"
    statements = []

    def capture(_conn, _cursor, statement, _parameters, _context, _executemany):
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", capture)
    try:
        response = client.post(
            "/api/v1/auth/password",
            json=payload,
            headers={"Origin": origin, "Sec-Fetch-Site": "same-origin"},
        )
    finally:
        event.remove(engine, "before_cursor_execute", capture)
    assert response.status_code == 200
    assert response.json() == {"return_to": "/twins"}
    assert "HttpOnly" in response.headers["set-cookie"]
    assert sum("from memberships" in statement.lower() for statement in statements) == 1
    with Session(engine) as db:
        session_row = db.query(BrowserSession).one()
        assert (session_row.workspace_id, session_row.user_id) == (workspace_id, user_id)
