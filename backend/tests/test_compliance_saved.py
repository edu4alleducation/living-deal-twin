from __future__ import annotations

from collections.abc import Generator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.compliance_saved import router
from app.auth import Identity, get_current_identity
from app.db.models import ComplianceLibrary, Workspace
from app.errors import APIError, api_error_handler
from app.services.compliance_selections import add_saved_reference, saved_reference_ids
from tests.test_compliance_search import USER_ID, WORKSPACE_A, WORKSPACE_B

pytest_plugins = ["tests.test_compliance_search"]


BASELINE_REFERENCE_ID = "baseline:v1:DE:machinery:0"


@pytest.fixture()
def saved_api(compliance_api) -> Generator[tuple[TestClient, object, object, FastAPI]]:
    client, engine, factory, app = compliance_api
    app.include_router(router)
    app.add_exception_handler(APIError, api_error_handler)
    try:
        yield client, engine, factory, app
    finally:
        app.dependency_overrides.clear()
        engine.dispose()


def test_saved_baseline_reference_persists_and_is_idempotent(saved_api):
    client, _engine, factory, _app = saved_api

    first = client.post(
        "/api/v1/compliance/library/references",
        json={"reference_id": BASELINE_REFERENCE_ID},
    )
    second = client.post(
        "/api/v1/compliance/library/references",
        json={"reference_id": BASELINE_REFERENCE_ID},
    )

    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text
    assert first.json()["already_added"] is False
    assert second.json()["already_added"] is True
    assert first.json()["item"]["id"] == BASELINE_REFERENCE_ID
    assert first.json()["item"]["in_workspace"] is True
    picker = client.get(
        "/api/v1/compliance/library/references",
        params={"q": "Machinery baseline", "country": "DE", "industry": "machinery"},
    )
    assert picker.status_code == 200, picker.text
    assert picker.json()["total"] == 1
    assert picker.json()["items"][0]["in_workspace"] is True
    with factory() as db:
        assert saved_reference_ids(db, WORKSPACE_A) == {BASELINE_REFERENCE_ID}


def test_saved_reference_preserves_unrelated_workspace_setup(saved_api):
    _client, _engine, factory, _app = saved_api
    setup = {
        "demo_baseline": {"large": ["payload"]},
        "generation": "g-1",
        "compliance_reference_ids": ["baseline:v1:DE:machinery:0"],
    }
    with factory() as db:
        db.get(Workspace, WORKSPACE_A).setup = setup
        db.commit()
        assert add_saved_reference(db, WORKSPACE_A, "baseline:v1:CN:machinery:0") is True
        db.commit()

    with factory() as db:
        assert db.get(Workspace, WORKSPACE_A).setup == {
            **setup,
            "compliance_reference_ids": [
                "baseline:v1:DE:machinery:0",
                "baseline:v1:CN:machinery:0",
            ],
        }


def test_learned_reference_is_already_in_workspace_without_selection_write(saved_api):
    client, _engine, factory, _app = saved_api
    with factory() as db:
        db.add(
            ComplianceLibrary(
                id="own-learned",
                workspace_id=WORKSPACE_A,
                kind="learned",
                payload={
                    "title": "Own learned guidance",
                    "jurisdiction": "DE",
                    "detail": "Workspace guidance",
                },
            )
        )
        db.commit()

    response = client.post(
        "/api/v1/compliance/library/references",
        json={"reference_id": "learned:own-learned"},
    )

    assert response.status_code == 200, response.text
    assert response.json()["already_added"] is True
    assert response.json()["item"]["in_workspace"] is True
    with factory() as db:
        assert db.get(Workspace, WORKSPACE_A).setup is None


def test_unknown_and_foreign_references_are_not_resolvable(saved_api):
    client, _engine, factory, _app = saved_api
    with factory() as db:
        db.add(
            ComplianceLibrary(
                id="foreign-learned",
                workspace_id=WORKSPACE_B,
                kind="learned",
                payload={"title": "Foreign guidance", "jurisdiction": "DE"},
            )
        )
        db.commit()

    for reference_id in ("unknown:reference", "learned:foreign-learned"):
        response = client.post(
            "/api/v1/compliance/library/references",
            json={"reference_id": reference_id},
        )
        assert response.status_code == 404, response.text


def test_viewer_cannot_save_reference(saved_api):
    client, _engine, factory, app = saved_api
    app.dependency_overrides[get_current_identity] = lambda: Identity(
        USER_ID, WORKSPACE_A, "viewer", "compliance-search-user"
    )

    response = client.post(
        "/api/v1/compliance/library/references",
        json={"reference_id": BASELINE_REFERENCE_ID},
    )

    assert response.status_code == 403, response.text
    with factory() as db:
        assert saved_reference_ids(db, WORKSPACE_A) == set()


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"reference_id": ""},
        {"reference_id": "x" * 257},
    ],
)
def test_save_reference_validates_reference_id(saved_api, payload):
    client, _engine, _factory, _app = saved_api

    response = client.post("/api/v1/compliance/library/references", json=payload)

    assert response.status_code == 422, response.text


def test_reference_picker_filters_and_paginates_workspace_references(saved_api):
    client, _engine, factory, _app = saved_api
    with factory() as db:
        db.add_all(
            [
                ComplianceLibrary(
                    id="learned-de",
                    workspace_id=WORKSPACE_A,
                    kind="learned",
                    payload={
                        "title": "German learned guidance",
                        "jurisdiction": "DE",
                        "industry": "machinery",
                        "detail": "German detail",
                    },
                ),
                ComplianceLibrary(
                    id="learned-de-second",
                    workspace_id=WORKSPACE_A,
                    kind="learned",
                    payload={
                        "title": "German second guidance",
                        "jurisdiction": "DE",
                        "industry": "machinery",
                        "detail": "Second detail",
                    },
                ),
                ComplianceLibrary(
                    id="learned-cn",
                    workspace_id=WORKSPACE_A,
                    kind="learned",
                    payload={
                        "title": "China learned guidance",
                        "jurisdiction": "CN",
                        "industry": "machinery",
                        "detail": "China detail",
                    },
                ),
            ]
        )
        db.commit()

    first = client.get(
        "/api/v1/compliance/library/references",
        params={"country": "DE", "industry": "machinery", "page": 1, "page_size": 2},
    )
    second = client.get(
        "/api/v1/compliance/library/references",
        params={"country": "DE", "industry": "machinery", "page": 2, "page_size": 2},
    )
    query = client.get(
        "/api/v1/compliance/library/references",
        params={"q": "second guidance", "country": "DE", "industry": "machinery"},
    )

    assert first.status_code == second.status_code == query.status_code == 200
    assert first.json()["total"] == 3
    assert len(first.json()["items"]) == 2
    assert len(second.json()["items"]) == 1
    assert {item["id"] for item in first.json()["items"]}.isdisjoint(
        {item["id"] for item in second.json()["items"]}
    )
    assert query.json()["total"] == 1
    assert query.json()["items"][0]["id"] == "learned:learned-de-second"


def test_identical_references_across_industries_are_not_repeated_or_saved_twice(saved_api):
    client, _engine, factory, _app = saved_api
    with factory() as db:
        baseline = db.get(ComplianceLibrary, "baseline:v1")
        payload = dict(baseline.payload)
        payload["entries"] = dict(payload["entries"])
        payload["entries"]["DE:electrical"] = list(payload["entries"]["DE:machinery"])
        baseline.payload = payload
        db.commit()
    before = client.get("/api/v1/compliance/library/references", params={"country": "DE"}).json()
    assert before["total"] == 1
    assert (
        client.post(
            "/api/v1/compliance/library/references", json={"reference_id": BASELINE_REFERENCE_ID}
        ).status_code
        == 200
    )
    other_industry = client.get(
        "/api/v1/compliance/library/references", params={"country": "DE", "industry": "electrical"}
    ).json()
    assert other_industry["items"][0]["in_workspace"] is True
    duplicate = client.post(
        "/api/v1/compliance/library/references",
        json={"reference_id": "baseline:v1:DE:electrical:0"},
    )
    assert duplicate.status_code == 200
    assert duplicate.json()["already_added"] is True
    library = client.get(
        "/api/v1/compliance/library/search", params={"q": "Machinery baseline"}
    ).json()
    assert library["total"] == 1
