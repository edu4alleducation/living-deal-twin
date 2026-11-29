# ruff: noqa: F811
from uuid import UUID, uuid4

import pytest

from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity
from app.config import Settings
from app.db.models import Deal, Finding, Requirement, utc_now
from app.integrations.feishu_documents import RULE, Enquiry, Measurement, _pdf
from app.services import deal_assistant
from app.services.conversation_worker import process_one
from app.services.documents import parse_enquiry_pdf
from app.services.purchase_schedule import record_purchase_schedule
from tests.test_api_postgres import client, test_database  # noqa: F401
from tests.test_feishu import _text_pdf


@pytest.mark.parametrize("scenario", ["accept", "reject", "different_buyer", "different_threshold"])
def test_website_revised_rfq_stages_scope_for_review(client, test_database, monkeypatch, scenario):
    buyer = f"Emden Anlagenbau {uuid4().hex[:8]}"
    original = "Nur die DT-96-Pumpe, ohne Motor und Grundrahmen."
    revised = "Vollständiges DT-96-Aggregat mit Motor, Kupplungsschutz und Grundrahmen."
    clause = "DT-96 muss bei 30 m mindestens 105 m3/h fördern."
    base = f"Lieferort Deutschland; Auftraggeber {buyer}"

    def pdf(description):
        return _text_pdf(
            [base, "Position", "Menge", "Lieferumfang", "DT-96", "2", description, clause]
        )

    actor = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "local-demo-user")
    opened = client.post(
        "/api/v1/deals",
        json={
            "lead": {
                "submission_id": str(uuid4()),
                "title": "Emden Pumpe",
                "market": "Germany",
                "counterparty_name": buyer,
                "counterparty_role": "buyer",
            }
        },
    )
    assert opened.status_code == 201
    deal_id = opened.json()["id"]
    with test_database.factory.begin() as db:
        deal = db.get(Deal, UUID(deal_id))
        parsed = parse_enquiry_pdf(pdf(original))
        source = _pdf(db, deal, pdf(original), "rfq-v1.pdf", parsed, quote=base, summary="RFQ")
        record_purchase_schedule(db, deal, actor, source, parsed)
        criterion = Measurement(
            model="DT-96",
            metric="water flow",
            value=105,
            unit="m3/h",
            conditions=["30 m"],
            quote=clause,
        )
        requirement = Requirement(
            id=uuid4(),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            type="evidence",
            label="DT-96 Mindestförderstrom",
            applicability="applicable",
            rule_type=RULE,
            rule_inputs_json=criterion.model_dump(),
            review_status="accepted",
        )
        db.add(requirement)
        db.flush()
        db.add(
            Finding(
                id=uuid4(),
                workspace_id=deal.workspace_id,
                deal_id=deal.id,
                requirement_id=requirement.id,
                kind="requirement",
                check_key="scope_test_threshold",
                status="unresolved",
                explanation="Test required",
                evaluated_at=utc_now(),
                created_revision=deal.revision,
            )
        )
    enquiry = Enquiry(buyer=buyer, country="Deutschland", market_quote=base, criterion=criterion)
    if scenario == "different_buyer":
        enquiry = enquiry.model_copy(update={"buyer": "Another company"})
    elif scenario == "different_threshold":
        enquiry = enquiry.model_copy(
            update={"criterion": criterion.model_copy(update={"value": 115})}
        )
    monkeypatch.setattr(deal_assistant, "classify_upload", lambda *_, **__: ("enquiry", enquiry))
    thread = client.post("/api/v1/chat/conversations", json={"deal_id": deal_id}).json()["id"]
    path = f"/api/v1/chat/conversations/{thread}"
    detail = f"/api/v1/deals/{deal_id}"

    submission = client.post(
        f"{path}/messages",
        data={
            "request_id": str(uuid4()),
            "text": "Jetzt benötigen wir das vollständige Aggregat.",
        },
        files={"file": ("rfq-v2.pdf", pdf(revised), "application/pdf")},
    )
    assert submission.status_code == 202
    with test_database.factory() as db:
        assert process_one(
            db, Settings(), None, position=submission.json()["items"][-1]["position"]
        )

    message = client.get(path).json()["items"][-1]
    before = client.get(detail).json()
    assert before["purchase_schedule"][0]["description"] == original
    if scenario in {"different_buyer", "different_threshold"}:
        assert not any(req["review_status"] == "proposed" for req in before["requirements"])
        assert (
            "不一致" in message["content"]
            if scenario == "different_buyer"
            else "分别提交" in (message["content"])
        )
        return

    assert "采购范围修订待审核" in message["content"]
    proposal = next(req for req in before["requirements"] if req["review_status"] == "proposed")
    assert proposal["clause_evidence_id"]
    assert client.get(f"{detail}/documents/{proposal['clause_evidence_id']}/file").content == pdf(
        revised
    )
    approval = client.post(
        f"{detail}/requirements/{proposal['id']}/review",
        json={
            "base_revision": before["revision"],
            "decision": scenario,
            "reason": "与买方确认修订原文",
        },
    )
    assert approval.status_code == 200, approval.text
    after = approval.json()["purchase_schedule"]
    assert after[0]["description"] == (revised if scenario == "accept" else original)
    assert after[0]["quantity"] == 2
    assert approval.json()["id"] == deal_id
