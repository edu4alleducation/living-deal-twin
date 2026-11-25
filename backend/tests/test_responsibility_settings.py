from __future__ import annotations

from uuid import uuid4

from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity, get_current_identity
from app.db.models import Membership, User, Workspace
from tests.test_feishu import webhooks

__all__ = ["webhooks"]

PATH = "/api/v1/workspace/onboarding/settings"


def _settings_body(member_id: str) -> dict:
    return {
        "owners": {"bd": str(DEMO_USER_ID)},
        "owner_labels": {"bd": "国际业务"},
        "member_descriptions": {str(DEMO_USER_ID): "负责海外客户沟通"},
        "additional_responsibilities": [
            {
                "key": "pricing",
                "label": "报价协作",
                "description": "在报价前核对成本与交付边界。",
                "owner_id": member_id,
            }
        ],
        "escalation_hours": 36,
        "require_adverse_news": True,
    }


def test_responsibility_metadata_round_trips_and_keeps_existing_setup(webhooks):
    client, _, _, _, sessions = webhooks
    member_id = uuid4()
    with sessions.begin() as db:
        db.add(User(id=member_id, auth_subject=str(member_id), display_name="Pricing owner"))
        db.flush()
        db.add(Membership(workspace_id=DEMO_WORKSPACE_ID, user_id=member_id, role="editor"))
        db.get(Workspace, DEMO_WORKSPACE_ID).setup = {
            "generation": 4,
            "workflows": ["equipment"],
            "default_workflow": "equipment",
            "setup_required": False,
        }

    body = _settings_body(str(member_id))
    saved = client.put(PATH, json=body)

    assert saved.status_code == 200, saved.text
    assert saved.json()["settings"] == body
    assert client.get("/api/v1/workspace/onboarding").json()["settings"] == body
    with sessions() as db:
        setup = db.get(Workspace, DEMO_WORKSPACE_ID).setup
        assert setup["generation"] == 4
        assert setup["workflows"] == ["equipment"]
        assert setup["settings"] == body


def test_responsibility_metadata_rejects_unknown_member_references(webhooks):
    client, _, _, _, _ = webhooks
    unknown = str(uuid4())
    body = _settings_body(unknown)
    body["member_descriptions"] = {unknown: "不属于本工作区"}

    response = client.put(PATH, json=body)

    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "invalid_workflow_member"


def test_responsibility_metadata_rejects_duplicate_or_unbounded_custom_values(webhooks):
    client, _, _, _, _ = webhooks
    duplicate = _settings_body(str(DEMO_USER_ID))
    duplicate["additional_responsibilities"] = [
        {"key": "pricing", "label": "报价", "description": "第一项"},
        {"key": "pricing", "label": "报价二", "description": "第二项"},
    ]
    duplicate_response = client.put(PATH, json=duplicate)
    assert duplicate_response.status_code == 422, duplicate_response.text

    oversized = _settings_body(str(DEMO_USER_ID))
    oversized["additional_responsibilities"][0]["description"] = "x" * 256
    oversized_response = client.put(PATH, json=oversized)
    assert oversized_response.status_code == 422, oversized_response.text

    too_many = _settings_body(str(DEMO_USER_ID))
    too_many["additional_responsibilities"] = [
        {"key": f"custom-{index}", "label": "协作", "description": "说明"} for index in range(21)
    ]
    too_many_response = client.put(PATH, json=too_many)
    assert too_many_response.status_code == 422, too_many_response.text


def test_responsibility_settings_remain_owner_only(webhooks):
    client, _, _, _, _ = webhooks
    client.app.dependency_overrides[get_current_identity] = lambda: Identity(
        DEMO_USER_ID, DEMO_WORKSPACE_ID, "editor", "test-editor"
    )

    response = client.put(PATH, json=_settings_body(str(DEMO_USER_ID)))

    assert response.status_code == 403, response.text
