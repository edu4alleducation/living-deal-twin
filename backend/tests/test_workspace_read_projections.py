from __future__ import annotations

import re
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.delivery import delivery_schedule
from app.api.workspace_views import knowledge
from app.auth import Identity
from app.db.base import Base
from app.db.models import Company, Deal, Membership, Product, User, Workspace
from app.services import delivery

WORKSPACE_ID = UUID("10000000-0000-4000-8000-000000000001")
OWNER_ID = UUID("10000000-0000-4000-8000-000000000002")
COMPANY_ID = UUID("10000000-0000-4000-8000-000000000003")
PRODUCT_ID = UUID("10000000-0000-4000-8000-000000000004")


@contextmanager
def captured_selects(engine: Engine):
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


def _factory() -> tuple[Engine, sessionmaker[Session]]:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    sessions = sessionmaker(engine, expire_on_commit=False)
    return engine, sessions


def _seed_workspace(db: Session, *, with_product: bool = False) -> None:
    db.add_all(
        [
            Workspace(
                id=WORKSPACE_ID,
                name="Projection workspace",
                test_slots=[
                    {
                        "label": "Bench",
                        "start": "2026-12-07T02:00:00Z",
                        "end": "2026-12-07T03:00:00Z",
                    },
                    {
                        "label": "Bench later",
                        "start": "2026-12-08T02:00:00Z",
                        "end": "2026-12-08T03:00:00Z",
                    },
                ],
                setup={
                    "demo_baseline": {"encoded_pdf": "x" * 100_000},
                    "inspection_working_hours": {
                        "timezone": "Asia/Shanghai",
                        "weekdays": [0, 1, 2, 3, 4],
                        "starts_at": "09:00",
                        "ends_at": "19:00",
                        "gap_minutes": 30,
                    },
                    "inspection_unavailable_days": ["2026-12-08"],
                    "profile": {"segment": {"value": "industrial"}},
                },
            ),
            User(id=OWNER_ID, auth_subject="projection-owner"),
            Membership(workspace_id=WORKSPACE_ID, user_id=OWNER_ID, role="owner"),
            Company(
                id=COMPANY_ID,
                workspace_id=WORKSPACE_ID,
                legal_name="Projection maker",
                jurisdiction="CN",
                is_our_company=True,
            ),
        ]
    )
    if with_product:
        db.add(
            Product(
                id=PRODUCT_ID,
                workspace_id=WORKSPACE_ID,
                manufacturer_company_id=COMPANY_ID,
                sku="P-1",
                name="Projection product",
                attributes_json={"output": "pulse"},
            )
        )
    db.commit()


def _select_list(statement: str) -> str:
    return statement.split(" FROM ", 1)[0]


def _assert_not_full_setup_projection(statement: str) -> None:
    assert not re.search(
        r"(?:^|,\s*)WORKSPACES\.SETUP(?:\s+AS|\s*,|$)",
        _select_list(statement).upper(),
    )


def _assert_compact_settings_fallback(statement: str) -> None:
    assert "COALESCE(WORKSPACES.READ_SETTINGS, WORKSPACES.SETUP)" in statement.upper()


def test_knowledge_projects_profile_without_loading_demo_baseline() -> None:
    engine, sessions = _factory()
    try:
        with sessions() as db:
            _seed_workspace(db, with_product=True)
            actor = Identity(OWNER_ID, WORKSPACE_ID, "owner", "projection-owner")
            with captured_selects(engine) as statements:
                view = knowledge(actor, db)

        assert view.manufacturer is not None
        assert view.manufacturer.profile_details == {"segment": {"value": "industrial"}}
        candidate_query = next(
            statement for statement in statements if "HAS_DEMO_PRODUCT" in statement.upper()
        )
        _assert_not_full_setup_projection(candidate_query)
        _assert_compact_settings_fallback(candidate_query)
    finally:
        engine.dispose()


def test_delivery_schedule_projection_matches_full_workspace_and_skips_recovery() -> None:
    engine, sessions = _factory()
    try:
        with sessions() as db:
            _seed_workspace(db)
            actor = Identity(OWNER_ID, WORKSPACE_ID, "owner", "projection-owner")
            full_workspace = db.get(Workspace, WORKSPACE_ID)
            assert full_workspace is not None
            full = delivery.schedule(db, full_workspace)

            with captured_selects(engine) as statements:
                projected = delivery_schedule(db, actor)

            projection_query = next(
                statement
                for statement in statements
                if "JSON_EXTRACT(COALESCE(WORKSPACES.READ_SETTINGS" in statement.upper()
            )
            _assert_not_full_setup_projection(projection_query)
            _assert_compact_settings_fallback(projection_query)
            assert projected.model_dump(mode="json") == full.model_dump(mode="json")

            compact = delivery.schedule(
                db,
                delivery.load_schedule_workspace(db, WORKSPACE_ID),
                include_recovery=False,
            )
            assert compact.model_dump(mode="json") == projected.model_dump(mode="json")
    finally:
        engine.dispose()


def test_delivery_schedule_projection_preserves_working_hours_key_presence() -> None:
    engine, sessions = _factory()
    try:
        with sessions() as db:
            _seed_workspace(db)
            workspace = db.get(Workspace, WORKSPACE_ID)
            assert workspace is not None

            for has_working_hours_key in (True, False):
                setup = dict(workspace.setup or {})
                if has_working_hours_key:
                    setup[delivery.WORKING_HOURS_KEY] = None
                else:
                    setup.pop(delivery.WORKING_HOURS_KEY, None)
                workspace.setup = setup
                db.commit()

                full = delivery.schedule(db, workspace)
                projected_workspace = delivery.load_schedule_workspace(db, WORKSPACE_ID)
                assert projected_workspace is not None
                projected = delivery.schedule(db, projected_workspace)

                assert full.working_hours_configured is has_working_hours_key
                assert projected.working_hours_configured is has_working_hours_key
                assert projected.model_dump(mode="json") == full.model_dump(mode="json")
    finally:
        engine.dispose()


def test_knowledge_prefers_compact_profile_over_legacy_setup() -> None:
    engine, sessions = _factory()
    try:
        with sessions() as db:
            _seed_workspace(db, with_product=True)
            workspace = db.get(Workspace, WORKSPACE_ID)
            assert workspace is not None
            workspace.read_settings = {
                "profile": {"segment": {"value": "compact"}},
            }
            db.commit()
            actor = Identity(OWNER_ID, WORKSPACE_ID, "owner", "projection-owner")

            view = knowledge(actor, db)

        assert view.manufacturer is not None
        assert view.manufacturer.profile_details == {"segment": {"value": "compact"}}
    finally:
        engine.dispose()


def test_schedule_compact_settings_preserve_key_presence_and_nulls() -> None:
    engine, sessions = _factory()
    try:
        with sessions() as db:
            _seed_workspace(db)
            workspace = db.get(Workspace, WORKSPACE_ID)
            assert workspace is not None
            workspace.read_settings = {
                "inspection_working_hours": None,
                "inspection_unavailable_days": None,
            }
            db.commit()

            projected = delivery.load_schedule_workspace(db, WORKSPACE_ID)

        assert projected is not None
        assert projected.working_hours is None
        assert projected.unavailable_days == []
        assert projected.working_hours_configured is True
    finally:
        engine.dispose()


def test_compact_schedule_retains_assignments_without_recovery_windows() -> None:
    engine, sessions = _factory()
    try:
        with sessions() as db:
            _seed_workspace(db)
            db.add(
                Deal(
                    id=uuid4(),
                    workspace_id=WORKSPACE_ID,
                    created_by=OWNER_ID,
                    manufacturer_company_id=COMPANY_ID,
                    title="Scheduled order",
                    lifecycle_state="active",
                    commercial_stage="won",
                    delivery={
                        "order": {"actor": str(OWNER_ID), "at": datetime.now(UTC).isoformat()},
                        "inputs": {
                            "ready_at": "2026-12-07T00:00:00Z",
                            "due_at": "2026-12-09T00:00:00Z",
                            "test_minutes": 30,
                            "freight": [
                                {
                                    "label": "Freight",
                                    "cutoff": "2026-12-09T00:00:00Z",
                                    "departure": "2026-12-09T01:00:00Z",
                                    "arrival": "2026-12-09T02:00:00Z",
                                }
                            ],
                        },
                    },
                )
            )
            db.commit()
            workspace = delivery.load_schedule_workspace(db, WORKSPACE_ID)
            assert workspace is not None

            complete = delivery.schedule(db, workspace)
            compact = delivery.schedule(db, workspace, include_recovery=False)

        assert complete.orders[0].assignment is not None
        assert complete.orders[0].recovery_windows
        assert compact.orders[0].assignment == complete.orders[0].assignment
        assert compact.orders[0].recovery_windows == []
    finally:
        engine.dispose()
