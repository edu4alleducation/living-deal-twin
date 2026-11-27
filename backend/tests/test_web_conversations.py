import uuid

from app.auth import DEMO_WORKSPACE_ID, Identity, get_current_identity
from app.main import app
from app.seed import SYNTHETIC_DEAL_ID

from tests.test_api_postgres import client, test_database  # noqa: F401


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
