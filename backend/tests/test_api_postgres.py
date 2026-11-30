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
    deal_id = str(SYNTHETIC_DEAL_ID)
    assert any(item["id"] == deal_id for item in payload["items"])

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


def test_malformed_cursor_is_rejected(client: TestClient) -> None:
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


def test_browser_session_reads_database_and_rejects_missing_csrf(
    test_database: DatabaseHarness,
) -> None:
    from app.config import get_settings
    from app.main import create_app

    app = create_app()

    def override_db() -> Generator[Session]:
        with test_database.factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_settings] = lambda: Settings(
        app_env="test", local_fixture_access=True, web_base_url="http://testserver"
    )
    with TestClient(app, follow_redirects=False) as browser:
        assert browser.get("/api/v1/session").status_code == 401
        assert browser.get("/api/v1/auth/local/start").status_code == 303
        session = browser.get("/api/v1/session")
        assert session.status_code == 200
        csrf = session.json()["csrf_token"]
        assert session.json()["workspace"]["id"] == str(DEMO_WORKSPACE_ID)
        detail = browser.get(f"/api/v1/deals/{SYNTHETIC_DEAL_ID}")
        assert detail.status_code == 200
        assert detail.json()["id"] == str(SYNTHETIC_DEAL_ID)
        headers = {"Origin": "http://testserver"}
        assert browser.delete("/api/v1/session", headers=headers).status_code == 403
        assert (
            browser.delete("/api/v1/session", headers={**headers, "X-CSRF-Token": csrf}).status_code
            == 204
        )
        assert browser.get("/api/v1/deals").status_code == 401


@pytest.mark.parametrize("public_origin", ["https://testserver", "https://workspace.example.test"])
def test_feishu_web_callback_binds_only_an_authorised_account(
    test_database: DatabaseHarness, monkeypatch: pytest.MonkeyPatch, public_origin: str
) -> None:
    from urllib.parse import parse_qs, urlsplit

    import httpx

    from app.api import web_sessions
    from app.config import get_settings
    from app.main import create_app

    app = create_app()

    def override_db() -> Generator[Session]:
        with test_database.factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_settings] = lambda: Settings(
        app_env="test",
        web_base_url="https://testserver",
        web_additional_origins=("https://workspace.example.test",),
        feishu_app_id="cli_test",
        feishu_app_secret="test-only-secret",
        feishu_tenant_key="test-tenant",
        feishu_test_chat_id="oc_test",
        feishu_workspace_id=DEMO_WORKSPACE_ID,
        feishu_user_bindings={"ou_allowed": DEMO_USER_ID},
    )

    def upstream(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/oauth/token"):
            import json

            payload = json.loads(request.content)
            assert payload["code_verifier"]
            assert payload["redirect_uri"] == f"{public_origin}/api/v1/auth/feishu/callback"
            return httpx.Response(200, json={"code": 0, "access_token": payload["code"]})
        assert request.url.path.endswith("/user_info")
        open_id = request.headers["Authorization"].split(" ", 1)[1]
        return httpx.Response(200, json={"code": 0, "data": {"open_id": open_id}})

    monkeypatch.setattr(
        web_sessions,
        "open_feishu_http",
        lambda: httpx.Client(
            base_url="https://open.feishu.cn", transport=httpx.MockTransport(upstream)
        ),
    )
    with TestClient(app, base_url=public_origin, follow_redirects=False) as browser:
        assert browser.get("/api/v1/auth/local/start").status_code == 404
        assert (
            browser.get(
                "/api/v1/auth/feishu/start", params={"return_to": "//external.invalid"}
            ).status_code
            == 400
        )
        upload_path = f"/twins/{SYNTHETIC_DEAL_ID}?view=upload"
        assert browser.get(
            "/api/v1/auth/feishu/start",
            headers={"X-Workspace-Web-Origin": "https://unregistered.example.test"},
        ).status_code == 403
        headers = {"X-Workspace-Web-Origin": public_origin}
        start = browser.get(
            "/api/v1/auth/feishu/start", params={"return_to": upload_path}, headers=headers
        )
        assert start.status_code == 303
        query = parse_qs(urlsplit(start.headers["Location"]).query)
        assert query["code_challenge_method"] == ["S256"]
        assert query["prompt"] == ["consent"]
        path = "/api/v1/auth/feishu/callback"
        assert query["redirect_uri"] == [public_origin + path]
        other_origin = (
            "https://workspace.example.test" if public_origin == "https://testserver"
            else "https://testserver"
        )
        assert browser.get(
            path, params={"state": query["state"][0], "code": "ou_allowed"},
            headers={"X-Workspace-Web-Origin": other_origin},
        ).status_code == 401
        assert (
            browser.get(path, params={"state": "wrong", "code": "ou_allowed"}, headers=headers)
            .status_code
            == 401
        )
        assert (
            browser.get(
                path, params={"state": query["state"][0], "code": "ou_unknown"}, headers=headers
            ).status_code
            == 403
        )
        finished = browser.get(
            path, params={"state": query["state"][0], "code": "ou_allowed"}, headers=headers
        )
        assert finished.status_code == 303
        assert finished.headers["Location"] == upload_path
        [session_cookie] = finished.headers.get_list("set-cookie")
        assert session_cookie.startswith(f"{web_sessions.COOKIE}=")
        session = browser.get("/api/v1/session").json()
        assert session["user"]["id"] == str(DEMO_USER_ID)
        assert session["workspace"]["id"] == str(DEMO_WORKSPACE_ID)
        with test_database.factory.begin() as db:
            workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
            original_setup = workspace.setup
            workspace.setup = {**(original_setup or {}), "feishu_connection_enabled": False}
        try:
            settings = {"return_to": upload_path, "connect_workspace": "true"}
            assert browser.get("/api/v1/chat/feishu").json()["connected"] is False
            start = browser.get("/api/v1/auth/feishu/start", params=settings, headers=headers)
            assert start.status_code == 303
            query = parse_qs(urlsplit(start.headers["Location"]).query)
            callback = {"state": query["state"][0], "code": "ou_allowed"}
            with TestClient(app, base_url=public_origin, follow_redirects=False) as other_browser:
                assert other_browser.get(
                    "/api/v1/auth/feishu/start", params=settings, headers=headers,
                ).status_code == 401
                other_browser.cookies.update(browser.cookies)
                other_browser.cookies.delete(web_sessions.COOKIE)
                assert other_browser.get(path, params=callback, headers=headers).status_code == 401
            assert browser.get("/api/v1/chat/feishu").json()["connected"] is False
            finished = browser.get(path, params=callback, headers=headers)
            assert finished.status_code == 303
            assert finished.headers["Location"] == upload_path
            assert browser.get("/api/v1/chat/feishu").json()["connected"] is True
            assert browser.get("/api/v1/session").json()["csrf_token"] == session["csrf_token"]
        finally:
            with test_database.factory.begin() as db:
                db.get(Workspace, DEMO_WORKSPACE_ID).setup = original_setup


def test_action_resolution_does_not_change_findings(
    client: TestClient, test_database: DatabaseHarness
) -> None:
    from app.db.models import Action

    deal_id = uuid.UUID(
        client.post(
            "/api/v1/deals",
            json={
                "lead": {
                    "submission_id": str(uuid.uuid4()),
                    "title": "Action resolution test",
                    "market": "DE",
                    "counterparty_name": "Action test counterparty",
                    "counterparty_role": "buyer",
                }
            },
        ).json()["id"]
    )
    action_id = uuid.uuid4()
    try:
        with test_database.factory.begin() as db:
            db.add(
                Action(
                    id=action_id,
                    deal_id=deal_id,
                    workspace_id=DEMO_WORKSPACE_ID,
                    state="open",
                    title="Confirm buyer identity",
                    action_type="screening_review",
                    dedupe_key="confirm-buyer",
                )
            )
        path = f"/api/v1/deals/{deal_id}/actions/{action_id}/resolve"
        body = {"base_revision": 1, "command": "acknowledge", "reason": "Reviewed the follow-up"}
        headers = {"Idempotency-Key": "confirm-test-follow-up"}
        resolved = client.post(path, json=body, headers=headers)
        assert resolved.status_code == 200
        assert resolved.json()["revision"] == 2
        assert resolved.json()["actions"][0]["state"] == "completed"
        assert resolved.json()["findings"] == []
        assert client.post(path, json=body, headers=headers).json() == resolved.json()
        conflict = client.post(path, json={**body, "reason": "Different reason"}, headers=headers)
        assert conflict.status_code == 409
    finally:
        with test_database.factory.begin() as db:
            deal = db.get(Deal, deal_id)
            db.delete(deal)


def test_workspace_reset_deletes_cases_but_can_retry_file_cleanup(
    test_database: DatabaseHarness, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.db.models import Company, Opportunity, Product, utc_now
    from app.db.workflows import DealFileCleanup, EvidenceDocument
    from app.integrations.feishu_models import FeishuInbox
    from app.services.documents import PrivateStorage

    other_workspace, other_company, other_deal = [uuid.uuid4() for _ in range(3)]
    active_job = uuid.uuid4()
    storage_key = f"{DEMO_WORKSPACE_ID}/{SYNTHETIC_DEAL_ID}/{SYNTHETIC_EVIDENCE_ID}.pdf"
    cleanup_calls = []

    def storage_remove(_, keys):
        cleanup_calls.append(keys)
        if len(cleanup_calls) == 1:
            raise APIError(503, "storage_unavailable", "Test outage")

    monkeypatch.setattr(PrivateStorage, "__init__", lambda *_: None)
    monkeypatch.setattr(PrivateStorage, "remove", storage_remove)
    with test_database.engine.connect() as connection, connection.begin() as transaction:

        def override_db():
            with Session(bind=connection, join_transaction_mode="create_savepoint") as db:
                yield db

        role = "editor"
        app.dependency_overrides[get_db] = override_db
        app.dependency_overrides[get_current_identity] = lambda: Identity(
            DEMO_USER_ID, DEMO_WORKSPACE_ID, role, "local-demo-user"
        )
        try:
            browser = TestClient(app)
            path = "/api/v1/workspace/deals/reset"
            command = {"confirmation": "清空商机"}
            assert browser.post(path, json=command).status_code == 403
            role = "owner"
            assert browser.post(path, json={}).status_code == 422
            lead = browser.post("/api/v1/deals", json={
                "lead": {
                    "submission_id": str(uuid.uuid4()),
                    "title": "Reset regression enquiry",
                    "market": "Germany",
                    "counterparty_name": "Reset regression buyer",
                    "counterparty_role": "buyer",
                }
            })
            assert lead.status_code == 201
            manual_id = uuid.UUID(lead.json()["opportunity"]["id"])
            with Session(bind=connection, join_transaction_mode="create_savepoint") as db:
                db.add(Workspace(id=other_workspace, name="Unaffected workspace"))
                db.flush()
                db.add(Company(id=other_company, workspace_id=other_workspace, legal_name="Other"))
                db.flush()
                db.add(Deal(
                    id=other_deal, workspace_id=other_workspace,
                    manufacturer_company_id=other_company, title="Unaffected deal",
                    created_by=DEMO_USER_ID,
                ))
                db.get(Deal, SYNTHETIC_DEAL_ID).lifecycle_state = "archived"
                db.merge(EvidenceDocument(
                    id=SYNTHETIC_EVIDENCE_ID, workspace_id=DEMO_WORKSPACE_ID,
                    deal_id=SYNTHETIC_DEAL_ID, digest="c"*64, filename="report.pdf",
                    local_bytes=None, storage_key=storage_key, review_state="pending",
                ))
                db.add(FeishuInbox(
                    event_key=active_job, app_id="app", tenant_key="tenant", chat_id="chat",
                    user_id=DEMO_USER_ID, actor_open_id="actor", workspace_id=DEMO_WORKSPACE_ID,
                    operation="create_enquiry", parameters={"deal_id": str(SYNTHETIC_DEAL_ID)},
                    response={"title": "Old case"}, received_at=utc_now(), available_at=utc_now(),
                ))
                db.commit()
            assert browser.post(path, json=command).status_code == 409
            with Session(bind=connection, join_transaction_mode="create_savepoint") as db:
                job = db.scalar(select(FeishuInbox).where(FeishuInbox.event_key == active_job))
                job.finished_at = utc_now()
                deal_count = db.scalar(select(func.count()).select_from(Deal).where(
                    Deal.workspace_id == DEMO_WORKSPACE_ID
                ))
                db.commit()
            response = browser.post(path, json=command)
            assert response.status_code == 200, response.text
            assert response.json() == {"deleted_deals": deal_count, "pending_files": 1}
            with Session(bind=connection, join_transaction_mode="create_savepoint") as db:
                assert db.get(Deal, SYNTHETIC_DEAL_ID) is None
                assert db.get(EvidenceDocument, SYNTHETIC_EVIDENCE_ID) is None
                assert db.get(Opportunity, manual_id) is None
                assert db.get(Deal, other_deal)
                assert db.get(Company, SYNTHETIC_MANUFACTURER_ID)
                products = select(Product.id).where(Product.workspace_id == DEMO_WORKSPACE_ID)
                assert db.scalar(products)
                job = db.scalar(select(FeishuInbox).where(FeishuInbox.event_key == active_job))
                assert job.parameters == {} and job.response is None
                assert db.get(DealFileCleanup, (DEMO_WORKSPACE_ID, storage_key))
            result = browser.post(path, json={**command, "files_only": True})
            assert result.json() == {"deleted_deals": 0, "pending_files": 0}
            assert cleanup_calls == [[storage_key], [storage_key]]
            assert browser.post(path, json=command).json() == {
                "deleted_deals": 0, "pending_files": 0
            }
        finally:
            app.dependency_overrides.clear()
            transaction.rollback()
