"""Build the primary website rehearsal pack using public identity evidence."""

import json
from argparse import ArgumentParser
from datetime import date
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import XPreformatted

from demo_pdf import BODY_FONT, make_pdf, table


BUYER = "PCE Deutschland GmbH"
CONTACT = "Mara Feldwick"
EORI = "DE7222203"
REGISTRATION = "HRB 8430"
SOURCE = "https://www.pce-instruments.com/deutsch/impressum"
REGISTRY = "https://ec.europa.eu/taxation_customs/dds2/eos/eori_validation.jsp?Lang=en"
CASE = "PCE-DEMO-2612"
DEMO_RECEIPT_DATE = date(2026, 12, 6)
NOTICE = (
    "SIMULATION ONLY. The shipment, purchasing scenario, "
    "and review notes are simulated. Public company identifiers are included for live registry verification."
)
CATALOGUE = Path(__file__).resolve().parents[1] / "backend/app/data/compliance-baseline.json"


def build(output: Path, *, receipt_date: date = DEMO_RECEIPT_DATE) -> None:
    output.mkdir(parents=True, exist_ok=True)

    def write(file: str, title: str, sections: tuple, *, style: str = "verification") -> None:
        make_pdf(
            output / f"{file}.pdf", CASE, title, sections,
            organization="Zhiqiu | SIMULATION ONLY", footer=CASE,
            style=style, page_breaks=False,
        )

    write("01-Buyer-RFQ", "Request for quotation", (
        ("Enquiry details", (
            NOTICE,
            f"Buyer legal name: {BUYER} | Delivery country: Germany",
            f"Buyer contact: {CONTACT} / Purchasing coordinator",
            "The coordinator is a fictional scenario participant.",
            "Issue: 02 December 2026 | Revision: 01 | Purchasing file: Fire-water renewal",
            "Delivery terms: DAP Meschede, Germany.",
            f"Packing unit reference: {CASE}",
            f"Proposed import declarant: {BUYER}",
            f"Proposed EORI: {EORI}",
            "Return a quotation with delivery lead time, price, and available inspection dates.",
        )),
        ("Equipment schedule", (
            table(("Line", "Model", "Quantity", "Description"), (
                ("1", "HL-F160", "2 units", "Electric vertical turbine fire pump assembly"),
            ), (0.45, 1, 0.8, 2.6)),
            "HL-F160 must deliver water flow of at least 250 gpm at 100 psi net pressure.",
            "Please provide the English installation and operating manual for model HL-F160.",
            "Packing proposal: plywood side panels on a base with load-bearing runners. "
            "The packing supplier will confirm runner material and treatment markings.",
        )),
        ("Quotation return and inspection schedule", (
            table(("Return item", "Supplier response required"), (
                ("Commercial offer", "Net unit and extended prices in EUR, currency, validity and payment terms."),
                ("Offered assembly", "Identify driver, controller, base assembly and all included accessories."),
                ("Performance evidence", "State the source, report number and page for the stated duty point."),
                ("Documents", "Identify drawing revision and English manual revision and format."),
                ("Delivery", "Provide production lead time, proposed test date, dispatch plan and exceptions."),
            ), (1.2, 3.7)),
            "Inspection is to be witnessed at the supplier works. In the written offer identify the "
            "test serials, calibration references, attendees and the record that will support release.",
            "Purchasing record. Written acceptance and an order reference are required before commitments are made.",
        )),
    ), style="buyer")

    write("02-Buyer-registration", "Buyer identity | Public-source extract", (
        ("Published company information", (
            f"Legal name: {BUYER}",
            f"Registration number: {REGISTRATION}",
            "Register court: Arnsberg",
            f"Source: {SOURCE}",
        )),
        ("Record scope", (NOTICE,)),
    ))

    write("03-Declarant-and-EORI", "Import declarant | Registry exercise", (
        ("Shipment scenario", (
            NOTICE,
            f"Buyer: {BUYER}",
            f"Legal name: {BUYER}",
            f"Registration number: {REGISTRATION}",
            "Register court: Arnsberg",
            f"Import declarant: {BUYER}",
            f"EORI: {EORI}",
            f"Shipment reference: {CASE}",
            "The scenario assigns the buyer the declarant role for the two HL-F160 assemblies.",
        )),
        ("Sources for identity", (SOURCE, REGISTRY)),
    ))

    write("04-Export-review", "Export review | Desk exercise", (
        ("Scope", (
            NOTICE,
            f"Shipment: {CASE}, two HL-F160 electric fire pump assemblies.",
            "Exporter: Hualan Pump Systems Ltd.",
            "Commodity code: 841370",
            "Review conclusion: The exercise uses this code as the review input. "
            "Review the product description and origin-side filing requirements before any real shipment.",
        )),
    ), style="broker")

    write("05-Import-review", "Import review | Desk exercise", (
        ("Scope", (
            NOTICE,
            f"Shipment: {CASE}, two HL-F160 electric fire pump assemblies.",
            f"Importer: {BUYER}",
            "Commodity code: 841370",
            "Review conclusion: Review responsibility and destination-side filing requirements "
            "for the scenario. Validate the published declarant identifier through the separate EORI task.",
        )),
        ("Broker handover register", (
            table(("Item", "Review entry"), (
                ("Importer and route", f"{BUYER} / China to Meschede, Germany"),
                ("Order lines", "Two HL-F160 electric vertical turbine fire pump assemblies"),
                ("Tariff worksheet", "Working heading 841370. Keep the classification basis in the consignment record."),
                ("Document reconciliation", "Match buyer, seller, line counts and package references across invoice and packing list."),
                ("Outstanding evidence", "Confirm runner material and treatment markings before release of affected packaging."),
            ), (1.4, 3.5)),
            "Scope of record: evidence register for internal checks. The statutory filing remains with the appointed declarant.",
        )),
        ("Public company source", (SOURCE,)),
    ), style="broker")

    write("06-Witness-test-if-requested", "Factory witness test report | Example readings", (
        ("Test record", (
            NOTICE,
            "Serial: PCE-DEMO-HL-F160-01",
            "HL-F160 at 100 psi net pressure: measured water flow was 258 gpm.",
            "This controlled reading exercises the buyer's 250 gpm threshold. "
            "The record applies only to the stated model and test condition.",
        )),
    ), style="inspection")


    catalogue = json.loads(CATALOGUE.read_text(encoding="utf-8"))["entries"]
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    records_style = ParagraphStyle("PCEShipmentRecord", fontName=BODY_FONT, fontSize=10, leading=14)
    for number, filename, market, rule_title in (
        (7, "China-customs-records", "CN", "进出口货物申报"),
        (8, "Machinery-conformity-records", "DE", "机械产品符合性"),
        (9, "Machinery-directive-records", "DE", "现行机械指令及声明"),
    ):
        rule = next(item for item in catalogue[f"{market}:machinery"] if item["title"] == rule_title)
        records = (
            XPreformatted(
                "\n".join((
                    f'Document type: <font name="STSong-Light">{escape(document)}</font>',
                    "Issuer: Zhiqiu rehearsal records office",
                    f"Record number: DEMO-{CASE}-{number:02}-{index:02}",
                    "Status: Issued",
                    "Simulated record for the two identified HL-F160 assemblies.",
                )),
                records_style,
            )
            for index, document in enumerate(rule["documents"], 1)
        )
        write(f"{number:02}-{filename}", filename.replace("-", " "), (
            ("Shipment", (
                NOTICE, f"Buyer legal name: {BUYER}", f"Shipment reference: {CASE}",
                "Equipment: 2 HL-F160", "Route: China to Germany (Meschede).",
                "For workflow rehearsal. Unusable for customs or product release.",
            )),
            ("Evidence register", tuple(records)),
            ("Rule source", (rule["source"][1],)),
        ), style="broker")

    write("10-Buyer-order-acceptance", "Purchase order confirmation", (
        ("Order confirmation", (
            NOTICE, f"Buyer: {BUYER}", f"Shipment reference: {CASE}",
            f"Purchase order: DEMO-PO-{CASE}",
            "Ordered: 2 HL-F160 pumps",
            "The buyer accepts the quotation for two HL-F160 electric vertical turbine fire pump assemblies.",
            table(("Line", "Description", "Quantity", "Delivery term"), (
                ("001", "HL-F160 electric vertical turbine assembly", "2 EA", "DAP Meschede"),
            ), (0.5, 2.6, 0.7, 1.1)),
            "Dispatch conditions: reconcile the final serials with the inspection report and packing list. "
            "Return the inspection and freight schedule against this purchase order.",
            "Purchasing acknowledgement: Mara Feldwick, scenario coordinator. Copy to supplier order administration.",
        )),
    ), style="buyer")

    write("11-Delivery-receipt", "Goods receipt", (
        ("Receipt details", (
            NOTICE, f"Buyer: {BUYER}", f"Shipment reference: {CASE}",
            f"Purchase order: DEMO-PO-{CASE}",
            "Received: 2 HL-F160 pumps",
            f"Received on: {receipt_date.isoformat()}",
            "Received by: Zhiqiu rehearsal receiving desk",
            "The simulated receiving desk recorded both pumps in full, with no shortages or damage.",
            table(("PO line", "Model", "Unit tag", "Received", "Condition on arrival"), (
                ("001", "HL-F160", "PCE-DEMO-160-A", "1 EA", "Packaging intact"),
                ("001", "HL-F160", "PCE-DEMO-160-B", "1 EA", "Packaging intact"),
            ), (0.6, 0.9, 1.5, 0.8, 1.8)),
            "Quantity check: two ordered and two received. No shortages, visible transit damage or packaging exceptions were recorded.",
            "Receipt establishes physical receipt and count. Commissioning and final site acceptance are tracked separately.",
        )),
    ))


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--receipt-date", type=date.fromisoformat, default=DEMO_RECEIPT_DATE)
    args = parser.parse_args()
    build(args.output, receipt_date=args.receipt_date)
