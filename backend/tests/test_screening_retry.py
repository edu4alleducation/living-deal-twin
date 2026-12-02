from dataclasses import replace
from datetime import timedelta
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.db.models import Deal, Evidence, Finding, FindingEvidence, SourceSnapshot, utc_now
from app.db.workflows import CaseJob
from app.integrations.due_diligence import Check, zhihu_risk_search
from app.integrations.providers import ProviderItem, ProviderResult
from tests.test_evidence_audit_regressions import setup_deal
from tests.test_feishu import webhooks

__all__ = ["webhooks"]


@pytest.mark.parametrize("official_status", [None, "unresolved", "met"])
def test_scheduled_retry_reuses_completed_query_and_preserves_official_review(
    webhooks,
    monkeypatch,
    official_status,
):
    from app.services import screening_retry

    client, *_, sessions = webhooks
    name = "Registered Buyer Ltd" if official_status else "Example Contact"
    queries = []
    now = utc_now()
    monkeypatch.setattr(screening_retry, "utc_now", lambda: now)
    official_text = (
        "发现需核对的监管记录线索，请查看原文及案件进展。"
        if official_status == "unresolved"
        else "本次检索的官方来源中未发现可归属记录，检索范围有限。"
    )

    class Provider:
        def zhihu_search_ready(self):
            return True

        def zhihu_retry_at(self, capability):
            assert capability == "global_search"
            return None

        def zhihu(self, query, limit, *, global_search):
            assert limit == 6 and global_search
            queries.append(query)
            status = "unavailable" if len(queries) in {2, 3} else "no_results"
            return ProviderResult(
                "zhihu_global", status, "", now, [], response={"Data": {"Items": []}}
            )

    provider = Provider()
    with sessions.begin() as db:
        check = zhihu_risk_search(provider, name, person=not official_status)
        if official_status:
            official_sources = (
                (
                    ProviderResult(
                        "adverse_news",
                        "ok",
                        "",
                        now,
                        [
                            ProviderItem(
                                "order",
                                "Regulator order",
                                "order-digest",
                                "https://www.sec.gov/example",
                            ),
                        ],
                    ),
                )
                if official_status == "unresolved"
                else ()
            )
            check = replace(
                check, text=f"{check.text} {official_text}", additional_sources=official_sources
            )
        deal, _ = setup_deal(db, checks=[check])
        deal_id, revision = deal.id, deal.revision

    with sessions() as db:
        assert not screening_retry.process_one(db, provider)
    assert len(queries) == 2

    now += timedelta(seconds=61)
    with sessions() as db:
        assert screening_retry.process_one(db, provider)
        assert not screening_retry.process_one(db, provider)
        assert db.get(Deal, deal_id).revision == revision
    assert len(queries) == 3

    now += timedelta(seconds=301)
    with sessions() as db:
        assert screening_retry.process_one(db, provider)
        assert not screening_retry.process_one(db, provider)
        assert db.get(Deal, deal_id).revision == revision + 1
        job = db.scalar(select(CaseJob).where(CaseJob.kind == screening_retry.KIND))
        assert job.status == "completed" and job.result_payload["attempts"] == 2
        evidence = db.scalar(
            select(Evidence)
            .join(FindingEvidence, FindingEvidence.evidence_id == Evidence.id)
            .join(Finding, Finding.id == FindingEvidence.finding_id)
            .join(SourceSnapshot, SourceSnapshot.id == Evidence.source_snapshot_id)
            .where(
                Finding.deal_id == deal_id,
                Finding.is_current.is_(True),
                SourceSnapshot.source_system == "adverse_news",
            )
        )
        assert bool(evidence) is (official_status == "unresolved")

    assert queries[1:] == [queries[1]] * 3
    assert all(f'"{name}"' in query for query in queries)
    state = client.get(f"/api/v1/deals/{deal_id}/delivery").json()
    label = f"知乎负面新闻 · {'买方企业' if official_status else '买方联系人'}"
    assert (label in state["blockers"]) is (official_status == "unresolved")
    item = next(item for item in state["packet"]["items"] if item["label"] == label)
    assert item["news_search"]["completed_queries"] == 2
    if official_status:
        assert official_text in item["explanation"]


def test_legacy_contact_retry_stops_after_four_attempts_and_keeps_partial_leads(
    webhooks, monkeypatch
):
    from app.services import screening_retry

    client, *_, sessions = webhooks
    now = utc_now()
    calls = []
    reset = now + timedelta(minutes=2)
    monkeypatch.setattr(screening_retry, "utc_now", lambda: now)

    class Provider:
        def zhihu_search_ready(self):
            return True

        def zhihu_retry_at(self, capability):
            return reset if now < reset else None

        def zhihu(self, query, limit, *, global_search):
            assert '"Example Contact"' in query
            calls.append(query)
            raw = {
                "ContentID": "lead",
                "Title": "Regulator investigates Example Contact for fraud",
                "Url": "https://example.test/report",
                "ContentText": "Example Contact was cited in the report.",
            }
            if len(calls) == 1:
                item = ProviderItem(
                    "lead", raw["Title"], "lead-digest", raw["Url"], quote=raw["ContentText"]
                )
                return ProviderResult(
                    "zhihu_global", "ok", "", now, [item], response={"Data": {"Items": [raw]}}
                )
            return ProviderResult("zhihu_global", "unavailable", "", now, [])

    with sessions.begin() as db:
        deal, _ = setup_deal(
            db,
            checks=[
                Check(
                    "people_adverse_news",
                    "people_adverse_news",
                    "unresolved",
                    "检索对象：Example Contact（买方联系人）。"
                    "知乎检索未完成，重新提交同一份询盘可重试。",
                )
            ],
        )
        deal_id = deal.id

    now += timedelta(seconds=61)
    with sessions() as db:
        assert screening_retry.process_one(db, Provider())
    assert not calls

    for seconds in (120, 301, 1801, 7201):
        now += timedelta(seconds=seconds)
        with sessions() as db:
            assert screening_retry.process_one(db, Provider())
            assert not screening_retry.process_one(db, Provider())
    now += timedelta(days=1)
    with sessions() as db:
        assert not screening_retry.process_one(db, Provider())
        job = db.scalar(select(CaseJob).where(CaseJob.kind == screening_retry.KIND))
        assert job.status == "failed" and job.result_payload["attempts"] == 4
    assert calls[1:] == [calls[1]] * 4
    state = client.get(f"/api/v1/deals/{deal_id}/delivery").json()
    task = "知乎负面新闻 · 买方联系人"
    assert task in state["blockers"]
    item = next(item for item in state["packet"]["items"] if item["label"] == task)
    assert item["news_search"]["completed_queries"] == 1
    assert (
        item["news_search"]["leads"][0]["title"]
        == "Regulator investigates Example Contact for fraud"
    )


def test_incomplete_zhihu_search_can_be_retried_from_deal_chat(webhooks, monkeypatch):
    from app.services import screening_retry
    from app.services.conversation_worker import process_one

    client, settings, *_, sessions = webhooks
    queries = []
    now = utc_now()
    monkeypatch.setattr(screening_retry, "utc_now", lambda: now)

    class Provider:
        def analysis_ready(self):
            return False

        def zhihu_search_ready(self):
            return True

        def zhihu_retry_at(self, capability):
            return None

        def zhihu(self, query, limit, *, global_search):
            queries.append(query)
            status = "unavailable" if len(queries) in {2, 3} else "no_results"
            return ProviderResult(
                "zhihu_global", status, "", utc_now(), [], response={"Data": {"Items": []}}
            )

    provider = Provider()
    with sessions.begin() as db:
        check = zhihu_risk_search(provider, "Example Contact", person=True)
        deal, _ = setup_deal(db, checks=[check])
        deal_id = str(deal.id)
    now += timedelta(seconds=61)
    with sessions() as db:
        assert screening_retry.process_one(db, provider)
    route = "/api/v1/chat/conversations"
    thread = client.post(route, json={"deal_id": deal_id}).json()["id"]
    task = "知乎负面新闻 · 买方联系人"
    sent = client.post(
        f"{route}/{thread}/messages",
        data={
            "request_id": str(uuid4()),
            "text": "重试知乎检索",
            "task": task,
        },
    )
    assert sent.status_code == 202
    with sessions() as db:
        assert process_one(db, settings, provider, position=sent.json()["items"][-1]["position"])
        job = db.scalar(select(CaseJob).where(CaseJob.kind == screening_retry.KIND))
        assert job.status == "completed" and job.result_payload["attempts"] == 1
    state = client.get(f"/api/v1/deals/{deal_id}/delivery").json()
    assert task not in state["blockers"]
    assert queries[1:] == [queries[1]] * 3
    reply = client.get(f"{route}/{thread}").json()["items"][-1]
    assert any(
        section["label"] == "已核对" and task in section["text"]
        for section in reply["details"]["sections"]
    )
