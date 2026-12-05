# ruff: noqa: F811
import json
from datetime import datetime
from uuid import uuid4

from sqlalchemy import func, select

from app.auth import DEMO_WORKSPACE_ID, Identity, get_current_identity
from app.config import Settings
from app.db.models import Company, Deal, Membership, User
from app.main import app
from app.seed import SYNTHETIC_DEAL_ID
from app.services.conversation_worker import process_one
from app.services.sales_quote_models import SalesLine, SalesTerms
from app.services.workspace_chat_actions import WorkspaceActionIntent
from tests.test_api_postgres import client, test_database  # noqa: F401

CHAT = "/api/v1/chat/conversations"


def test_workspace_action_intent_carries_structured_quote_and_delivery_fields():
    terms = SalesTerms(
        currency="EUR",
        lines=[SalesLine(sku="HL-F160", quantity=2, unit_price=1200)],
        languages=["en"],
    )
    intent = WorkspaceActionIntent(
        kind="delivery_actual",
        sales_terms=terms,
        stage="arrival",
        outcome="received",
        actual_at=datetime.fromisoformat("2026-12-05T09:00:00+08:00"),
        receipt_confirmed=True,
    )
    assert intent.sales_terms == terms
    assert intent.actual_at.tzinfo is not None
    assert intent.receipt_confirmed is True
    assert {"verify_quote", "delivery_plan", "complete_delivery"}.issubset(
        WorkspaceActionIntent.model_json_schema()["properties"]["kind"]["enum"]
    )


def propose(client, test_database, thread, text, intent):
    class Router:
        def analysis_ready(self):
            return True

        def analysis_completion(self, model, instructions, content, *, schema):
            if "first_message" in json.loads(content):
                return json.dumps({"title": "工作区资料更新"})
            assert "workspace_action" in schema["properties"]
            assert json.loads(content)["question"] == text
            return json.dumps(
                {
                    "sources": [],
                    "terms": [],
                    "portfolio": False,
                    "date_order": "updated",
                    "workspace_action": intent,
                }
            )

    path = f"{CHAT}/{thread}"
    submitted = client.post(
        f"{path}/messages",
        data={"request_id": str(uuid4()), "text": text},
    )
    assert submitted.status_code == 202
    with test_database.factory() as db:
        position = submitted.json()["items"][-1]["position"]
        assert process_one(db, Settings(), Router(), position=position)
    return client.get(path).json()["items"][-1]


def count_partner(test_database, name):
    with test_database.factory() as db:
        return db.scalar(
            select(func.count())
            .select_from(Company)
            .where(
                Company.legal_name == name,
                Company.workspace_id == DEMO_WORKSPACE_ID,
            )
        )


def test_chat_partner_change_requires_confirmation_and_is_idempotent(client, test_database):
    name = f"Horizon Pumps {uuid4().hex[:8]}"
    thread = client.post(f"{CHAT}/new-home").json()["id"]
    draft = propose(
        client,
        test_database,
        thread,
        f"添加伙伴 {name}，简介：工业泵维修",
        {"kind": "create_partner", "name": name, "description": "工业泵维修"},
    )
    assert draft["details"]["workspace_action"] is True
    assert count_partner(test_database, name) == 0
    endpoint = f"{CHAT}/{thread}/workspace-actions/{draft['position']}/confirm"
    for _ in range(2):
        confirmed = client.post(endpoint)
        assert confirmed.status_code == 200
        assert confirmed.json()["items"][-1]["details"]["sources"][0]["url"].startswith(
            "/companies/"
        )
        assert not confirmed.json()["items"][-2]["details"].get("workspace_action")
    assert count_partner(test_database, name) == 1


def test_chat_clarification_keeps_the_original_action(client, test_database):
    thread = client.post(f"{CHAT}/new-home").json()["id"]
    suffix = uuid4().hex[:8]
    name = f"澄海水泵 {suffix}"
    sku = f"P-19-{suffix}"
    first = propose(
        client,
        test_database,
        thread,
        f"添加产品 {name}",
        {"kind": "create_product", "name": name},
    )
    assert "型号" in first["content"]
    assert not first["details"].get("workspace_action")
    draft = propose(
        client,
        test_database,
        thread,
        f"型号是 {sku}",
        {"kind": "create_product", "name": name, "sku": sku},
    )
    assert draft["details"]["workspace_action"] is True
    assert name in draft["content"] and sku in draft["content"]
    assert (
        client.post(f"{CHAT}/{thread}/workspace-actions/{draft['position']}/confirm").status_code
        == 200
    )


def test_chat_deal_confirmation_checks_author_and_revision(client, test_database):
    thread = client.post(CHAT, json={"deal_id": str(SYNTHETIC_DEAL_ID)}).json()["id"]
    draft = propose(
        client,
        test_database,
        thread,
        "把这笔商机改名为鹿特丹工厂采购",
        {"kind": "edit_deal", "name": "鹿特丹工厂采购"},
    )
    assert draft["details"]["workspace_action"] is True
    endpoint = f"{CHAT}/{thread}/workspace-actions/{draft['position']}/confirm"
    identity = app.dependency_overrides[get_current_identity]
    with test_database.factory.begin() as db:
        user = User(id=uuid4(), auth_subject=f"chat-action-{uuid4()}")
        db.add(user)
        db.flush()
        db.add(Membership(workspace_id=DEMO_WORKSPACE_ID, user_id=user.id, role="editor"))
        colleague = Identity(user.id, DEMO_WORKSPACE_ID, "editor", user.auth_subject)
    app.dependency_overrides[get_current_identity] = lambda: colleague
    other_feed = client.get(f"{CHAT}/{thread}").json()
    assert other_feed["items"][-1]["position"] == draft["position"]
    assert not other_feed["items"][-1]["details"].get("workspace_action")
    assert client.post(endpoint).status_code == 404
    app.dependency_overrides[get_current_identity] = identity
    with test_database.factory.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        original_title = deal.title
        deal.revision += 1
    assert client.post(endpoint).status_code == 409
    assert client.get(f"/api/v1/deals/{SYNTHETIC_DEAL_ID}").json()["title"] == original_title


def test_chat_files_use_existing_folders_and_confirmed_move(client, test_database):
    name = f"贸易文件 {uuid4().hex[:8]}"
    file = f"{name}.pdf"
    from tests.test_feishu import _text_pdf

    uploaded = client.post(
        "/api/v1/files",
        files={
            "file": (file, _text_pdf(["Workspace document."]), "application/pdf"),
        },
    ).json()
    thread = client.post(f"{CHAT}/new-home").json()["id"]
    folder_draft = propose(
        client,
        test_database,
        thread,
        f"新建文件夹 {name}",
        {"kind": "create_folder", "name": name},
    )
    assert folder_draft["details"]["workspace_action"] is True
    assert (
        client.post(
            f"{CHAT}/{thread}/workspace-actions/{folder_draft['position']}/confirm"
        ).status_code
        == 200
    )
    folder = next(
        row for row in client.get("/api/v1/files").json()["folders"] if row["name"] == name
    )
    move = propose(
        client,
        test_database,
        thread,
        f"把 {file} 移到 {name}",
        {"kind": "move_file", "target": file, "destination": name},
    )
    assert move["details"]["workspace_action"] is True
    assert (
        client.post(f"{CHAT}/{thread}/workspace-actions/{move['position']}/confirm").status_code
        == 200
    )
    files = client.get("/api/v1/files", params={"folder_id": folder["id"]}).json()["files"]
    assert [item["id"] for item in files] == [uploaded["id"]]


def test_chat_upload_stays_private_until_confirmed_and_can_open_file(client, test_database):
    from tests.test_feishu import _text_pdf

    origin = client.post(f"{CHAT}/new-home").json()["id"]
    path = f"{CHAT}/{origin}"
    filename = f"Factory guide {uuid4().hex[:8]}.pdf"
    data = _text_pdf(["A workspace document for the team."])
    sent = client.post(
        f"{path}/messages",
        data={"request_id": str(uuid4()), "text": "请把这份 PDF 保存到公司文件"},
        files={"file": (filename, data, "application/pdf")},
    )
    assert sent.status_code == 202
    position = sent.json()["items"][-1]["position"]
    with test_database.factory() as db:
        assert process_one(db, Settings(), None, position=position)
    draft = client.get(path).json()["items"][-1]
    assert draft["details"]["workspace_action"] is True
    assert not any(
        item["filename"] == filename for item in client.get("/api/v1/files").json()["files"]
    )
    stored = client.post(f"{path}/workspace-actions/{draft['position']}/confirm")
    assert stored.status_code == 200
    receipt = stored.json()["items"][-1]["details"]["sources"][0]["url"]
    file = next(
        item for item in client.get("/api/v1/files").json()["files"] if item["filename"] == filename
    )
    assert receipt == f"/files?selected={file['id']}"
    assert client.get(f"/api/v1/files/{file['id']}/download").content == data


def test_search_workspace_files_respects_viewer_and_private_scope(client, test_database):
    from app.db.workspace_files import WorkspaceFile
    from app.services.workspace_chat_actions import find_files

    shared_id, private_id = uuid4(), uuid4()
    original_actor = app.dependency_overrides[get_current_identity]()
    token = uuid4().hex[:8]
    with test_database.factory.begin() as db:
        db.add_all([
            WorkspaceFile(
                id=shared_id, workspace_id=DEMO_WORKSPACE_ID, uploaded_by=original_actor.user_id,
                filename=f"海运清单 {token}.pdf", digest=token.ljust(64, "0"), data=b"%PDF",
                links=[],
            ),
            WorkspaceFile(
                id=private_id, workspace_id=DEMO_WORKSPACE_ID, uploaded_by=original_actor.user_id,
                private_to=original_actor.user_id, filename=f"私有海运清单 {token}.pdf",
                digest=token.ljust(64, "1"), data=b"%PDF", links=[],
            ),
        ])
    viewer = Identity(uuid4(), DEMO_WORKSPACE_ID, "viewer", "file-search-viewer")
    with test_database.factory() as db:
        rows = find_files(db, viewer, f"搜索工作区文件：{token}")
    assert rows == [{"label": f"海运清单 {token}.pdf", "url": f"/files?selected={shared_id}"}]
