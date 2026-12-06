"""Fill the issued PCE rehearsal quotation and append its synthetic purchase order."""

import re
from argparse import ArgumentParser
from datetime import datetime
from io import BytesIO
from pathlib import Path
from zoneinfo import ZoneInfo

from pypdf import PdfReader, PdfWriter

from build_pce_happy_path import BUYER, BUYER_ADDRESS, CASE
from demo_pdf import make_pdf_bytes


def sign_quote(source: bytes, signed_on: str) -> bytes:
    reader = PdfReader(BytesIO(source))
    text = "\n".join(page.extract_text() or "" for page in reader.pages)
    references = set(re.findall(r"\bQ-[0-9A-F]{12}-R\d{2,}\b", text))
    if BUYER not in text or "HL-F160" not in text or len(references) != 1:
        raise ValueError("Use the app-issued PCE quotation for this rehearsal.")
    (reference,) = references
    fields = {
        "representative": "Rehearsal buyer",
        "title": "DEMO ONLY",
        "signature": "/s/ Rehearsal buyer (demo)",
        "acceptance_date": signed_on,
    }
    if fields.keys() - (reader.get_fields() or {}).keys():
        raise ValueError("The app quotation is missing buyer acceptance fields.")
    writer = PdfWriter(clone_from=reader)
    writer.update_page_form_field_values(None, fields, auto_regenerate=False, flatten=True)
    writer.remove_annotations(subtypes="/Widget")
    cover = make_pdf_bytes(
        CASE, "Purchase order confirmation", (("Demo purchase confirmation", (
            "DEMO ONLY. Fictional signature for software rehearsal.",
            f"Buyer: {BUYER}",
            f"Purchase order: PO-{CASE}",
            f"Quotation reference: {reference}",
            f"Accepted on: {signed_on}",
            "Ordered: 2 HL-F160 pumps",
            f"Buyer / Bill-to address: {BUYER_ADDRESS}",
            f"Consignee: {BUYER}",
            f"Ship-to address: {BUYER_ADDRESS}",
        )),), organization="Zhiqiu Procurement Records", footer=CASE, style="buyer", page_breaks=False,
    )
    writer.add_page(PdfReader(BytesIO(cover)).pages[0])
    output = BytesIO()
    writer.write(output)
    return output.getvalue()


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("quotation", type=Path)
    parser.add_argument("signed_copy", type=Path)
    arguments = parser.parse_args()
    if arguments.quotation.resolve() == arguments.signed_copy.resolve():
        parser.error("Choose a different path for the signed copy.")
    signed_on = datetime.now(ZoneInfo("Asia/Shanghai")).date().isoformat()
    arguments.signed_copy.write_bytes(sign_quote(arguments.quotation.read_bytes(), signed_on))
