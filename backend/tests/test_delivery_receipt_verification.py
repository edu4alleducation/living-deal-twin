"""Completing an order requires evidence of actual receipt for its entire scope."""

import hashlib
from datetime import datetime, timedelta
from uuid import uuid4

import pytest

from app.db.models import Deal, Evidence, Opportunity, Workspace
from app.db.workflows import EvidenceDocument
from app.seed import SYNTHETIC_DEAL_ID, SYNTHETIC_EVIDENCE_ID
from app.services import delivery
from tests.test_demo_document_pack import _load_builder
from tests.test_feishu import _text_pdf, webhooks

__all__ = ["webhooks"]

ROUTE = f"/api/v1/deals/{SYNTHETIC_DEAL_ID}/delivery"
BUYER = "Pandan Plant Controls Pte. Ltd."


def attach(db, deal, filename, data, review_state="accepted"):
    example = db.get(Evidence, SYNTHETIC_EVIDENCE_ID)
    evidence_id = uuid4()
    db.add(
        Evidence(
            id=evidence_id,
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            source_snapshot_id=example.source_snapshot_id,
            summary=filename,
        )
    )
    db.flush()
    db.add(
        EvidenceDocument(
            id=evidence_id,
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            filename=filename,
            digest=hashlib.sha256(data).hexdigest(),
            local_bytes=data,
            review_state=review_state,
        )
    )
    return evidence_id


def start_order(db, confirmation=None, **record):
    deal = db.get(Deal, SYNTHETIC_DEAL_ID)
    db.get(Opportunity, deal.opportunity_id).buyer_label = BUYER
    deal.commercial_stage = "won"
    deal.delivery = {
        "order": {
            "actor": str(deal.created_by),
            "at": "2026-12-02T10:00:00+08:00",
            "confirmation_document_id": str(confirmation) if confirmation else None,
        },
        **record,
    }
    return deal


def confirm_actuals(deal, *, release_numbers=None, at=None):
    """Seed explicit successful actual milestones for legacy verifier tests."""
    at = at or datetime.fromisoformat("2026-12-10T09:00:00+08:00")
    receipt = delivery.Receipt(actor=deal.created_by, at=at)
    parsed = delivery.DeliveryRecord.model_validate(deal.delivery)
    plans = parsed.releases or [parsed]
    allowed = set(release_numbers) if release_numbers is not None else {plan.number for plan in parsed.releases}
    if not parsed.releases:
        allowed = {None}
    for plan in plans:
        if parsed.releases and plan.number not in allowed:
            continue
        for offset, (stage, outcome) in enumerate((
            ("inspection", "passed"), ("dispatch", "dispatched"), ("arrival", "received")
        )):
            milestone = delivery.ActualMilestone(
                actual_at=at + timedelta(minutes=offset * 10),
                outcome=outcome,
                receipt=receipt,
                receipt_confirmed=stage == "arrival",
            )
            plan.actual[stage] = milestone
            plan.actual_history.setdefault(stage, []).append(milestone)
    deal.delivery = parsed.model_dump(mode="json")
    return parsed


@pytest.fixture
def singapore_pdfs(tmp_path):
    pytest.importorskip("reportlab")
    _load_builder("build_website_demo_documents").write_singapore(tmp_path)
    return {
        name: (tmp_path / f"PP-26073-{name}.pdf").read_bytes()
        for name in ("buyer-acceptance", "receipt-a", "receipt-b", "receipt-consolidated")
    }


@pytest.mark.parametrize(
    ("receipt", "now", "expected"),
    [
        ("manual", "2026-12-20T12:00:00+08:00", 422),
        ("receipt-a", "2026-12-20T12:00:00+08:00", 422),
        ("receipt-b", "2026-12-20T12:00:00+08:00", 422),
        ("receipt-consolidated", "2026-12-15T12:00:00+08:00", 422),
        ("receipt-consolidated", "2026-12-20T12:00:00+08:00", 200),
    ],
)
def test_singapore_completion_reconciles_reviewed_pdf_content(
    webhooks,
    monkeypatch,
    singapore_pdfs,
    receipt,
    now,
    expected,
):
    client, _, _, _, sessions = webhooks
    monkeypatch.setattr(delivery, "utc_now", lambda: datetime.fromisoformat(now))
    with sessions.begin() as db:
        deal = start_order(db)
        confirmation = attach(db, deal, "order.pdf", singapore_pdfs["buyer-acceptance"])
        start_order(db, confirmation)
        # Both partial receipts are already reviewed. Only the consolidated record closes the order.
        docs = {
            name: attach(db, deal, f"{name}.pdf", data)
            for name, data in singapore_pdfs.items()
            if name != "buyer-acceptance"
        }
        docs["manual"] = attach(
            db,
            deal,
            "goods-receipt.pdf",
            _text_pdf(
                [
                    "HL-C90 control cabinets - operation manual",
                    "Purchase order: PO-118",
                    "For six units",
                    "Buyer: Pandan Plant Controls Pte. Ltd.",
                ]
            ),
        )
        confirm_actuals(deal)
        revision = deal.revision

    result = client.post(
        f"{ROUTE}/complete",
        json={
            "base_revision": revision,
            "document_id": str(docs[receipt]),
            "reason": "Reviewed delivery",
        },
    )
    assert result.status_code == expected, result.text
    state = client.get(ROUTE).json()
    if expected == 200:
        assert state["phase"] == "completed"
        assert state["record"]["completion"]["document_id"] == str(docs[receipt])
    else:
        assert state["phase"] == "ongoing"
        assert state["revision"] == revision


def test_completion_does_not_wait_for_planned_inspection_or_freight(
    webhooks,
    monkeypatch,
    singapore_pdfs,
):
    client, _, _, _, sessions = webhooks
    monkeypatch.setattr(
        delivery, "utc_now", lambda: datetime.fromisoformat("2026-12-20T12:00:00+08:00")
    )
    slot = {
        "label": "Confirmed",
        "start": "2026-12-18T09:00:00+08:00",
        "end": "2026-12-18T12:00:00+08:00",
    }
    with sessions.begin() as db:
        deal = start_order(db)
        db.get(Workspace, deal.workspace_id).test_slots = [slot]
        receipt = {"actor": str(deal.created_by), "at": "2026-12-02T10:00:00+08:00"}
        confirmation = attach(db, deal, "order.pdf", singapore_pdfs["buyer-acceptance"])
        start_order(
            db,
            confirmation,
            reschedules=[
                {
                    "confirmed": slot,
                    "previous": {
                        "label": "Old",
                        "start": "2026-12-16T09:00:00+08:00",
                        "end": "2026-12-16T12:00:00+08:00",
                    },
                    "receipt": receipt,
                }
            ],
            inputs={
                "ready_at": "2026-12-16T09:00:00+08:00",
                "test_minutes": 60,
                "due_at": "2026-12-20T18:00:00+08:00",
                "freight": [
                    {
                        "label": "Confirmed route",
                        "cutoff": "2026-12-18T15:00:00+08:00",
                        "departure": "2026-12-18T17:00:00+08:00",
                        "arrival": "2026-12-19T12:00:00+08:00",
                    }
                ],
            },
        )
        consolidated = attach(db, deal, "receiving.pdf", singapore_pdfs["receipt-consolidated"])
        confirm_actuals(deal)
        revision = deal.revision

    result = client.post(
        f"{ROUTE}/complete",
        json={
            "base_revision": revision,
            "document_id": str(consolidated),
            "reason": "Reviewed delivery",
        },
    )
    assert result.status_code == 200, result.text
    assert client.get(ROUTE).json()["phase"] == "completed"


@pytest.mark.parametrize(
    ("change", "code"),
    [
        ({"buyer": "A Different Company"}, "delivery_receipt_scope_mismatch"),
        ({"reference": "PO-119"}, "delivery_receipt_scope_mismatch"),
        ({"lines": ("Received: 6 HL-C90 control cabinets",)}, "delivery_receipt_scope_mismatch"),
        (
            {"lines": ("Received: 5 HL-C90 control cabinets", "Received: 3 HL-J25 pumps")},
            "delivery_receipt_scope_mismatch",
        ),
        ({"day": "2026-12-01"}, "delivery_receipt_date_invalid"),
        ({"review_state": "pending"}, "delivery_receipt_required"),
    ],
)
def test_completion_validates_buyer_reference_every_model_and_review(
    webhooks,
    monkeypatch,
    change,
    code,
):
    client, _, _, _, sessions = webhooks
    monkeypatch.setattr(
        delivery, "utc_now", lambda: datetime.fromisoformat("2026-12-20T12:00:00+08:00")
    )
    with sessions.begin() as db:
        deal = start_order(db)
        confirmation = attach(
            db,
            deal,
            "order.pdf",
            _text_pdf(
                [
                    "Purchase confirmation",
                    f"Buyer: {BUYER}",
                    "Order reference: PO-118",
                    "Ordered: 6 HL-C90 control cabinets",
                    "Ordered: 2 HL-J25 pumps",
                ]
            ),
        )
        start_order(db, confirmation)
        receipt = attach(
            db,
            deal,
            "receiving.pdf",
            _text_pdf(
                [
                    "Goods receipt",
                    f"Buyer: {change.get('buyer', BUYER)}",
                    f"Purchase order: {change.get('reference', 'PO-118')}",
                    f"Received on: {change.get('day', '2026-12-17')}",
                    "Received by: J. Rahim",
                    *change.get(
                        "lines", ("Received: 6 HL-C90 control cabinets", "Received: 2 HL-J25 pumps")
                    ),
                ]
            ),
            review_state=change.get("review_state", "accepted"),
        )
        confirm_actuals(deal)
        revision = deal.revision

    response = client.post(
        f"{ROUTE}/complete",
        json={
            "base_revision": revision,
            "document_id": str(receipt),
            "reason": "Reviewed delivery",
        },
    )
    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == code


def test_tembusu_consolidated_receiving_note_closes_an_accepted_order(
    webhooks,
    monkeypatch,
    tmp_path,
):
    client, _, _, _, sessions = webhooks
    monkeypatch.setattr(
        delivery, "utc_now", lambda: datetime.fromisoformat("2026-12-02T12:00:00+08:00")
    )
    pytest.importorskip("reportlab")
    catalog = _load_builder("build_demo_catalog")
    monkeypatch.setattr(catalog, "PORTFOLIO", tmp_path)
    catalog.portfolio_files()
    buyer = "Tembusu Controls Pte. Ltd."
    with sessions.begin() as db:
        deal = start_order(db)
        db.get(Opportunity, deal.opportunity_id).buyer_label = buyer
        confirmation_path = tmp_path / "TC-26-087-purchase-confirmation.pdf"
        receipt_path = tmp_path / "TC-26-087-goods-receipt.pdf"
        confirmation = attach(db, deal, confirmation_path.name, confirmation_path.read_bytes())
        receipt = attach(db, deal, receipt_path.name, receipt_path.read_bytes())
        confirm_actuals(deal, at=datetime.fromisoformat("2026-12-02T10:30:00+08:00"))
        revision = deal.revision

    result = client.post(
        f"{ROUTE}/complete",
        json={
            "base_revision": revision,
            "document_id": str(receipt),
            "reason": "Reviewed both releases",
            "confirmation_document_id": str(confirmation),
        },
    )
    assert result.status_code == 200, result.text
    assert result.json()["record"]["order"]["confirmation_document_id"] == str(confirmation)


def test_actual_inspection_and_dispatch_are_matched_to_the_order(webhooks, monkeypatch, singapore_pdfs):
    from app.services import delivery_execution

    client, settings, _, _, sessions = webhooks
    now = datetime.fromisoformat("2026-12-20T12:00:00+08:00")
    monkeypatch.setattr(delivery_execution, "utc_now", lambda: now)
    with sessions.begin() as db:
        deal = start_order(db)
        confirmation = attach(db, deal, "buyer-order.pdf", singapore_pdfs["buyer-acceptance"])
        start_order(db, confirmation)
        db.flush()
        record = delivery.record_for(deal)
        baseline = [
            f"buyer: {BUYER.casefold()}",
            "actual inspection at: 2026-12-10T09:00:00+08:00",
            "inspection result: passed",
            "actual dispatch at: 2026-12-11T09:00:00+08:00",
        ]
        assert delivery_execution.evidence_milestones(
            db, deal, record, ["purchase order: unrelated", *baseline], settings,
        ) == (None, {})
        scope = delivery_execution._order_scope(
            delivery_execution._lines(db.get(EvidenceDocument, confirmation), settings), BUYER,
        )
        plan, milestones = delivery_execution.evidence_milestones(
            db, deal, record, [f"purchase order: {scope.reference}", *baseline], settings,
        )
        assert plan is record
        assert {stage: outcome for stage, (_, outcome) in milestones.items()} == {
            "inspection": "passed", "dispatch": "dispatched",
        }
        revision = deal.revision
        reference = scope.reference

    result = client.post(
        ROUTE.removesuffix("/delivery") + "/documents",
        data={"base_revision": revision},
        files={"file": ("inspection-and-dispatch.pdf", _text_pdf([f"purchase order: {reference}", *baseline]), "application/pdf")},
    )
    assert result.status_code == 200, result.text
    record = client.get(ROUTE).json()["record"]
    assert record["actual"] == {}
    proposals = record["actual_proposals"]
    assert proposals["inspection"][0]["document_id"] == proposals["dispatch"][0]["document_id"]
    assert datetime.fromisoformat(proposals["dispatch"][0]["actual_at"]) > datetime.fromisoformat(
        proposals["inspection"][0]["actual_at"]
    )


def test_buyer_acceptance_checks_the_roles_of_optional_documents(webhooks, monkeypatch, singapore_pdfs):
    client, _, _, _, sessions = webhooks
    monkeypatch.setattr(delivery, "quote_checks", lambda *args, **kwargs: ([], []))
    monkeypatch.setattr(delivery, "_screening_checks", lambda *args, **kwargs: ({}, [], {}))
    with sessions.begin() as db:
        deal = start_order(db)
        deal.commercial_stage = "preparing_quote"
        deal.delivery = {"quote": {"actor": str(deal.created_by), "at": "2026-12-02T09:00:00+08:00"}}
        unrelated = attach(db, deal, "compliance-report.pdf", _text_pdf(["Equipment Declaration", f"Buyer: {BUYER}"]), review_state="pending")
        order = attach(db, deal, "order.pdf", singapore_pdfs["buyer-acceptance"], review_state="pending")
        quote = attach(db, deal, "quote.pdf", _text_pdf(["Commercial Quotation", f"Buyer: {BUYER}", "Quotation no: Q-077"]))
        revision = deal.revision

    decision = {"decision": "confirm_buyer", "base_revision": revision}
    rejected = client.post(f"{ROUTE}/decision", json={
        **decision, "confirmation_document_id": str(unrelated),
    })
    assert rejected.status_code == 422
    assert client.get(ROUTE).json()["phase"] == "awaiting_buyer"
    with sessions() as db:
        assert db.get(EvidenceDocument, unrelated).review_state == "pending"
    rejected_quote = client.post(f"{ROUTE}/decision", json={
        **decision, "quotation_document_id": str(order),
    })
    assert rejected_quote.status_code == 422

    thread = client.post("/api/v1/chat/conversations", json={"deal_id": str(SYNTHETIC_DEAL_ID)}).json()["id"]
    accepted = client.post(f"{ROUTE}/decision", json={
        **decision, "confirmation_document_id": str(order), "quotation_document_id": str(quote),
    })
    assert accepted.status_code == 200, accepted.json()
    assert accepted.json()["record"]["order"]["quotation_document_id"] == str(quote)
    assert accepted.json()["record"]["order"]["confirmation_document_id"] == str(order)

    with sessions() as db:
        assert db.get(EvidenceDocument, order).review_state == "accepted"
    repeated = client.post(f"{ROUTE}/decision", json={
        **decision, "confirmation_document_id": str(order), "quotation_document_id": str(quote),
    })
    assert repeated.status_code == 200
    items = client.get(f"/api/v1/chat/conversations/{thread}").json()["items"]
    assert [item["role"] for item in items[-2:]] == ["user", "assistant"]
    assert items[-1]["details"]["workflow_instruction"] == "delivery"


@pytest.mark.parametrize("review_state", ["pending", "accepted", "rejected"])
def test_duplicate_upload_identifies_the_existing_document_without_changing_it(webhooks, review_state):
    client, _, _, _, sessions = webhooks
    pdf = _text_pdf(["Purchase order confirmation", "Purchase order: PO-REUPLOAD"])
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        revision = deal.revision
        document_id = attach(db, deal, "buyer-order.pdf", pdf, review_state)

    response = client.post(
        ROUTE.removesuffix("/delivery") + "/documents",
        data={"base_revision": revision},
        files={"file": ("renamed-buyer-order.pdf", pdf, "application/pdf")},
    )
    assert response.status_code == 409, response.text
    error = response.json()["error"]
    assert error["code"] == "duplicate_document"
    assert error["details"] == {"document_id": str(document_id), "review_state": review_state}
    with sessions() as db:
        assert db.get(Deal, SYNTHETIC_DEAL_ID).revision == revision
        assert db.get(EvidenceDocument, document_id).review_state == review_state
