from uuid import uuid4

import httpx
import jwt
import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.auth import identity_for_subject, membership_for_subject, verify_supabase_session
from app.config import Settings
from app.db.models import Membership, User, UserAuthIdentity, Workspace
from app.errors import APIError


def _auth_engine():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    for model in (Workspace, User, UserAuthIdentity, Membership):
        model.__table__.create(engine)
    return engine


def test_identity_for_subject_resolves_direct_user_membership():
    engine = _auth_engine()
    subject, user_id, workspace_id = str(uuid4()), uuid4(), uuid4()
    with Session(engine) as db:
        db.add_all(
            [
                Workspace(id=workspace_id, name="Direct"),
                User(id=user_id, auth_subject=subject),
            ]
        )
        db.flush()
        db.add(Membership(workspace_id=workspace_id, user_id=user_id, role="editor"))
        db.commit()

        identity = identity_for_subject(db, subject, None)

    assert (identity.user_id, identity.workspace_id, identity.role, identity.auth_subject) == (
        user_id,
        workspace_id,
        "editor",
        subject,
    )


def test_identity_for_subject_resolves_linked_auth_identity():
    engine = _auth_engine()
    subject, user_id, workspace_id = str(uuid4()), uuid4(), uuid4()
    with Session(engine) as db:
        db.add_all(
            [
                Workspace(id=workspace_id, name="Linked"),
                User(id=user_id, auth_subject=str(uuid4())),
                UserAuthIdentity(subject=subject, user_id=user_id),
            ]
        )
        db.flush()
        db.add(Membership(workspace_id=workspace_id, user_id=user_id, role="viewer"))
        db.commit()

        identity = identity_for_subject(db, subject, None)

    assert (identity.user_id, identity.workspace_id, identity.role, identity.auth_subject) == (
        user_id,
        workspace_id,
        "viewer",
        subject,
    )


def test_identity_for_subject_prefers_direct_auth_subject_over_linked_identity():
    engine = _auth_engine()
    subject = str(uuid4())
    direct_user_id, linked_user_id = uuid4(), uuid4()
    direct_workspace_id, linked_workspace_id = uuid4(), uuid4()
    with Session(engine) as db:
        db.add_all(
            [
                Workspace(id=direct_workspace_id, name="Direct"),
                Workspace(id=linked_workspace_id, name="Linked"),
                User(id=direct_user_id, auth_subject=subject),
                User(id=linked_user_id, auth_subject=str(uuid4())),
                UserAuthIdentity(subject=subject, user_id=linked_user_id),
            ]
        )
        db.flush()
        db.add_all(
            [
                Membership(workspace_id=direct_workspace_id, user_id=direct_user_id, role="owner"),
                Membership(workspace_id=linked_workspace_id, user_id=linked_user_id, role="viewer"),
            ]
        )
        db.commit()

        identity = identity_for_subject(db, subject, None)

    assert (identity.user_id, identity.workspace_id, identity.role) == (
        direct_user_id,
        direct_workspace_id,
        "owner",
    )


def test_identity_for_subject_does_not_fallback_when_direct_user_has_no_membership():
    engine = _auth_engine()
    subject, direct_user_id, linked_user_id, workspace_id = (
        str(uuid4()),
        uuid4(),
        uuid4(),
        uuid4(),
    )
    with Session(engine) as db:
        db.add_all(
            [
                Workspace(id=workspace_id, name="Linked only"),
                User(id=direct_user_id, auth_subject=subject),
                User(id=linked_user_id, auth_subject=str(uuid4())),
                UserAuthIdentity(subject=subject, user_id=linked_user_id),
            ]
        )
        db.flush()
        db.add(Membership(workspace_id=workspace_id, user_id=linked_user_id, role="viewer"))
        db.commit()

        with pytest.raises(APIError) as error:
            identity_for_subject(db, subject, None)

    assert (error.value.status_code, error.value.code) == (403, "workspace_access_required")


def test_identity_for_subject_rejects_unknown_subject():
    engine = _auth_engine()
    with Session(engine) as db, pytest.raises(APIError) as error:
        identity_for_subject(db, str(uuid4()), None)

    assert (error.value.status_code, error.value.code) == (403, "workspace_access_required")


def test_identity_for_subject_requires_requested_workspace_when_ambiguous():
    engine = _auth_engine()
    subject, user_id = str(uuid4()), uuid4()
    first_workspace_id, second_workspace_id = uuid4(), uuid4()
    with Session(engine) as db:
        db.add_all(
            [
                Workspace(id=first_workspace_id, name="First"),
                Workspace(id=second_workspace_id, name="Second"),
                User(id=user_id, auth_subject=subject),
            ]
        )
        db.flush()
        db.add_all(
            [
                Membership(workspace_id=first_workspace_id, user_id=user_id, role="editor"),
                Membership(workspace_id=second_workspace_id, user_id=user_id, role="viewer"),
            ]
        )
        db.commit()

        with pytest.raises(APIError) as error:
            identity_for_subject(db, subject, None)
        selected = identity_for_subject(db, subject, second_workspace_id)

    assert (error.value.status_code, error.value.code) == (409, "workspace_selection_required")
    assert (selected.workspace_id, selected.role) == (second_workspace_id, "viewer")


def test_membership_for_subject_uses_one_sql_lookup():
    engine = _auth_engine()
    subject, user_id, workspace_id = str(uuid4()), uuid4(), uuid4()
    with Session(engine) as db:
        db.add_all(
            [
                Workspace(id=workspace_id, name="Counted"),
                User(id=user_id, auth_subject=subject),
            ]
        )
        db.flush()
        db.add(Membership(workspace_id=workspace_id, user_id=user_id, role="editor"))
        db.commit()

    statements = []

    def capture(_conn, _cursor, statement, _parameters, _context, _executemany):
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", capture)
    try:
        with Session(engine) as db:
            membership = membership_for_subject(db, subject, None)
    finally:
        event.remove(engine, "before_cursor_execute", capture)

    assert membership.user_id == user_id
    assert len(statements) == 1
    assert "user_auth_identities" in statements[0]


def test_supabase_token_is_verified_by_its_own_project(monkeypatch) -> None:
    subject = str(uuid4())
    project = "https://example.supabase.co"
    settings = Settings(supabase_url=project, supabase_publishable_key="test-publishable")
    token = jwt.encode(
        {
            "iss": f"{project}/auth/v1",
            "sub": subject,
            "aud": "authenticated",
            "role": "authenticated",
        },
        "s" * 32,
    )
    seen = []

    def user_request(url, **kwargs):
        seen.append(url)
        assert kwargs["headers"]["Authorization"] == f"Bearer {token}"
        return httpx.Response(200, json={"id": subject}, request=httpx.Request("GET", url))

    monkeypatch.setattr("app.auth.httpx.get", user_request)
    assert verify_supabase_session(f"Bearer {token}", settings) == subject
    assert seen == [f"{project}/auth/v1/user"]

    def rejected(url, **kwargs):
        return httpx.Response(401, request=httpx.Request("GET", url))

    monkeypatch.setattr("app.auth.httpx.get", rejected)
    with pytest.raises(APIError) as error:
        verify_supabase_session(f"Bearer {token}", settings)
    assert error.value.status_code == 401
