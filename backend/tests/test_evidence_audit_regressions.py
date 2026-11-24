"""Read-only source audit reproductions; all mutations use disposable pytest SQLite state."""

import json
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity
from app.db.models import Action, Company, Deal, Evidence, Finding, Product, utc_now
from app.errors import APIError
from app.integrations.due_diligence import Check
from app.integrations.feishu_documents import (
    CHECK,
    Enquiry,
    Measurement,
    apply_report,
    create_enquiry,
    revise,
)
from app.integrations.providers import ProviderResult
from app.services.delivery import case_view, decide_quote
from app.services.documents import parse_enquiry_pdf
from app.services.product_documents import ingest_product_document
from tests.test_feishu import _text_pdf, webhooks

__all__ = ["webhooks"]

ACTOR = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", str(DEMO_USER_ID))


def measure(value, quote):
    return Measurement(
        model="P100",
        metric="water flow",
        value=float(value),
        unit="m3/h",
        conditions=["30 m"],
        quote=quote,
    )


def enquiry(value):
    market = "Buyer: Audit Buyer. Destination: Canada."
    quote = f"P100 minimum water flow {value} m3/h at 30 m."
    data = _text_pdf([market, quote])
    return data, Enquiry(
        buyer="Audit Buyer", country="Canada", market_quote=market, criterion=measure(value, quote)
    )


def setup_deal(db, *, catalog=False, checks=None):
    product = Product(
        id=uuid4(),
        workspace_id=DEMO_WORKSPACE_ID,
        manufacturer_company_id=db.scalar(
            select(Company.id).where(
                Company.workspace_id == DEMO_WORKSPACE_ID, Company.is_our_company
            )
        ),
        sku="P100",
        name="Audit water pump",
    )
    db.add(product)
    db.flush()
    reports = {}
    if catalog:
        quote = "P100 measured water flow 108 m3/h at 30 m."
        doc = ingest_product_document(
            db, ACTOR, product.id, "test-report", "catalog.pdf", _text_pdf([quote])
        )
        reports[doc.id] = measure(108, quote)
    data, proposal = enquiry(105)
    result = ProviderResult("zhihu", "no_results", "offline audit", utc_now(), [])
    twin = create_enquiry(
        db,
        ACTOR,
        uuid4(),
        "enquiry.pdf",
        data,
        parse_enquiry_pdf(data),
        proposal,
        result,
        catalog_product=product,
        catalog_reports=reports,
        checks=checks,
    )
    db.flush()
    return twin, product


class FixedProposal:
    def __init__(self, report):
        self.report = report

    def analysis_ready(self):
        return True

    def analysis_completion(self, *args, **kwargs):
        return json.dumps({"report": self.report.model_dump(), "document": None})


class FixedEnquiry:
    def __init__(self, enquiry):
        self.enquiry = enquiry

    def analysis_ready(self):
        return True

    def analysis_completion(self, *args, **kwargs):
        return json.dumps(
            {"enquiry": self.enquiry.model_dump(mode="json"), "document_type": "enquiry"}
        )


def test_cross_model_quote_cannot_satisfy_requirement(webhooks):
    *_, sessions = webhooks
    quote = "P200 measured water flow 108 m3/h at 30 m. P100 is another model in this report."
    with sessions.begin() as db:
        twin, _ = setup_deal(db)
        with pytest.raises(APIError):
            apply_report(
                db,
                ACTOR,
                twin.id,
                _text_pdf([quote]),
                "wrong-model.pdf",
                FixedProposal(measure(108, quote)),
            )
        assert (
            db.scalar(
                select(Finding.status).where(
                    Finding.deal_id == twin.id,
                    Finding.check_key == CHECK,
                    Finding.is_current,
                )
            )
            == "unresolved"
        )


def test_revising_catalog_supported_requirement_reopens_action(webhooks):
    *_, sessions = webhooks
    with sessions.begin() as db:
        twin, _ = setup_deal(db, catalog=True)
        data, proposal = enquiry(110)
        _, finding = revise(db, ACTOR, twin.id, data, "revised.pdf", FixedEnquiry(proposal))
        assert finding.status != "met"
        action = db.scalar(
            select(Action).where(Action.deal_id == twin.id, Action.dedupe_key == CHECK)
        )
        assert action.state == "open"
        assert action.finding_id == finding.id


def test_unverified_identity_and_market_checks_block_quote(webhooks):
    *_, sessions = webhooks
    checks = [Check("counterparty_screening", "screening", "met", "offline no-match receipt")]
    for key in ["counterparty_identity", "adverse_news", "market_export", "market_import"]:
        checks.append(
            Check(
                key,
                "identity" if key.endswith("identity") else "import",
                "unresolved",
                f"Unresolved {key}",
            )
        )
    with sessions.begin() as db:
        twin, _ = setup_deal(db, catalog=True, checks=checks)
        assert case_view(db, twin).blockers
        with pytest.raises(APIError) as raised:
            decide_quote(db, ACTOR, twin.id, twin.revision, "approve_quote")
        assert raised.value.code == "quote_blocked"


def test_catalog_supersession_invalidates_finding_and_quote(webhooks):
    *_, sessions = webhooks
    with sessions.begin() as db:
        twin, product = setup_deal(
            db,
            catalog=True,
            checks=[
                Check("counterparty_screening", "screening", "met", "offline no-match receipt")
            ],
        )
        decide_quote(db, ACTOR, twin.id, twin.revision, "approve_quote")
        prior_revision = twin.revision
        replacement = ingest_product_document(
            db,
            ACTOR,
            product.id,
            "test-report",
            "new-report.pdf",
            _text_pdf(
                ["P100 measured water flow 90 m3/h at 30 m. This replaces the previous report."]
            ),
        )
        assert replacement.version == 2
        assert twin.revision > prior_revision
        assert case_view(db, twin).phase == "review"
        assert (
            db.scalar(
                select(Finding.status).where(
                    Finding.deal_id == twin.id,
                    Finding.check_key == CHECK,
                    Finding.is_current,
                )
            )
            != "met"
        )


def test_contradictory_report_is_retained_and_reopens_finding(webhooks):
    from app.integrations.feishu_workspace_answers import _recorded_fact

    *_, sessions = webhooks
    with sessions.begin() as db:
        twin, _ = setup_deal(db)
        quote = "P100 measured water flow 108 m3/h at 30 m."
        apply_report(
            db, ACTOR, twin.id, _text_pdf([quote]), "first.pdf", FixedProposal(measure(108, quote))
        )
        contradictory = "P100 measured water flow 90 m3/h at 30 m."
        _, finding = apply_report(
            db,
            ACTOR,
            twin.id,
            _text_pdf([contradictory]),
            "contradiction.pdf",
            FixedProposal(measure(90, contradictory)),
        )
        assert finding.status == "unresolved"
        answer = _recorded_fact(
            db, "summary", twin, None, case_view(db, twin), None,
            "这单现在还差啥才能报价？刚发的报告有什么问题？",
        )
        assert "90 m3/h" in answer and "结论冲突" in answer
        assert (
            db.scalar(
                select(Evidence.id).where(
                    Evidence.deal_id == twin.id,
                    Evidence.quote == contradictory,
                )
            )
            is not None
        )


def test_structured_row_binds_measurement_and_allows_compatible_units():
    from app.integrations.feishu_documents import _supports, meets_threshold
    from app.services.documents import ParsedEvidence

    quote = "Model | Measured water flow (L/min) | Head\nP200 | 1900 | 30 m\nP100 | 1800 | 30 m"
    parsed = ParsedEvidence(quote, 0, None, None, pages=((0, quote),))
    criterion = measure(105, "P100 water flow shall be at least 105 m3/h at 30 m.")
    report = measure(1800, quote).model_copy(update={"unit": "L/min"})
    assert _supports(parsed, report, minimum=False)
    assert meets_threshold(criterion, report)
    assert not _supports(parsed, report.model_copy(update={"value": 1900}), minimum=False)


@pytest.mark.parametrize(
    "quote",
    [
        "P100 and P200: measured water flow for P200 was 108 m3/h at 30 m.",
        "P100 was measured at 20 m, while another run at 30 m recorded water flow of 108 m3/h.",
    ],
)
def test_mixed_measurement_clauses_cannot_borrow_model_or_conditions(quote):
    from app.integrations.feishu_documents import _supports

    parsed = parse_enquiry_pdf(_text_pdf([quote]))
    assert not _supports(parsed, measure(108, quote), minimum=False)


def test_catalog_job_rechecks_version_and_preserves_other_observations(webhooks):
    from app.services.product_documents import reassess_catalog_jobs

    _, settings, _, _, sessions = webhooks
    with sessions.begin() as db:
        twin, product = setup_deal(
            db,
            catalog=True,
            checks=[
                Check("counterparty_screening", "screening", "met", "offline no-match receipt")
            ],
        )
        twin_id = twin.id
        quote = "P100 measured water flow 110 m3/h at 30 m."
        apply_report(
            db,
            ACTOR,
            twin.id,
            _text_pdf([quote]),
            "independent.pdf",
            FixedProposal(measure(110, quote)),
        )
        decide_quote(db, ACTOR, twin.id, twin.revision, "approve_quote")
        ingest_product_document(
            db,
            ACTOR,
            product.id,
            "test-report",
            "replacement.pdf",
            _text_pdf(["P100 measured water flow 90 m3/h at 30 m."]),
        )
        assert case_view(db, twin).phase == "review"
    with sessions() as db:
        assert reassess_catalog_jobs(db, settings) == 1
        assert reassess_catalog_jobs(db, settings) == 0
        twin = db.get(Deal, twin_id)
        assert case_view(db, twin).phase == "review"
        current = db.scalar(
            select(Finding).where(
                Finding.deal_id == twin_id, Finding.check_key == CHECK, Finding.is_current
            )
        )
        assert current.status == "unresolved"
        assert "冲突" in current.explanation


def test_expired_certificate_and_partial_scan_cannot_auto_pass():
    from app.integrations.feishu_documents import DocumentClause, _certificate_check
    from app.services.documents import ParsedEvidence

    old = _text_pdf(["Certificate for QX-290", "Valid until: 2021-01-01"])
    valid = DocumentClause(
        kind="certificate", model="QX-290", quote="Provide a valid QX-290 certificate."
    )
    assert _certificate_check(parse_enquiry_pdf(old), valid)[0] == "not_met"
    incomplete = ParsedEvidence(
        "Certificate for QX-290", 0, None, None, page_count=2, incomplete_pages=(2,)
    )
    assert _certificate_check(incomplete, valid)[0] == "unresolved"


def test_owner_accepts_only_named_advisory_and_records_quote_snapshot(webhooks):
    from app.services.delivery import accept_reviewed_risk
    from app.services.findings import replace_finding

    _, _, _, _, sessions = webhooks
    required_checks = [
        Check("counterparty_screening", "screening", "met", "Exact subject screened"),
        Check("counterparty_identity", "identity", "met", "Identity verified"),
        Check("market_import", "import", "met", "Import evidence verified"),
        Check("market_export", "export", "met", "Export evidence verified"),
        Check("adverse_news", "adverse_news", "unresolved", "Search coverage limited"),
    ]
    with sessions.begin() as db:
        twin, _ = setup_deal(db, catalog=True, checks=required_checks)
        twin.workflow = {"key": "equipment", "version": 1, "require_adverse_news": True}
        db.flush()
        current = case_view(db, twin)
        assert current.waivable_risk
        editor = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "editor", "test")
        with pytest.raises(APIError) as denied:
            accept_reviewed_risk(
                db, editor, twin.id, twin.revision, current.waivable_risk, "Verified"
            )
        assert denied.value.status_code == 403
        screenings = db.scalar(
            select(Finding).where(
                Finding.deal_id == twin.id,
                Finding.check_key == "counterparty_screening",
            )
        )
        with pytest.raises(APIError) as wrong_check:
            accept_reviewed_risk(db, ACTOR, twin.id, twin.revision, screenings.id, "Verified")
        assert wrong_check.value.code == "risk_not_waivable"
        updated = accept_reviewed_risk(
            db,
            ACTOR,
            twin.id,
            twin.revision,
            current.waivable_risk,
            "Reviewed limited coverage with the team.",
        )
        assert (
            not updated.blockers
            and updated.record.accepted_risks[0].finding_id == current.waivable_risk
        )
        approved, _ = decide_quote(db, ACTOR, twin.id, twin.revision, "approve_quote")
        history = approved.record.quote_history[-1]
        assert any(
            item.exception == "Reviewed limited coverage with the team." for item in history.items
        )
        assert screenings.id in approved.record.approved_findings
        twin.revision += 1
        replace_finding(
            db, twin, screenings, status="met", explanation="Different screening receipt"
        )
        assert case_view(db, twin).phase == "review"
