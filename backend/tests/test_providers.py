import json
from datetime import UTC, datetime

import httpx
import pytest
from pydantic import SecretStr

from app.config import Settings
from app.integrations.providers import ProviderClient, UpstreamError


def providers(handler, **settings):
    return ProviderClient(
        httpx.Client(transport=httpx.MockTransport(handler)),
        Settings(_env_file=None, **settings),
    )


def test_disabling_zhida_preserves_zhihu_search_and_question_discovery():
    requests = []

    def respond(request):
        requests.append(request.url.path)
        return httpx.Response(200, json={"Code": 0, "Data": {"Items": []}})

    client = providers(respond, zhida_enabled=False, zhihu_access_secret=SecretStr("search-key"))

    assert not client.analysis_ready()
    with pytest.raises(UpstreamError, match="analysis is disabled or unconfigured"):
        client.zhida_completion("zhida-fast-1p5", "Answer", "Hello")
    client.zhihu("木质包装", 3)
    client.zhihu_questions("木质包装", 3)
    assert requests == ["/api/v1/content/zhihu_search", "/api/v1/user/question_recommendations"]


def test_ted_preserves_notice_provenance_and_explicit_deadline():
    def respond(request):
        assert request.url.host == "api.ted.europa.eu"
        assert json.loads(request.content)["query"] == 'FT ~ "flow meter"'
        return httpx.Response(
            200,
            json={
                "notices": [
                    {
                        "publication-number": "123456-2026",
                        "notice-title": {"eng": "Flow meter supply", "ita": "Misuratori"},
                        "buyer-name": {"ita": ["Azienda Acqua"]},
                        "buyer-country": ["ITA"],
                        "publication-date": "2026-06-02+02:00",
                        "deadline-receipt-tender-date-lot": ["2040-07-01+02:00"],
                        "deadline-receipt-tender-time-lot": ["12:30:00+02:00"],
                        "identifier-lot": ["LOT-0001"],
                    }
                ],
                "timedOut": False,
            },
        )

    result = providers(respond).ted("flow meter", 3)
    assert result.status == "ok"
    notice = result.items[0]
    assert notice.title == "Flow meter supply"
    assert notice.buyer_label == "Azienda Acqua"
    assert notice.market == "ITA"
    assert notice.source_url == "https://ted.europa.eu/en/notice/-/detail/123456-2026"
    assert notice.published_at == datetime(2026, 6, 1, 22, tzinfo=UTC)
    assert notice.deadline_at == datetime(2040, 7, 1, 10, 30, tzinfo=UTC)


def test_ted_timeout_and_malformed_payload_are_not_empty_searches():
    for payload in ({"notices": [], "timedOut": True}, {"unexpected": []}):
        result = providers(lambda _: httpx.Response(200, json=payload)).ted("meters", 3)
        assert result.status == "unavailable"


def test_ted_exact_publication_number_search_includes_historical_notices():
    def respond(request):
        body = json.loads(request.content)
        assert body["query"] == "publication-number = 79848-2025"
        assert body["scope"] == "ALL"
        return httpx.Response(200, json={"notices": []})

    result = providers(respond).ted("79848-2025", 3)
    assert result.status == "no_results"


def test_ted_does_not_join_unscoped_deadline_parts_from_multiple_lots():
    notice = {
        "publication-number": "79848-2025",
        "notice-title": {"hun": "Mérőeszközök"},
        "official-language": ["HUN"],
        "identifier-lot": ["LOT-0001", "LOT-0002"],
        "deadline-receipt-tender-date-lot": ["2040-07-01+02:00"],
        "deadline-receipt-tender-time-lot": ["12:30:00+02:00"],
        "selection-criterion-description-lot": {"hun": ["Műszaki követelmény"]},
    }
    result = providers(lambda _: httpx.Response(200, json={"notices": [notice]})).ted(
        "79848-2025", 1
    )
    item = result.items[0]
    assert item.deadline_at is None
    assert item.deadline_date is None
    assert item.metadata["official_languages"] == ["HUN"]
    assert item.metadata["selection_criterion_excerpts"] == {"hun": ["Műszaki követelmény"]}


def test_gleif_name_candidate_carries_lei_and_registration_without_proving_authority():
    def respond(request):
        assert request.url.params["filter[fulltext]"] == "Azienda Acqua"
        return httpx.Response(
            200,
            json={
                "data": [
                    {
                        "id": "5299005D0QVF1YVABV06",
                        "attributes": {
                            "entity": {
                                "legalName": {"name": "Azienda Acqua S.p.A."},
                                "jurisdiction": "IT",
                                "registeredAs": "RM/12",
                                "registeredAt": {"id": "RA000407"},
                            }
                        },
                    }
                ]
            },
        )

    result = providers(respond).gleif("Azienda Acqua", 3)
    assert result.status == "ok"
    evidence = result.items[0]
    assert evidence.source_url == "https://api.gleif.org/api/v1/lei-records/5299005D0QVF1YVABV06"
    assert "RM/12" in evidence.summary
    assert "IT" in evidence.summary
    assert "candidate" in result.message.lower()


def test_unconfigured_screening_never_requests_provider_or_reports_clearance():
    def respond(_):
        raise AssertionError("Unconfigured screening made an external request")

    result = providers(respond, opensanctions_api_key=None).opensanctions("Azienda Acqua", 3)
    assert result.status == "not_configured"
    assert result.items == []


def test_screening_distinguishes_candidates_empty_result_and_failed_subquery():
    def respond(request):
        assert request.headers["Authorization"] == "ApiKey test-placeholder"
        assert request.url.path == "/match/sanctions"
        assert json.loads(request.content)["queries"]["subject"]["properties"] == {
            "name": ["Azienda Acqua"],
            "jurisdiction": ["IT"],
        }
        return httpx.Response(
            200,
            json={
                "responses": {
                    "subject": {
                        "status": 200,
                        "results": [
                            {
                                "id": "test-record-01",
                                "caption": "Azienda Acqua",
                                "datasets": ["test_watchlist"],
                                "properties": {"topics": ["sanction"], "alias": ["A. Acqua"]},
                                "score": 0.84,
                                "match": False,
                            }
                        ],
                    }
                }
            },
        )

    config = {"opensanctions_api_key": SecretStr("test-placeholder")}
    result = providers(respond, **config).opensanctions("Azienda Acqua", 3, "IT")
    assert result.status == "ok"
    assert result.items[0].source_url == "https://www.opensanctions.org/entities/test-record-01/"
    assert "test_watchlist" in result.items[0].summary
    assert "0.84" in result.items[0].summary
    assert "A. Acqua" in result.items[0].summary
    for code, status in [(200, "no_results"), (503, "unavailable")]:
        response = {"responses": {"subject": {"status": code, "results": []}}}
        empty = providers(lambda _: httpx.Response(200, json=response), **config)
        assert empty.opensanctions("Azienda Acqua", 3).status == status


def test_screening_accepts_omitted_success_status_in_live_api():
    payload = {
        "limit": 1,
        "responses": {
            "subject": {
                "results": [],
                "total": {"value": 0, "relation": "eq"},
                "query": {"schema": "Organization", "properties": {"name": ["Example"]}},
            }
        },
    }
    client = providers(
        lambda _: httpx.Response(200, json=payload),
        opensanctions_api_key=SecretStr("test-placeholder"),
    )
    assert client.opensanctions("Example", 1).status == "no_results"


def test_zhihu_uses_documented_get_contract_and_retains_original_link():
    def respond(request):
        assert request.headers["Authorization"] == "Bearer test-placeholder"
        assert len(request.headers["X-Request-Timestamp"]) == 10
        assert request.url.path == "/api/v1/content/zhihu_search"
        assert dict(request.url.params) == {"Query": "出口 水表", "Count": "3"}
        return httpx.Response(
            200,
            json={
                "Code": 0,
                "Data": {
                    "Items": [
                        {
                            "ContentID": "123456",
                            "Title": "出口水表",
                            "ContentText": "<em>水表</em>行业观察",
                            "Url": "https://zhuanlan.zhihu.com/p/123456?utm_source=test",
                            "AuthorName": "作者",
                            "EditTime": 1710000000,
                        }
                    ]
                },
            },
        )

    result = providers(respond, zhihu_access_secret=SecretStr("test-placeholder")).zhihu(
        "出口 水表", 3
    )
    assert result.status == "ok"
    assert result.items[0].source_url == "https://zhuanlan.zhihu.com/p/123456?utm_source=test"
    assert result.items[0].quote == "水表行业观察"
    assert result.items[0].published_at is None  # Provider date may actually be an edit date.


def test_zhihu_global_keeps_successful_response_with_http_only_article():
    items = [
        {"Title": "Contact name in government record", "Url": "http://example.gov/record"},
        {"Title": "Secure article", "Url": "https://example.org/news"},
    ]
    raw = {"Code": 0, "Data": {"Items": items}}
    result = providers(
        lambda request: httpx.Response(200, json=raw),
        zhihu_access_secret=SecretStr("test-secret"),
    ).zhihu("contact name", 6, global_search=True)
    assert result.status == "ok"
    assert [item.source_url for item in result.items] == [None, items[1]["Url"]]
    assert result.response == raw


@pytest.mark.parametrize("data", [{}, {"Items": [None]}])
def test_zhihu_global_does_not_treat_unreadable_results_as_a_clean_search(data):
    client = providers(
        lambda request: httpx.Response(200, json={"Code": 0, "Data": data}),
        zhihu_access_secret=SecretStr("test-secret"),
    )
    assert client.zhihu("contact name", 6, global_search=True).status == "unavailable"


def test_zhihu_rag_search_is_confined_to_the_configured_knowledge_base():
    def respond(request):
        assert request.url.path == "/api/v1/knowledge/search"
        assert json.loads(request.content) == {
            "Query": "Tender references",
            "KnowledgeBaseIDs": ["123456"],
            "Limit": 3,
        }
        return httpx.Response(
            200,
            json={
                "Code": 0,
                "Data": {
                    "Items": [
                        {
                            "KnowledgeBaseID": "123456",
                            "DocName": "Review notes",
                            "RecallContentID": "doc-01",
                            "OriginUrl": "https://example.test/internal.pdf?authorization=secret",
                            "Content": ["First excerpt.", "Second excerpt."],
                        }
                    ],
                },
            },
        )

    result = providers(
        respond, zhida_enabled=False, zhihu_access_secret=SecretStr("test-placeholder"),
        zhihu_knowledge_base_id="123456",
    ).zhihu_rag("Tender references", 3)
    assert result.status == "ok"
    assert result.items[0].quote == "First excerpt."
    assert result.items[0].external_id == "doc-01"
    assert result.items[0].source_url is None
    assert result.items[0].locator == "Knowledge base 123456 · document-level excerpt"


def test_eping_maps_notices_and_untitled_addenda_with_official_document_links():
    def respond(request):
        assert request.method == "GET"
        assert request.url.host == "api.wto.org"
        assert request.url.path == "/eping/notifications/search"
        assert request.headers["Ocp-Apim-Subscription-Key"] == "test-placeholder"
        assert dict(request.url.params) == {
            "language": "1",
            "freeText": "water meters",
            "page": "1",
            "pageSize": "2",
        }
        return httpx.Response(
            200,
            json={
                "items": [
                    {
                        "id": "12345",
                        "area": "TBT",
                        "notificationType": "Regular notification",
                        "distributionDate": "2026-06-02T00:00:00Z",
                        "documentSymbol": " G/TBT/N/USA/1234",
                        "notifyingMember": "United States of America",
                        "notifyingMemberCode": "C840",
                        "title": "Sample instrument notice",
                        "description": "&lt;p&gt;The notice describes a review.&lt;/p&gt;",
                        "productsFreeText": "Meter instruments",
                        "dolLink": "G\\TBTN26\\USA1234.pdf",
                        "notifiedDocumentLink": "",
                    },
                    {
                        "id": "23456",
                        "area": "TBT",
                        "notificationType": "Addendum to Regular Notification",
                        "distributionDate": "2026-09-02T00:00:00Z",
                        "documentSymbol": " G/TBT/N/USA/1234/Add.1",
                        "title": None,
                        "description": None,
                        "dolLink": "G\\TBTN26\\USA1234A1.pdf",
                    },
                ],
                "currentPage": 1,
                "pageSize": 2,
                "totalCount": 2,
            },
        )

    result = providers(respond, WTO_API_KEY=SecretStr("test-placeholder")).eping("water meters", 2)
    assert result.status == "ok"
    notice, addendum = result.items
    assert notice.external_id == "12345"
    assert notice.quote == "The notice describes a review."
    assert notice.published_at == datetime(2026, 6, 2, tzinfo=UTC)
    assert notice.source_url == (
        "https://eping.wto.org/en/DOL/GetDocument?dolLink=G%2FTBTN26%2FUSA1234&notificationId=12345"
    )
    assert notice.metadata["notifying_member_code"] == "C840"
    assert addendum.title == "G/TBT/N/USA/1234/Add.1"


def test_eping_distinguishes_missing_credentials_empty_results_and_invalid_response():
    def fail_if_called(_):
        raise AssertionError("Unconfigured ePing must avoid external requests")

    assert providers(fail_if_called, WTO_API_KEY=None).eping("test", 1).status == "not_configured"
    for code, body, expected in [
        (200, {"items": []}, "no_results"),
        (200, {"items": None}, "unavailable"),
        (401, {"message": "Access denied"}, "unavailable"),
    ]:
        client = providers(
            lambda _: httpx.Response(code, json=body),
            WTO_API_KEY=SecretStr("test-placeholder"),
        )
        assert client.eping("test", 1).status == expected


def test_zhida_uses_backup_until_next_beijing_quota_day(monkeypatch):
    from datetime import date

    today = date(2026, 11, 21)
    monkeypatch.setattr("app.integrations.providers._zhihu_quota_day", lambda: today)
    requests = []
    def respond(request):
        secret = request.headers["Authorization"]
        requests.append(secret)
        if secret == "Bearer chat-primary" and today.day == 21:
            return httpx.Response(429, json={"error": {"code": "insufficient_quota"}})
        if secret == "Bearer chat-backup":
            return httpx.Response(200, json={"Code": 30002})
        return httpx.Response(200, json={"choices": [
            {"finish_reason": "stop", "message": {"content": "你好"}}
        ]})

    client = providers(respond, zhihu_access_secret=SecretStr("chat-primary"),
                       zhihu_backup_access_secret=SecretStr("chat-backup"),
                       zhihu_second_backup_access_secret=SecretStr("chat-second-backup"))
    assert client.zhida_completion("zhida-fast-1p5", "Greet", "hello") == "你好"
    # Separate provider instances in the same worker reuse the quota result.
    assert ProviderClient(client.client, client.settings).zhida_completion(
        "zhida-thinking-1p5", "Greet", "hello"
    ) == "你好"
    today = date(2026, 11, 22)
    assert client.zhida_completion("zhida-fast-1p5", "Greet", "hello") == "你好"
    assert requests == [
        "Bearer chat-primary", "Bearer chat-backup", "Bearer chat-second-backup",
        "Bearer chat-second-backup", "Bearer chat-primary",
    ]


def test_zhihu_quota_failover_is_scoped_to_the_exhausted_capability(monkeypatch):
    from datetime import date

    monkeypatch.setattr("app.integrations.providers._zhihu_quota_day", lambda: date(2026, 11, 21))
    requests = []
    def respond(request):
        secret = request.headers["Authorization"]
        endpoint = request.url.path.rsplit("/", 1)[-1]
        requests.append((endpoint, secret))
        exhausted = endpoint == "global_search" and secret == "Bearer search-primary"
        return httpx.Response(200, json={"Code": 30002 if exhausted else 0, "Data": {"Items": []}})

    client = providers(respond, zhihu_access_secret=SecretStr("search-primary"),
                       zhihu_backup_access_secret=SecretStr("search-backup"))
    assert client.zhihu("test", 1, global_search=True).status == "no_results"
    assert client.zhihu("test", 1).status == "no_results"
    assert requests == [
        ("global_search", "Bearer search-primary"),
        ("global_search", "Bearer search-backup"),
        ("zhihu_search", "Bearer search-primary"),
    ]


def test_private_knowledge_never_uses_the_reply_backup(monkeypatch):
    from datetime import date

    monkeypatch.setattr("app.integrations.providers._zhihu_quota_day", lambda: date(2026, 11, 24))
    requests = []

    def respond(request):
        token = request.headers["Authorization"]
        requests.append((request.url.path, token))
        if request.url.path.endswith("/knowledge/search"):
            return httpx.Response(200, json={"Code": 30002})
        if token == "Bearer private-owner":
            return httpx.Response(429, json={"error": {"code": "insufficient_quota"}})
        return httpx.Response(200, json={
            "choices": [{"finish_reason": "stop", "message": {"content": "你好"}}],
        })

    client = providers(
        respond,
        zhihu_access_secret=SecretStr("private-owner"),
        zhihu_backup_access_secret=SecretStr("reply-backup"),
        zhihu_knowledge_base_id="123456",
    )
    assert client.zhihu_rag("test", 1).status == "unavailable"
    assert client.zhida_completion("zhida-fast-1p5", "Greet", "hello") == "你好"
    assert requests == [
        ("/api/v1/knowledge/search", "Bearer private-owner"),
        ("/v1/chat/completions", "Bearer private-owner"),
        ("/v1/chat/completions", "Bearer reply-backup"),
    ]

    backup_only = providers(
        respond,
        zhihu_backup_access_secret=SecretStr("reply-backup"),
        zhihu_second_backup_access_secret=SecretStr("reply-second-backup"),
        zhihu_knowledge_base_id="123456",
    )
    assert backup_only.zhihu_rag("test", 1).status == "not_configured"
    assert len(requests) == 3


def test_zhihu_transient_rate_limit_keeps_existing_retry_behavior():
    from app.integrations.providers import ProviderRateLimit
    import pytest

    requests = []
    def respond(request):
        requests.append(request.headers["Authorization"])
        return httpx.Response(429, headers={"Retry-After": "45"})

    client = providers(respond, zhihu_access_secret=SecretStr("throttle-primary"),
                       zhihu_backup_access_secret=SecretStr("throttle-backup"))
    with pytest.raises(ProviderRateLimit) as error:
        client.zhihu("test", 1, global_search=True, defer_rate_limit=True)
    assert error.value.retry_after == 45
    assert requests == ["Bearer throttle-primary"]


def test_ambiguous_zhida_throttle_uses_daily_quota_and_keeps_search_available(monkeypatch):
    from datetime import UTC, date, datetime

    today = date(2026, 11, 29)
    monkeypatch.setattr("app.integrations.providers._zhihu_quota_day", lambda: today)
    calls = []

    def respond(request):
        endpoint = request.url.path
        calls.append(endpoint)
        if endpoint == "/api/v1/quota":
            assert request.url.params["APIIDs"] == "zhida_openai"
            return httpx.Response(200, json={"Code": 0, "Data": [
                {"APIID": "zhida_openai", "RemainingQuota": 0},
            ]})
        if endpoint.endswith("zhihu_search"):
            return httpx.Response(200, json={"Code": 0, "Data": {"Items": []}})
        return httpx.Response(200, json={"Code": 30001})

    client = providers(respond, zhihu_access_secret=SecretStr("ambiguous-daily-quota"))
    from app.integrations.providers import ProviderQuotaExceeded

    for _ in range(2):
        with pytest.raises(ProviderQuotaExceeded):
            client.zhida_completion("zhida-fast-1p5", "Greet", "hello")
    with monkeypatch.context() as scoped:
        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return datetime(2026, 11, 29, 10, tzinfo=UTC).astimezone(tz)
        scoped.setattr("app.integrations.providers.datetime", Clock)
        assert client.zhihu_retry_at("zhida_openai") == datetime(2026, 11, 29, 16, tzinfo=UTC)
    assert client.zhihu("test", 1).status == "no_results"
    assert calls == ["/v1/chat/completions", "/api/v1/quota", "/api/v1/content/zhihu_search"]


def test_zhida_retry_after_prevents_calls_until_cooldown_ends(monkeypatch):
    from datetime import UTC, datetime, timedelta

    from app.integrations.providers import ProviderRateLimit

    now = datetime(2026, 11, 29, 10, tzinfo=UTC)

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return now.astimezone(tz)

    monkeypatch.setattr("app.integrations.providers.datetime", Clock)
    calls = []

    def respond(request):
        calls.append(request.url.path)
        if len(calls) == 1:
            return httpx.Response(429, headers={"Retry-After": "90"})
        return httpx.Response(200, json={"choices": [
            {"finish_reason": "stop", "message": {"content": "你好"}},
        ]})

    client = providers(respond, zhihu_access_secret=SecretStr("transient-model-throttle"))
    for _ in range(2):
        with pytest.raises(ProviderRateLimit):
            client.zhida_completion("zhida-fast-1p5", "Greet", "hello")
    assert client.zhihu_retry_at("zhida_openai") == now + timedelta(seconds=90)
    assert calls == ["/v1/chat/completions"]
    now += timedelta(seconds=91)
    assert client.zhida_completion("zhida-fast-1p5", "Greet", "hello") == "你好"
    assert calls == ["/v1/chat/completions", "/v1/chat/completions"]
