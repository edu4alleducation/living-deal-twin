from __future__ import annotations

import hashlib
from collections.abc import Generator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.auth import Identity, get_current_identity
from app.db.models import ComplianceLibrary, Evidence, FindingEvidence, Workspace
from app.services.compliance_selections import (
    add_saved_reference,
    saved_reference_ids,
)
from tests.test_compliance_search import (
    DEAL_ID,
    FOREIGN_DEAL_ID,
    LEARNED_ROW_ID,
    LEARNED_URL_ID,
    PDF_EVIDENCE_ID,
    SECOND_DEAL_ID,
    SECOND_PRODUCT_ID,
    USER_ID,
    WORKSPACE_A,
    WORKSPACE_B,
    compliance_api,  # noqa: F401
)

pytest_plugins = ["tests.test_compliance_search"]

CATALOG_URL = "https://catalogue.example.test/cert"
CATALOG_ID = "url:" + hashlib.sha256(CATALOG_URL.encode()).hexdigest()
AUTHORITY_URL = "https://authority.example.test/ispm"
AUTHORITY_ID = "url:" + hashlib.sha256(AUTHORITY_URL.encode()).hexdigest()
PDF_ID = "pdf:" + "a" * 64


@pytest.fixture()
def saved_api(request) -> Generator[tuple[TestClient, object, object, FastAPI]]:
    client, engine, factory, app = request.getfixturevalue("compliance_api")
    try:
        yield client, engine, factory, app
    finally:
        app.dependency_overrides.clear()
        engine.dispose()


def test_save_default_general_reference_and_edit_single_multiple_links(saved_api):
    client, _engine, factory, _app = saved_api
    first = client.post(
        "/api/v1/compliance/library/references",
        json={"reference_id": "baseline:v1:DE:machinery:1"},
    )
    assert first.status_code == 200, first.text
    assert first.json()["already_added"] is False
    assert first.json()["item"]["id"] == CATALOG_ID
    assert first.json()["item"]["twins"] == []
    with factory() as db:
        assert CATALOG_ID in saved_reference_ids(db, WORKSPACE_A)
        assert db.get(Workspace, WORKSPACE_A).setup["compliance_document_links"][CATALOG_ID] == []

    single = client.put(
        "/api/v1/compliance/library/references/links",
        json={"reference_id": CATALOG_ID, "twin_ids": [str(DEAL_ID)]},
    )
    assert single.status_code == 200, single.text
    assert [item["id"] for item in single.json()["item"]["twins"]] == [str(DEAL_ID)]

    multiple = client.put(
        "/api/v1/compliance/library/references/links",
        json={
            "reference_id": CATALOG_ID,
            "twin_ids": [str(DEAL_ID), str(SECOND_DEAL_ID)],
        },
    )
    assert multiple.status_code == 200, multiple.text
    assert {item["id"] for item in multiple.json()["item"]["twins"]} == {
        str(DEAL_ID),
        str(SECOND_DEAL_ID),
    }

    already = client.post(
        "/api/v1/compliance/library/references",
        json={"reference_id": CATALOG_ID, "twin_ids": []},
    )
    assert already.status_code == 200, already.text
    assert already.json()["already_added"] is True
    assert {item["id"] for item in already.json()["item"]["twins"]} == {
        str(DEAL_ID),
        str(SECOND_DEAL_ID),
    }


def test_post_additional_links_merges_without_clearing_existing_links(saved_api):
    client, _engine, _factory, _app = saved_api
    created = client.post(
        "/api/v1/compliance/library/references",
        json={"reference_id": AUTHORITY_ID, "twin_ids": [str(DEAL_ID)]},
    )
    assert created.status_code == 200, created.text
    merged = client.post(
        "/api/v1/compliance/library/references",
        json={"reference_id": AUTHORITY_ID, "twin_ids": [str(SECOND_DEAL_ID)]},
    )
    assert merged.status_code == 200, merged.text
    assert merged.json()["already_added"] is True
    assert {item["id"] for item in merged.json()["item"]["twins"]} == {
        str(DEAL_ID),
        str(SECOND_DEAL_ID),
    }


def test_prefixed_learned_row_alias_resolves_without_double_prefix(saved_api):
    client, _engine, _factory, _app = saved_api
    saved = client.post(
        "/api/v1/compliance/library/references",
        json={"reference_id": LEARNED_ROW_ID, "twin_ids": []},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["item"]["id"] == LEARNED_URL_ID
    assert saved.json()["already_added"] is True
    linked = client.put(
        "/api/v1/compliance/library/references/links",
        json={"reference_id": LEARNED_ROW_ID, "twin_ids": [str(DEAL_ID)]},
    )
    assert linked.status_code == 200, linked.text
    assert [twin["id"] for twin in linked.json()["item"]["twins"]] == [str(DEAL_ID)]


def test_legacy_saved_ids_return_canonical_item_and_source_owner_links_are_preserved(saved_api):
    client, _engine, factory, _app = saved_api
    with factory() as db:
        db.get(Workspace, WORKSPACE_A).setup = {
            "compliance_reference_ids": ["baseline:v1:DE:machinery:1"]
        }
        db.commit()

    library = client.get("/api/v1/compliance/library/search", params={"page_size": 50})
    assert library.status_code == 200, library.text
    assert CATALOG_ID in {item["id"] for item in library.json()["items"]}
    assert next(item for item in library.json()["items"] if item["id"] == CATALOG_ID)[
        "in_workspace"
    ] is True

    edited = client.put(
        "/api/v1/compliance/library/references/links",
        json={"reference_id": PDF_ID, "twin_ids": [str(SECOND_DEAL_ID)]},
    )
    assert edited.status_code == 200, edited.text
    item = edited.json()["item"]
    assert [twin["id"] for twin in item["twins"]] == [str(SECOND_DEAL_ID)]
    assert {source["twin_id"] for source in item["sources"]} == {
        str(DEAL_ID),
        str(SECOND_DEAL_ID),
    }


def test_clear_links_on_auto_collected_pdf_is_persisted_without_mutating_proof_graph(saved_api):
    client, _engine, factory, _app = saved_api
    with factory() as db:
        before_evidence = db.get(Evidence, PDF_EVIDENCE_ID)
        before_links = list(
            db.scalars(
                select(FindingEvidence.id).where(
                    FindingEvidence.workspace_id == WORKSPACE_A,
                    FindingEvidence.evidence_id == before_evidence.id,
                )
            )
        )

    cleared = client.put(
        "/api/v1/compliance/library/references/links",
        json={"reference_id": PDF_ID, "twin_ids": []},
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["item"]["twins"] == []

    reloaded = client.get("/api/v1/compliance/library/search", params={"page_size": 50})
    assert reloaded.status_code == 200, reloaded.text
    item = next(item for item in reloaded.json()["items"] if item["id"] == PDF_ID)
    assert item["twins"] == []
    with factory() as db:
        assert db.get(Workspace, WORKSPACE_A).setup["compliance_document_links"][PDF_ID] == []
        after_links = list(
            db.scalars(
                select(FindingEvidence.id).where(
                    FindingEvidence.workspace_id == WORKSPACE_A,
                    FindingEvidence.evidence_id == before_evidence.id,
                )
            )
        )
    assert after_links == before_links

    repeated = client.post(
        "/api/v1/compliance/library/references",
        json={"reference_id": PDF_ID, "twin_ids": []},
    )
    assert repeated.status_code == 200, repeated.text
    assert repeated.json()["already_added"] is True
    assert repeated.json()["item"]["twins"] == []


def test_relinked_document_is_found_by_effective_twin_and_product(saved_api):
    client, _engine, _factory, _app = saved_api
    relinked = client.put(
        "/api/v1/compliance/library/references/links",
        json={"reference_id": PDF_ID, "twin_ids": [str(SECOND_DEAL_ID)]},
    )
    assert relinked.status_code == 200, relinked.text
    assert [twin["id"] for twin in relinked.json()["item"]["twins"]] == [
        str(SECOND_DEAL_ID)
    ]
    filtered = client.get(
        "/api/v1/compliance/library/search",
        params={"twin_id": str(SECOND_DEAL_ID), "product_id": str(SECOND_PRODUCT_ID)},
    )
    assert filtered.status_code == 200, filtered.text
    assert PDF_ID in {item["id"] for item in filtered.json()["items"]}


def test_foreign_or_unknown_twins_and_documents_are_rejected_atomically(saved_api):
    client, _engine, factory, _app = saved_api
    foreign = client.post(
        "/api/v1/compliance/library/references",
        json={"reference_id": AUTHORITY_ID, "twin_ids": [str(FOREIGN_DEAL_ID)]},
    )
    assert foreign.status_code == 404, foreign.text
    unknown_twin = client.put(
        "/api/v1/compliance/library/references/links",
        json={"reference_id": AUTHORITY_ID, "twin_ids": ["70000000-0000-4000-8000-000000000999"]},
    )
    assert unknown_twin.status_code == 404, unknown_twin.text
    unknown_document = client.put(
        "/api/v1/compliance/library/references/links",
        json={"reference_id": "url:" + "f" * 64, "twin_ids": []},
    )
    assert unknown_document.status_code == 404, unknown_document.text
    with factory() as db:
        assert saved_reference_ids(db, WORKSPACE_A) == set()
        assert "compliance_document_links" not in (db.get(Workspace, WORKSPACE_A).setup or {})


def test_viewer_cannot_save_or_edit_links(saved_api):
    client, _engine, factory, app = saved_api
    app.dependency_overrides[get_current_identity] = lambda: Identity(
        USER_ID, WORKSPACE_A, "viewer", "compliance-search-user"
    )
    for response in (
        client.post(
            "/api/v1/compliance/library/references",
            json={"reference_id": AUTHORITY_ID, "twin_ids": []},
        ),
        client.put(
            "/api/v1/compliance/library/references/links",
            json={"reference_id": PDF_ID, "twin_ids": []},
        ),
    ):
        assert response.status_code == 403, response.text
    with factory() as db:
        assert saved_reference_ids(db, WORKSPACE_A) == set()


def test_link_replacement_requires_explicit_twin_ids(saved_api):
    client, _engine, _factory, _app = saved_api
    response = client.put(
        "/api/v1/compliance/library/references/links",
        json={"reference_id": PDF_ID},
    )
    assert response.status_code == 422, response.text


def test_selection_update_preserves_unrelated_workspace_setup(saved_api):
    _client, _engine, factory, _app = saved_api
    setup = {
        "demo_baseline": {"large": ["payload"]},
        "generation": "g-1",
        "compliance_reference_ids": ["baseline:v1:DE:machinery:1"],
    }
    with factory() as db:
        db.get(Workspace, WORKSPACE_A).setup = setup
        db.commit()
        assert add_saved_reference(db, WORKSPACE_A, AUTHORITY_ID) is True
        db.commit()

    with factory() as db:
        assert db.get(Workspace, WORKSPACE_A).setup == {
            **setup,
            "compliance_reference_ids": [
                "baseline:v1:DE:machinery:1",
                AUTHORITY_ID,
            ],
        }
        assert db.get(Workspace, WORKSPACE_B).setup is None


def test_official_pdf_links_are_exact_and_workspace_scoped(saved_api):
    client, _engine, factory, app = saved_api
    source = "https://publisher.example.test/rules"
    with factory.begin() as db:
        db.add(ComplianceLibrary(
            id="baseline:official-pdfs:test", kind="baseline",
            payload={"items": [
                {"id": key, "markets": ["DE", "NL"], "industries": ["machinery"],
                 "title": key, "publisher": "Publisher", "sourceUrl": source,
                 "pdfUrl": f"{source}/{key}.pdf"}
                for key in ("pdf-one", "pdf-two")
            ]},
        ))
    url = "/api/v1/compliance/library/references"
    params = {"official": True, "industry": "machinery", "country": "DE", "q": "pdf-one"}
    result = client.get(url, params=params)
    assert result.status_code == 200, result.text
    [first] = result.json()["items"]
    assert first["reference"]["kind"] == "pdf"
    assert first["twins"] == []
    linked = client.post(url, json={
        "reference_id": first["id"], "twin_ids": [str(DEAL_ID), str(DEAL_ID)],
    })
    assert linked.status_code == 200, linked.text
    assert [item["id"] for item in client.get(url, params=params).json()["items"][0]["twins"]] == [str(DEAL_ID)]
    assert client.get(url, params={**params, "q": "pdf-two"}).json()["items"][0]["twins"] == []
    assert client.get(url, params={**params, "country": "NL"}).json()["items"][0]["id"] == first["id"]
    app.dependency_overrides[get_current_identity] = lambda: Identity(
        USER_ID, WORKSPACE_B, "viewer", "compliance-search-user"
    )
    assert client.get(url, params=params).json()["items"][0]["twins"] == []
