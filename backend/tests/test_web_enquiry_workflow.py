from uuid import UUID, uuid4

import pytest

from app.auth import DEMO_WORKSPACE_ID, Identity, get_current_identity
from app.config import Settings
from app.db.conversations import ConversationMessage
from app.db.models import Deal, Workspace, utc_now
from app.integrations.feishu_documents import Enquiry
from app.integrations.providers import ProviderResult
from app.main import app
from app.services import conversation_worker, deal_assistant, enquiry_drafts
from tests.test_api_postgres import client, test_database  # noqa: F401
from tests.test_feishu import _text_pdf

CHAT = "/api/v1/chat/conversations"


@pytest.mark.parametrize("selection", ["button", "typed", "disabled", "replaced", "legacy"])
def test_enquiry_workflow_uses_the_current_chat_attachment(
    client, test_database, monkeypatch, selection,  # noqa: F811
):
    buyer = f"Polder Works {uuid4().hex[:8]}"
    attachment = _text_pdf([f"Buyer: {buyer}", "Please quote a pump for the Netherlands."])
    enquiry = Enquiry(
        buyer=buyer, country="Netherlands", market_quote="for the Netherlands",
    )
    assessed = []
    classified = []

    def assess(*args):
        assessed.append(True)
        return ProviderResult("zhihu", "ok", "", utc_now(), []), {}

    def classify(*args, **kwargs):
        classified.append(True)
        return "enquiry", enquiry

    monkeypatch.setattr(deal_assistant, "classify_website_rfq", classify)
    monkeypatch.setattr(enquiry_drafts, "prepare_enquiry", assess)

    with test_database.factory.begin() as db:
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        previous = workspace.setup
        workspace.setup = {
            **(previous or {}),
            "version": 1,
            "workflows": ["equipment", "spares"],
            "default_workflow": None,
        }

    def send(thread, text, *, file=None):
        response = client.post(
            f"{CHAT}/{thread}/messages",
            data={"request_id": str(uuid4()), "text": text},
            files={"file": ("buyer-rfq.pdf", file, "application/pdf")} if file else None,
        )
        assert response.status_code == 202
        position = response.json()["items"][-1]["position"]
        with test_database.factory() as db:
            assert conversation_worker.process_one(db, Settings(), None, position=position)
        return position, client.get(f"{CHAT}/{thread}").json()["items"][-1]

    try:
        thread = client.post(f"{CHAT}/new-home").json()["id"]
        if selection == "button":
            _, guidance = send(thread, "我想新建商机。")
            assert "买方询盘 PDF" in guidance["content"]
            assert "买方名称、目的地和所需产品或规格" in guidance["content"]
            assert "商机草稿供你确认" in guidance["content"]
            assert client.get(f"{CHAT}/{thread}").json()["deal_id"] is None
        attachment_note = "" if selection == "button" else "新建商机：这份买家询盘需要跟进。"
        upload, prompt = send(thread, attachment_note, file=attachment)
        choices = prompt["details"]["choices"]
        assert "enquiry_extraction" not in prompt["details"]
        assert [item["label"] for item in choices] == ["完整设备出口", "零部件与备件出口"]
        assert not assessed

        foreign = Identity(uuid4(), DEMO_WORKSPACE_ID, "editor", "another-editor")
        with monkeypatch.context() as overrides:
            overrides.setitem(app.dependency_overrides, get_current_identity, lambda: foreign)
            response = client.post(
                f"{CHAT}/{thread}/messages",
                data={"request_id": str(uuid4()), "text": choices[1]["value"]},
            )
            assert response.status_code == 404

        if selection == "disabled":
            with test_database.factory.begin() as db:
                workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
                workspace.setup = {**workspace.setup, "workflows": ["equipment"]}
        if selection == "replaced":
            _, newer = send(thread, "新建商机：第二份询盘。", file=attachment)
            assert newer["details"]["choices"][1]["value"] != choices[1]["value"]
        if selection == "legacy":
            with test_database.factory.begin() as db:
                message = db.get(ConversationMessage, prompt["position"])
                message.details = {
                    key: value for key, value in message.details.items()
                    if key != "enquiry_extraction"
                }

        selected, answer = send(thread, choices[1]["label" if selection == "typed" else "value"])
        if selection in {"disabled", "replaced"}:
            assert "流程选项已失效" in answer["content"]
            assert not assessed
            return

        assert assessed == [True]
        expected_extractions = 2 if selection == "legacy" else 1
        assert len(classified) == expected_extractions
        file_url = f"/api/v1/files/{answer['details']['assessment_file_id']}"
        assert client.get(f"{file_url}/download").content == attachment
        assert answer["details"]["attachment_position"] == upload
        with test_database.factory() as db:
            assert db.get(ConversationMessage, upload).payload is None
            assert db.get(ConversationMessage, selected).content == choices[1]["label"]
        approved = client.post(f"{file_url}/approve-enquiry", json={})
        assert approved.status_code == 200
        deal_id = approved.json()["assessment"]["deal_id"]
        with test_database.factory() as db:
            assert db.get(Deal, UUID(deal_id)).workflow["key"] == "spares"
        deal_chat = client.post(CHAT, json={"deal_id": deal_id}).json()
        assert deal_chat["items"][0]["details"]["filename"] == "buyer-rfq.pdf"
        if attachment_note:
            assert deal_chat["items"][0]["content"] == attachment_note
        assert len(deal_chat["items"]) == 3
        confirmation, checklist = deal_chat["items"][1:]
        assert confirmation["content"] == "商机已创建。你现在可以在此商机对话中继续处理。"
        assert confirmation["details"]["enquiry_created"] is True
        assert not checklist["details"].get("enquiry_created")
        assert [section["label"] for section in checklist["details"]["sections"]][:2] == ["已核对", "待处理"]
        assert checklist["details"].get("sources")
        assert not checklist["details"].get("compliance_discoveries")

        _, stale = send(thread, choices[1]["value"])
        assert "流程选项已失效" in stale["content"]
        assert len(assessed) == 1

        fresh_thread = client.post(f"{CHAT}/new-home").json()["id"]
        _, duplicate = send(fresh_thread, "这份买家询盘已经跟进了吗？", file=attachment)
        assert duplicate["details"]["deal_id"] == deal_id
        assert len(classified) == expected_extractions
        assert len(assessed) == 1
    finally:
        with test_database.factory.begin() as db:
            db.get(Workspace, DEMO_WORKSPACE_ID).setup = previous
