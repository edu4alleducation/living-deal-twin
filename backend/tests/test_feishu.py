from __future__ import annotations

import base64
import hashlib
import json
import time
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID
from app.config import get_settings
from app.db.base import Base
from app.db.models import Deal, DealEvent, utc_now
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
        web_base_url="https://demo.example.test",
        job_secret="mock-job-secret",
        local_fixture_access=True,
        mock_delivery_failures=0,
        zhihu_access_secret=None,
        analysis_requests=[],
    )
    engine = create_engine(f"sqlite:///{tmp_path / 'feishu.db'}")
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine, expire_on_commit=False)
    with sessions() as db:
        seed_database(db)
        db.commit()

    app = FastAPI()
    app.add_exception_handler(APIError, api_error_handler)
    app.include_router(feishu.router)
    app.dependency_overrides[get_settings] = lambda: settings

    def db_session():
        with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = db_session
    deliveries = []
    downloads = []

    def fake_upstream(request):
        if request.url.host == "developer.zhihu.com":
            message = json.loads(request.content)["messages"][-1]["content"]
            _, _, prompt_data = message.partition("\n\n<input_json>\n")
            source_prompt = json.loads(prompt_data.removesuffix("\n</input_json>"))
            settings.analysis_requests.append(source_prompt)
            answer = {
                "summary": "材料支持有限的数量比较。",
                "source_refs": ["S1"],
                "suggestions": [],
            }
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
            return httpx.Response(200, content=PDF)
        assert request.url.path == "/open-apis/im/v1/messages"
        deliveries.append(json.loads(request.content))
        if settings.mock_delivery_failures:
            settings.mock_delivery_failures -= 1
            return httpx.Response(503)
        return httpx.Response(200, json={"code": 0, "data": {"message_id": "om_response"}})

    monkeypatch.setattr(
        feishu,
        "open_feishu_http",
        lambda: httpx.Client(
            base_url="https://open.feishu.cn", transport=httpx.MockTransport(fake_upstream)
        ),
    )
    monkeypatch.setattr(mutations, "get_settings", lambda: settings)
    with TestClient(app) as client:
        yield client, settings, deliveries, downloads, sessions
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
