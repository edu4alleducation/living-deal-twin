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
    zhihu_risk_search,
    eu_fire_pump_conformity,
)
from app.integrations.providers import ProviderClient, ProviderItem, ProviderResult
from app.services.news_evidence import news_translation_key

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
        if request.url.host == "www.justice.gov":
            assert str(request.url) == DOCKET
            return httpx.Response(
                200, headers={"content-type": "text/html"}, text=f"<h1>{DOCKET_TITLE}</h1>"
            )
        if request.method == "GET":
            assert request.url.path.endswith("/global_search")
            assert name in request.url.params["Query"]
            return httpx.Response(200, json={"Code": 0, "Data": {"Items": [{
                "Title": record_title or "Department of Justice · FCPA cases",
                "Url": DOCKET,
            }]}})
        messages = json.loads(request.content)["messages"]
        data = messages[0]["content"].split("<input_json>\n", 1)[1]
        prompt = json.loads(data.removesuffix("\n</input_json>"))
        assert prompt["company"] == name
        assert DOCKET in prompt["sources"]
        records = [{"subject": record_subject, "url": DOCKET}] if record_subject else []
        return httpx.Response(200, json={"choices": [{
            "finish_reason": "stop",
            "message": {"content": json.dumps({"records": records, "officers": []})},
        }]})

    settings = SimpleNamespace(zhihu_access_secret=SecretStr("offline-test"))
    with httpx.Client(transport=httpx.MockTransport(response)) as client:
        company, officers = adverse_records(ProviderClient(client, settings), name, "FR")
    assert company.status == expected
    assert bool(company.source and company.source.items) is has_source
    assert officers.status == "unresolved"


@pytest.mark.parametrize(
    ("status", "title", "expected"),
    [
        ("no_results", None, "met"),
        ("ok", "Other Industrial Company", "met"),
        ("ok", "Enforcement action involving Example Buyer", "unresolved"),
        ("unavailable", None, "unresolved"),
    ],
)
def test_zhihu_risk_search_records_search_without_attributing_results(status, title, expected):
    class Search:
        def zhihu(self, query, limit, *, global_search):
            assert '"Example Buyer"' in query and global_search
            items = [ProviderItem("1", title, "digest", DOCKET)] if title else []
            return ProviderResult("zhihu_global", status, "", datetime.now(UTC), items)

    finding = zhihu_risk_search(Search(), "Example Buyer", person=True)
    assert finding.status == expected
    assert "Example Buyer（买方联系人）" in finding.text
    receipt = finding.source.items[0]
    assert receipt.source_url is None
    assert "知乎全网检索" in receipt.summary
    match_count = 1 if title and expected == "unresolved" else 0
    assert f"标题同名 {match_count} 条" in receipt.summary
    assert "政治关联" in receipt.summary
    assert len(finding.source.items) == 1 + match_count
    if status == "unavailable":
        assert "完成 0/2 个查询" in receipt.summary


@pytest.mark.parametrize(
    ("subject", "title", "excerpt", "expected"),
    [
        (
            "Example Buyer",
            "Global calibration equipment market",
            "Vendors include First Instruments, Example Buyer, and Other Instruments.",
            "met",
        ),
        (
            "Example Buyer",
            "Global calibration equipment market",
            "Vendors include Example Buyer and Other Instruments. An unrelated company faced a court ruling.",
            "met",
        ),
        (
            "Example Buyer",
            "Regulator announces enforcement measures",
            "The regulator fined Example Buyer after a fraud investigation.",
            "unresolved",
        ),
        (
            "Example Buyer Pte. Ltd.",
            "Regulator announces enforcement measures",
            "The regulator fined Example Buyer Pte. Ltd. for bribery.",
            "unresolved",
        ),
        (
            "Example Buyer Pte. Ltd.",
            "Global calibration equipment market",
            "One vendor is Example Buyer Pte. Ltd. Another company faced a fraud investigation.",
            "met",
        ),
    ],
)
def test_zhihu_excerpt_needs_risk_context_for_matching_name(subject, title, excerpt, expected):
    class Search:
        def zhihu(self, query, limit, *, global_search):
            item = ProviderItem("1", title, "digest", DOCKET, quote=excerpt)
            return ProviderResult("zhihu_global", "ok", "", datetime.now(UTC), [item])

    finding = zhihu_risk_search(Search(), subject)
    assert finding.status == expected
    assert "完成 2/2 个查询" in finding.source.items[0].summary
    assert len(finding.source.items) == (2 if expected == "unresolved" else 1)


@pytest.mark.parametrize("cached_excerpt", [None, "有待人工核对的报道。"])
def test_zhihu_risk_search_reuses_translated_fields_without_skipping_search(cached_excerpt):
    title = "Enforcement action involving Example Buyer"
    excerpt = "The report discusses an enforcement action involving Example Buyer."
    key = news_translation_key(title, excerpt)
    searches = []
    translations = []

    class Search:
        def analysis_ready(self):
            return True

        def zhihu(self, query, limit, *, global_search):
            searches.append(query)
            return ProviderResult("zhihu_global", "ok", "", datetime.now(UTC), [
                ProviderItem("1", title, "digest", DOCKET, quote=excerpt),
            ])

        def analysis_completion(self, _, instructions, content, **kwargs):
            article, = json.loads(content)["articles"]
            translations.append(article)
            return json.dumps({"items": [{"source_key": key, "excerpt_zh": "有待人工核对的报道。"}]})

    finding = zhihu_risk_search(Search(), "Example Buyer", translation_cache={
        key: {"title_zh": "涉及买方的执法行动", "excerpt_zh": cached_excerpt},
    })
    assert searches
    assert finding.status == "unresolved"
    assert finding.source.items[1].title == title
    if cached_excerpt:
        assert not translations
        assert not finding.news_translations
    else:
        assert translations == [{"source_key": key, "title": None, "excerpt": excerpt}]
        assert finding.news_translations[0].excerpt_zh == "有待人工核对的报道。"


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
        def zhihu(self, query, limit, *, global_search):
            return ProviderResult("zhihu_global", "unavailable", "", now, [])

        def analysis_ready(self):
            return False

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
    assert checks["people_adverse_news"].status == "not_applicable"
    assert checks["people_adverse_news"].source is None
    assert "counterparty_person_screening" not in checks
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
        def zhihu(self, query, limit, *, global_search):
            return ProviderResult("zhihu_global", "unavailable", "", now, [])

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


def test_assessment_chooses_followups_for_unresolved_gaps_only():
    now = datetime.now(UTC)

    calls = []

    class Provider:
        def analysis_ready(self):
            return True

        def analysis_completion(self, model, instructions, content, *, schema):
            if "checks" not in schema["properties"]:
                return "{}"
            plan_input = json.loads(content)
            assert "counterparty_identity" in plan_input["unresolved"]
            assert "counterparty_screening" not in plan_input["unresolved"]
            return json.dumps({"checks": [
                {"gap": "counterparty_identity", "action": "search_registry", "query": "Fictional Buyer"},
                {"gap": "market_import", "action": "search_import_notices", "query": "centrifugal pumps"},
                {"gap": "market_export", "action": "ask_trade_details"},
            ]})

        def gleif(self, query, limit):
            calls.append(("gleif", query))
            items = [ProviderItem("candidate", "Fictional Buyer Ltd.", "a" * 64,
                                  "https://www.gleif.org/", metadata={"jurisdiction": "NL"})] if limit > 6 else []
            return ProviderResult("gleif", "ok", "", now, items)

        def eping(self, query, limit):
            calls.append(("eping", query))
            items = [
                ProviderItem("nl-notice", "Dutch pump notice", "b" * 64,
                             "https://epingalert.org/nl", metadata={"notifying_member_code": "NL"}),
                ProviderItem("other-notice", "Other pump notice", "c" * 64,
                             "https://epingalert.org/other", metadata={"notifying_member_code": "SG"}),
            ] if query == "centrifugal pumps" else []
            return ProviderResult("eping", "ok", "", now, items)

        def opensanctions(self, name, limit, jurisdiction=None, *, lei=None):
            return ProviderResult("opensanctions", "no_results", "", now, [])

        def zhihu(self, query, limit, **kwargs):
            return ProviderResult("zhihu", "no_results", "", now, [])

    checks = {check.key: check for check in assess(
        Provider(), "Fictional Buyer Ltd.", "CN", "NL", "industrial transfer pump",
    )}
    assert ("gleif", "Fictional Buyer") in calls
    assert ("eping", "centrifugal pumps") in calls
    assert checks["counterparty_identity"].status == "unresolved"
    assert checks["market_import"].status == "unresolved"
    assert {item.external_id for source in checks["market_import"].additional_sources
            for item in source.items if item.external_id.endswith("notice")} == {"nl-notice"}
    assert "HS" in checks["market_export"].text
