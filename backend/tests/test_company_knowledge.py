from collections.abc import Iterator
from datetime import UTC, datetime
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.workflows import router as workflow_router
from app.api.workspace_views import router as workspace_router
from app.auth import Identity, get_current_identity
from app.config import Settings, get_settings
from app.db.base import Base
from app.db.models import (
    Company,
    Deal,
    DealParty,
    Evidence,
    Membership,
    Product,
    SourceSnapshot,
    User,
    Workspace,
)
from app.db.session import get_db
from app.db.workflows import EvidenceDocument, ProductDocument
from app.errors import APIError, api_error_handler

WORKSPACE = UUID(int=1)
OTHER_WORKSPACE = UUID(int=2)
OWNER = UUID(int=3)
OTHER_OWNER = UUID(int=4)
MANUFACTURER = UUID(int=5)
COUNTERPARTY = UUID(int=6)
OTHER_COMPANY = UUID(int=7)
PRODUCT = UUID(int=8)
DEAL = UUID(int=9)
UNLINKED_DEAL = UUID(int=10)
OTHER_DEAL = UUID(int=11)
ACCESSIBLE_DOCUMENT = UUID(int=12)
UNLINKED_DOCUMENT = UUID(int=13)
FOREIGN_DOCUMENT = UUID(int=14)
MISSING_DOCUMENT = UUID(int=15)
ACCEPTED_CLAIM = UUID(int=16)
PROPOSED_CLAIM = UUID(int=17)
PRODUCT_DOCUMENT = UUID(int=18)

NOW = datetime(2026, 1, 1, tzinfo=UTC)


def _deal(
    deal_id: UUID,
    workspace_id: UUID,
    manufacturer_id: UUID,
    created_by: UUID,
    product_id: UUID | None = None,
) -> Deal:
    return Deal(
        id=deal_id,
        workspace_id=workspace_id,
        manufacturer_company_id=manufacturer_id,
        product_id=product_id,
        title=f"Deal {deal_id}",
        revision=1,
        lifecycle_state="active",
        commercial_stage="evaluating",
        created_by=created_by,
        created_at=NOW,
        updated_at=NOW,
    )


def _private_document(
    document_id: UUID,
    workspace_id: UUID,
    deal_id: UUID,
    filename: str,
) -> EvidenceDocument:
    return EvidenceDocument(
        id=document_id,
        workspace_id=workspace_id,
        deal_id=deal_id,
        digest=(str(document_id.int) * 4)[:64],
        filename=filename,
        local_bytes=b"%PDF-1.4 private company document",
        storage_key=None,
        review_state="accepted",
        reference_id=None,
        units=None,
        created_at=NOW,
    )


def _evidence(
    evidence_id: UUID,
    workspace_id: UUID,
    deal_id: UUID,
    snapshot_id: UUID,
) -> Evidence:
    return Evidence(
        id=evidence_id,
        workspace_id=workspace_id,
        deal_id=deal_id,
        source_snapshot_id=snapshot_id,
        quote="Company source excerpt",
        summary="Company source",
        page_index=0,
        locator="page-1",
        created_at=NOW,
    )


def _document_record(document_id: UUID, filename: str) -> dict[str, object]:
    return {
        "id": str(document_id),
        "title": filename.removesuffix(".pdf"),
        "latest_version": {
            "id": str(document_id),
            "version_no": 1,
            "file_name": filename,
        },
    }


@pytest.fixture
def company_api() -> Iterator[tuple[TestClient, FastAPI, sessionmaker, dict[str, UUID]]]:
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
                User(id=OWNER, auth_subject="company-owner", display_name="Local owner"),
                User(id=OTHER_OWNER, auth_subject="other-owner", display_name="Other owner"),
                Membership(workspace_id=WORKSPACE, user_id=OWNER, role="owner"),
                Membership(workspace_id=OTHER_WORKSPACE, user_id=OTHER_OWNER, role="owner"),
                Company(
                    id=MANUFACTURER,
                    workspace_id=WORKSPACE,
                    legal_name="Flowworks",
                    jurisdiction="CN",
                    description="Industrial manufacturer",
                    is_our_company=True,
                ),
                Company(
                    id=COUNTERPARTY,
                    workspace_id=WORKSPACE,
                    legal_name="Local buyer",
                ),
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
                    attributes_json={"rated_flow": {"value": 110, "unit": "m³/h"}},
                ),
                _deal(DEAL, WORKSPACE, MANUFACTURER, OWNER, PRODUCT),
                _deal(UNLINKED_DEAL, WORKSPACE, MANUFACTURER, OWNER),
                _deal(OTHER_DEAL, OTHER_WORKSPACE, OTHER_COMPANY, OTHER_OWNER),
                DealParty(
                    id=UUID(int=20),
                    workspace_id=WORKSPACE,
                    deal_id=DEAL,
                    company_id=MANUFACTURER,
                    role="supplier",
                ),
                DealParty(
                    id=UUID(int=21),
                    workspace_id=WORKSPACE,
                    deal_id=UNLINKED_DEAL,
                    company_id=COUNTERPARTY,
                    role="buyer",
                ),
                DealParty(
                    id=UUID(int=22),
                    workspace_id=OTHER_WORKSPACE,
                    deal_id=OTHER_DEAL,
                    company_id=OTHER_COMPANY,
                    role="supplier",
                ),
                SourceSnapshot(
                    id=UUID(int=30),
                    workspace_id=WORKSPACE,
                    source_system="company_document",
                    external_id="accessible",
                    retrieved_at=NOW,
                    content_sha256="a" * 64,
                    provenance="provided",
                ),
                SourceSnapshot(
                    id=UUID(int=31),
                    workspace_id=WORKSPACE,
                    source_system="company_document",
                    external_id="unlinked",
                    retrieved_at=NOW,
                    content_sha256="b" * 64,
                    provenance="provided",
                ),
                SourceSnapshot(
                    id=UUID(int=32),
                    workspace_id=OTHER_WORKSPACE,
                    source_system="company_document",
                    external_id="foreign",
                    retrieved_at=NOW,
                    content_sha256="c" * 64,
                    provenance="provided",
                ),
                _evidence(ACCESSIBLE_DOCUMENT, WORKSPACE, DEAL, UUID(int=30)),
                _evidence(UNLINKED_DOCUMENT, WORKSPACE, UNLINKED_DEAL, UUID(int=31)),
                _evidence(FOREIGN_DOCUMENT, OTHER_WORKSPACE, OTHER_DEAL, UUID(int=32)),
                _private_document(ACCESSIBLE_DOCUMENT, WORKSPACE, DEAL, "accessible.pdf"),
                _private_document(UNLINKED_DOCUMENT, WORKSPACE, UNLINKED_DEAL, "unlinked.pdf"),
                _private_document(FOREIGN_DOCUMENT, OTHER_WORKSPACE, OTHER_DEAL, "foreign.pdf"),
                ProductDocument(
                    id=PRODUCT_DOCUMENT,
                    workspace_id=WORKSPACE,
                    product_id=PRODUCT,
                    document_key="spec",
                    version=1,
                    filename="product-spec.pdf",
                    digest="d" * 64,
                    passage="Product source passage",
                    data=b"%PDF-1.4 product document",
                    created_at=NOW,
                ),
            ]
        )
        db.get(Workspace, WORKSPACE).setup = {
            "company_knowledge": {
                str(MANUFACTURER): {
                    "claims": [
                        {
                            "id": str(ACCEPTED_CLAIM),
                            "kind": "company_fact",
                            "value": {"label": "注册编号", "value": "CN-FLOW-001"},
                            "status": "accepted",
                            "evidence_ids": [str(ACCESSIBLE_DOCUMENT)],
                        },
                        {
                            "id": str(PROPOSED_CLAIM),
                            "kind": "company_fact",
                            "value": {"label": "市场", "value": "德国"},
                            "status": "proposed",
                            "evidence_ids": [],
                        },
                    ],
                    "identifiers": [
                        {
                            "scheme": "LEI",
                            "jurisdiction": "CN",
                            "value": "549300FLOWWORKS001",
                            "evidence_id": str(ACCESSIBLE_DOCUMENT),
                        },
                        {
                            "scheme": "registration",
                            "jurisdiction": "CN",
                            "value": "91310000FLOW001",
                            "evidence_id": str(ACCESSIBLE_DOCUMENT),
                        },
                    ],
                    "documents": [
                        _document_record(ACCESSIBLE_DOCUMENT, "accessible.pdf"),
                        _document_record(UNLINKED_DOCUMENT, "unlinked.pdf"),
                        _document_record(FOREIGN_DOCUMENT, "foreign.pdf"),
                        _document_record(MISSING_DOCUMENT, "missing.pdf"),
                    ],
                }
            }
        }

    def database() -> Iterator[Session]:
        with db_sessions() as db:
            yield db

    app = FastAPI()
    app.add_exception_handler(APIError, api_error_handler)
    app.include_router(workspace_router)
    app.include_router(workflow_router)
    app.dependency_overrides[get_db] = database
    app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None)
    app.dependency_overrides[get_current_identity] = lambda: Identity(
        OWNER, WORKSPACE, "owner", "company-owner"
    )

    with TestClient(app) as client:
        yield client, app, db_sessions, {
            "accessible": ACCESSIBLE_DOCUMENT,
            "unlinked": UNLINKED_DOCUMENT,
            "foreign": FOREIGN_DOCUMENT,
            "missing": MISSING_DOCUMENT,
        }
    engine.dispose()


def _company_params() -> dict[str, str]:
    return {"subject_type": "company", "subject_id": str(MANUFACTURER)}


def test_persisted_company_facts_are_returned_and_status_filter_is_honored(company_api):
    client, _, _, _ = company_api

    all_facts = client.get("/api/v1/claims", params=_company_params())
    assert all_facts.status_code == 200, all_facts.text
    assert [item["id"] for item in all_facts.json()["items"]] == [
        str(ACCEPTED_CLAIM),
        str(PROPOSED_CLAIM),
    ]
    assert all(
        item["subject"] == {"type": "company", "id": str(MANUFACTURER)}
        for item in all_facts.json()["items"]
    )
    assert all_facts.json()["items"][0]["value"] == {
        "label": "注册编号",
        "value": "CN-FLOW-001",
    }

    accepted = client.get(
        "/api/v1/claims", params={**_company_params(), "status": "accepted"}
    )
    assert accepted.status_code == 200, accepted.text
    assert [item["id"] for item in accepted.json()["items"]] == [str(ACCEPTED_CLAIM)]

    proposed = client.get(
        "/api/v1/claims", params={**_company_params(), "status": "proposed"}
    )
    assert proposed.status_code == 200, proposed.text
    assert [item["id"] for item in proposed.json()["items"]] == [str(PROPOSED_CLAIM)]


def test_company_documents_require_a_private_document_and_matching_party(company_api):
    client, _, _, document_ids = company_api

    response = client.get("/api/v1/documents", params=_company_params())
    assert response.status_code == 200, response.text
    items = response.json()["items"]
    assert [item["id"] for item in items] == [str(document_ids["accessible"])]
    assert items[0]["subject"] == {"type": "company", "id": str(MANUFACTURER)}
    assert str(document_ids["unlinked"]) not in response.text
    assert str(document_ids["foreign"]) not in response.text
    assert str(document_ids["missing"]) not in response.text


def test_company_evidence_and_file_access_reject_cross_workspace_documents(company_api):
    client, _, _, document_ids = company_api

    evidence = client.get(
        f"/api/v1/evidence/{document_ids['accessible']}", params=_company_params()
    )
    assert evidence.status_code == 200, evidence.text
    assert evidence.json()["id"] == str(document_ids["accessible"])

    foreign_evidence = client.get(
        f"/api/v1/evidence/{document_ids['foreign']}", params=_company_params()
    )
    assert foreign_evidence.status_code == 404
    assert foreign_evidence.json()["error"]["code"] == "not_found"

    good_file = client.get(
        f"/api/v1/companies/{MANUFACTURER}/documents/{document_ids['accessible']}/file"
    )
    assert good_file.status_code == 200
    assert good_file.content.startswith(b"%PDF-1.4")

    foreign_file = client.get(
        f"/api/v1/companies/{MANUFACTURER}/documents/{document_ids['foreign']}/file"
    )
    assert foreign_file.status_code == 404
    assert foreign_file.json()["error"]["code"] == "not_found"

    foreign_version = client.get(
        f"/api/v1/document-versions/{document_ids['foreign']}/file"
    )
    assert foreign_version.status_code == 404
    assert foreign_version.json()["error"]["code"] == "not_found"


def test_company_detail_retains_persisted_identifier_values(company_api):
    client, _, _, _ = company_api

    response = client.get(f"/api/v1/companies/{MANUFACTURER}")
    assert response.status_code == 200, response.text
    assert response.json()["identifiers"] == [
        {
            "scheme": "LEI",
            "jurisdiction": "CN",
            "value": "549300FLOWWORKS001",
            "evidence_id": str(ACCESSIBLE_DOCUMENT),
        },
        {
            "scheme": "registration",
            "jurisdiction": "CN",
            "value": "91310000FLOW001",
            "evidence_id": str(ACCESSIBLE_DOCUMENT),
        },
    ]


def test_product_claims_and_documents_keep_existing_behavior(company_api):
    client, _, _, _ = company_api

    product_claims = client.get(
        "/api/v1/claims",
        params={"subject_type": "product", "subject_id": str(PRODUCT)},
    )
    assert product_claims.status_code == 200
    assert product_claims.json() == {"items": [], "next_cursor": None}

    product_documents = client.get(
        "/api/v1/documents",
        params={"subject_type": "product", "subject_id": str(PRODUCT)},
    )
    assert product_documents.status_code == 200, product_documents.text
    assert product_documents.json()["items"] == [
        {
            "id": str(PRODUCT_DOCUMENT),
            "product_id": str(PRODUCT),
            "document_key": "spec",
            "version": 1,
            "filename": "product-spec.pdf",
            "created_at": "2026-01-01T00:00:00Z",
        }
    ]

