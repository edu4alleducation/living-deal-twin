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

from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity, get_current_identity
from app.config import get_settings
from app.db.base import Base
from app.db.models import Deal, DealEvent, Membership, User, Workspace, utc_now
from app.db.session import get_db
from app.db.workflows import CaseJob, EvidenceDocument
from app.errors import APIError, api_error_handler
from app.integrations.feishu_models import FeishuInbox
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

    settings = SimpleNamespace(
        feishu_app_id=APP,
        feishu_app_secret="mock-app-secret",
        feishu_test_chat_id=CHAT,
        feishu_verification_token=TOKEN,
        feishu_encrypt_key=None,
        feishu_tenant_key=TENANT,
        feishu_workspace_id=DEMO_WORKSPACE_ID,
        feishu_user_bindings={ACTOR: DEMO_USER_ID},
        feishu_p100_demo=False,
        feishu_document_agent=False,
        web_base_url="https://demo.example.test",
        job_secret="mock-job-secret",
        local_fixture_access=True,
        mock_delivery_failures=0,
        zhihu_access_secret=None,
        analysis_requests=[],
        document_results={},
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
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine, expire_on_commit=False)
    with sessions() as db:
        seed_database(db)
        db.commit()

    app = FastAPI()
    app.add_exception_handler(APIError, api_error_handler)
    app.include_router(feishu.router)
    from app.api import routes, workflows

    app.include_router(routes.router)
    app.include_router(workflows.router)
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

    def fake_upstream(request):
        if request.url.host == "developer.zhihu.com":
            if request.method == "GET":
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
            answer = {
                "summary": "材料支持有限的数量比较。",
                "source_refs": ["S1"],
                "suggestions": [],
            }
            if "kind" in source_prompt:
                if source_prompt["excerpt"] not in settings.document_results:
                    return httpx.Response(429)
                answer = settings.document_results[source_prompt["excerpt"]]
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {"message": {"content": json.dumps(answer)}, "finish_reason": "stop"}
                    ]
                },
            )
        if request.url.path.endswith("/tenant_access_token/internal"):
            return httpx.Response(200, json={"code": 0, "tenant_access_token": "tenant-token"})
        assert request.headers["Authorization"] == "Bearer tenant-token"
        if "/resources/" in request.url.path:
            downloads.append(request.url)
            return httpx.Response(200, content=settings.files.get(request.url.path, PDF))
        if request.method == "GET":
            message = settings.messages.get(request.url.path.rsplit("/", 1)[-1])
            return httpx.Response(
                200, json={"code": 0, "data": {"items": [message] if message else []}}
            )
        assert request.url.path == "/open-apis/im/v1/messages"
        deliveries.append(json.loads(request.content))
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
    monkeypatch.setattr(mutations, "get_settings", lambda: settings)
    try:
        with TestClient(app) as client:
            yield client, settings, deliveries, downloads, sessions
    finally:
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
    (analysis_request,) = settings.analysis_requests
    assert analysis_request["question"] == "有哪些已核实的数量材料？"
    assert 0 < len(analysis_request["sources"]) <= 6
    assert "材料支持有限的数量比较" in deliveries[-1]["content"]
    assert f"https://demo.example.test/twins/{SYNTHETIC_DEAL_ID}" in deliveries[-1]["content"]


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


def test_p100_demo_enquiry_reply_and_twin_updates_end_to_end(webhooks):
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
    standalone = _message(
        "buyer_pdf",
        {"file_key": "file_enquiry", "file_name": enquiry_filename},
        message_type="file",
    )
    assert client.post(f"{ROOT}/events", json=standalone).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    for _ in range(2):
        assert client.post(f"{ROOT}/events", json=enquiry).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert "P90" in deliveries[0]["content"]
    assert "请直接回复此卡片" in deliveries[0]["content"]
    clean_card_id = "om_" + deliveries[0]["uuid"]
    with sessions() as db:
        intake = db.scalar(select(FeishuInbox).where(FeishuInbox.operation == "create_enquiry"))
        twin_id = intake.parameters["deal_id"]
        assert intake.parameters["sent_message_id"] == clean_card_id
        assert db.get(Deal, uuid.UUID(twin_id)).commercial_stage == "evaluating"
    assert f"/twins/{twin_id}?finding=p100_model_test_report" in deliveries[0]["content"]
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

    reply = _message(
        "report",
        {"file_key": "file_report", "file_name": report_filename},
        actor=ENGINEER,
        message_type="file",
    )
    reply["event"]["message"]["parent_id"] = clean_card_id
    for _ in range(2):
        assert client.post(f"{ROOT}/events", json=reply).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert len(downloads) == 2
    assert "性能证据缺口已解决" in deliveries[1]["content"]
    assert "实测流量为 108 m³/h" in deliveries[1]["content"]
    assert "交易方身份及筛查仍待核实" in deliveries[1]["content"]
    assert "德国市场合规要求仍待确认" in deliveries[1]["content"]
    assert f"/twins/{twin_id}?finding=p100_model_test_report" in deliveries[1]["content"]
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
    assert f"/twins/{twin_id}?" in deliveries[-1]["content"]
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


def _text_pdf(lines):
    writer = PdfWriter()
    page = writer.add_blank_page(width=610, height=790)
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    page[NameObject("/Resources")] = DictionaryObject(
        {
            NameObject("/Font"): DictionaryObject({NameObject("/F1"): font}),
        }
    )
    stream = DecodedStreamObject()
    text = " Tj 0 -18 Td ".join(f"({line})" for line in lines)
    stream.set_data(f"BT /F1 10 Tf 40 740 Td {text} Tj ET".encode("ascii"))
    page[NameObject("/Contents")] = writer._add_object(stream)
    output = BytesIO()
    writer.write(output)
    return output.getvalue()


def test_document_workflow_validates_unknown_model_and_revised_threshold(webhooks):
    from app.services.documents import parse_pdf

    client, settings, deliveries, downloads, sessions = webhooks
    settings.feishu_document_agent = True
    settings.zhihu_access_secret = SecretStr("mock-secret")
    market = "Northfield Labs seeks delivery to Canada."

    def measurement(value, quote, model="AX-27"):
        return {
            "model": model,
            "metric": "power output",
            "value": value,
            "unit": "kW",
            "conditions": ["480 VAC"],
            "quote": quote,
        }

    def file(message_id, lines, proposal=None, *, parent_document=False):
        filename = f"{message_id}.pdf"
        descriptor = {"file_key": "file_source", "file_name": filename}
        pdf = _text_pdf(lines)
        settings.files[f"/open-apis/im/v1/messages/{message_id}/resources/file_source"] = pdf
        if proposal is not None:
            settings.document_results[parse_pdf(pdf).passage] = proposal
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
        quote = f"For AX-27 on 480 VAC, minimum power output is {threshold} kW."
        file(
            message_id,
            [market, quote],
            {
                "enquiry": {
                    "buyer": "Northfield Labs",
                    "country": "Canada",
                    "market_quote": market,
                    "criterion": measurement(threshold, quote),
                }
            },
            parent_document=True,
        )

    enquiry("om_ax_enquiry", 42)
    card = send(_message("ax_create", {"text": "/create-twin"}), "om_ax_enquiry")
    with sessions() as db:
        intake = db.scalar(select(FeishuInbox).where(FeishuInbox.operation == "create_enquiry"))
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
    assert before["product"] is None
    assert before["opportunity"]["market"] == "Canada"
    assert before["commercial_stage"] == "evaluating"
    assert before["actions"][0]["state"] == "open"
    assert before["actions"][0]["allowed_commands"] == []
    assert findings(before)["market_research_context"]["status"] == "unresolved"
    [research_id] = findings(before)["market_research_context"]["evidence_ids"]
    evidence = client.get(f"{url}/evidence/{research_id}").json()
    assert evidence["provenance"]["source_url"] == "https://example.test/market-research"
    enquiry("om_ax_reuploaded", 42)
    card = send(_message("ax_create_again", {"text": "/create-twin"}), "om_ax_reuploaded")
    assert f"/twins/{twin_id}?" in deliveries[-1]["content"]
    assert len(settings.analysis_requests) == 1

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
    denied = _message("foreign_ax", {"text": f"/revise-requirement {twin_id}"}, actor="ou_foreign")
    denied["event"]["message"]["parent_id"] = "om_ax_enquiry"
    assert client.post(f"{ROOT}/events", json=denied).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    assert state()["revision"] == before["revision"]

    for label, quote, proposed, error in (
        ("outage", "AX-27 at 480 VAC: measured power output was 44 kW.", None, "知答暂时"),
        (
            "mismatch",
            "AX-28 at 480 VAC: measured power output was 44 kW.",
            "AX-28",
            "请确认报告是否对应",
        ),
        ("invented", "AX-27 at 480 VAC: target power output was 44 kW.", "AX-27", "实测"),
    ):
        proposal = (
            {"report": measurement(44, quote.replace("target", "measured"), proposed)}
            if proposed
            else None
        )
        report = file(f"om_{label}", [quote], proposal)
        send(_message(label, report, message_type="file"), card)
        assert error in deliveries[-1]["content"]
        assert state()["revision"] == before["revision"]

    quote = "AX-27 at 480 VAC: observed power output was 44 kW."
    report = file("om_ax_report", [quote], {"report": measurement(44, quote)})
    send(_message("ax_report", report, message_type="file"), card)
    assert "性能证据缺口已解决" in deliveries[-1]["content"]
    assert "44 kW" in deliveries[-1]["content"]
    assert "交易方筛查与市场合规仍需核实" in deliveries[-1]["content"]
    after = state()
    assert after["revision"] == before["revision"] + 1
    assert after["actions"][0]["state"] == "completed"
    assert findings(after)["enquiry_performance"]["status"] == "met"

    enquiry("om_ax_revision", 46)
    send(_message("ax_revision", {"text": f"/revise-requirement {twin_id}"}), "om_ax_revision")
    final = state()
    assert "已重新核对修订要求" in deliveries[-1]["content"]
    assert final["revision"] == after["revision"] + 1
    assert final["actions"][0]["state"] == "open"
    assert findings(final)["enquiry_performance"]["status"] == "not_met"
    assert final["activity"][0]["kind"] == "requirement.revised"
    for key in ("counterparty_screening", "market_research_context"):
        assert findings(final)[key] == findings(before)[key]

    file("om_incomplete", [market], {"enquiry": None}, parent_document=True)
    send(_message("incomplete_create", {"text": "/create-twin"}), "om_incomplete")
    assert "请补充买方、目的地及一项可核验的最低性能要求" in deliveries[-1]["content"]
    with sessions() as db:
        assert db.scalars(select(Deal.id).where(Deal.title == before["title"])).all() == [
            uuid.UUID(twin_id)
        ]
    assert state()["revision"] == final["revision"]
    assert len(downloads) == 8
