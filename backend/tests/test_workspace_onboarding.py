import json
from uuid import uuid4

from sqlalchemy import select

from app.api.providers import get_provider_client
from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity, get_current_identity
from app.db.models import Company, ComplianceLibrary, Product, Workspace, utc_now
from app.db.workflows import OnboardingDocument, ProductDocument
from app.integrations.feishu_models import FeishuInbox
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

PATH = "/api/v1/workspace/onboarding"


class ProfileProvider:
    def analysis_ready(self):
        return True

    def analysis_completion(self, *args, **kwargs):
        return json.dumps(
            {
                "workflows": ["equipment", "buyer_inspection"],
                "fields": [
                    {
                        "field": "company_name",
                        "value": "New Stage Pumps",
                        "quote": "Company: New Stage Pumps",
                    },
                    {"field": "product_model", "value": "NX-290", "quote": "NX-290 metering pump"},
                    {
                        "field": "product_name",
                        "value": "metering pump",
                        "quote": "NX-290 metering pump",
                        "model": "NX-290",
                    },
                    {
                        "field": "registration",
                        "value": "invented",
                        "quote": "Registration: invented",
                    },
                ],
            }
        )


def test_reset_reopens_onboarding_and_keeps_group_and_baseline(webhooks, monkeypatch):
    client, settings, deliveries, _, sessions = webhooks
    settings.feishu_document_agent = True
    client.app.dependency_overrides[get_provider_client] = ProfileProvider
    other_workspace = uuid4()
    with sessions.begin() as db:
        db.add(Workspace(id=other_workspace, name="Keep this workspace"))
        db.add(
            FeishuInbox(
                event_key=uuid4(),
                app_id=APP,
                tenant_key=TENANT,
                chat_id=CHAT,
                actor_open_id=ACTOR,
                operation="create_enquiry",
                parameters={
                    "deal_id": str(uuid4()),
                    "sent_message_id": "om_retired_card",
                },
                user_id=DEMO_USER_ID,
                workspace_id=DEMO_WORKSPACE_ID,
                received_at=utc_now(),
                available_at=utc_now(),
                finished_at=utc_now(),
            )
        )
        db.add(ComplianceLibrary(id="regression-baseline", kind="baseline", payload={}))
        db.add(
            ComplianceLibrary(
                id="regression-learned", workspace_id=DEMO_WORKSPACE_ID, kind="learned", payload={}
            )
        )

    cleared = client.post("/api/v1/workspace/reset", json={"confirmation": "清空工作区数据"})
    assert cleared.status_code == 200, cleared.text
    with sessions() as db:
        assert db.get(Workspace, other_workspace)
        assert db.get(ComplianceLibrary, "regression-baseline")
        assert db.get(ComplianceLibrary, "regression-learned") is None
        assert not db.scalar(select(Company).where(Company.workspace_id == DEMO_WORKSPACE_ID))
        assert not db.scalar(select(Product).where(Product.workspace_id == DEMO_WORKSPACE_ID))

    reply = _message("old-thread", {"text": "给我看看材料"})
    reply["event"]["message"]["parent_id"] = "om_retired_card"
    client.post(f"{ROOT}/events", json=reply)
    client.post(f"{ROOT}/drain", headers=DRAIN_AUTH)
    assert "商机已清空" in deliveries[-1]["content"]

    file = _text_pdf(["Company: New Stage Pumps", "NX-290 metering pump"])
    upload = client.post(
        f"{PATH}/documents", files={"file": ("catalog.pdf", file, "application/pdf")}
    )
    assert upload.status_code == 200, upload.text
    draft = upload.json()
    assert {field["field"] for field in draft["fields"]} == {
        "company_name",
        "product_model",
        "product_name",
    }
    assert {field["page"] for field in draft["fields"]} == {1}

    def redundant_extraction(*_, **kwargs):
        raise AssertionError("A complete onboarding extraction should be reused")

    monkeypatch.setattr(ProfileProvider, "analysis_completion", redundant_extraction)
    duplicate = client.post(
        f"{PATH}/documents", files={"file": ("copy.pdf", file, "application/pdf")}
    )
    assert duplicate.json()["id"] == draft["id"]
    assert not client.get(PATH).json()["published"]

    body = {
        "company_name": "New Stage Pumps",
        "jurisdiction": "CN",
        "products": [{"sku": "NX-290", "name": "Metering Pump", "documents": [draft["id"]]}],
        "workflows": ["equipment", "buyer_inspection"],
        "default_workflow": "buyer_inspection",
    }
    published = client.post(PATH, json=body)
    assert published.status_code == 200, published.text
    assert published.json()["enabled"] == body["workflows"]
    assert client.get("/api/v1/knowledge").json()["document_count"] == 1
    with sessions() as db:
        assert not db.get(Workspace, DEMO_WORKSPACE_ID).setup["setup_required"]
        assert db.scalar(select(ProductDocument)).filename == "catalog.pdf"
        assert db.scalar(select(OnboardingDocument)).filename == "catalog.pdf"
    client.post(f"{ROOT}/events", json=_message("new-thread", {"text": "/start"}))
    client.post(f"{ROOT}/drain", headers=DRAIN_AUTH)
    assert "上传买方询盘 PDF" in deliveries[-1]["content"]


def test_workspace_reset_and_onboarding_require_owner(webhooks):
    client, _, _, _, _ = webhooks
    client.app.dependency_overrides[get_current_identity] = lambda: Identity(
        DEMO_USER_ID, DEMO_WORKSPACE_ID, "editor", "test-editor"
    )
    assert client.get(PATH).status_code == 403
    response = client.post("/api/v1/workspace/reset", json={"confirmation": "清空工作区数据"})
    assert response.status_code == 403


def test_feishu_asks_for_workflow_and_creates_selected_case(webhooks):
    from pydantic import SecretStr

    from app.db.models import Deal
    from app.services.documents import parse_enquiry_pdf
    from tests.test_feishu import _header, approve_intake_card

    client, settings, deliveries, _, sessions = webhooks
    settings.feishu_document_agent = True
    settings.feishu_due_diligence = False
    settings.zhihu_access_secret = SecretStr("stub-secret")
    with sessions.begin() as db:
        db.get(Workspace, DEMO_WORKSPACE_ID).setup = {
            "version": 2,
            "workflows": ["equipment", "buyer_inspection"],
            "default_workflow": None,
        }
    market = "Buyer: Asher Pump Buyer. Destination: Canada."
    request = "Please quote one NX-295 pump."
    clause = "NX-295 must deliver water flow of at least 250 gpm at 100 psi."
    file = _text_pdf([market, request, clause])
    passage = parse_enquiry_pdf(file).passage
    settings.document_purposes[passage] = {"document_type": "enquiry", "purpose_quote": request}
    settings.document_results[passage] = {
        "document_type": "enquiry",
        "enquiry": {
            "buyer": "Asher Pump Buyer",
            "country": "Canada",
            "market_quote": market,
            "criterion": {
                "model": "NX-295",
                "metric": "water flow",
                "value": 250,
                "unit": "gpm",
                "conditions": ["100 psi"],
                "quote": clause,
            },
        },
    }
    settings.files["/open-apis/im/v1/messages/om_new_pump/resources/file_auto"] = file
    event = _message(
        "new_pump", {"file_key": "file_auto", "file_name": "new-pump.pdf"}, message_type="file"
    )
    client.post(f"{ROOT}/events", json=event)
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert "请选择业务流程" in deliveries[-1]["content"]
    anchor = f"om_{deliveries[-1]['uuid']}"
    with sessions() as db:
        assert db.scalar(select(Deal).where(Deal.title.contains("NX-295"))) is None
    choice = {
        "schema": "2.0",
        "header": _header("which-pump-flow", "card.action.trigger"),
        "event": {
            "host": "im_message",
            "operator": {"open_id": ACTOR, "tenant_key": TENANT},
            "context": {"open_chat_id": CHAT, "open_message_id": anchor},
            "action": {"value": {"operation": "workflow_choice", "workflow": "buyer_inspection"}},
        },
    }
    assert client.post(f"{ROOT}/cards", json=choice).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 1
    assert "询盘待审核" in deliveries[-1]["content"]
    with sessions() as db:
        assert db.scalar(select(Deal).where(Deal.title.contains("NX-295"))) is None
    approve_intake_card(client, deliveries, deliveries[-1])
    with sessions() as db:
        deal = db.scalar(select(Deal).where(Deal.title.contains("NX-295")))
        assert deal.workflow["key"] == "buyer_inspection"
        assert deal.workflow["version"] == 2


def test_full_reset_cancels_queued_and_old_callbacks(webhooks):
    client, settings, deliveries, _, sessions = webhooks
    settings.feishu_document_agent = True
    assert client.post("/api/v1/files/folders", json={"name": "Rehearsal"}).status_code == 201
    assert client.post("/api/v1/files", files={
        "file": ("rehearsal.pdf", _text_pdf(["Rehearsal document"]), "application/pdf"),
    }).status_code == 201
    home = client.post("/api/v1/chat/conversations", json={}).json()["id"]
    queued = _message("queued_before_reset", {"text": "/start"})
    assert client.post(f"{ROOT}/events", json=queued).status_code == 200
    response = client.post("/api/v1/workspace/reset", json={"confirmation": "清空工作区数据"})
    assert response.status_code == 200, response.text
    assert client.get("/api/v1/files").json() == {"folders": [], "files": []}
    assert client.get(f"/api/v1/chat/conversations/{home}").status_code == 404
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    with sessions() as db:
        assert db.scalar(select(FeishuInbox.last_error)) == "workspace_cleared"
        reset_at = db.get(Workspace, DEMO_WORKSPACE_ID).setup["reset_at_ms"]
    late = _message(
        "late_pdf", {"file_key": "file_late", "file_name": "late.pdf"}, message_type="file"
    )
    late["event"]["message"]["create_time"] = str(reset_at - 1000)
    assert client.post(f"{ROOT}/events", json=late).status_code == 200
    assert client.post(f"{ROOT}/drain", headers=DRAIN_AUTH).json()["delivered"] == 0
    assert deliveries == []
