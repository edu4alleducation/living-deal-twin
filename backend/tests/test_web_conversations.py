# ruff: noqa: F811
import uuid

from app.auth import DEMO_WORKSPACE_ID, Identity, get_current_identity
from app.main import app
from app.seed import SYNTHETIC_DEAL_ID

from tests.test_api_postgres import client, test_database  # noqa: F401


def test_evidence_batch_waits_for_all_chunks_and_has_one_checklist(client, test_database, monkeypatch):
    from sqlalchemy import select

    from app.config import Settings
    from app.db.conversations import ConversationMessage
    from app.services.conversation_worker import process_one
    from app.services.deal_assistant import AssistantReply

    root = "/api/v1/chat/conversations"
    chat = client.post(root, json={"deal_id": str(SYNTHETIC_DEAL_ID)}).json()
    chat_id = chat["id"]
    resource = f"{root}/{chat_id}"
    before = {item["position"] for item in chat["items"]}

    def batch_items(response):
        return [item for item in response.json()["items"] if item["position"] not in before]

    batch_id = str(uuid.uuid4())
    validated = []

    def check_pdf(*args, attachment, **kwargs):
        validated.append(attachment[0])
        return AssistantReply("已核对。")

    monkeypatch.setattr("app.services.deal_assistant.reply", check_pdf)

    def submit(offset, filename):
        return client.post(
            f"{resource}/messages/batch",
            data={"request_id": batch_id, "total_files": 2, "offset": offset},
            files=[("files", (filename, b"%PDF-1.4", "application/pdf"))],
        )

    first = submit(0, "a.pdf")
    assert first.status_code == 202, first.text
    assert not batch_items(first)
    assert submit(0, "changed.pdf").status_code == 409
    second = submit(1, "b.pdf")
    assert second.status_code == 202, second.text
    assert [item["details"]["filename"] for item in batch_items(second)] == ["a.pdf", "b.pdf"]
    assert all(item["pending"] for item in batch_items(second))
    assert {item["details"]["upload_request_id"] for item in batch_items(second)} == {batch_id}
    assert submit(0, "a.pdf").status_code == 202
    with test_database.factory() as db:
        job = db.scalar(select(ConversationMessage).where(
            ConversationMessage.conversation_id == uuid.UUID(chat_id),
            ConversationMessage.request_key.endswith(batch_id),
        ))
        position = job.position
        assert process_one(db, Settings(), object(), position=position)
        still_pending = batch_items(client.get(resource))
        assert not [item for item in still_pending if item["role"] == "assistant"]
        assert all(item["pending"] for item in still_pending)
        assert process_one(db, Settings(), object(), position=position)
        assert not process_one(db, Settings(), object(), position=position)
    assert validated == ["a.pdf", "b.pdf"]
    assert submit(1, "b.pdf").status_code == 202
    answers = [item for item in batch_items(client.get(resource)) if item["role"] == "assistant"]
    assert len(answers) == 1
    assert answers[0]["content"] == "已处理 2 份 PDF。"
    assert len(answers[0]["details"]["attachment_positions"]) == 2
    assert "待处理" in {item["label"] for item in answers[0]["details"]["sections"]}


def test_hosted_conversation_poll_restarts_due_work(client, test_database, monkeypatch):
    from app.config import Settings, get_settings
    from app.db.conversations import ConversationMessage

    path = "/api/v1/chat/conversations"
    thread = client.post("/api/v1/chat/conversations/new-home").json()["id"]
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
    from types import SimpleNamespace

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
    position = response.json()["items"][-1]["position"]
    provider = SimpleNamespace(analysis_ready=lambda: False)
    with test_database.factory() as db:
        assert process_one(db, Settings(), provider, position=position)
        assert not process_one(db, Settings(), provider, position=position)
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
        assert process_one(db, Settings(), None, position=position)
        for _ in range(2):
            response = client.post(f"{path}/attachments/{position}/confirm-enquiry")
            assert response.status_code == 202
        confirmed_position = response.json()["items"][-1]["position"]
        assert process_one(db, Settings(), None, position=confirmed_position)
        assert not process_one(db, Settings(), None, position=confirmed_position)
    assert receipts == [(("enquiry.pdf", file), False), (("enquiry.pdf", file), True)]


def test_demo_reset_removes_active_archived_linked_and_pending_chat(client, test_database):
    from sqlalchemy import func, select

    from app.db.conversations import Conversation, ConversationMessage
    from app.db.models import ComplianceLibrary, Deal, Workspace
    from app.services.demo_reset import capture_baseline

    official_path = "/api/v1/compliance/official-pdfs"
    baseline = client.get(official_path)
    assert baseline.status_code == 200
    items = baseline.json()["items"]
    for market in ("CN", "DE", "FR", "NL", "NO", "SG"):
        assert len({row["pdfUrl"] for row in items
                    if row["market"] == market and "machinery" in row["industries"]}) >= 4
    discovery_id = f"learned:{uuid.uuid4()}"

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
        ids = list(db.scalars(select(Deal.id).where(
            Deal.workspace_id == DEMO_WORKSPACE_ID, Deal.lifecycle_state == "active",
        )))
        baseline_chats = set(db.scalars(select(Conversation.id).where(
            Conversation.workspace_id == DEMO_WORKSPACE_ID, Conversation.deal_id.in_(ids),
        )))
        capture_baseline(db, DEMO_WORKSPACE_ID, ids)
        db.add(ComplianceLibrary(
            id=discovery_id, workspace_id=DEMO_WORKSPACE_ID, kind="learned",
            payload={"key": "rehearsal"},
        ))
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
        assert client.get(official_path).json() == baseline.json()
        with test_database.factory() as db:
            assert set(db.scalars(select(Conversation.id).where(
                Conversation.workspace_id == DEMO_WORKSPACE_ID,
            ))) == baseline_chats
            assert db.scalar(select(func.count()).select_from(ConversationMessage).where(
                ConversationMessage.pending_at.is_not(None),
            )) == 0
            assert db.scalar(select(func.count()).select_from(ConversationMessage).where(
                ConversationMessage.request_key == "event:1",
            )) == 0
            assert db.get(Workspace, DEMO_WORKSPACE_ID).test_slots == [slot]
            assert db.get(ComplianceLibrary, discovery_id) is None
    finally:
        with test_database.factory.begin() as db:
            workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
            workspace.setup = previous_setup
            workspace.test_slots = previous_slots


def test_home_chat_drafts_and_confirms_a_grounded_manual_lead(client, test_database, monkeypatch):
    from sqlalchemy import select

    from app.auth import DEMO_USER_ID
    from app.db.models import (
        Company, Deal, Evidence, Finding, FindingEvidence, Opportunity, Product, SourceSnapshot,
        utc_now,
    )
    from app.integrations.due_diligence import Check
    from app.integrations.providers import ProviderItem, ProviderResult

    sku = f"ZT-{uuid.uuid4().hex[:8]}"
    with test_database.factory.begin() as db:
        manufacturer = db.scalar(select(Company).where(
            Company.workspace_id == DEMO_WORKSPACE_ID, Company.is_our_company.is_(True),
        ))
        product_id = uuid.uuid4()
        db.add(Product(
            id=product_id, workspace_id=DEMO_WORKSPACE_ID, manufacturer_company_id=manufacturer.id,
            sku=sku, name="廊桥传感器",
        ))
    provider_item = ProviderItem(
        "nordholm", "Nordholm AB", "d" * 64, "https://www.gleif.org/example",
    )
    def assess(provider, company, origin, market, product):
        assert (company, market, product) == ("Nordholm AB", "瑞典", "廊桥传感器")
        return [Check("counterparty_identity", "identity", "met", "登记主体名称已核对。",
                      ProviderResult("gleif", "ok", "", utc_now(), [provider_item]))]
    monkeypatch.setattr("app.integrations.due_diligence.assess", assess)
    title = f"{sku} 廊桥传感器供货"
    text = f"帮我记录一笔商机，名称是{title}，市场是瑞典，买方是 Nordholm AB。"
    path, proposal = _submit_home_question(
        client,
        test_database,
        text,
        {
            "title": title,
            "market": "瑞典",
            "counterparty_name": "Nordholm AB",
            "counterparty_role": "buyer",
            "role_text": "买方",
        },
    )
    assert "Nordholm AB" in proposal["content"]
    assert "登记主体名称已核对" in proposal["content"]
    assert "验收" in proposal["content"]
    assessment = proposal["details"]["manual_lead_assessment"]
    assert assessment["catalog"]["id"] == str(product_id)
    assert assessment["checks"][0]["source"]["items"][0]["source_url"] == provider_item.source_url
    assert proposal["details"]["manual_lead"]["counterparty_name"] == "Nordholm AB"
    with test_database.factory() as db:
        assert db.scalar(select(Deal).where(Deal.title == title)) is None

    confirmation = f"{path}/lead-proposals/{proposal['position']}/confirm"
    viewer = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "viewer", "local-demo-user")
    app.dependency_overrides[get_current_identity] = lambda: viewer
    assert client.post(confirmation).status_code == 403
    other_user = Identity(uuid.uuid4(), DEMO_WORKSPACE_ID, "editor", "other-editor")
    app.dependency_overrides[get_current_identity] = lambda: other_user
    assert client.post(confirmation).status_code == 404
    owner = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "local-demo-user")
    app.dependency_overrides[get_current_identity] = lambda: owner
    wrong_position = proposal["position"] - 1
    assert client.post(f"{path}/lead-proposals/{wrong_position}/confirm").status_code == 404
    response = client.post(confirmation)
    assert response.status_code == 200
    retry = client.post(confirmation)
    assert retry.status_code == 200
    receipts = [item for item in retry.json()["items"] if item["details"].get("deal_id")]
    assert len(receipts) == 1
    receipt = receipts[0]
    assert "已创建商机" in receipt["content"]
    assert "manual_lead" not in retry.json()["items"][-2]["details"]
    with test_database.factory() as db:
        created, lead, source = db.execute(
            select(Deal, Opportunity, SourceSnapshot)
            .join(Opportunity, Opportunity.id == Deal.opportunity_id)
            .join(SourceSnapshot, SourceSnapshot.id == Opportunity.source_snapshot_id)
            .where(Deal.title == title)
        ).one()
        assert str(created.id) == receipt["details"]["deal_id"]
        assert (lead.market, lead.buyer_label, lead.counterparty_role) == (
            "瑞典", "Nordholm AB", "buyer",
        )
        assert (source.source_system, source.provenance) == ("manual", "provided")
        assert created.product_id == product_id
        persisted = {
            item.check_key: item
            for item in db.scalars(select(Finding).where(Finding.deal_id == created.id))
        }
        assert persisted["counterparty_identity"].status == "met"
        assert persisted["typed_product_fit"].status == "unresolved"
        source_systems = set(db.scalars(
            select(SourceSnapshot.source_system)
            .join(Evidence, Evidence.source_snapshot_id == SourceSnapshot.id)
            .join(FindingEvidence, FindingEvidence.evidence_id == Evidence.id)
            .where(FindingEvidence.deal_id == created.id)
        ))
        assert {"gleif", "product_catalog", "manual"} <= source_systems


def test_home_chat_asks_for_missing_and_ungrounded_lead_details(client, test_database):
    path, response = _submit_home_question(
        client,
        test_database,
        "新建 海上风机零件采购 商机，买方是 Vastwind。",
        {
            "title": "海上风机零件采购",
            "market": "丹麦",
            "counterparty_name": "Vastwind",
            "counterparty_role": "buyer",
            "role_text": "买方",
        },
    )
    assert "目标市场" in response["content"]
    assert "丹麦" not in response["content"]
    assert "manual_lead" not in response["details"]
    assert client.post(f"{path}/lead-proposals/{response['position']}/confirm").status_code == 404


def test_home_chat_corrects_market_and_replaces_the_previous_draft(
    client, test_database, monkeypatch,
):
    from app.integrations.due_diligence import Check

    title = f"现场监测服务 {uuid.uuid4().hex[:8]}"
    original = f"帮我新建{title}，市场是瑞典，买方是 Nordholm AB。"
    initial = {
        "title": title, "market": "瑞典", "counterparty_name": "Nordholm AB",
        "counterparty_role": "buyer", "role_text": "买方",
    }
    assessed_markets = []

    def assess(provider, company, origin, market, product):
        assessed_markets.append(market)
        return [Check("market_import", "market_import", "unresolved", f"{market}进口资料待核对。")]

    monkeypatch.setattr("app.integrations.due_diligence.assess", assess)
    path, stale = _submit_home_question(client, test_database, original, initial)
    _, updated = _submit_home_question(
        client, test_database, "市场更正为德国。",
        {**initial, "market": "德国"}, path=path,
    )
    assert updated["details"]["manual_lead"]["market"] == "德国"
    assert "德国进口资料待核对" in updated["content"]
    assert assessed_markets == ["瑞典", "德国"]
    assert client.post(f"{path}/lead-proposals/{stale['position']}/confirm").status_code == 409
    confirmed = client.post(f"{path}/lead-proposals/{updated['position']}/confirm")
    assert confirmed.status_code == 200
    deal_id = confirmed.json()["items"][-1]["details"]["deal_id"]
    fetched = client.get(f"/api/v1/deals/{deal_id}").json()
    assert fetched["opportunity"]["market"] == "德国"
    assert any(check["explanation"] == "德国进口资料待核对。" for check in fetched["findings"])


def _submit_home_question(client, test_database, question, proposed_lead, *, path=None):
    import json

    from app.config import Settings
    from app.services.conversation_worker import process_one

    class Router:
        def analysis_ready(self):
            return True

        def analysis_completion(self, model, instructions, content, *, schema):
            if "first_message" in json.loads(content):
                return json.dumps({"title": "商机询盘整理"})
            assert json.loads(content)["question"] == question
            return json.dumps({
                "sources": [],
                "terms": [],
                "portfolio": False,
                "date_order": "updated",
                "manual_lead": proposed_lead,
            })

    if path is None:
        origin = "/api/v1/chat/conversations"
        thread = client.post(f"{origin}/new-home").json()["id"]
        path = f"{origin}/{thread}"
    result = client.post(
        f"{path}/messages",
        data={"request_id": str(uuid.uuid4()), "text": question},
    )
    assert result.status_code == 202
    with test_database.factory() as db:
        position = result.json()["items"][-1]["position"]
        assert process_one(db, Settings(), Router(), position=position)
    return path, client.get(path).json()["items"][-1]


def test_home_history_lists_and_reopens_private_conversations(client):
    base = "/api/v1/chat/conversations"
    original = client.post(f"{base}/new-home").json()["id"]
    client.post(f"{base}/{original}/messages", data={
        "request_id": str(uuid.uuid4()),
        "text": "Review the first buyer enquiry",
    })
    active = client.post(f"{base}/new-home").json()["id"]
    deal_id = SYNTHETIC_DEAL_ID
    deal_chat = client.post(base, json={"deal_id": str(deal_id)}).json()["id"]
    history = client.get(base)
    assert history.status_code == 200
    personal = [chat for chat in history.json() if chat["deal_id"] is None]
    assert active not in {chat["id"] for chat in personal}
    assert personal[0]["id"] == original
    assert personal[0]["title"] == "Review the first buyer enquiry"
    assert any(chat["id"] == deal_chat and chat["deal_id"] == str(deal_id) for chat in history.json())
    response = client.post(f"{base}/{original}/reopen")
    assert response.status_code == 200
    assert response.json()["id"] == original
    assert client.post(base, json={}).json()["id"] == original

    viewer = Identity(uuid.uuid4(), DEMO_WORKSPACE_ID, "viewer", "separate-session")
    app.dependency_overrides[get_current_identity] = lambda: viewer
    visible = client.get(base).json()
    assert all(chat["deal_id"] for chat in visible)
    assert any(chat["id"] == deal_chat for chat in visible)
    assert client.post(f"{base}/{original}/reopen").status_code == 404


def test_other_chat_is_named_from_first_turn_and_only_its_owner_can_delete(
    client, test_database, monkeypatch
):
    from types import SimpleNamespace

    from app.config import Settings, get_settings
    from app.services import conversation_worker
    from app.services.conversation_worker import process_one
    from app.services.deal_assistant import AssistantReply

    monkeypatch.setattr(
        "app.services.deal_assistant.reply", lambda *args, **kwargs: AssistantReply("已整理。")
    )
    def completion(*_, **kwargs):
        raise AssertionError("Naming a chat must not call Zhida")

    provider = SimpleNamespace(analysis_ready=lambda: True, analysis_completion=completion)
    origin = "/api/v1/chat/conversations"
    other = client.post(f"{origin}/new-home").json()["id"]
    twin = client.post(origin, json={"deal_id": str(SYNTHETIC_DEAL_ID)}).json()
    for text in ("帮我整理出口工业泵到荷兰的清关资料", "再考虑木质包装"):
        submitted = client.post(f"{origin}/{other}/messages", data={
            "request_id": str(uuid.uuid4()), "text": text,
        })
        with test_database.factory() as db:
            position = submitted.json()["items"][-1]["position"]
            assert process_one(db, Settings(), provider, position=position)

    with monkeypatch.context() as hosted:
        hosted.setattr(conversation_worker, "name_existing_chat", completion, raising=False)
        hosted.setitem(app.dependency_overrides, get_settings, lambda: Settings(vercel_env="production"))
        saved = {item["id"]: item for item in client.get(origin).json()}
    assert saved[other]["title"] == "帮我整理出口工业泵到荷兰的清关资料"
    assert saved[twin["id"]]["mascot_slot"] == twin["mascot_slot"] == 0
    assert client.patch(f"{origin}/{twin['id']}", json={"title": "不可改"}).status_code == 409
    assert client.delete(f"{origin}/{twin['id']}").status_code == 409
    owner = app.dependency_overrides[get_current_identity]
    viewer = Identity(uuid.uuid4(), DEMO_WORKSPACE_ID, "viewer", "separate-session")
    app.dependency_overrides[get_current_identity] = lambda: viewer
    try:
        assert client.patch(f"{origin}/{other}", json={"title": "跨用户改名"}).status_code == 404
        assert client.delete(f"{origin}/{other}").status_code == 404
    finally:
        app.dependency_overrides[get_current_identity] = owner
    assert client.patch(f"{origin}/{other}", json={"title": "  荷兰清关准备  "}).json()["title"] == "荷兰清关准备"
    assert client.get(f"{origin}/{other}").json()["title"] == "荷兰清关准备"
    assert client.delete(f"{origin}/{other}").status_code == 204
    assert client.get(f"{origin}/{other}").status_code == 404
    assert client.post(f"{origin}/{other}/reopen").status_code == 404
    assert other not in {item["id"] for item in client.get(origin).json()}
    assert client.get(f"{origin}/{twin['id']}").json()["mascot_slot"] == twin["mascot_slot"]


def test_home_chat_keeps_private_deal_and_opportunity_titles_out_of_public_search(
    client, test_database  # noqa: F811
):
    import json
    from types import SimpleNamespace

    from app.config import Settings
    from app.db.models import Deal, Opportunity
    from app.services.conversation_worker import process_one

    with test_database.factory.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        deal.title = "Confidential Pier Refit"
        opportunity = db.get(Opportunity, deal.opportunity_id)
        opportunity.title = "Internal Harbor Expansion"

    queries = []

    class Provider:
        def analysis_ready(self):
            return True

        def analysis_completion(self, model, instructions, content, *, schema):
            request = json.loads(content)
            if "first_message" in request:
                return json.dumps({"title": "公开资料核查"})
            assert request["purpose"] == "workspace_query"
            return json.dumps({
                "sources": [],
                "terms": [],
                "portfolio": False,
                "date_order": "updated",
                "public_topic": request["question"],
            })

        def zhihu(self, query, limit):
            queries.append(query)
            return SimpleNamespace(retryable=False, items=[])

    base = "/api/v1/chat/conversations"
    neutral = "Industrial pump import requirements"
    for question in (
        "Confidential Pier Refit import guidance",
        "Internal Harbor Expansion import guidance",
        neutral,
    ):
        thread = client.post(f"{base}/new-home").json()["id"]
        url = f"{base}/{thread}"
        response = client.post(f"{url}/messages", data={
            "request_id": str(uuid.uuid4()),
            "text": question,
        })
        assert response.status_code == 202
        position = response.json()["items"][-1]["position"]
        with test_database.factory() as db:
            assert process_one(db, Settings(), Provider(), position=position)
        assert client.get(url).json()["items"][-1]["role"] == "assistant"

    assert queries == [neutral]


def test_sent_pdf_is_viewable_after_worker_finishes(client, test_database, monkeypatch):
    from app.config import Settings
    from app.services.conversation_worker import process_one
    from app.services.deal_assistant import AssistantReply
    from tests.test_feishu import _text_pdf

    monkeypatch.setattr(
        "app.services.deal_assistant.reply", lambda *args, **kwargs: AssistantReply("已读取"),
    )
    pdf = _text_pdf(["Signed shipping record"])
    origin = "/api/v1/chat/conversations"
    thread = client.post(f"{origin}/new-home").json()["id"]
    sent = client.post(
        f"{origin}/{thread}/messages", data={"request_id": str(uuid.uuid4())},
        files={"file": ("验收记录.pdf", pdf, "application/pdf")},
    )
    assert sent.status_code == 202
    position = sent.json()["items"][-1]["position"]
    preview = f"{origin}/{thread}/attachments/{position}/file"
    with test_database.factory() as db:
        assert process_one(db, Settings(), None, position=position)
    response = client.get(preview)
    assert response.status_code == 200
    assert response.content == pdf
    assert response.headers["content-disposition"].startswith("inline;")
    assert client.post(f"{origin}/{thread}/attachments/{position}/confirm-enquiry").status_code == 409
    other = Identity(uuid.uuid4(), DEMO_WORKSPACE_ID, "viewer", "other")
    app.dependency_overrides[get_current_identity] = lambda: other
    assert client.get(preview).status_code == 404


def test_delivery_chat_prepares_only_selected_singapore_batch(client, test_database):
    from app.config import Settings
    from app.db.models import Deal, Opportunity
    from app.services.conversation_worker import process_one

    with test_database.factory.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        buyer = db.get(Opportunity, deal.opportunity_id)
        buyer.buyer_label = "Tembusu Controls Pte. Ltd."
        buyer.market = "Singapore"
        deal.commercial_stage = "won"
        deal.delivery = {
            "order": {"actor": str(deal.created_by), "at": "2026-11-20T09:00:00+08:00"},
            "releases": [
                {"number": 1, "items": {"HL-C90": 3}},
                {"number": 2, "items": {"HL-C90": 3, "HL-J25": 1}},
            ],
        }
        revision = deal.revision
    origin = "/api/v1/chat/conversations"
    thread = client.post(origin, json={"deal_id": str(SYNTHETIC_DEAL_ID)}).json()["id"]
    path = f"{origin}/{thread}"

    def ask(text, release=None):
        data = {"request_id": str(uuid.uuid4()), "text": text}
        if release is not None:
            data["release_number"] = str(release)
        response = client.post(f"{path}/messages", data=data)
        assert response.status_code == 202, response.text
        with test_database.factory() as db:
            assert process_one(db, Settings(), None, position=response.json()["items"][-1]["position"])
        return client.get(path).json()["items"][-1]

    assert "请选择" in ask("请准备装箱单")["content"]
    first = ask("请准备发运单据", 1)
    second = ask("请准备商业发票和装箱单", 2)
    assert first["details"]["delivery_preparation"] == {"mode": "dispatch", "release_number": 1}
    assert second["details"]["delivery_preparation"] == {"mode": "dispatch", "release_number": 2}
    assert "第 1 批" in first["content"] and "HL-C90 × 3" in first["content"] and "HL-J25" not in first["content"]
    assert "第 2 批" in second["content"] and "HL-C90 × 3" in second["content"] and "HL-J25 × 1" in second["content"]
    assert ask("请准备验收清单", 2)["details"]["delivery_preparation"] == {"mode": "inspection", "release_number": 2}
    assert "请先" in ask("请准备第 2 批装箱单", 1)["content"]
    with test_database.factory() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        assert deal.revision == revision
        assert all("dispatch_issues" not in release for release in deal.delivery["releases"])
