from __future__ import annotations

import re
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import create_engine, event, null, update
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.db.base import Base
from app.db.models import Workspace
from app.services.compliance_selections import (
    saved_document_links,
    saved_reference_ids,
)

WORKSPACE_ID = UUID("20000000-0000-4000-8000-000000000001")
TWIN_ID = UUID("20000000-0000-4000-8000-000000000002")


@contextmanager
def captured_selects(engine: Engine) -> Iterator[list[str]]:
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


@pytest.fixture()
def workspace_database() -> Iterator[tuple[Engine, sessionmaker[Session]]]:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    sessions = sessionmaker(engine, expire_on_commit=False)
    try:
        with sessions.begin() as db:
            db.add(
                Workspace(
                    id=WORKSPACE_ID,
                    name="Compliance projection workspace",
                    setup={
                        "compliance_reference_ids": ["legacy-reference"],
                        "compliance_document_links": {
                            "legacy-document": [str(TWIN_ID)],
                        },
                    },
                )
            )
        yield engine, sessions
    finally:
        engine.dispose()


def _assert_compact_json_projection(statement: str) -> None:
    upper = statement.upper()
    assert "COALESCE(WORKSPACES.READ_SETTINGS, WORKSPACES.SETUP)" in upper
    select_list = upper.split(" FROM ", 1)[0]
    assert re.search(r"(?:^|,\s*)WORKSPACES\.SETUP(?:\s+AS|\s*,|$)", select_list) is None


def test_saved_compliance_reads_prefer_compact_values_and_keep_type_filters(
    workspace_database: tuple[Engine, sessionmaker[Session]],
) -> None:
    engine, sessions = workspace_database
    with sessions() as db:
        workspace = db.get(Workspace, WORKSPACE_ID)
        assert workspace is not None
        workspace.read_settings = {
            "compliance_reference_ids": ["compact-reference", 7, None, {"bad": "value"}],
            "compliance_document_links": {
                "compact-document": [str(TWIN_ID), str(TWIN_ID), "not-a-uuid", None],
                "malformed-document": "not-a-list",
            },
        }
        db.commit()

        with captured_selects(engine) as statements:
            assert saved_reference_ids(db, WORKSPACE_ID) == {"compact-reference"}
            assert saved_document_links(db, WORKSPACE_ID) == {
                "compact-document": [TWIN_ID],
            }

    assert len(statements) == 2
    for statement in statements:
        _assert_compact_json_projection(statement)


@pytest.mark.parametrize(
    "compact",
    [
        {},
        {
            "compliance_reference_ids": None,
            "compliance_document_links": None,
        },
    ],
)
def test_saved_compliance_reads_do_not_fallback_for_missing_or_null_compact_keys(
    workspace_database: tuple[Engine, sessionmaker[Session]],
    compact: dict[str, object],
) -> None:
    _engine, sessions = workspace_database
    with sessions() as db:
        workspace = db.get(Workspace, WORKSPACE_ID)
        assert workspace is not None
        workspace.read_settings = compact
        db.commit()

        assert saved_reference_ids(db, WORKSPACE_ID) == set()
        assert saved_document_links(db, WORKSPACE_ID) == {}


def test_saved_compliance_reads_fallback_to_setup_when_compact_value_is_absent(
    workspace_database: tuple[Engine, sessionmaker[Session]],
) -> None:
    _engine, sessions = workspace_database
    with sessions() as db:
        workspace = db.get(Workspace, WORKSPACE_ID)
        assert workspace is not None
        db.execute(
            update(Workspace)
            .where(Workspace.id == WORKSPACE_ID)
            .values(read_settings=null())
        )
        db.commit()

        assert saved_reference_ids(db, WORKSPACE_ID) == {"legacy-reference"}
        assert saved_document_links(db, WORKSPACE_ID) == {
            "legacy-document": [TWIN_ID],
        }
