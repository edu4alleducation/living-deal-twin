from __future__ import annotations

from contextlib import contextmanager
from typing import Any
from uuid import uuid4

from sqlalchemy import event, select
from sqlalchemy.engine import Engine

from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID
from app.db.models import Company, Deal, DealEvent, DealParty, Product, Workspace, utc_now
from tests.test_feishu import webhooks

__all__ = ["webhooks"]


@contextmanager
def _count_selects(engine: Engine):
    statements: list[str] = []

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


def _deal(
    db,
    *,
    company: Company,
    manufacturer: Company,
    product: Product | None,
    lifecycle_state: str,
) -> Deal:
    deal = Deal(
        id=uuid4(),
        workspace_id=DEMO_WORKSPACE_ID,
        opportunity_id=None,
        manufacturer_company_id=manufacturer.id,
        product_id=product.id if product else None,
        title=f"{company.legal_name} deal",
        revision=1,
        lifecycle_state=lifecycle_state,
        commercial_stage="evaluating",
        created_by=DEMO_USER_ID,
    )
    db.add(deal)
    db.flush()
    db.add(DealParty(
        id=uuid4(), workspace_id=DEMO_WORKSPACE_ID, deal_id=deal.id,
        company_id=company.id, role="buyer",
    ))
    return deal


def test_company_directory_counts_active_twins_and_deduplicates_products(webhooks):
    client, _, _, _, sessions = webhooks
    with sessions.begin() as db:
        manufacturer = db.scalar(
            select(Company).where(
                Company.workspace_id == DEMO_WORKSPACE_ID,
                Company.is_our_company.is_(True),
            )
        )
        assert manufacturer is not None
        company = Company(
            id=uuid4(), workspace_id=DEMO_WORKSPACE_ID,
            legal_name="Directory active/archive buyer", jurisdiction="DE",
        )
        primary = Product(
            id=uuid4(), workspace_id=DEMO_WORKSPACE_ID,
            manufacturer_company_id=manufacturer.id, sku="DIR-PRIMARY", name="Primary pump",
            attributes_json={},
        )
        secondary = Product(
            id=uuid4(), workspace_id=DEMO_WORKSPACE_ID,
            manufacturer_company_id=manufacturer.id, sku="DIR-SECONDARY", name="Secondary pump",
            attributes_json={},
        )
        db.add_all([company, primary, secondary])
        db.flush()

        active = _deal(
            db, company=company, manufacturer=manufacturer, product=primary,
            lifecycle_state="active",
        )
        archived = _deal(
            db, company=company, manufacturer=manufacturer, product=primary,
            lifecycle_state="archived",
        )
        db.add(DealParty(
            id=uuid4(), workspace_id=DEMO_WORKSPACE_ID, deal_id=active.id,
            company_id=company.id, role="partner",
        ))
        db.add(DealEvent(
            id=uuid4(), workspace_id=DEMO_WORKSPACE_ID, deal_id=active.id,
            revision=1, sequence=1, kind="enquiry.purchase_schedule", actor_id=DEMO_USER_ID,
            payload_json={"items": [
                {"model": secondary.sku},
                {"model": secondary.sku},
                {"model": primary.sku},
                {"model": "DIR-NOT-A-PRODUCT"},
            ]},
            occurred_at=utc_now(),
        ))
        db.flush()
        assert archived.lifecycle_state == "archived"

    engine = sessions.kw["bind"]
    with _count_selects(engine) as selects:
        response = client.get(
            "/api/v1/companies",
            params={"q": "Directory active/archive", "include_countries": "true"},
        )
    assert response.status_code == 200, response.text
    product_selects = [statement for statement in selects if "PRODUCTS" in statement.upper()]
    assert product_selects
    assert all("ATTRIBUTES_JSON" not in statement.upper() for statement in product_selects)
    item = response.json()["items"][0]
    assert item["linked_deal_count"] == 2
    assert item["active_deal_count"] == 1
    assert {
        (product["id"], product["sku"])
        for product in item["linked_products"]
    } == {
        (str(primary.id), primary.sku),
        (str(secondary.id), secondary.sku),
    }


def test_company_directory_is_workspace_scoped_and_page_queries_are_batched(webhooks):
    client, _, _, _, sessions = webhooks
    foreign_workspace = uuid4()
    with sessions.begin() as db:
        db.add(Workspace(id=foreign_workspace, name="Foreign workspace"))
        db.flush()
        foreign_manufacturer = Company(
            id=uuid4(), workspace_id=foreign_workspace,
            legal_name="Foreign manufacturer", is_our_company=True,
        )
        foreign_product = Product(
            id=uuid4(), workspace_id=foreign_workspace,
            manufacturer_company_id=foreign_manufacturer.id, sku="DIR-FOREIGN", name="Foreign pump",
            attributes_json={},
        )
        foreign_company = Company(
            id=uuid4(), workspace_id=foreign_workspace,
            legal_name="Directory page foreign", jurisdiction="US",
        )
        db.add_all([foreign_manufacturer, foreign_company])
        db.flush()
        db.add(foreign_product)
        db.flush()
        foreign_deal = Deal(
            id=uuid4(), workspace_id=foreign_workspace, opportunity_id=None,
            manufacturer_company_id=foreign_manufacturer.id, product_id=foreign_product.id,
            title="Foreign deal", revision=1, lifecycle_state="active",
            commercial_stage="evaluating", created_by=DEMO_USER_ID,
        )
        db.add(foreign_deal)
        db.flush()
        db.add(DealParty(
            id=uuid4(), workspace_id=foreign_workspace, deal_id=foreign_deal.id,
            company_id=foreign_company.id, role="buyer",
        ))
        for index in range(2):
            company = Company(
                id=uuid4(), workspace_id=DEMO_WORKSPACE_ID,
                legal_name=f"Directory page local {index}", jurisdiction="US",
            )
            db.add(company)

    engine = sessions.kw["bind"]
    with _count_selects(engine) as selects:
        first = client.get(
            "/api/v1/companies",
            params={
                "q": "Directory page",
                "limit": 1,
                "include_countries": "true",
            },
        )
    assert first.status_code == 200, first.text
    assert first.json()["total"] == 2
    assert first.json()["items"][0]["legal_name"] == "Directory page local 0"
    assert first.json()["next_cursor"]
    assert len(selects) <= 5
    setup_selects = [
        statement for statement in selects if "WORKSPACES.SETUP" in statement.upper()
    ]
    assert len(setup_selects) == 1
    company_selects = [statement for statement in selects if "FROM COMPANIES" in statement.upper()]
    assert company_selects
    assert all(
        "JSON_EACH" not in statement.upper()
        and "JSON_ARRAY_ELEMENTS_TEXT" not in statement.upper()
        for statement in company_selects
    )

    second = client.get(
        "/api/v1/companies",
        params={
            "q": "Directory page",
            "limit": 1,
            "cursor": first.json()["next_cursor"],
        },
    )
    assert second.status_code == 200, second.text
    assert second.json()["items"][0]["legal_name"] == "Directory page local 1"
    assert second.json()["items"][0]["id"] != str(foreign_company.id)


def test_company_directory_hidden_partner_filter_preserves_id_normalization(webhooks):
    client, _, _, _, sessions = webhooks
    hidden_dashed = uuid4()
    uppercase = uuid4()
    malformed = uuid4()
    with sessions.begin() as db:
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        assert workspace is not None
        workspace.setup = {
            **(workspace.setup or {}),
            "hidden_partner_company_ids": [
                str(hidden_dashed),
                str(uppercase).upper(),
                None,
                {"not": "an id"},
            ],
        }
        db.add_all([
            Company(
                id=hidden_dashed,
                workspace_id=DEMO_WORKSPACE_ID,
                legal_name="Directory hidden dashed",
                jurisdiction="YY",
            ),
            Company(
                id=uppercase,
                workspace_id=DEMO_WORKSPACE_ID,
                legal_name="Directory uppercase remains visible",
                jurisdiction="ZZ",
            ),
            Company(
                id=malformed,
                workspace_id=DEMO_WORKSPACE_ID,
                legal_name="Directory malformed remains visible",
                jurisdiction="ZZ",
            ),
        ])

    response = client.get(
        "/api/v1/companies",
        params={"q": "Directory", "include_countries": "true"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["total"] == 2
    assert response.json()["countries"] == ["ZZ"]
    assert [item["legal_name"] for item in response.json()["items"]] == [
        "Directory malformed remains visible",
        "Directory uppercase remains visible",
    ]

    with sessions.begin() as db:
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        assert workspace is not None
        workspace.setup = {
            **(workspace.setup or {}),
            "hidden_partner_company_ids": {"malformed": "not-an-array"},
        }

    response = client.get(
        "/api/v1/companies",
        params={"q": "Directory", "include_countries": "true"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["total"] == 3
    assert response.json()["countries"] == ["YY", "ZZ"]
    assert [item["legal_name"] for item in response.json()["items"]] == [
        "Directory hidden dashed",
        "Directory malformed remains visible",
        "Directory uppercase remains visible",
    ]
