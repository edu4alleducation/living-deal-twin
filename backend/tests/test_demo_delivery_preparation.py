from datetime import UTC, datetime
from io import BytesIO
from uuid import NAMESPACE_URL, uuid4, uuid5

from pypdf import PdfReader

from app.services.delivery import BuyerAcceptanceReceipt, CompletionReceipt, DeliveryRecord
from app.services.delivery_preparation_pdf import render
from app.services.demo_delivery_preparation import seed_record


def test_seeded_preparation_uses_real_pdf_generator_and_distinct_release_quantities():
    workspace, actor = uuid4(), uuid4()
    when = datetime(2026, 11, 28, tzinfo=UTC)

    def seed(ref: str, *, completed: bool = False) -> DeliveryRecord:
        deal = uuid5(NAMESPACE_URL, f"{workspace}/portfolio/2026-11/{ref}")
        record = DeliveryRecord(order=BuyerAcceptanceReceipt(actor=actor, at=when),
                                completion=CompletionReceipt(actor=actor, at=when) if completed else None)
        assert seed_record(workspace, deal, record)
        assert not seed_record(workspace, deal, record)
        assert record.actual == {}
        return DeliveryRecord.model_validate(record.model_dump(mode="json"))

    def text(data: bytes):
        return "".join(page.extract_text() for page in PdfReader(BytesIO(data)).pages)

    le_havre = seed("LP-26-063")
    assert "265 gpm at 110 psi" in le_havre.inspection_checklist.items[0].instruction
    first = le_havre.dispatch_issues[0]
    invoice = text(render(first, "invoice"))
    assert "14,800.00" in invoice
    packing = text(render(first, "packing-list"))
    assert "LP26063-SK01" in packing and "LP26063-CR02" in packing
    for document in (invoice, packing):
        assert "draft" not in document.casefold()
        assert "demo" not in document.casefold()

    singapore = seed("TC-26-087", completed=True)
    for release in singapore.releases:
        issue = release.dispatch_issues[0]
        assert issue.release_number == release.number
        assert issue.shipment.packages[0].items[0].quantity == issue.shipment.lines[0].quantity == 3
        assert ("C90-261117" if release.number == 1 else "C90-261124") in text(render(issue, "packing-list"))
        invoice = text(render(issue, "invoice"))
        assert "55,200.00" in invoice and "110,400.00" not in invoice
        assert f"B{release.number:02}" in invoice
    assert singapore.releases[0].dispatch_issues[0].reference != singapore.releases[1].dispatch_issues[0].reference
