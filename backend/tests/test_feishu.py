from __future__ import annotations

import base64
import hashlib
import json
import os
import time
import uuid
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
from sqlalchemy import create_engine, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from app.integrations import providers as zhihu_providers
from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity, get_current_identity
from app.config import get_settings
from app.db.base import Base
from app.db.models import (
    Action,
    Company,
    Deal,
    DealEvent,
    Finding,
    Membership,
    Product,
    Requirement,
    User,
    Workspace,
    utc_now,
)
from app.db.session import get_db
from app.db.workflows import CaseJob, EvidenceDocument
from app.errors import APIError, api_error_handler
from app.integrations.feishu_models import FeishuInbox, FeishuSelection
from app.seed import SYNTHETIC_ACTION_CLARIFY_ID, SYNTHETIC_DEAL_ID, seed_database

ROOT = "/integrations/feishu"
TOKEN = "mock-verification-token"
APP = "cli_test"
TENANT = "test-tenant"
CHAT = "oc_test"
ACTOR = "ou_test"
ENGINEER = "ou_engineer"
DRAIN_AUTH = {"Authorization": "Bearer mock-job-secret"}
PDF = (Path(__file__).with_name("fixtures") / "demo-reference.pdf").read_bytes()


@pytest.fixture
def webhooks(tmp_path, monkeypatch):
    from app.integrations import feishu
    from app.services import mutations

    monkeypatch.setattr(zhihu_providers, "_zhihu_cooldowns", {})
    monkeypatch.setattr(zhihu_providers, "_zhihu_exhausted", {})
    settings = SimpleNamespace(
        vercel=None,
        vercel_env=None,
        feishu_app_id=APP,
        feishu_app_secret="mock-app-secret",
        feishu_test_chat_id=CHAT,
        feishu_verification_token=TOKEN,
        feishu_encrypt_key=None,
        feishu_tenant_key=TENANT,
        feishu_calendar_id=None,
        feishu_workspace_id=DEMO_WORKSPACE_ID,
        feishu_user_bindings={ACTOR: DEMO_USER_ID},
        feishu_p100_demo=False,
        feishu_document_agent=False,
        feishu_due_diligence=False,
        opensanctions_api_key=SecretStr("mock-screening-key"),
        wto_eping_subscription_key=None,
        web_base_url="https://demo.example.test",
        job_secret="mock-job-secret",
        local_fixture_access=True,
        mock_delivery_failures=0,
        card_updates=[],
        card_update_denied=set(),
        calendar_calls=[],
        eori_timeouts=0,
        delivery_rate_limits=0,
        research_rate_limits=0,
        research_searches=0,
        zhihu_access_secret=None,
        zhihu_knowledge_base_id=None,
        zhihu_knowledge_base_workspace_id=None,
        analysis_requests=[],
        analysis_responses=[],
        workspace_plans={},
        workspace_document_matches={},
        workspace_private_matches={},
        workspace_private_queries=[],
        workspace_answer_throttle=None,
        workspace_research={},
        workspace_research_queries=[],
        document_results={},
        document_purposes={},
        screening_results={},
        screening_subjects=[],
        risk_queries=[],
        risk_articles={},
        clearance_lead=False,
        packaging_queries=[],
        packaging_lead=False,
        adverse_news_available=True,
        delivery_intents={},
        files={},
        messages={},
    )
    pg_url = os.getenv("FEISHU_TEST_DATABASE_URL")
    schema = None
    if pg_url:
        url = make_url(pg_url)
        assert url.host in {"127.0.0.1", "localhost", "::1"}
        assert (url.database or "").endswith("_test")
        schema = f"feishu_{uuid.uuid4().hex}"
        engine = create_engine(pg_url, connect_args={"options": f"-c search_path={schema}"})
        with engine.begin() as connection:
            connection.execute(text(f"CREATE SCHEMA {schema}"))
    else:
        engine = create_engine(f"sqlite:///{tmp_path / 'feishu.db'}")
    from app.api import conversations, delivery, routes, workflows, workspace_files, workspace_views

    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    with sessions() as db:
        seed_database(db)
        db.commit()

    app = FastAPI()
    app.add_exception_handler(APIError, api_error_handler)
    app.include_router(feishu.router)
    app.include_router(routes.router)
    app.include_router(workflows.router)
    app.include_router(workspace_views.router)
    app.include_router(delivery.router)
    app.include_router(conversations.router)
    app.include_router(workspace_files.router)
    app.dependency_overrides[get_current_identity] = lambda: Identity(
        DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", str(DEMO_USER_ID)
    )
    app.dependency_overrides[get_settings] = lambda: settings

    def db_session():
        with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = db_session
    deliveries = []
    downloads = []
    tool_calls = []

    def fake_upstream(request):
        tool_calls.append(
            {"host": request.url.host, "method": request.method, "path": request.url.path}
        )
        if request.url.host == "api.gleif.org":
            return httpx.Response(200, json={"data": []})
        if request.url.host == "api.opensanctions.org":
            subject = json.loads(request.content)["queries"]["subject"]
            settings.screening_subjects.append(subject)
            candidates = settings.screening_results.get(subject["schema"], [])
            return httpx.Response(200, json={"responses": {"subject": {"results": candidates}}})
        if request.url.host == "ec.europa.eu" and request.method == "POST":
            assert request.headers["Accept-Encoding"] == "identity"
            if settings.eori_timeouts:
                settings.eori_timeouts -= 1
                raise httpx.ReadTimeout("Fixture registry timeout", request=request)
            from xml.etree import ElementTree

            number = next(node.text for node in ElementTree.fromstring(request.content).iter()
                          if node.tag.endswith("}eori"))
            valid = number == "DE1122334"
            result = (
                "<status>0</status><name>Example Customs GmbH</name>" if valid
                else "<status>1</status>"
            )
            return httpx.Response(200, text=(
                '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">'
                '<s:Body><e:validateEORIResponse xmlns:e="http://eori.ws.eos.dds.s/">'
                f'<return><result><eori>{number}</eori>{result}</result></return>'
                '</e:validateEORIResponse></s:Body></s:Envelope>'
            ))
        if request.url.host == "developer.zhihu.com":
            if request.url.path == "/api/v1/knowledge/search":
                body = json.loads(request.content)
                settings.workspace_private_queries.append(body)
                if os.getenv("FEISHU_LIVE_KNOWLEDGE") == "1":
                    with httpx.Client(timeout=20, trust_env=False) as live:
                        return live.send(request)
                return httpx.Response(200, json={"Code": 0, "Data": {
                    "Items": settings.workspace_private_matches.get(body["Query"], []),
                }})
            if request.method == "GET":
                query = request.url.params.get("Query", "")
                settings.workspace_research_queries.append(query)
                if query in settings.workspace_research:
                    return httpx.Response(200, json={
                        "Code": 0, "Data": {"Items": settings.workspace_research[query]},
                    })
                if "运输包装" in query or "木质包装" in query:
                    settings.packaging_queries.append(query)
                    if settings.packaging_lead:
                        return httpx.Response(200, json={"Code": 0, "Data": {"Items": [{
                            "Title": "出口木箱检疫和标识",
                            "Url": "https://example.test/packing",
                            "ContentText": "实木包装通常需要核对 ISPM 15。",
                        }]}})
                if "犯罪 黑名单" in query or "公职 政治关联" in query:
                    settings.risk_queries.append(query)
                    if not settings.adverse_news_available:
                        return httpx.Response(503)
                    articles = [article for term, article in settings.risk_articles.items() if term in query]
                    return httpx.Response(200, json={"Code": 0, "Data": {"Items": articles}})
                if settings.clearance_lead and "申报人" in request.url.params.get("Query", ""):
                    return httpx.Response(200, json={"Code": 0, "Data": {"Items": [{
                        "Title": "德国清关资料", "Url": "https://example.test/clearance",
                        "ContentText": "进口主体必须持有 DE 开头的 EORI。"
                                       "准备进口申报主体及对应的EORI，并核对申报角色。",
                    }]}})
                if "验收员无法到场" in request.url.params.get("Query", ""):
                    settings.research_searches += 1
                    if settings.research_rate_limits:
                        settings.research_rate_limits -= 1
                        return httpx.Response(429, headers={"Retry-After": "45"})
                    if (os.getenv("FEISHU_LIVE_RECOVERY") == "1" and settings.research_searches == 2
                            or os.getenv("FEISHU_LIVE_DRAWER") == "1"):
                        with httpx.Client(timeout=10, trust_env=False) as live:
                            return live.send(request)
                    return httpx.Response(200, json={"Code": 0, "Data": {"Items": [
                        {"Title": "工厂远程实时见证", "Url": "https://example.test/remote",
                         "ContentText": "客户无法到场时，经同意可以远程见证。"},
                        {"Title": "第三方检验见证", "Url": "https://example.test/witness"},
                    ]}})
                return httpx.Response(
                    200,
                    json={
                        "Code": 0,
                        "Data": {
                            "Items": [
                                {
                                    "Title": "Imported industrial equipment: research lead",
                                    "Url": "https://example.test/market-research",
                                    "ContentID": "mock-market",
                                }
                            ]
                        },
                    },
                )
            message = json.loads(request.content)["messages"][-1]["content"]
            _, _, prompt_data = message.partition("\n\n<input_json>\n")
            source_prompt = json.loads(prompt_data.removesuffix("\n</input_json>"))
            settings.analysis_requests.append(source_prompt)
            if settings.workspace_answer_throttle == (
                source_prompt.get("purpose", "synthesis"), source_prompt.get("question"),
            ):
                return httpx.Response(429, headers={"Retry-After": "45"})
            if source_prompt.get("purpose") == "delivery_intent" and settings.delivery_rate_limits:
                settings.delivery_rate_limits -= 1
                return httpx.Response(429, headers={"Retry-After": "45"})
            if (os.getenv("FEISHU_LIVE_ZHIDA") == "1"
                    or (os.getenv("FEISHU_LIVE_DRAWER") == "1" and source_prompt.get("purpose") in {
                        "delivery_intent", "delivery_recovery_comparison",
                    })):
                if "Simulated transport outage" in source_prompt.get("excerpt", ""):
                    return httpx.Response(502)
                with httpx.Client(timeout=50, trust_env=False) as live:
                    response = live.send(request)
                settings.analysis_responses.append(response.status_code)
                return response
            answer = {
                "summary": "材料支持有限的数量比较。",
                "source_refs": ["S1"],
                "suggestions": [],
            }
            if source_prompt.get("purpose") == "intake_conversation":
                answer = {
                    "greeting": "你好！有什么我可以帮你的吗？",
                    "other": "我收到了这份 PDF，但暂时看不出用途。你想让我帮你看什么？",
                    "unreadable": "我收到了 PDF，但读不到文字。你想了解什么，或者能发一份文字版吗？",
                }[source_prompt["scenario"]]
            if source_prompt.get("purpose") == "workspace_query":
                answer = settings.workspace_plans.get(source_prompt["question"], {
                    "sources": [], "terms": [], "portfolio": False, "date_order": "updated",
                    "public_topic": None,
                })
            if source_prompt.get("purpose") == "workspace_document":
                titles = settings.workspace_document_matches[source_prompt["question"]]
                if titles is None:
                    return httpx.Response(429, headers={"Retry-After": "10"})
                answer = {"matches": [
                    item["ref"] for item in source_prompt["candidates"]
                    if item["filename"] in titles
                ]}
            if source_prompt.get("purpose") == "intent":
                answer = {"action": "thinking"}
            if source_prompt.get("purpose") == "delivery_intent":
                intent, quote, *reference = settings.delivery_intents.get(
                    source_prompt["message"], ("unrelated", "", "unspecified")
                )
                answer = {
                    "intent": intent, "quote": quote,
                    "slot_reference": next(iter(reference), "unspecified"),
                }
                if len(reference) > 1:
                    answer.update({key: value for key, value in reference[1].items() if key != "tentative"})
            if source_prompt.get("purpose") == "delivery_recovery_comparison":
                answer = {"recommendation": "video", "reasoning": "视频可以保留原安排，现场改期则涉及到货延后。"}
            if source_prompt.get("purpose") == "delivery_restoration_review":
                _, _, *reference = settings.delivery_intents[source_prompt["message"]]
                answer = {
                    "availability": "confirmed", "slot_reference": "unspecified",
                    "confirms_onsite_switch": False,
                }
                if len(reference) > 1:
                    details = reference[1]
                    answer["confirms_onsite_switch"] = details.get("confirms_onsite_switch", False)
                    if details.get("tentative"):
                        answer["availability"] = "tentative"
            if (
                source_prompt.get("question") == "这些交付材料有什么差异？"
                and "sources" in source_prompt
            ):
                answer["suggestions"] = [
                    {"kind": "verify_requirement", "text": item, "source_refs": ["S1"]}
                    for item in ("核对型号", "核对数量", "核对验收日期")
                ]
            if source_prompt.get("question") == "明天火星会下雨吗？" and "sources" in source_prompt:
                answer = {
                    "summary": "抱歉，我无法回答这个问题。",
                    "source_refs": [],
                    "suggestions": [],
                }
            if source_prompt.get("kind") == "purpose":
                answer = settings.document_purposes[source_prompt["excerpt"]]
            elif "kind" in source_prompt:
                if source_prompt["excerpt"] not in settings.document_results:
                    return httpx.Response(502)
                answer = settings.document_results[source_prompt["excerpt"]]
            if "excerpt" in source_prompt and "question" in source_prompt:
                answer = "报告记录的测试压力为 80 psi。"
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {"message": {"content": answer if isinstance(answer, str) else json.dumps(answer)}, "finish_reason": "stop"}
                    ]
                },
            )
        if request.url.path.endswith("/tenant_access_token/internal"):
            return httpx.Response(200, json={"code": 0, "tenant_access_token": "tenant-token"})
        assert request.headers["Authorization"] == "Bearer tenant-token"
        if "/calendar/v4/calendars/" in request.url.path:
            settings.calendar_calls.append(request)
            if request.method == "POST":
                return httpx.Response(200, json={"code": 0, "data": {"event": {"event_id": "feishu-event"}}})
            return httpx.Response(200, json={"code": 0})
        if "/resources/" in request.url.path:
            downloads.append(request.url)
            return httpx.Response(200, content=settings.files.get(request.url.path, PDF))
        if request.method == "GET":
            message = settings.messages.get(request.url.path.rsplit("/", 1)[-1])
            return httpx.Response(
                200, json={"code": 0, "data": {"items": [message] if message else []}}
            )
        if request.method == "PATCH":
            message_id = request.url.path.rsplit("/", 1)[-1]
            assert request.url.path == f"/open-apis/im/v1/messages/{message_id}"
            payload = json.loads(request.content)
            settings.card_updates.append((message_id, json.loads(payload["content"])))
            if message_id in settings.card_update_denied:
                return httpx.Response(400, json={"code": 230099})
            return httpx.Response(200, json={"code": 0})
        assert request.url.path == "/open-apis/im/v1/messages" or request.url.path.endswith(
            "/reply"
        )
        payload = json.loads(request.content)
        if request.url.path.endswith("/reply"):
            assert payload["reply_in_thread"] is True
            payload["reply_to"] = request.url.path.split("/")[-2]
        deliveries.append(payload)
        if settings.mock_delivery_failures:
            settings.mock_delivery_failures -= 1
            return httpx.Response(503)
        return httpx.Response(
            200, json={"code": 0, "data": {"message_id": "om_" + deliveries[-1]["uuid"]}}
        )

    monkeypatch.setattr(
        feishu,
        "open_feishu_http",
        lambda: httpx.Client(
            base_url="https://open.feishu.cn", transport=httpx.MockTransport(fake_upstream)
        ),
    )
    from app.api.providers import get_provider_client
    from app.integrations.providers import ProviderClient

    def provider_session():
        with httpx.Client(transport=httpx.MockTransport(fake_upstream)) as http:
            yield ProviderClient(http, settings)

    app.dependency_overrides[get_provider_client] = provider_session
    monkeypatch.setattr(mutations, "get_settings", lambda: settings)
    try:
        with TestClient(app) as client:
            yield client, settings, deliveries, downloads, sessions
    finally:
        if trace_path := os.getenv("FEISHU_TEST_TRACE"):
            with sessions() as db:
                jobs = [
                    {
                        "operation": job.operation,
                        "attempts": job.attempts,
                        "delivered": job.finished_at is not None and job.last_error is None,
                        "error": job.last_error,
                        "linked_deal": job.parameters.get("deal_id"),
                    }
                    for job in db.scalars(select(FeishuInbox).order_by(FeishuInbox.id))
                ]
                events = [
                    {"deal": str(row.deal_id), "revision": row.revision, "kind": row.kind}
                    for row in db.scalars(
                        select(DealEvent).order_by(DealEvent.deal_id, DealEvent.revision)
                    )
                ]
            with Path(trace_path).open("a", encoding="utf-8") as trace:
                trace.write(
                    json.dumps(
                        {
                            "scenario": tmp_path.name,
                            "jobs": jobs,
                            "events": events,
                            "pdf_downloads": len(downloads),
                            "tool_calls": tool_calls,
                            "model_calls": len(settings.analysis_requests),
                            "notification_attempts": len(deliveries),
                        }
                    )
                    + "\n"
                )
        if schema:
            with engine.begin() as connection:
                connection.execute(text(f"DROP SCHEMA {schema} CASCADE"))
        engine.dispose()


def _header(event_id, event_type):
    return {
        "event_id": event_id,
        "event_type": event_type,
        "app_id": APP,
        "tenant_key": TENANT,
        "token": TOKEN,
    }


def _message(
    event_id, content=None, *, chat=CHAT, actor=ACTOR, message_id=None, message_type="text"
):
    return {
        "schema": "2.0",
        "header": _header(event_id, "im.message.receive_v1"),
        "event": {
            "sender": {
                "sender_type": "user",
                "tenant_key": TENANT,
                "sender_id": {"open_id": actor},
            },
            "message": {
                "message_id": message_id or "om_" + event_id,
                "chat_id": chat,
                "message_type": message_type,
                "content": json.dumps(content or {"text": f"打开 {SYNTHETIC_DEAL_ID}"}),
            },
        },
    }


def _signed_encrypted_payload(payload, key):
    from cryptography.hazmat.primitives import padding
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

    iv = bytes(range(16))
    pad = padding.PKCS7(128).padder()
    data = pad.update(json.dumps(payload).encode()) + pad.finalize()
    encryptor = Cipher(
        algorithms.AES(hashlib.sha256(key.encode()).digest()), modes.CBC(iv)
    ).encryptor()
    encrypted = iv + encryptor.update(data) + encryptor.finalize()
    body = json.dumps({"encrypt": base64.b64encode(encrypted).decode()}).encode()
    timestamp, nonce = str(int(time.time())), "mock-nonce"
    signature = hashlib.sha256((timestamp + nonce + key).encode() + body).hexdigest()
    return body, {
        "X-Lark-Request-Timestamp": timestamp,
        "X-Lark-Request-Nonce": nonce,
        "X-Lark-Signature": signature,
    }


@pytest.mark.parametrize("path", ["events", "cards"])
def test_url_challenge_requires_verification_token(webhooks, path):
    client, _, _, _, _ = webhooks
    payload = {"type": "url_verification", "token": TOKEN, "challenge": "test-challenge"}
    assert client.post(f"{ROOT}/{path}", json=payload).json() == {"challenge": "test-challenge"}
    assert client.post(f"{ROOT}/{path}", json={**payload, "token": "wrong"}).status_code == 401


def test_encrypted_challenge_without_headers_and_signed_event(webhooks):
    client, settings, deliveries, _, _ = webhooks
    settings.feishu_encrypt_key = "mock-encrypt-key"
    challenge, _ = _signed_encrypted_payload(
        {"type": "url_verification", "token": TOKEN, "challenge": "encrypted-challenge"},
        settings.feishu_encrypt_key,
    )
    assert client.post(f"{ROOT}/events", content=challenge).json() == {
        "challenge": "encrypted-challenge"
    }
    event, headers = _signed_encrypted_payload(_message("secure"), settings.feishu_encrypt_key)
    assert client.post(f"{ROOT}/events", content=event).status_code == 401
    assert client.post(f"{ROOT}/events", content=event + b" ", headers=headers).status_code == 401
    assert client.post(f"{ROOT}/events", content=event, headers=headers).status_code == 200
    assert deliveries == []
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1


def test_message_acknowledgment_defers_delivery_and_deduplicates_by_message(webhooks):
    client, _, deliveries, _, _ = webhooks
    assert (
        client.post(f"{ROOT}/events", json=_message("one", message_id="om_same")).status_code == 200
    )
    assert (
        client.post(f"{ROOT}/events", json=_message("two", message_id="om_same")).status_code == 200
    )
    assert deliveries == []
    assert client.post(f"{ROOT}/drain").status_code == 401
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    (delivery,) = deliveries
    assert delivery["receive_id"] == CHAT
    assert f"https://demo.example.test/twins/{SYNTHETIC_DEAL_ID}" in delivery["content"]


@pytest.mark.parametrize(("chat", "actor"), [("oc_other", ACTOR), (CHAT, "ou_unmapped")])
def test_unauthorized_destination_or_actor_does_not_enqueue(webhooks, chat, actor):
    client, _, deliveries, _, _ = webhooks
    assert client.post(f"{ROOT}/events", json=_message("denied", chat=chat, actor=actor)).is_success
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    assert deliveries == []


def test_revoked_actor_cannot_receive_previously_queued_case_data(webhooks):
    client, settings, deliveries, _, _ = webhooks
    assert client.post(f"{ROOT}/events", json=_message("revoked")).is_success
    settings.feishu_user_bindings = {}
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["failed"] == 1
    assert deliveries == []


def test_action_callback_acknowledges_once_and_delivers_secure_link(webhooks):
    client, _, deliveries, _, _ = webhooks
    payload = {
        "schema": "2.0",
        "header": _header("card-one", "card.action.trigger"),
        "event": {
            "operator": {"open_id": ACTOR, "tenant_key": TENANT},
            "host": "im_message",
            "context": {"open_chat_id": CHAT, "open_message_id": "om_existing_card"},
            "action": {
                "value": {
                    "operation": "select_action",
                    "deal_id": str(SYNTHETIC_DEAL_ID),
                    "action_id": str(SYNTHETIC_ACTION_CLARIFY_ID),
                }
            },
        },
    }
    for _ in range(2):
        assert client.post(f"{ROOT}/cards", json=payload).json()["toast"]["type"] == "info"
    assert deliveries == []
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert f"https://demo.example.test/twins/{SYNTHETIC_DEAL_ID}" in deliveries[0]["content"]
    assert "?finding=qualifying_reference_units" in deliveries[0]["content"]


def test_attachment_applies_to_selected_twin_with_stable_mutation_key(webhooks):
    client, _, deliveries, downloads, sessions = webhooks
    client.post(f"{ROOT}/events", json=_message("open"))
    file_event = _message(
        "file", {"file_key": "file_v2_fake", "file_name": "proof.pdf"}, message_type="file"
    )
    for _ in range(2):
        assert client.post(f"{ROOT}/events", json=file_event).status_code == 200
    assert downloads == []
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 2
    (downloaded,) = downloads
    assert downloaded.path == "/open-apis/im/v1/messages/om_file/resources/file_v2_fake"
    assert downloaded.params["type"] == "file"
    with sessions() as db:
        (doc,) = db.scalars(select(EvidenceDocument)).all()
        assert (doc.deal_id, doc.local_bytes, doc.filename) == (SYNTHETIC_DEAL_ID, PDF, "proof.pdf")
        (event,) = db.scalars(
            select(DealEvent).where(DealEvent.kind.in_(["evidence.accepted", "evidence.uploaded"]))
        ).all()
        assert event.actor_id == DEMO_USER_ID
        (upload,) = db.scalars(select(CaseJob)).all()
        assert upload.request_key == deliveries[-1]["uuid"]
    assert f"https://demo.example.test/twins/{SYNTHETIC_DEAL_ID}" in deliveries[-1]["content"]


def test_failed_notification_retry_reuses_delivery_id_and_skips_second_upload(webhooks):
    client, settings, deliveries, downloads, sessions = webhooks
    client.post(f"{ROOT}/events", json=_message("open"))
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    settings.mock_delivery_failures = 1
    client.post(
        f"{ROOT}/events",
        json=_message("file", {"file_key": "file_v2_fake"}, message_type="file"),
    )
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["retrying"] == 1
    with sessions() as db:
        (queued,) = db.scalars(select(FeishuInbox).where(FeishuInbox.finished_at.is_(None))).all()
        assert queued.attempts == 1
        queued.available_at = utc_now()
        db.commit()
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert deliveries[-1] == deliveries[-2]
    assert len(downloads) == 1
    with sessions() as db:
        assert len(db.scalars(select(EvidenceDocument)).all()) == 1


def test_opted_in_case_updates_commit_and_deduplicate_per_revision(webhooks):
    from app.integrations.feishu import enqueue_case_update

    client, settings, deliveries, _, sessions = webhooks
    client.post(f"{ROOT}/events", json=_message("open"))
    client.post(f"{ROOT}/events", json=_message("subscribe", {"text": "订阅"}))
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 2
    with sessions() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        deal.revision += 1
        enqueue_case_update(db, settings, deal)
        db.rollback()
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    with sessions() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        deal.revision += 1
        enqueue_case_update(db, settings, deal)
        enqueue_case_update(db, settings, deal)
        db.commit()
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert "商机已更新" in deliveries[-1]["content"]
    assert f"https://demo.example.test/twins/{SYNTHETIC_DEAL_ID}" in deliveries[-1]["content"]


def test_ask_uses_explicit_case_selection_and_cited_evidence(webhooks):
    client, settings, deliveries, _, _ = webhooks
    settings.zhihu_access_secret = SecretStr("mock-provider-secret")
    question = {"text": "问 有哪些已核实的数量材料？"}
    client.post(f"{ROOT}/events", json=_message("ask-before-open", question))
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert settings.analysis_requests == []

    client.post(f"{ROOT}/events", json=_message("open"))
    client.post(f"{ROOT}/events", json=_message("ask", question))
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 2
    (analysis_request,) = [item for item in settings.analysis_requests
                           if item.get("purpose") != "workspace_query"]
    assert analysis_request["question"] == "有哪些已核实的数量材料？"
    assert 0 < len(analysis_request["sources"]) <= 6
    assert "材料支持有限的数量比较" in deliveries[-1]["content"]
    assert f"https://demo.example.test/twins/{SYNTHETIC_DEAL_ID}" in deliveries[-1]["content"]


def test_summary_uses_current_deal_actions_when_asked_for_next_steps(webhooks):
    client, settings, deliveries, _, sessions = webhooks
    settings.zhihu_access_secret = SecretStr("mock-provider-secret")
    question = "Which work should I pick up next on this deal?"
    settings.workspace_plans[question] = {
        "sources": ["deals"], "terms": [], "portfolio": False,
        "date_order": "updated", "current_fact": "summary", "refers_to_thread": True,
    }
    with sessions.begin() as db:
        db.get(Action, SYNTHETIC_ACTION_CLARIFY_ID).title = "Verify the lot markings with the warehouse"
    client.post(f"{ROOT}/events", json=_message("open"))
    client.post(f"{ROOT}/events", json=_message("summary-actions", {"text": f"/summary {question}"}))
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 2
    assert "Verify the lot markings with the warehouse" in deliveries[-1]["content"]
    assert f"/twins/{SYNTHETIC_DEAL_ID}" in deliveries[-1]["content"]


def test_official_socket_dispatcher_reuses_authorized_inbox(webhooks):
    pytest.importorskip("lark_oapi")
    from app.integrations.feishu_socket import build_dispatcher

    client, settings, deliveries, _, sessions = webhooks
    dispatcher = build_dispatcher(settings, sessions)
    first = _message("socket", message_id="om_socket")
    first["header"].pop("token")
    dispatcher._do_without_validation(json.dumps(first).encode())
    client.post(f"{ROOT}/events", json=_message("same-via-http", message_id="om_socket"))
    denied = _message("socket-denied", chat="oc_elsewhere")
    dispatcher._do_without_validation(json.dumps(denied).encode())
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert len(deliveries) == 1


@pytest.mark.parametrize("start_first", [False, True])
def test_p100_demo_enquiry_reply_and_twin_updates_end_to_end(webhooks, start_first):
    client, settings, deliveries, downloads, sessions = webhooks
    engineer_id = uuid.uuid4()
    with sessions.begin() as db:
        db.add(User(id=engineer_id, auth_subject=str(engineer_id), display_name="Demo engineer"))
        db.flush()
        db.add(Membership(workspace_id=DEMO_WORKSPACE_ID, user_id=engineer_id, role="editor"))
    settings.feishu_user_bindings[ENGINEER] = engineer_id

    enquiry_id = "om_buyer_pdf"
    enquiry_filename = "p100-buyer-enquiry.pdf"
    report_filename = "p100-performance-report.pdf"
    fixtures = Path(__file__).with_name("fixtures")
    settings.messages[enquiry_id] = {
        "message_id": enquiry_id,
        "chat_id": CHAT,
        "msg_type": "file",
        "sender": {"id": ACTOR, "id_type": "open_id"},
        "body": {
            "content": json.dumps({"file_key": "file_enquiry", "file_name": enquiry_filename})
        },
    }
    settings.files.update(
        {
            f"/open-apis/im/v1/messages/{enquiry_id}/resources/file_enquiry": (
                fixtures / enquiry_filename
            ).read_bytes(),
            "/open-apis/im/v1/messages/om_report/resources/file_report": (
                fixtures / report_filename
            ).read_bytes(),
        }
    )
    enquiry = _message("p100", {"text": "@_user_1 Create a Twin for this enquiry."})
    enquiry["event"]["message"]["parent_id"] = enquiry_id
    assert client.post(f"{ROOT}/events", json=enquiry).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0

    settings.feishu_p100_demo = True
    enquiry = _message("p100", {"text": "@_user_1 /start"})
    enquiry["event"]["message"]["parent_id"] = enquiry_id
    standalone = _message(
        "buyer_pdf",
        {"file_key": "file_enquiry", "file_name": enquiry_filename},
        message_type="file",
    )
    assert client.post(f"{ROOT}/events", json=standalone).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    if start_first:
        start = _message("start", {"text": "@_user_1 /start"})
        assert client.post(f"{ROOT}/events", json=start).status_code == 200
        assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
        assert json.loads(deliveries[0]["content"]) == {
            "text": "请在此消息的讨论中上传买方询盘 PDF。"
        }
        enquiry = _message(
            "p100_enquiry_in_prompt",
            {"file_key": "file_enquiry", "file_name": enquiry_filename},
            message_type="file",
            message_id=enquiry_id,
        )
        enquiry["event"]["message"]["root_id"] = "om_" + deliveries[0]["uuid"]
        deliveries.clear()
    for _ in range(2):
        assert client.post(f"{ROOT}/events", json=enquiry).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    intake_card = json.loads(deliveries[0]["content"])
    assert intake_card["header"]["title"]["content"] == "P100 工业泵 · 德国供货合作"
    assert "**已有资料**" in deliveries[0]["content"]
    assert "**产品适配**" in deliveries[0]["content"]
    assert "提供 P100 型号专项测试报告 ⚠️" in deliveries[0]["content"]
    assert "产品规格匹配 ✅" in deliveries[0]["content"]
    assert "演示案例" not in deliveries[0]["content"]
    assert "**可以接着问**" not in deliveries[0]["content"]
    clean_card_id = "om_" + deliveries[0]["uuid"]
    with sessions() as db:
        intake = db.scalar(select(FeishuInbox).where(FeishuInbox.operation == "create_enquiry"))
        assert "deal_id" in intake.parameters, deliveries[-1]["content"]
        twin_id = intake.parameters["deal_id"]
        assert intake.parameters["sent_message_id"] == clean_card_id
        assert db.get(Deal, uuid.UUID(twin_id)).commercial_stage == "evaluating"
    assert f"/twins/{twin_id}" in deliveries[0]["content"]
    twin_url = f"/api/v1/deals/{twin_id}"
    response = client.get(twin_url)
    assert response.status_code == 200
    before = response.json()
    assert before["product"]["sku"] == "P100"
    assert before["opportunity"]["deadline_at"].startswith("2026-12-15T15:00")
    assert before["opportunity"]["provenance"] == "synthetic"
    assert len(before["parties"]) == 2
    assert before["actions"][0]["state"] == "open"
    old_findings = {row["check_key"]: row for row in before["findings"]}
    assert old_findings["p100_model_test_report"]["status"] == "unresolved"

    def ask_missing(event_id):
        message = _message(event_id, {"text": "这单现在还缺哪些材料？"})
        message["event"]["message"]["root_id"] = clean_card_id
        assert client.post(f"{ROOT}/events", json=message).status_code == 200
        assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
        return deliveries.pop()["content"]

    assert "提供 P100 型号专项测试报告" in ask_missing("before_report_question")

    repeat_pending = _message("p100_repeat_pending", {"text": "/start"})
    repeat_pending["event"]["message"]["parent_id"] = enquiry_id
    assert client.post(f"{ROOT}/events", json=repeat_pending).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    existing_card = json.loads(deliveries.pop()["content"])
    assert existing_card["header"]["title"] == intake_card["header"]["title"]
    assert existing_card["header"]["template"] == "blue"
    assert existing_card["body"]["elements"][0]["text"]["content"] == "已找到此询盘的商机"
    assert existing_card["body"]["elements"][1:] == intake_card["body"]["elements"][1:]
    assert len(downloads) == 1

    reply = _message(
        "report",
        {"file_key": "file_report", "file_name": report_filename},
        actor=ENGINEER,
        message_type="file",
    )
    reply["event"]["message"]["parent_id"] = "om_engineer_thread_message"
    reply["event"]["message"]["root_id"] = clean_card_id
    for _ in range(2):
        assert client.post(f"{ROOT}/events", json=reply).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert len(downloads) == 2
    assert "实测达标" in deliveries[1]["content"]
    assert json.loads(deliveries[1]["content"])["header"]["template"] == "green"
    assert "演示案例" not in deliveries[1]["content"]
    assert "**产品适配**" in deliveries[1]["content"]
    assert "提供 P100 型号专项测试报告 ✅" in deliveries[1]["content"]
    assert "产品规格匹配 ✅" in deliveries[1]["content"]
    assert "**可以接着问**" not in deliveries[1]["content"]
    assert deliveries[1]["reply_in_thread"] is True
    assert "实测流量为 108 m³/h" in deliveries[1]["content"]
    assert "**风险**" in deliveries[1]["content"]
    assert "市场合规调研 ⚠️" in deliveries[1]["content"]
    assert f"/twins/{twin_id}" in deliveries[1]["content"]
    updated = client.get(twin_url).json()
    assert updated["revision"] == before["revision"] + 1
    assert updated["commercial_stage"] == "evaluating"
    assert updated["actions"][0]["state"] == "completed"
    new_findings = {row["check_key"]: row for row in updated["findings"]}
    assert new_findings.pop("p100_model_test_report")["status"] == "met"
    old_findings.pop("p100_model_test_report")
    assert new_findings == old_findings
    assert updated["activity"][0]["actor_id"] == str(engineer_id)
    report = next(row for row in updated["documents"] if row["filename"] == report_filename)
    assert "提供 P100 型号专项测试报告" not in ask_missing("after_report_question")
    evidence = client.get(f"{twin_url}/evidence/{report['id']}").json()
    assert "Flow: 108 m3/h" in evidence["quote"]
    assert "实测流量为 108 m³/h" in evidence["summary"]
    downloaded_report = client.get(f"{twin_url}/documents/{report['id']}/file")
    assert downloaded_report.status_code == 200
    assert downloaded_report.content == (fixtures / report_filename).read_bytes()

    repeated = _message("p100_repeat", {"text": "@_user_1 Create a Twin for this enquiry."})
    repeated["event"]["message"]["parent_id"] = enquiry_id
    assert client.post(f"{ROOT}/events", json=repeated).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert f"/twins/{twin_id}" in deliveries[-1]["content"]
    assert "提供 P100 型号专项测试报告 ✅" in deliveries[-1]["content"]
    assert "请在此卡片" not in deliveries[-1]["content"]
    assert len(downloads) == 2
    with sessions() as db:
        assert (
            len(
                db.scalars(
                    select(Deal).where(Deal.product_id == uuid.UUID(before["product"]["id"]))
                ).all()
            )
            == 1
        )

    reset = client.post("/api/v1/workspace/deals/reset", json={"confirmation": "清空商机"})
    assert reset.status_code == 200, reset.text
    assert reset.json()["pending_files"] == 0
    assert client.get(twin_url).status_code == 404
    assert client.post(f"{ROOT}/events", json=enquiry).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0

    start = _message("fresh_start_after_reset", {"text": "/start"})
    assert client.post(f"{ROOT}/events", json=start).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    fresh = _message(
        "fresh_pdf_after_reset",
        {"file_key": "file_enquiry", "file_name": enquiry_filename},
        message_type="file",
    )
    settings.files["/open-apis/im/v1/messages/om_fresh_pdf_after_reset/resources/file_enquiry"] = (
        settings.files[f"/open-apis/im/v1/messages/{enquiry_id}/resources/file_enquiry"]
    )
    fresh["event"]["message"]["root_id"] = "om_" + deliveries[-1]["uuid"]
    assert client.post(f"{ROOT}/events", json=fresh).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    with sessions() as db:
        twins = db.scalars(select(Deal).where(Deal.workspace_id == DEMO_WORKSPACE_ID)).all()
        assert len(twins) == 1
        assert str(twins[0].id) != twin_id and twins[0].revision == 1


def _text_pdf(lines):
    writer = PdfWriter()
    page = writer.add_blank_page(width=610, height=790)
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
            NameObject("/Encoding"): NameObject("/WinAnsiEncoding"),
        }
    )
    page[NameObject("/Resources")] = DictionaryObject(
        {
            NameObject("/Font"): DictionaryObject({NameObject("/F1"): font}),
        }
    )
    stream = DecodedStreamObject()
    text = " Tj 0 -18 Td ".join(f"({line})" for line in lines)
    stream.set_data(f"BT /F1 10 Tf 40 740 Td {text} Tj ET".encode("cp1252"))
    page[NameObject("/Contents")] = writer._add_object(stream)
    output = BytesIO()
    writer.write(output)
    return output.getvalue()



def _accept_buyer_proposals(sessions, deal_id):
    from app.services.requirement_review import review_requirement

    with sessions.begin() as db:
        deal = db.get(Deal, uuid.UUID(str(deal_id)))
        owner = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "test")
        for row in db.scalars(select(Requirement).where(
            Requirement.deal_id == deal.id, Requirement.review_status == "proposed",
        )).all():
            review_requirement(db, owner, deal.id, row.id, deal.revision, "accept", "核对买方原文", None)
        return deal.revision

@pytest.mark.parametrize(
    ("sku", "buyer", "country", "metric", "unit", "condition", "minimum", "observed", "revised"),
    [
        ("AX-27", "Northfield Labs", "Canada", "power output", "kW", "480 VAC", 42, 44, 46),
        ("VR-16", "Coral Instruments", "Australia", "air delivery", "L/s", "60 Hz", 15, 17, 19),
    ],
    ids=["sandbox-a", "sandbox-b"],
)
def test_document_workflow(
    webhooks,
    sku,
    buyer,
    country,
    metric,
    unit,
    condition,
    minimum,
    observed,
    revised,
):
    from app.services.documents import parse_enquiry_pdf

    client, settings, deliveries, downloads, sessions = webhooks
    settings.feishu_document_agent = True
    settings.feishu_due_diligence = True
    settings.zhihu_access_secret = SecretStr("mock-secret")
    if os.getenv("FEISHU_LIVE_ZHIDA") == "1":
        settings.zhihu_access_secret = SecretStr(os.environ["ZHIHU_ACCESS_SECRET"])
    market = f"Buyer: {buyer}. Destination: {country}."
    incompatible = f"{sku}-B"
    product_id = uuid.uuid4()
    with sessions.begin() as db:
        company_id = db.scalar(
            select(Company.id).where(
                Company.workspace_id == DEMO_WORKSPACE_ID,
                Company.is_our_company.is_(True),
            )
        )
        db.add(
            Product(
                id=product_id,
                workspace_id=DEMO_WORKSPACE_ID,
                manufacturer_company_id=company_id,
                sku=sku,
                name=f"{sku} test unit",
            )
        )
    document_url = f"/api/v1/knowledge/products/{product_id}/documents/spec-sheet"
    saved_versions = []
    for version in (1, 2, 2):
        response = client.put(
            document_url,
            files={
                "file": (
                    "ax-spec.pdf",
                    _text_pdf([f"{sku} manufacturer spec revision {version}."]),
                    "application/pdf",
                ),
            },
        )
        assert response.status_code == 200, response.text
        assert response.json()["version"] == version
        saved_versions.append(response.json()["id"])
    response = client.get(
        "/api/v1/documents",
        params={
            "subject_type": "product",
            "subject_id": str(product_id),
        },
    )
    assert [item["version"] for item in response.json()["items"]] == [2]
    assert saved_versions[0] != saved_versions[1] == saved_versions[2]
    old_file_path = f"/api/v1/knowledge/products/{product_id}/documents/{saved_versions[0]}/file"
    assert client.get(old_file_path).content == _text_pdf([f"{sku} manufacturer spec revision 1."])

    def measurement(value, quote, model=None):
        return {
            "model": model or sku,
            "metric": metric,
            "value": value,
            "unit": unit,
            "conditions": [condition],
            "quote": quote,
        }

    def file(message_id, lines, proposal=None, *, parent_document=False):
        filename = f"{message_id}.pdf"
        descriptor = {"file_key": "file_source", "file_name": filename}
        pdf = _text_pdf(lines)
        settings.files[f"/open-apis/im/v1/messages/{message_id}/resources/file_source"] = pdf
        if proposal is not None:
            settings.document_results[parse_enquiry_pdf(pdf).passage] = proposal
        if parent_document:
            settings.messages[message_id] = {
                "message_id": message_id,
                "chat_id": CHAT,
                "msg_type": "file",
                "sender": {"id": ACTOR, "id_type": "open_id"},
                "body": {"content": json.dumps(descriptor)},
            }
        return descriptor

    def send(message, parent):
        message["event"]["message"]["parent_id"] = parent
        assert client.post(f"{ROOT}/events", json=message).status_code == 200
        assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
        return "om_" + deliveries[-1]["uuid"]

    def enquiry(message_id, threshold):
        deadline = "2026-12-18T16:00:00+08:00"
        deadline_quote = f"Quote deadline: {deadline}."
        quote = (
            f"Required product model {sku}: minimum {metric} is {threshold} {unit} "
            f"when tested at {condition}."
        )
        file(
            message_id,
            [market, quote, deadline_quote],
            {
                "enquiry": {
                    "buyer": f"Buyer: {buyer}",
                    "country": f"Destination: {country}.",
                    "market_quote": f'"{market}"',
                    "deadline": deadline,
                    "deadline_quote": deadline_quote,
                    "criterion": measurement(threshold, f'"{quote}"'),
                }
            },
            parent_document=True,
        )

    enquiry("om_ax_enquiry", minimum)
    send(_message("ax_create", {"text": "/create-twin"}), "om_ax_enquiry")
    assert "询盘待审核" in deliveries[-1]["content"]
    approve_intake_card(client, deliveries, deliveries[-1])
    card = "om_" + deliveries[-1]["uuid"]
    original_case_card = card
    expected_market = {"Canada": "加拿大", "Australia": "澳大利亚"}[country]
    assert (
        json.loads(deliveries[-1]["content"])["header"]["title"]["content"]
        == f"{sku} {expected_market}采购询盘 · {buyer}"
    )
    assert "**报价截止**" in deliveries[-1]["content"]
    assert "2026-12-18 16:00（北京时间）" in deliveries[-1]["content"]
    assert "**已有资料**" in deliveries[-1]["content"]
    assert "已关联 1 份我方产品资料" in deliveries[-1]["content"]
    assert "**产品适配**" in deliveries[-1]["content"]
    assert f"{sku} · {metric} ≥ {minimum} {unit}（{condition}） ⚠️" in deliveries[-1]["content"]
    assert condition in deliveries[-1]["content"]
    assert "买方身份核实 ⚠️" in deliveries[-1]["content"]
    assert f"{country}进口合规 ⚠️" in deliveries[-1]["content"]
    assert "**风险**" in deliveries[-1]["content"]
    assert "OpenSanctions 筛查 · 买方企业 · 未发现匹配 ✅" in deliveries[-1]["content"]
    assert "finding=" not in deliveries[-1]["content"]
    assert "**提交方式**" in deliveries[-1]["content"]
    with sessions() as db:
        intake = db.scalar(select(FeishuInbox).where(
            FeishuInbox.operation == "create_enquiry",
            FeishuInbox.parameters["sent_message_id"].as_string() == card,
        ))
        assert intake is not None and "deal_id" in intake.parameters, settings.analysis_responses
        twin_id = intake.parameters["deal_id"]
        assert intake.parameters["sent_message_id"] == card
    url = f"/api/v1/deals/{twin_id}"

    def state():
        response = client.get(url)
        assert response.status_code == 200
        return response.json()

    def findings(twin):
        return {row["check_key"]: row for row in twin["findings"]}

    before = state()
    requirement = next(row for row in before["requirements"] if row["rule_type"] == "documented_minimum_performance")
    assert requirement["review_status"] == "accepted"
    assert "上传资料" in deliveries[-1]["content"]
    assert before["product"]["sku"] == sku
    context_sources = [
        client.get(f"{url}/evidence/{item_id}").json()
        for item_id in findings(before)["enquiry_performance"]["evidence_ids"]
    ]
    assert [
        item["quote"].strip()
        for item in context_sources
        if item["provenance"]["source_system"] == "product_document"
    ] == [f"{sku} manufacturer spec revision 2."]
    assert before["opportunity"]["market"] == country
    assert before["commercial_stage"] == "evaluating"
    assert before["actions"][0]["state"] == "open"
    assert before["actions"][0]["allowed_commands"] == []
    assert "market_research_context" not in findings(before)
    assert any(source["provenance"]["source_url"] == "https://example.test/market-research" for source in before["evidence_sources"])
    analysis_count = len(settings.analysis_requests)
    enquiry("om_ax_reuploaded", minimum)
    card = send(_message("ax_create_again", {"text": "/create-twin"}), "om_ax_reuploaded")
    assert f"/twins/{twin_id}" in deliveries[-1]["content"]
    assert len(settings.analysis_requests) == analysis_count

    foreign_workspace, foreign_user = uuid.uuid4(), uuid.uuid4()
    with sessions.begin() as db:
        db.add_all(
            [
                Workspace(id=foreign_workspace, name="Independent exporter"),
                User(id=foreign_user, auth_subject=str(foreign_user)),
            ]
        )
        db.flush()
        db.add(Membership(workspace_id=foreign_workspace, user_id=foreign_user, role="editor"))
    settings.feishu_user_bindings["ou_foreign"] = foreign_user
    active_identity = client.app.dependency_overrides[get_current_identity]
    try:
        client.app.dependency_overrides[get_current_identity] = lambda: Identity(
            foreign_user, foreign_workspace, "editor", str(foreign_user)
        )
        assert client.get(old_file_path).status_code == 404
        assert client.get(url).status_code == 404
        assert (
            client.put(
                document_url,
                files={
                    "file": ("foreign.pdf", _text_pdf(["Unauthorized update."]), "application/pdf"),
                },
            ).status_code
            == 404
        )
    finally:
        client.app.dependency_overrides[get_current_identity] = active_identity
    denied = _message("foreign_ax", {"text": f"/revise-requirement {twin_id}"}, actor="ou_foreign")
    denied["event"]["message"]["parent_id"] = "om_ax_enquiry"
    assert client.post(f"{ROOT}/events", json=denied).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    assert state()["revision"] == before["revision"]

    for label, quote, proposed, error in (
        ("outage", "Simulated transport outage.", None, "暂时无法处理"),
        (
            "mismatch",
            f"{incompatible} at {condition}: measured {metric} was {observed} {unit}.",
            incompatible,
            f"报告型号（{incompatible}）和买方要求（{sku}）不一样",
        ),
        ("invented", f"{sku} at {condition}: target {metric} was {observed} {unit}.", sku, "实测"),
        (
            "nominal-only",
            f"{sku}: measured conditions were {condition}. Nominal {metric}: {observed} {unit}.",
            sku,
            "实测",
        ),
    ):
        proposal = (
            {"report": measurement(observed, quote.replace("target", "measured"), proposed)}
            if proposed
            else None
        )
        report = file(f"om_{label}", [quote], proposal)
        previous_deliveries = len(deliveries)
        send(_message(label, report, message_type="file"), card)
        assert len(deliveries) == previous_deliveries + 1
        card_delivery = deliveries[-1]
        assert error in card_delivery["content"]
        assert state()["revision"] == before["revision"]
        if label == "mismatch":
            assert state()["actions"][0]["state"] == "open"
            mismatch_reply = card_delivery["content"]
            assert card_delivery["msg_type"] == "interactive"
            assert card_delivery["reply_in_thread"]
            mismatch_card = json.loads(mismatch_reply)
            header = mismatch_card["header"]
            assert header["title"]["content"] == "报告未匹配"
            assert header["template"] == "orange"
            result_heading, result = mismatch_card["body"]["elements"][1:3]
            assert result_heading["content"] == "**核对结果**"
            assert result["text"]["content"] == (
                f"报告型号（{incompatible}）和买方要求（{sku}）不一样。"
            )
            assert "**产品适配**" in mismatch_reply
            assert "⚠️" in mismatch_reply
            assert quote not in mismatch_reply
            assert "买方询盘：" not in mismatch_reply
            request_count = len(settings.analysis_requests)
            for index, question in enumerate(("你自己看", "什么错了")):
                previous_deliveries = len(deliveries)
                send(_message(f"review-followup-{index}", {"text": question}), card)
                assert len(deliveries) == previous_deliveries + 1
                assert deliveries[-1]["content"] == mismatch_reply
            for index, question in enumerate(
                ("我应该怎么办", "那接下来怎么做？", "还要上传什么？", "What should I do next?")
            ):
                send(_message(f"review-next-{index}", {"text": question}), card)
                result = json.loads(deliveries[-1]["content"])
                assert result["header"]["template"] == "orange"
                assert result["body"]["elements"][0]["text"]["content"] == (
                    f"请在本讨论上传 {sku} 的实测报告。"
                )
            for index, question in enumerate(
                ("可以不要吗", "那可以不上传报告吗？", "Can I skip it?")
            ):
                send(_message(f"report-waiver-{index}", {"text": question}), card)
                waiver = json.loads(deliveries[-1]["content"])
                assert waiver["header"]["template"] == "orange"
                assert f"买方明确要求 {sku} 的实测报告" in deliveries[-1]["content"]
            assert len(settings.analysis_requests) == request_count
            send(
                _message("switch-topic", {"text": "请比较当前商机的公开资料"}),
                card,
            )
            assert json.loads(deliveries[-1]["content"])["header"]["template"] == "purple"
            assert len(settings.analysis_requests) > request_count
            send(_message("unrelated-question", {"text": "明天火星会下雨吗？"}), card)
            assert json.loads(deliveries[-1]["content"]) == {"text": "抱歉，我无法回答这个问题。"}
            assert state()["revision"] == before["revision"]

    if os.getenv("FEISHU_LIVE_ZHIDA") != "1":
        quote = f"{sku}0 at {condition}: measured {metric} was {observed} {unit}."
        report = file("om_prefix", [quote], {"report": measurement(observed, quote)})
        send(_message("prefix", report, message_type="file"), card)
        assert "实测" in deliveries[-1]["content"]
        assert state()["revision"] == before["revision"]

    quote = f"{sku} at {condition}: observed {metric} was {observed} {unit}."
    report = file("om_ax_report", [quote], {"report": measurement(observed, quote)})
    if os.getenv("FEISHU_LIVE_ZHIDA") == "1":
        send(_message("ax_report", report, message_type="file"), card)
    else:
        def web_upload(label, pdf):
            body = {"file": (label, pdf, "application/pdf")}
            response = client.post(f"{url}/feishu-evidence", files=body)
            assert response.status_code == 202, response.text
            job_id = response.json()["job_id"]
            status_url = f"{url}/feishu-evidence/{job_id}"
            assert client.get(status_url).json()["status"] == "queued"
            retry = client.post(f"{url}/feishu-evidence", files=body)
            assert retry.status_code == 202 and retry.json()["job_id"] == job_id
            assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
            result = client.get(status_url).json()
            assert result["status"] == ("rejected" if label == "wrong.pdf" else "checked"), result
            if result["status"] == "checked":
                assert result["finding_status"] == "met"
                assert result["revision"] == before["revision"] + 1
            assert deliveries[-1]["reply_in_thread"] is True
            with sessions() as db:
                queued = db.scalars(select(FeishuInbox).where(
                    FeishuInbox.operation == "web_report",
                ).order_by(FeishuInbox.id.desc())).first()
                assert queued.finished_at is not None
                assert queued.parameters["reply_to"] == initial_card
                assert "upload_data" not in queued.parameters

        initial_card = original_case_card
        wrong = settings.files["/open-apis/im/v1/messages/om_mismatch/resources/file_source"]
        web_upload("wrong.pdf", wrong)
        assert "报告未匹配" in deliveries[-1]["content"]
        assert state()["revision"] == before["revision"]
        web_upload("matching.pdf", _text_pdf([quote]))
    assert "实测达标" in deliveries[-1]["content"], settings.analysis_responses
    assert f"{observed} {unit}" in deliveries[-1]["content"]
    assert "买方身份核实 ⚠️" in deliveries[-1]["content"]
    assert f"{country}进口合规 ⚠️" in deliveries[-1]["content"]
    after = state()
    assert after["revision"] == before["revision"] + 1
    assert after["actions"][0]["state"] == "completed"
    assert findings(after)["enquiry_performance"]["status"] == "met"

    enquiry("om_ax_revision", revised)
    send(_message("ax_revision", {"text": f"/revise-requirement {twin_id}"}), "om_ax_revision")
    proposed = state()
    assert "买方要求修订待审核" in deliveries[-1]["content"], settings.analysis_responses
    assert proposed["revision"] == after["revision"] + 1
    assert findings(proposed)["enquiry_performance"]["status"] == "met"
    proposal = next(row for row in proposed["requirements"] if row["review_status"] == "proposed")
    assert proposal["clause_evidence_id"]
    assert client.post(f"{url}/requirements/{proposal['id']}/review", json={
        "base_revision": proposed["revision"], "decision": "accept", "reason": "买方补充了新的最低值",
    }).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] >= 1
    final = state()
    assert final["revision"] == after["revision"] + 2
    assert final["actions"][0]["state"] == "open"
    assert findings(final)["enquiry_performance"]["status"] == "not_met"
    assert final["activity"][0]["kind"] == "requirement.accept"
    initial_requirement_id = uuid.UUID(findings(before)["enquiry_performance"]["requirement_id"])
    revised_requirement_id = uuid.UUID(findings(final)["enquiry_performance"]["requirement_id"])
    assert initial_requirement_id != revised_requirement_id
    versions = {row["id"]: row for row in final["requirements"]}
    assert versions[str(initial_requirement_id)]["review_status"] == "superseded"
    assert versions[str(revised_requirement_id)]["supersedes_id"] == str(initial_requirement_id)
    with sessions() as db:
        original = db.get(Requirement, initial_requirement_id)
        revised_row = db.get(Requirement, revised_requirement_id)
        supported = db.get(Finding, uuid.UUID(findings(after)["enquiry_performance"]["id"]))
        assert original.rule_inputs_json["value"] == minimum
        assert revised_row.rule_inputs_json["value"] == revised
        assert supported.requirement_id == initial_requirement_id
    assert findings(final)["counterparty_screening"] == findings(before)["counterparty_screening"]

    file("om_incomplete", [market], {"enquiry": None}, parent_document=True)
    send(_message("incomplete_create", {"text": "/create-twin"}), "om_incomplete")
    assert "已收到询盘 PDF，但暂时无法核对" in deliveries[-1]["content"]
    with sessions() as db:
        assert db.scalars(select(Deal.id).where(Deal.title == before["title"])).all() == [
            uuid.UUID(twin_id)
        ]
    assert state()["revision"] == final["revision"]
    assert len(downloads) == 9


@pytest.mark.parametrize(
    ("question", "mode", "label"),
    [
        ("/summary What does the delivery evidence show?", "fast", "证据摘要"),
        ("Compare the available delivery evidence.", "thinking", "证据对比"),
        ("Give me a verification plan for the delivery evidence.", "agent", "核验计划"),
    ],
)
def test_feishu_analysis_mode_delivers_cited_card(webhooks, question, mode, label):
    client, settings, deliveries, _, _ = webhooks
    settings.zhihu_access_secret = SecretStr("stub-secret")
    live = os.getenv("FEISHU_LIVE_ZHIDA") == "1"
    if live:
        settings.zhihu_access_secret = SecretStr(os.environ["ZHIHU_ACCESS_SECRET"])
    client.post(f"{ROOT}/events", json=_message("open"))
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    message = _message("analysis", {"text": question})
    message["event"]["message"]["root_id"] = "om_" + deliveries[-1]["uuid"]
    client.post(f"{ROOT}/events", json=message)
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    calls = [item for item in settings.analysis_requests
             if item.get("purpose") != "workspace_query"]
    assert len(calls) == (1 if mode == "fast" else 2)
    header = json.loads(deliveries[-1]["content"])["header"]
    assert header["title"]["content"] == label
    assert header["template"] == "purple"
    assert "**核对结果**" in deliveries[-1]["content"]
    assert "**依据**" in deliveries[-1]["content"]
    assert "基于当前商机的" in deliveries[-1]["content"], settings.analysis_responses
    assert "OpenAI" not in deliveries[-1]["content"]
    assert "知答" not in deliveries[-1]["content"]
    if live and mode == "agent":
        assert "• " in deliveries[-1]["content"], settings.analysis_responses
        assert "还需核验" in deliveries[-1]["content"]
    assert f"/twins/{SYNTHETIC_DEAL_ID}" in deliveries[-1]["content"]


def test_expired_worker_lease_is_reclaimed_without_duplicate_delivery(webhooks):
    from datetime import timedelta

    from app.integrations.feishu import _claim

    client, _, deliveries, _, sessions = webhooks
    assert client.post(f"{ROOT}/events", json=_message("orphaned-worker")).status_code == 200
    with sessions() as worker:
        job = _claim(worker)
        assert job is not None and job.attempts == 1
        job_id = job.id

    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    with sessions.begin() as db:
        db.get(FeishuInbox, job_id).available_at = utc_now() - timedelta(seconds=1)

    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    assert len(deliveries) == 1
    with sessions() as db:
        job = db.get(FeishuInbox, job_id)
        assert job.attempts == 2
        assert job.finished_at is not None


def test_concurrent_twin_edits_have_one_winner(webhooks):
    from concurrent.futures import ThreadPoolExecutor

    if not os.getenv("FEISHU_TEST_DATABASE_URL"):
        pytest.skip("Run the PostgreSQL agent sandbox for row-lock coverage")
    client, _, _, _, _ = webhooks
    url = f"/api/v1/deals/{SYNTHETIC_DEAL_ID}"

    def edit(title):
        return client.patch(url, json={"base_revision": 1, "title": title}).status_code

    with ThreadPoolExecutor(max_workers=2) as requests:
        responses = list(requests.map(edit, ["Editor A revision", "Editor B revision"]))
    assert sorted(responses) == [200, 409]
    state = client.get(url).json()
    assert state["revision"] == 2
    assert state["title"] in {"Editor A revision", "Editor B revision"}


def test_natural_language_followup_uses_old_case_thread_and_fast_router(webhooks):
    client, settings, deliveries, _, sessions = webhooks
    settings.zhihu_access_secret = SecretStr("stub-secret")
    live = os.getenv("FEISHU_LIVE_ZHIDA") == "1"
    if live:
        settings.zhihu_access_secret = SecretStr(os.environ["ZHIHU_ACCESS_SECRET"])
    client.post(f"{ROOT}/events", json=_message("open"))
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    anchor = "om_" + deliveries[0]["uuid"]
    with sessions.begin() as db:
        db.delete(db.scalar(select(FeishuSelection)))
    irrelevant = _message("irrelevant", {"text": "These figures need discussion."})
    irrelevant["event"]["message"]["root_id"] = "om_untracked_root"
    client.post(f"{ROOT}/events", json=irrelevant)
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    followup = _message("followup", {"text": "这些交付材料有什么差异？"})
    followup["event"]["message"].update(root_id=anchor, parent_id="om_intervening_reply")
    client.post(f"{ROOT}/events", json=followup)
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert [item.get("purpose") for item in settings.analysis_requests] == [
        "workspace_query", "intent", None,
    ]
    assert json.loads(deliveries[-1]["content"])["header"]["title"]["content"] == "证据对比"
    if live:
        assert "基于当前商机" in deliveries[-1]["content"]
    else:
        assert "• 核对型号\\n• 核对数量\\n• 核对验收日期" in deliveries[-1]["content"]
    assert f"/twins/{SYNTHETIC_DEAL_ID}" in deliveries[-1]["content"]
    assert deliveries[-1]["reply_in_thread"] is True


@pytest.mark.parametrize("scope, language, valid", [
    ("DT-93 electric pump", "English", True),
    ("DT-930 electric pump", "English", False),
    ("DT-93 electric pump", "German", False),
])
def test_catalog_manual_with_separate_cover_scope(scope, language, valid):
    from app.integrations.feishu_documents import (
        DocumentClause, _document_descriptor, _explicit_manual, parse_enquiry_pdf,
    )

    cover = _text_pdf([
        "Installation and handover manual",
        "Document control, contents, and safety",
        "Document number", "OM-93",
        "Status", "Controlled",
        "Equipment scope", scope,
        "This manual describes the equipment covered by the order.",
        "Commissioning and operation",
        "Maintenance and inspection",
    ])
    requested = DocumentClause(
        kind="manual", model="DT-93", language=language,
        quote=f"Please provide the {language} installation and operating manual for model DT-93.",
    )
    evidence = _explicit_manual(parse_enquiry_pdf(cover), (requested,))
    assert (evidence is not None) is valid
    if evidence:
        assert "Equipment scope" in evidence.quote
        assert _document_descriptor(requested) <= _document_descriptor(evidence)


def test_multiple_performance_requirements_explain_each_mismatch(webhooks):
    from app.services.documents import parse_enquiry_pdf
    from app.services.product_documents import ingest_product_document

    client, settings, deliveries, _, sessions = webhooks
    settings.feishu_document_agent = True
    settings.zhihu_access_secret = SecretStr("stub-secret")
    market = "Buyer: Northfield Engineering. Destination: Singapore."
    power = "Required model DT-93: minimum power output is 46 kW when tested at 480 VAC."
    flow = "Required model DT-93: minimum water flow is 100 m3/h when tested at 30 m head."
    pressure = "Required model DT-93: minimum discharge pressure is 10 bar when tested at 20 C."
    manual = "Provide DT-93 English installation manual."
    manual_excerpt = "DT-93 English installation manual."

    def measurement(model, metric, value, unit, condition, quote):
        return dict(
            model=model, metric=metric, value=value, unit=unit, conditions=[condition], quote=quote
        )

    catalog_proposal = {
        "kind": "manual",
        "model": "DT-93",
        "language": "English",
        "quote": manual_excerpt,
    }
    pressure_report = "DT-93 at 20 C: measured discharge pressure was 11 bar."
    old_flow_report = "DT-93 at 20 m head: measured water flow was 110 m3/h."
    documents = {
        "manual": (manual_excerpt, {"document": catalog_proposal}),
        "pressure": (
            pressure_report,
            {
                "report": measurement(
                    "DT-93", "discharge pressure", 11, "bar", "20 C", pressure_report
                )
            },
        ),
        "old-flow": (
            old_flow_report,
            {
                "report": measurement(
                    "DT-93", "water flow", 110, "m3/h", "20 m head", old_flow_report
                )
            },
        ),
    }
    with sessions.begin() as db:
        manufacturer_id = db.scalar(
            select(Company.id).where(
                Company.workspace_id == DEMO_WORKSPACE_ID, Company.is_our_company.is_(True)
            )
        )
        product = Product(
            id=uuid.uuid4(),
            workspace_id=DEMO_WORKSPACE_ID,
            manufacturer_company_id=manufacturer_id,
            sku="DT-93",
            name="DT-93 pump",
        )
        db.add(product)
        db.flush()
        for key, (excerpt, proposal) in documents.items():
            catalog_pdf = _text_pdf([excerpt])
            settings.document_results[parse_enquiry_pdf(catalog_pdf).passage] = proposal
            ingest_product_document(
                db,
                Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", str(DEMO_USER_ID)),
                product.id,
                key,
                f"catalog-{key}.pdf",
                catalog_pdf,
            )

    def pdf(message_id, lines, proposal):
        data = _text_pdf(lines)
        settings.files[f"/open-apis/im/v1/messages/{message_id}/resources/file_source"] = data
        settings.document_results[parse_enquiry_pdf(data).passage] = proposal
        return {"file_key": "file_source", "file_name": f"{message_id}.pdf"}

    def deliver(event, parent):
        event["event"]["message"]["parent_id"] = parent
        assert client.post(f"{ROOT}/events", json=event).status_code == 200
        assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1

    enquiry_id = "om_dt93_enquiry"
    enquiry = pdf(
        enquiry_id,
        [market, power, flow, pressure, manual],
        {
            "enquiry": {
                "buyer": "Northfield Engineering",
                "country": "Singapore",
                "market_quote": market,
                "criterion": measurement("DT-93", "power output", 46, "kW", "480 VAC", power),
                "additional_criteria": [
                    measurement("DT-93", "water flow", 100, "m3/h", "30 m head", flow),
                    measurement("DT-93", "discharge pressure", 10, "bar", "20 C", pressure),
                ],
                "documents": [{**catalog_proposal, "quote": manual}],
            }
        },
    )
    settings.messages[enquiry_id] = {
        "message_id": enquiry_id,
        "chat_id": CHAT,
        "msg_type": "file",
        "sender": {"id": ACTOR},
        "body": {"content": json.dumps(enquiry)},
    }
    deliver(_message("dt93_create", {"text": "/start"}), enquiry_id)
    approve_intake_card(client, deliveries, deliveries[-1])
    card_id = "om_" + deliveries[-1]["uuid"]
    intake = json.loads(deliveries[-1]["content"])
    deal_url = intake["body"]["elements"][-1]["behaviors"][0]["default_url"]
    twin = deal_url.split("/twins/", 1)[1].split("?")[0]
    initial = client.get(f"/api/v1/deals/{twin}").json()
    manual_finding = next(
        item for item in initial["findings"] if item["check_key"] == "buyer_document_1"
    )
    assert manual_finding["status"] == "met"
    assert len(manual_finding["evidence_ids"]) == 2
    initial_statuses = {item["check_key"]: item["status"] for item in initial["findings"]}
    assert initial_statuses["enquiry_performance_3"] == "met"
    assert initial_statuses["enquiry_performance_2"] == "unresolved"
    assert len(initial["actions"]) == 2
    assert "**产品适配**" in deliveries[-1]["content"]
    assert "现有报告实测 11 bar" not in deliveries[-1]["content"]
    assert "30 m head） ⚠️" in deliveries[-1]["content"]
    assert "⚠️" in deliveries[-1]["content"]
    _accept_buyer_proposals(sessions, twin)

    for index, (model, metric, value, unit, condition, expected, statuses) in enumerate(
        [
            (
                "DT-930",
                "power output",
                55,
                "kW",
                "480 VAC",
                "报告型号（DT-930）和买方要求（DT-93）不一样",
                ("unresolved", "unresolved"),
            ),
            ("DT-93", "power output", 49, "kW", "480 VAC", "实测达标", ("met", "unresolved")),
            (
                "DT-93",
                "water flow",
                110,
                "m3/h",
                "20 m head",
                "报告测试条件（20 m head）和买方要求（30 m head）不一样",
                ("met", "unresolved"),
            ),
            ("DT-93", "water flow", 92, "m3/h", "30 m head", "实测未达标", ("met", "not_met")),
            ("DT-93", "water flow", 108, "m3/h", "30 m head", "报告待人工复核", ("met", "unresolved")),
        ]
    ):
        report_id = f"dt93_report_{index}"
        quote = f"{model} at {condition}: measured {metric} was {value} {unit}."
        report = pdf(
            f"om_{report_id}",
            [quote],
            {"report": measurement(model, metric, value, unit, condition, quote)},
        )
        deliver(_message(report_id, report, message_type="file"), card_id)
        card = deliveries[-1]
        if index in (0, 2):
            assert card["msg_type"] == "interactive"
            assert quote not in card["content"]
            assert (power if index == 0 else flow) not in card["content"]
        assert expected in card["content"]
        state = client.get(f"/api/v1/deals/{twin}").json()
        findings = {item["check_key"]: item["status"] for item in state["findings"]}
        assert (findings["enquiry_performance"], findings["enquiry_performance_2"]) == statuses
        by_requirement = {item["requirement_id"]: item for item in state["findings"]}
        for requirement in state["requirements"]:
            status = by_requirement[requirement["id"]]["status"]
            mark = "✅" if status == "met" else "⚠️"
            conditions = requirement["test_conditions"]
            condition_label = f"（{'、'.join(conditions)}）" if conditions else ""
            assert f'• {requirement["label"]}{condition_label} {mark}' in card["content"]


def test_manual_and_certificate_are_independent_requirements(webhooks):
    from app.services.documents import parse_enquiry_pdf

    client, settings, deliveries, _, sessions = webhooks
    settings.feishu_document_agent = True
    settings.zhihu_access_secret = SecretStr("stub-secret")
    market = "Buyer: Northfield Engineering. Destination: Singapore."
    manual = "Provide AX-27 English installation manual."
    certificate = "Provide AX-27 English inspection certificate."
    with sessions.begin() as db:
        company = Company(
            id=uuid.uuid4(),
            workspace_id=DEMO_WORKSPACE_ID,
            legal_name="Prepared Supplier Simulation",
            jurisdiction="CN",
            is_our_company=False,
        )
        db.add(company)
        db.flush()
        db.add(
            Product(
                id=uuid.uuid4(),
                workspace_id=DEMO_WORKSPACE_ID,
                manufacturer_company_id=company.id,
                sku="AX-27",
                name="AX-27 demo pump",
                attributes_json={"feishu_simulation": True},
            )
        )
    pdf = _text_pdf([market, "SIMULATED BUYER ENQUIRY", manual, certificate])
    settings.document_results[parse_enquiry_pdf(pdf).passage] = {
        "enquiry": {
            "buyer": "Northfield Engineering",
            "country": "Singapore",
            "market_quote": market,
            "documents": [
                {"kind": kind, "model": "AX-27", "language": "English", "quote": quote}
                for kind, quote in (("manual", manual), ("certificate", certificate))
            ],
        }
    }
    enquiry_id = "om_multi_requirement_pdf"
    descriptor = {"file_key": "file_enquiry", "file_name": "request.pdf"}
    settings.messages[enquiry_id] = {
        "message_id": enquiry_id,
        "chat_id": CHAT,
        "msg_type": "file",
        "sender": {"id": ACTOR},
        "body": {"content": json.dumps(descriptor)},
    }
    settings.files[f"/open-apis/im/v1/messages/{enquiry_id}/resources/file_enquiry"] = pdf
    create = _message("enquiry", {"text": "帮我把这份询盘建成商机"})
    create["event"]["message"]["parent_id"] = enquiry_id
    client.post(f"{ROOT}/events", json=create)
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    approve_intake_card(client, deliveries, deliveries[-1])
    card = json.loads(deliveries[-1]["content"])
    assert "Prepared Supplier Simulation" in deliveries[-1]["content"]
    link = card["body"]["elements"][-1]["behaviors"][0]["default_url"]
    twin = link.split("/twins/", 1)[1].split("?")[0]
    report_quote = "AX-27 English installation manual."
    report = _text_pdf([report_quote])
    settings.document_results[parse_enquiry_pdf(report).passage] = {
        "document": {
            "kind": "manual",
            "model": "AX-27",
            "language": "English",
            "quote": report_quote,
        }
    }
    settings.files["/open-apis/im/v1/messages/om_manual/resources/file_manual"] = report
    reply = _message(
        "manual", {"file_key": "file_manual", "file_name": "manual.pdf"}, message_type="file"
    )
    reply["event"]["message"]["parent_id"] = "om_" + deliveries[-1]["uuid"]
    client.post(f"{ROOT}/events", json=reply)
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert "文件已核验" in deliveries[-1]["content"]
    state = client.get(f"/api/v1/deals/{twin}").json()
    assert state["manufacturer"]["legal_name"] == "Prepared Supplier Simulation"
    assert state["opportunity"]["provenance"] == "synthetic"
    current = {item["check_key"]: item for item in state["findings"] if item["is_current"]}
    assert current["buyer_document_1"]["status"] == "met"
    assert current["buyer_document_2"]["status"] == "unresolved"
    assert sorted(item["state"] for item in state["actions"]) == ["completed", "open"]

    wrong_quote = "AX-27 English product warranty certificate."
    wrong = _text_pdf([wrong_quote])
    settings.document_results[parse_enquiry_pdf(wrong).passage] = {
        "document": {
            "kind": "certificate",
            "model": "AX-27",
            "language": "English",
            "quote": wrong_quote,
        }
    }
    settings.files["/open-apis/im/v1/messages/om_warranty/resources/file_warranty"] = wrong
    warranty = _message(
        "warranty", {"file_key": "file_warranty", "file_name": "warranty.pdf"}, message_type="file"
    )
    warranty["event"]["message"]["parent_id"] = reply["event"]["message"]["parent_id"]
    client.post(f"{ROOT}/events", json=warranty)
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    updated = client.get(f"/api/v1/deals/{twin}").json()
    assert updated["revision"] == state["revision"]


def test_enquiry_retries_with_source_quotes_when_first_extraction_is_unverifiable(monkeypatch):
    from app.integrations import feishu_documents
    from app.services.documents import ParsedEvidence

    buyer = "Buyer: Elbe Industrial Safety Test Buyers. Destination: Germany."
    historical = "Approx. 280 gpm at 80 psi. Historical reference only."
    duty = "HL-F160 requires a minimum water flow of 250 gpm at 100 psi net pressure."
    parsed = ParsedEvidence(
        f"{buyer}\n\n{historical}\n{duty}", 0, None, None,
        ((0, buyer), (1, f"{historical}\n{duty}")),
    )
    requirement = {
        "model": "HL-F160", "metric": "water flow", "unit": "gpm", "value": 250,
        "conditions": ["100 psi net pressure"], "quote": duty,
    }
    outputs = iter([
        {**requirement, "value": 280, "conditions": ["80 psi"], "quote": historical},
        requirement,
    ])
    corrections = []

    def extract(client, document, *, kind, correction=""):
        assert document is parsed and kind == "enquiry"
        corrections.append(correction)
        return json.dumps({"enquiry": {
            "buyer": "Elbe Industrial Safety Test Buyers",
            "country": "Germany",
            "market_quote": buyer,
            "criterion": next(outputs),
        }})

    monkeypatch.setattr(feishu_documents, "_model_result", extract)
    result = feishu_documents.extract_enquiry(object(), parsed)
    assert result.criterion.value == 250 and result.criterion.quote == duty
    assert len(corrections) == 2 and "Ignore historical figures" in corrections[1]


def test_certificate_addendum_requires_same_page_model_scope():
    from types import SimpleNamespace

    from app.integrations.feishu_documents import (
        DOCUMENT_RULE,
        DocumentClause,
        _certificate_addendum,
        _certificate_model_mismatch,
    )
    from app.services.documents import parse_enquiry_pdf

    requirement = DocumentClause(
        kind="certificate", model="100VTP160-14S", quote="Provide 100VTP160-14S UL certificate."
    )
    row = SimpleNamespace(rule_type=DOCUMENT_RULE, rule_inputs_json=requirement.model_dump())
    for model, expected in (("100VTP160-14S", True), ("100VTP160-14S0", False)):
        data = _text_pdf(
            [
                "Certificate Number UL-TEST-1",
                "This is to certify that the product in this certificate met the UL requirements.",
                "Model Product Description",
                f"{model} Vertical Turbine Fire Pump",
            ]
        )
        assert bool(_certificate_addendum(parse_enquiry_pdf(data), [(None, row)])) is expected
    wrong = parse_enquiry_pdf(
        _text_pdf(
            ["CERTIFICATE OF COMPLIANCE", "Certificate Number UL-TEST-2", "Model 100VTP-OTHER"]
        )
    )
    rejection = _certificate_model_mismatch(wrong, [(None, row)])
    assert rejection is not None and "没有找到型号 100VTP160-14S" in rejection.message
    split_case = parse_enquiry_pdf(
        _text_pdf(
            [
                "QXJY - Centrifugal Fire Pumps, Split Case",
                "C E R T I F I C A T E  O F  C O M P L I A N C E",
                "Certificate Number UL-US-2432814-0",
                "Model SCF250-200-500",
            ]
        )
    )
    rejection = _certificate_model_mismatch(split_case, [(None, row)])
    assert rejection is not None
    assert rejection.message == "这份 UL 证书覆盖双吸消防泵，未覆盖买方要求的 100VTP160-14S。"


def test_enquiry_ignores_inferred_certificate_but_checks_explicit_certificate():
    from app.errors import APIError
    from app.integrations.feishu_documents import _validated_enquiry
    from app.services.documents import parse_enquiry_pdf

    buyer = "Buyer: Elbe Industrial Safety Test Buyers. Destination: Germany."
    duty = "HL-F160 requires a minimum water flow of 250 gpm at 100 psi net pressure."
    readings = "Before shipment, provide recorded flow and pressure at the witnessed factory test."
    certificate = "Provide the HL-F160 inspection certificate."
    response = {"enquiry": {
        "buyer": "Elbe Industrial Safety Test Buyers",
        "country": "Germany",
        "market_quote": buyer,
        "criterion": {
            "model": "HL-F160", "metric": "water flow", "unit": "gpm", "value": 250,
            "conditions": ["100 psi net pressure"], "quote": duty,
        },
        "documents": [{"kind": "certificate", "quote": readings}],
    }}

    performance_pdf = parse_enquiry_pdf(_text_pdf([buyer, duty, readings]))
    enquiry = _validated_enquiry(performance_pdf, json.dumps(response))
    assert enquiry.criterion is not None and enquiry.criterion.value == 250
    assert enquiry.documents == []

    certificate_pdf = parse_enquiry_pdf(_text_pdf([buyer, duty, readings, certificate]))
    with pytest.raises(APIError) as error:
        _validated_enquiry(certificate_pdf, json.dumps(response))
    assert error.value.details["diagnostic"] == "document_clause_not_supported"

    response["enquiry"]["documents"][0]["quote"] = certificate
    enquiry = _validated_enquiry(certificate_pdf, json.dumps(response))
    assert [item.quote for item in enquiry.documents] == [certificate]


@pytest.mark.parametrize(
    ("manual_clause", "model", "requested"),
    [
        ("Please supply an English installation and operating manual.", None, True),
        ("Please include the English P100 operating manual in the bid.", "P100", True),
        ("Please supply an English installation and operating manual.", "P100", False),
        ("English installation and operating manual for water supply pumps.", None, False),
        ("Please supply the price. The English operating manual is attached.", None, False),
    ],
)
def test_enquiry_recognizes_an_explicit_manual_request_in_the_pdf(manual_clause, model, requested):
    from app.errors import APIError
    from app.integrations.feishu_documents import _validated_enquiry
    from app.services.documents import parse_enquiry_pdf

    buyer = "Buyer: Valewick Utility Systems Ltd."
    destination = "Destination: United Kingdom."
    request = "Please quote two P100 circulation pumps, with separate prices for each pump."
    performance = "Each P100 must deliver at least 105 m3/h water flow at 30 m total head."
    parsed = parse_enquiry_pdf(_text_pdf([buyer, destination, request, performance, manual_clause]))
    extraction = json.dumps({"document_type": "enquiry", "enquiry": {
        "buyer": "Valewick Utility Systems Ltd.",
        "country": "United Kingdom",
        "market_quote": f"{buyer}\n{destination}",
        "request_quote": request,
        "criterion": {
            "model": "P100", "metric": "water flow", "unit": "m3/h", "value": 105,
            "conditions": ["30 m total head"], "quote": performance,
        },
        "documents": [{
            "kind": "manual", "model": model, "language": "English", "quote": manual_clause,
        }],
    }})

    if not requested:
        with pytest.raises(APIError) as error:
            _validated_enquiry(parsed, extraction)
        assert error.value.details["diagnostic"] == "document_clause_not_supported"
        return

    enquiry = _validated_enquiry(parsed, extraction)
    assert enquiry.country == "United Kingdom"
    assert enquiry.request_quote == request
    assert enquiry.criterion is not None and enquiry.criterion.value == 105
    assert [(item.kind, item.model, item.language, item.quote) for item in enquiry.documents] == [
        ("manual", model, "English", manual_clause),
    ]


@pytest.mark.parametrize("provider_outage", [False, True])
def test_report_recovers_only_a_unique_explicit_measurement(monkeypatch, provider_outage):
    from app.errors import APIError
    from app.integrations import feishu_documents
    from app.integrations.providers import UpstreamError
    from app.services.documents import parse_enquiry_pdf

    criterion = feishu_documents.Measurement(
        model="HL-F160", metric="water flow", unit="gpm", value=250,
        conditions=["100 psi net pressure"],
        quote="HL-F160 requires a minimum water flow of 250 gpm at 100 psi net pressure.",
    )
    def extract_model(*args, **kwargs):
        if provider_outage:
            raise feishu_documents._as_text_error("暂时无法处理此文件") from UpstreamError()
        return '{"report":null,"document":null}'

    monkeypatch.setattr(feishu_documents, "_model_result", extract_model)
    def extract(*lines):
        return feishu_documents.extract_report(
            object(), parse_enquiry_pdf(_text_pdf(list(lines))), criteria=(criterion,),
        )

    matching = "At Point B, HL-F160 measured water flow of 258 gpm at 100 psi net pressure."
    wrong = matching.replace("100 psi", "80 psi")
    for line, condition in ((matching, "100 psi"), (wrong, "80 psi")):
        result = extract("A Historical reference: 280 gpm at 80 psi.", line)
        assert isinstance(result, feishu_documents.Measurement)
        assert result.value == 258 and result.conditions == [f"{condition} net pressure"]
    with pytest.raises(APIError):
        extract(matching.replace("measured", "nominal"))
    with pytest.raises(APIError):
        extract(matching, wrong)


def test_start_and_summary_use_visible_shortcuts(webhooks):
    client, settings, deliveries, _, _ = webhooks
    settings.feishu_document_agent = True
    for label, message in (
        ("start", "/start"),
        ("help", "/help"),
        ("open", f"/twin {SYNTHETIC_DEAL_ID}"),
        ("summary", "/summary"),
        ("obsolete-ask", "/ask verify delivery"),
        ("obsolete-think", "/think compare evidence"),
        ("obsolete-plan", "/plan verify delivery"),
    ):
        client.post(f"{ROOT}/events", json=_message(label, {"text": message}))
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 4
    assert json.loads(deliveries[0]["content"]) == {"text": "请在此消息的讨论中上传买方询盘 PDF。"}
    assert "/summary" in deliveries[1]["content"]
    assert "**当前建议**" in deliveries[-1]["content"]


@pytest.mark.parametrize(
    ("matching_dossier", "clearance", "lead_at_intake"),
    [(False, False, False), (True, False, False), (True, True, True), (True, True, False)],
)
def test_eu_market_check_and_performance_resolve_independently_from_upload(
    webhooks, matching_dossier, clearance, lead_at_intake
):
    from app.services.documents import parse_enquiry_pdf
    from app.services.product_documents import ingest_product_document

    client, settings, deliveries, _, sessions = webhooks
    settings.feishu_document_agent = True
    settings.feishu_due_diligence = True
    settings.zhihu_access_secret = SecretStr("stub-secret")
    settings.clearance_lead = lead_at_intake
    settings.adverse_news_available = True
    maker = "Hualan Fire Systems Demo Ltd."
    sku = "HL-F160"
    with sessions.begin() as db:
        company_id = uuid.uuid4()
        db.add(Company(
            id=company_id, workspace_id=DEMO_WORKSPACE_ID, legal_name=maker, jurisdiction="CN"
        ))
        db.flush()
        product_id = uuid.uuid4()
        db.add(Product(
            id=product_id, workspace_id=DEMO_WORKSPACE_ID,
            manufacturer_company_id=company_id, sku=sku, name="Fire pump assembly",
            attributes_json={"feishu_simulation": True},
        ))
        db.flush()
        profile = (
            Path(__file__).parents[1] / "demo" / "hl-f160-trade-dossier.txt"
        ).read_text()
        if not matching_dossier:
            profile = profile.replace("Destination: Germany", "Destination: France")
        ingest_product_document(
            db, Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "test"), product_id,
            "demo-dossier", "dossier.pdf", _text_pdf(profile.splitlines()),
        )
        if clearance:
            declaration = _text_pdf([
                "SIMULATED CONFORMITY DECLARATION - DEMO ONLY",
                f"Manufacturer: {maker}", "Address: Example Works Road",
                "Product: Fire pump assembly", "Configuration: Complete fire pump assembly",
                f"Model: {sku}", f"Serial number: {sku}-001",
                "Legislation: Regulation (EU) 2023/1230", "Place and date: Ningbo, 2027-02-25",
                "Signed for: Demo signatory",
            ])
            ingest_product_document(
                db, Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "test"), product_id,
                "declaration", "declaration.pdf", declaration,
            )

    market = "Buyer: Elbe Industrial Safety Test Buyers. Destination: Germany."
    criterion = f"{sku} must deliver water flow of at least 250 gpm at 100 psi."
    request = f"Please provide a quotation for one {sku} assembly."
    data = _text_pdf([
        "SIMULATED BUYER ENQUIRY", market, request,
        "Supplied configuration: complete, ready-to-operate fire pump assembly.",
        "The pricing scope includes the pump, electric drive, controller and base.",
        "Planned first placing on the EU market: 2027-03-01.",
        *(["Delivery basis: DAP Hamburg, Incoterms 2020"] if clearance else []),
        criterion,
    ])
    measurement = {
        "model": sku, "metric": "water flow", "value": 250, "unit": "gpm",
        "conditions": ["100 psi"], "quote": criterion,
    }
    passage = parse_enquiry_pdf(data).passage
    settings.document_purposes[passage] = {"document_type": "enquiry", "purpose_quote": request}
    settings.document_results[passage] = {"enquiry": {
        "buyer": "Elbe Industrial Safety Test Buyers", "country": "Germany",
        "market_quote": market, "criterion": measurement,
    }}

    def send(event):
        previous = len(deliveries)
        assert client.post(f"{ROOT}/events", json=event).status_code == 200
        assert client.post(f"{ROOT}/drain?limit=1", headers=DRAIN_AUTH).json()["delivered"] == 1
        return next(item for item in deliveries[previous:] if item["msg_type"] != "file")

    def reply(label, content, parent):
        descriptor = {"file_key": "file_eu", "file_name": f"{label}.pdf"}
        message_id = f"om_{label}"
        settings.messages[message_id] = {
            "message_id": message_id, "chat_id": CHAT, "msg_type": "file",
            "body": {"content": json.dumps(descriptor)},
        }
        settings.files[f"/open-apis/im/v1/messages/{message_id}/resources/file_eu"] = content
        event = _message(label, descriptor, message_type="file")
        if parent:
            event["event"]["message"]["parent_id"] = parent
        return send(event)

    intake = approve_intake_card(client, deliveries, reply("enquiry_eu", data, None))
    if not matching_dossier:
        assert "EUR-Lex 官方合规 ⚠️" in intake["content"]
    anchor = "om_" + intake["uuid"]
    card = json.loads(intake["content"])
    url = next(
        action["default_url"]
        for element in card["body"]["elements"]
        for action in element.get("behaviors", [])
        if "/twins/" in action.get("default_url", "")
    )
    twin = url.split("/twins/")[1].split("?")[0]

    def assert_state(revision, performance, compliance):
        deal = client.get(f"/api/v1/deals/{twin}").json()
        findings = {f["check_key"]: f for f in deal["findings"] if f["is_current"]}
        assert deal["revision"] == revision and deal["manufacturer"]["legal_name"] == maker
        assert findings["enquiry_performance"]["status"] == performance
        assert findings["market_product_compliance"]["status"] == compliance
        assert ("hualan_elbe_demo_profile" in findings) is matching_dossier
        if matching_dossier:
            assert len(deal["requirements"]) == 3
            for key in ("pump_assembly", "included_components"):
                assert findings[key]["status"] == "met"
                assert len(findings[key]["evidence_ids"]) == 2
            assert findings["market_import"]["status"] == ("not_applicable" if clearance else "met")
            assert findings["market_export"]["status"] == "met"
            assert findings["counterparty_identity"]["status"] == "met"
            news = findings["adverse_news"]
            if settings.adverse_news_available:
                assert news["status"] == "met"
                assert "未发现同名线索" in news["explanation"]
                receipt_id, = news["evidence_ids"]
                assert news["zhihu_search_evidence_id"] == receipt_id
                assert not news["zhihu_discovery_evidence_id"]
                receipt = client.get(f"/api/v1/deals/{twin}/evidence/{receipt_id}").json()
                assert receipt["provenance"]["source_system"] == "zhihu_global"
                assert "标题同名 0 条" in receipt["summary"]
            else:
                assert news["status"] == "unresolved" and not news["evidence_ids"]
            assert findings["people_adverse_news"]["status"] == "not_applicable"
            assert findings["counterparty_screening"]["status"] == "met"
        else:
            assert len(deal["requirements"]) == 1
        return deal

    if clearance and not lead_at_intake:
        deal = assert_state(1, "unresolved", "met")
        assert any(f["check_key"] == "market_import_clearance" for f in deal["findings"])
        assert not any(f["check_key"] == "market_import_research" for f in deal["findings"])
        assert not any(f["zhihu_discovery_evidence_id"] for f in deal["findings"])
        assert any("EORI" in action["title"] for action in deal["actions"])

    def ask(label, warnings):
        if not matching_dossier:
            return
        question = _message(label, {"text": "现在需要什么？"})
        question["event"]["message"]["parent_id"] = anchor
        result = send(question)["content"]
        assert result.count("⚠️") == warnings
        if warnings:
            assert ("EORI" if clearance else "EU 符合性声明") in result
            assert ("100 psi" in result) is (warnings == 2)
        else:
            assert "文件已齐" in result

    if clearance:
        assert "进口申报主体及 EORI ⚠️" in intake["content"]
        assert "finding=market_import_clearance" not in intake["content"]

    initial_revision = _accept_buyer_proposals(sessions, twin)
    declaration_status = "met" if clearance else "unresolved"
    assert_state(initial_revision, "unresolved", declaration_status)
    blocked = client.post(f"/api/v1/deals/{twin}/delivery/decision", json={
        "base_revision": initial_revision, "decision": "approve_quote",
    })
    assert blocked.status_code == 409 and blocked.json()["error"]["code"] == "quote_blocked"
    ask("needed_at_intake", 2)
    for label, pressure in [("wrong_pressure", 80), ("correct_pressure", 100)]:
        quote = f"{sku} at {pressure} psi: measured water flow was 258 gpm."
        report = _text_pdf([quote])
        settings.document_results[parse_enquiry_pdf(report).passage] = {
            "report": {**measurement, "value": 258, "conditions": [f"{pressure} psi"],
                       "quote": quote}
        }
        result = reply(label, report, anchor)
        if pressure == 80:
            assert "80 psi" in result["content"] and "100 psi" in result["content"]
            assert_state(initial_revision, "unresolved", declaration_status)
        else:
            assert "实测达标" in result["content"]
            assert_state(initial_revision + 1, "met", declaration_status)
            ask("needed_after_report", 1)

    if clearance:
        def submit_clearance(name, number, declarant="Example Customs GmbH"):
            return reply(name, _text_pdf([
                "Import clearance details",
                "Buyer: Elbe Industrial Safety Test Buyers",
                f"Import declarant: {declarant}", f"EORI: {number}",
            ]), anchor)["content"]

        blocked = client.post(f"/api/v1/deals/{twin}/delivery/decision", json={
            "base_revision": initial_revision + 1, "decision": "approve_quote",
        })
        assert blocked.status_code == 409
        assert "进口清关资料" in str(blocked.json())
        assert "号码无效" in submit_clearance("invalid_eori", "DE0000000")
        assert "登记名称与所报主体不一致" in submit_clearance(
            "different_company", "DE1122334", "Other GmbH",
        )
        assert_state(initial_revision + 1, "met", "met")
        settings.eori_timeouts = 1
        # The same Feishu event stays queued and is processed automatically after retry.
        settings.files["/open-apis/im/v1/messages/om_approved_eori/resources/file_eu"] = _text_pdf([
            "Buyer: Elbe Industrial Safety Test Buyers",
            "Import declarant: Example Customs GmbH", "EORI: DE1122334",
        ])
        event = _message(
            "approved_eori", {"file_key": "file_eu", "file_name": "approved_eori.pdf"},
            message_type="file",
        )
        event["event"]["message"]["parent_id"] = anchor
        before = len(deliveries)
        assert client.post(f"{ROOT}/events", json=event).status_code == 200
        assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["retrying"] == 1
        assert len(deliveries) == before
        assert_state(initial_revision + 1, "met", "met")
        _release_queued_retry(sessions, minimum_wait=10)
        assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
        assert "进口清关资料已核对" in deliveries[-1]["content"]
        assert "进口申报主体及 EORI ✅" in deliveries[-1]["content"]
        assert "进口申报主体及 EORI ⚠️" not in deliveries[-1]["content"]
        for delivery in (intake, deliveries[-1]):
            card_elements = json.loads(delivery["content"])["body"]["elements"]
            buttons = [item for item in card_elements if item["tag"] == "button"]
            assert len(buttons) == 1
            intaking = delivery is intake
            assert buttons[0]["text"]["content"] == ("上传资料" if intaking else "在网页中查看")
            assert buttons[0]["behaviors"][0]["default_url"].endswith(
                f"/twins/{twin}" + ("?view=upload" if intaking else "")
            )
            assert "查看来源" not in delivery["content"]
            assert "仅核对询盘名称" not in delivery["content"]
            assert "公司资料确认可提供" not in delivery["content"]
            assert "演练出口资料已备齐" not in delivery["content"]
            assert "OpenSanctions 筛查 · 买方企业 · 未发现匹配 ✅" in delivery["content"]
            assert "**我方合规**" in delivery["content"]
            assert "**买方合规**" in delivery["content"]
        deal = assert_state(initial_revision + 2, "met", "met")
        finding = next(f for f in deal["findings"] if f["is_current"]
                       and f["check_key"] == "market_import_clearance")
        assert finding["kind"] == "buyer_import_clearance" and finding["status"] == "met"
        assert finding["zhihu_discovery_evidence_id"] is None
        sources = [client.get(f"/api/v1/deals/{twin}/evidence/{source_id}").json()
                   for source_id in finding["evidence_ids"]]
        assert any(source["provenance"]["source_system"] == "eu_trade" for source in sources)
        assert all(action["state"] == "completed" for action in deal["actions"])
        ask("needed_after_clearance", 0)
        approved = client.post(f"/api/v1/deals/{twin}/delivery/decision", json={
            "base_revision": _accept_pending_news(client, twin)["revision"], "decision": "approve_quote",
        })
        assert approved.status_code == 200 and approved.json()["phase"] == "awaiting_buyer"
        return

    for label, model in [("wrong_declaration", "HL-F180"), ("matching_declaration", sku)]:
        specimen = [
            "EU declaration of conformity", "EN: EU declaration of conformity",
            maker, "7 Example Works Road", "Ningbo, China",
            "Electric vertical turbine fire pump assembly (1)",
            f"Model: {model}", f"Serial number: {model}-DEMO-001",
            "Union harmonisation legislation (2)",
            "Regulation (EU) 2023/1230 (Machinery Regulation)",
            "Ningbo, 25 February 2027", "Lin Qiao", "Lin Qiao", "Engineering Manager",
            "SPECIMEN · NO LEGAL EFFECT 1",
        ]
        declaration = _text_pdf(specimen if matching_dossier else [
            "SIMULATED CONFORMITY DECLARATION - DEMO ONLY",
            f"Manufacturer: {maker}", "Address: 7 Example Works Road",
            "Product: Fire pump assembly", "Configuration: Complete fire pump assembly",
            f"Model: {model}", f"Serial number: {model}-DEMO-001",
            "Legislation: Regulation (EU) 2023/1230", "Place and date: Ningbo, 2027-02-25",
            "Signed for: Demo signatory",
        ])
        result = reply(label, declaration, anchor)
        if model != sku:
            assert "HL-F180" in result["content"] and sku in result["content"]
            assert_state(initial_revision + 1, "met", "unresolved")
        else:
            assert "符合性声明范围已核对" in result["content"]
            deal = assert_state(initial_revision + 2, "met", "met")
            assert all(action["state"] == "completed" for action in deal["actions"])
            ask("needed_after_declaration", 0)
            if matching_dossier:
                _exercise_delivery_handoff(client, settings, sessions, twin, anchor, send, deliveries)


def _release_queued_retry(sessions, *, minimum_wait):
    with sessions.begin() as db:
        (job,) = db.scalars(select(FeishuInbox).where(FeishuInbox.finished_at.is_(None))).all()
        assert job.response is None and job.last_error == "retry_pending"
        wait = job.available_at.replace(tzinfo=utc_now().tzinfo) - utc_now()
        assert wait.total_seconds() >= minimum_wait
        job.available_at = utc_now()
    zhihu_providers._zhihu_cooldowns.clear()


def _accept_pending_news(client, deal_id):
    path = f"/api/v1/deals/{deal_id}/delivery"
    view = client.get(path).json()
    for finding_id in view["waivable_risks"]:
        response = client.post(path + "/risk", json={
            "base_revision": view["revision"], "finding_id": finding_id,
            "reason": "Reviewed the scope of the saved search.",
        })
        assert response.status_code == 200, response.json()
        view = response.json()
    client.post(f"{ROOT}/drain", headers=DRAIN_AUTH)
    return view


def _exercise_delivery_handoff(client, settings, sessions, twin, anchor, send, deliveries):
    from datetime import datetime
    from unittest.mock import patch

    from app.db.models import Finding

    settings.delivery_intents = {
        "客户说验收员周二来不了，周五到货日期不变。": ("delay", "客户说验收员周二来不了"),
        "买方同意周三远程见证。": ("buyer", "买方同意周三远程见证"),
        "买方同意周二 15:00 远程见证。": ("buyer", "买方同意周二 15:00 远程见证"),
        "他们同意周二": ("contextual_approval", "他们同意周二"),
        "买方说周二没问题": ("buyer", "买方说周二没问题"),
        "客户同意周二": ("buyer", "客户同意周二"),
        "客户那边说视频这条路不行。": ("video_refusal", "客户那边说视频这条路不行", "unspecified", {
            "video_refusal": {
                "quote": "客户那边说视频这条路不行", "party": "buyer", "attribution": "客户",
            },
        }),
        "买方不接受周三视频验收。": ("video_refusal", "买方不接受周三视频验收", "different", {
            "video_refusal": {
                "quote": "买方不接受周三视频验收", "party": "buyer", "attribution": "买方",
                "slot_reference": "different",
            },
        }),
        "他们同意周三": ("contextual_approval", "他们同意周三"),
        "周二能发货吗？": ("contextual_approval", "同意远程见证"),
        "见证那位临时赶不过来了": ("delay", "见证那位临时赶不过来了"),
        "质检说视频那边他们能接手": ("qa", "质检说视频那边他们能接手", "unspecified", {
            "qa_checks": {"video": {"decision": "confirm", "quote": "视频那边他们能接手"}},
        }),
        "Friday works for them": ("contextual_approval", "Friday works for them", "different"),
        "那边回了，照原计划走就行": ("contextual_approval", "照原计划走就行"),
        "那我这单排在哪？": ("schedule", ""),
    }
    other = uuid.uuid4()
    requirement = uuid.uuid4()
    with sessions.begin() as db:
        existing = db.get(Deal, uuid.UUID(twin))
        db.add(Deal(
            id=other, workspace_id=existing.workspace_id,
            manufacturer_company_id=existing.manufacturer_company_id,
            title="A 单 · 已核验泵组订单", created_by=DEMO_USER_ID,
        ))
        db.flush()
        db.add(Requirement(
            id=requirement, workspace_id=existing.workspace_id, deal_id=other,
            type="technical", label="产品规格", applicability="applicable",
            rule_type="documented_product_specification",
        ))
        db.flush()
        db.add(Finding(
            id=uuid.uuid4(), workspace_id=existing.workspace_id, deal_id=other,
            requirement_id=requirement, kind="requirement", check_key="approved_spec",
            status="met", explanation="规格已核对。", evaluated_at=utc_now(), created_revision=1,
        ))
        db.add(Finding(
            id=uuid.uuid4(), workspace_id=existing.workspace_id, deal_id=other,
            kind="screening", check_key="counterparty_screening",
            status="met", explanation="测试筛查未发现匹配。", evaluated_at=utc_now(), created_revision=1,
        ))
        intake = db.scalar(select(FeishuInbox).where(
            FeishuInbox.parameters["sent_message_id"].as_string() == anchor
        ))
        other_anchor = "om_other_delivery_card"
        db.add(FeishuInbox(
            event_key=uuid.uuid4(), app_id=intake.app_id, tenant_key=intake.tenant_key,
            chat_id=intake.chat_id, actor_open_id=intake.actor_open_id, user_id=intake.user_id,
            workspace_id=intake.workspace_id, operation=intake.operation,
            parameters={"deal_id": str(other), "sent_message_id": other_anchor},
            received_at=utc_now(), available_at=utc_now(), finished_at=utc_now(),
        ))

    def decision(case, action, expected, code=200):
        path = f"/api/v1/deals/{case}/delivery"
        current = client.get(path).json()
        response = client.post(path + "/decision", json={
            "base_revision": current["revision"], "decision": action,
        })
        assert response.status_code == code, response.json()
        key = response.json()["phase"] if code == 200 else response.json()["error"]["code"]
        assert key == expected, response.json()
        return response.json()

    def web_notice(title, thread=anchor, action=None):
        start = len(deliveries)
        count = 2 if action else 1
        result = client.post(f"{ROOT}/drain?limit={count}", headers=DRAIN_AUTH).json()
        assert result["delivered"] == count, result
        assert len(deliveries) == start + count
        if action:
            assert action in deliveries[start]["content"]
            assert deliveries[start]["reply_to"] == thread
        assert title in deliveries[-1]["content"]
        with sessions() as db:
            sent = db.scalar(select(FeishuInbox).where(
                FeishuInbox.operation == "delivery_update", FeishuInbox.finished_at.is_not(None),
            ).order_by(FeishuInbox.finished_at.desc()).limit(1))
            assert sent.parameters["reply_to"] == thread

    _accept_pending_news(client, twin)
    decision(twin, "confirm_buyer", "quote_approval_required", 409)
    def at(day, hour):
        return f"2026-11-{day:02d}T{hour:02d}:00:00+08:00"
    for case, due, freight in ((twin, 27, [
        {"label": "周二截货", "cutoff": at(24, 14), "departure": at(24, 17), "arrival": at(27, 12)},
        {"label": "优先发运", "cutoff": at(24, 14), "departure": at(24, 16), "arrival": at(27, 11), "cost": 120},
        {"label": "下一班", "cutoff": at(25, 14), "departure": at(25, 17), "arrival": at(28, 12)},
    ]), (str(other), 26, [
        {"label": "周三截货", "cutoff": at(25, 14), "departure": at(25, 17), "arrival": at(26, 12)},
    ])):
        thread = anchor if case == twin else other_anchor
        assert client.post("/api/v1/chat/conversations", json={"deal_id": case}).status_code == 200
        approved = decision(case, "approve_quote", "awaiting_buyer")
        assert approved["record"]["quote"]["actor"] == str(DEMO_USER_ID)
        web_notice("报价已批准", thread, "我已批准报价。")
        confirmed = decision(case, "confirm_buyer", "ongoing")
        assert confirmed["record"]["order"]["actor"] == str(DEMO_USER_ID)
        web_notice("买方已接受", thread, "我已确认买方接受。")
        saved = client.put(f"/api/v1/deals/{case}/delivery", json={
            "base_revision": confirmed["revision"],
            "inputs": {
                "ready_at": at(23 if case == twin else 25, 9),
                "due_at": at(due, 17), "test_minutes": 60,
                "release_minutes": 120, "freight": freight,
            },
        })
        assert saved.status_code == 200, saved.json()
        web_notice("验收待安排", thread, "我已提交交付安排。")

    hours = client.get("/api/v1/delivery/schedule").json()["working_hours"]
    assert client.put("/api/v1/delivery/working-hours", json={
        "previous_working_hours": hours, "working_hours": {**hours, "gap_minutes": 0},
    }).status_code == 200
    slots = [
        {"label": "周二 · 共享验收台", "start": at(24, 9), "end": at(24, 11)},
        {"label": "周三 · 共享验收台", "start": at(25, 9), "end": at(25, 11)},
        {"label": "周三 11:00 · 共享验收台", "start": at(25, 11), "end": at(25, 13)},
    ]
    plan = client.put("/api/v1/delivery/calendar", json={"slots": slots, "previous_slots": []})
    assert plan.status_code == 200, plan.json()
    offset = len(deliveries)
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 2
    assert all("验收排程已确定" in item["content"] for item in deliveries[offset:])
    assert client.put(
        "/api/v1/delivery/calendar", json={"slots": [], "previous_slots": []},
    ).status_code == 409

    def assert_schedule(mode):
        response = client.get("/api/v1/delivery/schedule")
        assert response.status_code == 200, response.json()
        orders = {item["deal_id"]: item for item in response.json()["orders"]}
        assert orders[twin]["assignment"]["slot"]["start"] == at(24, 9)
        assert orders[twin]["assignment"]["mode"] == mode
        assert orders[twin]["assignment"]["freight"]["label"] == ("周二截货" if mode == "onsite" else "优先发运")
        if mode == "remote_declined":
            assert orders[twin]["latest_on_time_slot"] is None
            assert orders[twin]["recommended_recovery"] == "onsite"
        else:
            assert orders[twin]["latest_on_time_slot"]["start"] == at(24, 9)
        assert orders[str(other)]["assignment"]["slot"]["start"] == at(25, 9)
        assert all(order["assignment"]["lateness_seconds"] == 0 for order in orders.values())
        return orders[twin]["record"]["disruption"]

    def update(label, message, thread=anchor):
        event = _message(label, {"text": message})
        event["event"]["message"]["root_id"] = thread
        return send(event)["content"]

    assert_schedule("onsite")
    update("confirmation_without_plan", "他们同意周二")
    assert assert_schedule("onsite") is None
    if os.getenv("FEISHU_LIVE_RECOVERY") == "1":
        settings.zhihu_access_secret = get_settings().zhihu_access_secret
        assert settings.zhihu_access_secret
    settings.delivery_rate_limits = 1
    event = _message("delivery_delay", {"text": "客户说验收员周二来不了，周五到货日期不变。"})
    event["event"]["message"]["root_id"] = anchor
    assert client.post(f"{ROOT}/events", json=event).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["retrying"] == 1
    assert assert_schedule("onsite") is None
    _release_queued_retry(sessions, minimum_wait=40)
    # Replay the callback before draining to confirm it deduplicates to the queued job.
    delay = send(event)["content"]
    assert "建议改为视频验收" in delay
    assert "验收先保留 11-24（周二）09:00" in delay
    assert "预计 11-27（周五）11:00 到货，预计按时" in delay
    assert "买方同意改用视频验收" in delay and "质检档期" in delay
    assert "11-25（周三）09:00" not in delay
    assert "知乎" not in delay and "#shared-bench-calendar" in delay
    disrupted = assert_schedule("remote_pending")
    assert disrupted["reported"]["message_id"] == "om_delivery_delay"
    assert disrupted["research_status"] is None and not disrupted["leads"]
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    assert settings.research_searches == 0
    update("wrong_slot_consent", "买方同意周三远程见证。")
    assert not assert_schedule("remote_pending")["buyer"]
    update("wrong_time_consent", "买方同意周二 15:00 远程见证。")
    assert not assert_schedule("remote_pending")["buyer"]
    ambiguous = update("ambiguous_consent", "他们同意周二")
    assert "是买方同意视频验收，还是我方质检确认" in ambiguous
    record = assert_schedule("remote_pending")
    assert not record["buyer"] and not record["qa"]
    recovery_url = f"/api/v1/deals/{twin}/delivery/recovery"
    primary = client.get(f"/api/v1/deals/{twin}/delivery").json()
    body = {"base_revision": primary["revision"], "current_start": at(24, 9)}
    response = client.post(recovery_url, json={
        **body, "decision": "reschedule", "new_start": at(25, 9),
    })
    assert response.status_code == 409
    response = client.post(recovery_url, json={**body, "decision": "buyer"})
    assert response.status_code == 200, response.json()
    web_notice("已记录买方同意视频验收")
    (order,) = [item for item in response.json()["orders"] if item["deal_id"] == twin]
    assert order["recommended_recovery"] == "video"
    windows = {item["slot"]["start"]: item for item in order["recovery_windows"]}
    assert windows[at(25, 9)]["occupied_by"] == "A 单 · 已核验泵组订单"
    assert windows[at(25, 11)]["assignment"]["lateness_seconds"] == 19 * 60 * 60
    assert client.post(recovery_url, json={**body, "decision": "qa"}).status_code == 409
    one_pending = update("buyer_consent", "买方说周二没问题")
    assert "质检档期" in one_pending and "视频见证能力" in one_pending
    assert "买方同意改用视频验收 ✅" in one_pending
    settings.delivery_intents["可以"] = ("unrelated", "")
    assert "请确认质检事项" in update("ambiguous_bare_consent", "可以")
    record = assert_schedule("remote_pending")
    assert record["buyer"]["actor"] == str(DEMO_USER_ID)
    assert record["buyer"]["message_id"] is None and not record["qa_time"] and not record["qa_video"]
    update("buyer_repeat", "客户同意周二")
    assert not assert_schedule("remote_pending")["qa"]
    wrong_day = update("wrong_context_day", "他们同意周三")
    assert "请核对远程见证时间" in wrong_day
    assert not assert_schedule("remote_pending")["qa"]
    update("negative_context", "他们还没同意周二")
    assert not assert_schedule("remote_pending")["qa"]
    update("unsupported_model_quote", "周二能发货吗？")
    assert not assert_schedule("remote_pending")["qa"]
    ambiguous = update("qa_consent", "他们同意周二")
    assert "请确认质检事项" in ambiguous
    assert not assert_schedule("remote_pending")["qa"]
    partial = "质检说时间可以，视频还要等答复。"
    settings.delivery_intents[partial] = ("qa", partial, "matches", {
        "qa_checks": {"time": {"decision": "confirm", "quote": "时间可以"}},
    })
    partial_reply = update("qa_time", partial)
    assert "质检档期已确认" in partial_reply
    assert "确认视频" in partial_reply and "确认时间" not in partial_reply
    record = assert_schedule("remote_pending")
    assert record["qa_time"]["message_id"] == "om_qa_time" and not record["qa"]
    tentative_video = "QA can cover 9 am, but the video setup is still unconfirmed."
    settings.delivery_intents[tentative_video] = ("qa", tentative_video, "matches", {
        "qa_checks": {
            "time": {"decision": "confirm", "quote": "QA can cover 9 am"},
            "video": {"decision": "decline", "quote": "the video setup is still unconfirmed"},
        },
    })
    assert "视频见证能力待确认" in update("video_still_unconfirmed", tentative_video)
    record = assert_schedule("remote_pending")
    assert not record["qa_blocked"] and not record["qa_video"]
    final = update("qa_video", "可以")
    assert "视频验收已确认" in final and "预计按时" in final
    assert assert_schedule("remote")["qa_video"]["message_id"] == "om_qa_video"
    assert "请核对远程见证时间" in update("wrong_refusal_slot", "买方不接受周三视频验收。")
    vague = "那边说这次不能开视频。"
    settings.delivery_intents[vague] = ("video_refusal", vague, "unspecified", {
        "video_refusal": {"quote": vague, "party": "unknown"},
    })
    assert "请确认是哪一方" in update("vague_refusal", vague)
    assert not assert_schedule("remote")["buyer_video_declined"]
    clarification = "是买方，质检那边可以。"
    settings.delivery_intents[clarification] = ("video_refusal", clarification, "unspecified", {
        "video_refusal": {
            "quote": vague, "party": "buyer", "attribution": "买方", "quote_from_prior": True,
        },
    })
    assert "买方已拒绝视频验收" in update("clarify_buyer_refusal", clarification)
    assert settings.analysis_requests[-1]["prior_message"] == vague
    refused_case = client.get(f"/api/v1/deals/{twin}/delivery").json()
    recovery_url = f"/api/v1/deals/{twin}/delivery/recovery"
    assert client.post(recovery_url, json={
        "base_revision": refused_case["revision"], "current_start": at(24, 9),
        "decision": "reopen_video",
    }).status_code == 200
    web_notice("视频验收已确认")
    refusal_text = "客户那边说视频这条路不行。"
    settings.workspace_plans[refusal_text] = {
        "sources": ["deals"], "terms": [], "portfolio": False, "refers_to_thread": True,
        "date_order": "schedule", "current_fact": "inspection",
    }
    refused = update("buyer_refuses_video", refusal_text)
    assert "买方已拒绝视频验收" in refused
    assert "11-25（周三）11:00" in refused and "晚 19 小时" in refused
    assert "委托现场代表" not in refused and "知乎" not in refused
    declined = assert_schedule("remote_declined")
    assert declined["buyer_video_declined"]["message_id"] == "om_buyer_refuses_video"
    timeline_question = "那现在验收和预计到货分别是什么时候？"
    settings.workspace_plans[timeline_question] = {
        "sources": ["deals"], "terms": [], "refers_to_thread": True,
        "current_fact": "timeline", "portfolio": False, "date_order": "arrival",
    }
    timeline = update("declined_timeline_question", timeline_question)
    assert "2026-11-25 11:00" in timeline and "待双方确认" in timeline
    assert "若按该方案，预计 2026-11-28 12:00 到货" in timeline
    assert assert_schedule("remote_declined") == declined
    update("ambiguous_after_refusal", "他们同意周二")
    assert assert_schedule("remote_declined") == declined
    recovery_url = f"/api/v1/deals/{twin}/delivery/recovery"
    current = client.get(f"/api/v1/deals/{twin}/delivery").json()
    body = {"base_revision": current["revision"], "current_start": at(24, 9)}
    assert client.post(recovery_url, json={**body, "decision": "qa"}).status_code == 409
    reopened = client.post(recovery_url, json={**body, "decision": "reopen_video"})
    assert reopened.status_code == 200, reopened.json()
    web_notice("视频验收已确认")
    assert assert_schedule("remote")["buyer_video_declined"] is None
    advice = "如果来验货的人赶不过来，还有别的验收办法吗？"
    topic = "工厂验收，买方无法到场，远程见证、第三方检验"
    settings.workspace_plans[advice] = {
        "sources": [], "terms": [], "portfolio": False,
        "date_order": "updated", "public_topic": topic,
    }
    settings.workspace_research[topic] = [{
        "Title": "远程验收与见证",
        "Url": "https://zhuanlan.zhihu.com/p/251009",
        "ContentText": "双方同意后可尝试实时视频见证。",
    }]
    settings.delivery_intents[advice] = ("schedule", "")
    before_advice = client.get(f"/api/v1/deals/{twin}/delivery").json()
    advice_reply = update("inspection_advice", advice)
    assert "工作区问答" in advice_reply and "https://zhuanlan.zhihu.com/p/251009" in advice_reply
    assert client.get(f"/api/v1/deals/{twin}/delivery").json() == before_advice
    schedule_question = "最后定了哪天验收？"
    settings.workspace_plans[schedule_question] = {
        "sources": ["deals"], "terms": [], "portfolio": False, "refers_to_thread": True,
        "date_order": "schedule", "current_fact": "inspection",
    }
    schedule_reply = update("recorded_inspection", schedule_question)
    assert "视频验收已确认" in schedule_reply and "2026-11-24 09:00" in schedule_reply
    assert f"/twins/{twin}" in schedule_reply
    urgency = "现在哪一单最急？"
    settings.workspace_plans[urgency] = {
        "sources": ["deals"], "terms": [], "portfolio": True, "priority": True,
        "date_order": "updated",
    }
    with patch(
        "app.integrations.feishu_workspace_answers.utc_now",
        return_value=datetime.fromisoformat(at(24, 15)),
    ):
        urgency_reply = update("overdue_cutoff_priority", urgency)
    assert "截货 2026-11-24 14:00 已过，需核实实际发运" in urgency_reply
    assert f"/twins/{twin}" in urgency_reply
    assert f"/twins/{other}" in urgency_reply
    update("confirm_again", "他们同意周二")
    assert assert_schedule("remote")["qa_video"]["message_id"] == "om_qa_video"
    primary = client.get(f"/api/v1/deals/{twin}/delivery").json()
    other_path = f"/api/v1/deals/{other}/delivery"
    assert "本单验收排程" in update("other_priority", "那我这单排在哪？", other_anchor)
    assert "建议改为视频验收" in update("other_delay", "见证那位临时赶不过来了", other_anchor)
    assert client.post(f"{ROOT}/drain?limit=1", headers=DRAIN_AUTH).json()["delivered"] == 0
    update("other_qa", "质检说视频那边他们能接手", other_anchor)
    wrong_day = update("other_wrong_day", "Friday works for them", other_anchor)
    assert "请核对远程见证时间" in wrong_day
    other_disruption = client.get(other_path).json()["record"]["disruption"]
    assert other_disruption["qa_video"]["message_id"] == "om_other_qa"
    assert other_disruption["buyer"] is None
    ambiguous = update("other_ambiguous", "那边回了，照原计划走就行", other_anchor)
    assert "请确认是哪一方" in ambiguous
    buyer_text = "买方同意这次视频验收。"
    settings.delivery_intents[buyer_text] = ("buyer", buyer_text)
    buyer_card = update("other_buyer", buyer_text, other_anchor)
    assert "待质检确认" in buyer_card and "确认时间" in buyer_card
    button = next(
        component for component in json.loads(buyer_card)["body"]["elements"]
        if component.get("text", {}).get("content") == "确认时间"
    )
    assert button["type"] == "primary_filled"
    action = {
        "schema": "2.0", "header": _header("qa-time-button", "card.action.trigger"),
        "event": {
            "operator": {"open_id": ACTOR, "tenant_key": TENANT},
            "host": "im_message", "context": {"open_chat_id": CHAT, "open_message_id": "om_nested_recovery_card"},
            "action": {"value": button["behaviors"][0]["value"]},
        },
    }
    for _ in range(2):
        assert client.post(f"{ROOT}/cards", json=action).json()["toast"]["type"] == "info"
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert "视频验收已确认" in deliveries[-1]["content"]
    other_disruption = client.get(other_path).json()["record"]["disruption"]
    assert other_disruption["buyer"]["message_id"] == "om_other_buyer"
    assert other_disruption["qa_time"]["message_id"] == "om_nested_recovery_card"
    with sessions() as db:
        callback = db.scalar(select(FeishuInbox).where(FeishuInbox.operation == "delivery_recovery"))
        assert callback.parameters["reply_to"] == other_anchor
    assert client.get(f"/api/v1/deals/{twin}/delivery").json() == primary
    intent_inputs = {
        item["message"]: item for item in settings.analysis_requests
        if item.get("purpose") == "delivery_intent"
    }
    assert intent_inputs["他们同意周二"]["factory_test_start"] == at(24, 9)
    assert intent_inputs[buyer_text]["factory_test_start"] == at(25, 9)

    web_refusal = client.post(recovery_url, json={
        "base_revision": primary["revision"], "current_start": at(24, 9), "decision": "decline_video",
    })
    assert web_refusal.status_code == 200
    web_notice("买方已拒绝视频验收")
    assert_schedule("remote_declined")
    primary = client.get(f"/api/v1/deals/{twin}/delivery").json()

    occupied = "周三09:00"
    agreed = "改到周三11点"
    conflicts = f"验收双方已经确认改到{occupied}，按新的时间执行。"
    settings.delivery_intents.update({
        agreed: ("reschedule", agreed, "different"),
        conflicts: ("reschedule", conflicts, "different", {
            "new_time_quote": occupied,
        }),
    })
    update("tentative_move", "验收能改到周三11:00吗？")
    assert client.get(f"/api/v1/deals/{twin}/delivery").json() == primary
    assert "新时段已被其他订单占用" in update("occupied_move", conflicts)
    assert client.get(f"/api/v1/deals/{twin}/delivery").json() == primary
    moved = update("confirmed_move", agreed)
    assert "验收改期已确认" in moved
    assert "原定 11-24（周二）09:00 → 改为 11-25（周三）11:00" in moved
    assert "预计 11-28（周六）12:00 到货，比买方要求晚 19 小时" in moved
    assert "请先核对能否提前发运" in moved
    updated_schedule = client.get("/api/v1/delivery/schedule").json()
    orders = {row["deal_id"]: row for row in updated_schedule["orders"]}
    assert orders[twin]["assignment"]["slot"]["start"] == at(25, 11)
    assert orders[twin]["assignment"]["lateness_seconds"] == 19 * 60 * 60
    assert orders[str(other)]["assignment"]["slot"]["start"] == at(25, 9)
    assert all(row["assignment"]["slot"]["start"] != at(24, 9) for row in orders.values())
    history = orders[twin]["record"]["reschedules"]
    assert len(history) == 1 and history[0]["receipt"]["message_id"] == "om_confirmed_move"
    assert history[0]["previous"]["start"] == at(24, 9)
    assert history[0]["confirmed"]["start"] == at(25, 11)
    assert history[0]["disruption"]["reported"]["message_id"] == "om_delivery_delay"
    update("same_move_twice", agreed)
    assert len(client.get(f"/api/v1/deals/{twin}/delivery").json()["record"]["reschedules"]) == 1
    blocked = client.put(
        "/api/v1/delivery/calendar", json={"slots": slots[:-1], "previous_slots": slots}
    )
    assert blocked.status_code == 409 and blocked.json()["error"]["code"] == "confirmed_window"

    pending_delay = "买家说周三11点的现场验员赶不过来了。"
    wrong_time = "周三9的验员又能到了。"
    clear_reversal = "周三11的验员又可以来了"
    available_only = "周三验收那位又能到现场了。"
    confirmed_switch = "买方和质检确认周三9点改回现场验收，视频取消。"
    tentative = "验收员可能又能来，晚点再确定。"
    settings.delivery_intents.update({
        pending_delay: ("delay", pending_delay),
        wrong_time: ("restore_onsite", wrong_time),
        clear_reversal: ("restore_onsite", clear_reversal),
        available_only: ("restore_onsite", available_only),
        confirmed_switch: ("restore_onsite", confirmed_switch, "matches", {"confirms_onsite_switch": True}),
        tentative: ("restore_onsite", "可能又能来", "unspecified", {"tentative": True}),
    })
    assert "确认进度" in update("delay_after_move", pending_delay)
    assert "请核对原验收时间" in update("restoration_wrong_time", wrong_time)
    assert "待确认验收员能否到场" in update("tentative_restoration", tentative)
    before_restore = client.get(f"/api/v1/deals/{twin}/delivery").json()
    assert before_restore["record"]["disruption"]["reported"]["message_id"] == "om_delay_after_move"
    restored = update("restore_onsite", clear_reversal)
    assert "现场验收已恢复" in restored and "按原时段 11-25（周三）11:00 现场验收" in restored
    assert "知乎调研建议" not in restored
    orders = {row["deal_id"]: row for row in client.get("/api/v1/delivery/schedule").json()["orders"]}
    recovered = orders[twin]
    assert recovered["assignment"]["mode"] == "onsite"
    assert recovered["assignment"]["slot"]["start"] == at(25, 11)
    assert recovered["record"]["disruption"] is None
    assert recovered["record"]["onsite_restorations"][0]["receipt"]["message_id"] == "om_restore_onsite"
    search_count = settings.research_searches
    delivered_count = len(deliveries)
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    assert settings.research_searches == search_count and len(deliveries) == delivered_count
    update("repeated_restoration", clear_reversal)
    assert client.get(f"/api/v1/deals/{twin}/delivery").json()["revision"] == recovered["revision"]

    reply = update("availability_after_confirmation", available_only, other_anchor)
    assert "视频验收已确认" in reply and "如双方同意改回现场验收" in reply
    assert client.get(other_path).json()["record"]["disruption"]["buyer"]
    assert "现场验收已恢复" in update("explicit_onsite_switch", confirmed_switch, other_anchor)
    assert client.get(other_path).json()["record"]["disruption"] is None
    update("delay_before_website_restoration", pending_delay)
    current = client.get(f"/api/v1/deals/{twin}/delivery").json()
    response = client.post(recovery_url, json={
        "base_revision": current["revision"], "decision": "restore_onsite", "current_start": at(25, 11),
    })
    assert response.status_code == 200, response.json()
    web_notice("现场验收已恢复")
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    assert settings.research_searches == search_count

    combined = "买家说周三11点那位赶不过来了，也不同意视频见证。"
    settings.delivery_intents[combined] = ("delay", "买家说周三11点那位赶不过来了", "matches", {
        "video_refusal": {"quote": "也不同意视频见证", "party": "buyer", "attribution": "买家"},
    })
    settings.workspace_plans[combined] = settings.workspace_plans[refusal_text]
    combined_reply = update("combined_delay_and_refusal", combined)
    assert "买方已拒绝视频验收" in combined_reply and "知乎" not in combined_reply
    combined_record = client.get(f"/api/v1/deals/{twin}/delivery").json()["record"]["disruption"]
    assert combined_record["reported"] == combined_record["buyer_video_declined"]
    assert "现场验收已恢复" in update("restore_after_combined", clear_reversal)
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0

    update("delay_before_calendar_update", pending_delay)
    assert settings.research_searches == 0

    settings.feishu_calendar_id = "bench@group.calendar.feishu.cn"
    assert "现场验收已恢复" in update("calendar_initial_onsite", clear_reversal)
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert [request.method for request in settings.calendar_calls] == ["POST"]
    assert "现场验收" in json.loads(settings.calendar_calls[0].content)["summary"]
    update("calendar_disruption", pending_delay)
    client.post(f"{ROOT}/drain", headers=DRAIN_AUTH)
    assert json.loads(settings.calendar_calls[-1].content)["free_busy_status"] == "free"

    for action in ("buyer", "qa_time", "qa_video"):
        current = client.get(f"/api/v1/deals/{twin}/delivery").json()
        result = client.post(recovery_url, json={
            "base_revision": current["revision"], "decision": action, "current_start": at(25, 11),
        })
        assert result.status_code == 200, result.json()
        client.post(f"{ROOT}/drain", headers=DRAIN_AUTH)
    requests = settings.calendar_calls
    assert [request.method for request in requests] == ["POST", "PATCH", "PATCH"]
    assert requests[-1].url.path.endswith("/events/feishu-event")
    assert "视频验收" in json.loads(requests[-1].content)["summary"]


def test_start_replied_to_text_prompts_for_a_pdf_without_creating_a_twin(webhooks):
    client, settings, deliveries, downloads, _ = webhooks
    settings.feishu_document_agent = True
    settings.messages["om_conversation"] = {
        "message_id": "om_conversation",
        "chat_id": CHAT,
        "msg_type": "text",
        "sender": {"id": ACTOR},
        "body": {"content": json.dumps({"text": "Hello"})},
    }
    event = _message("start_in_thread", {"text": "/start"})
    event["event"]["message"]["parent_id"] = "om_conversation"
    client.post(f"{ROOT}/events", json=event)
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert deliveries[-1]["msg_type"] == "text"
    assert json.loads(deliveries[-1]["content"]) == {"text": "请在此消息的讨论中上传买方询盘 PDF。"}
    assert downloads == []


def approve_intake_card(client, deliveries, card):
    if "询盘待审核" not in card["content"]:
        return card
    content = json.loads(card["content"])
    action = next(
        behavior["value"]
        for element in content["body"]["elements"]
        for behavior in element.get("behaviors", [])
        if behavior.get("type") == "callback"
    )
    event = {
        "schema": "2.0",
        "header": {"event_id": "approved-" + card["uuid"], "event_type": "card.action.trigger",
                   "app_id": APP, "tenant_key": TENANT, "token": TOKEN},
        "event": {"host": "im_message", "operator": {"open_id": ACTOR, "tenant_key": TENANT},
                  "context": {"open_chat_id": CHAT, "open_message_id": "om_" + card["uuid"]},
                  "action": {"value": action}},
    }
    assert client.post(f"{ROOT}/cards", json=event).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    return deliveries[-1]


def test_standalone_pdf_conversation_and_flagged_contact_rejection(webhooks):
    from app.services.documents import parse_enquiry_pdf

    client, settings, deliveries, _, sessions = webhooks
    settings.feishu_document_agent = True
    settings.feishu_due_diligence = True
    settings.zhihu_access_secret = SecretStr("stub-secret")

    def upload(key, data, purpose, enquiry=None):
        passage = parse_enquiry_pdf(data).passage
        settings.document_purposes[passage] = purpose
        if enquiry is not None:
            settings.document_results[passage] = enquiry
        settings.files[f"/open-apis/im/v1/messages/om_{key}/resources/file_auto"] = data
        event = _message(key, {"file_key": "file_auto", "file_name": f"{key}.pdf"}, message_type="file")
        assert client.post(f"{ROOT}/events", json=event).status_code == 200
        assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
        return deliveries[-1]

    hello = _message("plain_hello", {"text": "hello"})
    assert client.post(f"{ROOT}/events", json=hello).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert "有什么我可以帮你的吗？" in deliveries[-1]["content"]
    unclear = upload(
        "unrelated_memo", _text_pdf(["Notes on library shelf labels."]),
        {"document_type": "other", "purpose_quote": None},
    )
    assert "你想让我帮你看什么？" in unclear["content"]
    assert [request["scenario"] for request in settings.analysis_requests
            if request.get("purpose") == "intake_conversation"] == ["greeting", "other"]

    for index, heading in enumerate(("Factory test report", "Import clearance confirmation")):
        unrelated = upload(
            f"standalone_evidence_{index}",
            _text_pdf([heading, "Project RFQ-789. Buyer requires 100 psi. Measured pressure was 80 psi."]),
            {"document_type": "evidence", "purpose_quote": heading},
        )
        assert "收到资料 PDF" in unrelated["content"]
        assert "对应哪笔商机" in unrelated["content"]
    ambiguous = upload(
        "unverified_rfq", _text_pdf(["Reference: RFQ-789. Observations for archival use."]),
        {"document_type": "enquiry", "purpose_quote": "Please send us a quote"},
    )
    assert "你想让我帮你看什么？" in ambiguous["content"]
    assert not any(request.get("kind") == "enquiry" for request in settings.analysis_requests)
    question = _message("ask_about_report", {"text": "这个测了多少？"})
    question["event"]["message"]["parent_id"] = "om_" + unrelated["uuid"]
    assert client.post(f"{ROOT}/events", json=question).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert "80 psi" in deliveries[-1]["content"]
    with sessions() as db:
        assert db.scalar(select(Deal).where(Deal.id != SYNTHETIC_DEAL_ID)) is None

    market = "Buyer: Alden Industrial Buyers. Destination: Germany."
    contact = "Buyer procurement contact: Lin Example."
    criterion = "HL-F160 must deliver water flow of at least 250 gpm at 100 psi."
    settings.screening_results["Person"] = [{
        "id": "test-sanction-record",
        "caption": "Lin Example",
        "score": 0.98,
        "match": True,
        "datasets": ["test_sanctions"],
        "properties": {"topics": ["sanction.counter", "role.pep", "role.pol"]},
    }]
    settings.risk_articles["Lin Example"] = {
        "Title": "Lin Example sworn in as minister",
        "Url": "https://example.test/political-office",
    }
    request = "Please quote one HL-F160 pump assembly."
    enquiry = _text_pdf(["Request for quotation", market, contact, request, criterion])
    card = upload("flagged_rfq", enquiry, {
        "document_type": "enquiry", "purpose_quote": request,
    }, {
        "document_type": "enquiry",
        "enquiry": {
            "buyer": "Alden Industrial Buyers", "country": "Germany", "market_quote": market,
            "buyer_contact": "Lin Example", "buyer_contact_quote": contact,
            "criterion": {
                "model": "HL-F160", "metric": "water flow", "value": 250, "unit": "gpm",
                "conditions": ["100 psi"], "quote": criterion,
            },
        },
    })
    assert "询盘待审核" in card["content"]
    with sessions() as db:
        assert db.scalar(select(Deal).where(Deal.id != SYNTHETIC_DEAL_ID)) is None
    card = approve_intake_card(client, deliveries, card)
    assert "暂停报价" in card["content"] and "Lin Example" in card["content"]
    assert "反制裁名单、政治公众人物 PEP" in card["content"]
    assert "知乎负面新闻 · 买方企业 ✅" in card["content"]
    assert "知乎负面新闻 · 买方联系人 · 政治关联线索 ⚠️" in card["content"]
    for subject in ("Alden Industrial Buyers", "Lin Example"):
        queries = [query for query in settings.risk_queries if subject in query]
        assert len(queries) == 2
        assert any("criminal conviction" in query for query in queries)
        assert any("politically exposed" in query for query in queries)
    assert {"schema": "Person", "properties": {"name": ["Lin Example"]}} in settings.screening_subjects
    with sessions() as db:
        job = db.scalar(select(FeishuInbox).where(FeishuInbox.operation == "create_enquiry"))
        deal_id = job.parameters["deal_id"]
    detail = client.get(f"/api/v1/deals/{deal_id}").json()
    findings = {item["check_key"]: item for item in detail["findings"] if item["is_current"]}
    assert "政治关联线索" in findings["people_adverse_news"]["explanation"]
    for key in ("counterparty_person_screening", "adverse_news", "people_adverse_news"):
        evidence_id = findings[key]["provider_response_evidence_id"]
        raw = client.get(f"/api/v1/deals/{deal_id}/evidence/{evidence_id}").json()
        assert raw["locator"] == "provider_api_response"
        response = json.loads(raw["quote"])
        if key == "counterparty_person_screening":
            assert response["responses"]["subject"]["results"][0]["caption"] == "Lin Example"
        else:
            assert len(response) == 2 and response[0]["response"]["Code"] == 0
    endpoint = f"/api/v1/deals/{deal_id}/delivery"
    state = client.get(endpoint).json()
    assert state["screening_hold"]
    body = {"base_revision": state["revision"]}
    assert client.post(endpoint + "/decision", json={**body, "decision": "approve_quote"}).status_code == 409
    assert client.post(endpoint + "/decision", json={**body, "decision": "reject_deal"}).status_code == 422
    rejected = client.post(endpoint + "/decision", json={
        **body, "decision": "reject_deal", "reason": "名单候选身份无法排除",
    })
    assert rejected.status_code == 200
    assert rejected.json()["phase"] == "rejected"
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert "商机已拒绝" in deliveries[-1]["content"] and "名单候选身份无法排除" in deliveries[-1]["content"]
    assert client.post(endpoint + "/decision", json={
        "base_revision": rejected.json()["revision"], "decision": "confirm_buyer",
    }).status_code == 409


@pytest.mark.parametrize("phrase", ["周三11点", "周三十一点", "Wednesday at 11 am", "周三 11:00"])
def test_spoken_reschedule_matches_local_weekday_and_time(phrase):
    from datetime import datetime, timedelta
    from app.integrations.feishu_delivery import _reschedule_matches
    from app.services.delivery import TestSlot

    target = datetime.fromisoformat("2026-11-25T11:00:00+08:00")
    times = [target - timedelta(hours=2), target, target + timedelta(days=7)]
    slots = [TestSlot(label=str(i), start=start, end=start + timedelta(hours=1))
             for i, start in enumerate(times)]
    assert _reschedule_matches(phrase, slots) == slots[1:]
    assert _reschedule_matches("2026年11月25日 上午十一点", slots) == [slots[1]]
    assert _reschedule_matches("周三下午11点", slots) == []


def test_short_reschedule_asks_only_when_multiple_eligible_windows_match():
    from datetime import datetime, timedelta
    from app.errors import APIError
    from app.integrations.feishu_delivery import UpdateInterpretation, _confirm_reschedule
    from app.services import delivery

    start = datetime.fromisoformat("2026-11-24T09:00:00+08:00")
    slots = [
        delivery.TestSlot(label=str(i), start=time, end=time + timedelta(hours=1))
        for i, time in enumerate([start, start + timedelta(days=1, hours=2),
                                 start + timedelta(days=8, hours=2)])
    ]
    freight = delivery.Freight(
        label="Air", cutoff=start + timedelta(days=9), departure=start + timedelta(days=9),
        arrival=start + timedelta(days=10),
    )
    assignments = [delivery.Assignment(slot=slot, test_end=slot.end, freight=freight,
                                       mode="onsite", lateness_seconds=0) for slot in slots]
    order = delivery.ScheduledOrder(
        deal_id=SYNTHETIC_DEAL_ID, title="Order", revision=1,
        record=delivery.DeliveryRecord(), assignment=assignments[0],
        recovery_windows=[delivery.RecoveryWindow(slot=item.slot, assignment=item)
                          for item in assignments[1:]],
    )
    snapshot = delivery.SharedSchedule(slots=slots, orders=[order])
    receipt = delivery.Receipt(actor=DEMO_USER_ID, at=start, text="改到周三11点")
    update = UpdateInterpretation(intent="reschedule", quote=receipt.text, slot_reference="different")
    with pytest.raises(APIError) as error:
        _confirm_reschedule(order, order, snapshot, update, receipt)
    assert error.value.code == "feishu_delivery_ambiguous_window"
    assert "11-25 11:00" in error.value.message and "12-02 11:00" in error.value.message
    assert order.record.reschedules == []
    order.recovery_windows[1].occupied_by = "Other order"
    _confirm_reschedule(order, order, snapshot, update, receipt)
    assert order.record.reschedules[-1].confirmed == slots[1]


def test_explicit_calendar_command_is_available_without_zhida():
    from types import SimpleNamespace
    from app.integrations.feishu_delivery import _interpret

    unavailable = SimpleNamespace(analysis_ready=lambda: False)
    assert _interpret(unavailable, "改到周三11点", None, None).intent == "reschedule"
    assert _interpret(unavailable, "改到周三11点可以吗？", None, None).intent == "unrelated"


def test_official_packing_rule_is_applied_verified_and_reused_without_search(webhooks):
    from app.db.models import ComplianceLibrary
    from app.integrations.compliance_library import SUPPLIER_EVIDENCE
    from app.services.documents import parse_enquiry_pdf
    from app.services.product_documents import ingest_product_document

    client, settings, deliveries, _, sessions = webhooks
    settings.feishu_document_agent = True
    settings.feishu_due_diligence = True
    settings.zhihu_access_secret = SecretStr("stub-secret")
    settings.packaging_lead = True
    data_path = Path(__file__).parents[1] / "app" / "data"
    authority = json.loads((data_path / "compliance-authority.json").read_text())[0]
    default_rule = {"title": "进口申报与 EORI"}
    with sessions.begin() as db:
        db.add(ComplianceLibrary(id="baseline:v1", kind="baseline", payload={
            "entries": {"DE:machinery": [default_rule]}, "reviewedOn": "2026-11-22",
        }))
        db.add(ComplianceLibrary(id="authority:packing", kind="authority", payload=authority))
        maker = "Hualan Fire Systems Demo Ltd."
        company_id, product_id = uuid.uuid4(), uuid.uuid4()
        db.add(Company(id=company_id, workspace_id=DEMO_WORKSPACE_ID, legal_name=maker,
                       jurisdiction="CN"))
        db.flush()
        db.add(Product(
            id=product_id, workspace_id=DEMO_WORKSPACE_ID, manufacturer_company_id=company_id,
            sku="HL-F160", name="Fire pump assembly", attributes_json={"feishu_simulation": True},
        ))
        db.flush()
        actor = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "test")
        for label, lines in (
            ("report", ["HL-F160 at 100 psi net pressure: measured water flow was 258 gpm."]),
            ("dossier", (Path(__file__).parents[1] / "demo" / "hl-f160-trade-dossier.txt")
             .read_text().splitlines()),
            ("declaration", [
                "SIMULATED CONFORMITY DECLARATION - DEMO ONLY",
                f"Manufacturer: {maker}", "Address: Example Works Road",
                "Product: Fire pump assembly", "Configuration: Complete fire pump assembly",
                "Model: HL-F160", "Serial number: HL-F160-001",
                "Legislation: Regulation (EU) 2023/1230", "Place and date: Ningbo, 2027-02-25",
                "Signed for: Demo signatory",
            ]),
        ):
            ingest_product_document(db, actor, product_id, label, f"{label}.pdf", _text_pdf(lines))

    market = "Buyer: Elbe Industrial Safety Test Buyers. Destination: Germany."
    criterion = "HL-F160 must deliver water flow of at least 250 gpm at 100 psi net pressure."
    request = "Please quote one complete fire pump assembly."
    baseline_path = "/api/v1/compliance/DE/machinery"

    def upload(label, data, parent=None):
        message_id = "om_" + label
        document = {"file_key": "file_compliance", "file_name": f"{label}.pdf"}
        settings.files[f"/open-apis/im/v1/messages/{message_id}/resources/file_compliance"] = data
        event = _message(label, document, message_type="file")
        if parent:
            event["event"]["message"]["parent_id"] = parent
        assert client.post(f"{ROOT}/events", json=event).status_code == 200
        assert client.post(f"{ROOT}/drain?limit=1", headers=DRAIN_AUTH).json()["delivered"] == 1
        return deliveries[-1]

    def intake(label):
        file = _text_pdf([
            "SIMULATED BUYER ENQUIRY", market, request,
            "Supplied configuration: complete, ready-to-operate fire pump assembly.",
            "The pricing scope includes the pump, electric drive, controller and base.",
            "Delivery basis: DAP Hamburg, Incoterms 2020",
            "Planned first placing on the EU market: 2027-03-01.",
            "Packing unit reference: TEST-CRATE-001", "Packing components: solid-wood crate",
            "Proposed import declarant: Example Customs GmbH", "Proposed EORI: DE1122334",
            criterion, f"Tracking reference: {label}",
        ])
        passage = parse_enquiry_pdf(file).passage
        settings.document_purposes[passage] = {"document_type": "enquiry", "purpose_quote": request}
        settings.document_results[passage] = {"enquiry": {
            "buyer": "Elbe Industrial Safety Test Buyers", "country": "Germany",
            "market_quote": market, "request_quote": request,
            "criterion": {"model": "HL-F160", "metric": "water flow", "value": 250,
                          "unit": "gpm", "conditions": ["100 psi net pressure"], "quote": criterion},
        }}
        card = approve_intake_card(client, deliveries, upload(label, file))
        assert "商机已创建" in card["content"]
        with sessions() as db:
            row = db.scalar(select(FeishuInbox).where(FeishuInbox.operation == "create_enquiry")
                            .order_by(FeishuInbox.id.desc()).limit(1))
            return row.parameters["deal_id"], "om_" + card["uuid"]

    assert client.get(baseline_path).json()["entries"] == [default_rule]
    deal, thread = intake("packing_demo")
    _accept_buyer_proposals(sessions, deal)
    path = f"/api/v1/deals/{deal}"
    before = client.get(path).json()
    current = {row["check_key"]: row for row in before["findings"] if row["is_current"]}
    assert current["enquiry_performance"]["status"] == "met"
    assert current["market_import_clearance"]["status"] == "unresolved"
    assert "登记库已核对" in current["market_import_clearance"]["explanation"]
    packing = next(row for row in current.values() if row["kind"] == SUPPLIER_EVIDENCE)
    assert packing["status"] == "unresolved" and not packing["zhihu_discovery_evidence_id"]
    assert client.get(baseline_path).json()["entries"] == [default_rule]
    assert client.get(f"{path}/delivery").json()["packet"]["compliance_discoveries"] == []
    assert not settings.packaging_queries

    def proof(label, mark, crate="TEST-CRATE-001"):
        return upload(label, _text_pdf([
            "SIMULATED PACKING INSPECTION", f"Packing unit reference: {crate}",
            f"Packing mark: {mark}",
        ]), thread)["content"]

    assert "未显示可读" in proof("wrong_crate_mark", "Unreadable")
    assert "编号" in proof("wrong_crate_unit", "IPPC XX-DEMO1 HT", "WRONG-CRATE")
    unclear = upload("packing_review", _text_pdf([
        "Warehouse inspection record", "Crate ID: TEST-CRATE-001",
        "IPPC mark status: Insufficient image quality",
    ]), thread)
    assert "待人工复核" in unclear["content"]
    detail = client.get(path).json()
    pending = next(doc for doc in detail["documents"] if doc["filename"] == "packing_review.pdf")
    assert pending["review_state"] == "pending"
    review_url = f"{path}/documents/{pending['id']}/review"
    assert client.post(review_url, json={"base_revision": detail["revision"], "decision": "reject"}).status_code == 200
    assert client.post(f"{ROOT}/drain?limit=1", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert "包装资料复核未通过" in deliveries[-1]["content"]
    assert "包装合规资料已核对" in upload("warehouse_record", _text_pdf([
        "Warehouse release inspection", "Crate ID: TEST-CRATE-001",
        "Observed IPPC stamp: CN-QA001 HT",
    ]), thread)["content"]
    confirmation = _text_pdf([
        "Buyer: Elbe Industrial Safety Test Buyers", "Import declarant: Example Customs GmbH",
        "EORI: DE1122334", "Shipment reference: TEST-CRATE-001",
    ])
    ready = upload("confirmed_declarant", confirmation, thread)["content"]
    assert "进口清关资料已核对" in ready
    assert "知乎负面新闻 · 买方企业" in ready
    approval = _accept_pending_news(client, deal)
    # The packing proof and importer registry have cleared. The intentionally partial
    # catalogue and unclassified product still need a shipment-scope decision.
    assert approval["blockers"] == ["确认合规适用范围"], approval

    settings.packaging_lead = False
    repeated, repeat_thread = intake("known_packing_demo")
    assert not settings.packaging_queries
    again = client.get(f"/api/v1/deals/{repeated}").json()
    assert any(row["kind"] == SUPPLIER_EVIDENCE and not row["zhihu_discovery_evidence_id"]
               and "已引用合规库规则" in row["explanation"] for row in again["findings"])
    # The report refers to the mark without recording the actual codes.
    upload("manual_packing_review", _text_pdf([
        "Inspection notes", "Kistennummer: TEST-CRATE-001",
        "Photograph shows the IPPC mark, see attached inspection photo",
    ]), repeat_thread)
    repeat_path = f"/api/v1/deals/{repeated}"
    detail = client.get(repeat_path).json()
    pending = next(doc for doc in detail["documents"] if doc["filename"] == "manual_packing_review.pdf")
    assert pending["review_state"] == "pending"
    assert client.post(f"{repeat_path}/documents/{pending['id']}/review", json={
        "base_revision": detail["revision"], "decision": "accept",
    }).status_code == 200
    assert client.post(f"{ROOT}/drain?limit=1", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert "包装资料复核通过" in deliveries[-1]["content"]
    verified = client.get(repeat_path).json()
    assert any(row["kind"] == SUPPLIER_EVIDENCE and row["is_current"] and row["status"] == "met"
               for row in verified["findings"])

    foreign_workspace = uuid.uuid4()
    with sessions.begin() as db:
        db.add(Workspace(id=foreign_workspace, name="Independent exporter"))
        db.flush()
        db.add(ComplianceLibrary(id="foreign-discovery", kind="learned",
                                workspace_id=foreign_workspace, payload={"key": "other"}))

    reset = client.post("/api/v1/workspace/deals/reset", json={"confirmation": "清空商机"})
    assert reset.status_code == 200, reset.json()
    assert client.get(baseline_path).json()["entries"] == [default_rule]
    with sessions() as db:
        assert db.get(ComplianceLibrary, "authority:packing") is not None
        [foreign] = db.scalars(select(ComplianceLibrary).where(ComplianceLibrary.kind == "learned")).all()
        assert foreign.workspace_id == foreign_workspace
    settings.packaging_lead = True
    rediscovered, _ = intake("rediscovered_packing_demo")
    assert client.get(baseline_path).json()["entries"] == [default_rule]
    suggestions = client.get(f"/api/v1/deals/{rediscovered}/delivery").json()["packet"]["compliance_discoveries"]
    assert not suggestions and not settings.packaging_queries


def test_feishu_workspace_questions_retrieve_visible_deals_and_product_documents(webhooks):
    from datetime import UTC, datetime

    from app.db.models import Opportunity
    from app.services.product_documents import ingest_product_document

    client, settings, deliveries, _, sessions = webhooks
    settings.zhihu_access_secret = SecretStr("stub-secret")
    second = uuid.uuid4()
    local_product = uuid.uuid4()
    with sessions.begin() as db:
        original = db.get(Deal, SYNTHETIC_DEAL_ID)
        original.title = "North Pier equipment"
        db.add(Requirement(
            id=uuid.uuid4(), workspace_id=DEMO_WORKSPACE_ID, deal_id=original.id,
            type="technical", label="Water flow ≥ 212 gpm", applicability="applicable",
            rule_type="performance", rule_inputs_json={"conditions": ["97 psi net pressure"]},
            review_status="proposed",
        ))
        db.get(Opportunity, original.opportunity_id).deadline_at = datetime(2026, 12, 22, 8, tzinfo=UTC)
        other = Opportunity(
            id=uuid.uuid4(), workspace_id=DEMO_WORKSPACE_ID, source_system="test",
            external_id="second-port", title="South Dock equipment",
            buyer_label="South Dock", market="Germany", status="open",
            deadline_at=datetime(2026, 12, 20, 8, tzinfo=UTC),
        )
        db.add(other)
        db.flush()
        db.add(Deal(
            id=second, workspace_id=DEMO_WORKSPACE_ID, opportunity_id=other.id,
            manufacturer_company_id=original.manufacturer_company_id,
            title="South Dock equipment", created_by=DEMO_USER_ID,
        ))
        outside = Workspace(id=uuid.uuid4(), name="A different workspace")
        db.add(outside)
        db.flush()
        outside_company = Company(
            id=uuid.uuid4(), workspace_id=outside.id, legal_name="Outside Yard Ltd.",
        )
        db.add(outside_company)
        db.flush()
        db.add(Deal(
            id=uuid.uuid4(), workspace_id=outside.id, title="Outside Yard private deal",
            manufacturer_company_id=outside_company.id, created_by=DEMO_USER_ID,
        ))
        db.add(Product(
            id=local_product, workspace_id=DEMO_WORKSPACE_ID,
            manufacturer_company_id=original.manufacturer_company_id,
            sku="OX-728", name="Portable blower",
        ))
        thread_product = uuid.uuid4()
        db.add(Product(
            id=thread_product, workspace_id=DEMO_WORKSPACE_ID,
            manufacturer_company_id=original.manufacturer_company_id,
            sku="OX-32", name="Bench fan",
        ))
        db.flush()
        original.product_id = thread_product
        ingest_product_document(
            db, Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "test"),
            local_product, "test-record", "blower-bench-28-kPa.pdf",
            _text_pdf(["The OX-728 delivered a measured static pressure of 28 kPa."]),
        )
        ingest_product_document(
            db, Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "test"),
            local_product, "installation", "blower-installation.pdf",
            _text_pdf(["Installation and electrical wiring instructions for the OX-728 blower."]),
        )

    assert client.post(f"{ROOT}/events", json=_message("workspace_anchor")).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    thread = "om_" + deliveries[-1]["uuid"]

    def ask(event, question, plan, *, in_thread=False):
        settings.workspace_plans[question] = plan
        message = _message(event, {"text": "@_user_1 " + question})
        message["event"]["message"]["mentions"] = [{"key": "@_user_1", "name": "商机分身"}]
        if in_thread:
            message = _message(event, {"text": question})
            message["event"]["message"]["root_id"] = thread
        assert client.post(f"{ROOT}/events", json=message).status_code == 200
        assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
        return settings.analysis_requests[-1]

    plan = {"sources": ["deals"], "terms": ["quotation readiness"], "portfolio": True,
            "date_order": "deadline", "public_topic": None}
    request = ask("workspace_deals", "Which jobs should the team deal with first?", plan, in_thread=True)
    assert {s["title"] for s in request["sources"]} >= {
        "North Pier equipment", "South Dock equipment",
    }
    assert not any("Outside Yard" in s["excerpt"] for s in request["sources"])
    assert f"/twins/{second}" in deliveries[-1]["content"] or (
        f"/twins/{SYNTHETIC_DEAL_ID}" in deliveries[-1]["content"]
    )
    request = ask("workspace_pressure", "At what pressure must North Pier reach the target flow?", {
        **plan, "terms": ["North Pier"], "portfolio": False,
    })
    (source,) = request["sources"]
    assert "Water flow ≥ 212 gpm (97 psi net pressure) [pending review]" in source["excerpt"]
    request = ask(
        "workspace_requirement_misrouted",
        "请说明 North Pier 询盘中的最低流量和对应测试压力，只用一句话。",
        {**plan, "terms": ["North Pier"], "portfolio": False,
         "current_fact": "inspection", "date_order": "schedule"},
        in_thread=True,
    )
    (source,) = request["sources"]
    assert "Water flow ≥ 212 gpm (97 psi net pressure) [pending review]" in source["excerpt"]
    assert "暂无验收排程" not in deliveries[-1]["content"]
    ask("workspace_urgency", "Which deal is most urgent and why?", {
        **plan, "priority": True,
    }, in_thread=True)
    assert "South Dock equipment" in deliveries[-1]["content"]
    assert "2026-12-20" in deliveries[-1]["content"]
    assert f"/twins/{second}" in deliveries[-1]["content"]
    assert "North Pier equipment" not in deliveries[-1]["content"]
    ask("workspace_priority_reason", "为什么先做这单？", None, in_thread=True)
    assert "South Dock equipment" in deliveries[-1]["content"]
    assert "2026-12-20" in deliveries[-1]["content"]
    ask("workspace_followup", "那还差啥？", None, in_thread=True)
    assert f"/twins/{second}" in deliveries[-1]["content"]
    with sessions.begin() as db:
        opportunity = db.get(Opportunity, db.get(Deal, second).opportunity_id)
        opportunity.deadline_at = datetime(2026, 12, 22, 8, tzinfo=UTC)
    ask("workspace_priority_tie", "哪笔最急？", {**plan, "priority": True}, in_thread=True)
    ask("workspace_ambiguous_followup", "那还缺什么？", None, in_thread=True)
    assert "你问的是哪一笔" in deliveries[-1]["content"]
    assert f"/twins/{second}" in deliveries[-1]["content"]
    assert f"/twins/{SYNTHETIC_DEAL_ID}" in deliveries[-1]["content"]
    ask("workspace_summary", "这单帮我总结一下", None, in_thread=True)
    assert "North Pier equipment" in deliveries[-1]["content"]
    ask("workspace_summary_and_missing", "给我一个简短摘要，现在还缺什么？", {
        **plan, "portfolio": False, "current_fact": "missing", "refers_to_thread": True,
    }, in_thread=True)
    combined = deliveries[-1]["content"]
    assert "North Pier equipment" in combined
    assert "报价前还需处理" in combined or "没有待补的报价核验项" in combined
    ask("workspace_deadline_and_quote", "这笔报价最迟什么时候交？现在能报价了吗？", {
        **plan, "portfolio": False, "current_fact": "quote_overview",
    }, in_thread=True)
    assert "2026-12-22" in deliveries[-1]["content"]
    assert "报价审批" in deliveries[-1]["content"]
    narrowed = ask("workspace_market", "Only show jobs for Germany", {
        **plan, "deal_subjects": ["Germany"],
    })
    assert "South Dock equipment" in {source["title"] for source in narrowed["sources"]}
    assert "North Pier equipment" not in {source["title"] for source in narrowed["sources"]}
    request = ask("workspace_docs", "Do we have any bench measurements for OX-728?", {
        **plan, "sources": ["knowledge"], "terms": ["OX-728"], "portfolio": False,
    })
    assert any("28 kPa" in s["excerpt"] for s in request["sources"])
    assert f"/knowledge/products/{local_product}/documents/" in deliveries[-1]["content"]
    file_plan = {
        **plan, "sources": ["knowledge"], "terms": ["OX-728"], "portfolio": False,
        "document_focus": True, "file_lookup": "one",
    }
    for label, question, matches, expected in (
        ("link", "OX-728 那份 28 kPa 实测 PDF 有链接吗？", ["blower-bench-28-kPa.pdf"], "找到这份文件"),
        ("casual", "发下 OX-728 接线那份呗", ["blower-installation.pdf"], "找到这份文件"),
        ("english", "Could you pull up the OX-728 bench report?", ["blower-bench-28-kPa.pdf"], "Found"),
        ("ambiguous", "OX-728 的资料发一下", ["blower-bench-28-kPa.pdf", "blower-installation.pdf"], "哪一份"),
        ("missing", "发下 OX-728 的防爆证书", [], "没找到"),
    ):
        settings.workspace_document_matches[question] = matches
        ask("file_" + label, question, {**file_plan, "refers_to_thread": True}, in_thread=True)
        content = deliveries[-1]["content"]
        assert expected in content
        for name in ("blower-bench-28-kPa.pdf", "blower-installation.pdf"):
            # A button references an actual PDF served for this workspace.
            if name in matches:
                assert name in content
            else:
                assert name not in content
        if matches:
            card = json.loads(content)
            urls = [
                behavior["default_url"]
                for element in card["body"]["elements"]
                for behavior in element.get("behaviors", [])
            ]
            assert len(urls) == len(matches)
            for url in urls:
                response = client.get(url.removeprefix("https://demo.example.test"))
                assert response.status_code == 200
                assert response.content.startswith(b"%PDF-")
                assert response.headers["Content-Disposition"].startswith("inline;")
                assert any(name in response.headers["Content-Disposition"] for name in matches)
    failed_plan = "能给我 OX-728 的实测 PDF 链接吗？"
    settings.workspace_document_matches[failed_plan] = ["blower-bench-28-kPa.pdf"]
    ask("file_router_failure", failed_plan, None, in_thread=True)
    assert "blower-bench-28-kPa.pdf" in deliveries[-1]["content"]
    rate_limited = "OX-728 28 kPa 的报告发给我"
    settings.workspace_document_matches[rate_limited] = None
    ask("file_rate_limited", rate_limited, file_plan)
    assert "blower-bench-28-kPa.pdf" in deliveries[-1]["content"]
    assert "blower-installation.pdf" not in deliveries[-1]["content"]
    with sessions() as db:
        assert db.get(Deal, second).revision == 1
        assert db.scalar(select(FeishuSelection)).deal_id == SYNTHETIC_DEAL_ID

def test_feishu_workspace_pdf_upload_lookup_and_private_fallback(webhooks):
    from datetime import UTC, timedelta

    client, settings, deliveries, _, sessions = webhooks
    settings.zhihu_access_secret = SecretStr("stub-secret")
    settings.zhihu_knowledge_base_id = "123"
    settings.zhihu_knowledge_base_workspace_id = DEMO_WORKSPACE_ID
    product_id = uuid.uuid4()
    with sessions.begin() as db:
        owner = db.get(Deal, SYNTHETIC_DEAL_ID)
        db.add(Product(
            id=product_id, workspace_id=DEMO_WORKSPACE_ID,
            manufacturer_company_id=owner.manufacturer_company_id,
            sku="BX-66", name="Fixture blower",
        ))
    filename = "fixture-blower-validation.pdf"
    passage = "Witnessed endurance run: 47 minutes. Rated pressure was 90 kPa."
    path = f"/api/v1/knowledge/products/{product_id}/documents"
    stored = client.put(f"{path}/validation", files={
        "file": (filename, _text_pdf([passage]), "application/pdf"),
    })
    assert stored.status_code == 200
    document_id = stored.json()["id"]
    plan = {
        "sources": ["knowledge"], "document_focus": True, "file_lookup": "one",
        "portfolio": False, "date_order": "updated",
    }

    def ask(event, question, terms):
        settings.workspace_plans[question] = {**plan, "terms": terms}
        settings.workspace_document_matches[question] = [filename]
        message = _message(event, {"text": "@_user_1 " + question})
        message["event"]["message"]["mentions"] = [{"key": "@_user_1", "name": "商机分身"}]
        assert client.post(f"{ROOT}/events", json=message).status_code == 200
        assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
        return deliveries[-1]["content"]

    direct = ask("direct_pdf", "BX-66 的验证报告发我一下", ["BX-66"])
    assert filename in direct and not settings.workspace_private_queries
    source_name = "supplier-baseline-100-kPa.pdf"
    assert client.put(f"{path}/flow-result", files={
        "file": (source_name, _text_pdf([
            "Factory performance test record  |  SIMULATION SPECIMEN",
            "BX-66 at 100 kPa: measured water flow was 258 gpm.",
        ]), "application/pdf"),
    }).status_code == 200
    exact_question = "BX-66 那份 100 kPa 实测报告能发我 PDF 链接吗？"
    settings.workspace_plans[exact_question] = {
        **plan, "terms": ["BX-66", "100 kPa"], "evidence_conditions": ["100 kPa 实测报告"],
    }
    settings.workspace_document_matches[exact_question] = []
    exact = _message("exact_catalog_report", {"text": "@_user_1 " + exact_question})
    exact["event"]["message"]["mentions"] = [{"key": "@_user_1", "name": "商机分身"}]
    assert client.post(f"{ROOT}/events", json=exact).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert source_name in deliveries[-1]["content"]
    wrong_model = "BX-661 有没有 100 kPa 实测报告？发我 PDF。"
    settings.workspace_plans[wrong_model] = {**plan, "terms": ["100 kPa"]}
    settings.workspace_document_matches[wrong_model] = None
    wrong = _message("wrong_catalog_model", {"text": "@_user_1 " + wrong_model})
    wrong["event"]["message"]["mentions"] = [{"key": "@_user_1", "name": "商机分身"}]
    assert client.post(f"{ROOT}/events", json=wrong).status_code == 200
    before_retry = utc_now()
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["retrying"] == 1
    with sessions.begin() as db:
        job = db.scalar(select(FeishuInbox).where(
            FeishuInbox.parameters["message_id"].as_string() == "om_wrong_catalog_model",
        ))
        assert job.attempts == 1
        assert job.available_at.replace(tzinfo=UTC) >= before_retry + timedelta(seconds=10)
        job.available_at = utc_now() - timedelta(seconds=1)
    settings.workspace_document_matches[wrong_model] = []
    zhihu_providers._zhihu_cooldowns.clear()
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert source_name not in deliveries[-1]["content"]
    wrong_pressure = ask("wrong_pressure", "发我 BX-66 那份 140 kPa 的测试报告", [])
    assert "没找到" in wrong_pressure and filename not in wrong_pressure
    settings.workspace_private_queries.clear()
    question = "之前跑了多久的记录发我一下"
    settings.workspace_private_matches[question] = [{
        "KnowledgeBaseID": "123", "DocName": filename, "Content": [passage],
    }]
    recovered = ask("fallback_pdf", question, ["连续运行时长"])
    assert filename in recovered
    assert settings.workspace_private_queries[0]["KnowledgeBaseIDs"] == ["123"]
    assert f"{path}/{document_id}/file?preview=true#page=1" in recovered
    assert client.get(f"{path}/{document_id}/file?preview=true").content.startswith(b"%PDF-")

    replaced = client.put(f"{path}/validation", files={
        "file": (filename, _text_pdf(["Witnessed endurance run: 63 minutes."]), "application/pdf"),
    })
    assert replaced.status_code == 200
    stale = ask("old_pdf", question, ["连续运行时长"])
    assert "没找到" in stale and filename not in stale


@pytest.mark.parametrize(("stage", "recovers"), [
    ("workspace_query", True),
    ("synthesis", True),
    ("synthesis", False),
])
def test_feishu_retries_a_throttled_workspace_fact_question(webhooks, stage, recovers):
    from datetime import UTC, timedelta

    from app.integrations.feishu import MAX_ATTEMPTS

    client, settings, deliveries, _, sessions = webhooks
    settings.zhihu_access_secret = SecretStr("stub-secret")
    question = "OX-728 的实测静压是多少？"
    settings.workspace_plans[question] = {
        "sources": ["knowledge"], "terms": ["OX-728", "static pressure"],
        "document_focus": True, "portfolio": False, "date_order": "updated",
    }
    settings.workspace_answer_throttle = (stage, question)
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        product_id = uuid.uuid4()
        db.add(Product(
            id=product_id, workspace_id=DEMO_WORKSPACE_ID,
            manufacturer_company_id=deal.manufacturer_company_id,
            sku="OX-728", name="Fixture blower",
        ))
    path = f"/api/v1/knowledge/products/{product_id}/documents"
    assert client.put(f"{path}/pressure", files={
        "file": ("pressure.pdf", _text_pdf(["Measured static pressure: 28 kPa."]), "application/pdf"),
    }).status_code == 200
    message = _message("throttled_workspace", {"text": "@_user_1 " + question})
    message["event"]["message"]["mentions"] = [{"key": "@_user_1", "name": "商机分身"}]
    assert client.post(f"{ROOT}/events", json=message).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json() == {
        "delivered": 0, "retrying": 1, "failed": 0,
    }
    assert not deliveries
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    listing = _message("list_during_workspace_throttle", {"text": "商机列表"})
    assert client.post(f"{ROOT}/events", json=listing).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert len(deliveries) == 1 and "商机列表" in deliveries.pop()["content"]
    with sessions.begin() as db:
        job = db.scalar(select(FeishuInbox).where(FeishuInbox.operation == "conversation"))
        assert job.attempts == 1 and job.finished_at is None
        assert job.available_at.replace(tzinfo=UTC) >= utc_now() + timedelta(seconds=40)
        job.available_at = utc_now() - timedelta(seconds=1)
        if not recovers:
            job.attempts = MAX_ATTEMPTS - 1
    if recovers:
        settings.workspace_answer_throttle = None
    zhihu_providers._zhihu_cooldowns.clear()
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert len(deliveries) == 1
    assert deliveries[0]["reply_in_thread"] is True
    if recovers:
        assert "pressure.pdf" in deliveries[0]["content"]
        assert any(
            "28 kPa" in item["excerpt"] for item in settings.analysis_requests[-1]["sources"]
        )
    else:
        assert "暂时繁忙" in deliveries[0]["content"]
        assert "pressure.pdf" not in deliveries[0]["content"]
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    assert len(deliveries) == 1


def test_feishu_workspace_public_search_uses_only_a_neutral_topic(webhooks):
    client, settings, deliveries, _, sessions = webhooks
    settings.zhihu_access_secret = SecretStr("stub-secret")
    with sessions.begin() as db:
        deal = db.get(Deal, SYNTHETIC_DEAL_ID)
        db.get(Company, deal.manufacturer_company_id).legal_name = "Northwind Internal"

    def ask(event, question, topic):
        settings.workspace_plans[question] = {
            "sources": [], "terms": [], "portfolio": False, "date_order": "updated",
            "public_topic": topic,
        }
        message = _message(event, {"text": "@_user_1 " + question})
        message["event"]["message"]["mentions"] = [{"key": "@_user_1", "name": "商机分身"}]
        assert client.post(f"{ROOT}/events", json=message).status_code == 200
        assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1

    neutral = "industrial inspection buyer attendance video options"
    settings.workspace_research[neutral] = [{
        "Title": "Factory inspection alternatives",
        "Url": "https://zhuanlan.zhihu.com/p/51009",
        "ContentText": "Remote observation needs documented consent and adequate live coverage.",
    }]
    ask("safe_research", "What could Northwind Internal try if its buyer cannot attend?", neutral)
    assert settings.workspace_research_queries == [neutral]
    assert "https://zhuanlan.zhihu.com/p/51009" in deliveries[-1]["content"]
    ask("private_research", "Look up our Northwind Internal deal",
        "Northwind Internal inspection options")
    assert settings.workspace_research_queries == [neutral]
    assert "资料不足" in deliveries[-1]["content"]

def test_web_deal_can_link_later_without_exporting_private_chat(webhooks):
    from app.db.conversations import ConversationMessage

    client, settings, deliveries, _, sessions = webhooks
    deal_id = str(SYNTHETIC_DEAL_ID)
    settings.feishu_document_agent = True
    assert client.put("/api/v1/chat/feishu", json={"connected": False}).status_code == 200
    web = client.post("/api/v1/chat/conversations", json={"deal_id": deal_id}).json()
    personal = client.post("/api/v1/chat/conversations/new-home").json()
    assert client.post(f"/api/v1/chat/feishu/deals/{deal_id}", json={}).status_code == 409
    assert client.put("/api/v1/chat/feishu", json={"connected": True}).status_code == 409
    with sessions.begin() as db:
        workspace = db.get(Workspace, settings.feishu_workspace_id)
        workspace.setup = {**workspace.setup, "feishu_connection_enabled": True}
        db.add_all([
            ConversationMessage(
                conversation_id=uuid.UUID(web["id"]), request_key="older-deal-reply",
                role="assistant", channel="web", content="Earlier answer in the deal.",
            ),
            ConversationMessage(
                conversation_id=uuid.UUID(personal["id"]), request_key="private-reply",
                role="assistant", channel="web", content="Private answer outside the deal.",
            ),
        ])
    assert deliveries == []
    for _ in range(2):
        queued = client.post(f"/api/v1/chat/feishu/deals/{deal_id}", json={})
        assert queued.status_code == 202
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).status_code == 200
    assert len(deliveries) == 2
    assert client.get(f"/api/v1/chat/feishu/deals/{deal_id}").json()["linked"]
    items = client.get(f"/api/v1/chat/conversations/{web['id']}").json()["items"]
    assert [item["channel"] for item in items] == ["web", "feishu"]
    sections = items[-1]["details"]["sections"]
    assert [section["label"] for section in sections][:2] == ["已核对", "待处理"]
    assert "**" not in items[-1]["content"]
    card_elements = json.loads(deliveries[0]["content"])["body"]["elements"]
    card_text = [element["text"]["content"] for element in card_elements if element["tag"] == "div"]
    assert all(section["text"] in card_text for section in sections)
    parent = "om_" + deliveries[0]["uuid"]
    assert deliveries[1]["reply_to"] == parent
    assert json.loads(deliveries[1]["content"])["text"] == "Earlier answer in the deal."
    event = _message("linked-question", {"text": "/summary 请看这个商机"})
    event["event"]["message"]["root_id"] = parent
    event["event"]["message"]["parent_id"] = parent
    assert client.post(f"{ROOT}/events", json=event).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).status_code == 200
    feed = client.get(f"/api/v1/chat/conversations/{web['id']}").json()
    assert [(item["role"], item["channel"]) for item in feed["items"][-2:]] == [
        ("user", "feishu"), ("assistant", "feishu"),
    ]
    assert feed["items"][-2]["content"] == "请看这个商机"
    with sessions.begin() as db:
        links = db.scalars(select(FeishuInbox).where(FeishuInbox.operation == "link_conversation")).all()
        assert len(links) == 1 and links[0].parameters["deal_id"] == deal_id
        answer = ConversationMessage(
            conversation_id=uuid.UUID(web["id"]), request_key="website-answer",
            role="assistant", channel="web", content="Please send the signed report.",
        )
        db.add(answer)
        db.flush()
        share_url = f"/api/v1/chat/conversations/{web['id']}/messages/{answer.position}/share"

    first = client.post(share_url)
    repeated = client.post(share_url)
    assert first.status_code == repeated.status_code == 202
    assert first.json()["job_id"] == repeated.json()["job_id"]
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert deliveries[-1]["reply_in_thread"] is True
    assert deliveries[-1]["reply_to"] == parent
    assert json.loads(deliveries[-1]["content"])["text"] == "Please send the signed report."
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0


def test_linked_feishu_chat_syncs_web_turn_once_with_sources(webhooks, monkeypatch):
    from app.services import conversation_worker, deal_assistant

    client, settings, deliveries, _, sessions = webhooks
    deal = str(SYNTHETIC_DEAL_ID)
    origin = "/api/v1/chat/conversations"
    assert client.post(f"/api/v1/chat/feishu/deals/{deal}", json={}).status_code == 202
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    root = "om_" + deliveries[0]["uuid"]
    thread = client.post(origin, json={"deal_id": deal}).json()["id"]
    calls = []
    reply = deal_assistant.AssistantReply("还需一份报告。", {
        "sections": [{"label": "待处理", "text": "• 提交实测报告"}],
        "sources": [{"label": "查看商机", "url": f"/twins/{deal}"}],
    })

    def answer(*args, text, **kwargs):
        calls.append(text)
        return reply

    monkeypatch.setattr(deal_assistant, "reply", answer)
    path = f"{origin}/{thread}"
    body = {
        "request_id": str(uuid.uuid4()), "text": "现在还缺什么",
    }
    submitted = client.post(f"{path}/messages", data=body)
    assert submitted.status_code == 202
    with sessions() as db:
        assert conversation_worker.process_one(db, settings, None)
    web_answer = client.get(path).json()["items"][-1]
    assert web_answer["content"] == reply.text
    assert client.post(f"{path}/messages/{web_answer['position']}/share").status_code == 202
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 2
    assert client.post(f"{path}/messages", data=body).status_code in {200, 202}
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    assert [item["reply_to"] for item in deliveries[-2:]] == [root, root]
    assert "现在还缺什么" in deliveries[-2]["content"]
    for value in (reply.text, "待处理", "提交实测报告", f"/twins/{deal}"):
        assert value in deliveries[-1]["content"]
    assert calls == ["现在还缺什么"]
    assert len(client.get(path).json()["items"]) == 3

    event = _message("shared-thread-followup", {"text": "那份报告要测什么？"})
    event["event"]["message"].update(root_id=root, parent_id=root)
    assert client.post(f"{ROOT}/events", json=event).status_code == 200
    assert client.post(f"{ROOT}/events", json=event).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    entries = client.get(path).json()["items"]
    assert [(item["role"], item["channel"]) for item in entries[-4:]] == [
        ("user", "web"), ("assistant", "web"), ("user", "feishu"), ("assistant", "feishu"),
    ]
    assert len(entries) == 5
    mirrored = entries[-1]
    assert mirrored["content"] == reply.text
    assert mirrored["details"]["sections"] == reply.details["sections"]
    assert mirrored["details"]["sources"] == reply.details["sources"]
    assert calls == ["现在还缺什么", "那份报告要测什么？"]

    private = client.post(f"{origin}/new-home").json()["id"]
    client.post(f"{origin}/{private}/messages", data={
        "request_id": str(uuid.uuid4()), "text": "个人对话",
    })
    with sessions() as db:
        assert conversation_worker.process_one(db, settings, None)
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0


def test_linked_feishu_chat_keeps_the_web_workflow_action_with_its_bot_update(webhooks, monkeypatch):
    from app.api.sales_quotes import router
    from app.services import delivery

    case_view = delivery.case_view
    monkeypatch.setattr(delivery, "case_view", lambda *args, **kwargs: case_view(*args, **kwargs).model_copy(
        update={"blockers": [], "screening_hold": False},
    ))
    client, _, deliveries, _, _ = webhooks
    client.app.include_router(router)
    deal = str(SYNTHETIC_DEAL_ID)
    assert client.post(f"/api/v1/chat/feishu/deals/{deal}", json={}).status_code == 202
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    root = "om_" + deliveries[0]["uuid"]
    revision = client.get(f"/api/v1/deals/{deal}/delivery").json()["revision"]
    verified = client.post(f"/api/v1/deals/{deal}/seller-quote/verify", json={"base_revision": revision})
    assert verified.status_code == 200, verified.text
    assert verified.json()["revision"] == revision + 1

    client.post(f"{ROOT}/drain", headers=DRAIN_AUTH)
    actions = [event for event in deliveries if "我已确认核验。" in event["content"]]
    assert len(actions) == 1
    assert actions[0]["reply_to"] == root
    assert any(event.get("reply_to") == root and "准备我方报价" in event["content"] for event in deliveries)
    client.post(f"{ROOT}/drain", headers=DRAIN_AUTH)
    assert len([event for event in deliveries if "我已确认核验。" in event["content"]]) == 1


def test_new_web_deal_creates_one_thread_when_workspace_connected(webhooks):
    client, settings, deliveries, _, sessions = webhooks
    with sessions.begin() as db:
        workspace = db.get(Workspace, settings.feishu_workspace_id)
        workspace.setup = {**(workspace.setup or {}), "feishu_connection_enabled": True}
    body = {"lead": {
        "submission_id": str(uuid.uuid4()), "title": "Harbor demand",
        "market": "Germany", "counterparty_name": "Harbor Buyer", "counterparty_role": "buyer",
    }}
    created = client.post("/api/v1/deals", json=body)
    assert created.status_code == 201
    repeated = client.post("/api/v1/deals", json=body)
    assert repeated.json()["id"] == created.json()["id"]
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert "Harbor demand" in deliveries[0]["content"]
    root = "om_" + deliveries[0]["uuid"]
    route = f"/api/v1/chat/feishu/deals/{created.json()['id']}"
    assert client.get(route).json() == {"linked": True, "url": None}
    settings.messages[root] = {
        "message_id": root, "chat_id": CHAT, "thread_id": "omt_harbor",
        "thread_message_position": "-1", "message_position": "123",
    }
    topic = urlsplit(client.get(route).json()["url"])
    assert (topic.netloc, topic.path) == ("applink.feishu.cn", "/client/thread/open")
    assert parse_qs(topic.query) == {
        "openthreadid": ["omt_harbor"], "open_thread_id": ["omt_harbor"],
        "openchatid": [CHAT], "open_chat_id": [CHAT], "thread_position": ["-1"],
    }
    del settings.messages[root]["thread_id"]
    message = urlsplit(client.get(route).json()["url"])
    assert message.path == "/client/chat/open"
    assert parse_qs(message.query) == {"openChatId": [CHAT], "position": ["123"]}
    settings.messages[root]["chat_id"] = "oc_different_group"
    assert client.get(route).json()["url"] is None
    assert len(deliveries) == 1
