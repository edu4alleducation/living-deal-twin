from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api.web_sessions import router
from app.config import Settings, get_settings
from app.db.models import Membership, User, Workspace
from app.db.session import get_db
from app.db.workflows import BrowserSession


def test_password_sign_in_uses_existing_workspace_membership(monkeypatch):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=__import__("sqlalchemy").pool.StaticPool,
    )
    for model in (Workspace, User, Membership, BrowserSession):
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

    def session():
        with Session(engine) as db:
            yield db

    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_settings] = lambda: Settings(
        web_base_url="https://workspace.example",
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
    client = TestClient(app, base_url="https://workspace.example")
    payload = {"email": "buyer@example.org", "password": "member-pass", "return_to": "/twins"}
    response = client.post(
        "/api/v1/auth/password", json=payload, headers={"Origin": "https://workspace.example"}
    )
    assert response.status_code == 200
    assert response.json() == {"return_to": "/twins"}
    assert "HttpOnly" in response.headers["set-cookie"]
    with Session(engine) as db:
        session_row = db.query(BrowserSession).one()
        assert (session_row.workspace_id, session_row.user_id) == (workspace_id, user_id)
