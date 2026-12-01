import json
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.integrations import feishu_workspace_answers
from app.services import conversation_worker, deal_assistant
from tests.test_feishu import _text_pdf


def test_attachment_question_reads_pdf_and_does_not_enter_intake(monkeypatch):
    class Provider:
        def analysis_ready(self):
            return True

        def analysis_completion(self, _model, _instructions, prompt, *, schema):
            request = json.loads(prompt)
            assert request["question"] == "How many units are specified?"
            assert "Quantity: 12" in request["sources"][0]["excerpt"]
            assert schema["properties"]["summary"]["maxLength"] == 600
            return json.dumps({"summary": "The PDF specifies 12 units.", "source_refs": ["S1"], "suggestions": []})

    def unexpected_intake(*args, **kwargs):
        raise AssertionError("A question about an attachment must not start intake.")

    monkeypatch.setattr(deal_assistant, "upload", unexpected_intake)
    result = deal_assistant.reply(
        None, None, SimpleNamespace(role="editor"), Provider(), deal=None,
        text="How many units are specified?", request_id=uuid4(),
        attachment=("sample.pdf", _text_pdf(["Quantity: 12"])), workspace=None,
        allow_workspace_action=True,
    )
    assert result.text == "The PDF specifies 12 units."
    assert result.details == {"sections": [{"label": "Attachment evidence", "text": "• sample.pdf · page 1"}]}



@pytest.mark.parametrize("request_text", [
    "Can you register this inquiry and tell me which documents are needed?",
    "Können Sie die Anfrage erfassen und prüfen, welche Unterlagen nötig sind?",
    "能幫我開個商機，再確認買方要哪些資料嗎？",
])
def test_attachment_intake_can_also_request_an_answer(monkeypatch, request_text):
    monkeypatch.setattr(deal_assistant, "require_editor", lambda _actor: None)
    monkeypatch.setattr(deal_assistant.workspace_chat_actions, "prepare_pdf", lambda *args, **kwargs: None)

    def upload(*args, attachment_note, **kwargs):
        assert attachment_note == request_text
        return deal_assistant.AssistantReply("Draft")

    monkeypatch.setattr(deal_assistant, "upload", upload)
    result = deal_assistant.reply(
        None, None, None, None, deal=None, text=request_text, request_id=uuid4(),
        attachment=("enquiry.pdf", b"example"), workspace=None, allow_workspace_action=True,
    )
    assert result.text == "Draft"


def test_workspace_retrieval_uses_same_recovery_and_context_in_both_channels(monkeypatch):
    from app.integrations.zhida import AnalysisEvidence

    calls = []
    source = feishu_workspace_answers.Source(
        AnalysisEvidence(uuid4(), "Bench report", "The release unit recorded 36 L/min."),
        "/files/bench", "Bench report",
    )
    history = [{"role": "user", "content": "We are discussing the release unit."}]
    plan = feishu_workspace_answers.WorkspaceQuery(
        sources=["knowledge"], terms=["release unit"], portfolio=False, date_order="updated",
        resolved_question="What was the release unit's measured flow?",
    )
    monkeypatch.setattr(feishu_workspace_answers, "_named_products", lambda *args: ())
    monkeypatch.setattr(feishu_workspace_answers, "_knowledge_sources", lambda *args, **kwargs: [])
    monkeypatch.setattr(
        feishu_workspace_answers, "_private_knowledge_sources",
        lambda _db, _actor, _provider, question, *args, **kwargs: (calls.append(question) or [source]),
    )

    class Provider:
        def analysis_ready(self):
            return True

        def analysis_completion(self, _model, instructions, prompt, *, schema):
            request = json.loads(prompt)
            assert request["conversation_history"] == history
            assert request["resolved_question"] == plan.resolved_question
            assert "Feishu card" not in instructions
            assert schema["properties"]["summary"]["maxLength"] == 600
            return json.dumps({"summary": "The release unit recorded 36 L/min.", "source_refs": ["S1"], "suggestions": []})

    replies = [
        feishu_workspace_answers.answer_workspace(
            None, None, Provider(), "What was its measured flow?", plan=plan,
            history=history, structured_progress=mode,
        )
        for mode in (True, False)
    ]
    assert calls == [plan.resolved_question, plan.resolved_question]
    assert replies[0] == replies[1]
    assert replies[0].sources == (source,)


def test_workspace_can_replan_after_empty_retrieval_and_repair_bad_citations(monkeypatch):
    from app.integrations.zhida import AnalysisEvidence

    calls = []
    source = feishu_workspace_answers.Source(
        AnalysisEvidence(uuid4(), "Delivery note", "The expected transit time is 4 days."),
        "/files/delivery-note", "Delivery note",
    )
    first = feishu_workspace_answers.WorkspaceQuery(
        sources=["deals"], terms=["delivery"], portfolio=False, date_order="updated",
    )
    alternate = first.model_copy(update={"sources": ["knowledge"]})
    monkeypatch.setattr(feishu_workspace_answers, "_deal_sources", lambda *a, **kw: [])
    monkeypatch.setattr(feishu_workspace_answers, "_named_products", lambda *args: ())
    monkeypatch.setattr(feishu_workspace_answers, "_knowledge_sources", lambda *a, **kw: [source])

    class Provider:
        def analysis_ready(self):
            return True

        def analysis_completion(self, _model, _instructions, prompt, *, schema):
            request = json.loads(prompt)
            if request.get("purpose") == "workspace_query":
                assert request["previous_attempt"]["sources"] == ["deals"]
                calls.append("replan")
                return alternate.model_dump_json()
            calls.append("synthesis")
            ref = "S9" if calls.count("synthesis") == 1 else "S1"
            return json.dumps({"summary": "Transit is expected to take 4 days.", "source_refs": [ref], "suggestions": []})

    answer = feishu_workspace_answers.answer_workspace(
        None, None, Provider(), "What transit time was provided?", plan=first,
    )
    assert calls == ["replan", "synthesis", "synthesis"]
    assert answer.sources == (source,)
    assert answer.text == "Transit is expected to take 4 days."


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

    from app.integrations.zhida import AnalysisEvidence, ResearchAnalysis

    lead = feishu_workspace_answers.Source(
        AnalysisEvidence(uuid4(), "Zhihu result", "External research lead: Ask who will be the declarant."),
        "https://www.zhihu.com/question/1234567", "知乎 · 进口申报",
    )
    monkeypatch.setattr(feishu_workspace_answers, "_research_sources", lambda *args: [lead])
    monkeypatch.setattr(
        feishu_workspace_answers, "synthesize",
        lambda *args, **kwargs: ResearchAnalysis(status="unavailable", message="Temporarily unavailable."),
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
