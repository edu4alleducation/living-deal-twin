"""Read-only source audit reproductions; all mutations use disposable pytest SQLite state."""

import json
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity
from app.db.models import Action, Company, Deal, Evidence, Finding, Product, Requirement, utc_now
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
from app.services.documents import PrivateStorage, parse_enquiry_pdf
from app.services.product_documents import ingest_product_document
from tests.test_feishu import _text_pdf, webhooks

__all__ = ["webhooks"]

ACTOR = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", str(DEMO_USER_ID))
EDITOR = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "editor", str(DEMO_USER_ID))


def test_reset_storage_delete_targets_the_private_bucket(monkeypatch):
    import httpx

    from app.config import Settings

    def remove(method, url, **kwargs):
        assert method == "DELETE"
        assert url == "https://storage.example/storage/v1/object/deal-evidence"
        assert kwargs["json"] == {"prefixes": ["workspace/deal/evidence.pdf"]}
        return httpx.Response(200, request=httpx.Request(method, url), json=[])

    monkeypatch.setattr(httpx, "request", remove)
    storage = PrivateStorage(Settings(
        supabase_url="https://storage.example", supabase_secret_key="sb_secret_test",
        evidence_bucket="deal-evidence",
    ))
    storage.remove(["workspace/deal/evidence.pdf"])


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


def setup_deal(db, *, catalog=False, checks=None, reference=None):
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
    if reference:
        data = _text_pdf([proposal.market_quote, proposal.criterion.quote, reference, "1 | P100 | 1 unit | Pump"])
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
    for row in db.scalars(select(Requirement).where(Requirement.deal_id == twin.id)):
        row.review_status = "accepted"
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
        from app.services.requirement_review import review_requirement

        revise(db, ACTOR, twin.id, data, "revised.pdf", FixedEnquiry(proposal))
        proposed = db.scalar(select(Requirement).where(
            Requirement.deal_id == twin.id, Requirement.review_status == "proposed",
        ))
        review_requirement(db, ACTOR, twin.id, proposed.id, twin.revision, "accept", "核对修订要求", None)
        finding = db.scalar(select(Finding).where(
            Finding.requirement_id == proposed.id, Finding.is_current.is_(True),
        ))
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


def test_trade_review_is_evidence_bound_and_reopens_approval(webhooks):
    from datetime import timedelta

    from app.services.trade_review import review, submit

    _, _, _, _, sessions = webhooks
    checks = [
        Check("counterparty_screening", "screening", "met", "Screened"),
        Check("counterparty_identity", "identity", "met", "Identity verified"),
        Check("market_export", "export", "unresolved", "Resolve origin restrictions"),
        Check("market_import", "import", "unresolved", "Resolve destination restrictions"),
    ]
    pdf = _text_pdf(["Broker assessment: P100 pump, tariff classification 8413.70."])
    with sessions.begin() as db:
        twin, _ = setup_deal(db, catalog=True, checks=checks)
        twin.workflow = {"key": "buyer_inspection", "owners": {"qa": str(ACTOR.user_id)}}
        db.flush()
        assert case_view(db, twin).blockers == ["出口合规", "进口合规"]
        assert case_view(db, twin).packet.questions_en

        export = submit(db, ACTOR, twin.id, twin.revision, "market_export", pdf, "origin.pdf")
        candidate = next(item for item in export.trade_reviews if item.key == "market_export")
        with pytest.raises(APIError) as unassigned:
            review(db, Identity(uuid4(), ACTOR.workspace_id, "editor", "unassigned"),
                   twin.id, twin.revision, "market_export", candidate.document_id,
                   "accept", "Reviewer has no assignment", "841370", None)
        assert unassigned.value.status_code == 403
        with pytest.raises(APIError) as expired:
            review(db, ACTOR, twin.id, twin.revision, "market_export", candidate.document_id,
                   "accept", "Proof expired yesterday", "841370", utc_now() - timedelta(days=1))
        assert expired.value.code == "trade_evidence_expired"
        with pytest.raises(APIError) as incomplete:
            review(db, ACTOR, twin.id, twin.revision, "market_export", candidate.document_id,
                   "accept", None, None, None)
        assert incomplete.value.code == "trade_preview_incomplete"
        with pytest.raises(APIError) as wrong_scope:
            review(db, ACTOR, twin.id, twin.revision, "market_import", candidate.document_id,
                   "accept", "This was for export", "841370", None)
        assert wrong_scope.value.code == "trade_evidence_changed"
        with pytest.raises(APIError) as wrong_code:
            review(db, ACTOR, twin.id, twin.revision, "market_export", candidate.document_id,
                   "accept", "This file has a different code", "850110", None)
        assert wrong_code.value.code == "trade_code_unsupported"
        result = review(db, ACTOR, twin.id, twin.revision, "market_export", candidate.document_id,
                        "accept", "Reviewed origin report for product and shipment", "841370", None)
        assert result.blockers == ["进口合规"]

        submit(db, ACTOR, twin.id, twin.revision, "market_import",
               _text_pdf(["Destination broker assessment for P100. Commodity code 841370."]), "destination.pdf")
        candidate = next(item for item in case_view(db, twin).trade_reviews if item.key == "market_import")
        assert candidate.document_id
        result = review(db, ACTOR, twin.id, twin.revision, "market_import", candidate.document_id,
                        "accept", "Checked destination restrictions for buyer and product", "841370", None)
        assert not result.blockers
        approved, _ = decide_quote(db, ACTOR, twin.id, twin.revision, "approve_quote")
        assert approved.phase == "awaiting_buyer"
        assert not approved.packet.questions_en
        result = submit(db, ACTOR, twin.id, twin.revision, "market_import",
                        _text_pdf(["Broker correction: licence required. Commodity code 841370."]), "correction.pdf")
        assert result.phase == "review"
        assert result.blockers == ["进口合规"]
        candidate = next(item for item in result.trade_reviews if item.key == "market_import")
        with pytest.raises(APIError) as permit:
            review(db, ACTOR, twin.id, twin.revision, "market_import", candidate.document_id,
                   "accept", None, None, None)
        assert permit.value.code == "trade_preview_incomplete"
        rejected = review(db, ACTOR, twin.id, twin.revision, "market_import", candidate.document_id,
                          "reject", "Licence is still missing", None, None)
        assert rejected.blockers == ["进口合规"]
        assert len(rejected.record.quote_history) == 1


def test_trade_review_http_notifies_the_original_feishu_thread(webhooks):
    from app.db.models import Opportunity
    from app.integrations.feishu_models import FeishuInbox
    from tests.test_feishu import DRAIN_AUTH, ROOT

    client, settings, deliveries, _, sessions = webhooks
    checks = [
        Check("counterparty_screening", "screening", "met", "Screened"),
        Check("counterparty_identity", "identity", "met", "Identity verified"),
        Check("market_import", "import", "unresolved", "Destination proof required"),
        Check("market_export", "export", "unresolved", "Origin proof required"),
    ]
    with sessions.begin() as db:
        twin, _ = setup_deal(db, catalog=True, checks=checks)
        db.get(Opportunity, twin.opportunity_id).market = "DE"
        twin.workflow = {"key": "buyer_inspection", "owners": {
            "qa": str(ACTOR.user_id), "compliance": str(ACTOR.user_id),
        }}
        path = f"/api/v1/deals/{twin.id}/delivery"
        db.add(FeishuInbox(
            event_key=uuid4(), app_id=settings.feishu_app_id, tenant_key=settings.feishu_tenant_key,
            chat_id=settings.feishu_test_chat_id, actor_open_id=next(iter(settings.feishu_user_bindings)),
            user_id=ACTOR.user_id, workspace_id=ACTOR.workspace_id, operation="create_enquiry",
            parameters={"deal_id": str(twin.id), "sent_message_id": "om_trade_thread"},
            received_at=utc_now(), available_at=utc_now(), finished_at=utc_now(),
        ))

    def assert_card(*expected):
        result = client.post(f"{ROOT}/drain?limit=1", headers=DRAIN_AUTH).json()
        assert result["delivered"] == 1, result
        assert all(text in deliveries[-1]["content"] for text in expected)
        with sessions() as db:
            sent = db.scalar(select(FeishuInbox).where(
                FeishuInbox.operation == "delivery_update", FeishuInbox.finished_at.is_not(None),
            ).order_by(FeishuInbox.finished_at.desc()).limit(1))
            assert sent.parameters["reply_to"] == "om_trade_thread"

    chats = "/api/v1/chat/conversations"
    chat_id = client.post(chats, json={"deal_id": str(twin.id)}).json()["id"]
    chat_path = f"{chats}/{chat_id}"
    original = client.get(chat_path).json()["items"]
    current = client.get(path).json()
    assert "Warennummer" in current["packet"]["questions_de"]
    owner = current["qa_owner"]
    assert owner
    assert all(item["assignee_name"] == owner for item in current["packet"]["items"]
               if item["label"] in ("进口合规", "出口合规"))
    for key, party in [("market_export", "Exporter"), ("market_import", "Importer")]:
        document = _text_pdf([
            "Shipment: P100 pump", "Commodity code: 8413.70",
            f"{party}: Example Company Ltd.", "Review conclusion: Filing documents reviewed. No permit required.",
        ])
        post = client.post(f"{path}/trade/{key}/evidence",
                           files={"file": (f"{key}.pdf", document, "application/pdf")},
                           data={"base_revision": current["revision"]})
        assert post.status_code == 200, post.json()
        before_notification = client.get(chat_path).json()["items"]
        assert_card("报价核验待完成", owner, "核对贸易资料", "?view=trade")
        assert client.get(chat_path).json()["items"] == before_notification
        current = post.json()
        item = next(item for item in current["trade_reviews"] if item["key"] == key)
        endpoint = f"{path}/trade/{key}/evidence/{item['document_id']}/preview"
        preview = client.get(endpoint)
        assert preview.status_code == 200
        assert preview.json() == {
            "commodity_code": "841370", "responsible_party": "Example Company Ltd.",
            "shipment": "P100 pump", "review_basis": "Filing documents reviewed. No permit required.",
            "page_indexes": [0], "valid_until": None, "can_accept": True, "warning": None,
        }
        other = "market_export" if key == "market_import" else "market_import"
        assert client.get(endpoint.replace(key, other)).status_code == 409
        decision = {"base_revision": current["revision"], "document_id": item["document_id"], "decision": "accept"}
        stale = client.post(f"{path}/trade/{key}/decision", json={
            **decision, "base_revision": current["revision"] - 1,
        })
        assert stale.status_code == 409
        verified = client.post(f"{path}/trade/{key}/decision", json=decision)
        assert verified.status_code == 200, verified.json()
        current = verified.json()
        review_turn = client.get(chat_path).json()["items"]
        assert len(review_turn) == len(original) + 2
        assert [(item["role"], item["channel"]) for item in review_turn[-2:]] == [
            ("user", "web"), ("assistant", "web"),
        ]
        assert_card("报价核验待完成" if current["blockers"] else "报价待审批")
        assert client.get(chat_path).json()["items"] == review_turn
        original = review_turn
    assert current["blockers"] == []
    approved = client.post(path + "/decision", json={
        "base_revision": current["revision"], "decision": "approve_quote",
    }).json()
    assert approved["phase"] == "awaiting_buyer"
    assert_card("报价已批准")
    accepted = client.post(path + "/decision", json={
        "base_revision": approved["revision"], "decision": "confirm_buyer",
        "reason": "Purchasing confirmed by email reference PQ-62",
    }).json()
    assert accepted["phase"] == "ongoing"
    assert accepted["record"]["order"]["actor"] == str(ACTOR.user_id)
    assert "PQ-62" in accepted["record"]["order"]["text"]
    assert_card("买方已接受", owner, "可用时段")


def test_trade_question_reports_the_specific_state_of_each_checkpoint():
    from app.integrations.feishu_workspace_answers import trade_readiness
    from app.services.delivery import DeliveryCase, DeliveryRecord, TradeReviewItem

    view = DeliveryCase(
        revision=1, phase="review", blockers=["进口合规"], record=DeliveryRecord(),
        trade_reviews=[
            TradeReviewItem(key="market_export", status="met"),
            TradeReviewItem(key="market_import", status="unresolved", document_id=uuid4()),
        ],
    )
    assert trade_readiness(view, "出入口径，出口和进口的材料齐了没？", True).splitlines() == [
        "• 出口合规 · 已核对。", "• 进口合规 · 已收到 PDF，请由合规负责人复核。",
    ]
    assert trade_readiness(view, "What's left on the export side?", False) == "• Export review · Reviewed."
    assert not trade_readiness(view, "那份实测报告现在怎么样了？", True)


def test_web_requirement_report_evaluates_without_a_feishu_thread(webhooks):
    client, settings, *_, sessions = webhooks
    from app.api.providers import get_provider_client

    settings.feishu_app_id = None
    quote = "P100 measured water flow 108 m3/h at 30 m."
    provider = FixedProposal(measure(108, quote))
    client.app.dependency_overrides[get_provider_client] = lambda: provider
    with sessions.begin() as db:
        twin, _ = setup_deal(db)
        finding = db.scalar(select(Finding).where(
            Finding.deal_id == twin.id, Finding.check_key == CHECK,
        ))
        path = f"/api/v1/deals/{twin.id}/requirements/{finding.requirement_id}/evaluate-document"
        revision = twin.revision
    data = _text_pdf([quote])
    stale = client.post(
        path, data={"base_revision": revision + 1},
        files={"file": ("test-report.pdf", data, "application/pdf")},
    )
    assert stale.status_code == 409
    wrong_target = client.post(
        path.replace(str(finding.requirement_id), str(uuid4())),
        data={"base_revision": revision},
        files={"file": ("test-report.pdf", data, "application/pdf")},
    )
    assert wrong_target.status_code == 404
    result = client.post(
        path, data={"base_revision": revision},
        files={"file": ("test-report.pdf", data, "application/pdf")},
    )
    assert result.status_code == 200, result.json()
    updated = result.json()
    assert updated["revision"] > revision
    current = next(
        item for item in updated["findings"] if item["check_key"] == CHECK and item["is_current"]
    )
    assert current["status"] == "met"


@pytest.mark.parametrize("includes_sanctions", [True, False])
def test_task_guidance_reads_current_evidence_requirements_without_sending_a_message(webhooks, includes_sanctions):
    client, *_, sessions = webhooks
    topics = "制裁名单、政治公众人物 PEP" if includes_sanctions else "政治公众人物 PEP"
    with sessions.begin() as db:
        deal, _ = setup_deal(db, checks=[
            Check("market_import", "import", "unresolved", "尚未确认进口申报方。"),
            Check("counterparty_screening", "screening", "unresolved",
                  "筛查服务未返回结果，待重试 · 查询对象 Example Company。"),
            Check("counterparty_person_screening", "screening", "unresolved",
                  f"发现候选匹配：Example Person（{topics}）。请核对身份和名单记录。"),
        ])
        deal_id = str(deal.id)
        task = next(label for label in case_view(db, deal).blockers if label.startswith("P100 ·"))
    route = "/api/v1/chat/conversations"
    thread = client.post(route, json={"deal_id": deal_id}).json()["id"]
    before = client.get(f"{route}/{thread}").json()["items"]

    def guidance(label):
        result = client.get(f"{route}/{thread}/task-guidance", params={"task": label})
        assert result.status_code == 200
        return result.json()["text"]

    assert all(term in guidance(task) for term in ("P100", "105 m³/h", "30 m", "实测"))
    assert all(term in guidance("进口合规") for term in (
        "尚未确认进口申报方", "P100", "进口申报方", "商品编码", "书面",
    ))
    screening = guidance("OpenSanctions 筛查 · 买方联系人")
    assert all(term in screening for term in ("Example Person", "政治公众人物 PEP", "出生日期"))
    assert all(term in screening for term in ("尚未确认", "额外核验", "是否批准结束此项"))
    assert ("适用的制裁限制" in screening) == includes_sanctions
    assert all(term not in screening for term in ("请回复", "上传", "确认匹配", "排除匹配"))
    retry = guidance("OpenSanctions 筛查 · 买方企业")
    assert "重新运行筛查" in retry and "是否批准结束此项" in retry
    assert "请回复文件名和实测数据所在页码" in guidance(task)
    assert "当前" in guidance("不存在的待处理事项")
    assert client.get(f"{route}/{thread}").json()["items"] == before


@pytest.mark.parametrize("screening_status", ["unresolved", "stale", "not_met", None])
def test_owner_can_proceed_without_changing_screening_facts(webhooks, screening_status):
    from app.integrations.feishu_workspace_answers import progress_checklist
    from app.integrations.feishu_documents import _persist_trade_check
    from app.services.delivery import approve_screening
    from app.services.findings import replace_finding

    client, *_, sessions = webhooks
    key = "counterparty_screening"
    label = "OpenSanctions 筛查 · 买方企业"
    explanation = "候选名单记录需要进一步核对。"
    with sessions.begin() as db:
        checks = [Check(key, "screening", screening_status, explanation)] if screening_status else []
        deal, _ = setup_deal(db, catalog=True, checks=checks)
        editor = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "editor", "test")
        with pytest.raises(APIError) as denied:
            approve_screening(db, editor, deal.id, deal.revision, key)
        assert denied.value.status_code == 403
        deal_id, revision = deal.id, deal.revision
    route = f"/api/v1/deals/{deal_id}/delivery/screening/approve"
    chats = "/api/v1/chat/conversations"
    thread = client.post(chats, json={"deal_id": str(deal_id)}).json()["id"]
    result = client.post(route, json={"base_revision": revision, "check": key})
    assert result.status_code == 200, result.text
    assert label not in result.json()["blockers"]
    assert not result.json()["screening_hold"]
    user, reply = client.get(f"{chats}/{thread}").json()["items"][-2:]
    assert user["role"] == "user" and user["content"] == f"批准继续 · {label}"
    assert reply["role"] == "assistant" and reply["content"].startswith(f"已批准继续 · {label}")
    sections = {item["label"]: item["text"] for item in reply["details"]["sections"]}
    assert label in sections["已批准继续"]
    assert label not in sections["已核对"] and label not in sections["待处理"]
    with sessions.begin() as db:
        deal = db.get(Deal, deal_id)
        view = case_view(db, deal)
        assert label in dict(progress_checklist(view))["已批准继续"]
        assert label not in dict(progress_checklist(view))["已核对"]
        if screening_status:
            item = next(item for item in view.packet.items if item.label == label)
            assert item.status == screening_status and item.explanation.endswith(explanation)
        approved, _ = decide_quote(db, ACTOR, deal_id, deal.revision, "approve_quote")
        assert approved.phase == "awaiting_buyer"
        finding = db.scalar(select(Finding).where(Finding.deal_id == deal.id, Finding.check_key == key))
        if finding:
            replace_finding(db, deal, finding, status="unresolved", explanation="新的候选记录。")
        else:
            _persist_trade_check(db, deal, Check(key, "screening", "unresolved", "新的候选记录。"))
        assert label in case_view(db, deal).blockers


def test_screening_approval_leaves_only_unresolved_news_pending(webhooks):
    client, *_, sessions = webhooks
    with sessions.begin() as db:
        deal, _ = setup_deal(db, checks=[
            Check("counterparty_screening", "screening", "unresolved", "Company needs review."),
            Check("counterparty_person_screening", "screening", "unresolved", "Person needs review."),
            Check("adverse_news", "adverse_news", "met", "No company leads."),
            Check("people_adverse_news", "people_adverse_news", "unresolved", "Person news lead."),
        ])
        deal_id, revision = deal.id, deal.revision
        pending = set(case_view(db, deal).blockers)
    route = f"/api/v1/deals/{deal_id}/delivery/screening/approve"
    response = client.post(route, json={"base_revision": revision, "check": "counterparty_person_screening"})
    assert response.status_code == 200, response.text
    view = response.json()
    assert set(view["blockers"]) == pending - {"OpenSanctions 筛查 · 买方联系人"}
    assert view["screening_hold"]
    chats = "/api/v1/chat/conversations"
    thread = client.post(chats, json={"deal_id": str(deal_id)}).json()["id"]
    reply = client.get(f"{chats}/{thread}").json()["items"][-1]
    sections = {item["label"]: item["text"] for item in reply["details"]["sections"]}
    assert set(sections["待处理"].splitlines()) == {f"• {label}" for label in view["blockers"]}
    items = {item["label"]: item for item in view["packet"]["items"]}
    assert items["OpenSanctions 筛查 · 买方联系人"]["checklist_status"] == "approved_to_proceed"
    assert items["OpenSanctions 筛查 · 买方联系人"]["finding_id"]
    assert items["OpenSanctions 筛查 · 买方联系人"]["status"] == "unresolved"
    company_news = items["知乎负面新闻 · 买方企业"]
    assert company_news["checklist_status"] == "verified" and company_news["status"] == "met"
    assert company_news["label"] in sections["已核对"]
    assert company_news["finding_id"] not in view["waivable_risks"]
    contact_news = items["知乎负面新闻 · 买方联系人"]
    assert contact_news["checklist_status"] == "pending"
    assert "知乎负面新闻 · 买方联系人" in sections["待处理"]
    assert "参考 · 待确认" not in sections
    response = client.post(route, json={"base_revision": revision, "check": "counterparty_screening"})
    assert response.status_code == 409
    accepted = client.post(f"/api/v1/deals/{deal_id}/delivery/risk", json={
        "base_revision": view["revision"], "finding_id": contact_news["finding_id"], "reason": "Reviewed the news source.",
    })
    assert accepted.status_code == 200, accepted.text
    news = next(item for item in accepted.json()["packet"]["items"] if item["finding_id"] == contact_news["finding_id"])
    assert news["checklist_status"] == "approved_to_proceed" and news["status"] == "unresolved"
    assert set(accepted.json()["blockers"]) == set(view["blockers"]) - {news["label"]}
    company = client.post(f"/api/v1/deals/{deal_id}/delivery/risk", json={
        "base_revision": accepted.json()["revision"],
        "finding_id": company_news["finding_id"],
        "reason": "This already cleared automatically.",
    })
    assert company.status_code == 409, company.text
    approval = client.get(f"{chats}/{thread}").json()["items"][-2:]
    assert approval[0]["content"] == "批准继续 · 知乎负面新闻 · 买方联系人"
    assert any(section["label"] == "已批准继续" and news["label"] in section["text"]
               for section in approval[1]["details"]["sections"])



def test_latest_legacy_checklist_shows_current_zhihu_findings_without_rewriting_history(webhooks):
    from uuid import UUID
    from app.db.conversations import ConversationMessage

    client, *_, sessions = webhooks
    with sessions.begin() as db:
        deal, _ = setup_deal(db, checks=[
            Check("adverse_news", "adverse_news", "met", "No company leads."),
            Check("people_adverse_news", "people_adverse_news", "unresolved", "Person news lead."),
            Check("counterparty_identity", "identity", "unresolved", "Identity requires review."),
        ])
        deal_id = str(deal.id)
    route = "/api/v1/chat/conversations"
    thread = UUID(client.post(route, json={"deal_id": deal_id}).json()["id"])
    original = [
        {"label": "已核对", "text": "• 买方企业负面新闻"},
        {"label": "待处理", "text": "• 买方身份核实"},
        {"label": "参考 · 待确认", "text": "• 知乎负面新闻 · 买方联系人"},
    ]
    with sessions.begin() as db:
        db.add_all([
            ConversationMessage(conversation_id=thread, role="assistant", content="报价前还有核验事项。",
                                request_key=f"legacy-{index}", details={"sections": original})
            for index in range(2)
        ])
    older, newest = client.get(f"{route}/{thread}").json()["items"]
    assert older["details"]["sections"] == [
        original[0], {"label": "待处理", "text": "• 买方身份核实\n• 知乎负面新闻 · 买方联系人"},
    ]
    sections = {section["label"]: section["text"] for section in newest["details"]["sections"]}
    assert "知乎负面新闻 · 买方企业" in sections["已核对"]
    assert "知乎负面新闻 · 买方企业" not in sections["待处理"]
    assert "知乎负面新闻 · 买方联系人" in sections["待处理"]
    assert "参考 · 待确认" not in sections
    assert "买方身份核实" in sections["待处理"]
    with sessions() as db:
        newest_row = db.get(ConversationMessage, newest["position"])
        assert newest_row.details["sections"] == original


def test_saved_feishu_card_is_served_with_structured_headings(webhooks):
    from uuid import UUID
    from app.db.conversations import ConversationMessage

    client, *_, sessions = webhooks
    route = "/api/v1/chat/conversations"
    with sessions.begin() as db:
        deal, _ = setup_deal(db)
        deal_id = str(deal.id)
    thread = UUID(client.post(route, json={"deal_id": deal_id}).json()["id"])
    content = "报价核验待完成\n**核对结果**\n• 买方身份核实\n**采购明细**\n• HL-F160 × 2"
    with sessions.begin() as db:
        db.add(ConversationMessage(
            conversation_id=thread, role="assistant", channel="feishu",
            request_key="legacy-card", content=content, details={"sources": []},
        ))
    reply = client.get(f"{route}/{thread}").json()["items"][-1]
    assert reply["content"] == "报价核验待完成"
    assert reply["details"]["sections"] == [
        {"label": "核对结果", "text": "• 买方身份核实"},
        {"label": "采购明细", "text": "• HL-F160 × 2"},
    ]


def test_saved_zhihu_receipt_surfaces_the_actual_linked_news_leads(webhooks):
    from app.integrations.due_diligence import zhihu_risk_search
    from app.integrations.providers import ProviderItem

    client, *_, sessions = webhooks
    name = "Alex Example"
    title = "Company investigation names a former director"
    url = "https://publisher.example/articles/1"
    excerpt = "Alex Example was named in a regulatory investigation. The agency has yet to publish its findings."
    lead = ProviderItem("lead-1", title, "a" * 64, url, quote=excerpt)
    unrelated = {"Title": "Different unrelated result", "Url": "https://publisher.example/articles/2"}
    first = ProviderResult("zhihu_global", "ok", "", utc_now(), [lead], response={"Data": {"Items": [
        {"Title": title, "Url": url, "ContentID": "lead-1"}, unrelated,
    ]}})
    second = ProviderResult("zhihu_global", "unavailable", "", utc_now(), [])

    class Provider:
        def zhihu(self, query, *args, **kwargs):
            return first if "enforcement" in query else second

        def analysis_ready(self):
            return True

        def analysis_completion(self, model, instructions, content, *, schema):
            source, = json.loads(content)["articles"]
            assert source["title"] == title
            return json.dumps({"items": [{
                "source_key": source["source_key"], "title_zh": "企业调查报道提到一名前董事",
                "excerpt_zh": "报道称，亚历克斯·埃克桑普尔被列入一项监管调查。",
            }]})

    with sessions.begin() as db:
        deal, _ = setup_deal(db, checks=[zhihu_risk_search(Provider(), name, person=True)])
        deal_id = str(deal.id)
    packet = client.get(f"/api/v1/deals/{deal_id}/delivery").json()["packet"]
    item = next(item for item in packet["items"] if item["label"] == "知乎负面新闻 · 买方联系人")
    search = item["news_search"]
    assert (search["subject"], search["completed_queries"], search["total_queries"]) == (name, 1, 2)
    assert [(lead["title"], lead["publisher"], lead["excerpt"]) for lead in search["leads"]] == [
        (title, "publisher.example", "Alex Example was named in a regulatory investigation."),
    ]
    assert search["leads"][0]["evidence_id"] in item["evidence_ids"]
    assert search["leads"][0]["title_zh"] == "企业调查报道提到一名前董事"
    assert search["leads"][0]["excerpt_zh"] == "报道称，亚历克斯·埃克桑普尔被列入一项监管调查。"
    chats = "/api/v1/chat/conversations"
    thread = client.post(chats, json={"deal_id": deal_id}).json()["id"]
    guidance = client.get(f"{chats}/{thread}/task-guidance", params={"task": item["label"]}).json()["text"]
    assert "企业调查报道提到一名前董事" in guidance and title not in guidance


@pytest.mark.parametrize("verified,pending", [("已核对", "待处理"), ("Verified", "Still open")])
def test_latest_deal_checklist_tracks_current_state_without_a_new_message(webhooks, verified, pending):
    from uuid import UUID
    from app.db.conversations import ConversationMessage
    from app.services.findings import replace_finding

    from app.integrations.compliance_library import research_coverage
    from app.services.delivery import CHECK_LABELS

    client, *_, sessions = webhooks
    news = CHECK_LABELS["people_adverse_news"]
    search = ProviderResult("zhihu", "unavailable", "", utc_now(), [])
    with sessions.begin() as db:
        deal, _ = setup_deal(db, checks=[
            Check("people_adverse_news", "people_adverse_news", "unresolved", "知乎检索未完成，待补查。"),
            research_coverage([search], []),
        ])
        deal_id = deal.id
    route = "/api/v1/chat/conversations"
    thread = UUID(client.post(route, json={"deal_id": str(deal_id)}).json()["id"])
    original = [
        {"label": verified, "text": "—"},
        {"label": pending, "text": f"• {news}"},
        {"label": "知乎合规检索" if verified == "已核对" else "Zhihu compliance search",
         "text": "Search coverage was incomplete."},
    ]
    with sessions.begin() as db:
        db.add(ConversationMessage(
            conversation_id=thread, role="assistant", content="Checklist",
            request_key="current-checklist", details={"sections": original},
        ))
    before = client.get(f"{route}/{thread}").json()["items"][-1]
    before_sections = {section["label"]: section["text"] for section in before["details"]["sections"]}
    assert news in before_sections[pending]
    with sessions.begin() as db:
        deal = db.get(Deal, deal_id)
        finding = db.scalar(select(Finding).where(
            Finding.deal_id == deal.id, Finding.check_key == "people_adverse_news",
        ))
        deal.revision += 1
        replace_finding(db, deal, finding, status="met", explanation="知乎本次未发现同名线索（买方联系人）。")
        revision = deal.revision
    reply = client.get(f"{route}/{thread}").json()["items"][-1]
    sections = {section["label"]: section["text"] for section in reply["details"]["sections"]}
    assert reply["details"]["checklist_revision"] == revision
    assert news in sections[verified]
    assert news not in sections[pending]
    research = sections[original[2]["label"]]
    assert research == ("目前暂无可核对的新线索。" if verified == "已核对" else "No new compliance leads to review yet.")
    assert "Search coverage was incomplete." not in sections.values()
    with sessions() as db:
        assert db.get(ConversationMessage, reply["position"]).details["sections"] == original


def test_deal_checklists_merge_linked_report_actions_and_keep_standalone_evidence(webhooks):
    from app.db.conversations import ConversationMessage

    client, *_, sessions = webhooks
    with sessions.begin() as db:
        deal, _ = setup_deal(db, checks=[
            Check("counterparty_identity", "identity", "unresolved", "Identity requires review"),
        ])
        deal_id = str(deal.id)
        pending = "P100 · water flow ≥ 105 m3/h"
        report = db.scalar(select(Action).where(Action.deal_id == deal.id, Action.finding_id.is_not(None)))
        report.title = "提交工程台架记录"
        db.add(Action(
            id=uuid4(), workspace_id=deal.workspace_id, deal_id=deal.id,
            title="补充现场验收记录", action_type="provide_reference", state="open",
            dedupe_key="independent-receipt",
        ))
    route = "/api/v1/chat/conversations"
    from uuid import UUID
    thread = UUID(client.post(route, json={"deal_id": deal_id}).json()["id"])
    with sessions.begin() as db:
        db.add(ConversationMessage(
            conversation_id=thread, role="assistant", content="报价前还有核验事项。",
            request_key="historical-checklist",
            details={
                "sections": [{"label": "已核对", "text": "暂无已通过的核验项。"}, {"label": "待处理", "text":
                    f"• {pending}\n• 提交工程台架记录\n• 补充现场验收记录\n• 买方身份核实"}],
                "sources": [{"url": f"/twins/{deal_id}"}],
                "steps": ["请向登记联系人核对主体信息。"],
                "choices": [{"label": "请向登记联系人核对主体信息。", "value": "补充核对"}],
            },
        ))
    actual = client.get(f"/api/v1/deals/{deal_id}/delivery").json()["blockers"]
    assert pending in actual and "补充现场验收记录" in actual
    assert "提交工程台架记录" not in actual
    history = client.get(f"{route}/{thread}").json()["items"]
    assert set(history[-1]["details"]["sections"][1]["text"].splitlines()) == {f"• {label}" for label in actual}
    assert history[-1]["details"]["steps"] == []


def test_confirmed_website_enquiry_lists_grounded_measurement_as_an_evidence_task(webhooks):
    _, _, _, _, sessions = webhooks
    data, extracted = enquiry(105)
    with sessions.begin() as db:
        deal = create_enquiry(
            db, ACTOR, uuid4(), "enquiry.pdf", data, parse_enquiry_pdf(data), extracted,
            ProviderResult("zhihu", "no_results", "offline audit", utc_now(), []),
            confirmed_in_website=True,
        )
        requirement = db.scalar(select(Requirement).where(Requirement.deal_id == deal.id))
        assert requirement.review_status == "accepted"
        blockers = case_view(db, deal).blockers
        assert requirement.label in blockers
        assert f"买方要求待审核：{requirement.label}" not in blockers


@pytest.mark.parametrize(
    ("value", "condition", "expected", "cleared"),
    [(108, "30 m", "核验通过", True), (101, "30 m", "未达到买方要求", False),
     (108, "20 m", "未能核验", False), (None, "30 m", "未能核验", False)],
)
@pytest.mark.parametrize("already_accepted", [True, False])
def test_task_upload_reports_outcome_and_refreshes_the_deal_checklist(
    webhooks, value, condition, expected, cleared, already_accepted,
):
    from app.services.conversation_worker import process_one

    client, settings, *_, sessions = webhooks
    with sessions.begin() as db:
        deal, _ = setup_deal(db)
        deal_id = str(deal.id)
        requirement = db.scalar(select(Requirement).where(Requirement.deal_id == deal.id))
        label = requirement.label
        if not already_accepted:
            requirement.review_status = "proposed"
            db.flush()
        task = label if already_accepted else f"买方要求待审核：{label}"
        assert task in case_view(db, deal).blockers
    route = "/api/v1/chat/conversations"
    chat = client.post(route, json={"deal_id": deal_id}).json()["id"]
    quote = f"P100 measured water flow {value} m3/h at {condition}."
    data = _text_pdf([quote]) if value is not None else b"%PDF-broken"
    provider = FixedProposal(
        measure(value, quote).model_copy(update={"conditions": [condition]}),
    ) if value is not None else None
    sent = client.post(f"{route}/{chat}/messages", data={
        "request_id": str(uuid4()), "task": task,
    }, files={"file": ("result.pdf", data, "application/pdf")})
    assert sent.status_code == 202
    with sessions() as db:
        assert process_one(db, settings, provider, position=sent.json()["items"][-1]["position"])
    reply = client.get(f"{route}/{chat}").json()["items"][-1]
    assert reply["content"].startswith(expected)
    checklist = {section["label"]: section["text"] for section in reply["details"]["sections"]}
    assert (label in checklist["已核对"]) == cleared
    assert (label in checklist["待处理"]) != cleared


def test_buyer_identity_evidence_must_match_before_quote_can_proceed(webhooks):
    from app.db.models import Opportunity
    from app.services.trade_review import review, submit

    _, _, _, _, sessions = webhooks
    checks = [
        Check("counterparty_screening", "screening", "met", "Screened"),
        Check("counterparty_identity", "identity", "unresolved", "Identity requires review"),
        Check("market_export", "export", "met", "Reviewed"),
        Check("market_import", "import", "met", "Reviewed"),
    ]
    with sessions.begin() as db:
        twin, _ = setup_deal(db, catalog=True, checks=checks)
        twin.workflow = {"key": "buyer_inspection"}
        buyer = db.get(Opportunity, twin.opportunity_id).buyer_label
        with pytest.raises(APIError) as blocked:
            decide_quote(db, ACTOR, twin.id, twin.revision, "approve_quote")
        assert blocked.value.code == "quote_blocked"
        case = submit(db, EDITOR, twin.id, twin.revision, "counterparty_identity",
                      _text_pdf([f"Legal name: {buyer}", "Register: District register",
                                 "Registration number: HRB 12345"]), "registry-record.pdf")
        doc = next(item for item in case.trade_reviews if item.key == "counterparty_identity")
        assert case.blockers == ["买方身份核实"]
        with pytest.raises(APIError) as mismatch:
            review(db, ACTOR, twin.id, twin.revision, "counterparty_identity", doc.document_id,
                   "accept", "Matched register record", None, None, registration_number="HRB 9")
        assert mismatch.value.code == "buyer_registration_unsupported"
        cleared = review(db, ACTOR, twin.id, twin.revision, "counterparty_identity", doc.document_id,
                         "accept", "Matched register record", None, None, registration_number="HRB 12345")
        assert cleared.blockers == []
        with pytest.raises(APIError) as unapproved:
            decide_quote(db, ACTOR, twin.id, twin.revision, "confirm_buyer")
        assert unapproved.value.code == "quote_approval_required"
        approved, _ = decide_quote(db, ACTOR, twin.id, twin.revision, "approve_quote")
        assert approved.phase == "awaiting_buyer" and not approved.record.order
        accepted_on = utc_now().date()
        ordered, _ = decide_quote(db, ACTOR, twin.id, twin.revision, "confirm_buyer", "Recorded order",
                                  accepted_on=accepted_on)
        assert ordered.phase == "ongoing" and ordered.record.inputs is None
        assert ordered.record.order.accepted_on == accepted_on


@pytest.mark.parametrize("matches", [True, False])
def test_buyer_registration_preview_and_one_click_review(webhooks, matches):
    from app.db.models import Opportunity
    from app.services.trade_review import submit

    client, *_, sessions = webhooks
    with sessions.begin() as db:
        deal, _ = setup_deal(db, catalog=True, checks=[
            Check("counterparty_identity", "identity", "unresolved", "Identity requires review"),
        ])
        buyer = db.get(Opportunity, deal.opportunity_id).buyer_label
        path = f"/api/v1/deals/{deal.id}/delivery/trade/counterparty_identity"
        deal_id = str(deal.id)
        source_name = buyer if matches else "Different Buyer GmbH"
        state = submit(db, EDITOR, deal.id, deal.revision, "counterparty_identity", _text_pdf([
            f"Legal name: {source_name}", "Registration number: HRB 91842",
        ]), "registry-record.pdf")
        doc = next(item for item in state.trade_reviews if item.key == "counterparty_identity")
    preview = client.get(f"{path}/evidence/{doc.document_id}/preview")
    assert preview.status_code == 200, preview.text
    assert preview.json()["buyer_name"] == source_name
    assert preview.json()["registration_number"] == "HRB 91842"
    assert preview.json()["registration_page_index"] == 0
    assert preview.json()["can_accept"] is matches

    decision = client.post(f"{path}/decision", json={
        "document_id": str(doc.document_id), "base_revision": state.revision, "decision": "accept",
    })
    if not matches:
        assert decision.status_code == 422
        assert decision.json()["error"]["code"] == "buyer_name_unsupported"
        return
    assert decision.status_code == 200, decision.text
    assert "买方身份核实" not in decision.json()["blockers"]
    feed = client.post("/api/v1/chat/conversations", json={"deal_id": deal_id}).json()
    request, answer = feed["items"][-2:]
    assert request["content"] == "复核通过 · 买方身份核实"
    sections = {entry["label"]: entry["text"] for entry in answer["details"]["sections"]}
    assert "买方身份核实" in sections["已核对"]
    assert "买方身份核实" not in sections.get("待处理", "")


@pytest.mark.parametrize("matches", [True, False])
@pytest.mark.parametrize("selected_task", [True, False])
def test_registration_upload_refreshes_checklist_without_a_second_action(webhooks, matches, selected_task):
    from app.db.models import Opportunity
    from app.services.conversation_worker import process_one

    client, settings, *_, sessions = webhooks
    with sessions.begin() as db:
        deal, _ = setup_deal(db, checks=[
            Check("counterparty_identity", "identity", "unresolved", "Identity requires review"),
        ])
        deal_id = str(deal.id)
        buyer = db.get(Opportunity, deal.opportunity_id).buyer_label
    source_name = buyer if matches else "Different Buyer GmbH"
    route = "/api/v1/chat/conversations"
    thread = client.post(route, json={"deal_id": deal_id}).json()["id"]
    sent = client.post(f"{route}/{thread}/messages", data={
        "request_id": str(uuid4()), **({"task": "买方身份核实"} if selected_task else {}),
    }, files={"file": ("registry.pdf", _text_pdf([
        f"Legal name: {source_name}", "Registration number: HRB 91842",
    ]), "application/pdf")})
    assert sent.status_code == 202
    with sessions() as db:
        assert process_one(db, settings, None, position=sent.json()["items"][-1]["position"])
    answer = client.get(f"{route}/{thread}").json()["items"][-1]
    sections = {entry["label"]: entry["text"] for entry in answer["details"]["sections"]}
    assert ("买方身份核实" in sections["已核对"]) is matches
    assert ("买方身份核实" in sections["待处理"]) is not matches
    expected = "HRB 91842" if matches else "法定名称"
    assert expected in answer["content"]
    assert answer["details"]["sources"][0]["page_index"] == 0
    assert answer["details"].get("trade_review_task") == (None if matches else "买方身份核实")


@pytest.mark.parametrize(("check", "kind", "party", "label"), [
    ("market_import", "import", "Importer", "进口合规"),
    ("market_export", "export", "Exporter", "出口合规"),
])
@pytest.mark.parametrize(("content", "expected"), [
    (["Review conclusion: Filing reviewed."], "商品编码 841370"),
    ([], "书面复核结论"),
    (["Review conclusion: Filing reviewed.", "Destination country: Germany"], "与商机目的地"),
])
def test_chat_routes_unscoped_shipment_pdf_to_trade_review(webhooks, check, kind, party, label, content, expected):
    from app.services.conversation_worker import process_one

    client, settings, *_, sessions = webhooks
    with sessions.begin() as db:
        deal, _ = setup_deal(db, checks=[Check(check, kind, "unresolved", "Trade review required")])
        deal_id = str(deal.id)
    route = "/api/v1/chat/conversations"
    thread = client.post(route, json={"deal_id": deal_id}).json()["id"]
    sent = client.post(f"{route}/{thread}/messages", data={"request_id": str(uuid4())}, files={
        "file": ("trade.pdf", _text_pdf([
            "Commodity code: 841370", "Shipment: P100 pump", f"{party}: Example Company Ltd.",
            *content,
        ]), "application/pdf"),
    })
    assert sent.status_code == 202
    with sessions() as db:
        assert process_one(db, settings, None, position=sent.json()["items"][-1]["position"])
    answer = client.get(f"{route}/{thread}").json()["items"][-1]
    assert expected in answer["content"]
    assert answer["details"]["sources"][0]["page_index"] == 0
    assert answer["details"]["trade_review_task"] == label
    assert answer["details"]["finding_status"] == "pending_review"
    delivery_path = f"/api/v1/deals/{deal_id}/delivery"
    state = client.get(delivery_path).json()
    item = next(row for row in state["trade_reviews"] if row["key"] == check)
    assert item["filename"] == "trade.pdf"
    preview = client.get(f"{delivery_path}/trade/{check}/evidence/{item['document_id']}/preview")
    assert preview.status_code == 200, preview.text
    assert preview.json()["can_accept"] is (expected == "商品编码 841370")


def test_merged_evidence_routes_all_documents_and_summarizes_once(webhooks):
    from io import BytesIO

    from pypdf import PdfWriter

    from app.services.conversation_worker import process_one

    client, settings, *_, sessions = webhooks
    with sessions.begin() as db:
        deal, _ = setup_deal(db, checks=[
            Check("market_import", "import", "unresolved", "Import review required"),
            Check("market_export", "export", "unresolved", "Export review required"),
        ])
        deal_id = str(deal.id)
    writer = PdfWriter()
    for party in ("Importer", "Exporter"):
        writer.append(BytesIO(_text_pdf([
            "Commodity code: 841370", "Shipment: P100 pump", f"{party}: Example Company Ltd.",
            "Review conclusion: Filing reviewed.", "1 / 1",
        ])))
    data = BytesIO()
    writer.write(data)

    route = "/api/v1/chat/conversations"
    chat = client.post(route, json={"deal_id": deal_id}).json()
    resource = f"{route}/{chat['id']}"
    sent = client.post(f"{resource}/messages", data={"request_id": str(uuid4()), "task": "进口合规"},
                       files={"file": ("evidence.pdf", data.getvalue(), "application/pdf")})
    assert sent.status_code == 202, sent.text
    with sessions() as db:
        assert process_one(db, settings, None, position=sent.json()["items"][-1]["position"])

    previous = {item["position"] for item in chat["items"]}
    answers = [item for item in client.get(resource).json()["items"]
               if item["role"] == "assistant" and item["position"] not in previous]
    assert len(answers) == 1
    assert answers[0]["content"] == "已处理合并 PDF 中的 2 份资料。"
    assert set(answers[0]["details"]["batch_review_tasks"]) == {"进口合规", "出口合规"}
    reviews = client.get(f"/api/v1/deals/{deal_id}/delivery").json()["trade_reviews"]
    assert {review["key"] for review in reviews if review["document_id"]} == {"market_import", "market_export"}


@pytest.mark.parametrize(("matches_shipment", "combined"), [(True, True), (False, True), (True, False)])
def test_chat_routes_customs_pdf_without_a_selected_task(webhooks, matches_shipment, combined):
    from app.db.models import Opportunity
    from app.integrations.compliance_library import catalogue_rule_checks
    from app.integrations.feishu_documents import _persist_trade_check
    from app.services.conversation_worker import process_one

    client, settings, *_, sessions = webhooks
    shipment = "CUSTOMS-710"
    with sessions.begin() as db:
        _seed_compliance_baseline(db)
        deal, product = setup_deal(db, checks=[
            Check("market_import", "import", "unresolved", "Import review required"),
            Check("market_export", "export", "unresolved", "Export review required"),
        ], reference=f"RFQ reference: {shipment}")
        company = db.get(Company, deal.manufacturer_company_id)
        company.jurisdiction = "CN"
        opportunity = db.get(Opportunity, deal.opportunity_id)
        opportunity.market = "DE"
        deal.product_id = product.id
        checks = catalogue_rule_checks(db, origin="CN", destination="DE",
                                      industries={"machinery"}, scope_incomplete=False)
        customs = next(check for check in checks if check.text.startswith("进出口货物申报｜"))
        _persist_trade_check(db, deal, customs)
        deal_id, buyer, exporter = str(deal.id), opportunity.buyer_label, company.legal_name

    packet = _text_pdf([
        f"Buyer: {buyer}", f"Shipment reference: {shipment if matches_shipment else 'OTHER-711'}",
        "Model: P100", "Origin country: China", "Destination country: Germany",
        *([f"Exporter: {exporter}", f"Importer: {buyer}", "Shipment: P100 pump",
           "Commodity code: 841370", "Review conclusion: Shipment documents agree.",
           "Export review: No additional permits are required.",
           "Import review: No additional permits are required."] if combined else []),
        *[line for index, label in enumerate(("Customs declaration", "Commercial and transport documents",
                                             "Permit determination"), start=1)
          for line in (f"Document type: {label}", "Issuer: Meridian Trade Services",
                       f"Record number: CUSTOMS-{index:02}", "Status: Issued")],
    ])
    route = "/api/v1/chat/conversations"
    thread = client.post(route, json={"deal_id": deal_id}).json()["id"]
    sent = client.post(f"{route}/{thread}/messages", data={"request_id": str(uuid4())},
                       files={"file": ("evidence.pdf", packet, "application/pdf")})
    assert sent.status_code == 202
    with sessions() as db:
        assert process_one(db, settings, None, position=sent.json()["items"][-1]["position"])
    answer = client.get(f"{route}/{thread}").json()["items"][-1]
    checklist = {section["label"]: section["text"] for section in answer["details"]["sections"]}
    for label in ("确认进出口货物申报", "出口合规", "进口合规"):
        verified = matches_shipment and (combined or label == "确认进出口货物申报")
        assert (label in checklist["已核对"]) == verified
        assert (label in checklist["待处理"]) != verified
    if matches_shipment:
        assert answer["details"]["finding_status"] == "met"
    else:
        assert "询盘或订单编号" in answer["content"]


@pytest.mark.parametrize(("market", "origin", "has_rule", "expected_document"), [
    ("Germany", "CN", True, "EORI"),
    ("Netherlands", "CN", True, "EORI"),
    ("Germany", "CN", False, None),
    ("Germany", "FR", True, None),
    ("Singapore", "CN", True, "TradeNet 进口许可证"),
])
def test_import_checklist_uses_applicable_library_rules(
    webhooks, market, origin, has_rule, expected_document,
):
    from pathlib import Path

    from app.db.conversations import ConversationMessage
    from app.db.models import ComplianceLibrary, Opportunity
    from app.integrations.feishu_workspace_answers import COMPLIANCE_CHECKLIST_HEADING
    from app.services.conversations import open_conversation

    client, *_, sessions = webhooks
    baseline = json.loads((Path(__file__).parents[1] / "app/data/compliance-baseline.json").read_text())
    if not has_rule:
        for key, entries in baseline["entries"].items():
            baseline["entries"][key] = [entry for entry in entries if entry.get("kind") != "customs"]

    with sessions.begin() as db:
        db.add(ComplianceLibrary(id="baseline:v1", kind="baseline", payload=baseline))
        deal, _ = setup_deal(db, catalog=True, checks=[
            Check("market_import", "import", "unresolved", "尚未确认进口申报方。"),
        ])
        db.get(Opportunity, deal.opportunity_id).market = market
        db.get(Company, deal.manufacturer_company_id).jurisdiction = origin
        thread = open_conversation(db, ACTOR, deal.id)
        db.add(ConversationMessage(
            conversation_id=thread.id, request_key="import-checklist", role="assistant", content="报价前还有核验事项。",
            details={"sections": [{"label": "已核对", "text": "暂无"}, {"label": "待处理", "text": "• 进口合规"}]},
        ))
        path = f"/api/v1/chat/conversations/{thread.id}"
        delivery_path = f"/api/v1/deals/{deal.id}/delivery"

    def sections():
        result = client.get(path)
        assert result.status_code == 200
        return {entry["label"]: entry["text"] for entry in result.json()["items"][-1]["details"]["sections"]}

    heading = COMPLIANCE_CHECKLIST_HEADING[True]
    checklist = sections()
    assert "进口合规" in checklist["待处理"]
    assert (heading in checklist) is bool(expected_document)
    state = client.get(delivery_path).json()
    assert bool(state["packet"]["compliance_followups"]) is bool(expected_document)
    if not expected_document:
        return

    assert expected_document in checklist[heading]
    guidance = client.get(f"{path}/task-guidance", params={"task": "进口合规"}).json()["text"]
    assert expected_document in guidance
    pdf = _text_pdf([
        "Importer: Example Company GmbH", "Shipment: P100 pump", "Commodity code: 841370",
        "Review conclusion: Import filing reviewed.", "EORI: DE123456789",
    ])
    submitted = client.post(f"{delivery_path}/trade/market_import/evidence",
                            files={"file": ("import.pdf", pdf, "application/pdf")},
                            data={"base_revision": state["revision"]})
    assert submitted.status_code == 200, submitted.text
    assert expected_document in sections()[heading]
    state = submitted.json()
    item = next(item for item in state["trade_reviews"] if item["key"] == "market_import")
    approved = client.post(f"{delivery_path}/trade/market_import/decision", json={
        "base_revision": state["revision"], "document_id": item["document_id"], "decision": "accept",
    })
    assert approved.status_code == 200, approved.text
    updated = sections()
    assert "进口合规" in updated["已核对"]
    assert heading not in updated


def test_compliance_search_links_are_saved_only_when_selected(webhooks):
    from app.api.providers import _research_evidence
    from app.db.conversations import ConversationMessage
    from app.db.models import ComplianceLibrary
    from app.integrations.feishu_documents import _new_finding
    from app.integrations.providers import ProviderItem, payload_hash
    from app.services.compliance_documents import collect_documents
    from app.services.conversations import open_conversation
    from app.services.conversation_worker import process_one

    client, settings, *_, sessions = webhooks
    keep = "https://www.zhihu.com/question/1001"
    skip = "https://www.zhihu.com/question/1002"
    with sessions.begin() as db:
        deal, _ = setup_deal(db, catalog=True)
        urls = {}
        for url in (keep, skip):
            item = ProviderItem(
                url, f"Import procedure {url[-4:]}", payload_hash(url), url,
                quote="Ask the consignee for the written import filing record.",
            )
            result = ProviderResult("zhihu", "ok", "", utc_now(), [item])
            urls[url] = _research_evidence(db, deal, item, result)[0].id
        _new_finding(db, deal, check="market_import", kind="import",
                     explanation="进口申报记录待核对。", evidence=list(urls.values()))
        thread = open_conversation(db, ACTOR, deal.id)
        db.add(ConversationMessage(
            conversation_id=thread.id, request_key="discovery-checklist", role="assistant", content="还有待办。",
            details={"sections": [{"label": "已核对", "text": "暂无"}, {"label": "待处理", "text": "• 进口合规"}]},
        ))
        path = f"/api/v1/deals/{deal.id}/delivery"
        chat = f"/api/v1/chat/conversations/{thread.id}"
        deal_id = deal.id

    notes = client.get(chat).json()["items"][-1]["details"]
    assert {item["url"] for item in notes["compliance_discoveries"]} == {keep, skip}
    with sessions() as db:
        assert not any(record.in_workspace and any(source.url in urls for source in record.sources)
                       for record in collect_documents(db, DEMO_WORKSPACE_ID))

    state = client.get(path).json()
    for url, decision in [(keep, "accept"), (skip, "dismiss")]:
        response = client.post(f"{path}/compliance/discovery", json={
            "base_revision": state["revision"], "evidence_id": str(urls[url]), "decision": decision,
        })
        assert response.status_code == 200, response.text
        state = response.json()
        assert url not in {item["url"] for item in state["packet"]["compliance_discoveries"]}
    assert state["packet"]["compliance_discoveries"] == []
    assert "进口合规" in state["blockers"]
    task = "确认进口合规"
    assert task in state["blockers"]
    assert client.get(chat).json()["items"][-1]["details"]["compliance_discoveries"] == []

    guidance = client.get(f"{chat}/task-guidance", params={"task": task}).json()["text"]
    assert "法定名称" in guidance and "PDF" in guidance
    message = client.post(f"{chat}/messages", data={"request_id": str(uuid4()), "task": task},
                          files={"file": ("Buyer-reply.pdf", _text_pdf(["Buyer written confirmation",
                                  "Audit Buyer confirms responsibility for the import filing."]), "application/pdf")})
    assert message.status_code == 202
    with sessions() as db:
        assert process_one(db, settings, object(), position=message.json()["items"][-1]["position"])
    state = client.get(path).json()
    pending = next(item for item in state["packet"]["items"] if item["label"] == task)
    assert task in state["blockers"] and pending["followup_document_id"]
    document = pending["followup_document_id"]
    assert client.get(f"/api/v1/deals/{deal_id}/documents/{document}/file").status_code == 200
    response = client.post(f"/api/v1/deals/{deal_id}/documents/{document}/review",
                           json={"base_revision": state["revision"], "decision": "reject"})
    assert response.status_code == 200, response.text
    state = client.get(path).json()
    assert task in state["blockers"]
    assert next(item for item in state["packet"]["items"] if item["label"] == task)["followup_document_id"] is None

    corrected = client.post(f"{chat}/messages", data={"request_id": str(uuid4()), "task": task},
                            files={"file": ("Corrected-reply.pdf", _text_pdf(["Buyer written confirmation",
                                    "Audit Buyer accepts responsibility for the import filing for this shipment."]),
                                    "application/pdf")})
    assert corrected.status_code == 202
    with sessions() as db:
        assert process_one(db, settings, object(), position=corrected.json()["items"][-1]["position"])
    state = client.get(path).json()
    document = next(item for item in state["packet"]["items"] if item["label"] == task)["followup_document_id"]
    response = client.post(f"/api/v1/deals/{deal_id}/documents/{document}/review",
                           json={"base_revision": state["revision"], "decision": "accept"})
    assert response.status_code == 200, response.text
    state = client.get(path).json()
    assert task not in state["blockers"] and "进口合规" in state["blockers"]
    completed = next(item for item in state["packet"]["items"] if item["label"] == task)
    assert completed["checklist_status"] == "verified"
    assert document in completed["evidence_ids"]

    with sessions.begin() as db:
        rows = db.scalars(select(ComplianceLibrary).where(ComplianceLibrary.kind == "learned")).all()
        assert [row.payload["zhihu_url"] for row in rows] == [keep]
        db.get(Deal, deal_id).lifecycle_state = "archived"
    with sessions() as db:
        saved = {
            source.url for record in collect_documents(db, DEMO_WORKSPACE_ID) if record.in_workspace
            for source in record.sources
        }
        assert keep in saved and skip not in saved


def test_scoped_chat_research_does_not_offer_existing_library_rules_as_discoveries(webhooks):
    from pathlib import Path
    from types import SimpleNamespace

    from app.db.models import ComplianceLibrary, Opportunity
    from app.integrations.providers import ProviderItem, payload_hash
    from app.services.conversation_worker import process_one

    client, settings, *_, sessions = webhooks
    baseline = json.loads((Path(__file__).parents[1] / "app/data/compliance-baseline.json").read_text())
    with sessions.begin() as db:
        db.add(ComplianceLibrary(id="baseline:v1", kind="baseline", payload=baseline))
        deal, _ = setup_deal(db, catalog=True, checks=[Check("market_import", "import", "unresolved", "Import filing pending")])
        db.get(Opportunity, deal.opportunity_id).market = "Singapore"
        db.get(Company, deal.manufacturer_company_id).jurisdiction = "CN"
        deal_id = str(deal.id)

    good = "https://www.zhihu.com/question/9001"
    unrelated = "https://www.zhihu.com/question/9002"

    def research(topic, limit):
        assert "TradeNet" in topic
        return ProviderResult("zhihu", "ok", "", utc_now(), [
            ProviderItem("9001", "新加坡 TradeNet 申报流程", payload_hash(good), good,
                         quote="由进口商或申报代理在 TradeNet 提交本批货物的申请。"),
            ProviderItem("9002", "仓库作业排班", payload_hash(unrelated), unrelated, quote="请将排班记录归档。"),
        ])

    provider = SimpleNamespace(analysis_ready=lambda: False, zhihu=research)
    route = "/api/v1/chat/conversations"
    thread = client.post(route, json={"deal_id": deal_id}).json()["id"]
    for _ in range(2):
        submitted = client.post(f"{route}/{thread}/messages", data={
            "request_id": str(uuid4()), "task": "进口合规",
            "text": "用知乎查：TradeNet 进口许可证 贸易单据",
        })
        assert submitted.status_code == 202
        with sessions() as db:
            assert process_one(db, settings, provider, position=submitted.json()["items"][-1]["position"])
    state = client.get(f"/api/v1/deals/{deal_id}/delivery").json()
    assert state["packet"]["compliance_discoveries"] == []
    assert "进口合规" in state["blockers"]
    with sessions() as db:
        assert not db.scalar(select(ComplianceLibrary).where(ComplianceLibrary.kind == "learned"))


def test_intake_creates_official_clearance_task_without_search():
    from types import SimpleNamespace

    from app.integrations.import_clearance import CHECK_KEY, assess_clearance

    # No search or registry client is needed until the enquiry supplies a number.
    provider = SimpleNamespace()
    buyer = assess_clearance(provider, "CN", "Germany", "Delivery terms: FCA")
    assert buyer.key == CHECK_KEY and buyer.status == "unresolved"
    assert "买方" in buyer.text and "EORI" in buyer.text
    assert buyer.source.provider == "eu_trade" and buyer.additional_sources == ()
    seller = assess_clearance(provider, "CN", "Germany", "Delivery terms: DDP")
    assert "我方" in seller.text and seller.source.items == buyer.source.items
    assert assess_clearance(provider, "FR", "Germany", "Delivery terms: FCA") is None


def test_clearance_backup_only_applies_to_an_unavailable_registry(monkeypatch):
    from app.integrations import import_clearance

    backup = ProviderResult("eu_trade", "ok", "Recorded demo match", utc_now(), [])
    doc = "Buyer: Audit Buyer\nImport declarant: Audit Buyer\nEORI: DE12345"
    monkeypatch.setattr(import_clearance, "validate_eori",
                        lambda *_: ProviderResult("eu_trade", "unavailable", "", utc_now(), []))
    with pytest.raises(APIError) as unavailable:
        import_clearance.verify_submission(None, doc, "Audit Buyer")
    assert unavailable.value.code == "feishu_clearance_retry"
    _, result = import_clearance.verify_submission(None, doc, "Audit Buyer", rehearsal_record=backup)
    assert result is backup

    monkeypatch.setattr(import_clearance, "validate_eori",
                        lambda *_: ProviderResult("eu_trade", "no_results", "", utc_now(), []))
    with pytest.raises(APIError) as rejected:
        import_clearance.verify_submission(None, doc, "Audit Buyer", rehearsal_record=backup)
    assert rejected.value.code == "feishu_clearance_unverified"
    assert import_clearance.pce_rehearsal_registry_record("", doc) is None


@pytest.mark.parametrize("registration, target", [
    (None, "legacy_label"), ("HRB 12345", "legacy_label"), ("HRB 12345", "import"),
    ("HRB 12345", "saved_under_import"), ("HRB 12345", ""),
])
def test_selected_clearance_task_routes_pdf_directly_to_registry_verification(webhooks, monkeypatch, registration, target):
    from types import SimpleNamespace

    from sqlalchemy import event

    from app.db.conversations import ConversationMessage
    from app.integrations import import_clearance
    from app.integrations.feishu_documents import _new_finding, _persist_trade_check
    from app.integrations.providers import ProviderItem
    from app.services import trade_review
    from app.services.conversation_worker import process_one
    from app.services.conversations import open_conversation
    from app.services.delivery import CHECK_LABELS

    client, settings, *_, sessions = webhooks
    number = "DE123456789"
    canonical_task = CHECK_LABELS[import_clearance.CHECK_KEY]
    previous_task = import_clearance.label(import_clearance.BUYER)
    import_task = CHECK_LABELS["market_import"]
    with sessions.begin() as db:
        deal, _ = setup_deal(db, catalog=True)
        check = import_clearance.assess_clearance(object(), "CN", "Germany", "Delivery terms: CIP")
        _persist_trade_check(db, deal, check)
        _new_finding(db, deal, check="counterparty_identity", kind="risk", explanation="待核实登记编号。")
        _new_finding(db, deal, check="market_import", kind="import", explanation="待核对进口资料。")
        deal_id = deal.id
        thread = open_conversation(db, ACTOR, deal.id)
        db.add(ConversationMessage(conversation_id=thread.id, role="assistant", request_key="old-clearance",
                                   content="需要补充资料。",
                                   details={"sections": [{"label": "待处理",
                                                         "text": f"• {canonical_task}\n• {previous_task}"}]}))
        chat = f"/api/v1/chat/conversations/{thread.id}"
        route = f"/api/v1/deals/{deal.id}/delivery"

    def verify(_, details):
        assert details.number == number and details.declarant == "Audit Buyer"
        return ProviderResult("eu_trade", "ok", "Registry match", utc_now(), [
            ProviderItem("eori-test", "Registry record", "hash", import_clearance.REGISTER),
        ])

    monkeypatch.setattr(import_clearance, "validate_eori", verify)
    blockers = client.get(route).json()["blockers"]
    assert canonical_task in blockers and previous_task not in blockers
    section, = client.get(chat).json()["items"][-1]["details"]["sections"]
    assert section["text"] == f"• {canonical_task}"
    guidance = client.get(f"{chat}/task-guidance", params={"task": canonical_task}).json()["text"]
    assert all(term in guidance for term in ("买方法定全称", "进口申报主体", "EORI", "PDF"))
    assert client.get(f"{chat}/task-guidance", params={"task": previous_task}).json()["text"] == guidance
    fields = ["Buyer: Audit Buyer", "Import declarant: Audit Buyer", f"EORI: {number}"]
    if registration:
        fields.extend(["Legal name: Audit Buyer", f"Registration number: {registration}"])
    data = _text_pdf(fields)
    old_document = None
    if target == "saved_under_import":
        with sessions.begin() as db:
            saved = trade_review.submit(db, ACTOR, deal_id, db.get(Deal, deal_id).revision,
                                        "market_import", data, "clearance.pdf")
            old_document = next(row.document_id for row in saved.trade_reviews if row.key == "market_import")
            assert old_document
    selected = {
        "legacy_label": previous_task, "import": import_task,
        "saved_under_import": import_task, "": "",
    }[target]
    sent = client.post(f"{chat}/messages", data={"request_id": str(uuid4()), "task": selected},
                       files={"file": ("clearance.pdf", data, "application/pdf")})
    assert sent.status_code == 202

    def enforce_append_only(_connection, _cursor, statement, _parameters, _context, _executemany):
        sql = statement.lower().strip()
        assert not sql.startswith(("update evidence ", "delete from evidence ",
                                   "update finding_evidence ", "delete from finding_evidence "))

    engine = sessions.kw["bind"]
    event.listen(engine, "before_cursor_execute", enforce_append_only)
    try:
        with sessions() as db:
            assert process_one(db, settings, SimpleNamespace(client=object()),
                               position=sent.json()["items"][-1]["position"])
    finally:
        event.remove(engine, "before_cursor_execute", enforce_append_only)
    view = client.get(route).json()
    blockers = view["blockers"]
    assert canonical_task not in blockers
    assert import_task in blockers
    assert next(row for row in view["trade_reviews"] if row["key"] == "market_import")["document_id"] is None
    assert (CHECK_LABELS["counterparty_identity"] not in blockers) == bool(registration)
    result = client.get(chat).json()["items"][-1]["details"]
    assert result["finding_status"] == "met"
    if old_document:
        assert result["sources"][0]["url"].endswith(f"/{old_document}/file")


def test_saved_rules_return_as_shipment_checks_without_rediscovery(webhooks):
    from app.db.models import ComplianceLibrary
    from app.integrations.compliance_library import learned_rule_checks
    from app.integrations.feishu_documents import _persist_trade_check

    _, _, _, _, sessions = webhooks
    exact = "There is no battery in this shipment."
    shipment = f"The shipment uses protective packaging.\n{exact}"

    class Provider:
        def analysis_ready(self):
            return True

        def zhida_completion(self, _model, _instructions, prompt):
            context = json.loads(prompt)
            assert [rule["topic"] for rule in context["rules"]] == ["Packaging", "Battery"]
            return json.dumps([
                {"index": 0, "reason_quote": "Unverified inference."},
                {"index": 1, "reason_quote": exact},
            ])

    with sessions.begin() as db:
        deal, _ = setup_deal(db)
        for index, (topic, jurisdiction) in enumerate([("Packaging", "DE"), ("Battery", "EU"), ("Other", "SG")]):
            db.add(ComplianceLibrary(
                id=f"reuse-test:{index}", workspace_id=deal.workspace_id, kind="learned",
                payload={"topic": topic, "jurisdiction": jurisdiction,
                         "zhihu_url": f"https://www.zhihu.com/question/{1000000 + index}",
                         "zhihu_excerpt": f"{topic} documentation guidance"},
            ))
        db.flush()
        checks = learned_rule_checks(
            db, Provider(), deal.workspace_id, origin="China", destination="Germany",
            industry="machinery", product="pump", enquiry=shipment,
        )
        assert len(checks) == 1
        finding = _persist_trade_check(db, deal, checks[0])
        db.flush()
        view = case_view(db, deal)
        assert "确认Packaging" in view.blockers
        assert not view.packet.compliance_discoveries
        item = next(item for item in view.packet.items if item.finding_id == finding.id)
        assert item.evidence_ids
        followup = next(item for item in view.packet.compliance_followups if item.task == "确认Packaging")
        assert followup.sources[0].url == "https://www.zhihu.com/question/1000000"


def test_radio_declaration_lead_requires_an_explicit_cited_obligation():
    from app.integrations.compliance_library import NEW_REQUIREMENT, explicit_radio_declaration
    from app.integrations.providers import ProviderItem

    url = "https://www.zhihu.com/question/94621"
    quote = "无线电设备制造商必须按 RED 提供欧盟符合性声明。"
    item = ProviderItem("radio", "2014/53/EU 无线电设备指令", "hash", url, quote=quote)
    result = ProviderResult("zhihu", "ok", "", utc_now(), [item])
    lead = explicit_radio_declaration(result)
    assert lead and lead.items[0].quote == quote
    assert lead.items[0].source_url == url
    assert lead.items[0].summary == f"{NEW_REQUIREMENT}2014/53/EU\n欧盟符合性声明"
    for title, snippet in (
        ("欧盟设备", quote),
        (item.title, "什么是欧盟符合性声明？"),
        (item.title, "欧盟符合性声明通常由制造商提供。"),
    ):
        candidate = ProviderItem("other", title, "hash", url, quote=snippet)
        assert explicit_radio_declaration(ProviderResult("zhihu", "ok", "", utc_now(), [candidate])) is None


def test_pump_pressure_lead_requires_a_live_zhihu_passage_about_scope():
    from dataclasses import replace

    from app.integrations.compliance_library import NEW_REQUIREMENT, PUMP_PRESSURE_TOPIC, pump_pressure_applicability
    from app.integrations.providers import ProviderItem

    quote = "2014/68/EU 的适用范围取决于设备类别和最大允许压力。"
    source = ProviderItem("ped", "欧盟承压设备", "hash", "https://www.zhihu.com/question/42", quote=quote)
    search = ProviderResult("zhihu", "ok", "", utc_now(), [source])
    lead = pump_pressure_applicability(search)
    assert lead and len(lead.items) == 1
    assert lead.items[0].quote == quote
    assert lead.items[0].summary == NEW_REQUIREMENT + PUMP_PRESSURE_TOPIC
    assert lead.items[0].external_id.startswith("compliance:EU:")
    for item in (
        replace(source, quote="2014/68/EU 的适用范围是什么？"),
        replace(source, quote="我们提供承压设备指令认证咨询服务。"),
        replace(source, source_url="https://example.com/question/42"),
    ):
        assert pump_pressure_applicability(replace(search, items=[item])) is None


@pytest.mark.parametrize(("provisioned", "matching_reference"), [(True, True), (True, False), (False, True)])
@pytest.mark.parametrize(("topic", "document_type"), [
    ("机械指令与承压设备指令（PED）适用性", "PED applicability assessment"),
    ("四项重金属限值", "Packaging heavy metals test report"),
    ("外包装标识", "Packaging marking inspection record"),
    ("技术文件保存期", "Packaging technical documentation retention record"),
])
def test_structured_rehearsal_auto_verification_is_shipment_scoped(
    webhooks, provisioned, matching_reference, topic, document_type,
):
    from app.db.models import Opportunity, Workspace
    from app.db.workflows import EvidenceDocument
    from app.integrations.compliance_library import DISCOVERY_FOLLOWUP, submit_discovery_reply
    from app.integrations.feishu_documents import _new_finding

    *_, sessions = webhooks
    with sessions.begin() as db:
        deal, _ = setup_deal(db, catalog=True, reference="RFQ reference: AUDIT-RFQ-781")
        db.get(Opportunity, deal.opportunity_id).market = "DE"
        enquiry = db.scalar(select(EvidenceDocument).where(EvidenceDocument.deal_id == deal.id))
        enquiry.local_bytes = _text_pdf([
            "SIMULATION ONLY", "Buyer: Audit Buyer", "RFQ reference: AUDIT-RFQ-781", "Model: P100",
        ])
        if provisioned:
            workspace = db.get(Workspace, deal.workspace_id)
            workspace.setup = {
                **(workspace.setup or {}),
                "demo_baseline": {"enabled": True},
                "demo_catalog_company_id": str(deal.manufacturer_company_id),
            }
        _new_finding(db, deal, check="compliance_followup_test_record", kind=DISCOVERY_FOLLOWUP,
                     explanation=f"{topic}｜待核对适用性。", evidence=[])
        task = f"确认{topic}"
        if provisioned and matching_reference:
            old_attachment = _text_pdf(["SIMULATION ONLY", "Buyer: Audit Buyer", "Model: P100"])
            old = submit_discovery_reply(db, ACTOR, deal, task, "old-record.pdf", old_attachment)
            assert old.needs_review
        reference = "AUDIT-RFQ-781" if matching_reference else "OTHER-RFQ-782"
        attachment = _text_pdf([
            "SIMULATION ONLY", "Buyer: Audit Buyer", f"Shipment reference: {reference}", "Model: P100",
            f"Document type: {document_type}", "Issuer: Zhiqiu Rehearsal Records Office",
            "Record number: RECORD-781", "Status: Issued",
        ])
        result = submit_discovery_reply(db, ACTOR, deal, task, "record.pdf", attachment)
        assert result.verified == (provisioned and matching_reference)
        assert result.needs_review != result.verified
        if result.verified:
            old_document = db.scalar(select(EvidenceDocument).where(
                EvidenceDocument.deal_id == deal.id, EvidenceDocument.filename == "old-record.pdf",
            ))
            assert old_document.review_state == "rejected"


def test_new_compliance_topics_require_a_new_rule_and_verbatim_zhihu_evidence(webhooks):
    from pathlib import Path
    from types import SimpleNamespace

    from app.db.models import ComplianceLibrary
    from app.integrations.compliance_library import NEW_REQUIREMENT, suggest_uncovered_requirements
    from app.integrations.providers import ProviderItem

    _, *_, sessions = webhooks
    baseline = json.loads((Path(__file__).parents[1] / "app/data/compliance-baseline.json").read_text())
    known = "进口申报主体必须确认这批货物使用的 EORI 编号。"
    novel = "受管制的测试设备须提交专项进口凭证和安全检验记录，请先核对商品范围。"
    article = "https://www.zhihu.com/question/9041"
    search = ProviderResult("zhihu", "ok", "", utc_now(), [
        ProviderItem("9041", "欧盟进口证明文件", "hash", article, quote=known + novel),
    ])
    check = Check("market_import", "import", "unresolved", "Import evidence pending")

    def evaluate(_model, _instructions, content):
        assert any("EORI" in rule["documents"] for rule in json.loads(content)["known"])
        return "```json\n" + json.dumps([
            {"check": check.key, "ref": "R001", "topic": "EORI"},
            {"check": check.key, "ref": "R002", "topic": "货物备案"},
            {"check": check.key, "ref": "R002", "topic": "专项进口凭证", "jurisdiction": "EU",
             "documents": ["安全检验记录", "不存在的证明"]},
        ]) + "\n```"

    provider = SimpleNamespace(analysis_ready=lambda: True, zhida_completion=evaluate)
    with sessions.begin() as db:
        db.add(ComplianceLibrary(id="baseline:v1", kind="baseline", payload=baseline))
        db.flush()
        [updated] = suggest_uncovered_requirements(
            db, provider, DEMO_WORKSPACE_ID, [check], "CN", "DE", "machinery", "Test equipment", search,
        )
        assert updated.status == check.status
        [result] = updated.additional_sources
        [candidate] = result.items
        assert candidate.external_id.startswith("compliance:EU:")
        assert (candidate.source_url, candidate.summary, candidate.quote) == (
            article, NEW_REQUIREMENT + "专项进口凭证\n安全检验记录", novel,
        )
        db.add(ComplianceLibrary(id="learned:test-new-requirement", workspace_id=DEMO_WORKSPACE_ID,
                                 kind="learned", payload={"title": "专项进口凭证", "jurisdiction": "DE",
                                                          "zhihu_url": article}))
        db.flush()
        assert suggest_uncovered_requirements(
            db, provider, DEMO_WORKSPACE_ID, [check], "CN", "DE", "machinery", "Test equipment", search,
        ) == [check]


def _seed_compliance_baseline(db):
    from pathlib import Path

    from app.db.models import ComplianceLibrary

    path = Path(__file__).parents[1] / "app/data/compliance-baseline.json"
    db.add(ComplianceLibrary(id="baseline:v1", kind="baseline", payload=json.loads(path.read_text())))
    db.flush()


@pytest.mark.parametrize(("market", "industry", "expected"), [
    ("DE", "electrical", "电磁兼容性"),
    ("SG", "electrical", "TradeNet 进口许可证"),
    ("US", "textiles", "纺织品标识"),
])
def test_catalogue_rules_remain_pending_after_generic_review(webhooks, market, industry, expected):
    from app.db.models import Opportunity
    from app.integrations.compliance_library import catalogue_rule_checks
    from app.integrations.feishu_documents import _persist_trade_check

    _, _, _, _, sessions = webhooks
    with sessions.begin() as db:
        _seed_compliance_baseline(db)
        deal, _ = setup_deal(db, catalog=True, checks=[
            Check("counterparty_screening", "screening", "met", "Screened"),
            Check("counterparty_identity", "identity", "met", "Identified"),
            Check("market_import", "import", "met", "Generic import document reviewed"),
            Check("market_export", "export", "met", "Generic export document reviewed"),
        ])
        db.get(Opportunity, deal.opportunity_id).market = market
        for rule in catalogue_rule_checks(
            db, origin="CN", destination=market, industries={industry}, scope_incomplete=False,
        ):
            _persist_trade_check(db, deal, rule)

        view = case_view(db, deal)
        assert "进口合规" not in view.blockers
        assert f"确认{expected}" in view.blockers
        with pytest.raises(APIError):
            decide_quote(db, ACTOR, deal.id, deal.revision, "approve_quote")


def test_compliance_coverage_requires_missing_scope_and_distinguishes_search_failure(webhooks):
    from app.integrations.compliance_library import SCOPE_CHECK, catalogue_rule_checks, research_coverage

    _, _, _, _, sessions = webhooks
    with sessions.begin() as db:
        _seed_compliance_baseline(db)
        scope = catalogue_rule_checks(
            db, origin="CN", destination="BR", industries={"unmapped"}, scope_incomplete=False,
        )
        issue = next(check for check in scope if check.key == SCOPE_CHECK)
        assert "目的地及其规则覆盖" in issue.text and "每项产品的行业" in issue.text

    unavailable = ProviderResult("zhihu", "unavailable", "", utc_now(), [])
    no_results = ProviderResult("zhihu", "no_results", "", utc_now(), [])
    assert research_coverage([unavailable], []).status == "unresolved"
    assert research_coverage([no_results], []).status == "met"
    assert research_coverage([no_results], ["unavailable"]).status == "unresolved"


def test_discovery_persists_after_trade_pass_and_saves_its_jurisdiction(webhooks):
    from app.db.models import ComplianceLibrary, Opportunity
    from app.integrations.compliance_library import NEW_REQUIREMENT
    from app.integrations.providers import ProviderItem
    from app.services.compliance_documents import collect_documents

    client, _, _, _, sessions = webhooks
    url = "https://www.zhihu.com/question/904121"
    source = ProviderResult("zhihu", "ok", "", utc_now(), [
        ProviderItem("compliance:EU:fixture", "Shipment evidence", "zhihu-test", url,
                     quote="European Union importers may need a shipment evidence statement.",
                     summary=NEW_REQUIREMENT + "Shipment evidence statement\nshipment evidence statement"),
    ])
    with sessions.begin() as db:
        deal, _ = setup_deal(db, checks=[
            Check("market_import", "import", "met", "Trade documents verified", source),
        ])
        db.get(Opportunity, deal.opportunity_id).market = "DE"
        deal_id = deal.id
    path = f"/api/v1/deals/{deal_id}/delivery"
    view = client.get(path).json()
    [lead] = view["packet"]["compliance_discoveries"]
    assert lead["jurisdiction"] == "EU"
    assert lead["documents"] == ["shipment evidence statement"]
    accepted = client.post(f"{path}/compliance/discovery", json={
        "base_revision": view["revision"], "evidence_id": lead["evidence_id"], "decision": "accept",
    })
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["packet"]["compliance_discoveries"] == []
    assert "确认Shipment evidence statement" in accepted.json()["blockers"]
    with sessions() as db:
        [saved] = db.scalars(select(ComplianceLibrary).where(
            ComplianceLibrary.workspace_id == DEMO_WORKSPACE_ID, ComplianceLibrary.kind == "learned",
        ))
        assert saved.payload["jurisdiction"] == "EU"
        assert saved.payload["zhihu_url"] == url
        assert saved.payload["documents"] == lead["documents"]
        [record] = [item for item in collect_documents(db, DEMO_WORKSPACE_ID)
                    if item.in_workspace and item.title == lead["topic"]]
        assert record.countries == {"EU"}
        assert any(item.url == url for item in record.sources)

    from app.integrations.compliance_library import submit_discovery_reply
    from app.services.deal_assistant import task_guidance

    task = "确认Shipment evidence statement"
    with sessions.begin() as db:
        deal = db.get(Deal, deal_id)
        assert lead["documents"][0] in task_guidance(db, deal, task, case_view(db, deal))
        submit_discovery_reply(db, ACTOR, deal, task, "shipment-statement.pdf", _text_pdf([
            "The declaring agent confirms the requirement applies to this shipment.",
            "The shipment evidence statement for this order is attached.",
        ]))
    pending = client.get(path).json()
    item = next(item for item in pending["packet"]["items"] if item["label"] == task)
    assert item["followup_document_id"] and task in pending["blockers"]
    response = client.post(
        f"/api/v1/deals/{deal_id}/documents/{item['followup_document_id']}/review",
        json={"base_revision": pending["revision"], "decision": "accept"},
    )
    assert response.status_code == 200, response.text
    assert task not in client.get(path).json()["blockers"]


@pytest.mark.parametrize(("explanation", "expected"), [
    ("询盘未提供具名负责人，无法按人名检索。", "not_applicable"),
    ("管理层线索待查，请先核实人员身份及任职关系。", "not_applicable"),
    ("检索对象：Alex Example（买方联系人）。知乎检索未完成，重新提交同一份询盘可重试。", "unresolved"),
])
def test_existing_buyer_contact_news_only_blocks_when_relevant(webhooks, explanation, expected):
    from app.integrations.feishu_workspace_answers import progress_checklist
    from app.services.delivery import CHECK_LABELS

    client, *_, sessions = webhooks
    with sessions.begin() as db:
        deal, _ = setup_deal(db, checks=[
            Check("people_adverse_news", "people_adverse_news", "unresolved", explanation),
        ])
        deal_id = deal.id
        checklist = dict(progress_checklist(case_view(db, deal)))
    detail_path = f"/api/v1/deals/{deal_id}"
    [finding] = [row for row in client.get(detail_path).json()["findings"]
                 if row["check_key"] == "people_adverse_news"]
    view = client.get(f"{detail_path}/delivery").json()
    label = CHECK_LABELS["people_adverse_news"]
    [item] = [row for row in view["packet"]["items"] if row["label"] == label]
    assert item["status"] == finding["status"] == expected
    assert (f"{label}（未提供姓名）" in checklist["已核对"]) == (expected == "not_applicable")
    assert (label in checklist["待处理"]) == (expected == "unresolved")
    assert (label in view["blockers"]) == (expected == "unresolved")
    assert (finding["id"] in view["waivable_risks"]) == (expected == "unresolved")


@pytest.mark.parametrize(("provider_status", "has_lead", "expected"), [
    ("no_results", False, "知乎检索已完成，本次未返回结果。"),
    ("unavailable", False, "目前暂无可核对的新线索。"),
    ("unavailable", True, "目前暂无更多可核对的合规线索。"),
])
def test_checklist_shows_search_coverage_as_a_separate_chat_section(webhooks, provider_status, has_lead, expected):
    from app.integrations.compliance_library import NEW_REQUIREMENT, research_coverage
    from app.integrations.feishu_documents import _persist_trade_check
    from app.integrations.feishu_workspace_answers import progress_checklist
    from app.integrations.providers import ProviderItem

    _, *_, sessions = webhooks
    result = ProviderResult("zhihu", provider_status, "", utc_now(), [])
    with sessions.begin() as db:
        deal, _ = setup_deal(db, checks=[research_coverage([result], [])])
        if has_lead:
            source = ProviderItem("compliance:DE:lead", "包装材料", "hash", "https://www.zhihu.com/question/1001",
                                  quote="请核对工业包装材料的重金属含量。", summary=NEW_REQUIREMENT + "包装重金属")
            lead = ProviderResult("zhihu", "ok", "", utc_now(), [source])
            _persist_trade_check(db, deal, Check(
                "market_import", "import", "unresolved", "待核对进口资料", additional_sources=(lead,),
            ))
            db.flush()
        view = case_view(db, deal)
        checklist = dict(progress_checklist(view))

    assert "知乎合规检索" not in checklist["已核对"]
    assert checklist["知乎合规检索"] == expected
    [coverage] = [item for item in view.packet.items if item.label == "知乎合规检索"]
    assert (coverage.status == "met") == (provider_status == "no_results")


def test_compliance_retry_survives_cooldown_and_resumes_once(webhooks, monkeypatch):
    from datetime import timedelta

    from app.db.workflows import CaseJob
    from app.db.workspace_files import WorkspaceFile
    from app.integrations.compliance_library import RESEARCH_COVERAGE
    from app.services import compliance_retry

    *_, sessions = webhooks
    now = utc_now()
    reset = now + timedelta(hours=4)
    calls = []
    monkeypatch.setattr(compliance_retry, "utc_now", lambda: now)

    class Provider:
        def analysis_ready(self):
            return True

        def zhihu_retry_at(self, name):
            return reset if name == "zhida_openai" and now < reset else None

    def reassess(db, deal, provider, *, enquiry_text, retry_incomplete_only):
        assert retry_incomplete_only and "Original shipment" in enquiry_text
        calls.append(deal.id)
        compliance_retry._coverage(db, deal).status = "met"
        db.flush()
        return True

    monkeypatch.setattr(compliance_retry, "reassess_deal_rules", reassess)
    with sessions.begin() as db:
        deal, _ = setup_deal(db, checks=[
            Check(RESEARCH_COVERAGE, RESEARCH_COVERAGE, "unresolved", "Pending research"),
        ])
        file = WorkspaceFile(workspace_id=DEMO_WORKSPACE_ID, filename="enquiry.pdf",
                             digest="sample", data=_text_pdf(["Original shipment"]))
        db.add(file)
        db.flush()
        compliance_retry.enqueue(db, ACTOR, deal, file)
        db.flush()
        compliance_retry.enqueue(db, ACTOR, deal, file)
        deal_id = deal.id
        revision = deal.revision

    now += timedelta(seconds=61)
    with sessions() as db:
        assert compliance_retry.process_one(db, Provider())
        [job] = db.scalars(select(CaseJob).where(CaseJob.kind == compliance_retry.KIND))
        assert job.status == "queued" and job.result_payload["attempts"] == 0
        assert db.get(Deal, deal_id).revision == revision
        assert not compliance_retry.process_one(db, Provider())
    assert not calls

    now = reset + timedelta(seconds=6)
    with sessions() as db:
        assert compliance_retry.process_one(db, Provider())
        [job] = db.scalars(select(CaseJob).where(CaseJob.kind == compliance_retry.KIND))
        assert job.status == "completed" and job.result_payload["attempts"] == 1
        assert db.get(Deal, deal_id).revision == revision + 1
        assert not compliance_retry.process_one(db, Provider())
    assert calls == [deal_id]


def test_compliance_retry_resumes_exhausted_jobs_and_stops_only_on_recovery(webhooks, monkeypatch):
    from datetime import timedelta
    from uuid import UUID

    from app.db.conversations import ConversationMessage
    from app.db.workflows import CaseJob
    from app.integrations.compliance_library import RESEARCH_COVERAGE
    from app.services import compliance_retry

    client, *_, sessions = webhooks
    now = utc_now()
    calls = []
    monkeypatch.setattr(compliance_retry, "utc_now", lambda: now)

    class Provider:
        def analysis_ready(self):
            return True

        def zhihu_retry_at(self, name):
            return None

    def reassess(db, deal, provider, **kwargs):
        calls.append(deal.id)
        if len(calls) < 3:
            return False
        coverage = compliance_retry._coverage(db, deal)
        coverage.status = "met"
        coverage.explanation = "知乎检索已完成，本次未返回结果。"
        return True

    monkeypatch.setattr(compliance_retry, "reassess_deal_rules", reassess)
    with sessions.begin() as db:
        deal, _ = setup_deal(db, checks=[
            Check(RESEARCH_COVERAGE, RESEARCH_COVERAGE, "unresolved", "Pending research"),
        ])
        assert compliance_retry._enqueue(db, ACTOR.user_id, deal, ready_at=now)
        db.flush()
        job = db.scalar(select(CaseJob).where(CaseJob.kind == compliance_retry.KIND))
        job.status = "failed"
        job.result_payload = {**job.result_payload, "attempts": 4}
        job_id, deal_id = job.id, deal.id

    route = "/api/v1/chat/conversations"
    thread = UUID(client.post(route, json={"deal_id": str(deal_id)}).json()["id"])
    with sessions.begin() as db:
        db.add(ConversationMessage(
            conversation_id=thread, role="assistant", content="报价前还有核验事项。",
            request_key="retry-checklist", details={"sections": [
                {"label": "已核对", "text": "已核对"},
                {"label": "待处理", "text": "待处理"},
            ]},
        ))

    def chat_status():
        message = client.get(f"{route}/{thread}").json()["items"][-1]
        return next(row["text"] for row in message["details"]["sections"] if row["label"] == "知乎合规检索")

    assert chat_status() == "目前暂无可核对的新线索。"
    for attempt in (5, 6, 7):
        with sessions() as db:
            assert compliance_retry.process_one(db, Provider())
            [job] = db.scalars(select(CaseJob).where(CaseJob.kind == compliance_retry.KIND))
            assert job.id == job_id and job.result_payload["attempts"] == attempt
            assert job.status == ("completed" if attempt == 7 else "queued")
            assert not compliance_retry.process_one(db, Provider())
        now += timedelta(seconds=compliance_retry.BACKOFF[-1] + 1)
    assert calls == [deal_id] * 3
    assert "本次未返回结果" in chat_status()


@pytest.mark.parametrize("source_kind", ["feishu_pdf", "feishu_purchase_schedule", "typed", "existing"])
def test_worker_recovers_incomplete_deals_without_a_website_upload(webhooks, monkeypatch, source_kind):
    from app.api.workflows import CreateDeal, ManualLead, open_deal
    from app.db.models import DealEvent, Opportunity
    from app.db.workflows import CaseJob, EvidenceDocument
    from app.integrations.compliance_library import RESEARCH_COVERAGE
    from app.integrations.feishu_documents import _new_finding
    from app.services import compliance_retry

    *_, sessions = webhooks
    calls = []

    class Provider:
        def analysis_ready(self):
            return True

        def zhihu_retry_at(self, name):
            return None

    def reassess(db, deal, provider, *, enquiry_text, retry_incomplete_only):
        assert retry_incomplete_only
        calls.append((deal.id, enquiry_text))
        compliance_retry._coverage(db, deal).status = "met"
        db.flush()
        return True

    monkeypatch.setattr(compliance_retry, "reassess_deal_rules", reassess)
    with sessions.begin() as db:
        checked = open_deal(db, ACTOR, CreateDeal(lead=ManualLead(
            submission_id=uuid4(), title="Reviewed enquiry", market="Canada",
            counterparty_name="Audit Buyer", counterparty_role="buyer",
        )))
        _new_finding(db, checked, check=RESEARCH_COVERAGE, kind=RESEARCH_COVERAGE,
                     status="met", explanation="Already researched")
        pending = Check(RESEARCH_COVERAGE, RESEARCH_COVERAGE, "unresolved", "Pending research")
        if source_kind.startswith("feishu_"):
            deal, _ = setup_deal(db, checks=[pending])
            expected = "P100 minimum water flow 105 m3/h at 30 m."
            if source_kind == "feishu_purchase_schedule":
                document = db.scalar(select(EvidenceDocument).where(EvidenceDocument.deal_id == deal.id))
                db.add(DealEvent(
                    id=uuid4(), workspace_id=deal.workspace_id, deal_id=deal.id, revision=deal.revision,
                    sequence=10, kind="enquiry.purchase_schedule", actor_id=ACTOR.user_id,
                    occurred_at=utc_now(), payload_json={"items": [{"evidence_id": str(document.id)}]},
                ))
        else:
            deal = open_deal(db, ACTOR, CreateDeal(lead=ManualLead(
                submission_id=uuid4(), title="Manual pump enquiry", market="Canada",
                counterparty_name="Audit Buyer", counterparty_role="buyer",
            )))
            _new_finding(db, deal, check=pending.key, kind=pending.kind, explanation=pending.text)
            expected = deal.title
            if source_kind == "typed":
                opportunity = db.get(Opportunity, deal.opportunity_id)
                evidence = db.scalar(select(Evidence).where(
                    Evidence.deal_id == deal.id, Evidence.source_snapshot_id == opportunity.source_snapshot_id,
                ))
                evidence.quote = expected = "Buyer enquiry from the workspace chat."
        deal_id = deal.id
        checked_id = checked.id

    with sessions() as db:
        assert compliance_retry.process_one(db, Provider())
        assert len(calls) == 1 and calls[0][0] == deal_id and expected in calls[0][1]
        assert not compliance_retry.process_one(db, Provider())
        [job] = db.scalars(select(CaseJob).where(CaseJob.kind == compliance_retry.KIND))
        assert job.status == "completed" and job.related_document_id is None
        assert db.get(Deal, checked_id).revision == 1


@pytest.mark.parametrize(("industry", "expected"), [
    (None, {"Location rule"}), ("machinery", {"Location rule", "Machinery rule"}),
    ("electrical", {"Location rule", "Electrical rule"}),
])
def test_compliance_intake_links_saved_rules_to_supported_scope(webhooks, industry, expected):
    from app.db.models import ComplianceLibrary, Company
    from app.services.enquiry_intake import evaluate_rules

    *_, sessions = webhooks

    class OfflineClassifier:
        def analysis_ready(self):
            return False

    with sessions.begin() as db:
        _seed_compliance_baseline(db)
        deal, product = setup_deal(db)
        db.get(Company, deal.manufacturer_company_id).jurisdiction = "CN"
        product.attributes_json = {"industry": industry} if industry else {}
        for index, (topic, country, sector) in enumerate([
            ("Location rule", "DE", None), ("Machinery rule", "DE", "machinery"),
            ("Electrical rule", "DE", "electrical"), ("Other market rule", "SG", None),
        ]):
            db.add(ComplianceLibrary(
                id=f"scope-selection:{index}", workspace_id=deal.workspace_id, kind="learned",
                payload={"topic": topic, "jurisdiction": country, "industry": sector,
                         "zhihu_url": f"https://www.zhihu.com/question/{1002000 + index}"},
            ))
        db.flush()
        checks = evaluate_rules(
            db, OfflineClassifier(), deal.workspace_id, [], None, origin="China", destination="Germany",
            models=[product], scope_incomplete=False, product=product.name, passage="P100 industrial pump",
        )
        linked = {check.text.partition("｜")[0] for check in checks if check.key.startswith("compliance_followup_")}
        assert linked == expected
        assert ("合规适用范围" in {check.text.partition("｜")[0] for check in checks}) is (industry is None)


def test_compliance_retry_updates_scope_after_catalogue_industry_becomes_known(webhooks):
    from app.db.models import Company, Opportunity
    from app.integrations.compliance_library import RESEARCH_COVERAGE, SCOPE_CHECK
    from app.services.enquiry_intake import reassess_deal_rules

    *_, sessions = webhooks

    class Provider:
        def analysis_ready(self):
            return False

        def zhihu(self, *_args):
            return ProviderResult("zhihu", "no_results", "", utc_now(), [])

    with sessions.begin() as db:
        _seed_compliance_baseline(db)
        deal, product = setup_deal(db, checks=[
            Check(RESEARCH_COVERAGE, RESEARCH_COVERAGE, "unresolved", "Retry research"),
            Check(SCOPE_CHECK, "compliance_discovery_followup", "unresolved", "合规适用范围｜待确认行业。"),
        ])
        deal.product_id = product.id
        db.get(Company, deal.manufacturer_company_id).jurisdiction = "CN"
        db.get(Opportunity, deal.opportunity_id).market = "Germany"
        product.attributes_json = {"industry": "machinery"}
        db.flush()
        assert reassess_deal_rules(db, deal, Provider(), enquiry_text="P100 pump", retry_incomplete_only=True)
        view = case_view(db, deal)
        assert "确认合规适用范围" not in view.blockers
        assert any("进口申报与 EORI" in label for label in view.blockers)


@pytest.mark.parametrize("evidence_kind", [
    "complete", "structured_without_provider", "missing_second_record", "wrong_buyer", "wrong_shipment", "invented_quote",
    "reviewed_optional_exclusion", "unreviewed_optional_exclusion", "required_item_exclusion",
    "simulation_optional_exclusion",
])
def test_catalogue_compliance_pdf_clears_only_with_grounded_shipment_documents(webhooks, evidence_kind):
    from app.db.models import Company, FindingEvidence, Opportunity
    from app.integrations.compliance_library import DISCOVERY_FOLLOWUP, SCOPE_CHECK, catalogue_rule_checks
    from app.integrations.feishu_documents import _pdf, _persist_trade_check
    from app.services.conversation_worker import process_one
    from app.services.purchase_scope_revision import _current_schedule

    client, settings, *_, sessions = webhooks
    with sessions.begin() as db:
        _seed_compliance_baseline(db)
        if evidence_kind == "structured_without_provider":
            from copy import deepcopy
            from app.db.models import ComplianceLibrary

            baseline = db.get(ComplianceLibrary, "baseline:v1")
            payload = deepcopy(baseline.payload)
            for entry in payload["entries"]["DE:electrical"]:
                if entry["title"] == "电磁兼容性":
                    entry["documents"] = ["Technical file", "Conformity assessment"]
            baseline.payload = payload
        reference_label = "Packing unit reference" if evidence_kind == "structured_without_provider" else "RFQ reference"
        deal, product = setup_deal(db, catalog=True, reference=f"{reference_label}: AUDIT-RFQ-781")
        db.get(Company, deal.manufacturer_company_id).jurisdiction = "CN"
        db.get(Opportunity, deal.opportunity_id).market = "DE"
        deal.product_id = product.id
        checks = catalogue_rule_checks(db, origin="CN", destination="DE",
                                        industries={"electrical"}, scope_incomplete=False)
        rule = next(check for check in checks if check.text.startswith("电磁兼容性｜"))
        _persist_trade_check(db, deal, rule)
        if evidence_kind.endswith("_exclusion"):
            shipment = _current_schedule(db, deal)
            requested = shipment.payload_json["items"]
            shipment.payload_json = {
                **shipment.payload_json,
                "items": [*requested, {
                    **requested[0], "model": "KIT-20 relays",
                    "description": "Optional spare kit" if evidence_kind != "required_item_exclusion" else "Spare kit",
                }],
            }
            accepted = evidence_kind != "unreviewed_optional_exclusion"
            scope = Finding(
                id=uuid4(), workspace_id=deal.workspace_id, deal_id=deal.id, check_key=SCOPE_CHECK,
                kind=DISCOVERY_FOLLOWUP, status="met" if accepted else "unresolved",
                explanation="合规适用范围｜已提交供货范围", is_current=True, created_revision=deal.revision,
                evaluated_at=utc_now(),
            )
            db.add(scope)
            exclusion = "The separately quoted KIT-20 relay kits are optional and excluded from the order."
            scope_text = ["Audit Buyer P100", "RFQ reference: AUDIT-RFQ-781", exclusion]
            if evidence_kind == "simulation_optional_exclusion":
                scope_text.insert(0, "SIMULATION ONLY")
            pdf = _text_pdf(scope_text)
            doc = _pdf(db, deal, pdf, "scope.pdf", parse_enquiry_pdf(pdf),
                       quote=exclusion,
                       summary="Shipment scope", review_state="accepted" if accepted else "pending")
            db.add(FindingEvidence(
                id=uuid4(), workspace_id=deal.workspace_id, deal_id=deal.id, finding_id=scope.id,
                evidence_id=doc.id, relation="supports" if accepted else "context",
            ))
        deal_id = str(deal.id)

    first = "Technical file TF-011 issued by Valence Labs for Audit Buyer P100."
    second = "Conformity assessment EMC-012 issued by Valence Labs for Audit Buyer P100."
    evidence = [first, second]
    if evidence_kind == "missing_second_record":
        evidence.pop()
    elif evidence_kind == "wrong_buyer":
        evidence = [line.replace("Audit Buyer", "Other Buyer") for line in evidence]
    elif evidence_kind == "structured_without_provider":
        evidence = ["Audit Buyer P100", "Document type: Technical file", "Issuer: Valence Labs",
                    "Record number: TF-011", "Status: Issued", "Document type: Conformity assessment",
                    "Issuer: Valence Labs", "Record number: EMC-012", "Status: Issued"]
    evidence.append("RFQ reference: AUDIT-RFQ-781" if evidence_kind != "wrong_shipment" else "RFQ reference: AUDIT-RFQ-782")

    class EvidenceReader:
        def analysis_ready(self):
            return True

        def analysis_completion(self, model, instructions, content, *, schema):
            return json.dumps({"records": [
                {"requirement": 0, "page": 0, "quote": first, "issuer": "Valence Labs", "reference": "TF-011"},
                {"requirement": 1, "page": 0, "quote": (
                    second if evidence_kind != "invented_quote" else second.replace("012", "999")
                ), "issuer": "Valence Labs", "reference": "EMC-012"},
            ]})

    task = "确认电磁兼容性"
    base = "/api/v1/chat/conversations"
    chat = client.post(base, json={"deal_id": deal_id}).json()["id"]
    task_context = {} if evidence_kind == "structured_without_provider" else {"task": task}
    sent = client.post(f"{base}/{chat}/messages", data={"request_id": str(uuid4()), **task_context},
                       files={"file": ("proof.pdf", _text_pdf(evidence), "application/pdf")})
    assert sent.status_code == 202
    with sessions() as db:
        provider = None if evidence_kind == "structured_without_provider" else EvidenceReader()
        assert process_one(db, settings, provider, position=sent.json()["items"][-1]["position"])
    reply = client.get(f"{base}/{chat}").json()["items"][-1]
    checklist = {section["label"]: section["text"] for section in reply["details"]["sections"]}
    verified = evidence_kind in {"complete", "structured_without_provider", "reviewed_optional_exclusion"}
    assert (task in checklist["待处理"]) is not verified
    if verified:
        assert reply["details"]["finding_status"] == "met"
        assert reply["details"]["sources"][0]["page_index"] == 0
        assert "TF-011" in reply["content"]
    else:
        assert reply["details"]["finding_status"] == "pending_review"


@pytest.mark.parametrize("market,expected", [("DE", "met"), ("US", "unresolved")])
def test_reusable_product_record_respects_its_market(webhooks, market, expected):
    from copy import deepcopy

    from app.db.models import ComplianceLibrary, Opportunity
    from app.integrations.compliance_library import catalogue_rule_checks
    from app.integrations.feishu_documents import _persist_trade_check
    from app.services.shipment_compliance import apply_catalogue_product_evidence

    *_, sessions = webhooks
    with sessions.begin() as db:
        _seed_compliance_baseline(db)
        baseline = db.get(ComplianceLibrary, "baseline:v1")
        updated = deepcopy(baseline.payload)
        original = next(rule for rule in updated["entries"]["DE:machinery"] if rule["title"] == "现行机械指令及声明")
        original["title"] = "Current Machinery Directive"
        baseline.payload = updated
        deal, product = setup_deal(db, catalog=True)
        company = db.get(Company, deal.manufacturer_company_id)
        company.jurisdiction = "CN"
        db.get(Opportunity, deal.opportunity_id).market = "DE"
        checks = catalogue_rule_checks(db, origin="CN", destination="DE",
                                      industries={"machinery"}, scope_incomplete=False)
        check = next(check for check in checks if check.text.startswith("Current Machinery Directive｜"))
        finding = _persist_trade_check(db, deal, check)
        pdf = _text_pdf([
            "Model: P100", f"Market: {market}", "Valid until: 2099-12-31",
            "Requirement: Current Machinery Directive", "Rule source: https://eur-lex.europa.eu/eli/dir/2006/42/oj",
            *[line for index, label in enumerate(("EC Declaration of Conformity", "Technical file", "Operating instructions"))
              for line in (f"Document type: {label}", f"Issuer: {company.legal_name}",
                           f"Record number: AUDIT-{index + 10}", "Status: Issued")],
        ])
        ingest_product_document(db, ACTOR, product.id, "product-conformity", "controlled.pdf", pdf)
        apply_catalogue_product_evidence(db, deal, finding, (product,))
        assert finding.status == expected


@pytest.mark.parametrize("case", [
    "unrelated", "wrong_issuer", "simulation", "simulation_metadata", "split", "split_duplicate",
])
def test_tradenet_evidence_requires_the_right_records_and_issuers(webhooks, case):
    from copy import deepcopy
    from io import BytesIO

    from pypdf import PdfWriter

    from app.db.models import Company, ComplianceLibrary, DealEvent, FindingEvidence, Opportunity
    from app.integrations.compliance_library import catalogue_rule_checks
    from app.integrations.feishu_documents import _persist_trade_check
    from app.services.conversation_worker import process_one

    client, settings, *_, sessions = webhooks
    task = "确认TradeNet 进口许可证"
    types = ["TradeNet import permit", "Trade documents", "Competent authority approval"]
    with sessions.begin() as db:
        _seed_compliance_baseline(db)
        baseline = db.get(ComplianceLibrary, "baseline:v1")
        payload = deepcopy(baseline.payload)
        for entry in payload["entries"]["SG:electrical"]:
            if entry["title"] == "TradeNet 进口许可证":
                entry["documents"] = types
        baseline.payload = payload
        deal, product = setup_deal(db, catalog=True, reference="RFQ reference: AUDIT-RFQ-781")
        db.get(Company, deal.manufacturer_company_id).jurisdiction = "CN"
        db.get(Opportunity, deal.opportunity_id).market = "SG"
        deal.product_id = product.id
        rule = next(check for check in catalogue_rule_checks(
            db, origin="CN", destination="SG", industries={"electrical"}, scope_incomplete=False,
        ) if check.text.startswith("TradeNet 进口许可证｜"))
        _persist_trade_check(db, deal, rule)
        deal_id = deal.id
        check_key = rule.key

    issuers = ["Singapore Customs", "Audit Buyer", "Singapore Customs"]
    references = ["TN-111", "IN-222", "CA-333"]
    if case == "wrong_issuer":
        issuers[0] = "Valence Labs"
    unrelated = [f"Meeting agenda reference {ref} shared by {issuer}."
                 for issuer, ref in zip(issuers, references, strict=True)]

    class Reader:
        def analysis_ready(self):
            return True

        def analysis_completion(self, *args, **kwargs):
            return json.dumps({"records": [
                {"requirement": index, "page": 0, "quote": quote, "issuer": issuers[index],
                 "reference": references[index]}
                for index, quote in enumerate(unrelated)
            ] if case == "unrelated" else []})

    header = ["Audit Buyer P100", "RFQ reference: AUDIT-RFQ-781"]
    if case == "simulation":
        header.insert(0, "SIMULATION ONLY")
    records = [
        [f"Document type: {kind}", f"Issuer: {issuer}", f"Record number: {ref}", "Status: Issued"]
        for kind, issuer, ref in zip(types, issuers, references, strict=True)
    ]
    if case == "unrelated":
        uploads = [unrelated]
    elif case in {"split", "split_duplicate"}:
        uploads = [records[0], records[0] if case == "split_duplicate" else records[1] + records[2]]
    else:
        uploads = [sum(records, [])]

    base = "/api/v1/chat/conversations"
    chat = client.post(base, json={"deal_id": str(deal_id)}).json()["id"]
    for index, lines in enumerate(uploads):
        pdf = _text_pdf(header + lines)
        if case == "simulation_metadata":
            writer = PdfWriter(clone_from=BytesIO(pdf))
            writer.add_metadata({"/Title": "SIMULATION ONLY"})
            output = BytesIO()
            writer.write(output)
            pdf = output.getvalue()
        sent = client.post(f"{base}/{chat}/messages", data={"request_id": str(uuid4()), "task": task},
                           files={"file": (f"proof-{index}.pdf", pdf, "application/pdf")})
        assert sent.status_code == 202
        with sessions() as db:
            assert process_one(db, settings, Reader(), position=sent.json()["items"][-1]["position"])
        reply = client.get(f"{base}/{chat}").json()["items"][-1]
        should_clear = case == "split" and index == 1
        assert (reply["details"]["finding_status"] == "met") is should_clear

    with sessions() as db:
        current = db.scalar(select(Finding).where(
            Finding.deal_id == deal_id, Finding.check_key == check_key, Finding.is_current.is_(True),
        ))
        assert (current.status == "met") is (case == "split")
        if case == "split":
            sources = reply["details"]["sources"]
            assert {(source["label"], source["page_index"]) for source in sources} == {
                ("proof-0.pdf", 0), ("proof-1.pdf", 0),
            }
            linked = set(db.scalars(select(FindingEvidence.evidence_id).where(
                FindingEvidence.finding_id == current.id, FindingEvidence.relation == "supports",
            )))
            event = db.scalar(select(DealEvent).where(
                DealEvent.deal_id == deal_id, DealEvent.kind == "compliance.followup_verified",
            ))
            audited = {record["evidence_id"] for record in event.payload_json["records"]}
            assert len(audited) == 2
            assert audited <= {str(evidence_id) for evidence_id in linked}


def test_industrial_inspection_research_fallback_omits_unrelated_factory_articles():
    from uuid import uuid4

    from app.integrations.feishu_workspace_answers import Source, _research_excerpt_answer
    from app.integrations.zhida import AnalysisEvidence

    def lead(title, excerpt, slug):
        label = f"知乎 · {title}"
        return Source(AnalysisEvidence(uuid4(), label, excerpt), f"https://zhuanlan.zhihu.com/p/{slug}", label)

    relevant = lead("工业远程验收", "装备制造企业可用视频见证工厂验收。", "1")
    unrelated = lead("视频验厂真的有用吗", "采购儿童套装时可以用视频查看面料和尺码。", "2")
    answer = _research_excerpt_answer("请用知乎查工厂验收的远程见证建议。", [relevant, unrelated])

    assert answer.sources == (relevant,)
    assert answer.steps
    assert "儿童套装" not in answer.text
    assert _research_excerpt_answer("请用知乎查工厂验收的远程见证建议。", [unrelated]) is None


@pytest.mark.parametrize(("name", "industries"), [
    ("Electric vertical turbine fire pump assembly", {"machinery"}),
    ("电动立式消防泵", {"machinery"}),
    ("Fire pump controller", set()),
    ("Pump assembly with optional control panel", set()),
    ("Industrial equipment", set()),
])
def test_catalogue_can_resolve_explicit_pump_scope_without_provider(webhooks, name, industries):
    from app.integrations.compliance_library import SCOPE_CHECK
    from app.services.enquiry_intake import evaluate_rules

    class OfflineClassifier:
        def analysis_ready(self):
            return False

    *_, sessions = webhooks
    with sessions.begin() as db:
        _seed_compliance_baseline(db)
        deal, product = setup_deal(db)
        product.name = name
        product.attributes_json = {}
        checks = evaluate_rules(
            db, OfflineClassifier(), deal.workspace_id, [], None, origin="CN", destination="Germany",
            models=[product], scope_incomplete=False, product=name, passage=name,
        )
        keys = {check.key for check in checks}
        assert (SCOPE_CHECK in keys) is (not industries)
        assert any(check.text.startswith("机械产品符合性｜") for check in checks) is bool(industries)


@pytest.mark.parametrize("component", ["底座", "底脚"])
def test_packing_research_shows_one_zhihu_lead_and_the_official_standard(component):
    from types import SimpleNamespace

    from app.integrations.feishu_workspace_answers import Source, _packing_research_answer
    from app.integrations.zhida import AnalysisEvidence

    official = "https://www.ippc.int/ispm15"
    db = SimpleNamespace(scalar=lambda statement: {"standard": ["IPPC · ISPM 15", official]})

    def source(title, excerpt, identifier):
        label = f"知乎 · {title}"
        return Source(
            AnalysisEvidence(uuid4(), label, excerpt),
            f"https://zhuanlan.zhihu.com/p/{identifier}",
            label,
        )

    unrelated = source("仓库排班", "下周调整两班制。", 1)
    relevant = source("出口包装记录", "ISPM 15 要核对实木底座的处理标识。", 2)
    another = source("出口木托盘", "实木底脚需要对照 IPPC 标识。", 3)
    question = f"胶合板木箱有实木{component}，ISPM 15 怎么核对？"

    answer = _packing_research_answer(db, question, [unrelated, relevant, another])

    assert answer is not None
    assert "知乎线索指出" in answer.text
    assert "IPPC" in answer.steps[0]
    assert [entry.path for entry in answer.sources] == [relevant.path, official]
    without_leads = _packing_research_answer(db, question, [unrelated])
    assert without_leads is not None
    assert "知乎没有返回" in without_leads.text
    assert [entry.path for entry in without_leads.sources] == [official]
