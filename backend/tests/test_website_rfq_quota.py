from types import SimpleNamespace

import pytest

from app.errors import APIError
from app.integrations.feishu_documents import classify_upload, classify_website_rfq
from app.integrations.providers import ProviderQuotaExceeded, ProviderRateLimit
from app.services.documents import ParsedEvidence

HEADER = """Request for quotation
Buyer legal name: Zephyr Industrial Auxiliaries Ltd. | Delivery country: Ireland
Purchasing contact
Dana North / procurement
Please submit a signed quotation with delivery lead time.
Equipment schedule
1 | ZT-42 | 5 units | auxiliary pump
"""
MINIMUM = "ZT-42 must deliver water flow of at least 65 m3/h at 12 m head."
MANUAL = "Please provide the English operating manual for model ZT-42."


def parsed(text, *, incomplete=()):
    return ParsedEvidence(text, 0, None, None, ((0, text),), page_count=1,
                          incomplete_pages=incomplete)


def exhausted(kind=ProviderQuotaExceeded):
    def complete(*args, **kwargs):
        raise kind(None)

    return SimpleNamespace(analysis_ready=lambda: True, analysis_completion=complete)


def test_website_falls_back_only_for_grounded_rfq_and_preserves_quotes():
    purpose, enquiry = classify_website_rfq(exhausted(), parsed(HEADER + MINIMUM))
    assert purpose == "enquiry"
    assert (enquiry.buyer, enquiry.country, enquiry.buyer_contact) == (
        "Zephyr Industrial Auxiliaries Ltd.", "Ireland", "Dana North",
    )
    requirement = enquiry.criterion
    assert requirement.quote == MINIMUM
    assert (requirement.model, requirement.value, requirement.unit, requirement.conditions) == (
        "ZT-42", 65, "m3/h", ["12 m head"],
    )


@pytest.mark.parametrize(("body", "confirmed"), ((MINIMUM, True), (MANUAL, False)))
def test_website_supports_explicit_confirmation_and_mandatory_documents(body, confirmed):
    purpose, enquiry = classify_website_rfq(
        exhausted(), parsed(HEADER + body), confirmed_enquiry=confirmed,
    )
    assert purpose == "enquiry"
    if body == MANUAL:
        assert enquiry.criterion is None
        assert [(doc.model, doc.language, doc.quote) for doc in enquiry.documents] == [
            ("ZT-42", "English", MANUAL),
        ]


@pytest.mark.parametrize("source", (
    parsed(HEADER + MINIMUM, incomplete=(2,)),
    parsed(HEADER.replace("Request for quotation", "Factory acceptance test report") + MINIMUM),
    parsed(HEADER.replace("Ireland", "") + MINIMUM),
    parsed(HEADER.replace("1 | ZT-42 | 5 units | auxiliary pump", "") + MINIMUM),
    parsed(HEADER.replace(
        "Please submit a signed quotation with delivery lead time.", "",
    ) + MINIMUM),
    parsed(HEADER + MINIMUM.replace("at least", "up to")),
    parsed(HEADER + MINIMUM.replace("must deliver", "must not deliver")),
    parsed(HEADER + MINIMUM.replace("ZT-42", "ZX-21")),
    parsed(HEADER + "An installation manual was received."),
    parsed(HEADER + "Manual is optional. It is not required."),
    parsed(HEADER + "Please provide a diagram. An installation manual has been received."),
    parsed("Factory acceptance test report\n" + HEADER + MINIMUM),
    parsed(HEADER.replace("Delivery country: Ireland", "Delivery destination: Dublin") + MINIMUM),
))
def test_website_keeps_quota_error_when_rfq_is_unverified(source):
    with pytest.raises(APIError) as rejected:
        classify_website_rfq(exhausted(), source)
    assert isinstance(rejected.value.__cause__, ProviderQuotaExceeded)


def test_feishu_and_transient_rate_limits_keep_the_existing_behavior():
    source = parsed(HEADER + MINIMUM)
    with pytest.raises(APIError) as feishu:
        classify_upload(exhausted(), source)
    assert isinstance(feishu.value.__cause__, ProviderQuotaExceeded)
    with pytest.raises(APIError) as website:
        classify_website_rfq(exhausted(ProviderRateLimit), source)
    assert type(website.value.__cause__) is ProviderRateLimit



@pytest.mark.parametrize(("heading", "market", "bid_request", "requirement", "condition"), (
    (
        "Anfrage zur Angebotsabgabe",
        "Käufer: Ronnwerk GmbH · Lieferort: Bremen, Deutschland.",
        "Bitte Kennlinie und technische Abweichungen aufführen.",
        "ZT-42: Förderstrom von mindestens 65 m3/h bei 12 m Förderhöhe.",
        "12 m Förderhöhe",
    ),
    (
        "採購詢價書 更換工程",
        "買方：振泉工程有限公司 · 目的國：香港",
        "請按設備逐項列明價格及交貨期限。",
        "ZT-42 水泵：每套在淨壓力 38 psi 時，最低流量為 45 gpm。",
        "淨壓力 38 psi",
    ),
))
def test_multilingual_quotes_are_preserved(heading, market, bid_request, requirement, condition):
    source = "\n".join((heading, market, bid_request, "1 | ZT-42 | 5 units", requirement))
    purpose, enquiry = classify_website_rfq(exhausted(), parsed(source))
    assert purpose == "enquiry"
    assert enquiry.market_quote == market
    assert enquiry.request_quote == bid_request
    assert enquiry.criterion.quote == requirement
    assert enquiry.criterion.conditions == [condition]


def test_healthy_classifier_still_decides_pdf_purpose():
    reply = '{"document_type":"evidence","purpose_quote":"Request for quotation"}'
    provider = SimpleNamespace(
        analysis_ready=lambda: True, analysis_completion=lambda *args, **kwargs: reply,
    )
    assert classify_website_rfq(provider, parsed(HEADER + MINIMUM)) == ("evidence", None)


def test_explicit_rfq_revision_uses_grounded_text_without_zhida():
    provider = SimpleNamespace(
        analysis_completion=lambda *args, **kwargs: pytest.fail("Zhida should not be called"),
    )
    text = HEADER.replace(
        "Please submit a signed quotation with delivery lead time.",
        "Please return the completed line schedule, technical exceptions and document list with the quotation.",
    )
    revised = MINIMUM.replace("65", "70")
    purpose, enquiry = classify_website_rfq(
        provider, parsed(text + revised + "\nRev 2 supersedes the earlier requirement."),
        revision=True,
    )
    assert purpose == "enquiry"
    assert enquiry.criterion.value == 70
    assert enquiry.criterion.quote == revised
