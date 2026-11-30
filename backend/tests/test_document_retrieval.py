import json
from io import BytesIO
from uuid import uuid4

import httpx
import pytest
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.auth import Identity
from app.config import Settings
from app.db.base import Base
from app.db.models import Company, Product, Workspace
from app.errors import APIError
from app.integrations import feishu_workspace_answers as answers
from app.integrations.providers import ProviderClient, ProviderRateLimit
from app.services.product_documents import ingest_product_document


def test_document_selection_defers_on_provider_backoff():
    calls = []

    class Provider:
        def analysis_completion(self, model, *_args, **_kwargs):
            calls.append(model)
            raise ProviderRateLimit("60")

    with pytest.raises(ProviderRateLimit) as error:
        answers._select_documents(Provider(), {}, {}, {})

    assert error.value.retry_after == 60
    assert calls == [answers.ZHIDA_THINKING]


def _pdf(*pages):
    writer = PdfWriter()
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    for lines in pages:
        page = writer.add_blank_page(610, 790)
        page[NameObject("/Resources")] = DictionaryObject(
            {
                NameObject("/Font"): DictionaryObject({NameObject("/F1"): font}),
            }
        )
        contents = DecodedStreamObject()
        rows = " Tj 0 -18 Td ".join(f"({line})" for line in lines) or "()"
        contents.set_data(f"BT /F1 10 Tf 40 740 Td {rows} Tj ET".encode("ascii"))
        page[NameObject("/Contents")] = writer._add_object(contents)
    result = BytesIO()
    writer.write(result)
    return result.getvalue()


@pytest.fixture
def library():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    identity = Identity(uuid4(), uuid4(), "owner", "test")
    with Session(engine) as db:
        maker = Company(id=uuid4(), workspace_id=identity.workspace_id, legal_name="Fixture")
        db.add_all([Workspace(id=identity.workspace_id, name="Fixture"), maker])
        db.flush()
        products = {
            sku: Product(
                id=uuid4(),
                workspace_id=identity.workspace_id,
                manufacturer_company_id=maker.id,
                sku=sku,
                name=f"Fixture pump {sku}",
            )
            for sku in ("AX-160", "AX-180")
        }
        db.add_all(products.values())
        db.flush()

        def add(key, name, *pages, sku="AX-160"):
            return ingest_product_document(
                db,
                identity,
                products[sku].id,
                key,
                name,
                _pdf(*pages),
            )

        add("low", "earlier-report.pdf", ["AX-160 test result: 278 gpm at 80 psi."])
        add("other", "other-model.pdf", ["AX-180 test result: 294 gpm at 100 psi."], sku="AX-180")
        add("guide", "start-guide.pdf", ["Vent the casing and prime the pump before startup."])
        add("calibration", "calibration.pdf", ["Gauge calibration AX-160, range check at 100 psi."])
        current = add(
            "rated",
            "rated-report.pdf",
            ["AX-160 factory test cover"],
            [],
            ["Test procedure"],
            ["AX-160 measured flow: 258 gpm at 100 psi.", "Witnessed endurance run: 47 minutes."],
        )
        yield db, identity, products, add, current


@pytest.mark.parametrize(
    ("terms", "filename", "expected"),
    [
        (["AX-160", "100 psi", "measured flow"], "rated-report.pdf", "258 gpm"),
        (["AX-160", "80 psi"], "earlier-report.pdf", "278 gpm"),
        (["AX-160", "endurance run"], "rated-report.pdf", "47 minutes"),
        (["AX-160", "vent", "prime"], "start-guide.pdf", "Vent the casing"),
    ],
)
def test_workspace_retrieval_ranks_the_page_with_the_result(library, terms, filename, expected):
    db, identity, products, _, _ = library
    sources = answers._knowledge_sources(
        db,
        identity,
        terms,
        documents_only=True,
        product_ids=(products["AX-160"].id,),
    )
    assert sources[0].label == filename
    assert expected in sources[0].evidence.excerpt
    if filename == "rated-report.pdf":
        assert "#page=4" in sources[0].path


def test_schema_only_rollout_searches_existing_pdfs_without_rewriting_them(library):
    db, identity, _, _, current = library
    current.search_text = None
    db.flush()
    sources = answers._knowledge_sources(
        db,
        identity,
        ["endurance run"],
        documents_only=True,
    )
    assert sources[0].evidence.id == current.id
    assert "47 minutes" in sources[0].evidence.excerpt
    assert sources[0].path.endswith("#page=4")
    assert current.search_text is None


def test_private_retrieval_rewrites_and_verifies_current_pdf_passage(library):
    db, identity, products, _, current = library
    calls = []

    def transport(request):
        body = json.loads(request.content)
        calls.append(body)
        found = [
            {
                "DocName": "rated-report.pdf",
                "KnowledgeBaseID": "123",
                "RecallContentID": "rated",
                "Content": [
                    "An older version states 99 minutes.",
                    "Witnessed endurance run: 47 minutes.",
                ],
            },
            {
                "DocName": "other-model.pdf",
                "KnowledgeBaseID": "123",
                "RecallContentID": "other",
                "Content": ["AX-180 test result: 294 gpm at 100 psi."],
            },
            {
                "DocName": "rated-report.pdf",
                "KnowledgeBaseID": "999",
                "Content": ["Witnessed endurance run: 47 minutes."],
            },
        ]
        return httpx.Response(
            200, json={"Code": 0, "Data": {"Items": found if len(calls) > 1 else []}}
        )

    with httpx.Client(transport=httpx.MockTransport(transport)) as http:
        provider = ProviderClient(
            http,
            Settings(
                zhihu_access_secret="test",
                zhihu_knowledge_base_id="123",
                zhihu_knowledge_base_workspace_id=identity.workspace_id,
            ),
        )
        sources = answers._private_knowledge_sources(
            db,
            identity,
            provider,
            "跑了多久",
            ["AX-160", "endurance run"],
            (products["AX-160"].id,),
        )
        assert len(sources) == 1
        assert sources[0].evidence.id == current.id
        assert sources[0].path.endswith("#page=4")
        assert "47 minutes" in sources[0].evidence.excerpt
        assert all(call["KnowledgeBaseIDs"] == ["123"] for call in calls)
        assert "AX-160" in calls[1]["Query"] and "endurance run" in calls[1]["Query"]
        assert not answers._private_knowledge_sources(
            db,
            Identity(uuid4(), uuid4(), "owner", "test"),
            provider,
            "跑了多久",
            ["endurance"],
            (),
        )
        assert len(calls) == 2


def test_exact_conditions_and_similar_product_scope(library):
    db, identity, products, add, _ = library
    add(
        "extended",
        "extended.pdf",
        ["Pump result was 315 gpm at 1200psi, and 305 gpm at 1,200 psi."],
    )
    add("compact", "compact.pdf", ["Pump result was 262 gpm at 100psi."])
    for condition, expected in (
        ("200 psi", set()),
        ("120 psi", set()),
        ("100 psi", {"rated-report.pdf", "compact.pdf", "calibration.pdf"}),
    ):
        sources = answers._knowledge_sources(
            db,
            identity,
            [condition],
            documents_only=True,
            product_ids=(products["AX-160"].id,),
            conditions=[condition],
        )
        assert {source.label for source in sources} == expected
    assert answers._named_products(db, identity, "AX-1600 or AX-180?") == (products["AX-180"].id,)


def test_private_flow_lookup_rejects_a_missing_test_and_buyer_threshold(library):
    db, identity, products, add, _ = library
    pages = {
        "missing-test.pdf": (
            "AX-160 measured 270 gpm at 80 psi. The report does not contain a run at 100 psi."
        ),
        "other-pressure.pdf": "AX-160 measured 270 gpm at 80 psi, below the requested 100 psi.",
        "buyer-threshold.pdf": "AX-160 buyer requires at least 250 gpm at 100 psi net pressure.",
        "retest.pdf": "AX-160 measured water flow of 258 gpm at 100 psi net pressure.",
    }
    for filename, excerpt in pages.items():
        add(filename, filename, [excerpt])

    def respond(_request):
        return httpx.Response(200, json={"Code": 0, "Data": {"Items": [
            {"KnowledgeBaseID": "123", "DocName": name, "Content": [excerpt]}
            for name, excerpt in pages.items()
        ]}})

    with httpx.Client(transport=httpx.MockTransport(respond)) as http:
        provider = ProviderClient(http, Settings(
            zhihu_access_secret="test", zhihu_knowledge_base_id="123",
            zhihu_knowledge_base_workspace_id=identity.workspace_id,
        ))
        results = answers._private_knowledge_sources(
            db, identity, provider, "AX-160 在 100 psi 下的实测流量",
            ["AX-160", "measured water flow"], (products["AX-160"].id,),
            conditions=["100 psi"],
        )
    assert [source.label for source in results] == ["retest.pdf"]


def test_general_question_discovery_filters_off_topic_and_uses_public_search(library):
    db, identity, _, _, _ = library
    calls = []

    def respond(request):
        calls.append(request.url.path)
        assert request.url.params["Query"] == "出口报关"
        items = ([{"Title": "怎么选实木家具？", "Url": "https://www.zhihu.com/question/123"}]
                 if request.url.path.endswith("question_recommendations") else [{
                     "Title": "出口报关需要哪些单据",
                     "Url": "https://www.zhihu.com/question/456",
                     "ContentText": "出口报关单据清单。",
                 }])
        return httpx.Response(200, json={"Code": 0, "Data": {"Items": items}})

    with httpx.Client(transport=httpx.MockTransport(respond)) as http:
        provider = ProviderClient(http, Settings(zhihu_access_secret="test"))
        question = "出口报关这块，有什么问题值得先了解？"
        plan = answers.plan_workspace_question(provider, question, False, allow_workspace_action=True)
        answer = answers.answer_workspace(db, identity, provider, question, plan=plan)
        assert [source.path for source in answer.sources] == ["https://www.zhihu.com/question/456"]
    assert calls == ["/api/v1/user/question_recommendations", "/api/v1/content/zhihu_search"]


def test_norway_import_question_returns_official_guidance_without_zhida(library):
    db, identity, _, _, _ = library
    calls = []

    def respond(request):
        calls.append(request.url.path)
        return httpx.Response(200, json={"Code": 0, "Data": {"Items": []}})

    with httpx.Client(transport=httpx.MockTransport(respond)) as http:
        provider = ProviderClient(http, Settings(zhihu_access_secret="test"))
        question = "请用知乎查一下挪威进口工业泵，应让当地报关行确认哪些申报资料？"
        plan = answers.plan_workspace_question(
            provider, question, True, allow_workspace_action=True,
        )
        answer = answers.answer_workspace(db, identity, provider, question, plan=plan)
    assert calls == ["/api/v1/content/zhihu_search"]
    assert "TVINN" in answer.text
    assert answer.sources[0].path.startswith("https://www.toll.no/en/corporate/import/")


def test_latest_version_and_scan_only(library):
    db, identity, products, add, old = library
    current = add(
        "rated", "rated-report.pdf", ["Updated procedure"], ["Witnessed endurance run: 63 minutes."]
    )
    assert current.version == old.version + 1
    scope = (products["AX-160"].id,)
    sources = answers._knowledge_sources(
        db,
        identity,
        ["endurance run"],
        documents_only=True,
        product_ids=scope,
    )
    assert sources[0].evidence.id == current.id
    assert "63 minutes" in sources[0].evidence.excerpt
    assert all(source.evidence.id != old.id for source in sources)
    with pytest.raises(APIError) as exc:
        add("scan", "scan-only.pdf", [], [])
    assert exc.value.code == "document_text_required"

    def transport(_request):
        return httpx.Response(
            200,
            json={
                "Code": 0,
                "Data": {
                    "Items": [
                        {
                            "KnowledgeBaseID": "123",
                            "DocName": "rated-report.pdf",
                            "Content": ["Witnessed endurance run: 47 minutes."],
                        }
                    ]
                },
            },
        )

    with httpx.Client(transport=httpx.MockTransport(transport)) as http:
        provider = ProviderClient(
            http,
            Settings(
                zhihu_access_secret="test",
                zhihu_knowledge_base_id="123",
                zhihu_knowledge_base_workspace_id=identity.workspace_id,
            ),
        )
        assert not answers._private_knowledge_sources(
            db,
            identity,
            provider,
            "How long did it run?",
            ["endurance run"],
            scope,
        )


def test_private_uses_matching_page_and_preserves_conditions_in_rewrite(library):
    db, identity, products, add, _ = library
    add(
        "repeat",
        "repeat.pdf",
        ["Pressure gauge inspected for the factory on the second bench."],
        ["Later factory check logged 245 gpm at 140psi under net pressure."],
    )
    requests = []

    def transport(request):
        requests.append(json.loads(request.content)["Query"])
        contents = ["Pressure gauge inspected for the factory on the second bench."]
        if len(requests) > 1:
            contents.append("Later factory check logged 245 gpm at 140psi under net pressure.")
        return httpx.Response(
            200,
            json={
                "Code": 0,
                "Data": {
                    "Items": [
                        {
                            "KnowledgeBaseID": "123",
                            "DocName": "repeat.pdf",
                            "Content": contents,
                        }
                    ]
                },
            },
        )

    with httpx.Client(transport=httpx.MockTransport(transport)) as http:
        provider = ProviderClient(
            http,
            Settings(
                zhihu_access_secret="test",
                zhihu_knowledge_base_id="123",
                zhihu_knowledge_base_workspace_id=identity.workspace_id,
            ),
        )
        results = answers._private_knowledge_sources(
            db,
            identity,
            provider,
            "AX-160 at 140 psi please?",
            ["factory check"],
            (products["AX-160"].id,),
            conditions=["140 psi"],
            search_query="factory flow report",
        )
    assert requests == ["AX-160 at 140 psi please?", "140 psi AX-160 factory flow report"]
    assert len(results) == 1 and "245 gpm" in results[0].evidence.excerpt
    assert results[0].path.endswith("#page=2")


def test_long_page_surfaces_the_required_result(library):
    db, identity, products, add, _ = library
    add(
        "long",
        "long.pdf",
        ["pressure gauge filler section with no reading"] * 90
        + ["Final measured pressure gauge result at 135 psi: flow was 242 gpm."],
    )
    sources = answers._knowledge_sources(
        db,
        identity,
        ["pressure gauge"],
        product_ids=(products["AX-160"].id,),
        documents_only=True,
        conditions=["135 psi"],
    )
    assert len(sources) == 1
    assert "242 gpm" in sources[0].evidence.excerpt


@pytest.mark.parametrize("website", [False, True])
def test_file_question_can_recover_a_local_page_through_private_search(library, monkeypatch, website):
    db, identity, _, _, current = library
    plans = []

    def choose_document(_provider, request, _schema, refs):
        plans.append(request)
        return tuple(refs.values())

    monkeypatch.setattr(answers, "_select_documents", choose_document)

    def transport(request):
        if website:
            assert json.loads(request.content)["Query"] == "witnessed endurance report"
        return httpx.Response(
            200,
            json={
                "Code": 0,
                "Data": {
                    "Items": [
                        {
                            "KnowledgeBaseID": "123",
                            "DocName": "rated-report.pdf",
                            "Content": ["Witnessed endurance run: 47 minutes."],
                        }
                    ]
                },
            },
        )

    plan = answers.WorkspaceQuery(
        sources=["knowledge"],
        terms=["耐久测试记录"],
        document_focus=True,
        file_lookup="one",
        portfolio=False,
        date_order="updated",
        private_search_query="witnessed endurance report",
    )
    with httpx.Client(transport=httpx.MockTransport(transport)) as http:
        provider = ProviderClient(
            http,
            Settings(
                zhihu_access_secret="test",
                zhihu_knowledge_base_id="123",
                zhihu_knowledge_base_workspace_id=identity.workspace_id,
            ),
        )
        result = answers.answer_workspace(
            db, identity, provider, "耐久测试记录发一下", plan=plan, structured_progress=website,
        )
    assert "找到这份文件" in result.text
    if website:
        assert not plans
    else:
        assert len(plans) == 1 and len(plans[0]["candidates"]) == 1
    assert result.sources[0].evidence.id == current.id
    assert result.sources[0].path.endswith("?preview=true#page=4")


@pytest.mark.parametrize("document_focus", [False, True])
def test_document_fact_cites_the_page_with_the_answer(library, document_focus):
    db, identity, _, _, current = library
    operations = []

    def transport(request):
        if request.url.path.endswith("/knowledge/search"):
            operations.append("private retrieval")
            return httpx.Response(
                200,
                json={
                    "Code": 0,
                    "Data": {
                        "Items": [
                            {
                                "KnowledgeBaseID": "123",
                                "DocName": "rated-report.pdf",
                                "Content": ["Witnessed endurance run: 47 minutes."],
                            }
                        ]
                    },
                },
            )
        operations.append("answer")
        message = json.loads(request.content)["messages"][0]["content"]
        body = json.loads(message.split("\n\n<input_json>\n")[1].removesuffix("\n</input_json>"))
        matching = next(
            (item["ref"] for item in body["sources"] if "47 minutes" in item["excerpt"]),
            None,
        )
        result = {
            "summary": "实测耐久试验持续了 47 分钟。" if matching else "抱歉，我无法回答这个问题。",
            "source_refs": [matching] if matching else [],
            "suggestions": [],
        }
        return httpx.Response(
            200,
            json={
                "choices": [{"finish_reason": "stop", "message": {"content": json.dumps(result)}}],
            },
        )

    plan = answers.WorkspaceQuery(
        sources=["knowledge"],
        terms=["AX-160", "耐久试验"],
        document_focus=document_focus,
        private_search_query="AX-160 witnessed endurance run" if document_focus else None,
        portfolio=False,
        date_order="updated",
    )
    with httpx.Client(transport=httpx.MockTransport(transport)) as http:
        provider = ProviderClient(
            http,
            Settings(
                _env_file=None,
                zhihu_access_secret="test",
                zhihu_knowledge_base_id="123",
                zhihu_knowledge_base_workspace_id=identity.workspace_id,
            ),
        )
        result = answers.answer_workspace(
            db, identity, provider, "AX-160 耐久试验跑了多久？", plan=plan
        )
    assert operations[0] == operations[-1] == "answer"
    assert ("private retrieval" in operations) is not document_focus
    assert "47 分钟" in result.text
    assert str(current.id) in result.sources[0].path
    assert result.sources[0].path.endswith("#page=4")


def test_private_provider_unavailable_returns_no_unverified_link(library):
    db, identity, products, _, _ = library

    def transport(_request):
        return httpx.Response(503)

    with httpx.Client(transport=httpx.MockTransport(transport)) as http:
        provider = ProviderClient(
            http,
            Settings(
                zhihu_access_secret="test",
                zhihu_knowledge_base_id="123",
                zhihu_knowledge_base_workspace_id=identity.workspace_id,
            ),
        )
        assert not answers._private_knowledge_sources(
            db,
            identity,
            provider,
            "Need repeatable endurance results",
            ["endurance"],
            (products["AX-160"].id,),
        )
