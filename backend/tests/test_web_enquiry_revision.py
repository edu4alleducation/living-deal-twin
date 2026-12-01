# ruff: noqa: F811
import json
from uuid import UUID, uuid4

from sqlalchemy import select

from app.config import Settings
from app.db.models import Deal, Finding, FindingEvidence, Requirement, utc_now
from app.integrations.feishu_documents import CHECK, RULE, _pdf, _record_event
from app.integrations.providers import ProviderClient, ProviderResult
from app.services.conversation_worker import process_one
from app.services.documents import parse_enquiry_pdf
from tests.test_api_postgres import client, test_database  # noqa: F401
from tests.test_feishu import _text_pdf


def test_website_pdf_revises_150_to_170_on_the_same_deal(client, test_database, monkeypatch):
    searches = []

    def zhihu(_client, query, _limit):
        searches.append(query)
        return ProviderResult("zhihu", "no_results", "", utc_now(), [])

    monkeypatch.setattr(ProviderClient, "zhihu", zhihu)
    buyer = "Revision Pumps BV"
    market_quote = f"Buyer: {buyer}, Netherlands."
    purpose = "Please revise our request for quotation to the following requirement."
    clause = "NZ-42 requires at least 170 m3/h water flow at 35 m head."
    report_line = "NZ-42 measured 160 m3/h water flow at 35 m head."
    measurement = {"model": "NZ-42", "metric": "water flow", "unit": "m3/h",
                   "conditions": ["35 m head"]}
    opened = client.post("/api/v1/deals", json={"lead": {
        "submission_id": str(uuid4()), "title": "NZ-42 water pumps", "market": "Netherlands",
        "counterparty_name": buyer, "counterparty_role": "buyer",
    }})
    assert opened.status_code == 201
    deal_id = UUID(opened.json()["id"])
    assert searches and "荷兰" in searches[0]
    searches.clear()
    requirement_id = uuid4()
    with test_database.factory.begin() as db:
        deal = db.get(Deal, deal_id)
        db.add(Requirement(
            id=requirement_id, workspace_id=deal.workspace_id, deal_id=deal.id,
            type="evidence", label="NZ-42 ≥ 150 m3/h", applicability="applicable",
            rule_type=RULE, review_status="accepted",
            rule_inputs_json={**measurement, "value": 150,
                              "quote": "NZ-42 requires at least 150 m3/h water flow at 35 m head."},
        ))
        db.flush()
        finding = Finding(
            id=uuid4(), workspace_id=deal.workspace_id, deal_id=deal.id,
            requirement_id=requirement_id, kind="requirement", check_key=CHECK, status="met",
            explanation="160 m3/h meets 150 m3/h", evaluated_at=utc_now(),
            created_revision=deal.revision,
        )
        db.add(finding)
        report = _text_pdf([report_line])
        evidence = _pdf(db, deal, report, "test-160.pdf", parse_enquiry_pdf(report),
                        quote=report_line, summary="Measured flow")
        db.add(FindingEvidence(
            id=uuid4(), workspace_id=deal.workspace_id, deal_id=deal.id, finding_id=finding.id,
            evidence_id=evidence.id, relation="supports",
        ))
        deal.revision += 1
        _record_event(db, deal, _actor(), "evidence.accepted", {
            "evidence_id": str(evidence.id),
            "measurement": {**measurement, "value": 160, "quote": report_line},
        })

    def model_result(client, parsed, *, kind, **kwargs):
        if kind == "purpose":
            return json.dumps({"document_type": "enquiry", "purpose_quote": purpose})
        assert kind == "enquiry"
        return json.dumps({"enquiry": {
            "buyer": buyer, "country": "Netherlands", "market_quote": market_quote,
            "request_quote": purpose, "criterion": {**measurement, "value": 170, "quote": clause},
        }})

    monkeypatch.setattr("app.integrations.feishu_documents._model_result", model_result)
    base = "/api/v1/chat/conversations"
    thread = client.post(base, json={"deal_id": str(deal_id)}).json()["id"]
    submitted = client.post(f"{base}/{thread}/messages", data={
        "request_id": str(uuid4()),
    }, files={
        "file": ("revised-170.pdf", _text_pdf([market_quote, purpose, clause]), "application/pdf"),
    })
    assert submitted.status_code == 202
    position = submitted.json()["items"][-1]["position"]
    with test_database.factory() as db:
        assert process_one(db, Settings(), object(), position=position)

    deal_url = f"/api/v1/deals/{deal_id}"
    reply = client.get(f"{base}/{thread}").json()["items"][-1]
    assert "150" in reply["content"] and "170" in reply["content"]
    assert reply["details"]["deal_id"] == str(deal_id)
    pending = client.get(deal_url).json()
    proposal = next(row for row in pending["requirements"] if row["review_status"] == "proposed")
    assert proposal["proposed_replacement_for"] == str(requirement_id)
    assert next(row for row in pending["findings"] if row["check_key"] == CHECK)["status"] == "met"
    reviewed = client.post(f"{deal_url}/requirements/{proposal['id']}/review", json={
        "base_revision": pending["revision"], "decision": "accept", "reason": "核对买方修订原文",
    })
    assert reviewed.status_code == 200
    assert searches and "荷兰" in searches[0]
    with test_database.factory() as db:
        revised = db.get(Requirement, UUID(proposal["id"]))
        assert revised.deal_id == deal_id and revised.supersedes_id == requirement_id
        assert revised.rule_inputs_json["value"] == 170
        assert db.get(Requirement, requirement_id).rule_inputs_json["value"] == 150
        finding = db.scalar(select(Finding).where(
            Finding.deal_id == deal_id, Finding.requirement_id == revised.id, Finding.is_current,
        ))
        assert finding.status == "not_met"


def _actor():
    from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity
    return Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "local-demo-user")
