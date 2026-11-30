from sqlalchemy import select

from app.api.routes import _detail
from app.db.models import Requirement
from app.services.delivery import quotation_packet, quote_checks
from tests.test_evidence_audit_regressions import ACTOR, setup_deal
from tests.test_feishu import webhooks

__all__ = ["webhooks"]


def test_review_decisions_preserve_source_and_reopen_readiness(webhooks):
    *_, session = webhooks
    with session() as db:
        deal, _ = setup_deal(db, catalog=True)
        requirement = db.scalar(select(Requirement).where(Requirement.deal_id == deal.id))
        requirement.review_status = "proposed"
        db.flush()
        assert _detail(db, deal).requirements[0].review_status == "proposed"
        assert any("待审核" in blocker for blocker in quote_checks(db, deal)[0])

        from app.services.requirement_review import review_requirement

        corrected = review_requirement(
            db, ACTOR, deal.id, requirement.id, deal.revision, "correct",
            "原文工况核对", {"conditions": ["40 m"]},
        )
        current = next(row for row in corrected.requirements if row.review_status == "accepted")
        assert current.test_conditions == ["40 m"]
        assert current.clause_evidence_id == requirement.clause_evidence_id
        assert requirement.review_status == "superseded"
        # A correction saved by the first release kept this predecessor state.
        requirement.review_status = "proposed"
        db.flush()
        blockers, _ = quote_checks(db, deal)
        assert not any("待审核" in blocker for blocker in blockers)
        assert not any("待审核" in item.label for item in quotation_packet(db, deal, blockers).items)
        assert any(row.id == requirement.id and row.review_status == "superseded"
                   for row in corrected.requirements)
        assert not any(finding.status == "met" and finding.requirement_id == current.id
                       for finding in corrected.findings)
        retired = review_requirement(
            db, ACTOR, deal.id, current.id, deal.revision, "retire", "买方撤回了这项要求。", None,
        )
        assert any(row.id == current.id and row.review_status == "retired"
                   for row in retired.requirements)


def test_reject_requires_current_revision_and_preserves_the_pdf(webhooks):
    client, *_, sessions = webhooks
    with sessions.begin() as db:
        deal, _ = setup_deal(db, catalog=True)
        proposal = db.scalar(select(Requirement).where(Requirement.deal_id == deal.id))
        proposal.review_status = "proposed"
        path = f"/api/v1/deals/{deal.id}"
        review = f"{path}/requirements/{proposal.id}/review"
        body = {"base_revision": deal.revision, "decision": "reject", "reason": "重复条款"}
        source = f"{path}/evidence/{proposal.clause_evidence_id}"

    assert client.get(source).json()["quote"]
    assert client.post(review, json={**body, "reason": " "}).status_code == 422
    response = client.post(review, json=body)
    assert response.status_code == 200, response.text
    saved = client.get(path).json()
    assert saved["requirements"][0]["review_status"] == "rejected"
    assert saved["activity"][0]["actor_id"] == str(ACTOR.user_id)
    assert "重复条款" in saved["activity"][0]["payload"]["summary"]
    assert client.post(review, json=body).json()["error"]["code"] == "stale_revision"
    assert client.get(source).json()["quote"]


def test_correcting_proposed_replacement_does_not_leave_a_stale_blocker(webhooks):
    from uuid import uuid4

    from app.services.requirement_review import review_requirement

    *_, sessions = webhooks
    with sessions() as db:
        deal, _ = setup_deal(db, catalog=True)
        original = db.scalar(select(Requirement).where(Requirement.deal_id == deal.id))
        proposal = Requirement(
            id=uuid4(), workspace_id=deal.workspace_id, deal_id=deal.id, type=original.type,
            label="Proposed revision", applicability=original.applicability,
            rule_type=original.rule_type, rule_inputs_json=original.rule_inputs_json,
            clause_evidence_id=original.clause_evidence_id, proposed_replacement_for=original.id,
            review_status="proposed",
        )
        db.add(proposal)
        db.flush()
        baseline_blockers, prior_findings = quote_checks(db, deal)
        assert "买方要求待审核：Proposed revision" in baseline_blockers
        result = review_requirement(
            db, ACTOR, deal.id, proposal.id, deal.revision, "correct", "买方更正流量",
            {"value": 106},
        )
        statuses = {row.id: row.review_status for row in result.requirements}
        assert statuses[original.id] == statuses[proposal.id] == "superseded"
        blockers, approved_findings = quote_checks(db, deal)
        assert not any("Proposed revision" in item for item in blockers)
        assert approved_findings != prior_findings


def test_accept_uses_saved_rfq_clause_and_posts_updated_checklist(webhooks):
    client, *_, sessions = webhooks
    with sessions.begin() as db:
        deal, _ = setup_deal(db, catalog=False)
        proposal = db.scalar(select(Requirement).where(Requirement.deal_id == deal.id))
        proposal.review_status = "proposed"
        deal_id, label = str(deal.id), proposal.label
        path = f"/api/v1/deals/{deal_id}/requirements/{proposal.id}/review"
        revision = deal.revision

    result = client.post(path, json={"base_revision": revision, "decision": "accept"})
    assert result.status_code == 200, result.text
    assert result.json()["requirements"][0]["review_status"] == "accepted"
    assert "询盘原文" in result.json()["activity"][0]["payload"]["reason"]
    feed = client.post("/api/v1/chat/conversations", json={"deal_id": deal_id}).json()
    user, answer = feed["items"][-2:]
    assert user["content"] == f"接受要求 · {label}"
    sections = {section["label"]: section["text"] for section in answer["details"]["sections"]}
    assert label in sections["待处理"]
    assert f"买方要求待审核：{label}" not in sections["待处理"]
