from __future__ import annotations

import importlib.util
from copy import deepcopy
from pathlib import Path
from uuid import uuid4

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import event, inspect, select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.db.base import Base
from app.db.models import Workspace
from app.db.workspace_read_settings import project_read_settings, settings_for_reads
from tests.test_api_postgres import test_database  # noqa: F401


def _engine() -> Engine:
    from sqlalchemy import create_engine

    return create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )


def _load_migration():
    path = Path(__file__).parents[1] / "alembic" / "versions" / "0023_workspace_read_settings.py"
    spec = importlib.util.spec_from_file_location("migration_0023_workspace_read_settings", path)
    assert spec is not None and spec.loader is not None
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    return migration


def test_projection_whitelists_keys_and_excludes_large_baseline() -> None:
    baseline = {"encoded_pdf": "x" * 100_000, "rows": [{"id": "one"}]}
    setup = {
        "profile": {"segment": "industrial"},
        "inspection_working_hours": {"timezone": "Asia/Shanghai"},
        "inspection_unavailable_days": ["2026-12-08"],
        "feishu_connection_enabled": False,
        "deal_mascots": {"slots": {"deal": 2}},
        "reviewed_records": {"record": {"revision": 2}},
        "compliance_reference_ids": {"malformed": ["verbatim"]},
        "compliance_document_links": ["also", "verbatim"],
        "evidence_investigation": {"mode": "zhida", "provider_secret": "hidden"},
        "demo_baseline": baseline,
        "unrelated": {"should_not": "leak"},
    }

    projection = project_read_settings(setup)

    assert projection == {
        "profile": {"segment": "industrial"},
        "inspection_working_hours": {"timezone": "Asia/Shanghai"},
        "inspection_unavailable_days": ["2026-12-08"],
        "feishu_connection_enabled": False,
        "deal_mascots": {"slots": {"deal": 2}},
        "reviewed_records": {"record": {"revision": 2}},
        "compliance_reference_ids": {"malformed": ["verbatim"]},
        "compliance_document_links": ["also", "verbatim"],
        "evidence_investigation": {"mode": "zhida"},
        "demo_baseline": True,
    }
    assert "encoded_pdf" not in projection
    assert "unrelated" not in projection


def test_projection_preserves_explicit_null_and_missing_keys() -> None:
    projection = project_read_settings(
        {
            "profile": None,
            "inspection_working_hours": None,
            "inspection_unavailable_days": None,
            "feishu_connection_enabled": None,
            "deal_mascots": None,
            "reviewed_records": None,
            "compliance_reference_ids": None,
            "compliance_document_links": None,
            "evidence_investigation": None,
            "demo_baseline": {},
        }
    )

    assert projection is not None
    for key in (
        "profile",
        "inspection_working_hours",
        "inspection_unavailable_days",
        "feishu_connection_enabled",
        "deal_mascots",
        "reviewed_records",
        "compliance_reference_ids",
        "compliance_document_links",
        "evidence_investigation",
    ):
        assert key in projection
        assert projection[key] is None
    assert projection["demo_baseline"] is False
    assert "missing_key" not in projection


def test_projection_normalizes_baseline_and_strips_investigation_mode() -> None:
    assert project_read_settings({"demo_baseline": None}) == {"demo_baseline": False}
    assert project_read_settings({"demo_baseline": []}) == {"demo_baseline": False}
    assert project_read_settings({"demo_baseline": {"rows": []}}) == {"demo_baseline": True}
    assert project_read_settings({"evidence_investigation": {"provider": "hidden"}}) == {
        "evidence_investigation": {}
    }


def test_workspace_insert_and_setup_update_keep_projection_in_parity() -> None:
    engine = _engine()
    Base.metadata.create_all(engine)
    setup = {
        "profile": {"name": "Maker"},
        "evidence_investigation": {"mode": "fixed", "secret": "hidden"},
        "demo_baseline": {"rows": [1, 2, 3]},
        "ignored": "value",
    }
    original_setup = deepcopy(setup)
    try:
        with Session(engine) as db:
            workspace = Workspace(id=uuid4(), name="Projection", setup=setup)
            db.add(workspace)
            db.commit()

            assert workspace.setup == original_setup
            assert workspace.read_settings == project_read_settings(original_setup)

            workspace.setup = {
                "profile": None,
                "reviewed_records": {"record": {"revision": 3}},
                "evidence_investigation": {"mode": "zhida", "secret": "new"},
                "demo_baseline": {},
            }
            db.commit()

            assert workspace.read_settings == project_read_settings(workspace.setup)
            assert workspace.setup["evidence_investigation"]["secret"] == "new"
    finally:
        engine.dispose()


def test_unrelated_workspace_update_does_not_write_projection() -> None:
    engine = _engine()
    Base.metadata.create_all(engine)
    statements: list[str] = []

    def capture(
        _connection,
        _cursor,
        statement: str,
        _parameters,
        _context,
        _executemany,
    ) -> None:
        if statement.lstrip().upper().startswith("UPDATE"):
            statements.append(statement)

    event.listen(engine, "before_cursor_execute", capture)
    try:
        with Session(engine) as db:
            workspace = Workspace(
                id=uuid4(),
                name="Before",
                setup={"profile": {"name": "Maker"}, "demo_baseline": {"rows": [1]}},
            )
            db.add(workspace)
            db.commit()
            statements.clear()
            before = workspace.read_settings

            workspace.name = "After"
            db.commit()

            assert workspace.read_settings == before
            assert statements
            assert all("read_settings" not in statement.lower() for statement in statements)
    finally:
        event.remove(engine, "before_cursor_execute", capture)
        engine.dispose()


def test_settings_for_reads_is_a_coalesced_compatibility_expression() -> None:
    expression = settings_for_reads(Workspace)
    compiled = str(expression.compile(dialect=sa.dialects.sqlite.dialect()))
    assert "coalesce(workspaces.read_settings, workspaces.setup)" in compiled.lower()


def test_postgres_setup_update_without_projection_grant(test_database) -> None:
    engine = test_database.engine
    if engine.dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL column privileges")
    workspace_id = uuid4()
    with Session(engine) as db, db.begin():
        if not db.scalar(sa.text(
            "SELECT rolcreaterole OR rolsuper FROM pg_roles WHERE rolname = current_user"
        )):
            pytest.skip("Requires a disposable role")
        db.add(Workspace(id=workspace_id, name="Projection", setup={"profile": {"name": "Before"}}))
    try:
        with Session(engine) as db:
            role = f"workspace_settings_test_{uuid4().hex}"
            db.execute(sa.text(f"CREATE ROLE {role}"))
            db.execute(sa.text(f"GRANT SELECT, UPDATE (setup) ON workspaces TO {role}"))
            db.execute(sa.text(
                f"CREATE POLICY {role} ON workspaces TO {role} USING (id = '{workspace_id}'::uuid)"
            ))
            db.execute(sa.text(f"SET LOCAL ROLE {role}"))
            workspace = db.get(Workspace, workspace_id)
            assert workspace is not None
            before = workspace.read_settings
            workspace.setup = {"profile": {"name": "After"}}
            db.flush()

            assert workspace.read_settings == before
            assert db.scalar(
                select(settings_for_reads(Workspace, dialect_name="postgresql"))
                .where(Workspace.id == workspace_id)
            ) == workspace.setup
    finally:
        with engine.begin() as connection:
            connection.execute(sa.delete(Workspace).where(Workspace.id == workspace_id))


def test_migration_backfills_in_batches_and_drops_only_new_column() -> None:
    engine = _engine()
    metadata = sa.MetaData()
    workspaces = sa.Table(
        "workspaces",
        metadata,
        sa.Column("id", sa.Uuid(as_uuid=True), primary_key=True),
        sa.Column("setup", sa.JSON(), nullable=True),
        sa.Column("name", sa.String(200), nullable=False),
    )
    metadata.create_all(engine)
    rows = [
        {
            "id": uuid4(),
            "name": "Existing",
            "setup": {
                "profile": {"name": "Maker"},
                "compliance_reference_ids": {"malformed": ["verbatim"]},
                "compliance_document_links": ["also", "verbatim"],
                "evidence_investigation": {"mode": "fixed", "secret": "hidden"},
                "demo_baseline": {"rows": [1]},
                "not_read": "excluded",
            },
        },
        {
            "id": uuid4(),
            "name": "Null settings",
            "setup": {"profile": None, "feishu_connection_enabled": None},
        },
    ]
    original = {row["id"]: deepcopy(row["setup"]) for row in rows}
    migration = _load_migration()
    try:
        with engine.begin() as connection:
            connection.execute(workspaces.insert(), rows)
            context = MigrationContext.configure(connection)
            with Operations.context(context):
                migration.upgrade()

            migrated = sa.Table("workspaces", sa.MetaData(), autoload_with=connection)
            values = {
                row.id: row.read_settings
                for row in connection.execute(select(migrated.c.id, migrated.c.read_settings))
            }
            assert values[rows[0]["id"].hex] == {
                "profile": {"name": "Maker"},
                "compliance_reference_ids": {"malformed": ["verbatim"]},
                "compliance_document_links": ["also", "verbatim"],
                "evidence_investigation": {"mode": "fixed"},
                "demo_baseline": True,
            }
            assert values[rows[1]["id"].hex] == {
                "profile": None,
                "feishu_connection_enabled": None,
            }

            stored_setups = {
                row.id: row.setup
                for row in connection.execute(select(migrated.c.id, migrated.c.setup))
            }
            assert {
                str(row_id).replace("-", ""): value for row_id, value in stored_setups.items()
            } == {row_id.hex: value for row_id, value in original.items()}

            with Operations.context(MigrationContext.configure(connection)):
                migration.downgrade()
            assert "read_settings" not in {
                column["name"] for column in inspect(connection).get_columns("workspaces")
            }
            remaining = sa.Table("workspaces", sa.MetaData(), autoload_with=connection)
            assert {
                row.id: row.setup
                for row in connection.execute(select(remaining.c.id, remaining.c.setup))
            } == {row_id.hex: value for row_id, value in original.items()}
    finally:
        engine.dispose()
