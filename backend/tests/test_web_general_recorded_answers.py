# ruff: noqa: F811
from datetime import timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity
from app.config import Settings
from app.db.models import Deal, Opportunity, utc_now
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


def test_website_priority_request_ranks_three_recorded_deadlines(client, test_database):
    group = f"Priority {uuid4().hex[:8]}"
    names = [f"{group} {index}" for index in range(3)]
    for days, name in zip((3, 1, 2), names, strict=True):
        created = client.post("/api/v1/deals", json={"lead": {
            "submission_id": str(uuid4()), "title": name, "market": "Germany",
            "counterparty_name": f"{name} purchaser", "counterparty_role": "buyer",
        }})
        assert created.status_code == 201
        with test_database.factory.begin() as db:
            deal = db.get(Deal, UUID(created.json()["id"]))
            db.get(Opportunity, deal.opportunity_id).deadline_at = utc_now() + timedelta(days=days)

    question = f"{group} 这组商机，我今天只有半小时，先处理哪三件事？各说一句原因。"
    provider = SimpleNamespace(analysis_ready=lambda: False)
    plan = answers.plan_workspace_question(provider, question, False, allow_workspace_action=True)
    assert plan.lookup == "priority"
    plan = plan.model_copy(update={"deal_subjects": [group]})
    actor = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "local-demo-user")
    with test_database.factory() as db:
        reply = answers.answer_workspace(db, actor, provider, question, plan=plan)

    assert [source.label for source in reply.sources] == [names[1], names[2], names[0]]
    assert reply.text.count("报价截止") == 3


def test_explicit_public_packing_lookup_uses_real_eligible_citations_only(test_database):
    class SearchOnly:
        def zhihu(self, topic, limit):
            assert topic == "ISPM 15 胶合板 木质包装 底脚"
            assert limit == 3
            return SimpleNamespace(
                retryable=False,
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
    assert [source.path for source in response.sources] == [
        "https://www.ippc.int/en/publications/regulation-wood-packaging-material-in-international-trade-0/",
        "https://www.zhihu.com/answer/1",
    ]


def test_website_german_research_links_authority_and_relevant_zhihu_only(test_database):
    class SearchOnly:
        def zhihu(self, topic, limit):
            assert topic == answers.DE_MACHINE_TOPIC
            assert limit == 5
            return SimpleNamespace(retryable=False, items=[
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


def test_explicit_deal_status_and_screening_use_live_records():
    provider = SimpleNamespace(analysis_ready=lambda: False)
    for question, expected in (
        ("这单现在是什么状态？现场验收排在什么时候？", "status"),
        ("为什么这单是待执行？", "status"),
        ("这单停在哪一步，为什么结束？", "status"),
        ("联系人筛查返回了什么？需要我们人工确认哪几项？", "screening"),
        ("现场验收排在哪天？", "inspection"),
        ("实测报告需要写明哪些工况？", "report_needed"),
        ("现在能报价吗？还缺什么？", "quote"),
    ):
        plan = answers.plan_workspace_question(
            provider, question, True, allow_workspace_action=True,
        )
        assert plan and plan.current_fact == expected


def test_exact_deal_document_question_is_routed_without_provider():
    provider = SimpleNamespace()
    plan = answers.plan_workspace_question(
        provider, "对照 LP-26-063-inspection-plan.pdf，实际验收还差什么？", True,
        allow_workspace_action=True,
    )
    assert plan.lookup == "document"
    assert plan.terms == ["LP-26-063-inspection-plan.pdf"]


def test_progress_sections_keep_passed_and_open_checks_separate():
    from app.services.delivery import DeliveryCase, DeliveryRecord, QuotePacket, QuotePacketItem

    pending = ["安装或操作手册", "补充现场验收记录"]
    case = DeliveryCase(
        revision=1, phase="review", record=DeliveryRecord(), blockers=pending,
        packet=QuotePacket(
            revision=1, blockers=pending, items=[
                QuotePacketItem(label="出口合规", status="met", explanation="", evidence_ids=[]),
                QuotePacketItem(
                    label="安装或操作手册", status="met", explanation="", evidence_ids=[],
                    pending_evidence_review=True,
                ),
            ],
        ),
    )
    _, sections = answers._progress_sections(case, "旧的清单", True)
    assert dict(sections) == {"已核对": "• 出口合规", "待处理": "• 安装或操作手册\n• 补充现场验收记录"}


def test_imported_order_status_cites_its_record_and_keeps_open_checks(client, test_database):
    from app.db.models import Deal, utc_now
    from app.integrations.feishu_documents import _pdf, parse_enquiry_pdf
    from app.services.delivery import BuyerAcceptanceReceipt, record_for
    from tests.test_feishu import _text_pdf

    created = client.post(
        "/api/v1/deals",
        json={"lead": {
            "submission_id": str(uuid4()), "title": "Recorded order",
            "market": "France", "counterparty_name": "Test purchaser", "counterparty_role": "buyer",
        }},
    )
    assert created.status_code == 201
    from uuid import UUID
    deal_id = UUID(created.json()["id"])
    with test_database.factory.begin() as db:
        deal = db.get(Deal, deal_id)
        record = record_for(deal)
        record.order = BuyerAcceptanceReceipt(actor=DEMO_USER_ID, at=utc_now(), text="Q-42 买方采购确认")
        deal.delivery = record.model_dump(mode="json")
        deal.commercial_stage = "won"
        pdf = _text_pdf(["We accept quotation Q-42."])
        document = _pdf(
            db, deal, pdf, "purchase-confirmation.pdf", parse_enquiry_pdf(pdf),
            quote="We accept quotation Q-42.", summary="订单资料",
            source_system="portfolio_order_record",
        )
        document_id = document.id
    provider = SimpleNamespace(analysis_ready=lambda: False)
    actor = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "local-demo-user")
    question = "为什么这单是待执行？"
    plan = answers.plan_workspace_question(provider, question, True, allow_workspace_action=True)
    with test_database.factory() as db:
        result = answers.answer_workspace(
            db, actor, provider, question, thread=db.get(Deal, deal_id), plan=plan,
            structured_progress=True,
        )
    assert "订单已确认" in result.text
    assert "原有采购确认" in dict(result.sections)["状态依据"]
    assert "待处理" in dict(result.sections)
    assert any(f"/documents/{document_id}/file" in source.path for source in result.sources)


def test_short_deal_followups_use_the_report_context_or_current_status():
    provider = SimpleNamespace()
    report = {"role": "assistant", "content": "请上传 P100 的实测报告。\n• 工况：29 米扬程。"}
    for question, history, expected in (
        ("需要什么", [report], "report_needed"),
        ("需要什么", [report, {"role": "assistant", "content": "工作区问答暂时不可用，请稍后重试。"}],
         "report_needed"),
        ("具体要什么？", [report], "report_needed"),
        ("需要什么？", [], "status"),
        ("这单还需要什么？", [report], "status"),
        ("what do we still need?", [], "status"),
    ):
        plan = answers.plan_workspace_question(
            provider, question, True, allow_workspace_action=True, history=history,
            waiting_investigations=[{"id": str(uuid4()), "question": "请提供报告"}],
        )
        assert plan.current_fact == expected
        assert plan.sources == ["deals"] and plan.refers_to_thread


def test_execution_shortcut_uses_recorded_delivery_without_a_provider():
    plan = answers.plan_workspace_question(
        SimpleNamespace(), "这单的执行计划是什么？", True, allow_workspace_action=True,
    )
    assert plan.current_fact == "execution"


def test_short_deal_followup_renders_open_checks_through_website_worker(client, test_database):
    created = client.post("/api/v1/deals", json={"lead": {
        "submission_id": str(uuid4()), "title": "Short follow-up regression",
        "market": "France", "counterparty_name": "Test buyer", "counterparty_role": "buyer",
    }})
    assert created.status_code == 201
    deal = created.json()["id"]
    route = "/api/v1/chat/conversations"
    chat = client.post(route, json={"deal_id": deal}).json()["id"]
    accepted = client.post(f"{route}/{chat}/messages", data={
        "request_id": str(uuid4()), "text": "这单还需要什么？",
    })
    assert accepted.status_code == 202
    with test_database.factory() as db:
        assert process_one(db, Settings(), SimpleNamespace(), position=accepted.json()["items"][-1]["position"])
    answer = client.get(f"{route}/{chat}").json()["items"][-1]
    sections = {section["label"]: section["text"] for section in answer["details"]["sections"]}
    assert "已核对" in sections
    blockers = client.get(f"/api/v1/deals/{deal}/delivery").json()["blockers"]
    assert blockers
    assert sections["待处理"].splitlines() == [f"• {blocker}" for blocker in blockers]
