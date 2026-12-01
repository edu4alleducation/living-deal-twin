from json import loads
from pathlib import Path

from app.db.models import ComplianceLibrary
from app.integrations.compliance_library import scan
from tests.test_feishu import webhooks

__all__ = ["webhooks"]


def test_stored_official_rule_applies_to_explicit_solid_wood_when_search_is_unavailable(webhooks):
    *_, sessions = webhooks
    rule = loads(
        (Path(__file__).resolve().parents[1] / "app/data/compliance-authority.json").read_text()
    )[0]
    with sessions.begin() as db:
        db.add(ComplianceLibrary(id="authority:wood", kind="authority", payload=rule))
        db.flush()
        explicit = scan(
            db,
            "CN",
            "Germany",
            "Solid-wood crate for pump drive train.\nCrate ID: RA204-CR07",
        )
        assert explicit and len(explicit.gaps) == 1
        assert explicit.gaps[0].unit == "RA204-CR07"
        assert explicit.gaps[0].authority["key"] == rule["key"]
        exempt = scan(
            db,
            "CN",
            "Germany",
            "Plywood box with plastic runners instead of a solid-wood crate.",
        )
        assert not exempt or not exempt.gaps
