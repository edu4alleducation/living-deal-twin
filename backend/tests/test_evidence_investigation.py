from datetime import timedelta
from uuid import uuid4

from sqlalchemy import select

from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity
from app.db.models import Deal, Finding, Requirement, Workspace, utc_now
from app.db.workflows import CaseJob
from app.integrations.feishu_models import FeishuInbox
from app.integrations.providers import ProviderRateLimit
from app.seed import SYNTHETIC_DEAL_ID
from app.services import evidence_investigation as investigation
from app.services.product_documents import ingest_product_document
from tests.test_feishu import (
    ACTOR,
    APP,
    CHAT,
    DRAIN_AUTH,
    ROOT,
    TENANT,
    _message,
    _text_pdf,
    webhooks,
)

__all__ = ["webhooks"]

ACTOR_IDENTITY = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", str(DEMO_USER_ID))
PATH = f"/api/v1/deals/{SYNTHETIC_DEAL_ID}/investigations"


def setup_measurement(sessions, *, mode="fixed", write=True):
    requirement_id = uuid4()
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        workspace = db.get(Workspace, deal.workspace_id)
        workspace.setup = {
            **(workspace.setup or {}),
            investigation.PILOT: {"mode": mode, "write": write},
        }
        db.add(
            Requirement(
                id=requirement_id,
                workspace_id=deal.workspace_id,
                deal_id=deal.id,
                type="qualification",
                label="NZ-42 flow at rated test head",
                applicability="applicable",
                rule_type=investigation.RULE,
                rule_inputs_json={
                    "model": "NZ-42",
                    "metric": "water flow",
                    "value": 150,
                    "unit": "m3/h",
                    "conditions": ["35 m head"],
                    "quote": "NZ-42 requires at least 150 m3/h water flow at 35 m head.",
                },
                review_status="accepted",
            )
        )
        db.flush()
        db.add(
            Finding(
                id=uuid4(),
                workspace_id=deal.workspace_id,
                deal_id=deal.id,
                requirement_id=requirement_id,
                kind="requirement",
                check_key="unseen_flow",
                status="unresolved",
                explanation="No report yet",
                evaluated_at=utc_now(),
                created_revision=deal.revision,
            )
        )
        db.add(
            FeishuInbox(
                event_key=uuid4(),
                app_id=APP,
                tenant_key=TENANT,
                chat_id=CHAT,
                actor_open_id=ACTOR,
                user_id=DEMO_USER_ID,
                workspace_id=deal.workspace_id,
                operation="create_enquiry",
                parameters={
                    "sent_message_id": "om_investigation_seed",
                    "deal_id": str(deal.id),
                    "workflow": "performance",
                },
                received_at=utc_now(),
                available_at=utc_now(),
                finished_at=utc_now(),
            )
        )
    return requirement_id


def test_pause_feishu_reply_catalog_resume_and_atomic_change(webhooks):
    client, settings, deliveries, _, sessions = webhooks
    settings.feishu_document_agent = True
    requirement_id = setup_measurement(sessions)
    result = client.post(PATH, json={"requirement_id": str(requirement_id)})
    assert result.status_code == 202, result.text
    run_id = result.json()["id"]
    assert client.post(PATH, json={"requirement_id": str(requirement_id)}).json()["id"] == run_id

    def drain():
        result = client.post(f"{ROOT}/drain", headers=DRAIN_AUTH)
        assert result.status_code == 200, result.text

    for _ in range(4):
        drain()
    waiting = client.get(PATH).json()["items"][0]
    assert waiting["status"] == "waiting" and waiting["question"]
    with sessions() as db:
        prompt = db.scalar(
            select(FeishuInbox).where(FeishuInbox.operation == "investigation_update")
        )
        message_id = prompt.parameters["sent_message_id"]
    assert "证据核查待补充" in deliveries[-1]["content"]

    event = _message("factory_reply", {"text": "找到了，公司资料里面有新版。"})
    assert message_id
    event["event"]["message"]["parent_id"] = "om_investigation_seed"
    event["event"]["message"]["root_id"] = "om_investigation_seed"
    client.post(f"{ROOT}/events", json=event)
    drain()
    assert "已记录补充说明" in deliveries[-1]["content"]
    drain()
    assert sum("证据核查待补充" in item["content"] for item in deliveries) == 1
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        before = deal.revision
        ingest_product_document(
            db,
            ACTOR_IDENTITY,
            deal.product_id,
            "independent_test",
            "NZ-42-results.pdf",
            _text_pdf(["NZ-42 measured water flow 161 m3/h at 35 m head."]),
        )
    for _ in range(8):
        drain()
    latest = client.get(PATH).json()["items"][0]
    assert latest["id"] == run_id and latest["status"] == "succeeded", latest
    assert latest["revision"] == before + 1
    assert any(step.get("page") == 1 and step.get("url") for step in latest["steps"])
    deal = client.get(f"/api/v1/deals/{SYNTHETIC_DEAL_ID}").json()
    assert (
        next(
            row
            for row in deal["findings"]
            if row["check_key"] == "unseen_flow" and row["is_current"]
        )["status"]
        == "met"
    )
    assert "证据核查已更新" in deliveries[-1]["content"]


def test_provider_backoff_is_durable_and_reset_rejects_stale_work(webhooks):
    client, settings, _, _, sessions = webhooks
    requirement_id = setup_measurement(sessions, mode="zhida")
    run_id = client.post(PATH, json={"requirement_id": str(requirement_id)}).json()["id"]

    class RateLimited:
        def analysis_completion(self, *_args, **_kwargs):
            raise ProviderRateLimit("23")

    with sessions() as db:
        assert investigation.process_one(db, settings, RateLimited())
        run = db.scalar(select(CaseJob).where(CaseJob.request_key == str(requirement_id)))
        assert run.status == "queued" and run.result_payload["retries"] == 1
        assert not investigation.process_one(db, settings, RateLimited())
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        workspace.setup = {**workspace.setup, "generation": "another-run"}
        run.result_payload = {
            **run.result_payload,
            "next_at": (utc_now() - timedelta(seconds=1)).isoformat(),
        }
        db.commit()
        assert investigation.process_one(db, settings, RateLimited())
    item = client.get(PATH).json()["items"][0]
    assert item["id"] == run_id and item["status"] == "cancelled"


def test_agent_selected_pass_cannot_hide_a_conflicting_catalog_measurement(webhooks):
    client, settings, _, _, sessions = webhooks
    requirement_id = setup_measurement(sessions, mode="zhida")
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        passing = ingest_product_document(
            db,
            ACTOR_IDENTITY,
            deal.product_id,
            "new_run",
            "passed.pdf",
            _text_pdf(["NZ-42 measured water flow 161 m3/h at 35 m head."]),
        ).id
        ingest_product_document(
            db,
            ACTOR_IDENTITY,
            deal.product_id,
            "prior_run",
            "conflict.pdf",
            _text_pdf(["NZ-42 measured water flow 141 m3/h at 35 m head."]),
        )
    created = client.post(PATH, json={"requirement_id": str(requirement_id)})
    assert created.status_code == 202, created.text

    class Model:
        actions = iter(("search", "inspect", "evaluate", "propose"))

        def analysis_completion(self, *_args, **_kwargs):
            action = next(self.actions)
            decision = investigation.Decision(
                action=action,
                source=passing if action in {"inspect", "evaluate"} else None,
                page=1 if action in {"inspect", "evaluate"} else None,
            )
            return decision.model_dump_json()

    with sessions() as db:
        model = Model()
        for _ in range(4):
            assert investigation.process_one(db, settings, model)
        assert (
            db.scalar(
                select(Finding.status).where(
                    Finding.requirement_id == requirement_id, Finding.is_current.is_(True)
                )
            )
            == "unresolved"
        )
    item = client.get(PATH).json()["items"][0]
    assert item["status"] == "needs_review"
    assert "不同结论" in item["outcome"]


def test_viewer_and_unrelated_source_cannot_change_an_investigation(webhooks):
    from app.auth import get_current_identity

    client, _, _, _, sessions = webhooks
    requirement_id = setup_measurement(sessions)
    client.app.dependency_overrides[get_current_identity] = lambda: Identity(
        DEMO_USER_ID, DEMO_WORKSPACE_ID, "viewer", "test-viewer"
    )
    assert client.post(PATH, json={"requirement_id": str(requirement_id)}).status_code == 403
    assert client.get(PATH).json()["items"] == []
    criterion = investigation.Measurement(
        model="TD-22",
        metric="flow",
        value=200,
        unit="gpm",
        conditions=["60 psi"],
        quote="Minimum flow 200 gpm.",
    )
    tools = investigation.Tools(criterion, [])
    result, _ = tools.execute(investigation.Decision(action="evaluate", source=uuid4(), page=1), [])
    assert result == {"error": "select_a_search_result"}
