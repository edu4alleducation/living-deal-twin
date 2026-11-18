from collections.abc import Iterator
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.providers import get_provider_client, router
from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity, get_current_identity
from app.config import Settings
from app.db.base import Base
from app.db.session import get_db
from app.errors import APIError, api_error_handler
from app.integrations.providers import ProviderClient
from app.seed import SYNTHETIC_DEAL_ID, seed_database


def respond(request: httpx.Request) -> httpx.Response:
    if request.url.host == "api.ted.europa.eu":
        return httpx.Response(
            200,
            json={
                "notices": [
                    {
                        "publication-number": "123456-2026",
                        "notice-title": {"eng": "Supply of flow meters"},
                        "buyer-name": {"eng": ["Azienda Acqua"]},
                    }
                ]
            },
        )
    if request.url.host == "api.gleif.org":
        return httpx.Response(
            200,
            json={
                "data": [
                    {
                        "id": "5299005D0QVF1YVABV06",
                        "attributes": {
                            "entity": {"legalName": {"name": "Azienda Acqua S.p.A."}},
                        },
                    }
                ]
            },
        )
    raise AssertionError("An unexpected provider request was made")


@pytest.fixture
def api() -> Iterator[tuple[TestClient, FastAPI]]:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    with sessions() as db:
        seed_database(db)

    def database() -> Iterator[Session]:
        with sessions() as db:
            yield db

    app = FastAPI()
    app.add_exception_handler(APIError, api_error_handler)
    app.include_router(router)
    app.dependency_overrides[get_db] = database
    app.dependency_overrides[get_current_identity] = lambda: Identity(
        DEMO_USER_ID, DEMO_WORKSPACE_ID, "editor", "demo"
    )
    with httpx.Client(transport=httpx.MockTransport(respond)) as external:
        app.dependency_overrides[get_provider_client] = lambda: ProviderClient(
            external, Settings(_env_file=None)
        )
        with TestClient(app) as client:
            yield client, app
    engine.dispose()


def test_discover_reuses_saved_opportunity_and_source_for_unchanged_notice(api):
    client, _ = api
    first = client.post("/api/v1/discover/search", json={"query": "flow meters"})
    second = client.post("/api/v1/discover/search", json={"query": "flow meters"})
    assert first.status_code == second.status_code == 200
    item = first.json()["items"][0]
    assert item == second.json()["items"][0]
    assert item["provenance"] == "live"
    assert item["source_url"].endswith("/123456-2026")


def test_research_reuses_identical_evidence_without_revising_case_again(api):
    client, _ = api
    url = f"/api/v1/deals/{SYNTHETIC_DEAL_ID}/research"
    first = client.post(url, json={"query": "Azienda Acqua", "providers": ["gleif"]})
    second = client.post(url, json={"query": "Azienda Acqua", "providers": ["gleif"]})
    assert first.status_code == second.status_code == 200
    assert first.json()["revision"] == second.json()["revision"] == 2
    evidence = first.json()["providers"][0]["evidence"][0]
    assert evidence["id"] == second.json()["providers"][0]["evidence"][0]["id"]
    assert evidence["provenance"]["provenance"] == "live"


def test_screening_cannot_read_a_cross_workspace_deal(api):
    client, app = api
    app.dependency_overrides[get_current_identity] = lambda: Identity(
        DEMO_USER_ID, uuid4(), "editor", "demo"
    )
    response = client.post(f"/api/v1/deals/{SYNTHETIC_DEAL_ID}/screen", json={})
    assert response.status_code == 404


def test_screening_credential_absence_does_not_revise_case(api):
    client, _ = api
    response = client.post(f"/api/v1/deals/{SYNTHETIC_DEAL_ID}/screen", json={})
    assert response.status_code == 200
    assert response.json()["revision"] == 1
    assert response.json()["providers"][0]["status"] == "not_configured"
