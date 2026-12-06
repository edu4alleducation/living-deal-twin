from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import create_engine, event, select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import Identity
from app.db.base import Base
from app.db.conversations import Conversation
from app.db.models import Company, Deal, User, Workspace
from app.errors import APIError
from app.services import conversations

WORKSPACE = UUID(int=1)
OTHER_WORKSPACE = UUID(int=2)
USER = UUID(int=3)
OTHER_USER = UUID(int=4)
COMPANY = UUID(int=5)
OTHER_COMPANY = UUID(int=6)
DEAL = UUID(int=7)
OTHER_DEAL = UUID(int=8)
HOME = UUID(int=9)
OTHER_HOME = UUID(int=10)
OTHER_DEAL_CHAT = UUID(int=11)
MISSING_WORKSPACE = UUID(int=12)


@contextmanager
def _selects(engine: Engine) -> Iterator[list[str]]:
    statements: list[str] = []

    def capture(
        _connection: Any,
        _cursor: Any,
        statement: str,
        _parameters: Any,
        _context: Any,
        _executemany: bool,
    ) -> None:
        if statement.lstrip().upper().startswith("SELECT"):
            statements.append(statement)

    event.listen(engine, "before_cursor_execute", capture)
    try:
        yield statements
    finally:
        event.remove(engine, "before_cursor_execute", capture)


@pytest.fixture
def conversation_database() -> Iterator[tuple[Engine, sessionmaker[Session]]]:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    with factory.begin() as db:
        db.add_all(
            [
                Workspace(id=WORKSPACE, name="Workspace", setup={"large": "x" * 10_000}),
                Workspace(id=OTHER_WORKSPACE, name="Other workspace"),
                User(id=USER, auth_subject="conversation-user"),
                User(id=OTHER_USER, auth_subject="other-conversation-user"),
                Company(id=COMPANY, workspace_id=WORKSPACE, legal_name="Manufacturer"),
                Company(
                    id=OTHER_COMPANY,
                    workspace_id=OTHER_WORKSPACE,
                    legal_name="Other manufacturer",
                ),
                Deal(
                    id=DEAL,
                    workspace_id=WORKSPACE,
                    manufacturer_company_id=COMPANY,
                    title="Deal",
                    created_by=USER,
                ),
                Deal(
                    id=OTHER_DEAL,
                    workspace_id=OTHER_WORKSPACE,
                    manufacturer_company_id=OTHER_COMPANY,
                    title="Other deal",
                    created_by=OTHER_USER,
                ),
                Conversation(id=HOME, workspace_id=WORKSPACE, owner_id=USER),
                Conversation(id=OTHER_HOME, workspace_id=OTHER_WORKSPACE, owner_id=USER),
                Conversation(
                    id=OTHER_DEAL_CHAT,
                    workspace_id=OTHER_WORKSPACE,
                    deal_id=OTHER_DEAL,
                ),
            ]
        )
    try:
        yield engine, factory
    finally:
        engine.dispose()


def test_existing_conversation_fast_path_preserves_scope_and_mutation_semantics(
    conversation_database: tuple[Engine, sessionmaker[Session]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    engine, factory = conversation_database
    actor = Identity(USER, WORKSPACE, "owner", "conversation-user")
    lock_calls: list[UUID] = []
    real_lock = conversations.lock_workspace

    def record_lock(db: Session, workspace_id: UUID):
        lock_calls.append(workspace_id)
        return real_lock(db, workspace_id)

    monkeypatch.setattr(conversations, "lock_workspace", record_lock)
    with factory() as db:
        commit_called = False

        def fail_commit() -> None:
            nonlocal commit_called
            commit_called = True
            raise AssertionError("opening an existing conversation must not commit")

        monkeypatch.setattr(db, "commit", fail_commit)
        with _selects(engine) as statements:
            row = conversations.open_conversation(db, actor)

        assert row.id == HOME
        assert lock_calls == []
        assert not commit_called
        assert statements
        assert all("workspaces" not in statement.lower() for statement in statements)
        assert all("for update" not in statement.lower() for statement in statements)

        created = conversations.open_conversation(db, actor, DEAL)
        assert created.deal_id == DEAL
        assert lock_calls == [WORKSPACE]

        existing_deal = conversations.open_conversation(db, actor, DEAL)
        assert existing_deal.id == created.id
        assert lock_calls == [WORKSPACE]

        with pytest.raises(APIError) as error:
            conversations.open_conversation(db, actor, OTHER_DEAL)
        assert error.value.status_code == 404
        assert lock_calls == [WORKSPACE, WORKSPACE]

        with pytest.raises(APIError) as error:
            conversations.open_conversation(
                db, Identity(USER, MISSING_WORKSPACE, "owner", "conversation-user")
            )
        assert error.value.status_code == 404
        assert error.value.code == "workspace_not_found"
        assert lock_calls == [WORKSPACE, WORKSPACE, MISSING_WORKSPACE]

        restarted = conversations.open_conversation(db, actor, restart=True)
        assert restarted.id != HOME
        assert db.get(Conversation, HOME).archived_at is not None
        assert restarted.archived_at is None
        assert lock_calls == [WORKSPACE, WORKSPACE, MISSING_WORKSPACE, WORKSPACE]

        active_home = list(
            db.scalars(
                select(Conversation).where(
                    Conversation.workspace_id == WORKSPACE,
                    Conversation.owner_id == USER,
                    Conversation.archived_at.is_(None),
                )
            )
        )
        assert [conversation.id for conversation in active_home] == [restarted.id]
