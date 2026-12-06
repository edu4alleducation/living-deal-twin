# ruff: noqa: F811
"""End-to-end lifecycle coverage for confirmed Twin workspace actions."""

import json
from datetime import date, datetime
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, select

from app.auth import DEMO_WORKSPACE_ID
from app.config import Settings
from app.db.conversations import Conversation, ConversationMessage
from app.db.models import Deal, Workspace
from app.db.workflows import EvidenceDocument
from app.integrations.feishu_workspace_answers import ACTION_INTAKE
from app.seed import SYNTHETIC_DEAL_ID
from app.services import delivery
from app.services.conversation_worker import process_one
from app.services.sales_quote_models import SalesLine, SalesTerms
from app.services.workspace_chat_actions import WorkspaceActionIntent
from tests.test_api_postgres import client, test_database  # noqa: F401
from tests.test_workspace_chat_actions import propose

CHAT = "/api/v1/chat/conversations"
BEIJING = "+08:00"


def moment(day: int, hour: int, minute: int = 0) -> datetime:
    return datetime.fromisoformat(
        f"2026-12-{day:02}T{hour:02}:{minute:02}:00{BEIJING}"
    )


@pytest.fixture
def action_case(test_database, monkeypatch):
    """Reset the stable synthetic deal while retaining its real seeded evidence."""

    monkeypatch.setattr(delivery, "quote_checks", lambda *args, **kwargs: ([], []))
    monkeypatch.setattr(
        delivery,
        "_screening_checks",
        lambda *args, **kwargs: ({}, [], {}),
    )
    from app.services import delivery_execution

    monkeypatch.setattr(delivery, "utc_now", lambda: moment(20, 12))
    monkeypatch.setattr(delivery_execution, "utc_now", lambda: moment(20, 12))
    with test_database.factory.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        deal.delivery = {}
        deal.commercial_stage = "evaluating"
        deal.lifecycle_state = "active"
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        workspace.test_slots = [
            {
                "label": "Agent lifecycle bench",
                "start": moment(8, 9).isoformat(),
                "end": moment(8, 11).isoformat(),
            }
        ]
        for conversation in db.scalars(
            select(Conversation).where(
                Conversation.workspace_id == DEMO_WORKSPACE_ID,
                Conversation.deal_id == SYNTHETIC_DEAL_ID,
            )
        ):
            db.execute(
                delete(ConversationMessage).where(
                    ConversationMessage.conversation_id == conversation.id
                )
            )
            conversation.archived_at = None
        db.flush()
        title = deal.title
    return title


def _thread(client, deal_id: UUID = SYNTHETIC_DEAL_ID) -> str:
    response = client.post(CHAT, json={"deal_id": str(deal_id)})
    assert response.status_code == 200, response.text
    return response.json()["id"]


def _confirm(client, thread: str, draft: dict, *, expected: int = 200):
    response = client.post(
        f"{CHAT}/{thread}/workspace-actions/{draft['position']}/confirm"
    )
    assert response.status_code == expected, response.text
    return response


def _state(test_database):
    with test_database.factory() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        return deal.revision, json.loads(json.dumps(deal.delivery or {}))


def _propose(client, test_database, thread, text, intent):
    draft = propose(client, test_database, thread, text, intent)
    assert draft["details"].get("workspace_action") is True
    with test_database.factory() as db:
        message = db.get(ConversationMessage, draft["position"])
        proposal = message.details["action_proposal"]
    assert proposal["kind"] == intent["kind"]
    return draft


def _proposal(test_database, draft):
    with test_database.factory() as db:
        return db.get(ConversationMessage, draft["position"]).details["action_proposal"]


def _workspace_action_properties(schema):
    node = schema["properties"]["workspace_action"]
    return node.get("properties") or schema["$defs"]["WorkspaceActionIntent"]["properties"]


def test_action_router_prompt_and_structured_fields_are_exercised():
    """The controlled router receives the new action schema and guarded prompt."""

    from app.integrations.feishu_workspace_answers import plan_workspace_question

    calls = []

    class Router:
        def analysis_ready(self):
            return True

        def analysis_completion(self, model, instructions, content, *, schema):
            calls.append((instructions, schema, json.loads(content)))
            return json.dumps(
                {
                    "sources": [],
                    "terms": [],
                    "portfolio": False,
                    "date_order": "updated",
                    "workspace_action": {
                        "kind": "delivery_actual",
                        "stage": "inspection",
                        "outcome": "passed",
                        "actual_at": moment(8, 9).isoformat(),
                    },
                }
            )

    plan = plan_workspace_question(
        Router(),
        "请记录本单实际验收通过，并说明当前依据。",
        True,
        allow_workspace_action=True,
    )
    assert plan.workspace_action.stage == "inspection"
    assert len(calls) == 1
    instructions, schema, request = calls[0]
    assert request["question"].startswith("请记录本单")
    assert "current message is the only authority" in instructions
    properties = _workspace_action_properties(schema)
    assert {"sales_terms", "delivery_inputs", "accepted_on", "actual_at"}.issubset(properties)
    assert {"release_number", "receipt_confirmed", "document_id"}.issubset(properties)


def test_quote_actions_prepare_without_mutation_then_confirm_real_domain_flow(
    client,
    test_database,
    action_case,
):
    title = action_case
    thread = _thread(client)

    before_revision, before_delivery = _state(test_database)
    verified = _propose(
        client,
        test_database,
        thread,
        f"确认报价核验已完成：{title}",
        {"kind": "verify_quote", "target": title},
    )
    assert _state(test_database) == (before_revision, before_delivery)
    _confirm(client, thread, verified)
    revision, delivery_state = _state(test_database)
    assert revision == before_revision + 1
    assert delivery_state["quotation_verified"]

    terms = {
        "market": "DE",
        "currency": "EUR",
        "lines": [{"sku": "SYNTH-UNIT-700", "quantity": 2, "unit_price": 1250}],
        "languages": ["en"],
        "validity_days": 14,
        "delivery_term": "DAP",
        "delivery_place": "Hamburg",
    }
    saved = _propose(
        client,
        test_database,
        thread,
        f"保存我方报价草稿：{title}，型号 SYNTH-UNIT-700，数量 2，单价 1250 EUR，英文。",
        {"kind": "save_seller_quote", "target": title, "sales_terms": terms},
    )
    saved_body = _proposal(test_database, saved)["body"]
    assert saved_body["terms"]["lines"][0]["unit_price"] == "1250"
    assert _state(test_database)[0] == revision
    _confirm(client, thread, saved)
    revision, delivery_state = _state(test_database)
    assert revision == before_revision + 2
    assert delivery_state["sales_draft"]["terms"]["currency"] == "EUR"

    issued = _propose(
        client,
        test_database,
        thread,
        f"签发我方报价：{title}",
        {"kind": "issue_seller_quote", "target": title},
    )
    assert _state(test_database)[0] == revision
    _confirm(client, thread, issued)
    revision, delivery_state = _state(test_database)
    assert revision == before_revision + 3
    assert len(delivery_state["sales_offers"]) == 1
    assert delivery_state["quote"]

    buyer = _propose(
        client,
        test_database,
        thread,
        f"记录买方已接受报价：{title}，接受日期 2026-12-04。",
        {
            "kind": "quote_decision",
            "target": title,
            "quote_decision": "confirm_buyer",
            "accepted_on": "2026-12-04",
        },
    )
    buyer_body = _proposal(test_database, buyer)["body"]
    assert buyer_body["decision"] == "confirm_buyer"
    assert _state(test_database)[0] == revision
    _confirm(client, thread, buyer)
    revision, delivery_state = _state(test_database)
    assert revision == before_revision + 4
    assert delivery_state["order"]["accepted_on"] == "2026-12-04"
    with test_database.factory() as db:
        assert db.get(Deal, SYNTHETIC_DEAL_ID).commercial_stage == "won"


def test_delivery_plan_actual_retry_and_completion_use_real_confirmations(
    client,
    test_database,
    action_case,
):
    title = action_case
    thread = _thread(client)

    # Put the deal into an actual confirmed order through the same chat action path.
    verified = _propose(
        client,
        test_database,
        thread,
        f"确认报价核验已完成：{title}",
        {"kind": "verify_quote", "target": title},
    )
    _confirm(client, thread, verified)
    terms = {
        "market": "DE",
        "currency": "EUR",
        "lines": [{"sku": "SYNTH-UNIT-700", "quantity": 2, "unit_price": 1250}],
        "languages": ["en"],
    }
    saved = _propose(
        client,
        test_database,
        thread,
        f"保存我方报价草稿：{title}，型号 SYNTH-UNIT-700，数量 2，单价 1250 EUR，英文。",
        {"kind": "save_seller_quote", "target": title, "sales_terms": terms},
    )
    _confirm(client, thread, saved)
    issued = _propose(
        client,
        test_database,
        thread,
        f"签发我方报价：{title}",
        {"kind": "issue_seller_quote", "target": title},
    )
    _confirm(client, thread, issued)
    buyer = _propose(
        client,
        test_database,
        thread,
        f"记录买方已接受报价：{title}，接受日期 2026-12-04。",
        {
            "kind": "quote_decision",
            "target": title,
            "quote_decision": "confirm_buyer",
            "accepted_on": "2026-12-04",
        },
    )
    _confirm(client, thread, buyer)

    inputs = {
        "ready_at": moment(8, 8).isoformat(),
        "due_at": moment(12, 18).isoformat(),
        "test_minutes": 60,
        "release_minutes": 30,
        "freight": [],
        "transit_minutes": 120,
        "cargo_cutoff": moment(8, 14).isoformat(),
        "buyer_available_from": moment(8, 9).isoformat(),
        "buyer_available_until": moment(8, 12).isoformat(),
    }
    before_revision, before_delivery = _state(test_database)
    plan = _propose(
        client,
        test_database,
        thread,
        f"更新交付排程：{title}，备货 2026-12-08 08:00+08:00，截止 2026-12-12 18:00+08:00。",
        {"kind": "delivery_plan", "target": title, "delivery_inputs": inputs},
    )
    proposal = _proposal(test_database, plan)
    assert "尚未保存" in plan["content"]
    assert proposal["body"]["inputs"]["transit_minutes"] == 120
    assert _state(test_database) == (before_revision, before_delivery)
    _confirm(client, thread, plan)
    revision, delivery_state = _state(test_database)
    assert revision == before_revision + 1
    assert delivery_state["inputs"]["transit_minutes"] == 120

    failed = _propose(
        client,
        test_database,
        thread,
        f"记录实际验收失败：{title}，实际时间 2026-12-08 09:00+08:00，设备未通过。",
        {
            "kind": "delivery_actual",
            "target": title,
            "stage": "inspection",
            "outcome": "failed",
            "actual_at": moment(8, 9).isoformat(),
            "reason": "设备未通过",
        },
    )
    assert _state(test_database)[0] == revision
    _confirm(client, thread, failed)
    revision, delivery_state = _state(test_database)
    assert delivery_state["actual"]["inspection"]["outcome"] == "failed"
    assert revision == before_revision + 2

    completion = _propose(
        client,
        test_database,
        thread,
        f"完成交付：{title}",
        {"kind": "complete_delivery", "target": title},
    )
    _confirm(client, thread, completion, expected=409)
    assert _state(test_database)[0] == revision

    retry = _propose(
        client,
        test_database,
        thread,
        f"记录实际验收通过：{title}，实际时间 2026-12-08 10:00+08:00。",
        {
            "kind": "delivery_actual",
            "target": title,
            "stage": "inspection",
            "outcome": "passed",
            "actual_at": moment(8, 10).isoformat(),
        },
    )
    blocked = _confirm(client, thread, retry, expected=409)
    assert blocked.json()["error"]["code"] == "inspection_checklist_incomplete"
    preparation = f"/api/v1/deals/{SYNTHETIC_DEAL_ID}/delivery/preparation"
    checklist = client.get(preparation).json()["inspection"]
    assert {item["title"] for item in checklist["items"]} >= {
        "型号与数量", "外观与附件", "运行检查", "性能与测试记录", "最终复核",
    }
    approved = client.put(f"{preparation}/inspection", json={
        "base_revision": revision, "checklist": {**checklist, "reviewed": True},
    })
    assert approved.status_code == 200, approved.text
    assert approved.json()["record"]["inspection_checklist"]["items"][0]["result"] == "pending"
    checked = client.put(f"{preparation}/inspection", json={
        "base_revision": approved.json()["revision"],
        "checklist": {"reviewed": True, "items": [{**item, "result": "passed"} for item in checklist["items"]]},
    })
    assert checked.status_code == 200, checked.text
    retry = _propose(
        client, test_database, thread, f"记录实际验收通过：{title}，实际时间 2026-12-08 10:00+08:00。",
        {"kind": "delivery_actual", "target": title, "stage": "inspection", "outcome": "passed",
         "actual_at": moment(8, 10).isoformat()},
    )
    _confirm(client, thread, retry)
    revision, delivery_state = _state(test_database)
    assert delivery_state["actual_history"]["inspection"][-1]["outcome"] == "passed"

    dispatched = _propose(
        client,
        test_database,
        thread,
        f"记录实际发运：{title}，实际时间 2026-12-08 12:00+08:00。",
        {
            "kind": "delivery_actual",
            "target": title,
            "stage": "dispatch",
            "outcome": "dispatched",
            "actual_at": moment(8, 12).isoformat(),
        },
    )
    blocked = _confirm(client, thread, dispatched, expected=409)
    assert blocked.json()["error"]["code"] == "dispatch_documents_required"
    submitted = client.post(f"{CHAT}/{thread}/messages", data={
        "request_id": str(uuid4()),
        "text": (
            "卖方地址：Rehearsal seller address\n"
            "买方地址：Rehearsal buyer address\n"
            "包装: BOX-01 | Crate | 100 | 80 | 60 | 90 | 100 | SYNTH-UNIT-700 | 2 |"
        ),
    })
    assert submitted.status_code == 202, submitted.text
    with test_database.factory() as db:
        assert process_one(db, Settings(), object(), position=submitted.json()["items"][-1]["position"])
    assert "已填入 1 件包装" in client.get(f"{CHAT}/{thread}").json()["items"][-1]["content"]
    shipment = client.get(f"/api/v1/deals/{SYNTHETIC_DEAL_ID}/delivery/preparation").json()["dispatch"]
    assert shipment["seller_address"] == "Rehearsal seller address"
    assert shipment["buyer_address"] == "Rehearsal buyer address"
    assert shipment["packages"][0]["items"][0]["quantity"] == 2
    assert shipment["packages"][0]["checked"] is False
    revision, _ = _state(test_database)
    shipment.update(
        dispatch_date="2026-12-08", delivery_term="DAP", delivery_place="Rehearsal destination",
    )
    issue = client.put(f"/api/v1/deals/{SYNTHETIC_DEAL_ID}/delivery/preparation/dispatch", json={
        "shipment": shipment, "base_revision": revision, "issue": True,
    })
    assert issue.status_code == 200, issue.text
    assert not issue.json()["record"]["dispatch_draft"]["packages"][0]["checked"]
    assert len(issue.json()["record"]["dispatch_issues"]) == 1
    for kind in ("invoice", "packing-list"):
        document = client.get(f"{preparation}/1/{kind}.pdf")
        assert document.status_code == 200
        assert document.content.startswith(b"%PDF-")
    dispatched = _propose(
        client, test_database, thread, f"记录实际发运：{title}，实际时间 2026-12-08 12:00+08:00。",
        {"kind": "delivery_actual", "target": title, "stage": "dispatch", "outcome": "dispatched",
         "actual_at": moment(8, 12).isoformat()},
    )
    blocked = _confirm(client, thread, dispatched, expected=409)
    assert blocked.json()["error"]["code"] == "dispatch_packages_unchecked"
    shipment = issue.json()["record"]["dispatch_draft"]
    shipment["packages"][0]["checked"] = True
    packed = client.put(f"{preparation}/dispatch", json={
        "shipment": shipment, "base_revision": issue.json()["revision"], "issue": False,
    })
    assert packed.status_code == 200, packed.text
    assert packed.json()["record"]["dispatch_draft"]["packages"][0]["checked"]
    assert len(packed.json()["record"]["dispatch_issues"]) == 1
    dispatched = _propose(
        client, test_database, thread, f"记录实际发运：{title}，实际时间 2026-12-08 12:00+08:00。",
        {"kind": "delivery_actual", "target": title, "stage": "dispatch", "outcome": "dispatched",
         "actual_at": moment(8, 12).isoformat()},
    )
    _confirm(client, thread, dispatched)
    revision, delivery_state = _state(test_database)
    assert delivery_state["actual"]["dispatch"]["outcome"] == "dispatched"

    with test_database.factory() as db:
        document_id = db.scalar(
            select(EvidenceDocument.id)
            .where(EvidenceDocument.deal_id == SYNTHETIC_DEAL_ID)
            .order_by(EvidenceDocument.created_at, EvidenceDocument.id)
            .limit(1)
        )
    assert document_id is not None
    received_text = (
        f"记录商机：{title}，依据文件 ID {document_id}。\n"
        "到货实际收到：货物已完整、正确收到。实际时间 2026-12-10 15:00+08:00。"
    )
    received = _propose(
        client,
        test_database,
        thread,
        received_text,
        {
            "kind": "delivery_actual",
            "target": title,
            "stage": "arrival",
            "outcome": "received",
            "actual_at": moment(10, 15).isoformat(),
            "document_id": str(document_id),
            "receipt_confirmed": True,
        },
    )
    received_body = _proposal(test_database, received)["body"]
    assert received_body["document_id"] == str(document_id)
    assert received_body["receipt_confirmed"] is True
    _confirm(client, thread, received)
    revision, delivery_state = _state(test_database)
    assert delivery_state["actual"]["arrival"]["outcome"] == "received"
    assert delivery_state["actual"]["arrival"]["receipt_confirmed"] is True
    assert delivery_state["actual"]["arrival"]["document_id"] == str(document_id)

    closed = _propose(
        client,
        test_database,
        thread,
        f"完成交付：{title}",
        {"kind": "complete_delivery", "target": title},
    )
    _confirm(client, thread, closed)
    assert _state(test_database)[0] == revision + 1
    with test_database.factory() as db:
        assert delivery.case_view(db, db.get(Deal, SYNTHETIC_DEAL_ID)).phase == "completed"


def test_actual_receipt_guard_and_stale_proposal_are_not_bypassed(
    client,
    test_database,
    action_case,
):
    title = action_case
    thread = _thread(client)

    # The structured intent must not manufacture the explicit complete/correct receipt claim.
    submitted = client.post(
        f"{CHAT}/{thread}/messages",
        data={
            "request_id": str(uuid4()),
            "text": f"到货收到：{title}，实际时间 2026-12-10 15:00+08:00。",
        },
    )
    assert submitted.status_code == 202
    position = submitted.json()["items"][-1]["position"]

    class Router:
        def analysis_ready(self):
            return True

        def analysis_completion(self, model, instructions, content, *, schema):
            assert "receipt_confirmed" in _workspace_action_properties(schema)
            return json.dumps({
                "sources": [], "terms": [], "portfolio": False, "date_order": "updated",
                "workspace_action": {
                    "kind": "delivery_actual", "target": title,
                    "stage": "arrival", "outcome": "received",
                    "actual_at": moment(10, 15).isoformat(),
                    "receipt_confirmed": False,
                },
            })

    with test_database.factory() as db:
        assert process_one(db, Settings(), Router(), position=position)
    clarification = client.get(f"{CHAT}/{thread}").json()["items"][-1]
    assert not clarification["details"].get("workspace_action")
    assert "完整" in clarification["content"] or "正确" in clarification["content"]

    stale = _propose(
        client,
        test_database,
        thread,
        f"确认报价核验已完成：{title}",
        {"kind": "verify_quote", "target": title},
    )
    revision, delivery_state = _state(test_database)
    with test_database.factory.begin() as db:
        db.get(Deal, SYNTHETIC_DEAL_ID).revision += 1
    response = _confirm(client, thread, stale, expected=409)
    assert response is not None
    assert _state(test_database) == (revision + 1, delivery_state)


def test_split_delivery_actions_require_explicit_release_number(
    client,
    test_database,
    action_case,
):
    title = action_case
    with test_database.factory.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        deal.commercial_stage = "won"
        record = delivery.DeliveryRecord.model_validate({
            "order": {
                "actor": str(deal.created_by),
                "at": moment(4, 9).isoformat(),
                "accepted_on": date(2026, 12, 4).isoformat(),
            },
            "releases": [
                {"number": 1, "items": {"SYNTH-UNIT-700": 1}},
                {"number": 2, "items": {"SYNTH-UNIT-700": 1}},
            ],
        })
        deal.delivery = record.model_dump(mode="json")
    thread = _thread(client)
    text = f"记录实际验收通过：{title}，实际时间 2026-12-08 09:00+08:00。"
    submitted = client.post(
        f"{CHAT}/{thread}/messages",
        data={"request_id": str(uuid4()), "text": text},
    )
    assert submitted.status_code == 202
    position = submitted.json()["items"][-1]["position"]

    class Router:
        def analysis_ready(self):
            return True

        def analysis_completion(self, model, instructions, content, *, schema):
            return json.dumps({
                "sources": [], "terms": [], "portfolio": False, "date_order": "updated",
                "workspace_action": {
                    "kind": "delivery_actual", "target": title,
                    "stage": "inspection", "outcome": "passed",
                    "actual_at": moment(8, 9).isoformat(),
                },
            })

    with test_database.factory() as db:
        assert process_one(db, Settings(), Router(), position=position)
    clarification = client.get(f"{CHAT}/{thread}").json()["items"][-1]
    assert not clarification["details"].get("workspace_action")
    assert "第几批" in clarification["content"]


def test_workspace_action_intent_accepts_structured_lifecycle_values():
    terms = SalesTerms(
        market="DE",
        currency="EUR",
        lines=[SalesLine(sku="SYNTH-UNIT-700", quantity=2, unit_price=1250)],
        languages=["en"],
    )
    intent = WorkspaceActionIntent(
        kind="delivery_actual",
        sales_terms=terms,
        stage="arrival",
        outcome="received",
        actual_at=moment(10, 15),
        release_number=1,
        receipt_confirmed=True,
        document_id=uuid4(),
    )
    assert intent.sales_terms == terms
    assert intent.receipt_confirmed
    assert "delivery_plan" in ACTION_INTAKE


def test_legacy_approve_quote_intent_cannot_skip_quotation_preparation(client, test_database, action_case):
    thread = _thread(client)
    before_revision, before_record = _state(test_database)
    draft = propose(
        client, test_database, thread, "核验已完成，请批准继续准备报价。",
        {"kind": "quote_decision", "quote_decision": "approve_quote"},
    )
    assert _proposal(test_database, draft)["kind"] == "verify_quote"
    assert _state(test_database) == (before_revision, before_record)
    _confirm(client, thread, draft)
    _, record = _state(test_database)
    assert record.get("quotation_verified")
    assert not record.get("quote")
    assert not record.get("order")
