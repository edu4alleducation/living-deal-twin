"""Build the primary website rehearsal pack using public identity evidence."""

import json
from argparse import ArgumentParser
from datetime import date
from io import BytesIO
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import XPreformatted
from pypdf import PdfReader, PdfWriter

from demo_pdf import BODY_FONT, make_pdf, make_pdf_bytes, table


BUYER = "PCE Deutschland GmbH"
BUYER_ADDRESS = "Im Langel 26, 59872 Meschede, Germany"
CONTACT = "Mara Feldwick"
EORI = "DE7222203"
REGISTRATION = "HRB 8430"
SOURCE = "https://www.pce-instruments.com/deutsch/impressum"
REGISTRY = "https://ec.europa.eu/taxation_customs/dds2/eos/eori_validation.jsp?Lang=en"
CASE = "PCE-2612"
RADIO_MODEL = "AWK-1137C-EU"
RADIO_SOURCE = "https://www.moxa.com/en/products/industrial-network-infrastructure/wireless-ap-bridge-client/wlan-ap-bridge-client/awk-1137c-series"
DEMO_RECEIPT_DATE = date(2026, 12, 31)
NOTICE = "Internal review copy. Not for filing."
CATALOGUE = Path(__file__).resolve().parents[1] / "backend/app/data/compliance-baseline.json"


def build(output: Path, *, receipt_date: date = DEMO_RECEIPT_DATE, wireless_monitoring: bool = False) -> None:
    output.mkdir(parents=True, exist_ok=True)

    def write(file: str, title: str, sections: tuple, *, style: str = "verification") -> None:
        make_pdf(
            output / f"{file}.pdf", CASE, title, sections,
            organization="Zhiqiu Procurement Records", footer=CASE,
            style=style, page_breaks=False,
        )

    write("01-Buyer-RFQ", "Request for quotation", (
        ("Enquiry details", (
            NOTICE,
            f"Buyer legal name: {BUYER} | Delivery country: Germany",
            f"Buyer contact: {CONTACT} / Purchasing coordinator",
            "Contact listed for document routing. Purchasing authority remains unconfirmed.",
            "Issue: 27 December 2026 | Revision: 01 | Purchasing file: Fire-water renewal",
            "Delivery terms: DAP Meschede, Germany.",
            *((f"Buyer / Bill-to address: {BUYER_ADDRESS}",
               f"Consignee: {BUYER}",
               f"Ship-to address: {BUYER_ADDRESS}",
               "Ship-to designation applies to this rehearsal.")
              if not wireless_monitoring else ()),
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
            *((
                f"Wireless equipment model: {RADIO_MODEL}",
                "Include one Moxa AWK-1137C-EU industrial Wi-Fi bridge per pump for the vibration monitor. "
                "Each bridge connects the monitor to the site network over 2.4 GHz Wi-Fi, ships alongside "
                "its pump and is supplied for permanent indoor installation in Germany.",
            ) if wireless_monitoring else ()),
            ("Specify steel transport skids with polymer protectors and steel tiedowns. No wood packaging is specified."
             if wireless_monitoring else
             "Packing proposal: plywood side panels on a base with load-bearing runners. "
             "The packing supplier will confirm runner material and treatment markings."),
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
            *(("Written acceptance and an order reference are required before commitments are made.",)
              if not wireless_monitoring else ()),
        )),
        *((("Buyer scheduling requirements", (
            "Times are shown in Beijing time (UTC+08:00). The buyer's local time zone is Europe/Berlin.",
            "Requested inspection duration: 120 minutes",
            "Cargo cutoff: 2026-12-30 18:00",
            "Requested fixed departure: 2026-12-30 18:30",
            table(("Scheduling field", "Value"), (
                ("Buyer available for factory inspection", "2026-12-30 13:00 to 17:30"),
                ("Buyer delivery deadline", "2026-12-31 19:00"),
            ), (2.2, 2.7)),
        )),) if not wireless_monitoring else ()),
    ), style="buyer")

    if not wireless_monitoring:
        write("03a-发运-包装表", "Warehouse packing sheet", (
            ("Shipment and package details", (
                "Rehearsal measurements. Internal review copy.",
                "Purchase order: PO-PCE-2612",
                "Package columns: mark | type | length cm | width cm | height cm | net kg | gross kg | model | quantity | serial",
                "Package: PCE-SK01 | Plywood crate | 220 | 120 | 125 | 910 | 970 | HL-F160 | 1 | PCE-160-01",
                "Package: PCE-SK02 | Plywood crate | 220 | 120 | 125 | 910 | 970 | HL-F160 | 1 | PCE-160-02",
            )),
        ))

    write("02-Buyer-registration", "Buyer identification record", (
        ("Published company information", (
            f"Legal name: {BUYER}",
            f"Registration number: {REGISTRATION}",
            "Register court: Arnsberg",
            f"Source: {SOURCE}",
        )),
        ("Record scope", (NOTICE,)),
    ))

    write("03-Declarant-and-EORI", "Import declarant confirmation", (
        ("Consignment and declarant", (
            NOTICE,
            f"Buyer: {BUYER}",
            f"Legal name: {BUYER}",
            f"Registration number: {REGISTRATION}",
            "Register court: Arnsberg",
            f"Import declarant: {BUYER}",
            f"EORI: {EORI}",
            f"Shipment reference: {CASE}",
            "The buyer is designated as declarant for the two HL-F160 assemblies on the referenced consignment.",
        )),
        ("Sources for identity", (SOURCE, REGISTRY)),
    ))

    write("04-Export-review", "Export classification and dispatch review", (
        ("Scope", (
            NOTICE,
            f"Shipment: {CASE}, two HL-F160 electric fire pump assemblies.",
            "Exporter: Hualan Pump Systems Ltd.",
            "Commodity code: 841370",
            "Review conclusion: The classification worksheet uses this heading for the listed configuration. "
            "Review the product description and origin-side filing requirements before any real shipment.",
        )),
    ), style="broker")

    write("05-Import-review", "Import classification and filing review", (
        ("Scope", (
            NOTICE,
            f"Shipment: {CASE}, two HL-F160 electric fire pump assemblies.",
            f"Importer: {BUYER}",
            "Commodity code: 841370",
            "Review conclusion: Review responsibility and destination-side filing requirements "
            "for the identified consignment. Retain the declarant identifier confirmation with the broker instruction.",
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

    write("06-Witness-test-if-requested", "Factory acceptance report", (
        ("Test record", (
            NOTICE,
            "Serial: PCE-160-01",
            "HL-F160 at 100 psi net pressure: measured water flow was 258 gpm.",
            "The recorded result meets the buyer's 250 gpm threshold. "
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
                    "Issuer: Zhiqiu Document Control Office",
                    f"Record number: {CASE}-{number:02}-{index:02}",
                    "Status: Issued",
                    "Controlled reference for the two identified HL-F160 assemblies.",
                )),
                records_style,
            )
            for index, document in enumerate(rule["documents"], 1)
        )
        write(f"{number:02}-{filename}", filename.replace("-", " "), (
            ("Shipment", (
                NOTICE, f"Buyer legal name: {BUYER}", f"Shipment reference: {CASE}",
                "Equipment: 2 HL-F160", "Route: China to Germany (Meschede).",
                "Retain with the internal consignment file. Issuing documents remain with their custodians.",
            )),
            ("Evidence register", tuple(records)),
            ("Rule source", (rule["source"][1],)),
        ), style="broker")

    write("10-Buyer-order-acceptance", "Purchase order confirmation", (
        ("Order confirmation", (
            NOTICE, f"Buyer: {BUYER}", f"Shipment reference: {CASE}",
            f"Purchase order: PO-{CASE}",
            "Ordered: 2 HL-F160 pumps",
            "Rehearsal quotation reference: Q-PCE-2612-R01",
            "Unit price: EUR 8,200.00 | Buyer freight: EUR 1,850.00 | Net total: EUR 18,250.00",
            "Payment terms: 30% advance and 70% against the factory inspection report before dispatch.",
            "Date signed: 2026-12-27",
            "The buyer accepts the quotation for two HL-F160 electric vertical turbine fire pump assemblies.",
            table(("Line", "Description", "Quantity", "Delivery term"), (
                ("001", "HL-F160 electric vertical turbine assembly", "2 EA", "DAP Meschede"),
            ), (0.5, 2.6, 0.7, 1.1)),
            "Dispatch conditions: reconcile the final serials with the inspection report and packing list. "
            "Return the inspection and freight schedule against this purchase order.",
            "Purchasing acknowledgement: Mara Feldwick, procurement coordinator. Copy to supplier order administration.",
        )),
    ), style="buyer")

    write("11-Delivery-receipt", "Goods receipt", (
        ("Receipt details", (
            NOTICE, f"Buyer: {BUYER}", f"Shipment reference: {CASE}",
            f"Purchase order: PO-{CASE}",
            "Received: 2 HL-F160 pumps",
            f"Received on: {receipt_date.isoformat()}",
            "Received by: Site receiving desk",
            "The receiving desk recorded both pumps in full, with no shortages or visible damage.",
            table(("PO line", "Model", "Unit tag", "Received", "Condition on arrival"), (
                ("001", "HL-F160", "PCE-160-01", "1 EA", "Packaging intact"),
                ("001", "HL-F160", "PCE-160-02", "1 EA", "Packaging intact"),
            ), (0.6, 0.9, 1.5, 0.8, 1.8)),
            "Quantity check: two ordered and two received. No shortages, visible transit damage or packaging exceptions were recorded.",
            "Receipt establishes physical receipt and count. Commissioning and final site acceptance are tracked separately.",
        )),
    ))


def zhihu_followup_evidence(output: Path) -> None:
    """Prepare shipment-specific demo replies for common Zhihu follow-ups."""
    output.mkdir(parents=True, exist_ok=True)
    common = (
        "SIMULATED DOCUMENT - DEMO ONLY - NOT FOR FILING",
        f"Buyer: {BUYER}",
        f"Shipment reference: {CASE}",
        "Model: HL-F160 | Quantity: two complete pump assemblies",
        "Manufacturer: Hualan Pump Systems Ltd. | Destination: Meschede, Germany",
    )
    issuer = "Issuer: Zhiqiu Rehearsal Records Office"

    def write(name, title, pages):
        make_pdf(output / f"{name}.pdf", CASE, title, pages,
                 organization="Zhiqiu Rehearsal Records Office", footer=CASE, style="verification")

    write("01k-技术文件-机械技术档案", "Machinery technical file", (
        ("Technical file for the two shipped pump assemblies", (
            *common,
            "Holder: Hualan Pump Systems Ltd., Engineering Document Control. Controlled copy: PCE-2612-TF-01, rev A.",
            "The file covers serials PCE-160-01 and PCE-160-02. It links the overall pump drawings, electrical control diagrams, English operating instructions and the witnessed performance record.",
            "The risk review addresses moving parts, electrical isolation, lifting and installation, and pressure-containing pump parts. The PED scope rationale is filed as PCE-2612-12-01.",
            "The EC Declaration is cross-referenced as PCE-2612-09-01. The technical file is available from the holder and retained for at least ten years after the final unit is manufactured.",
            "Document type: Technical File", issuer, "Record number: PCE-2612-TF-01", "Status: Issued",
            "Reference: Directive 2006/42/EC, Annex VII. https://eur-lex.europa.eu/eli/dir/2006/42/oj",
        )),
    ))
    write("01l-包装标识与技术文件留存", "Packaging markings and technical records", (
        ("External crate markings", (
            *common,
            "This record covers transport crates PCE-2612-A and PCE-2612-B. Both carry the corresponding package identifier, the PCE-2612 shipment reference and the packer's identification and contact details.",
            "Packing checked the identifiers against the packing sheet and the component-lot register. The crate runners are laminated plywood throughout. The handling signs describe lifting and storage.",
            "The packing marks in this demo are shipment identifiers. The product CE marking is covered separately. This record makes no claim that a future EU harmonised packaging label has been applied.",
            "Responsible party: Hualan Pump Systems Ltd., Export Packaging.",
            "Document type: Packaging marking inspection record", issuer, "Record number: PCE-2612-PK-02", "Status: Issued",
        )),
        ("Packaging technical documentation and retention", (
            *common,
            "File holder: Hualan Pump Systems Ltd., Export Packaging. File reference: PK-PCE-2612, rev A. The file identifies the crates and includes the packaging bill of materials, lot map, markings record and the four-metal report PCE-2612-13-01.",
            "Rehearsal classification: single-use transport packaging with no food-contact use. Retain the technical file and corresponding declaration for five years from the actual EU market-placement date. Record that date when placement occurs. If the classification changes to reusable, review the separate ten-year period.",
            "Separate machinery retention record: Engineering Document Control holds PCE-2612-TF-01 for at least ten years after the final pump is manufactured. The packaging retention period does not apply to that file.",
            "Document type: Packaging technical documentation retention record", issuer, "Record number: PCE-2612-PK-03", "Status: Issued",
            "Reference: Regulation (EU) 2025/40, Article 15 and Annex VII. https://eur-lex.europa.eu/eli/reg/2025/40/oj",
        )),
    ))


def judge_evidence(output: Path, declaration: Path) -> None:
    """Create the three post-RFQ submissions for the wireless accessory walkthrough."""
    from tempfile import TemporaryDirectory

    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory() as directory:
        full_pack = Path(directory)
        build(full_pack, wireless_monitoring=True)
        for source, destination in (
            ("01-Buyer-RFQ.pdf", "01-Buyer-RFQ.pdf"),
            ("03-Declarant-and-EORI.pdf", "02-Declarant-and-EORI.pdf"),
        ):
            (output / destination).write_bytes((full_pack / source).read_bytes())

    supplier = "Hualan Pump Systems Ltd."
    records_issuer = "Zhiqiu Document Control Office"
    fields = (
        f"Buyer: {BUYER}", f"Shipment reference: {CASE}", "Model: HL-F160",
        "Origin country: China", "Destination country: Germany",
    )
    pages = (
        ("Consignment and broker review", (
            NOTICE, *fields, f"Exporter: {supplier}", f"Importer: {BUYER}",
            "Shipment: Two HL-F160 pump assemblies with separately listed Wi-Fi bridges.",
            "Commodity code: 841370",
            "Review conclusion: The shipment records agree with the pro forma invoice and transport schedule.",
            "Export review: No additional permits are required for the documented scope.",
            "Import review: No additional permits are required for the documented scope.",
            "Filing scope: Product conformity remains linked to the corresponding manufacturer files.",
            table(("Line", "Description", "Quantity", "Classification basis"), (
                ("01", "Electric vertical turbine pump assembly, HL-F160", "2", "841370 - other centrifugal pumps"),
                ("02", f"Industrial Wi-Fi bridge, {RADIO_MODEL}", "2", "851762 - data transmission equipment"),
            ), (0.4, 2.1, 0.55, 1.7)),
            "The six-digit commodity code above identifies the principal product. Item 02 is recorded separately in the broker's classification worksheet.",
        )),
        ("Declaration particulars", (
            *fields,
            "Document type: Customs declaration", f"Issuer: {records_issuer}",
            f"Record number: {CASE}-CD-01", "Status: Issued",
            "Declaration worksheet: commercial export of finished machinery and separately identified network accessories.",
            "Goods location: Ningbo works. Delivery point: Meschede, Germany. Terms: DAP.",
            "The worksheet links the declarations to the importer designation and the product lines on the invoice.",
        )),
        ("Invoice and transport file", (
            *fields,
            "Document type: Commercial and transport documents", f"Issuer: {records_issuer}",
            f"Record number: {CASE}-CT-01", "Status: Issued",
            table(("Record", "Reference", "Reconciliation"), (
                ("Pro forma invoice", f"{CASE}-INV", "Two pump assemblies and two network bridge units."),
                ("Packing list", f"{CASE}-PL", "Two steel skids, one pump assembly per skid, with accessories listed separately."),
                ("Forwarder instruction", f"{CASE}-FI", "Ningbo collection, ocean carriage and delivery to Meschede."),
            ), (1.1, 1, 2.7)),
        )),
        ("Permit determination", (
            *fields,
            "Document type: Permit determination", f"Issuer: {records_issuer}",
            f"Record number: {CASE}-PR-01", "Status: Issued",
            "The scope reviewed is the identified pump assembly and its separately listed Wi-Fi equipment for fixed indoor use.",
            "The broker review records the applicable filing controls for each classification. No additional permits are required for this scope.",
            "References reviewed: China Customs declaration procedures; EU Access2Markets shipment guidance.",
        )),
    )
    make_pdf(output / "03-Shipment-Customs-Packet.pdf", CASE, "Shipment customs packet", pages,
             organization="Zhiqiu Procurement Records", footer=CASE, style="broker", page_breaks=True)
    cover = make_pdf_bytes(CASE, "Wireless equipment declaration", (("Shipment cross-reference", (
        NOTICE, *fields, f"Wireless equipment model: {RADIO_MODEL}",
        f"Two {RADIO_MODEL} wireless AP/bridge/client units accompany the two HL-F160 pumps.",
        "Manufacturer: Moxa Inc.",
        "Annex A is the manufacturer's EU Declaration of Conformity dated 27 June 2025.",
        "The attached declaration covers the variant specified in the RFQ.",
        "Manufacturer source: " + RADIO_SOURCE,
    )),), organization="Zhiqiu Procurement Records", footer=CASE, style="verification", page_breaks=False)
    original = PdfReader(declaration)
    first_page = original.pages[0].extract_text()
    if RADIO_MODEL not in first_page or "2014/53/EU" not in first_page:
        raise ValueError("Use the manufacturer declaration covering the RFQ's wireless model.")
    writer = PdfWriter()
    writer.append(PdfReader(BytesIO(cover)), outline_item="Shipment cross-reference")
    writer.append(original, pages=(0, 1), outline_item="Annex A - Manufacturer declaration")
    writer.add_metadata({"/Title": f"{CASE} Wireless equipment declaration and cross-reference"})
    writer.write(output / "04-Wi-Fi-Bridge-EU-Declaration.pdf")


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--receipt-date", type=date.fromisoformat, default=DEMO_RECEIPT_DATE)
    parser.add_argument("--wireless-monitoring", action="store_true")
    parser.add_argument("--judge-declaration", type=Path, help="Manufacturer PDF for the four-file judge pack")
    parser.add_argument("--zhihu-followups", action="store_true", help="Build the supplementary PCE Zhihu evidence")
    args = parser.parse_args()
    if args.judge_declaration:
        judge_evidence(args.output, args.judge_declaration)
    elif args.zhihu_followups:
        zhihu_followup_evidence(args.output)
    else:
        build(args.output, receipt_date=args.receipt_date, wireless_monitoring=args.wireless_monitoring)
