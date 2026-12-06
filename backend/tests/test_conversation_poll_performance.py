from __future__ import annotations

import re
import socket
from datetime import timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.auth import Identity, get_current_identity
from app.config import Settings, get_settings
from app.db.conversations import Conversation, ConversationMessage
from app.db.models import Deal, Finding, User, Workspace, utc_now
from app.db.session import get_db
from app.main import create_app
from app.services.conversations import mascot_slots
from tests.test_delivery_read_performance import SYNTHETIC_DEAL_ID, _database, count_selects


@pytest.fixture
def polling_app(monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError("External networking is forbidden in latency tests")

    monkeypatch.setattr(socket.socket, "connect", forbidden)
    engine, factory = _database()
    thread = uuid4()
    with factory() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        user = db.get(User, deal.created_by)
        actor = Identity(user.id, deal.workspace_id, "owner", user.auth_subject)
        db.add(Conversation(id=thread, workspace_id=deal.workspace_id, deal_id=deal.id))
        db.flush()
        db.add(
            ConversationMessage(
                conversation_id=thread,
                request_key="poll-test",
                role="assistant",
                content="Saved status",
                details={
                    "sections": [
                        {"label": "已核对", "text": ""},
                        {"label": "待处理", "text": "• 出口合规"},
                    ]
                },
            )
        )
        db.commit()
        mascot_slots(db, actor.workspace_id, [deal.id])

    app = create_app()

    def database():
        with factory() as db:
            yield db

    app.dependency_overrides[get_db] = database
    app.dependency_overrides[get_current_identity] = lambda: actor
    app.dependency_overrides[get_settings] = lambda: Settings(
        app_env="test", vercel_env="production"
    )
    with TestClient(app) as client:
        yield client, engine, factory, actor, thread, app
    engine.dispose()


def test_unchanged_poll_skips_checklist_and_returns_revision(polling_app, monkeypatch):
    client, engine, factory, actor, thread, app = polling_app
    path = f"/api/v1/chat/conversations/{thread}"
    first = client.get(path)
    assert first.status_code == 200
    etag = first.headers["ETag"]
    assert first.headers["X-Deal-Revision"] == "1"

    def forbidden(*args, **kwargs):
        raise AssertionError("Unchanged polling must not rebuild the feed")

    monkeypatch.setattr("app.api.conversations.feed", forbidden)
    with count_selects(engine) as statements:
        unchanged = client.get(path, headers={"If-None-Match": etag})
    assert unchanged.status_code == 304
    assert unchanged.content == b""
    assert unchanged.headers["X-Deal-Revision"] == "1"
    assert len(statements) == 3  # Scoped conversation, deal access, combined state markers.
    assert all("workspaces.setup" not in query for query in statements)


def test_new_message_without_deal_revision_and_business_changes_refresh_feed(polling_app):
    client, engine, factory, actor, thread, app = polling_app
    path = f"/api/v1/chat/conversations/{thread}"
    first = client.get(path)
    with factory.begin() as db:
        db.add(
            ConversationMessage(
                conversation_id=thread,
                request_key="new-feishu-turn",
                role="assistant",
                channel="feishu",
                content="New incoming message",
                details={},
            )
        )
    changed = client.get(path, headers={"If-None-Match": first.headers["ETag"]})
    assert changed.status_code == 200
    assert changed.headers["X-Deal-Revision"] == first.headers["X-Deal-Revision"]
    assert changed.json()["items"][-1]["content"] == "New incoming message"
    with factory.begin() as db:
        db.get(Deal, SYNTHETIC_DEAL_ID).revision += 1
    revised = client.get(path, headers={"If-None-Match": changed.headers["ETag"]})
    assert revised.status_code == 200
    assert revised.headers["X-Deal-Revision"] == "2"


def test_conditional_poll_still_resumes_due_job(polling_app, monkeypatch):
    client, engine, factory, actor, thread, app = polling_app
    path = f"/api/v1/chat/conversations/{thread}"
    with factory.begin() as db:
        job = ConversationMessage(
            conversation_id=thread,
            request_key="retry",
            role="user",
            content="Pending question",
            pending_at=utc_now() + timedelta(minutes=1),
            details={},
        )
        db.add(job)
        db.flush()
        position = job.position
    first = client.get(path)
    with factory.begin() as db:
        db.get(ConversationMessage, position).pending_at = utc_now() - timedelta(seconds=1)
    resumed = []

    def resume(settings, pending):
        resumed.append(pending)
        with factory.begin() as db:
            db.get(ConversationMessage, pending).pending_at = None

    monkeypatch.setattr("app.services.conversation_worker.process_submitted_message", resume)
    response = client.get(path, headers={"If-None-Match": first.headers["ETag"]})
    assert response.status_code == 304
    assert resumed == [position]
    assert client.get(path, headers={"If-None-Match": first.headers["ETag"]}).status_code == 200


def test_expired_finding_refreshes_without_revision_change(polling_app, monkeypatch):
    client, engine, factory, actor, thread, app = polling_app
    path = f"/api/v1/chat/conversations/{thread}"
    now = utc_now()
    with factory.begin() as db:
        finding = db.scalars(
            select(Finding).where(
                Finding.deal_id == SYNTHETIC_DEAL_ID,
                Finding.is_current.is_(True),
            )
        ).first()
        finding.valid_until = now + timedelta(seconds=1)
    monkeypatch.setattr("app.api.conversations.utc_now", lambda: now)
    first = client.get(path)
    monkeypatch.setattr("app.api.conversations.utc_now", lambda: now + timedelta(seconds=2))
    expired = client.get(path, headers={"If-None-Match": first.headers["ETag"]})
    assert expired.status_code == 200


def test_conditional_poll_preserves_access_checks_and_pagination(polling_app):
    client, engine, factory, actor, thread, app = polling_app
    path = f"/api/v1/chat/conversations/{thread}"
    first = client.get(path)
    position = first.json()["items"][0]["position"]
    assert (
        client.get(
            path, params={"before": position}, headers={"If-None-Match": first.headers["ETag"]}
        ).status_code
        == 200
    )
    app.dependency_overrides[get_current_identity] = lambda: Identity(
        actor.user_id, uuid4(), "owner", actor.auth_subject
    )
    assert client.get(path, headers={"If-None-Match": first.headers["ETag"]}).status_code == 404


def test_connection_flag_projects_only_the_flag_and_preserves_null_default(
    polling_app, monkeypatch
):
    from app.api.conversations import connection_state

    client, engine, factory, actor, thread, app = polling_app
    monkeypatch.setattr("app.services.feishu_deal_links.configured", lambda *_: True)
    for setup, expected in (
        ({}, True),
        ({"feishu_connection_enabled": None}, False),
        ({"feishu_connection_enabled": False}, False),
        ({"feishu_connection_enabled": True}, True),
    ):
        with factory.begin() as db:
            db.get(Workspace, actor.workspace_id).setup = {**setup, "large_baseline": "x" * 100_000}
        with factory() as db, count_selects(engine) as statements:
            result = connection_state(db, Settings(app_env="test"), actor)
        assert result.connected is expected
        assert len(statements) == 1
        assert not re.search(r"(?:SELECT |, )workspaces\.setup(?:,| AS| \nFROM)", statements[0])


def test_connection_flag_prefers_compact_read_settings_and_preserves_missing_vs_null(
    polling_app, monkeypatch
):
    from app.api.conversations import connection_state

    client, engine, factory, actor, thread, app = polling_app
    monkeypatch.setattr("app.services.feishu_deal_links.configured", lambda *_: True)
    for read_settings, expected in (
        ({}, True),
        ({"feishu_connection_enabled": None}, False),
        ({"feishu_connection_enabled": False}, False),
        ({"feishu_connection_enabled": True}, True),
    ):
        with factory() as db:
            workspace = db.get(Workspace, actor.workspace_id)
            assert workspace is not None
            workspace.setup = {
                "feishu_connection_enabled": True,
                "large_baseline": "x" * 100_000,
            }
            db.commit()
            workspace.read_settings = read_settings
            db.commit()
        with factory() as db, count_selects(engine) as statements:
            result = connection_state(db, Settings(app_env="test"), actor)
        assert result.connected is expected
        assert len(statements) == 1
        statement = statements[0].lower()
        assert "coalesce(workspaces.read_settings, workspaces.setup)" in statement
        assert "large_baseline" not in statement
