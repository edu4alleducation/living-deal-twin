from __future__ import annotations

import json
from datetime import UTC, datetime
from types import SimpleNamespace

import httpx
import pytest
from pydantic import SecretStr

from app.integrations.due_diligence import adverse_records, assess
from app.integrations.providers import ProviderClient, ProviderItem, ProviderResult

DOCKET = "https://www.justice.gov/criminal/criminal-fraud/fcpa/cases/airbus-se"
DOCKET_TITLE = "United States v. Airbus SE: Docket No. 20-CR-00021"


@pytest.mark.parametrize(
    ("name", "record_subject", "record_title", "expected", "has_source"),
    [
        ("Airbus SE", "Airbus SE", DOCKET_TITLE, "unresolved", True),
        ("Airbus SE", "Airbus SE", "", "unresolved", True),
        ("Alfa Laval AB", None, None, "met", False),
        ("Airbus Americas, Inc.", "Airbus SE", DOCKET_TITLE, "met", False),
        ("Airbus Americas, Inc.", "Airbus Americas, Inc.", DOCKET_TITLE, "unresolved", False),
    ],
    ids=[
        "official-record",
        "verify-official-headline",
        "bounded-no-hit",
        "namesake",
        "model-misattribution",
    ],
)
def test_adverse_search_requires_exact_entity_attribution(
    name, record_subject, record_title, expected, has_source
):
    def response(request):
        if request.method == "GET":
            assert str(request.url) == DOCKET
            return httpx.Response(
                200, headers={"content-type": "text/html"}, text=f"<h1>{DOCKET_TITLE}</h1>"
            )
        search = json.loads(request.content)
        assert search["tools"][0]["type"] == "web_search"
        assert "justice.gov" in search["tools"][0]["filters"]["allowed_domains"]
        assert json.loads(search["input"])["company"] == name
        records = [{"subject": record_subject, "url": DOCKET}] if record_subject else []
        annotations = (
            [{"type": "url_citation", "url": DOCKET, "title": record_title}] if records else []
        )
        return httpx.Response(
            200,
            json={
                "status": "completed",
                "output": [
                    {"type": "web_search_call", "status": "completed"},
                    {
                        "role": "assistant",
                        "content": [
                            {
                                "type": "output_text",
                                "text": json.dumps({"records": records, "officers": []}),
                                "annotations": annotations,
                            }
                        ],
                    },
                ],
            },
        )

    settings = SimpleNamespace(openai_api_key=SecretStr("offline-test"))
    with httpx.Client(transport=httpx.MockTransport(response)) as client:
        company, officers = adverse_records(ProviderClient(client, settings), name, "FR")
    assert company.status == expected
    assert bool(company.source and company.source.items) is has_source
    assert officers.status == "unresolved"


def test_market_and_screening_results_remain_independent():
    now = datetime.now(UTC)
    company = ProviderItem(
        "LEI-1", "Alfa Laval AB", "digest", None, metadata={"jurisdiction": "SE"}
    )
    notices = [
        ProviderItem(
            code,
            "Pump notification",
            "digest",
            f"https://eping.wto.org/{code}",
            metadata={"notifying_member": market},
        )
        for code, market in [("CN", "China"), ("SG", "Singapore")]
    ]

    class OfflineProvider:
        settings = SimpleNamespace(openai_api_key=None)

        def gleif(self, name, limit):
            return ProviderResult("gleif", "ok", "", now, [company])

        def opensanctions(self, name, limit, jurisdiction, *, lei):
            assert (name, jurisdiction, lei) == ("Alfa Laval AB", "SE", "LEI-1")
            return ProviderResult("opensanctions", "no_results", "", now, [])

        def eping(self, query, limit):
            assert query == "pump"
            return ProviderResult("eping", "ok", "", now, notices)

    checks = {
        item.key: item for item in assess(OfflineProvider(), "Alfa Laval AB", "CN", "SG", "pump")
    }
    assert checks["counterparty_screening"].status == "met"
    assert "未发现匹配" in checks["counterparty_screening"].text
    assert checks["adverse_news"].status == "unresolved"
    assert checks["market_export"].source.provider == "china_customs"
    assert [item.external_id for item in checks["market_import"].source.items] == ["SG"]
    assert checks["market_export"].status == checks["market_import"].status == "unresolved"
