# ruff: noqa: F811
from types import SimpleNamespace
from uuid import uuid4

from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity
from app.config import Settings
from app.integrations import feishu_workspace_answers as answers
from app.services.conversation_worker import process_one
from tests.test_api_postgres import client, test_database  # noqa: F401


def test_website_recorded_query_asks_for_deal_then_keeps_choice(client, test_database):
    titles = [f"Duisburg {uuid4().hex[:8]}", f"Emden {uuid4().hex[:8]}"]
    targets = {}
    for title in titles:
        response = client.post(
            "/api/v1/deals",
            json={
                "lead": {
                    "submission_id": str(uuid4()),
                    "title": title,
                    "market": "Germany",
                    "counterparty_name": f"{title} purchaser",
                    "counterparty_role": "buyer",
                }
            },
        )
        assert response.status_code == 201
        targets[title] = f"/twins/{response.json()['id']}"

    origin = "/api/v1/chat/conversations"
    chat = client.post(f"{origin}/new-home").json()["id"]
    provider = SimpleNamespace(analysis_ready=lambda: False)

    def ask(text):
        received = client.post(
            f"{origin}/{chat}/messages",
            data={
                "text": text,
                "request_id": str(uuid4()),
            },
        )
        assert received.status_code == 202
        with test_database.factory() as db:
            assert process_one(
                db, Settings(), provider, position=received.json()["items"][-1]["position"]
            )
        return client.get(f"{origin}/{chat}").json()["items"][-1]

    first = ask("What should we do next for the German deal?")
    assert "Which one" in first["content"]
    assert set(titles) <= {choice["value"] for choice in first["details"]["choices"]}
    selected = ask(titles[0])
    assert titles[0] in selected["content"]
    assert [source["url"] for source in selected["details"]["sources"]] == [targets[titles[0]]]


def test_explicit_public_packing_lookup_uses_real_eligible_citations_only(test_database):
    class SearchOnly:
        def zhihu(self, topic, limit):
            assert topic == "ISPM 15 胶合板 木质包装 底脚"
            assert limit == 3
            return SimpleNamespace(
                items=[
                    SimpleNamespace(
                        source_url="https://www.zhihu.com/answer/1",
                        quote="ISPM 15: hardwood runners need review.",
                        title="木包装",
                    ),
                    SimpleNamespace(
                        source_url="https://www.zhihu.com/answer/2",
                        quote="Packing tape for exhibits.",
                        title="包装带",
                    ),
                    SimpleNamespace(
                        source_url="https://unrelated.example.com/answer/3",
                        quote="ISPM 15 and plywood",
                        title="Unverified",
                    ),
                ]
            )

    question = "胶合板箱的底脚材料不清楚。帮我用知乎查国际木包装规则。"
    provider = SearchOnly()
    plan = answers.plan_workspace_question(provider, question, False, allow_workspace_action=True)
    actor = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "local-demo-user")
    with test_database.factory() as db:
        response = answers.answer_workspace(db, actor, provider, question, plan=plan)
    assert "底脚材质未确认" in response.text
    assert [source.path for source in response.sources] == ["https://www.zhihu.com/answer/1"]


def test_website_german_research_links_authority_and_relevant_zhihu_only(test_database):
    class SearchOnly:
        def zhihu(self, topic, limit):
            assert topic == answers.DE_MACHINE_TOPIC
            assert limit == 5
            return SimpleNamespace(items=[
                SimpleNamespace(
                    source_url="https://www.zhihu.com/answer/1",
                    quote="EU 2023/1230 replaces the directive in 2027.",
                    title="EU machinery",
                ),
                SimpleNamespace(
                    source_url="https://www.zhihu.com/answer/2",
                    quote="Pump supply in 2027.",
                    title="Unrelated pumps",
                ),
            ])

    provider = SearchOnly()
    question = "Bitte auf Zhihu recherchieren, wann die neue EU-Maschinenverordnung gilt."
    plan = answers.plan_workspace_question(provider, question, True, allow_workspace_action=True)
    actor = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "local-demo-user")
    with test_database.factory() as db:
        reply = answers.answer_workspace(db, actor, provider, question, plan=plan)
    assert "20. Januar 2027" in reply.text
    assert [source.path for source in reply.sources] == [
        "https://single-market-economy.ec.europa.eu/sectors/mechanical-engineering/machinery_en",
        "https://www.zhihu.com/answer/1",
    ]
