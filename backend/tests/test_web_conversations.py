import uuid

from app.auth import DEMO_WORKSPACE_ID, Identity, get_current_identity
from app.main import app
from app.seed import SYNTHETIC_DEAL_ID

from tests.test_api_postgres import client, test_database  # noqa: F401


def test_hosted_conversation_poll_restarts_due_work(client, test_database, monkeypatch):
    from app.config import Settings, get_settings
    from app.db.conversations import ConversationMessage

    path = "/api/v1/chat/conversations"
    thread = client.post(path, json={}).json()["id"]
    resource = f"{path}/{thread}"
    submitted = client.post(
        f"{resource}/messages",
        data={"request_id": str(uuid.uuid4()), "text": "请核对资料。"},
    )
    position = submitted.json()["items"][-1]["position"]
    calls = []
    settings = Settings(vercel_env="production")
    monkeypatch.setitem(app.dependency_overrides, get_settings, lambda: settings)

    def handle_pending(_, pending):
        calls.append(pending)
        with test_database.factory.begin() as db:
            db.get(ConversationMessage, pending).pending_at = None

    monkeypatch.setattr(
        "app.services.conversation_worker.process_submitted_message",
        handle_pending,
    )
    assert client.get(resource, params={"before": position}).status_code == 200
    assert calls == []
    assert client.get(resource).status_code == 200
    assert client.get(resource).status_code == 200
    assert calls == [position]


def test_home_conversation_reset_is_private_and_preserves_deal_thread(client):
    origin = "/api/v1/chat"
    home = client.post(f"{origin}/conversations", json={}).json()
    twin = client.post(f"{origin}/conversations", json={"deal_id": str(SYNTHETIC_DEAL_ID)}).json()
    assert home["id"] != twin["id"]
    reset = client.post(f"{origin}/conversations/new-home").json()
    assert reset["id"] != home["id"]
    assert client.get(f"{origin}/conversations/{twin['id']}").status_code == 200
    viewer = Identity(uuid.uuid4(), DEMO_WORKSPACE_ID, "viewer", "separate-session")
    app.dependency_overrides[get_current_identity] = lambda: viewer
    assert client.get(f"{origin}/conversations/{home['id']}").status_code == 404
    assert client.get(f"{origin}/conversations/{twin['id']}").status_code == 200


def test_message_is_persisted_once_when_client_retries(client, test_database, monkeypatch):
    from app.integrations.feishu_workspace_answers import WorkspaceAnswer
    from app.config import Settings
    from app.services.conversation_worker import process_one

    monkeypatch.setattr(
        "app.integrations.feishu_workspace_answers.answer_workspace",
        lambda *args, **kwargs: WorkspaceAnswer("这单仍需补充报告。"),
    )
    origin = "/api/v1/chat"
    thread = client.post(f"{origin}/conversations", json={"deal_id": str(SYNTHETIC_DEAL_ID)}).json()
    path = f"{origin}/conversations/{thread['id']}/messages"
    request = {"request_id": str(uuid.uuid4()), "text": "这单还缺什么？"}
    for _ in range(2):
        response = client.post(path, data=request)
        assert response.status_code == 202
    with test_database.factory() as db:
        assert process_one(db, Settings(), None)
        assert not process_one(db, Settings(), None)
    feed = client.get(f"{origin}/conversations/{thread['id']}").json()
    assert [item["content"] for item in feed["items"][-2:]] == [
        "这单还缺什么？",
        "这单仍需补充报告。",
    ]


def test_explicit_enquiry_confirmation_reuses_the_scoped_pdf(client, test_database, monkeypatch):
    from app.config import Settings
    from app.services.conversation_worker import process_one
    from app.services.deal_assistant import AssistantReply
    from tests.test_feishu import _text_pdf

    file = _text_pdf(["Please quote a pump."])
    receipts = []

    def reply(*args, attachment, confirmed_enquiry, **kwargs):
        receipts.append((attachment, confirmed_enquiry))
        return AssistantReply("已记录", {"intake_confirmation": not confirmed_enquiry})

    monkeypatch.setattr("app.services.deal_assistant.reply", reply)
    thread = client.post("/api/v1/chat/conversations", json={}).json()
    path = f"/api/v1/chat/conversations/{thread['id']}"
    upload = client.post(
        f"{path}/messages",
        data={"request_id": str(uuid.uuid4())},
        files={"file": ("enquiry.pdf", file, "application/pdf")},
    )
    assert upload.status_code == 202
    position = upload.json()["items"][-1]["position"]
    with test_database.factory() as db:
        assert process_one(db, Settings(), None)
        for _ in range(2):
            response = client.post(f"{path}/attachments/{position}/confirm-enquiry")
            assert response.status_code == 202
        assert process_one(db, Settings(), None)
        assert not process_one(db, Settings(), None)
    assert receipts == [(("enquiry.pdf", file), False), (("enquiry.pdf", file), True)]


def test_demo_reset_removes_active_archived_linked_and_pending_chat(client, test_database):
    from sqlalchemy import func, select

    from app.db.conversations import Conversation, ConversationMessage
    from app.db.models import Workspace
    from app.services.demo_reset import capture_baseline

    origin = "/api/v1/chat/conversations"
    previous = client.post(origin, json={}).json()["id"]
    current = client.post(f"{origin}/new-home").json()["id"]
    deal = client.post(origin, json={"deal_id": str(SYNTHETIC_DEAL_ID)}).json()["id"]
    assert len({previous, current, deal}) == 3
    request = {"request_id": str(uuid.uuid4()), "text": "这单还缺什么？"}
    assert client.post(f"{origin}/{deal}/messages", data=request).status_code == 202
    slot = {"start": "2026-12-02T11:00:00+08:00", "end": "2026-12-02T13:00:00+08:00"}
    with test_database.factory.begin() as db:
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        previous_setup = workspace.setup
        previous_slots = workspace.test_slots
        workspace.test_slots = [slot]
        db.flush()
        capture_baseline(db, DEMO_WORKSPACE_ID, [SYNTHETIC_DEAL_ID])
        db.add(
            ConversationMessage(
                conversation_id=uuid.UUID(deal),
                request_key="event:1",
                role="assistant",
                channel="feishu",
                content="已收到",
                details={},
            )
        )
    try:
        response = client.post("/api/v1/workspace/demo/reset", json={"confirmation": "重置演示"})
        assert response.status_code == 200
        with test_database.factory() as db:
            assert db.scalar(select(func.count()).select_from(Conversation)) == 0
            assert db.scalar(select(func.count()).select_from(ConversationMessage)) == 0
            assert db.get(Workspace, DEMO_WORKSPACE_ID).test_slots == [slot]
    finally:
        with test_database.factory.begin() as db:
            workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
            workspace.setup = previous_setup
            workspace.test_slots = previous_slots
