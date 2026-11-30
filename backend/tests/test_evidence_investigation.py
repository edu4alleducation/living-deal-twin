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


def test_deal_chat_routes_an_answer_to_its_waiting_investigation(webhooks, monkeypatch):
    from uuid import UUID

    from app.integrations.feishu_workspace_answers import WorkspaceAnswer, WorkspaceQuery
    from app.services.deal_assistant import reply

    client, settings, _, _, sessions = webhooks
    requirement_id = setup_measurement(sessions)
    run_id = UUID(client.post(PATH, json={"requirement_id": str(requirement_id)}).json()["id"])
    for _ in range(4):
        assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).status_code == 200
    assert client.get(PATH).json()["items"][0]["status"] == "waiting"

    def route(*args, waiting_investigations, **kwargs):
        assert [item["id"] for item in waiting_investigations] == [str(run_id)]
        return WorkspaceQuery(
            sources=[], terms=[], portfolio=False, date_order="updated",
            investigation_reply=run_id if args[1].startswith("Use") else None,
        )

    monkeypatch.setattr("app.integrations.feishu_workspace_answers.plan_workspace_question", route)
    monkeypatch.setattr("app.integrations.feishu_workspace_answers.answer_workspace",
                        lambda *args, **kwargs: WorkspaceAnswer("还在核查。"))
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        workspace = db.get(Workspace, deal.workspace_id)
        request = {"deal": deal, "attachment": None, "workspace": workspace}
        inquiry = reply(db, settings, ACTOR_IDENTITY, None, text="What is missing?",
                        request_id=uuid4(), **request)
        assert inquiry.text == "还在核查。"
        assert db.get(CaseJob, run_id).status == "waiting"
        answer = "Use the report filed by QA yesterday."
        receipt = reply(db, settings, ACTOR_IDENTITY, None, text=answer,
                        request_id=uuid4(), **request)
        assert "继续核查" in receipt.text
        run = db.get(CaseJob, run_id)
        assert run.status == "queued"
        assert run.result_payload["reply"] == answer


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


def _catalog_report(sessions, *values):
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        return ingest_product_document(
            db,
            ACTOR_IDENTITY,
            deal.product_id,
            "investigation_regression",
            "duty-report.pdf",
            _text_pdf(
                [f"NZ-42 measured water flow {value} m3/h at 35 m head." for value in values]
            ),
        ).id


def _current_status(db, requirement_id):
    return db.scalar(
        select(Finding.status).where(
            Finding.requirement_id == requirement_id,
            Finding.is_current.is_(True),
        )
    )


def test_model_cannot_pick_one_of_two_conflicting_readings_on_a_page(webhooks):
    client, settings, _, _, sessions = webhooks
    requirement_id = setup_measurement(sessions, mode="zhida")
    report = _catalog_report(sessions, 161, 141)
    assert client.post(PATH, json={"requirement_id": str(requirement_id)}).status_code == 202

    class Model:
        actions = iter(("search", "inspect", "evaluate"))

        def analysis_completion(self, *_args, **_kwargs):
            action = next(self.actions)
            return investigation.Decision(
                action=action,
                source=report if action != "search" else None,
                page=1 if action != "search" else None,
                measurement=investigation.Measurement(
                    model="NZ-42",
                    metric="water flow",
                    value=161,
                    unit="m3/h",
                    conditions=["35 m head"],
                    quote="NZ-42 measured water flow 161 m3/h at 35 m head.",
                )
                if action == "evaluate"
                else None,
            ).model_dump_json()

    with sessions() as db:
        model = Model()
        for _ in range(4):
            assert investigation.process_one(db, settings, model)
        assert _current_status(db, requirement_id) == "unresolved"
    result = client.get(PATH).json()["items"][0]
    assert result["status"] == "needs_review" and "冲突" in result["outcome"]


def test_replacement_waits_for_investigation_write_and_invalidates_it(webhooks, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from queue import Queue
    from time import monotonic, sleep

    import pytest
    from sqlalchemy import text

    client, settings, _, _, sessions = webhooks
    if sessions.kw["bind"].dialect.name != "postgresql":
        pytest.skip("Row-lock serialization requires PostgreSQL")
    requirement_id = setup_measurement(sessions)
    _catalog_report(sessions, 161)
    assert client.post(PATH, json={"requirement_id": str(requirement_id)}).status_code == 202
    write = investigation._write_finding
    writer_pid = Queue()
    future = None

    with ThreadPoolExecutor(max_workers=1) as pool:

        def replace():
            with sessions.begin() as db:
                db.execute(text("SET LOCAL lock_timeout = '5s'"))
                writer_pid.put(db.scalar(text("SELECT pg_backend_pid()")))
                product_id = db.get(Deal, SYNTHETIC_DEAL_ID).product_id
                ingest_product_document(
                    db,
                    ACTOR_IDENTITY,
                    product_id,
                    "investigation_regression",
                    "v2.pdf",
                    _text_pdf(["NZ-42 measured water flow 141 m3/h at 35 m head."]),
                )

        def write_with_replacement(*args, **kwargs):
            nonlocal future
            future = pool.submit(replace)
            pid = writer_pid.get(timeout=3)
            with sessions() as observer:
                deadline = monotonic() + 3
                while monotonic() < deadline:
                    if observer.scalar(
                        text("SELECT cardinality(pg_blocking_pids(:pid))"), {"pid": pid}
                    ):
                        return write(*args, **kwargs)
                    sleep(0.02)
            raise AssertionError("Catalog replacement did not wait for the investigation lock")

        monkeypatch.setattr(investigation, "_write_finding", write_with_replacement)
        with sessions() as db:
            for _ in range(4):
                assert investigation.process_one(db, settings, None)
        assert future is not None
        future.result(timeout=5)
    with sessions() as db:
        assert _current_status(db, requirement_id) == "stale"
        from app.services.product_documents import reassess_catalog_jobs

        assert reassess_catalog_jobs(db, settings) == 1
        assert _current_status(db, requirement_id) == "not_met"


def test_failing_replacement_updates_finding_and_recommendation(webhooks):
    from app.services.product_documents import reassess_catalog_jobs

    client, settings, _, _, sessions = webhooks
    requirement_id = setup_measurement(sessions)
    _catalog_report(sessions, 141)
    assert client.post(PATH, json={"requirement_id": str(requirement_id)}).status_code == 202
    with sessions() as db:
        for _ in range(4):
            assert investigation.process_one(db, settings, None)
        assert _current_status(db, requirement_id) == "not_met"
    _catalog_report(sessions, 161)
    with sessions() as db:
        assert _current_status(db, requirement_id) == "stale"
        assert reassess_catalog_jobs(db, settings) == 1
        assert _current_status(db, requirement_id) == "met"
    detail = client.get(f"/api/v1/deals/{SYNTHETIC_DEAL_ID}").json()
    assert "NZ-42 flow at rated test head" not in detail["recommendation"]["main_blocker"]


def test_retiring_requirement_immediately_closes_question(webhooks):
    client, settings, _, _, sessions = webhooks
    requirement_id = setup_measurement(sessions)
    assert client.post(PATH, json={"requirement_id": str(requirement_id)}).status_code == 202
    with sessions() as db:
        while investigation.process_one(db, settings, None):
            pass
    waiting = client.get(PATH).json()["items"][0]
    assert waiting["status"] == "waiting"
    root = f"/api/v1/deals/{SYNTHETIC_DEAL_ID}"
    deal = client.get(root).json()
    response = client.post(
        f"{root}/requirements/{requirement_id}/review",
        json={
            "base_revision": deal["revision"],
            "decision": "retire",
            "reason": "Buyer withdrew the duty point.",
        },
    )
    assert response.status_code == 200, response.text
    run = client.get(PATH).json()["items"][0]
    assert run["status"] == "cancelled" and run["question"] is None
    with sessions() as db:
        assert (
            investigation.wake(
                db,
                ACTOR_IDENTITY,
                db.get(Deal, SYNTHETIC_DEAL_ID),
                answer="Found the old report",
            )
            is None
        )


def test_feishu_keeps_same_page_conflict_pending(webhooks):
    from app.db.workflows import EvidenceDocument

    client, settings, deliveries, _, sessions = webhooks
    settings.feishu_document_agent = True
    requirement_id = setup_measurement(sessions)
    settings.files["/open-apis/im/v1/messages/om_conflicting_report/resources/file_conflict"] = (
        _text_pdf(
            [
                "NZ-42 measured water flow 161 m3/h at 35 m head.",
                "NZ-42 measured water flow 141 m3/h at 35 m head.",
            ]
        )
    )
    event = _message(
        "conflicting_report",
        {
            "file_key": "file_conflict",
            "file_name": "dual-readings.pdf",
        },
        message_type="file",
    )
    event["event"]["message"]["parent_id"] = "om_investigation_seed"
    event["event"]["message"]["root_id"] = "om_investigation_seed"
    assert client.post(f"{ROOT}/events", json=event).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).status_code == 200
    with sessions() as db:
        assert _current_status(db, requirement_id) == "unresolved"
        assert (
            db.scalar(
                select(EvidenceDocument.review_state).where(
                    EvidenceDocument.filename == "dual-readings.pdf",
                )
            )
            == "pending"
        )
    assert "冲突" in deliveries[-1]["content"]


def test_configured_enquiry_digest_scopes_fixed_investigations(webhooks):
    from hashlib import sha256

    from app.integrations.feishu_documents import _pdf
    from app.services.documents import parse_enquiry_pdf

    client, _, _, _, sessions = webhooks
    requirement_id = setup_measurement(sessions)
    data = _text_pdf(["NZ-42 requires at least 150 m3/h water flow at 35 m head."])
    with sessions.begin() as db:
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        workspace.setup = {
            **workspace.setup,
            investigation.PILOT: {
                "mode": "fixed",
                "write": True,
                "enquiry_digests": [sha256(data).hexdigest()],
            },
        }
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        evidence = _pdf(
            db,
            deal,
            data,
            "scope.pdf",
            parse_enquiry_pdf(data),
            quote="NZ-42 requires at least 150 m3/h water flow at 35 m head.",
            summary="Original buyer clause",
        )
        evidence_id = evidence.id

    assert not client.get(PATH).json()["enabled"]
    assert client.post(PATH, json={"requirement_id": str(requirement_id)}).status_code == 409

    with sessions.begin() as db:
        db.get(Requirement, requirement_id).clause_evidence_id = evidence_id
    assert client.get(PATH).json()["enabled"]
    result = client.post(PATH, json={"requirement_id": str(requirement_id)})
    assert result.status_code == 202 and result.json()["mode"] == "fixed"


def test_evidence_follow_up_names_the_missing_test_and_submission():
    criterion = investigation.Measurement(
        model="P100",
        metric="water flow",
        value=96,
        unit="m3/h",
        conditions=[
            "29 m head; total at the common discharge header with three duty pumps in parallel",
        ],
        quote="96 m3/h at 29 m head across three duty pumps.",
    )
    tools = investigation.Tools(criterion, [])
    state = {
        "mode": "fixed",
        "goal": "reviewed pump measurement",
        "steps": [{"input": {"action": "search"}, "result": {"hits": []}}],
        "decisions": 1,
        "question_rounds": 0,
    }
    status, pending = investigation.advance(tools, state, None)
    assert status == "waiting"
    question = pending["question"]
    for text in ("P100", "29 米扬程", "三台工作泵并联", "共用出水总管", "96 m³/h", "上传", "文件名"):
        assert text in question
