from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.workspace_views import router
from app.auth import Identity, get_current_identity
from app.config import Settings, get_settings
from app.db.base import Base
from app.db.models import Company, Membership, Product, User, Workspace
from app.db.session import get_db
from app.db.workflows import ProductDocument
from app.errors import APIError, api_error_handler
from app.integrations.feishu_models import FeishuInbox

WORKSPACE = UUID(int=1)
OTHER_WORKSPACE = UUID(int=2)
OWNER = UUID(int=3)
EDITOR = UUID(int=4)
OTHER_USER = UUID(int=5)
MANUFACTURER = UUID(int=6)
COUNTERPARTY = UUID(int=7)
PRODUCT = UUID(int=8)
OTHER_COMPANY = UUID(int=9)
SECOND_DEMO_COMPANY = UUID(int=10)
OTHER_PRODUCT = UUID(int=11)
DEMO_PRODUCT_A = UUID(int=12)
DEMO_PRODUCT_B = UUID(int=13)


@contextmanager
def count_selects(sessions: sessionmaker) -> Iterator[list[str]]:
    statements: list[str] = []
    engine = sessions.kw["bind"]
    assert isinstance(engine, Engine)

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


@pytest.fixture
def workspace_api():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    db_sessions = sessionmaker(engine)

    with db_sessions.begin() as db:
        db.add_all(
            [
                Workspace(id=WORKSPACE, name="Local team"),
                Workspace(id=OTHER_WORKSPACE, name="Other team"),
                User(id=OWNER, auth_subject="private-owner-subject", display_name="Local owner"),
                User(id=EDITOR, auth_subject="private-editor-subject"),
                User(id=OTHER_USER, auth_subject="other-subject", display_name="Other owner"),
                Membership(workspace_id=WORKSPACE, user_id=OWNER, role="owner"),
                Membership(workspace_id=WORKSPACE, user_id=EDITOR, role="editor"),
                Membership(workspace_id=OTHER_WORKSPACE, user_id=OTHER_USER, role="owner"),
                Company(
                    id=MANUFACTURER,
                    workspace_id=WORKSPACE,
                    legal_name="Flowworks",
                    jurisdiction="CN",
                    description="Industrial manufacturer",
                    is_our_company=True,
                ),
                Company(id=COUNTERPARTY, workspace_id=WORKSPACE, legal_name="External buyer"),
                Company(
                    id=OTHER_COMPANY,
                    workspace_id=OTHER_WORKSPACE,
                    legal_name="Other maker",
                    is_our_company=True,
                ),
                Product(
                    id=PRODUCT,
                    workspace_id=WORKSPACE,
                    manufacturer_company_id=MANUFACTURER,
                    sku="P100",
                    name="Flow meter",
                    attributes_json={
                        "rated_flow": {"value": 110, "unit": "m³/h"},
                        "output": "pulse",
                    },
                ),
            ]
        )

    def database() -> Iterator[Session]:
        with db_sessions() as db:
            yield db

    app = FastAPI()
    app.add_exception_handler(APIError, api_error_handler)
    app.include_router(router)
    app.dependency_overrides[get_db] = database
    app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None)
    app.dependency_overrides[get_current_identity] = lambda: Identity(
        OWNER, WORKSPACE, "owner", "private-owner-subject"
    )
    with TestClient(app) as client:
        yield client, app, db_sessions
    engine.dispose()


def test_knowledge_shows_only_the_workspace_manufacturer_and_its_products(workspace_api):
    client, _, _ = workspace_api
    response = client.get("/api/v1/knowledge")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "manufacturer": {
            "id": str(MANUFACTURER),
            "legal_name": "Flowworks",
            "jurisdiction": "CN",
            "description": "Industrial manufacturer",
            "knowledge_revision": 1,
            "profile_details": {},
        },
        "products": [
            {
                "id": str(PRODUCT),
                "manufacturer_company_id": str(MANUFACTURER),
                "sku": "P100",
                "name": "Flow meter",
                "knowledge_revision": 1,
                "attributes": [
                    {"name": "output", "value": "pulse", "unit": None},
                    {"name": "rated_flow", "value": "110", "unit": "m³/h"},
                ],
            }
        ],
        "document_count": 0,
        "proposed_claim_count": 0,
        "setup_required": False,
    }


@pytest.mark.parametrize(
    ("demo_count", "expected_manufacturer"),
    [(0, MANUFACTURER), (1, COUNTERPARTY), (2, MANUFACTURER)],
)
def test_knowledge_selects_unique_demo_company_with_two_selects(
    workspace_api, demo_count, expected_manufacturer
):
    client, _, sessions = workspace_api
    with sessions.begin() as db:
        db.get(Workspace, WORKSPACE).setup = {"profile": {"segment": {"value": "industrial"}}}
        if demo_count >= 1:
            db.add(
                Product(
                    id=DEMO_PRODUCT_A,
                    workspace_id=WORKSPACE,
                    manufacturer_company_id=COUNTERPARTY,
                    sku="DEMO-A",
                    name="Demo A",
                    attributes_json={
                        "feishu_simulation": True,
                        "show_in_company_profile": True,
                    },
                )
            )
        if demo_count >= 2:
            db.add(
                Company(
                    id=SECOND_DEMO_COMPANY,
                    workspace_id=WORKSPACE,
                    legal_name="Second demo company",
                )
            )
            db.add(
                Product(
                    id=DEMO_PRODUCT_B,
                    workspace_id=WORKSPACE,
                    manufacturer_company_id=SECOND_DEMO_COMPANY,
                    sku="DEMO-B",
                    name="Demo B",
                    attributes_json={
                        "feishu_simulation": True,
                        "show_in_company_profile": True,
                    },
                )
            )

    with count_selects(sessions) as statements:
        response = client.get("/api/v1/knowledge")

    assert response.status_code == 200
    body = response.json()
    assert body["manufacturer"]["id"] == str(expected_manufacturer)
    assert len(statements) == 2
    assert body["manufacturer"]["profile_details"] == (
        {"segment": {"value": "industrial"}} if expected_manufacturer == MANUFACTURER else {}
    )


def _document(product_id: UUID, document_key: str, version: int, workspace_id: UUID = WORKSPACE):
    return ProductDocument(
        id=uuid4(),
        workspace_id=workspace_id,
        product_id=product_id,
        document_key=document_key,
        version=version,
        filename=f"{document_key}-{version}.pdf",
        digest="d" * 64,
        passage="Synthetic passage",
        data=b"%PDF-1.4 synthetic",
        created_at=datetime(2026, 1, 1, tzinfo=UTC),
    )


def test_knowledge_counts_document_keys_for_multiple_products_without_cross_workspace_data(
    workspace_api,
):
    client, _, sessions = workspace_api
    with sessions.begin() as db:
        db.add_all(
            [
                Product(
                    id=DEMO_PRODUCT_A,
                    workspace_id=WORKSPACE,
                    manufacturer_company_id=COUNTERPARTY,
                    sku="DEMO-A",
                    name="Demo A",
                    attributes_json={
                        "feishu_simulation": True,
                        "show_in_company_profile": True,
                    },
                ),
                Product(
                    id=DEMO_PRODUCT_B,
                    workspace_id=WORKSPACE,
                    manufacturer_company_id=COUNTERPARTY,
                    sku="DEMO-B",
                    name="Demo B",
                    attributes_json={
                        "feishu_simulation": True,
                        "show_in_company_profile": True,
                    },
                ),
                Product(
                    id=OTHER_PRODUCT,
                    workspace_id=OTHER_WORKSPACE,
                    manufacturer_company_id=OTHER_COMPANY,
                    sku="OTHER",
                    name="Other workspace product",
                ),
                _document(DEMO_PRODUCT_A, "spec", 1),
                _document(DEMO_PRODUCT_A, "spec", 2),
                _document(DEMO_PRODUCT_A, "manual", 1),
                _document(DEMO_PRODUCT_B, "spec", 1),
                _document(OTHER_PRODUCT, "foreign", 1, OTHER_WORKSPACE),
            ]
        )

    with count_selects(sessions) as statements:
        response = client.get("/api/v1/knowledge")

    assert response.status_code == 200
    body = response.json()
    assert body["manufacturer"]["id"] == str(COUNTERPARTY)
    assert [product["id"] for product in body["products"]] == [
        str(DEMO_PRODUCT_A),
        str(DEMO_PRODUCT_B),
    ]
    assert body["document_count"] == 3
    assert len(statements) == 2
    assert "product_documents.data" not in " ".join(statements).lower()


def test_demo_company_profile_keeps_the_primary_manufacturer(workspace_api):
    client, _, sessions = workspace_api
    with sessions.begin() as db:
        db.add(
            Product(
                id=uuid4(),
                workspace_id=WORKSPACE,
                manufacturer_company_id=COUNTERPARTY,
                sku="100VTP160-14S",
                name="Vertical turbine fire pump",
                attributes_json={"feishu_simulation": True, "show_in_company_profile": True},
            )
        )
    result = client.get("/api/v1/knowledge").json()
    assert result["manufacturer"]["id"] == str(COUNTERPARTY)
    assert [(p["sku"], p["attributes"]) for p in result["products"]] == [("100VTP160-14S", [])]
    with sessions() as db:
        assert db.get(Company, MANUFACTURER).is_our_company
        assert not db.get(Company, COUNTERPARTY).is_our_company
        assert db.get(Product, PRODUCT).manufacturer_company_id == MANUFACTURER


@pytest.mark.parametrize("path", ["claims", "documents"])
def test_shared_lists_are_empty_only_for_visible_company_or_product(workspace_api, path):
    client, _, _ = workspace_api
    for subject_type, subject_id in [("company", COUNTERPARTY), ("product", PRODUCT)]:
        response = client.get(
            f"/api/v1/{path}", params={"subject_type": subject_type, "subject_id": str(subject_id)}
        )
        assert response.status_code == 200
        assert response.json() == {"items": [], "next_cursor": None}
    inaccessible = client.get(
        f"/api/v1/{path}", params={"subject_type": "company", "subject_id": str(OTHER_COMPANY)}
    )
    assert inaccessible.status_code == 404
    assert inaccessible.json()["error"]["code"] == "not_found"


def test_member_reads_require_owner_and_never_include_other_workspace_users(workspace_api):
    client, app, _ = workspace_api
    response = client.get("/api/v1/members")
    assert response.status_code == 200
    members = {row["user_id"]: row for row in response.json()["items"]}
    assert set(members) == {str(OWNER), str(EDITOR)}
    assert members[str(OWNER)]["display_name"] == "Local owner"
    assert members[str(EDITOR)]["role"] == "editor"
    assert "auth_subject" not in response.text
    app.dependency_overrides[get_current_identity] = lambda: Identity(
        EDITOR, WORKSPACE, "editor", "private-editor-subject"
    )
    assert client.get("/api/v1/members").status_code == 403
    assert client.get("/api/v1/connections").status_code == 200


def test_connections_only_expose_observed_delivery_in_configured_workspace(workspace_api):
    client, app, db_sessions = workspace_api
    private_chat = "oc_private-configured-identifier"
    app.dependency_overrides[get_settings] = lambda: Settings(
        _env_file=None,
        feishu_workspace_id=WORKSPACE,
        feishu_app_id="cli_workspace_views",
        feishu_app_secret=SecretStr("private-example-app-secret"),
        feishu_verification_token=SecretStr("private-example-verification-token"),
        feishu_tenant_key="tenant-test",
        feishu_test_chat_id=private_chat,
        feishu_user_bindings={"ou_private-identifier": OWNER},
    )
    before = client.get("/api/v1/connections")
    assert before.status_code == 200
    assert before.json()["items"][0]["status"] == "needs_setup"
    assert before.json()["items"][0]["last_success_at"] is None

    delivered_at = datetime(2026, 7, 1, 12, tzinfo=UTC)
    with db_sessions.begin() as db:
        db.add(
            FeishuInbox(
                event_key=uuid4(),
                app_id="cli_workspace_views",
                tenant_key="tenant-test",
                chat_id=private_chat,
                actor_open_id="ou_private-identifier",
                user_id=OWNER,
                workspace_id=WORKSPACE,
                operation="status",
                parameters={},
                response={"text": "ok"},
                received_at=delivered_at,
                available_at=delivered_at,
                finished_at=delivered_at,
            )
        )

    current = client.get("/api/v1/connections")
    assert current.status_code == 200
    assert private_chat not in current.text
    assert "private-example" not in current.text
    assert "ou_private" not in client.get("/api/v1/members").text
    connection = current.json()["items"][0]
    assert connection["id"] == before.json()["items"][0]["id"]
    assert connection["status"] == "active"
    assert connection["last_success_at"] == "2026-07-01T12:00:00Z"
    assert connection["resources"][0]["access_status"] == "unknown"

    app.dependency_overrides[get_current_identity] = lambda: Identity(
        OTHER_USER, OTHER_WORKSPACE, "owner", "other-subject"
    )
    foreign = client.get("/api/v1/connections").json()["items"][0]
    assert foreign["last_success_at"] is None
    assert foreign["resources"] == []
