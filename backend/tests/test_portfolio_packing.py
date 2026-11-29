from json import loads
from pathlib import Path
from unittest.mock import Mock

from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity
from app.db.models import ComplianceLibrary, utc_now
from app.integrations.compliance_library import scan
from app.integrations.providers import ProviderResult
from tests.test_feishu import webhooks

__all__ = ["webhooks"]


def test_stored_official_rule_applies_to_explicit_solid_wood_when_search_is_unavailable(webhooks):
    *_, sessions = webhooks
    rule = loads(
        (Path(__file__).resolve().parents[1] / "app/data/compliance-authority.json").read_text()
    )[0]
    provider = Mock()
    provider.zhihu.return_value = ProviderResult("zhihu", "unavailable", "", utc_now(), [])
    actor = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "test")
    with sessions.begin() as db:
        db.add(ComplianceLibrary(id="authority:wood", kind="authority", payload=rule))
        db.flush()
        explicit = scan(
            db,
            actor,
            provider,
            "CN",
            "Germany",
            "industrial pump",
            "Solid-wood crate for pump drive train.\nCrate ID: RA204-CR07",
        )
        assert explicit.complete and len(explicit.gaps) == 1
        assert explicit.gaps[0].unit == "RA204-CR07"
        assert explicit.gaps[0].authority["key"] == rule["key"]
        assert explicit.gaps[0].lead is None
        exempt = scan(
            db,
            actor,
            provider,
            "CN",
            "Germany",
            "industrial pump",
            "Plywood box with plastic runners instead of a solid-wood crate.",
        )
        assert not exempt or not exempt.gaps
