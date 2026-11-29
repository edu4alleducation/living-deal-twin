from datetime import UTC, datetime
from types import SimpleNamespace

from app.integrations import feishu_workspace_answers
from app.services import conversation_worker, deal_assistant


def test_website_reply_preserves_steps_and_pdf_page(monkeypatch):
    answer = feishu_workspace_answers.WorkspaceAnswer(
        "买方已拒绝视频验收。",
        steps=("与买方确认现场时段",),
        sources=(SimpleNamespace(
            label="买方回复", path="/files/receipt", page_index=2,
        ),),
    )
    monkeypatch.setattr(feishu_workspace_answers, "answer_workspace", lambda *_, **__: answer)

    reply = deal_assistant.reply(
        None, None, SimpleNamespace(role="viewer"), None, deal=object(), text="可以视频验收吗？",
        request_id=None, attachment=None, workspace=None,
    )

    assert reply.text == answer.text
    assert reply.details["steps"] == ["与买方确认现场时段"]
    assert reply.details["sources"] == [
        {"label": "买方回复", "url": "/files/receipt", "page_index": 2},
    ]


def test_scheduling_reply_keeps_headings_separate():
    reply = conversation_worker._schedule_reply((
        "待确认",
        (("下一步", "与买方确认现场时段"), ("空白", "")),
        [],
    ))

    assert reply.text == "待确认"
    assert reply.details["sections"] == [
        {"label": "下一步", "text": "与买方确认现场时段"},
    ]


def test_delivery_choices_are_scoped_to_current_pending_checks():
    current_start = datetime(2026, 12, 2, 1, tzinfo=UTC)
    pending = SimpleNamespace(
        buyer=False, buyer_video_declined=False, qa_blocked={"video"},
        qa_receipt=lambda check: check == "time",
    )
    choices = conversation_worker._schedule_choices(pending, current_start, 14)

    assert [choice["decision"] for choice in choices] == ["buyer", "qa_video"]
    assert choices[0]["base_revision"] == 14
    assert choices[0]["current_start"] == current_start.isoformat()


def test_website_keeps_live_search_links_when_synthesis_is_unavailable(monkeypatch):
    from uuid import uuid4

    from app.integrations.zhida import AnalysisEvidence

    lead = feishu_workspace_answers.Source(
        AnalysisEvidence(uuid4(), "Zhihu result", "External research lead: Ask who will be the declarant."),
        "https://www.zhihu.com/question/1234567", "知乎 · 进口申报",
    )
    monkeypatch.setattr(feishu_workspace_answers, "_research_sources", lambda *args: [lead])
    monkeypatch.setattr(
        feishu_workspace_answers, "synthesize", lambda *args, **kwargs: SimpleNamespace(status="unavailable"),
    )
    plan = feishu_workspace_answers.WorkspaceQuery(
        sources=["research"], terms=[], portfolio=False, date_order="updated",
        public_topic="欧盟进口申报主体",
    )
    answer = feishu_workspace_answers.answer_workspace(
        None, None, None, "请用知乎查一下欧盟进口申报主体。", plan=plan,
    )
    assert answer.sources == (lead,)
    assert "Ask who will be the declarant." in answer.text
    assert answer.steps


def test_explicit_web_delay_only_matches_clear_current_slot_and_unchanged_deadline():
    from app.integrations.feishu_delivery import _explicit_web_delay

    examples = (
        "买方验收员无法按原时段到场，到货期限不变。",
        "买方验收员不能按原定时间到场；交付期限不变。",
        "The buyer's inspector cannot attend the original slot. The delivery deadline is unchanged.",
    )
    for text in examples:
        action = _explicit_web_delay(text)
        assert action is not None and action.intent == "delay"
        assert action.quote in text and action.slot_reference == "matches"
    for text in (
        "买方验收员可能无法按原时段到场，到货期限不变。",
        "买方验收员无法按原时段到场，到货期限改到周四。",
        "买方验收员无法按原时段到场，到货期限不变。但是视频验收也不行。",
        "买方质检员无法按周二到场，到货期限不变。",
    ):
        assert _explicit_web_delay(text) is None
