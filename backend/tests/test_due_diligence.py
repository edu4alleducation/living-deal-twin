from __future__ import annotations

import json
from datetime import UTC, datetime
from types import SimpleNamespace

import httpx
import pytest
from pydantic import SecretStr

from app.integrations.due_diligence import (
    _market_check,
    adverse_records,
    assess,
    eu_fire_pump_conformity,
)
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
    assert checks["market_import"].additional_sources[0].provider == "singapore_customs"
    assert checks["market_export"].status == checks["market_import"].status == "unresolved"


@pytest.mark.parametrize(
    ("provider_status", "expected_status", "caption"),
    [
        ("no_results", "met", "未发现匹配"),
        ("ok", "unresolved", "发现候选匹配"),
        ("unavailable", "unresolved", "待重试"),
    ],
)
def test_name_screening_runs_without_registry_match(provider_status, expected_status, caption):
    now = datetime.now(UTC)

    class OfflineProvider:
        def gleif(self, name, limit):
            return ProviderResult("gleif", "no_results", "", now, [])

        def opensanctions(self, name, limit, jurisdiction, *, lei):
            assert (name, jurisdiction, lei) == ("Fictional Buyer", None, None)
            return ProviderResult("opensanctions", provider_status, "", now, [])

    checks = {item.key: item for item in assess(OfflineProvider(), "Fictional Buyer", "", "SG", "")}
    assert checks["counterparty_identity"].status == "unresolved"
    screening = checks["counterparty_screening"]
    assert screening.status == expected_status
    assert caption in screening.text
    if provider_status == "no_results":
        assert "Fictional Buyer" in screening.source.items[0].summary
    imports = checks["market_import"]
    assert imports.status == "unresolved"
    assert "TradeNet" in imports.text
    assert {item.external_id for item in imports.source.items} == {"import-permit", "hs-ca-check"}


def test_german_import_points_to_eu_sources_without_claiming_applicability():
    check = _market_check(SimpleNamespace(), "Germany", "", False)
    assert check.status == "unresolved"
    assert check.source is not None and check.source.provider == "eu_trade"
    assert {item.external_id for item in check.source.items} == {"eu-import", "taric"}


@pytest.mark.parametrize(
    ("market", "assembly", "placing", "law"),
    [
        ("Germany", True, "2027-01-19", "2006/42/EC"),
        ("Germany", True, "2027-01-20", "2023/1230"),
        ("Germany", False, "2027-01-19", None),
        ("Germany", True, "2027-02-30", None),
        ("Singapore", True, "2027-01-19", None),
    ],
)
def test_eu_fire_pump_check_uses_placement_date_and_known_configuration(
    market, assembly, placing, law
):
    configuration = "complete, ready-to-operate fire pump assembly" if assembly else "bare pump"
    result = eu_fire_pump_conformity(
        market,
        f"Supplied configuration: {configuration}.\n"
        f"Planned first placing on the EU market: {placing}.",
    )
    if law is None:
        assert result is None
    else:
        assert result is not None and result.status == "unresolved"
        assert law in result.text
        assert result.source is not None
        assert result.source.items[0].source_url.startswith("https://eur-lex.europa.eu/")
