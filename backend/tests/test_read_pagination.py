from __future__ import annotations

import uuid
from collections.abc import Generator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from app.auth import Identity, get_current_identity
from app.db.base import Base
from app.db.models import (
    Action,
    Company,
    Deal,
    DealEvent,
    DealParty,
    Evidence,
    Opportunity,
    SourceSnapshot,
    User,
    Workspace,
)
from app.db.session import get_db
from app.main import app

WORKSPACE_A = uuid.UUID("10000000-0000-4000-8000-000000000001")
WORKSPACE_B = uuid.UUID("20000000-0000-4000-8000-000000000001")
USER_ID = uuid.UUID("30000000-0000-4000-8000-000000000001")
MANUFACTURER_A = uuid.UUID("40000000-0000-4000-8000-000000000001")
MANUFACTURER_B = uuid.UUID("40000000-0000-4000-8000-000000000002")
DEAL_START = uuid.UUID("50000000-0000-4000-8000-000000000001")
COMPANY_START = uuid.UUID("60000000-0000-4000-8000-000000000001")
EVENT_START = uuid.UUID("70000000-0000-4000-8000-000000000001")


def _id(seed: uuid.UUID, offset: int) -> uuid.UUID:
    return uuid.UUID(int=seed.int + offset)


def _deal(
    deal_id: uuid.UUID,
    workspace_id: uuid.UUID,
    manufacturer_id: uuid.UUID,
    updated_at: datetime,
    *,
    title: str,
    status: str = "active",
    stage: str = "evaluating",
) -> Deal:
    return Deal(
        id=deal_id,
        workspace_id=workspace_id,
        opportunity_id=None,
        manufacturer_company_id=manufacturer_id,
        product_id=None,
        title=title,
        revision=1,
        lifecycle_state=status,
        commercial_stage=stage,
        recommendation_state="investigate",
        recommendation_summary="Review this case.",
        recommendation_main_blocker="More evidence is needed.",
        created_by=USER_ID,
        created_at=updated_at,
        updated_at=updated_at,
    )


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
def read_api(tmp_path: Path) -> Generator[tuple[TestClient, Engine, uuid.UUID, list[uuid.UUID]]]:
    database_url = f"sqlite+pysqlite:///{tmp_path / 'read-pagination.sqlite'}"
    from app.db import workflows as _workflows  # noqa: F401
    from app.db.session import create_db_engine
    from app.integrations import feishu_models as _feishu_models  # noqa: F401

    engine = create_db_engine(database_url)
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)
    base_time = datetime(2026, 1, 1, 12, tzinfo=UTC)
    deal_ids: list[uuid.UUID] = []

    with factory() as db:
        db.add_all(
            [
                Workspace(id=WORKSPACE_A, name="Workspace A"),
                Workspace(id=WORKSPACE_B, name="Workspace B"),
                User(id=USER_ID, auth_subject="read-pagination-user", display_name="Reader"),
                Company(
                    id=MANUFACTURER_A,
                    workspace_id=WORKSPACE_A,
                    legal_name="Our Manufacturer A",
                    jurisdiction="CN",
                    is_our_company=True,
                ),
                Company(
                    id=MANUFACTURER_B,
                    workspace_id=WORKSPACE_B,
                    legal_name="Our Manufacturer B",
                    jurisdiction="CN",
                    is_our_company=True,
                ),
            ]
        )
        snapshot_id = uuid.UUID("80000000-0000-4000-8000-000000000001")
        opportunity_id = uuid.UUID("81000000-0000-4000-8000-000000000001")
        db.add(
            SourceSnapshot(
                id=snapshot_id,
                workspace_id=WORKSPACE_A,
                source_system="test",
                external_id="read-pagination-source",
                retrieved_at=base_time,
                provenance="synthetic",
            )
        )
        db.add(
            Opportunity(
                id=opportunity_id,
                workspace_id=WORKSPACE_A,
                source_system="test",
                external_id="read-pagination-opportunity",
                title="Read pagination opportunity",
                buyer_label="Buyer Equal",
                counterparty_role="buyer",
                source_snapshot_id=snapshot_id,
                status="open",
                created_at=base_time,
            )
        )
        db.flush()

        for index in range(17):
            deal_id = _id(DEAL_START, index)
            company_id = _id(COMPANY_START, index)
            buyer_name = "Buyer Equal" if index < 3 else f"Buyer {index:02d}"
            status = "archived" if index in {5, 11} else "active"
            stage = "won" if index in {2, 8} else "evaluating"
            deal = _deal(
                deal_id,
                WORKSPACE_A,
                MANUFACTURER_A,
                base_time,
                title=f"Deal {index:02d}" if index != 4 else "Target filtered deal",
                status=status,
                stage=stage,
            )
            if index == 0:
                deal.opportunity_id = opportunity_id
            buyer = Company(
                id=company_id,
                workspace_id=WORKSPACE_A,
                legal_name=buyer_name,
                jurisdiction="DE",
                is_our_company=False,
            )
            db.add_all(
                [
                    deal,
                    buyer,
                    DealParty(
                        id=_id(uuid.UUID("82000000-0000-4000-8000-000000000001"), index * 2),
                        workspace_id=WORKSPACE_A,
                        deal_id=deal_id,
                        company_id=MANUFACTURER_A,
                        role="manufacturer",
                    ),
                    DealParty(
                        id=_id(uuid.UUID("82000000-0000-4000-8000-000000000001"), index * 2 + 1),
                        workspace_id=WORKSPACE_A,
                        deal_id=deal_id,
                        company_id=company_id,
                        role="buyer",
                    ),
                ]
            )
            if index == 0:
                db.add(
                    Evidence(
                        id=uuid.UUID("83000000-0000-4000-8000-000000000001"),
                        workspace_id=WORKSPACE_A,
                        deal_id=deal_id,
                        source_snapshot_id=snapshot_id,
                        summary="Source summary",
                        locator="source",
                    )
                )
                db.add(
                    Action(
                        id=uuid.UUID("84000000-0000-4000-8000-000000000001"),
                        workspace_id=WORKSPACE_A,
                        deal_id=deal_id,
                        finding_id=None,
                        title="Review buyer terms",
                        action_type="screening_review",
                        state="open",
                        dedupe_key="read-pagination-action",
                    )
                )
                db.add(
                    DealParty(
                        id=uuid.UUID("82000000-0000-4000-8000-000000000100"),
                        workspace_id=WORKSPACE_A,
                        deal_id=deal_id,
                        company_id=company_id,
                        role="partner",
                    )
                )
                for event_index in range(5):
                    db.add(
                        DealEvent(
                            id=_id(EVENT_START, event_index),
                            workspace_id=WORKSPACE_A,
                            deal_id=deal_id,
                            revision=event_index + 1,
                            sequence=1,
                            kind=f"test.event.{event_index}",
                            actor_id=USER_ID,
                            payload_json={"index": event_index},
                            occurred_at=base_time,
                        )
                    )
            deal_ids.append(deal_id)

        foreign_deal_id = uuid.UUID("51000000-0000-4000-8000-000000000001")
        foreign_company_id = uuid.UUID("61000000-0000-4000-8000-000000000001")
        db.add_all(
            [
                _deal(
                    foreign_deal_id,
                    WORKSPACE_B,
                    MANUFACTURER_B,
                    base_time + timedelta(days=1),
                    title="Foreign deal",
                ),
                Company(
                    id=foreign_company_id,
                    workspace_id=WORKSPACE_B,
                    legal_name="Foreign Buyer",
                    jurisdiction="US",
                    is_our_company=False,
                ),
                DealParty(
                    id=uuid.UUID("82000000-0000-4000-8000-000000000101"),
                    workspace_id=WORKSPACE_B,
                    deal_id=foreign_deal_id,
                    company_id=foreign_company_id,
                    role="buyer",
                ),
            ]
        )
        db.commit()

    def override_db() -> Generator[Session]:
        with factory() as session:
            yield session

    def identity() -> Identity:
        return Identity(
            user_id=USER_ID,
            workspace_id=WORKSPACE_A,
            role="owner",
            auth_subject="read-pagination-user",
        )

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_identity] = identity
    try:
        yield TestClient(app), engine, deal_ids[0], deal_ids
    finally:
        app.dependency_overrides.clear()
        engine.dispose()


def test_deals_paginate_without_duplicates_when_updated_at_is_equal(read_api) -> None:
    client, _engine, _first_deal_id, deal_ids = read_api

    seen: list[str] = []
    cursor = None
    while True:
        query = "limit=2" + (f"&cursor={cursor}" if cursor else "")
        response = client.get(f"/api/v1/deals?{query}")
        assert response.status_code == 200, response.text
        payload = response.json()
        seen.extend(item["id"] for item in payload["items"])
        cursor = payload["next_cursor"]
        if cursor is None:
            break

    assert seen == [str(item) for item in deal_ids]
    assert len(seen) == len(set(seen))


def test_companies_paginate_by_name_then_id(read_api) -> None:
    client, _engine, _first_deal_id, _deal_ids = read_api

    first = client.get("/api/v1/companies?q=Equal&limit=2")
    assert first.status_code == 200, first.text
    first_payload = first.json()
    assert [item["legal_name"] for item in first_payload["items"]] == [
        "Buyer Equal",
        "Buyer Equal",
    ]
    second = client.get(f"/api/v1/companies?q=Equal&limit=2&cursor={first_payload['next_cursor']}")
    assert second.status_code == 200, second.text
    assert [item["legal_name"] for item in second.json()["items"]] == ["Buyer Equal"]
    assert second.json()["next_cursor"] is None


def test_cursor_rejects_malformed_filter_or_workspace_reuse(read_api) -> None:
    client, _engine, _first_deal_id, _deal_ids = read_api
    first = client.get("/api/v1/deals?limit=2")
    cursor = first.json()["next_cursor"]
    assert cursor

    assert client.get(f"/api/v1/deals?limit=2&cursor={cursor}!").status_code == 400
    assert client.get(f"/api/v1/deals?limit=2&status=archived&cursor={cursor}").status_code == 400

    app.dependency_overrides[get_current_identity] = lambda: Identity(
        user_id=USER_ID,
        workspace_id=WORKSPACE_B,
        role="owner",
        auth_subject="read-pagination-user",
    )
    try:
        response = client.get(f"/api/v1/deals?limit=2&cursor={cursor}")
        assert response.status_code == 400
    finally:
        app.dependency_overrides[get_current_identity] = lambda: Identity(
            user_id=USER_ID,
            workspace_id=WORKSPACE_A,
            role="owner",
            auth_subject="read-pagination-user",
        )


def test_company_cursor_rejects_a_different_search_filter(read_api) -> None:
    client, _engine, _first_deal_id, _deal_ids = read_api
    first = client.get("/api/v1/companies?limit=1&q=Buyer")
    cursor = first.json()["next_cursor"]
    assert cursor
    response = client.get(f"/api/v1/companies?limit=1&q=Equal&cursor={cursor}")
    assert response.status_code == 400


def test_company_country_filter_and_linked_deal_counts(read_api) -> None:
    client, engine, _first_deal_id, _deal_ids = read_api
    swedish_partner_id = _id(COMPANY_START, 100)
    with Session(engine) as db:
        db.add(
            Company(
                id=swedish_partner_id,
                workspace_id=WORKSPACE_A,
                legal_name="Buyer from Sweden",
                jurisdiction=" se ",
                is_our_company=False,
            )
        )
        db.commit()

    filtered = client.get(
        "/api/v1/companies?q=Buyer&country=se&limit=1&include_countries=true"
    ).json()
    assert filtered["total"] == 1
    assert filtered["countries"] == ["DE", "SE"]
    assert filtered["next_cursor"] is None
    assert [(company["id"], company["linked_deal_count"]) for company in filtered["items"]] == [
        (str(swedish_partner_id), 0)
    ]

    german = client.get("/api/v1/companies?country=DE&q=Equal&limit=1").json()
    assert german["total"] == 3
    assert german["items"][0]["linked_deal_count"] == 1
    next_cursor = german["next_cursor"]
    assert (
        client.get(f"/api/v1/companies?country=SE&q=Equal&limit=1&cursor={next_cursor}").status_code
        == 400
    )

    archived = client.get("/api/v1/companies?q=Buyer+05").json()["items"][0]
    assert archived["linked_deal_count"] == 1


def test_hidden_partner_is_excluded_from_directory_and_compliance_markets(read_api) -> None:
    client, engine, _first_deal_id, _deal_ids = read_api
    company_id = uuid.uuid4()
    with Session(engine) as db:
        db.add(Company(
            id=company_id, workspace_id=WORKSPACE_A, legal_name="Old partner", jurisdiction="SE",
        ))
        workspace = db.get(Workspace, WORKSPACE_A)
        workspace.setup = {
            **(workspace.setup or {}), "hidden_partner_company_ids": [str(company_id)],
        }
        db.commit()

    directory = client.get("/api/v1/companies?country=SE&include_countries=true").json()
    assert directory["total"] == 0
    assert directory["items"] == []
    assert "SE" not in directory["countries"]
    relationships = client.get("/api/v1/compliance/relationships").json()
    assert not any(row["company"]["id"] == str(company_id) for row in relationships["items"])


def test_deals_apply_filters_before_each_page(read_api) -> None:
    client, _engine, _first_deal_id, _deal_ids = read_api
    response = client.get(
        "/api/v1/deals?limit=1&status=archived&commercial_stage=evaluating&q=Target"
    )
    assert response.status_code == 200, response.text
    assert [item["title"] for item in response.json()["items"]] == []

    response = client.get("/api/v1/deals?limit=1&q=Target")
    assert response.status_code == 200, response.text
    assert [item["title"] for item in response.json()["items"]] == ["Target filtered deal"]

    response = client.get(f"/api/v1/deals?limit=1&company_id={_id(COMPANY_START, 4)}")
    assert response.status_code == 200, response.text
    assert [item["title"] for item in response.json()["items"]] == ["Target filtered deal"]

    response = client.get("/api/v1/deals?limit=1&status=archived")
    assert response.status_code == 200, response.text
    payload = response.json()
    assert len(payload["items"]) == 1
    assert payload["items"][0]["status"] == "archived"
    assert payload["next_cursor"]
    next_page = client.get(f"/api/v1/deals?limit=1&status=archived&cursor={payload['next_cursor']}")
    assert next_page.status_code == 200, next_page.text
    assert all(item["status"] == "archived" for item in next_page.json()["items"])


def test_compliance_relationships_use_one_tenant_scoped_join_and_deduplicate(read_api) -> None:
    client, engine, first_deal_id, deal_ids = read_api
    with _queries(engine) as statements:
        response = client.get("/api/v1/compliance/relationships")
    assert response.status_code == 200, response.text
    assert len(statements) == 1
    items = response.json()["items"]
    assert len(items) == 17
    assert all(item["company"]["legal_name"] != "Our Manufacturer A" for item in items)
    assert len([item for item in items if item["company"]["legal_name"] == "Buyer Equal"]) == 3
    equal_name = next(item for item in items if item["company"]["legal_name"] == "Buyer Equal")
    assert [deal["id"] for deal in equal_name["deals"]].count(str(first_deal_id)) == 1
    assert str(deal_ids[5]) not in {deal["id"] for item in items for deal in item["deals"]}


def test_deal_list_reads_page_names_actions_and_total_in_one_query(read_api) -> None:
    client, engine, _first_deal_id, _deal_ids = read_api
    with _queries(engine) as statements:
        response = client.get("/api/v1/deals")
    assert response.status_code == 200, response.text
    assert len(statements) == 1
    assert len(response.json()["items"]) == 17
    assert response.json()["items"][0]["counterparty_name"] == "Buyer Equal"
    assert response.json()["items"][0]["next_action"]["title"] == "Review buyer terms"


def test_home_deal_list_includes_compact_context_for_its_page(read_api) -> None:
    client, engine, first_deal_id, _deal_ids = read_api
    with Session(engine) as db:
        opportunity = db.get(Deal, first_deal_id).opportunity_id
        db.get(Opportunity, opportunity).market = "Germany"
        db.add(DealEvent(
            id=uuid.uuid4(), workspace_id=WORKSPACE_A, deal_id=first_deal_id,
            revision=2, sequence=99, kind="enquiry.purchase_schedule",
            actor_id=USER_ID, payload_json={"items": [{"model": "P100"}, {"model": "P100"}]},
            occurred_at=datetime(2026, 1, 2, tzinfo=UTC),
        ))
        db.commit()

    with _queries(engine) as statements:
        response = client.get("/api/v1/deals?status=active&limit=3&include_home=true")
    assert response.status_code == 200, response.text
    items = response.json()["items"]
    assert len(items) == 3
    assert len(statements) <= 4
    assert items[0]["home_context"] == {
        "buyer_name": "Buyer Equal",
        "model": "P100",
        "market": "Germany",
        "company_ids": [str(COMPANY_START)],
        "action_explanation": None,
        "quotation_started": False,
    }
    recent = response.json()["home_activity"]
    assert len(recent) == 3
    assert recent[0]["deal_id"] == str(first_deal_id)
    assert recent[0]["activity"]["kind"] == "enquiry.purchase_schedule"
    assert {event["deal_id"] for event in recent} <= {item["id"] for item in items}
    with _queries(engine) as compact_statements:
        compact = client.get("/api/v1/deals?status=active&limit=3&include_home=true&include_home_activity=false")
    assert compact.status_code == 200, compact.text
    assert compact.json()["items"] == items
    assert compact.json().get("home_activity") is None
    assert len(compact_statements) == len(statements) - 1
    assert len(compact.content) < len(response.content)
    assert client.get("/api/v1/deals?limit=1").json()["items"][0].get("home_context") is None


def test_home_delivery_batch_preserves_case_state_and_workspace_scope(read_api) -> None:
    client, _engine, first_deal_id, _deal_ids = read_api
    hidden = uuid.uuid4()
    url = f"/api/v1/delivery/home-attention?deal_ids={first_deal_id}&deal_ids={hidden}"
    result = client.get(url)
    assert result.status_code == 200, result.text
    case = client.get(f"/api/v1/deals/{first_deal_id}/delivery").json()
    assert result.json() == [{
        "deal_id": str(first_deal_id),
        "phase": case["phase"],
        "has_quote": bool(case["record"]["quote"]),
        "has_order": bool(case["record"]["order"]),
        "ready": not case["screening_hold"] and not case["blockers"],
    }]
    assert client.get(f"/api/v1/delivery/home-attention?{'&'.join([f'deal_ids={first_deal_id}'] * 4)}").status_code == 422


def test_counterparty_name_keeps_party_id_order_across_roles(read_api) -> None:
    client, engine, first_deal_id, _deal_ids = read_api
    partner_company_id = uuid.UUID("85000000-0000-4000-8000-000000000001")
    with Session(engine) as db:
        db.add(
            Company(
                id=partner_company_id,
                workspace_id=WORKSPACE_A,
                legal_name="Earlier partner",
                jurisdiction="DE",
                is_our_company=False,
            )
        )
        db.add(
            DealParty(
                id=uuid.UUID("82000000-0000-4000-8000-000000000000"),
                workspace_id=WORKSPACE_A,
                deal_id=first_deal_id,
                company_id=partner_company_id,
                role="partner",
            )
        )
        db.commit()

    response = client.get("/api/v1/deals?limit=100")
    assert response.status_code == 200, response.text
    first = next(item for item in response.json()["items"] if item["id"] == str(first_deal_id))
    assert first["counterparty_name"] == "Earlier partner"


def test_detail_activity_toggle_and_revision_lookup_are_scoped(read_api) -> None:
    client, engine, first_deal_id, _deal_ids = read_api
    path = f"/api/v1/deals/{first_deal_id}"
    with _queries(engine) as full_statements:
        full = client.get(path)
    with _queries(engine) as compact_statements:
        compact = client.get(path + "?include_activity=false")
    assert full.status_code == compact.status_code == 200
    assert len(full_statements) == len(compact_statements) + 1
    assert len(full.json()["activity"]) == 5
    assert full.json()["provenance"][0]["source_system"] == "test"
    assert full.json()["opportunity"]["title"] == "Read pagination opportunity"
    assert compact.json()["activity"] == []

    revision = client.get(path + "/revision")
    assert revision.status_code == 200
    assert revision.json() == {"revision": 1}

    app.dependency_overrides[get_current_identity] = lambda: Identity(
        user_id=USER_ID,
        workspace_id=WORKSPACE_B,
        role="owner",
        auth_subject="read-pagination-user",
    )
    try:
        with _queries(engine) as denied_statements:
            denied = client.get(path)
        assert denied.status_code == 404
        assert denied.json()["error"]["code"] == "not_found"
        assert len(denied_statements) == 1
        denied_revision = client.get(path + "/revision")
        assert denied_revision.status_code == 404
    finally:
        app.dependency_overrides[get_current_identity] = lambda: Identity(
            user_id=USER_ID,
            workspace_id=WORKSPACE_A,
            role="owner",
            auth_subject="read-pagination-user",
        )


def test_activity_paginates_equal_sort_keys_and_rejects_other_deal_cursor(read_api) -> None:
    client, _engine, first_deal_id, deal_ids = read_api
    first = client.get(f"/api/v1/deals/{first_deal_id}/activity?limit=2")
    assert first.status_code == 200, first.text
    first_payload = first.json()
    assert [item["payload"]["index"] for item in first_payload["items"]] == [0, 1]
    cursor = first_payload["next_cursor"]
    assert cursor

    second = client.get(f"/api/v1/deals/{first_deal_id}/activity?limit=2&cursor={cursor}")
    assert second.status_code == 200, second.text
    assert [item["payload"]["index"] for item in second.json()["items"]] == [2, 3]

    other = client.get(f"/api/v1/deals/{deal_ids[1]}/activity?limit=2&cursor={cursor}")
    assert other.status_code == 400


def test_page_totals_include_all_filtered_rows_not_only_remaining_cursor_rows(read_api) -> None:
    client, engine, _first_deal_id, _deal_ids = read_api
    for endpoint, filters, total in (("deals", "status=active", 15), ("companies", "q=Equal", 3)):
        with _queries(engine) as statements:
            first = client.get(f"/api/v1/{endpoint}?limit=2&{filters}")
        assert first.status_code == 200, first.text
        # Partners extracts hidden IDs once, then uses the same bound filter for
        # both the page and its total instead of expanding workspace JSON twice.
        assert len(statements) == (2 if endpoint == "companies" else 1)
        assert first.json()["total"] == total
        cursor = first.json()["next_cursor"]
        second = client.get(f"/api/v1/{endpoint}?limit=2&{filters}&cursor={cursor}")
        assert second.status_code == 200, second.text
        assert second.json()["total"] == total
        assert not {row["id"] for row in first.json()["items"]} & {
            row["id"] for row in second.json()["items"]
        }

    for endpoint in ("deals", "companies"):
        response = client.get(f"/api/v1/{endpoint}?q=NoMatchingName")
        assert response.json()["total"] == 0
        assert response.json()["items"] == []


def test_empty_later_page_still_reports_current_filtered_total(read_api) -> None:
    from sqlalchemy import delete

    client, engine, first_deal_id, deal_ids = read_api
    first = client.get("/api/v1/deals?limit=1")
    cursor = first.json()["next_cursor"]
    with Session(engine) as db:
        db.execute(delete(DealParty).where(DealParty.deal_id.in_(deal_ids[1:])))
        db.execute(delete(Deal).where(Deal.id.in_(deal_ids[1:])))
        db.commit()
    response = client.get(f"/api/v1/deals?limit=1&cursor={cursor}")
    assert response.status_code == 200, response.text
    assert response.json()["items"] == []
    assert response.json()["total"] == 1


def test_detail_joins_keep_product_documents_and_all_finding_links(read_api) -> None:
    from app.api.routes import _detail
    from app.db.models import Finding, FindingEvidence, Product
    from app.db.workflows import EvidenceDocument

    client, engine, first_deal_id, _deal_ids = read_api
    product_id = uuid.uuid4()
    finding_id = uuid.uuid4()
    second_finding_id = uuid.uuid4()
    first_evidence_id = uuid.UUID("83000000-0000-4000-8000-000000000001")
    second_evidence_id = uuid.uuid4()
    with Session(engine) as db:
        deal = db.get(Deal, first_deal_id)
        db.add(
            Product(
                id=product_id,
                workspace_id=WORKSPACE_A,
                manufacturer_company_id=MANUFACTURER_A,
                sku="P1",
                name="Product One",
            )
        )
        deal.product_id = product_id
        db.add(
            Evidence(
                id=second_evidence_id,
                workspace_id=WORKSPACE_A,
                deal_id=first_deal_id,
                source_snapshot_id=uuid.UUID("80000000-0000-4000-8000-000000000001"),
                summary="Second source",
            )
        )
        for item_id, check_key in ((finding_id, "linked"), (second_finding_id, "unlinked")):
            db.add(
                Finding(
                    id=item_id,
                    workspace_id=WORKSPACE_A,
                    deal_id=first_deal_id,
                    kind="screening",
                    check_key=check_key,
                    status="met",
                    explanation="Verified",
                    evaluated_at=datetime.now(UTC),
                    created_revision=1,
                    is_current=True,
                )
            )
        db.flush()
        for evidence_id in (first_evidence_id, second_evidence_id):
            db.add(
                FindingEvidence(
                    id=uuid.uuid4(),
                    workspace_id=WORKSPACE_A,
                    deal_id=first_deal_id,
                    finding_id=finding_id,
                    evidence_id=evidence_id,
                    relation="supports",
                )
            )
        db.add(
            EvidenceDocument(
                id=first_evidence_id,
                workspace_id=WORKSPACE_A,
                deal_id=first_deal_id,
                digest="d" * 64,
                filename="report.pdf",
                local_bytes=b"test-pdf",
                review_state="accepted",
            )
        )
        db.commit()
        expected = _detail(db, deal, include_activity=False).model_dump(mode="json")

    with _queries(engine) as statements:
        response = client.get(f"/api/v1/deals/{first_deal_id}?include_activity=false")
    assert response.status_code == 200, response.text
    assert len(statements) == 6
    actual = response.json()
    assert actual["product"]["name"] == "Product One"
    assert actual["documents"][0]["filename"] == "report.pdf"
    assert actual["documents"][0]["size_bytes"] == 8
    for payload in (actual, expected):
        for finding in payload["findings"]:
            finding["evidence_ids"].sort()
        payload["provenance"].sort(key=lambda value: value["source_snapshot_id"])
    assert actual == expected
    linked = next(item for item in actual["findings"] if item["id"] == str(finding_id))
    assert set(linked["evidence_ids"]) == {str(first_evidence_id), str(second_evidence_id)}
    assert len(actual["findings"]) == 2


def test_detail_indexes_evidence_sources_with_document_versions_and_workspace_scope(
    read_api,
) -> None:
    from app.db.workflows import EvidenceDocument

    client, engine, first_deal_id, _deal_ids = read_api
    first_evidence_id = uuid.UUID("83000000-0000-4000-8000-000000000001")
    second_evidence_id = uuid.uuid4()
    second_snapshot_id = uuid.uuid4()
    second_document_id = second_evidence_id
    with Session(engine) as db:
        db.add(
            SourceSnapshot(
                id=second_snapshot_id,
                workspace_id=WORKSPACE_A,
                source_system="reference",
                external_id="reference-2",
                source_url="https://example.test/reference-2",
                published_at=datetime(2025, 12, 1, tzinfo=UTC),
                retrieved_at=datetime(2026, 1, 2, tzinfo=UTC),
                provenance="provided",
            )
        )
        db.add(
            Evidence(
                id=second_evidence_id,
                workspace_id=WORKSPACE_A,
                deal_id=first_deal_id,
                source_snapshot_id=second_snapshot_id,
                quote="must not be copied into the index",
                summary="second source",
            )
        )
        db.add(
            EvidenceDocument(
                id=second_document_id,
                workspace_id=WORKSPACE_A,
                deal_id=first_deal_id,
                digest="e" * 64,
                filename="reference-2.pdf",
                local_bytes=b"reference-2",
                review_state="accepted",
                reference_id="reference-2",
            )
        )
        db.commit()

    with _queries(engine) as statements:
        response = client.get(f"/api/v1/deals/{first_deal_id}?include_activity=false")
    assert response.status_code == 200, response.text
    assert len(statements) == 6
    detail = response.json()
    sources = {item["id"]: item for item in detail["evidence_sources"]}
    assert set(sources) == {str(first_evidence_id), str(second_evidence_id)}
    assert all(
        set(item) == {"id", "document_version_id", "provenance"} for item in sources.values()
    )

    for evidence_id in (first_evidence_id, second_evidence_id):
        evidence_response = client.get(f"/api/v1/deals/{first_deal_id}/evidence/{evidence_id}")
        assert evidence_response.status_code == 200, evidence_response.text
        evidence = evidence_response.json()
        assert sources[str(evidence_id)] == {
            "id": evidence["id"],
            "document_version_id": evidence["document_version_id"],
            "provenance": evidence["provenance"],
        }
    assert sources[str(first_evidence_id)]["document_version_id"] is None
    assert sources[str(second_evidence_id)]["document_version_id"] == str(second_document_id)
    assert "quote" not in sources[str(second_evidence_id)]
    assert "summary" not in sources[str(second_evidence_id)]

    app.dependency_overrides[get_current_identity] = lambda: Identity(
        user_id=USER_ID,
        workspace_id=WORKSPACE_B,
        role="owner",
        auth_subject="read-pagination-user",
    )
    try:
        denied = client.get(f"/api/v1/deals/{first_deal_id}?include_activity=false")
        assert denied.status_code == 404
        assert denied.json()["error"]["code"] == "not_found"
    finally:
        app.dependency_overrides[get_current_identity] = lambda: Identity(
            user_id=USER_ID,
            workspace_id=WORKSPACE_A,
            role="owner",
            auth_subject="read-pagination-user",
        )


def test_list_next_action_is_first_open_action_for_that_deal_and_hidden_when_archived(read_api):
    client, engine, first_deal_id, deal_ids = read_api
    with Session(engine) as db:
        for action_id, deal_id, state, title in (
            (
                "84000000-0000-4000-8000-000000000000",
                first_deal_id,
                "dismissed",
                "Closed earlier action",
            ),
            ("84000000-0000-4000-8000-000000000002", first_deal_id, "open", "Later open action"),
            ("84000000-0000-4000-8000-000000000003", deal_ids[1], "open", "Other deal action"),
        ):
            db.add(
                Action(
                    id=uuid.UUID(action_id),
                    workspace_id=WORKSPACE_A,
                    deal_id=deal_id,
                    title=title,
                    action_type="screening_review",
                    state=state,
                    dedupe_key=action_id,
                )
            )
        db.commit()
    items = client.get("/api/v1/deals?limit=2").json()["items"]
    assert items[0]["next_action"]["title"] == "Review buyer terms"
    assert items[1]["next_action"]["title"] == "Other deal action"
    with Session(engine) as db:
        db.get(Deal, first_deal_id).lifecycle_state = "archived"
        db.commit()
    item = client.get("/api/v1/deals?status=archived&limit=1").json()["items"][0]
    assert item["id"] == str(first_deal_id)
    assert item["next_action"] is None


def test_company_detail_reads_link_ids_and_titles_together_without_duplicates(read_api):
    client, engine, first_deal_id, _deal_ids = read_api
    with _queries(engine) as statements:
        response = client.get(f"/api/v1/companies/{COMPANY_START}")
    assert response.status_code == 200, response.text
    assert len(statements) == 2
    assert response.json()["deal_ids"] == [str(first_deal_id)]
    assert response.json()["linked_deals"] == [{"id": str(first_deal_id), "title": "Deal 00"}]
    assert client.get(f"/api/v1/companies/{MANUFACTURER_B}").status_code == 404


def test_next_action_prioritises_blockers_and_missing_evidence_over_uuid_order(read_api):
    from app.db.models import Finding

    client, engine, first_deal_id, _ = read_api
    evidence_action = uuid.UUID("84000000-0000-4000-8000-000000000010")
    with Session(engine) as db:
        db.add(
            Action(
                id=evidence_action,
                workspace_id=WORKSPACE_A,
                deal_id=first_deal_id,
                title="Supply missing report",
                action_type="provide_performance_report",
                state="open",
                dedupe_key="priority-report",
            )
        )
        db.commit()
    first = client.get("/api/v1/deals?limit=1").json()["items"][0]
    assert first["next_action"]["id"] == str(evidence_action)
    finding_id = uuid.uuid4()
    blocked_action = uuid.UUID("84000000-0000-4000-8000-000000000020")
    with Session(engine) as db:
        db.add(
            Finding(
                id=finding_id,
                workspace_id=WORKSPACE_A,
                deal_id=first_deal_id,
                kind="screening",
                check_key="blocked-counterparty",
                status="not_met",
                explanation="Review a screening match",
                evaluated_at=datetime.now(UTC),
                created_revision=1,
                is_current=True,
            )
        )
        db.flush()
        db.add(
            Action(
                id=blocked_action,
                workspace_id=WORKSPACE_A,
                deal_id=first_deal_id,
                finding_id=finding_id,
                title="Review blocking match",
                action_type="screening_review",
                state="open",
                dedupe_key="priority-blocker",
            )
        )
        db.commit()
    with _queries(engine) as statements:
        response = client.get("/api/v1/deals?limit=1")
    assert response.status_code == 200, response.text
    assert len(statements) == 1
    assert response.json()["items"][0]["next_action"]["id"] == str(blocked_action)


def test_deal_country_uses_distinct_external_counterparties_and_scoped_cursors(read_api):
    client, _engine, first_deal_id, _deals = read_api
    params = {"country": "de", "status": "active", "limit": 1}
    response = client.get("/api/v1/deals", params=params)
    assert response.status_code == 200, response.text
    page = response.json()
    assert page["items"][0]["id"] == str(first_deal_id)
    assert page["total"] == 15  # Archived deals are excluded and the duplicate buyer role counts once.
    assert client.get("/api/v1/deals", params={
        **params, "country": "CN",
    }).json()["total"] == 0  # The workspace's own manufacturer is excluded.
    assert client.get("/api/v1/deals", params={
        **params, "country": "US",
    }).json()["total"] == 0  # A foreign workspace's US buyer is excluded.
    assert client.get("/api/v1/deals", params={
        **params, "country": "CN", "cursor": page["next_cursor"],
    }).status_code == 400


def test_deal_phase_filters_include_all_ended_outcomes_before_pagination(read_api):
    client, engine, _, deals = read_api
    won, delivered, lost, archived, evaluating = deals[:5]
    with Session(engine) as db:
        db.get(Deal, won).commercial_stage = "won"
        db.get(Deal, delivered).commercial_stage = "won"
        db.get(Deal, delivered).delivery = {"completion": {"at": "2026-11-29T12:00:00Z"}}
        db.get(Deal, lost).commercial_stage = "lost"
        db.get(Deal, archived).lifecycle_state = "archived"
        db.commit()

    def list_phase(phase):
        response = client.get("/api/v1/deals", params={"phase": phase, "limit": 100})
        assert response.status_code == 200
        return {item["id"] for item in response.json()["items"]}

    ended = list_phase("ended")
    fulfillment = list_phase("fulfillment")
    pre_sale = list_phase("pre_sale")
    assert {str(delivered), str(lost), str(archived)} <= ended
    assert str(won) in fulfillment
    assert str(evaluating) in pre_sale
    assert not (ended & fulfillment or ended & pre_sale or fulfillment & pre_sale)
    page = client.get("/api/v1/deals", params={"phase": "ended", "limit": 1}).json()
    assert page["total"] == len(list_phase("ended"))
    assert client.get("/api/v1/deals", params={
        "phase": "fulfillment", "cursor": page["next_cursor"],
    }).status_code == 400
