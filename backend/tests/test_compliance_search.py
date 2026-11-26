from __future__ import annotations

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

WORKSPACE_A = uuid.UUID("10000000-0000-4000-8000-000000000001")
WORKSPACE_B = uuid.UUID("20000000-0000-4000-8000-000000000001")
USER_ID = uuid.UUID("30000000-0000-4000-8000-000000000001")
OUR_COMPANY = uuid.UUID("40000000-0000-4000-8000-000000000001")
BUYER = uuid.UUID("40000000-0000-4000-8000-000000000002")
PRODUCT_ID = uuid.UUID("50000000-0000-4000-8000-000000000001")
DEAL_ID = uuid.UUID("60000000-0000-4000-8000-000000000001")
OPPORTUNITY_ID = uuid.UUID("61000000-0000-4000-8000-000000000001")
FINDING_ID = uuid.UUID("70000000-0000-4000-8000-000000000001")
SECOND_FINDING_ID = uuid.UUID("70000000-0000-4000-8000-000000000002")
CLAUSE_EVIDENCE_ID = uuid.UUID("80000000-0000-4000-8000-000000000001")
PDF_EVIDENCE_ID = uuid.UUID("80000000-0000-4000-8000-000000000002")
EXCERPT_EVIDENCE_ID = uuid.UUID("80000000-0000-4000-8000-000000000003")
RAW_EVIDENCE_ID = uuid.UUID("80000000-0000-4000-8000-000000000004")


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


@pytest.fixture()
def compliance_api(tmp_path: Path) -> Generator[tuple[TestClient, Engine, sessionmaker, FastAPI]]:
    from app.db import workflows as _workflows  # noqa: F401

    engine = __import__("app.db.session", fromlist=["create_db_engine"]).create_db_engine(
        f"sqlite+pysqlite:///{tmp_path / 'compliance-search.sqlite'}"
    )
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)
    timestamp = datetime(2026, 1, 1, tzinfo=UTC)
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
                Product(
                    id=PRODUCT_ID,
                    workspace_id=WORKSPACE_A,
                    manufacturer_company_id=OUR_COMPANY,
                    sku="P-100",
                    name="Fire Pump",
                ),
                SourceSnapshot(
                    id=uuid.UUID("90000000-0000-4000-8000-000000000001"),
                    workspace_id=WORKSPACE_A,
                    source_system="buyer_pdf",
                    external_id="clause",
                    retrieved_at=timestamp,
                    provenance="provided",
                ),
                SourceSnapshot(
                    id=uuid.UUID("90000000-0000-4000-8000-000000000002"),
                    workspace_id=WORKSPACE_A,
                    source_system="uploaded_pdf",
                    external_id="pdf",
                    retrieved_at=timestamp,
                    source_url="https://files.example.test/report.pdf",
                    provenance="live",
                ),
                SourceSnapshot(
                    id=uuid.UUID("90000000-0000-4000-8000-000000000003"),
                    workspace_id=WORKSPACE_A,
                    source_system="eur_lex",
                    external_id="official",
                    retrieved_at=timestamp,
                    source_url="https://eur-lex.europa.eu/example",
                    provenance="provided",
                ),
                SourceSnapshot(
                    id=uuid.UUID("90000000-0000-4000-8000-000000000004"),
                    workspace_id=WORKSPACE_A,
                    source_system="provider",
                    external_id="raw-receipt",
                    retrieved_at=timestamp,
                    provenance="live",
                ),
                Opportunity(
                    id=OPPORTUNITY_ID,
                    workspace_id=WORKSPACE_A,
                    source_system="manual",
                    external_id="opp-1",
                    title="Germany Opportunity",
                    buyer_label="Buyer GmbH",
                    market="Germany",
                    source_snapshot_id=uuid.UUID("90000000-0000-4000-8000-000000000001"),
                    status="open",
                    created_at=timestamp,
                ),
                Deal(
                    id=DEAL_ID,
                    workspace_id=WORKSPACE_A,
                    opportunity_id=OPPORTUNITY_ID,
                    manufacturer_company_id=OUR_COMPANY,
                    product_id=PRODUCT_ID,
                    title="Germany Fire Pump Deal",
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
                Requirement(
                    id=uuid.UUID("92000000-0000-4000-8000-000000000001"),
                    workspace_id=WORKSPACE_A,
                    deal_id=DEAL_ID,
                    type="evidence",
                    label="EU conformity declaration",
                    applicability="applicable",
                    jurisdiction=None,
                    rule_type="certificate",
                    review_status="proposed",
                    clause_evidence_id=CLAUSE_EVIDENCE_ID,
                ),
                Evidence(
                    id=CLAUSE_EVIDENCE_ID,
                    workspace_id=WORKSPACE_A,
                    deal_id=DEAL_ID,
                    source_snapshot_id=uuid.UUID("90000000-0000-4000-8000-000000000001"),
                    quote="Buyer requires EU conformity declaration",
                    summary="Buyer clause",
                    page_index=2,
                    locator=None,
                ),
                Evidence(
                    id=PDF_EVIDENCE_ID,
                    workspace_id=WORKSPACE_A,
                    deal_id=DEAL_ID,
                    source_snapshot_id=uuid.UUID("90000000-0000-4000-8000-000000000002"),
                    quote="CE mark and declaration",
                    summary="Uploaded conformity report",
                    page_index=4,
                    locator=None,
                ),
                Evidence(
                    id=EXCERPT_EVIDENCE_ID,
                    workspace_id=WORKSPACE_A,
                    deal_id=DEAL_ID,
                    source_snapshot_id=uuid.UUID("90000000-0000-4000-8000-000000000003"),
                    quote="Directive 2006/42/EC",
                    summary="EUR-Lex official excerpt",
                    page_index=None,
                    locator="clause",
                ),
                Evidence(
                    id=RAW_EVIDENCE_ID,
                    workspace_id=WORKSPACE_A,
                    deal_id=DEAL_ID,
                    source_snapshot_id=uuid.UUID("90000000-0000-4000-8000-000000000004"),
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
                    deal_id=DEAL_ID,
                    kind="supplier_compliance_evidence",
                    check_key="market_compliance_abcdef",
                    status="met",
                    explanation="Supplier compliance evidence accepted.",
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
                    finding_id=SECOND_FINDING_ID,
                    evidence_id=PDF_EVIDENCE_ID,
                    relation="supports",
                ),
                EvidenceDocument(
                    id=PDF_EVIDENCE_ID,
                    workspace_id=WORKSPACE_A,
                    deal_id=DEAL_ID,
                    digest="a" * 64,
                    filename="conformity.pdf",
                    local_bytes=b"pdf bytes",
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
                                    "source": ["EUR-Lex", "https://eur-lex.europa.eu/example"],
                                }
                            ]
                        },
                    },
                ),
            ]
        )
        db.add(
            FindingEvidence(
                id=uuid.UUID("93000000-0000-4000-8000-000000000003"),
                workspace_id=WORKSPACE_A,
                deal_id=DEAL_ID,
                finding_id=SECOND_FINDING_ID,
                evidence_id=EXCERPT_EVIDENCE_ID,
                relation="supports",
            )
        )
        db.add(
            FindingEvidence(
                id=uuid.UUID("93000000-0000-4000-8000-000000000004"),
                workspace_id=WORKSPACE_A,
                deal_id=DEAL_ID,
                finding_id=SECOND_FINDING_ID,
                evidence_id=RAW_EVIDENCE_ID,
                relation="context",
            )
        )
        db.commit()

    app = FastAPI()
    app.include_router(router)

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


def test_search_scopes_current_compliance_and_hydrates_exact_sources(compliance_api):
    client, _engine, _factory, _app = compliance_api
    response = client.get("/api/v1/compliance/library/search?page_size=50")
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["total"] == 2
    assert {item["finding_key"] for item in payload["items"]} == {
        "market_product_compliance",
        "market_compliance_abcdef",
    }
    requirement = next(
        item for item in payload["items"] if item["finding_key"] == "market_product_compliance"
    )
    assert requirement["country"] == "DE"
    assert requirement["review_status"] is None
    assert requirement["document_type"] is None
    assert {source["id"] for source in requirement["sources"]} == {
        str(CLAUSE_EVIDENCE_ID),
        str(PDF_EVIDENCE_ID),
    }


def test_documents_deduplicate_sources_and_never_select_pdf_bytes(compliance_api):
    client, engine, _factory, _app = compliance_api
    with _queries(engine) as statements:
        response = client.get(
            "/api/v1/compliance/library/search?kind=documents&document_type=uploaded_pdf"
        )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["total"] == 1
    assert len(payload["items"]) == 1
    item = payload["items"][0]
    assert item["kind"] == "document"
    assert item["document_type"] == "uploaded_pdf"
    assert item["review_status"] == "accepted"
    assert item["finding_key"] is None
    assert item["sources"][0]["document_id"] == str(PDF_EVIDENCE_ID)
    assert len(statements) <= 6
    assert all("local_bytes" not in statement.lower() for statement in statements)


@pytest.mark.parametrize("query", ["Fire Pump", "P-100", "Buyer GmbH", "Germany", "CE mark"])
def test_search_query_matches_deal_product_company_twin_and_source_text(compliance_api, query):
    client, _engine, _factory, _app = compliance_api
    response = client.get(f"/api/v1/compliance/library/search?q={query}")
    assert response.status_code == 200, response.text
    assert response.json()["total"] == 2


def test_source_excerpt_filter_keeps_no_url_excerpts(compliance_api):
    client, _engine, _factory, _app = compliance_api
    response = client.get(
        "/api/v1/compliance/library/search?kind=documents&document_type=source_excerpt"
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["total"] == 1
    assert payload["items"][0]["sources"][0]["url"] is None


def test_pagination_is_stable_and_non_overlapping(compliance_api):
    client, _engine, _factory, _app = compliance_api
    first = client.get("/api/v1/compliance/library/search?page=1&page_size=1")
    second = client.get("/api/v1/compliance/library/search?page=2&page_size=1")
    assert first.status_code == second.status_code == 200
    first_ids = {item["id"] for item in first.json()["items"]}
    second_ids = {item["id"] for item in second.json()["items"]}
    assert first.json()["total"] == second.json()["total"] == 2
    assert first_ids.isdisjoint(second_ids)


def test_raw_provider_receipts_are_not_searchable_or_returned(compliance_api):
    client, _engine, _factory, _app = compliance_api
    response = client.get("/api/v1/compliance/library/search?q=raw%20receipt")
    assert response.status_code == 200, response.text
    assert response.json()["total"] == 0
    documents = client.get("/api/v1/compliance/library/search?kind=documents")
    assert documents.status_code == 200, documents.text
    assert all(
        source["id"] != str(RAW_EVIDENCE_ID)
        for item in documents.json()["items"]
        for source in item["sources"]
    )


def test_requirement_document_and_review_filters_match_one_source(compliance_api):
    client, _engine, _factory, _app = compliance_api
    accepted_pdf = client.get(
        "/api/v1/compliance/library/search?document_type=uploaded_pdf&review_status=accepted"
    )
    assert accepted_pdf.status_code == 200, accepted_pdf.text
    assert accepted_pdf.json()["total"] == 2
    wrong_pair = client.get(
        "/api/v1/compliance/library/search?document_type=external_reference&review_status=accepted"
    )
    assert wrong_pair.status_code == 200, wrong_pair.text
    assert wrong_pair.json()["total"] == 0


def test_workspace_identity_and_unknown_foreign_filters_return_no_rows(compliance_api):
    client, _engine, _factory, app = compliance_api
    foreign = uuid.uuid4()
    response = client.get(
        f"/api/v1/compliance/library/search?company_id={foreign}&product_id={foreign}&twin_id={foreign}"
    )
    assert response.status_code == 200, response.text
    assert response.json() == {"items": [], "total": 0, "page": 1, "page_size": 10}

    app.dependency_overrides[get_current_identity] = lambda: Identity(
        USER_ID, WORKSPACE_B, "owner", "compliance-search-user"
    )
    try:
        response = client.get("/api/v1/compliance/library/search")
        assert response.status_code == 200, response.text
        assert response.json()["items"] == []
    finally:
        app.dependency_overrides[get_current_identity] = lambda: Identity(
            USER_ID, WORKSPACE_A, "owner", "compliance-search-user"
        )


def test_combined_filters_pagination_and_workspace_options_are_scoped(compliance_api):
    client, _engine, _factory, _app = compliance_api
    response = client.get(
        f"/api/v1/compliance/library/search?company_id={BUYER}&product_id={PRODUCT_ID}"
        "&twin_id=60000000-0000-4000-8000-000000000001&country=DEU&page=2&page_size=1"
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["total"] == 2
    assert payload["page"] == 2
    assert len(payload["items"]) == 1
    filters = client.get("/api/v1/compliance/library/filters")
    assert filters.status_code == 200, filters.text
    options = filters.json()
    assert {item["id"] for item in options["companies"]} == {str(OUR_COMPANY), str(BUYER)}
    assert options["countries"] == [{"id": "DE", "label": "德国"}]


def test_all_scope_baseline_is_reference_only_and_filterable(compliance_api):
    client, _engine, _factory, _app = compliance_api
    response = client.get(
        "/api/v1/compliance/library/search?scope=all&industry=machinery&country=DE"
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["total"] == 3
    assert sum(item["kind"] == "reference" for item in payload["items"]) == 1
    reference = next(item for item in payload["items"] if item["kind"] == "reference")
    assert reference["reference"]["title"] == "Machinery baseline"
    assert reference["review_status"] is None
    assert reference["finding_key"] is None

    official = client.get(
        "/api/v1/compliance/library/search?scope=all&industry=machinery&country=DE"
        "&document_type=external_reference"
    )
    assert official.status_code == 200, official.text
    assert sum(item["kind"] == "reference" for item in official.json()["items"]) == 1

    uploaded = client.get(
        "/api/v1/compliance/library/search?scope=all&industry=machinery&country=DE"
        "&document_type=uploaded_pdf"
    )
    assert uploaded.status_code == 200, uploaded.text
    assert all(item["kind"] != "reference" for item in uploaded.json()["items"])


@pytest.mark.parametrize("country", ["DE", "AT", "FR"])
def test_learned_eu_references_remain_available_for_member_markets(compliance_api, country):
    client, _engine, factory, _app = compliance_api
    entry = {
        "title": "ISPM 15 packaging",
        "jurisdiction": "EU",
        "scope": "Wood packaging entering the EU",
        "responsibility": "Exporter",
        "detail": "Check the packaging treatment and markings.",
        "documents": ["Packaging treatment record"],
        "source": ["EU reference", "https://europa.eu/packaging"],
    }
    with factory() as db:
        db.add_all(
            [
                ComplianceLibrary(
                    id="learned:eu-a", workspace_id=WORKSPACE_A, kind="learned", payload=entry
                ),
                ComplianceLibrary(
                    id="learned:eu-b",
                    workspace_id=WORKSPACE_B,
                    kind="learned",
                    payload={**entry, "title": "ISPM 15 foreign record"},
                ),
            ]
        )
        db.commit()
    response = client.get(
        "/api/v1/compliance/library/search",
        params={"scope": "all", "country": country, "q": "ISPM"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["total"] == 1
    item = response.json()["items"][0]
    assert item["id"] == "learned:learned:eu-a"
    assert item["country"] == "EU"
    assert item["twin"] is None
    other = client.get("/api/v1/compliance/library/search?scope=all&country=US&q=ISPM")
    assert other.status_code == 200, other.text
    assert other.json()["total"] == 0


def test_document_context_remains_inside_the_selected_country(compliance_api):
    client, _engine, factory, _app = compliance_api
    with factory() as db:
        requirement = db.get(Requirement, uuid.UUID("92000000-0000-4000-8000-000000000001"))
        requirement.jurisdiction = "CN"
        db.commit()
    response = client.get(
        "/api/v1/compliance/library/search",
        params={
            "kind": "documents",
            "country": "DE",
            "document_type": "uploaded_pdf",
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["total"] == 1
    assert response.json()["items"][0]["country"] == "DE"
    assert response.json()["items"][0]["status"] is None


def test_source_url_search_matches_the_visible_source_in_both_views(compliance_api):
    client, _engine, _factory, _app = compliance_api
    for kind, expected in (("requirements", 2), ("documents", 1)):
        response = client.get(
            "/api/v1/compliance/library/search",
            params={
                "kind": kind,
                "q": "https://files.example.test/report.pdf",
            },
        )
        assert response.status_code == 200, response.text
        assert response.json()["total"] == expected


def test_workspace_library_includes_explicitly_saved_references_only(compliance_api):
    client, _engine, factory, _app = compliance_api
    reference_id = "baseline:v1:DE:machinery:0"
    before = client.get("/api/v1/compliance/library/search").json()
    assert reference_id not in {item["id"] for item in before["items"]}
    with factory() as db:
        workspace = db.get(Workspace, WORKSPACE_A)
        workspace.setup = {"compliance_reference_ids": [reference_id]}
        db.commit()
    after = client.get("/api/v1/compliance/library/search").json()
    assert after["total"] == before["total"] + 1
    saved = next(item for item in after["items"] if item["id"] == reference_id)
    assert saved["in_workspace"] is True
    assert saved["status"] is None
    assert saved["sources"][0]["url"] == "https://eur-lex.europa.eu/example"
    linked = client.get(
        "/api/v1/compliance/library/search", params={"twin_id": str(DEAL_ID)}
    ).json()
    assert reference_id not in {item["id"] for item in linked["items"]}


def test_agent_learned_references_are_in_workspace_and_foreign_saves_are_not(compliance_api):
    client, _engine, factory, _app = compliance_api
    with factory() as db:
        db.get(Workspace, WORKSPACE_B).setup = {
            "compliance_reference_ids": ["baseline:v1:DE:machinery:0"]
        }
        db.add(
            ComplianceLibrary(
                id="own-agent-reference",
                workspace_id=WORKSPACE_A,
                kind="learned",
                payload={
                    "key": "packing-guidance",
                    "title": "Agent packing reference",
                    "jurisdiction": "EU",
                    "detail": "Packaging guidance",
                    "source": ["Authority", "https://example.test/guidance"],
                },
            )
        )
        db.add(
            ComplianceLibrary(
                id="foreign-agent-reference",
                workspace_id=WORKSPACE_B,
                kind="learned",
                payload={"key": "foreign", "title": "Foreign reference", "jurisdiction": "EU"},
            )
        )
        db.commit()
    response = client.get("/api/v1/compliance/library/search").json()
    ids = {item["id"] for item in response["items"]}
    assert "learned:own-agent-reference" in ids
    assert "learned:foreign-agent-reference" not in ids
    assert "baseline:v1:DE:machinery:0" not in ids
