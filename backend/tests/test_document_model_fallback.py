from types import SimpleNamespace

from app.integrations.feishu_documents import _model_result
from app.integrations.providers import ZHIDA_FAST, ZHIDA_THINKING, UpstreamError


def test_document_extraction_retries_with_fast_model_on_incomplete_analysis():
    called = []

    def complete(model, instructions, content, *, schema):
        called.append(model)
        if model == ZHIDA_THINKING:
            raise UpstreamError("The response did not finish.")
        return '{"enquiry":null}'

    provider = SimpleNamespace(analysis_ready=lambda: True, analysis_completion=complete)
    parsed = SimpleNamespace(passage="Explicit enquiry text")

    assert _model_result(provider, parsed, kind="enquiry") == '{"enquiry":null}'
    assert called == [ZHIDA_THINKING, ZHIDA_FAST]


def test_german_minimum_and_traditional_chinese_metric_ground_in_original_text():
    from app.integrations.feishu_documents import Measurement, _measurement_issue

    for quote, metric, condition, value, unit in (
        ("DT-96: Förderstrom von mindestens 105 m3/h bei 30 m Förderhöhe.",
         "Förderstrom", "30 m Förderhöhe", 105, "m3/h"),
        ("DT-96 每套在淨壓力 100 psi 時，最低流量為 250 gpm。",
         "流量", "淨壓力 100 psi", 250, "gpm"),
    ):
        parsed = SimpleNamespace(passage=quote, pages=((0, quote),))
        measure = Measurement(
            model="DT-96", metric=metric, value=value, unit=unit, conditions=[condition], quote=quote,
        )
        assert _measurement_issue(parsed, measure, minimum=True) is None


def test_english_manual_fallback_requires_an_exact_heading_and_reviewed_scope(monkeypatch):
    import pytest

    from app.errors import APIError
    from app.integrations import feishu_documents as documents

    of_model = documents.DocumentClause(
        kind="manual", model="HL-C90", language="English",
        quote="Please provide the English operating manual for model HL-C90.",
    )
    calls = []

    def no_match(*args, **kwargs):
        calls.append(True)
        return '{"report":null,"document":null}'

    monkeypatch.setattr(documents, "_model_result", no_match)

    def extract(heading, *, expected=of_model, incomplete=()):
        text = f"{heading}\nWire terminal TB4.01 to TB4.02 as shown in the diagram."
        source = SimpleNamespace(passage=text, pages=((0, text),), incomplete_pages=incomplete)
        return documents.extract_report(object(), source, requested_documents=(expected,))

    report = extract("HL-C90 English operating manual")
    assert (report.kind, report.model, report.language, report.quote) == (
        "manual", "HL-C90", "English", "HL-C90 English operating manual"
    )
    assert not calls
    requirement = SimpleNamespace(
        rule_type=documents.DOCUMENT_RULE, rule_inputs_json=of_model.model_dump(),
    )
    assert documents._matches_requirement(requirement, report)
    requirement.rule_inputs_json = of_model.model_copy(update={
        "quote": "Critical buyer requirement: " + of_model.quote,
    }).model_dump()
    assert documents._matches_requirement(requirement, report)
    requirement.rule_inputs_json = of_model.model_copy(update={
        "quote": "Please provide the English operating manual for model HL-C90 with wiring.",
    }).model_dump()
    assert not documents._matches_requirement(requirement, report)
    for heading in (
        "HL-C90D English operating manual",
        "HL-C90 French operating manual",
        "Please send the HL-C90 English operating manual",
        "HL-C90 English operating manual is missing",
        "HL-C90 English operating manual contents draft",
    ):
        with pytest.raises(APIError):
            extract(heading)
    with pytest.raises(APIError):
        extract("HL-C90 English operating manual", incomplete=(2,))
    with pytest.raises(APIError):
        extract("HL-C90 English operating manual", expected=of_model.model_copy(
            update={"model": None},
        ))
