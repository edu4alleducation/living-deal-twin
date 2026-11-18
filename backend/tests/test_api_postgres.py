from __future__ import annotations

import os
import subprocess
import sys
import uuid
from collections.abc import Generator
from dataclasses import dataclass
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker

from app.auth import (
    DEMO_USER_ID,
    DEMO_WORKSPACE_ID,
    Identity,
    get_current_identity,
    get_identity,
)
from app.config import Settings
from app.db.models import Deal, Evidence, Finding, FindingEvidence, Workspace
from app.db.session import create_db_engine, get_db
from app.errors import APIError
from app.main import app
from app.seed import (
    SYNTHETIC_DEAL_ID,
    SYNTHETIC_EVIDENCE_ID,
    SYNTHETIC_MANUFACTURER_ID,
    SYNTHETIC_SNAPSHOT_ID,
    seed_database,
)

ROOT = Path(__file__).resolve().parents[1]
FOREIGN_WORKSPACE_ID = uuid.UUID("20000000-0000-4000-8000-000000000001")
SECOND_DEAL_ID = uuid.UUID("10000000-0000-4000-8000-000000000002")
SECOND_FINDING_ID = uuid.UUID("00000000-0000-4000-8000-000000000162")
INVALID_EVIDENCE_ID = uuid.UUID("00000000-0000-4000-8000-000000000163")
INVALID_WORKSPACE_EVIDENCE_ID = uuid.UUID("00000000-0000-4000-8000-000000000164")


@dataclass(frozen=True)
class DatabaseHarness:
    url: str
    factory: sessionmaker[Session]
    engine: object


def _test_database_url() -> str:
    explicit = os.getenv("TEST_DATABASE_URL")
    if explicit:
        return explicit
    return Settings().test_database_url


def _assert_isolated_test_url(database_url: str) -> None:
    parsed = make_url(database_url)
    if parsed.get_backend_name() == "sqlite":
        database_name = parsed.database or ""
        if not database_name.endswith("_test"):
            pytest.fail("TEST_DATABASE_URL must point to an isolated *_test SQLite database")
        return
    if parsed.host not in {"127.0.0.1", "localhost", "::1"}:
        pytest.fail("TEST_DATABASE_URL must use a loopback database host")
    if not (parsed.database or "").endswith("_test"):
        pytest.fail("TEST_DATABASE_URL must point to an isolated *_test database")


def _run_database_setup(database_url: str) -> None:
    environment = os.environ.copy()
    environment.update(
        {
            "APP_ENV": "test",
            "LOCAL_FIXTURE_ACCESS": "true",
            "DATABASE_URL": database_url,
            "DATABASE_MIGRATION_URL": database_url,
            "TEST_DATABASE_URL": database_url,
        }
    )
    for command in (
        [sys.executable, "-m", "alembic", "upgrade", "head"],
        [sys.executable, "-m", "app.seed"],
        [sys.executable, "-m", "app.seed"],
    ):
        result = subprocess.run(
            command,
            cwd=ROOT,
            env=environment,
            text=True,
            capture_output=True,
            check=False,
        )
        if result.returncode:
            pytest.fail(
                "Database setup command failed: "
                f"{' '.join(command)}\nstdout:\n{result.stdout}\nstderr:\n{result.stderr}"
            )


@pytest.fixture(scope="session")
def test_database() -> Generator[DatabaseHarness]:
    database_url = _test_database_url()
    _assert_isolated_test_url(database_url)
    _run_database_setup(database_url)
    test_engine = create_db_engine(database_url)
    factory = sessionmaker(
        bind=test_engine, autoflush=False, autocommit=False, expire_on_commit=False
    )
    try:
        yield DatabaseHarness(database_url, factory, test_engine)
    finally:
        test_engine.dispose()


@pytest.fixture()
def client(test_database: DatabaseHarness) -> Generator[TestClient]:
    def override_db() -> Generator[Session]:
        with test_database.factory() as session:
            yield session

    def override_identity() -> Identity:
        return Identity(
            user_id=DEMO_USER_ID,
            workspace_id=DEMO_WORKSPACE_ID,
            role="owner",
            auth_subject="local-demo-user",
        )

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_identity] = override_identity
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.clear()


def test_seeded_read_path_and_request_id(client: TestClient) -> None:
    response = client.get("/api/v1/deals", headers={"X-Request-ID": "test-request-1"})
    assert response.status_code == 200
    assert response.headers["X-Request-ID"] == "test-request-1"
    payload = response.json()
    assert payload["items"]
    deal_id = payload["items"][0]["id"]

    detail = client.get(f"/api/v1/deals/{deal_id}")
    assert detail.status_code == 200
    assert detail.json()["recommendation"]["state"] == "clarify_and_prepare"
    assert detail.json()["findings"][0]["evidence_ids"]


def test_workspace_isolation_returns_not_found(client: TestClient) -> None:
    app.dependency_overrides[get_current_identity] = lambda: Identity(
        user_id=DEMO_USER_ID,
        workspace_id=FOREIGN_WORKSPACE_ID,
        role="owner",
        auth_subject="local-demo-user",
    )
    response = client.get(f"/api/v1/deals/{SYNTHETIC_DEAL_ID}")
    assert response.status_code == 404
    assert set(response.json()) == {"error"}
    assert response.json()["error"]["request_id"]


def test_seed_is_repeatable_and_preserves_another_workspace(test_database: DatabaseHarness) -> None:
    with test_database.factory() as session:
        if session.get(Workspace, FOREIGN_WORKSPACE_ID) is None:
            session.add(Workspace(id=FOREIGN_WORKSPACE_ID, name="Unrelated test workspace"))
            session.commit()
        seed_database(session)
        seed_database(session)
        assert session.get(Workspace, FOREIGN_WORKSPACE_ID) is not None
        deal_count = session.scalar(
            select(func.count()).select_from(Deal).where(Deal.id == SYNTHETIC_DEAL_ID)
        )
        assert deal_count == 1


def test_composite_fks_reject_cross_deal_and_cross_workspace_links(
    test_database: DatabaseHarness,
) -> None:
    with test_database.factory() as session:
        second_deal = session.get(Deal, SECOND_DEAL_ID)
        if second_deal is None:
            second_deal = Deal(
                id=SECOND_DEAL_ID,
                workspace_id=DEMO_WORKSPACE_ID,
                opportunity_id=None,
                manufacturer_company_id=SYNTHETIC_MANUFACTURER_ID,
                product_id=None,
                title="Isolated second test deal",
                revision=1,
                lifecycle_state="active",
                recommendation_state=None,
                recommendation_summary=None,
                recommendation_main_blocker=None,
                created_by=DEMO_USER_ID,
            )
            session.add(second_deal)
            session.flush()
        finding = session.get(Finding, SECOND_FINDING_ID)
        if finding is None:
            finding = Finding(
                id=SECOND_FINDING_ID,
                workspace_id=DEMO_WORKSPACE_ID,
                deal_id=SECOND_DEAL_ID,
                requirement_id=None,
                kind="screening",
                check_key="cross_deal_fk_test",
                status="unresolved",
                explanation="Test-only unresolved finding.",
                evaluated_at=second_deal.created_at,
                created_revision=1,
                is_current=True,
            )
            session.add(finding)
            session.flush()
        session.add(
            FindingEvidence(
                id=INVALID_EVIDENCE_ID,
                workspace_id=DEMO_WORKSPACE_ID,
                deal_id=SECOND_DEAL_ID,
                finding_id=SECOND_FINDING_ID,
                evidence_id=SYNTHETIC_EVIDENCE_ID,
                relation="supports",
            )
        )
        with pytest.raises(IntegrityError):
            session.flush()
        session.rollback()

        session.add(
            Evidence(
                id=INVALID_WORKSPACE_EVIDENCE_ID,
                workspace_id=FOREIGN_WORKSPACE_ID,
                deal_id=SYNTHETIC_DEAL_ID,
                source_snapshot_id=SYNTHETIC_SNAPSHOT_ID,
                quote="Test-only invalid cross-workspace link.",
                page_index=0,
            )
        )
        with pytest.raises(IntegrityError):
            session.flush()
        session.rollback()


def test_fixed_demo_identity_accepts_only_the_seeded_header(test_database: DatabaseHarness) -> None:
    settings = Settings(
        app_env="test",
        local_fixture_access=True,
        database_url=test_database.url,
        test_database_url=test_database.url,
    )
    with test_database.factory() as session:
        identity = get_identity(session, "demo", None, None, settings)
        assert identity.user_id == DEMO_USER_ID
        assert identity.workspace_id == DEMO_WORKSPACE_ID
        with pytest.raises(APIError):
            get_identity(session, "other-user", None, None, settings)
        with pytest.raises(APIError):
            get_identity(session, "demo", str(FOREIGN_WORKSPACE_ID), None, settings)


def test_missing_identity_is_fail_closed() -> None:
    response = TestClient(app).get("/api/v1/deals")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthorised"


def test_cursor_is_rejected_until_opaque_pagination_is_implemented(client: TestClient) -> None:
    response = client.get("/api/v1/deals?cursor=not-supported")
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_parameter"


def test_preview_then_pdf_updates_only_the_quantity_check(
    test_database: DatabaseHarness, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.config import get_settings

    settings = Settings(app_env="test", local_fixture_access=True)
    monkeypatch.setattr("app.services.mutations.get_settings", lambda: settings)
    base = f"/api/v1/deals/{SYNTHETIC_DEAL_ID}"
    with test_database.engine.connect() as connection, connection.begin() as transaction:

        def override_db() -> Generator[Session]:
            with Session(bind=connection, join_transaction_mode="create_savepoint") as session:
                yield session

        app.dependency_overrides[get_db] = override_db
        app.dependency_overrides[get_current_identity] = lambda: Identity(
            DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "local-demo-user"
        )
        try:
            client = TestClient(app)
            snapshot = client.get(base).json()
            initial = snapshot["revision"]
            result = client.post(
                f"{base}/scenarios/preview",
                json={
                    "base_revision": initial,
                    "assumption": {"type": "additional_qualifying_reference_units", "units": 200},
                },
            )
            assert result.status_code == 200
            assert "800" in result.json()["changed_checks"][0]["explanation"]
            assert result.json()["changed_checks"][0]["current_status"] == "unresolved"
            assert client.get(base).json() == snapshot
            data = (Path(__file__).with_name("fixtures") / "demo-reference.pdf").read_bytes()

            def upload(key: str):
                return client.post(
                    f"{base}/documents",
                    files={"file": ("reference.pdf", data, "application/pdf")},
                    data={"base_revision": initial},
                    headers={"Idempotency-Key": key},
                )

            result = upload("demo-document-1")
            assert result.status_code == 200, result.text
            updated = result.json()["deal"]
            assert updated["revision"] == initial + 1
            assert updated["activity"][0]["payload"]["reference_units"] == 800
            changed = {f["check_key"]: f for f in updated["findings"]}
            before = {f["check_key"]: f for f in snapshot["findings"]}
            assert changed["lot_applicability"] == before["lot_applicability"]
            assert changed["screening_availability"] == before["screening_availability"]
            assert changed["qualifying_reference_units"]["status"] == "unresolved"
            assert upload("demo-document-1").json()["job_id"] == result.json()["job_id"]
            assert upload("different-key").status_code == 409
            evidence_id = updated["activity"][0]["payload"]["evidence_id"]
            assert client.get(f"{base}/documents/{evidence_id}/file").content == data
            app.dependency_overrides[get_current_identity] = lambda: Identity(
                DEMO_USER_ID, FOREIGN_WORKSPACE_ID, "viewer", "foreign-user"
            )
            assert client.get(f"{base}/documents/{evidence_id}/file").status_code == 404
            assert get_settings().app_env != "production"
        finally:
            app.dependency_overrides.clear()
            transaction.rollback()


def test_monitor_versions_only_expired_checks(test_database: DatabaseHarness) -> None:
    from datetime import timedelta

    from app.db.models import DealEvent, utc_now
    from app.seed import SYNTHETIC_FINDING_SCOPE_ID
    from app.services.monitoring import apply_observations

    with test_database.factory() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        assert deal is not None
        original = db.get(Finding, SYNTHETIC_FINDING_SCOPE_ID)
        assert original is not None
        original.valid_until = utc_now() - timedelta(days=1)
        original_status = original.status
        previous_revision = deal.revision
        db.flush()
        assert apply_observations(db, deal, None)
        db.flush()
        assert deal.revision == previous_revision + 1
        assert not original.is_current
        assert original.status == original_status
        current = db.scalar(
            select(Finding).where(
                Finding.deal_id == deal.id,
                Finding.is_current,
                Finding.check_key == original.check_key,
            )
        )
        assert current is not None and current.status == "stale"
        event = db.scalar(
            select(DealEvent).where(
                DealEvent.deal_id == deal.id,
                DealEvent.revision == deal.revision,
            )
        )
        assert event is not None and event.payload_json["finding_ids"] == [str(current.id)]
        assert not apply_observations(db, deal, None)
        db.rollback()


def test_manual_lead_uses_the_same_workspace_workflow(test_database: DatabaseHarness) -> None:
    with test_database.engine.connect() as connection, connection.begin() as transaction:

        def override_db() -> Generator[Session]:
            with Session(bind=connection, join_transaction_mode="create_savepoint") as session:
                yield session

        app.dependency_overrides[get_db] = override_db
        app.dependency_overrides[get_current_identity] = lambda: Identity(
            DEMO_USER_ID, DEMO_WORKSPACE_ID, "editor", "local-demo-user"
        )
        try:
            client = TestClient(app)
            body = {
                "lead": {
                    "submission_id": str(uuid.uuid4()),
                    "title": "Distributor inquiry for warehouse lighting",
                    "market": "Singapore",
                    "counterparty_name": "Example Distributor",
                    "counterparty_role": "distributor",
                    "source_url": "https://example.com/inquiry",
                }
            }
            response = client.post("/api/v1/deals", json=body)
            assert response.status_code == 201, response.text
            case = response.json()
            assert case["opportunity"]["market"] == "Singapore"
            assert case["opportunity"]["source_url"] == "https://example.com/inquiry"
            assert case["provenance"][0]["provenance"] == "provided"
            assert (
                next(p for p in case["parties"] if p["role"] == "distributor")["authority_status"]
                == "unverified"
            )
            assert client.post("/api/v1/deals", json=body).json()["id"] == case["id"]
            body["lead"]["market"] = "United States"
            assert client.post("/api/v1/deals", json=body).status_code == 409
            reopened = client.post(
                "/api/v1/deals", json={"opportunity_id": case["opportunity"]["id"]}
            )
            assert reopened.json()["id"] == case["id"]
            assert client.get(f"/api/v1/deals/{case['id']}").status_code == 200
            assert client.post("/api/v1/deals", json={}).status_code == 422
            body["lead"]["source_url"] = "javascript:alert(1)"
            assert client.post("/api/v1/deals", json=body).status_code == 422
        finally:
            app.dependency_overrides.clear()
            transaction.rollback()
