from __future__ import annotations

import hashlib
import uuid
from collections.abc import Generator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from app.api.compliance_saved import router as saved_router
from app.api.compliance_search import router
from app.auth import Identity, get_current_identity
from app.db.base import Base
from app.db.models import (
    Company,
    ComplianceLibrary,
    Deal,
    DealParty,
    Evidence,
    Finding,
    FindingEvidence,
    Opportunity,
    Product,
    Requirement,
    SourceSnapshot,
    User,
    Workspace,
)
from app.db.session import get_db
from app.db.workflows import EvidenceDocument
from app.errors import APIError, api_error_handler

WORKSPACE_A = uuid.UUID("10000000-0000-4000-8000-000000000001")
WORKSPACE_B = uuid.UUID("20000000-0000-4000-8000-000000000001")
USER_ID = uuid.UUID("30000000-0000-4000-8000-000000000001")
OUR_COMPANY = uuid.UUID("40000000-0000-4000-8000-000000000001")
BUYER = uuid.UUID("40000000-0000-4000-8000-000000000002")
FOREIGN_COMPANY = uuid.UUID("40000000-0000-4000-8000-000000000003")
PRODUCT_ID = uuid.UUID("50000000-0000-4000-8000-000000000001")
SECOND_PRODUCT_ID = uuid.UUID("50000000-0000-4000-8000-000000000002")
FOREIGN_PRODUCT_ID = uuid.UUID("50000000-0000-4000-8000-000000000003")
DEAL_ID = uuid.UUID("60000000-0000-4000-8000-000000000001")
SECOND_DEAL_ID = uuid.UUID("60000000-0000-4000-8000-000000000002")
FOREIGN_DEAL_ID = uuid.UUID("60000000-0000-4000-8000-000000000003")
OPPORTUNITY_ID = uuid.UUID("61000000-0000-4000-8000-000000000001")
SECOND_OPPORTUNITY_ID = uuid.UUID("61000000-0000-4000-8000-000000000002")
FOREIGN_OPPORTUNITY_ID = uuid.UUID("61000000-0000-4000-8000-000000000003")
FINDING_ID = uuid.UUID("70000000-0000-4000-8000-000000000001")
SECOND_FINDING_ID = uuid.UUID("70000000-0000-4000-8000-000000000002")
FOREIGN_FINDING_ID = uuid.UUID("70000000-0000-4000-8000-000000000003")
CLAUSE_EVIDENCE_ID = uuid.UUID("80000000-0000-4000-8000-000000000001")
PDF_EVIDENCE_ID = uuid.UUID("80000000-0000-4000-8000-000000000002")
URL_EVIDENCE_ID = uuid.UUID("80000000-0000-4000-8000-000000000003")
SECOND_PDF_EVIDENCE_ID = uuid.UUID("80000000-0000-4000-8000-000000000004")
SECOND_URL_EVIDENCE_ID = uuid.UUID("80000000-0000-4000-8000-000000000005")
FOREIGN_EVIDENCE_ID = uuid.UUID("80000000-0000-4000-8000-000000000006")
RAW_EVIDENCE_ID = uuid.UUID("80000000-0000-4000-8000-000000000007")

PDF_DIGEST = "a" * 64
SHARED_URL = "https://eur-lex.europa.eu/example"
SHARED_URL_ID = "url:" + hashlib.sha256(SHARED_URL.encode()).hexdigest()
LEARNED_URL_ID = "url:" + hashlib.sha256(b"https://learned.example.test/packing").hexdigest()
EU_LEARNED_URL_ID = "url:" + hashlib.sha256(b"https://learned.example.test/eu").hexdigest()
LEARNED_ROW_ID = "learned:10000000-0000-4000-8000-000000000001:abc123"
NO_URL_REFERENCE_ID = "reference:4ee1827b4ff9a5767cf00e4d3ff0b212b3d18c8f493624156f49045e600d2c10"


@contextmanager
def _queries(engine: Engine):
    statements: list[str] = []

    def capture(_conn, _cursor, statement, _parameters, _context, _executemany):
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", capture)
    try:
        yield statements
    finally:
        event.remove(engine, "before_cursor_execute", capture)


def _snapshot(
    snapshot_id: uuid.UUID,
    workspace_id: uuid.UUID,
    source_system: str,
    external_id: str,
    timestamp: datetime,
    *,
    source_url: str | None = None,
    content_sha256: str | None = None,
) -> SourceSnapshot:
    return SourceSnapshot(
        id=snapshot_id,
        workspace_id=workspace_id,
        source_system=source_system,
        external_id=external_id,
        source_url=source_url,
        content_sha256=content_sha256,
        retrieved_at=timestamp,
        provenance="provided",
    )


@pytest.fixture()
def compliance_api(tmp_path: Path) -> Generator[tuple[TestClient, Engine, sessionmaker, FastAPI]]:
    from app.db import workflows as _workflows  # noqa: F401

    engine = __import__("app.db.session", fromlist=["create_db_engine"]).create_db_engine(
        f"sqlite+pysqlite:///{tmp_path / 'compliance-search.sqlite'}"
    )
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)
    timestamp = datetime(2026, 1, 1, tzinfo=UTC)
    snap_clause = uuid.UUID("90000000-0000-4000-8000-000000000001")
    snap_pdf_a = uuid.UUID("90000000-0000-4000-8000-000000000002")
    snap_url_a = uuid.UUID("90000000-0000-4000-8000-000000000003")
    snap_pdf_b = uuid.UUID("90000000-0000-4000-8000-000000000004")
    snap_url_b = uuid.UUID("90000000-0000-4000-8000-000000000005")
    snap_foreign = uuid.UUID("90000000-0000-4000-8000-000000000006")
    snap_raw = uuid.UUID("90000000-0000-4000-8000-000000000007")
    with factory() as db:
        db.add_all(
            [
                Workspace(id=WORKSPACE_A, name="Workspace A"),
                Workspace(id=WORKSPACE_B, name="Workspace B"),
                User(id=USER_ID, auth_subject="compliance-search-user", display_name="Reader"),
                Company(
                    id=OUR_COMPANY,
                    workspace_id=WORKSPACE_A,
                    legal_name="Our Manufacturer",
                    jurisdiction="CN",
                    is_our_company=True,
                ),
                Company(
                    id=BUYER,
                    workspace_id=WORKSPACE_A,
                    legal_name="Buyer GmbH",
                    jurisdiction="DE",
                ),
                Company(
                    id=FOREIGN_COMPANY,
                    workspace_id=WORKSPACE_B,
                    legal_name="Private Foreign Company",
                    jurisdiction="US",
                ),
                Product(
                    id=PRODUCT_ID,
                    workspace_id=WORKSPACE_A,
                    manufacturer_company_id=OUR_COMPANY,
                    sku="P-100",
                    name="Fire Pump",
                ),
                Product(
                    id=SECOND_PRODUCT_ID,
                    workspace_id=WORKSPACE_A,
                    manufacturer_company_id=OUR_COMPANY,
                    sku="P-200",
                    name="Heat Pump",
                ),
                Product(
                    id=FOREIGN_PRODUCT_ID,
                    workspace_id=WORKSPACE_B,
                    manufacturer_company_id=FOREIGN_COMPANY,
                    sku="F-100",
                    name="Foreign Pump",
                ),
                _snapshot(snap_clause, WORKSPACE_A, "buyer_pdf", "clause", timestamp),
                _snapshot(
                    snap_pdf_a,
                    WORKSPACE_A,
                    "uploaded_pdf",
                    "pdf-a",
                    timestamp,
                    source_url="https://files.example.test/report.pdf#page=1",
                ),
                _snapshot(
                    snap_url_a,
                    WORKSPACE_A,
                    "eur_lex",
                    "official-a",
                    timestamp,
                    source_url=SHARED_URL + "#fragment-a",
                ),
                _snapshot(
                    snap_pdf_b,
                    WORKSPACE_A,
                    "uploaded_pdf",
                    "pdf-b",
                    timestamp,
                    source_url="https://files.example.test/report.pdf#page=2",
                ),
                _snapshot(
                    snap_url_b,
                    WORKSPACE_A,
                    "learned_source",
                    "official-b",
                    timestamp,
                    source_url=SHARED_URL + "#fragment-b",
                ),
                _snapshot(
                    snap_foreign,
                    WORKSPACE_B,
                    "foreign_source",
                    "foreign",
                    timestamp,
                    source_url="https://private.example.test/secret",
                ),
                _snapshot(snap_raw, WORKSPACE_A, "provider", "raw-receipt", timestamp),
                Opportunity(
                    id=OPPORTUNITY_ID,
                    workspace_id=WORKSPACE_A,
                    source_system="manual",
                    external_id="opp-a",
                    title="Germany Opportunity",
                    buyer_label="Buyer GmbH",
                    market="Germany",
                    source_snapshot_id=snap_clause,
                    status="open",
                    created_at=timestamp,
                ),
                Opportunity(
                    id=SECOND_OPPORTUNITY_ID,
                    workspace_id=WORKSPACE_A,
                    source_system="manual",
                    external_id="opp-b",
                    title="Germany Heat Opportunity",
                    buyer_label="Buyer GmbH",
                    market="DE",
                    source_snapshot_id=snap_clause,
                    status="open",
                    created_at=timestamp,
                ),
                Opportunity(
                    id=FOREIGN_OPPORTUNITY_ID,
                    workspace_id=WORKSPACE_B,
                    source_system="private",
                    external_id="opp-foreign",
                    title="Private Foreign Opportunity",
                    buyer_label="Private Foreign Company",
                    market="US",
                    source_snapshot_id=snap_foreign,
                    status="open",
                    created_at=timestamp,
                ),
                Deal(
                    id=DEAL_ID,
                    workspace_id=WORKSPACE_A,
                    opportunity_id=OPPORTUNITY_ID,
                    manufacturer_company_id=OUR_COMPANY,
                    product_id=PRODUCT_ID,
                    title="Germany Fire Pump Twin",
                    revision=1,
                    lifecycle_state="active",
                    commercial_stage="evaluating",
                    created_by=USER_ID,
                    created_at=timestamp,
                    updated_at=timestamp,
                ),
                Deal(
                    id=SECOND_DEAL_ID,
                    workspace_id=WORKSPACE_A,
                    opportunity_id=SECOND_OPPORTUNITY_ID,
                    manufacturer_company_id=OUR_COMPANY,
                    product_id=SECOND_PRODUCT_ID,
                    title="Germany Heat Pump Twin",
                    revision=1,
                    lifecycle_state="active",
                    commercial_stage="evaluating",
                    created_by=USER_ID,
                    created_at=timestamp,
                    updated_at=timestamp,
                ),
                Deal(
                    id=FOREIGN_DEAL_ID,
                    workspace_id=WORKSPACE_B,
                    opportunity_id=FOREIGN_OPPORTUNITY_ID,
                    manufacturer_company_id=FOREIGN_COMPANY,
                    product_id=FOREIGN_PRODUCT_ID,
                    title="Private Foreign Twin",
                    revision=1,
                    lifecycle_state="active",
                    commercial_stage="evaluating",
                    created_by=USER_ID,
                    created_at=timestamp,
                    updated_at=timestamp,
                ),
            ]
        )
        db.flush()
        db.add_all(
            [
                DealParty(
                    id=uuid.UUID("91000000-0000-4000-8000-000000000001"),
                    workspace_id=WORKSPACE_A,
                    deal_id=DEAL_ID,
                    company_id=BUYER,
                    role="buyer",
                ),
                DealParty(
                    id=uuid.UUID("91000000-0000-4000-8000-000000000002"),
                    workspace_id=WORKSPACE_A,
                    deal_id=SECOND_DEAL_ID,
                    company_id=BUYER,
                    role="buyer",
                ),
                Requirement(
                    id=uuid.UUID("92000000-0000-4000-8000-000000000001"),
                    workspace_id=WORKSPACE_A,
                    deal_id=DEAL_ID,
                    type="evidence",
                    label="EU conformity declaration",
                    applicability="applicable",
                    jurisdiction="DE",
                    rule_type="certificate",
                    review_status="proposed",
                    clause_evidence_id=CLAUSE_EVIDENCE_ID,
                ),
                Evidence(
                    id=CLAUSE_EVIDENCE_ID,
                    workspace_id=WORKSPACE_A,
                    deal_id=DEAL_ID,
                    source_snapshot_id=snap_clause,
                    quote="Buyer requires EU conformity declaration",
                    summary="Buyer clause",
                    page_index=2,
                ),
                Evidence(
                    id=PDF_EVIDENCE_ID,
                    workspace_id=WORKSPACE_A,
                    deal_id=DEAL_ID,
                    source_snapshot_id=snap_pdf_a,
                    quote="CE mark and declaration for fire pump",
                    summary="Uploaded conformity report",
                    page_index=4,
                ),
                Evidence(
                    id=URL_EVIDENCE_ID,
                    workspace_id=WORKSPACE_A,
                    deal_id=DEAL_ID,
                    source_snapshot_id=snap_url_a,
                    quote="Directive 2006/42/EC",
                    summary="EUR-Lex official excerpt",
                    page_index=7,
                    locator="clause",
                ),
                Evidence(
                    id=SECOND_PDF_EVIDENCE_ID,
                    workspace_id=WORKSPACE_A,
                    deal_id=SECOND_DEAL_ID,
                    source_snapshot_id=snap_pdf_b,
                    quote="CE mark and declaration for heat pump",
                    summary="Shared conformity report copy",
                    page_index=5,
                ),
                Evidence(
                    id=SECOND_URL_EVIDENCE_ID,
                    workspace_id=WORKSPACE_A,
                    deal_id=SECOND_DEAL_ID,
                    source_snapshot_id=snap_url_b,
                    quote="Directive 2006/42/EC applies to heat pump",
                    summary="EUR-Lex shared excerpt",
                    page_index=8,
                ),
                Evidence(
                    id=FOREIGN_EVIDENCE_ID,
                    workspace_id=WORKSPACE_B,
                    deal_id=FOREIGN_DEAL_ID,
                    source_snapshot_id=snap_foreign,
                    quote="Private foreign requirement",
                    summary="Foreign private evidence",
                ),
                Evidence(
                    id=RAW_EVIDENCE_ID,
                    workspace_id=WORKSPACE_A,
                    deal_id=DEAL_ID,
                    source_snapshot_id=snap_raw,
                    quote="provider raw receipt must not be exposed",
                    summary="provider raw receipt",
                    locator="provider_api_response",
                ),
                Finding(
                    id=FINDING_ID,
                    workspace_id=WORKSPACE_A,
                    deal_id=DEAL_ID,
                    requirement_id=uuid.UUID("92000000-0000-4000-8000-000000000001"),
                    kind="requirement",
                    check_key="market_product_compliance",
                    status="unresolved",
                    explanation="Conformity documents remain unresolved.",
                    evaluated_at=timestamp,
                    created_revision=1,
                    is_current=True,
                ),
                Finding(
                    id=SECOND_FINDING_ID,
                    workspace_id=WORKSPACE_A,
                    deal_id=SECOND_DEAL_ID,
                    kind="supplier_compliance_evidence",
                    check_key="market_compliance_heat",
                    status="met",
                    explanation="Supplier compliance evidence accepted.",
                    evaluated_at=timestamp,
                    created_revision=1,
                    is_current=True,
                ),
                Finding(
                    id=FOREIGN_FINDING_ID,
                    workspace_id=WORKSPACE_B,
                    deal_id=FOREIGN_DEAL_ID,
                    kind="supplier_compliance_evidence",
                    check_key="market_compliance_foreign",
                    status="met",
                    explanation="Foreign private compliance evidence.",
                    evaluated_at=timestamp,
                    created_revision=1,
                    is_current=True,
                ),
                FindingEvidence(
                    id=uuid.UUID("93000000-0000-4000-8000-000000000001"),
                    workspace_id=WORKSPACE_A,
                    deal_id=DEAL_ID,
                    finding_id=FINDING_ID,
                    evidence_id=PDF_EVIDENCE_ID,
                    relation="supports",
                ),
                FindingEvidence(
                    id=uuid.UUID("93000000-0000-4000-8000-000000000002"),
                    workspace_id=WORKSPACE_A,
                    deal_id=DEAL_ID,
                    finding_id=FINDING_ID,
                    evidence_id=URL_EVIDENCE_ID,
                    relation="supports",
                ),
                FindingEvidence(
                    id=uuid.UUID("93000000-0000-4000-8000-000000000003"),
                    workspace_id=WORKSPACE_A,
                    deal_id=SECOND_DEAL_ID,
                    finding_id=SECOND_FINDING_ID,
                    evidence_id=SECOND_PDF_EVIDENCE_ID,
                    relation="supports",
                ),
                FindingEvidence(
                    id=uuid.UUID("93000000-0000-4000-8000-000000000004"),
                    workspace_id=WORKSPACE_A,
                    deal_id=SECOND_DEAL_ID,
                    finding_id=SECOND_FINDING_ID,
                    evidence_id=SECOND_URL_EVIDENCE_ID,
                    relation="supports",
                ),
                FindingEvidence(
                    id=uuid.UUID("93000000-0000-4000-8000-000000000005"),
                    workspace_id=WORKSPACE_B,
                    deal_id=FOREIGN_DEAL_ID,
                    finding_id=FOREIGN_FINDING_ID,
                    evidence_id=FOREIGN_EVIDENCE_ID,
                    relation="supports",
                ),
                FindingEvidence(
                    id=uuid.UUID("93000000-0000-4000-8000-000000000006"),
                    workspace_id=WORKSPACE_A,
                    deal_id=DEAL_ID,
                    finding_id=FINDING_ID,
                    evidence_id=RAW_EVIDENCE_ID,
                    relation="context",
                ),
                EvidenceDocument(
                    id=PDF_EVIDENCE_ID,
                    workspace_id=WORKSPACE_A,
                    deal_id=DEAL_ID,
                    digest=PDF_DIGEST,
                    filename="conformity-fire.pdf",
                    local_bytes=b"pdf bytes fire",
                    review_state="accepted",
                ),
                EvidenceDocument(
                    id=SECOND_PDF_EVIDENCE_ID,
                    workspace_id=WORKSPACE_A,
                    deal_id=SECOND_DEAL_ID,
                    digest=PDF_DIGEST,
                    filename="conformity-heat.pdf",
                    local_bytes=b"pdf bytes heat",
                    review_state="accepted",
                ),
                ComplianceLibrary(
                    id="baseline:v1",
                    workspace_id=None,
                    kind="baseline",
                    payload={
                        "reviewedOn": "2026-11-22",
                        "entries": {
                            "DE:machinery": [
                                {
                                    "title": "Machinery baseline",
                                    "scope": "EU machinery",
                                    "responsibility": "Manufacturer",
                                    "detail": "Official machinery guidance",
                                    "documents": ["Declaration"],
                                    "source": ["EUR-Lex", SHARED_URL + "#catalogue"],
                                },
                                {
                                    "title": "General German certificate",
                                    "scope": "German certificate",
                                    "responsibility": "Manufacturer",
                                    "detail": "Stored catalogue authority reference",
                                    "documents": ["Certificate"],
                                    "source": ["German authority", "https://catalogue.example.test/cert"],
                                },
                                {
                                    "title": "No URL baseline",
                                    "scope": "Stored baseline without a URL",
                                    "responsibility": "Manufacturer",
                                    "detail": "Stable identity fixture",
                                    "documents": ["Baseline record"],
                                    "source": ["Stored authority"],
                                    "kind": "baseline-rule",
                                },
                            ]
                        },
                    },
                ),
                ComplianceLibrary(
                    id="authority:packing",
                    workspace_id=None,
                    kind="authority",
                    payload={
                        "title": "ISPM packing authority",
                        "jurisdiction": "DE",
                        "industry": "machinery",
                        "detail": "Stored authority record",
                        "source": ["Authority", "https://authority.example.test/ispm"],
                    },
                ),
                ComplianceLibrary(
                    id="authority:shared",
                    workspace_id=None,
                    kind="authority",
                    payload={
                        "title": "Authority duplicate of machinery baseline",
                        "jurisdiction": "DE",
                        "industry": "machinery",
                        "detail": "Less rich duplicate authority record",
                        "source": ["Authority", SHARED_URL + "#authority"],
                    },
                ),
                ComplianceLibrary(
                    id=LEARNED_ROW_ID,
                    workspace_id=WORKSPACE_A,
                    kind="learned",
                    payload={
                        "title": "Own learned packing guidance",
                        "jurisdiction": "DE",
                        "industry": "machinery",
                        "detail": "Learned workspace guidance",
                        "source": ["Workspace researcher", "https://learned.example.test/packing"],
                    },
                ),
                ComplianceLibrary(
                    id="learned-eu",
                    workspace_id=WORKSPACE_A,
                    kind="learned",
                    payload={
                        "title": "Own EU learned guidance",
                        "jurisdiction": "EU",
                        "industry": "machinery",
                        "detail": "EU-wide workspace guidance",
                        "source": ["Workspace researcher", "https://learned.example.test/eu"],
                    },
                ),
                ComplianceLibrary(
                    id="learned-foreign",
                    workspace_id=WORKSPACE_B,
                    kind="learned",
                    payload={
                        "title": "Foreign private guidance",
                        "jurisdiction": "US",
                        "industry": "machinery",
                        "detail": "Should never cross workspace boundary",
                        "source": ["Foreign", "https://private.example.test/guidance"],
                    },
                ),
            ]
        )
        db.commit()

    app = FastAPI()
    app.include_router(router)
    app.include_router(saved_router)
    app.add_exception_handler(APIError, api_error_handler)

    def override_db() -> Generator[Session]:
        with factory() as session:
            yield session

    def identity() -> Identity:
        return Identity(USER_ID, WORKSPACE_A, "owner", "compliance-search-user")

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_identity] = identity
    try:
        yield TestClient(app), engine, factory, app
    finally:
        app.dependency_overrides.clear()
        engine.dispose()


def _item(payload: dict, canonical_id: str) -> dict:
    return next(item for item in payload["items"] if item["id"] == canonical_id)


def test_search_returns_document_only_shape_and_rejects_global_scope(compliance_api):
    client, _engine, _factory, _app = compliance_api
    response = client.get("/api/v1/compliance/library/search?page_size=50")
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["total"] == 5
    expected_keys = {
        "id",
        "title",
        "description",
        "document_type",
        "countries",
        "twins",
        "products",
        "companies",
        "sources",
        "reference",
        "in_workspace",
    }
    assert all(set(item) == expected_keys for item in payload["items"])
    assert all(item["in_workspace"] for item in payload["items"])
    assert all("finding_key" not in item and "status" not in item for item in payload["items"])

    global_scope = client.get("/api/v1/compliance/library/search?scope=all")
    assert global_scope.status_code == 400, global_scope.text
    assert global_scope.json()["error"]["code"] == "invalid_parameter"


def test_documents_deduplicate_shared_pdf_and_url_with_all_source_owner_twins(compliance_api):
    client, engine, _factory, _app = compliance_api
    with _queries(engine) as statements:
        response = client.get("/api/v1/compliance/library/search?page_size=50")
    assert response.status_code == 200, response.text
    payload = response.json()
    pdf = _item(payload, f"pdf:{PDF_DIGEST}")
    url = _item(payload, SHARED_URL_ID)
    assert {twin["id"] for twin in pdf["twins"]} == {str(DEAL_ID), str(SECOND_DEAL_ID)}
    assert {twin["id"] for twin in url["twins"]} == {str(DEAL_ID), str(SECOND_DEAL_ID)}
    assert {source["twin_id"] for source in pdf["sources"]} == {
        str(DEAL_ID),
        str(SECOND_DEAL_ID),
    }
    assert {str(DEAL_ID), str(SECOND_DEAL_ID)} <= {
        source["twin_id"] for source in url["sources"] if source["twin_id"]
    }
    assert pdf["document_type"] == "uploaded_pdf"
    assert url["document_type"] == "external_reference"
    assert url["title"] == "Machinery baseline"
    assert url["reference"]["title"] == "Machinery baseline"
    assert all("local_bytes" not in statement.lower() for statement in statements)
    assert len(statements) <= 10


def test_search_filters_and_filter_options_are_scoped_to_collected_documents(compliance_api):
    client, _engine, _factory, _app = compliance_api
    filtered = client.get(
        "/api/v1/compliance/library/search",
        params={"twin_id": str(SECOND_DEAL_ID), "product_id": str(SECOND_PRODUCT_ID)},
    )
    assert filtered.status_code == 200, filtered.text
    assert filtered.json()["total"] == 2
    assert all(
        str(SECOND_DEAL_ID) in {twin["id"] for twin in item["twins"]}
        for item in filtered.json()["items"]
    )

    filters = client.get("/api/v1/compliance/library/filters")
    assert filters.status_code == 200, filters.text
    options = filters.json()
    assert {item["id"] for item in options["twins"]} == {
        str(DEAL_ID),
        str(SECOND_DEAL_ID),
    }
    assert str(FOREIGN_DEAL_ID) not in {item["id"] for item in options["twins"]}
    assert options["countries"] == [
        {"id": "DE", "label": "德国"},
        {"id": "EU", "label": "欧盟"},
    ]


def test_reference_search_is_explicit_full_stored_corpus_and_workspace_private(compliance_api):
    client, _engine, _factory, _app = compliance_api
    empty = client.get("/api/v1/compliance/library/references")
    assert empty.status_code == 200, empty.text
    assert empty.json() == {"items": [], "total": 0, "page": 1, "page_size": 10}

    by_country = client.get(
        "/api/v1/compliance/library/references", params={"country": "DE", "page_size": 50}
    )
    assert by_country.status_code == 200, by_country.text
    ids = {item["id"] for item in by_country.json()["items"]}
    assert LEARNED_URL_ID in ids
    assert not any(
        item["title"] == "Foreign private guidance" for item in by_country.json()["items"]
    )
    assert any(item["reference"] for item in by_country.json()["items"])
    assert SHARED_URL_ID in ids

    no_url = client.get(
        "/api/v1/compliance/library/references",
        params={"q": "No URL baseline"},
    )
    assert no_url.status_code == 200, no_url.text
    assert [item["id"] for item in no_url.json()["items"]] == [NO_URL_REFERENCE_ID]

    by_industry = client.get(
        "/api/v1/compliance/library/references",
        params={"industry": "machinery", "q": "authority"},
    )
    assert by_industry.status_code == 200, by_industry.text
    assert by_industry.json()["total"] >= 1


def test_eu_references_match_member_country_in_team_and_corpus(compliance_api):
    client, _engine, _factory, _app = compliance_api
    team = client.get(
        "/api/v1/compliance/library/search",
        params={"country": "DE", "page_size": 50},
    )
    assert team.status_code == 200, team.text
    assert EU_LEARNED_URL_ID in {item["id"] for item in team.json()["items"]}
    corpus = client.get(
        "/api/v1/compliance/library/references",
        params={"country": "DE", "q": "EU-wide"},
    )
    assert corpus.status_code == 200, corpus.text
    assert [item["id"] for item in corpus.json()["items"]] == [EU_LEARNED_URL_ID]


def test_search_query_matches_stored_source_text_without_provider_or_raw_receipts(compliance_api):
    client, _engine, _factory, _app = compliance_api
    response = client.get(
        "/api/v1/compliance/library/search", params={"q": "CE mark and declaration"}
    )
    assert response.status_code == 200, response.text
    assert response.json()["total"] == 1
    raw = client.get("/api/v1/compliance/library/search", params={"q": "raw receipt"})
    assert raw.status_code == 200, raw.text
    assert raw.json()["total"] == 0


def test_historical_compliance_evidence_remains_collected_after_finding_is_superseded(
    compliance_api,
):
    client, _engine, factory, _app = compliance_api
    with factory() as db:
        db.get(Finding, FINDING_ID).is_current = False
        db.commit()
    response = client.get("/api/v1/compliance/library/search", params={"page_size": 50})
    assert response.status_code == 200, response.text
    assert PDF_DIGEST in " ".join(item["id"] for item in response.json()["items"])


def test_workspace_shows_accepted_trade_pdfs_linked_to_the_market(compliance_api):
    client, _engine, factory, _app = compliance_api
    digest = "c" * 64
    with factory.begin() as db:
        finding = db.get(Finding, FINDING_ID)
        finding.check_key = "market_import"
        finding.kind = "import"
        finding.status = "met"
        db.get(Requirement, finding.requirement_id).jurisdiction = "SG"
        doc = db.get(EvidenceDocument, PDF_EVIDENCE_ID)
        doc.digest = digest
        doc.filename = "singapore-import.pdf"
    path = "/api/v1/compliance/library/search"
    params = {"country": "SG", "page_size": 50}
    response = client.get(path, params=params)
    assert response.status_code == 200, response.text
    matches = response.json()["items"]
    assert [item["id"] for item in matches] == [f"pdf:{digest}"]
    assert matches[0]["title"] == "singapore-import.pdf"
    assert [item["id"] for item in matches[0]["twins"]] == [str(DEAL_ID)]

    with factory.begin() as db:
        db.get(EvidenceDocument, PDF_EVIDENCE_ID).review_state = "rejected"
    assert client.get(path, params=params).json()["items"] == []
    with factory.begin() as db:
        db.get(EvidenceDocument, PDF_EVIDENCE_ID).review_state = "accepted"
        db.get(Finding, FINDING_ID).is_current = False
    assert client.get(path, params=params).json()["items"] == []
