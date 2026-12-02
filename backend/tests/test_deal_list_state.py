from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy.orm import Session

from app.db.models import Deal, Finding, Opportunity, Requirement
from app.services.deal_list import summarize
from tests.test_read_pagination import WORKSPACE_A, _queries, read_api

__all__ = ["read_api"]


def ready_deal():
    deal = Deal(
        id=uuid4(),
        workspace_id=uuid4(),
        lifecycle_state="active",
        commercial_stage="evaluating",
        delivery={},
        workflow={},
    )
    requirement = Requirement(
        id=uuid4(),
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        label="Measured flow",
        applicability="applicable",
        review_status="accepted",
        rule_type="documented_minimum_performance",
    )
    checks = [
        Finding(
            id=uuid4(),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            is_current=True,
            status="met",
            check_key="flow",
            kind="requirement",
            requirement_id=requirement.id,
        ),
        Finding(
            id=uuid4(),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            is_current=True,
            status="met",
            check_key="counterparty_screening",
            kind="screening",
        ),
    ]
    return deal, requirement, checks


def summary(deal, requirement, checks, **kwargs):
    # Full scoped inputs must avoid any per-deal database reads.
    return summarize(None, deal, checks, [requirement], [], **kwargs)


def test_routine_quote_approval_and_buyer_waiting_do_not_raise_attention():
    deal, requirement, checks = ready_deal()
    assert summary(deal, requirement, checks)["list_stage"] == "quote_approval"
    assert not summary(deal, requirement, checks)["needs_attention"]
    deal.delivery = {
        "quote": {"actor": str(uuid4()), "at": datetime.now(UTC).isoformat()},
        "approved_findings": sorted(str(check.id) for check in checks),
    }
    state = summary(deal, requirement, checks)
    assert state["list_stage"] == "buyer_confirmation"
    assert not state["needs_attention"]
    checks[0].status = "unresolved"
    state = summary(deal, requirement, checks)
    assert state["list_stage"] == "verification"
    assert state["needs_attention"]
    assert state["attention_finding"] == "flow"


def test_contextual_unresolved_research_does_not_flag_a_ready_deal():
    deal, requirement, checks = ready_deal()
    checks.append(
        Finding(
            id=uuid4(),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            is_current=True,
            status="unresolved",
            kind="requirement",
            check_key="market_research_context",
        )
    )
    assert not summary(deal, requirement, checks)["needs_attention"]


def test_screening_approval_preserves_finding_without_reflagging():
    deal, requirement, checks = ready_deal()
    checks[1].status = "unresolved"
    assert summary(deal, requirement, checks)["attention_context"] == "risks"
    deal.delivery = {
        "screening_decisions": {
            "counterparty_screening": {
                "finding_id": str(checks[1].id),
                "explanation": "Reviewed candidate",
                "receipt": {"actor": str(uuid4()), "at": datetime.now(UTC).isoformat()},
            }
        }
    }
    assert not summary(deal, requirement, checks)["needs_attention"]
    assert checks[1].status == "unresolved"


@pytest.mark.parametrize("outcome", ["closed", "delivered"])
def test_terminal_deals_do_not_raise_attention(outcome):
    deal, requirement, checks = ready_deal()
    checks[0].status = "unresolved"
    if outcome == "closed":
        deal.commercial_stage = "lost"
    else:
        deal.delivery = {
            "completion": {
                "actor": str(uuid4()),
                "at": datetime.now(UTC).isoformat(),
                "document_id": str(uuid4()),
            }
        }
    state = summary(deal, requirement, checks, needs_review=True)
    assert state["list_stage"] == outcome
    assert not state["needs_attention"]


@pytest.mark.parametrize(
    "mode,late,expected",
    [
        ("onsite", 0, False),
        ("remote", 0, False),
        ("remote_pending", 0, True),
        ("remote_declined", 0, True),
        ("onsite", 60, True),
    ],
)
def test_fulfillment_flags_exceptions_not_normal_delivery(mode, late, expected):
    deal, requirement, checks = ready_deal()
    deal.commercial_stage = "won"
    order = SimpleNamespace(
        assignment=SimpleNamespace(mode=mode, lateness_seconds=late), infeasible_slot=None,
        record=SimpleNamespace(disruption=None),
    )
    state = summary(deal, requirement, checks, order=order)
    assert state["list_stage"] == "fulfillment"
    assert state["needs_attention"] is expected


def test_pending_evidence_review_has_a_direct_review_destination():
    deal, requirement, checks = ready_deal()
    state = summary(deal, requirement, checks, needs_review=True)
    assert state["needs_attention"]
    assert state["attention_context"] == "evidence"


def test_compliance_blocker_links_to_its_finding_and_proposals_to_requirements():
    deal, requirement, checks = ready_deal()
    checks.append(
        Finding(
            id=uuid4(),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            is_current=True,
            status="unresolved",
            kind="import",
            check_key="market_import",
        )
    )
    state = summary(deal, requirement, checks)
    assert state["attention_context"] == "compliance"
    assert state["attention_finding"] == "market_import"
    requirement.review_status = "proposed"
    assert summary(deal, requirement, checks)["attention_context"] == "requirements"


def test_stage_filter_is_applied_before_totals_and_seek_pagination(read_api):
    client, engine, _, _ = read_api
    query = {"include_list_state": "true", "list_stage": "verification", "limit": 2}
    first = client.get("/api/v1/deals", params=query)
    assert first.status_code == 200, first.text
    page = first.json()
    assert page["total"] > len(page["items"])
    assert all(item["list_stage"] == "verification" for item in page["items"])
    assert all(item["needs_attention"] for item in page["items"])
    second = client.get("/api/v1/deals", params={**query, "cursor": page["next_cursor"]})
    assert second.status_code == 200, second.text
    assert second.json()["total"] == page["total"]
    assert not {item["id"] for item in page["items"]}.intersection(
        item["id"] for item in second.json()["items"]
    )
    assert (
        client.get(
            "/api/v1/deals", params={**query, "list_stage": "closed", "cursor": page["next_cursor"]}
        ).status_code
        == 400
    )
    with Session(engine) as db:
        assert all(
            item["id"]
            in {str(deal.id) for deal in db.query(Deal).filter_by(workspace_id=WORKSPACE_A)}
            for item in page["items"]
        )


def test_list_summary_batches_reads_and_keeps_legacy_list_cheap(read_api):
    client, engine, _, _ = read_api
    with _queries(engine) as legacy:
        assert client.get("/api/v1/deals?limit=3").status_code == 200
    assert len(legacy) == 1
    with _queries(engine) as small:
        response = client.get("/api/v1/deals?include_list_state=true&limit=4")
    with _queries(engine) as large:
        assert client.get("/api/v1/deals?include_list_state=true&limit=17").status_code == 200
    assert response.status_code == 200, response.text
    assert len(small) == len(large)
    assert all(item["list_stage"] for item in response.json()["items"])


@pytest.mark.parametrize("code,market", [("RU", "Russia"), ("ES", "Spain")])
def test_destination_filter_uses_shipment_market_instead_of_buyer_registration(
    read_api, code, market
):
    client, engine, _, deal_ids = read_api
    with Session(engine) as db:
        deal = db.get(Deal, deal_ids[0])
        db.get(Opportunity, deal.opportunity_id).market = market
        db.commit()
    response = client.get(f"/api/v1/deals?include_list_state=true&destination_country={code}")
    assert response.status_code == 200, response.text
    assert response.json()["total"] == 1
    assert response.json()["items"][0]["destination_market"] == market
    german = client.get("/api/v1/deals?include_list_state=true&destination_country=DE")
    assert not german.json()["items"]
