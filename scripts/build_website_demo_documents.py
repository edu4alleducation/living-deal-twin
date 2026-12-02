"""Build the web rehearsal documents and supplementary seed evidence."""

from argparse import ArgumentParser
import json
from pathlib import Path
from xml.sax.saxutils import escape

from demo_pdf import BODY_FONT, evidence_image, make_pdf, table
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Image, Paragraph, XPreformatted

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "output" / "pdf" / "website-demo"
ASSETS = Path(__file__).parent / "demo_assets"
PHOTOS = ASSETS / "crate-photos"
SUPPLIER = "Hualan Pump Systems Ltd."
ELBE_BUYER = "Elbe Wassertechnik GmbH"
ROTTERDAM_BUYER = "Maaskade Werktuigbouw B.V."
KINETIC_BUYER = "Kinetic Terminal Services LLC"
SINGAPORE_BUYER = "Pandan Plant Controls Pte. Ltd."
BERGEN_BUYER = "Åsane Kjøleservice AS"
HONG_KONG_BUYER = "Kwun Tong Building Services Ltd."
GERMANY_BUYER = "Emsufer Anlagenservice GmbH"
VALEWICK_BUYER = "Valewick Utilities Ltd."
REVIEW_BUYER = "Volna Kotel Engineering LLC"


def write_doc(folder, filename, code, title, issuer, sections, *, style="buyer"):
    return make_pdf(
        folder / (filename + ".pdf"),
        code,
        title,
        sections,
        organization=issuer,
        footer=code,
        style=style,
        page_breaks=False,
    )


def rfq(
    folder,
    filename,
    ref,
    buyer,
    market,
    site,
    contact,
    lines,
    duty,
    scope,
    issue="Rev 1",
):
    write_doc(
        folder,
        filename,
        f"{ref} / {issue}",
        "Request for quotation",
        buyer,
        (
            (
                "Enquiry control",
                (
                    f"Buyer legal name: {buyer} | Delivery country: {market}",
                    table(
                        ("Field", "Value"),
                        (
                            ("RFQ reference", ref),
                            ("Buyer legal name", buyer),
                            ("Delivery destination", f"{site}, {market}"),
                            ("Purchasing contact", contact),
                            ("Supplier", SUPPLIER),
                        ),
                        (1.2, 3.1),
                    ),
                    "Return a signed quotation with delivery lead time, price and currency, exceptions, and document revisions. Keep optional line prices separate.",
                ),
            ),
            (
                "Equipment schedule",
                (
                    table(
                        ("Line", "Model", "Quantity", "Description"),
                        (
                            (str(index), model, quantity, description)
                            for index, (model, quantity, description) in enumerate(
                                lines, 1
                            )
                        ),
                        (0.4, 0.85, 0.62, 2.1),
                    ),
                    *duty,
                ),
            ),
            (
                "Submission and acceptance",
                (
                    *scope,
                    "Provide a point-by-point compliance schedule and identify any assumed test configuration or excluded scope.",
                ),
            ),
        ),
    )


def letter(folder, filename, code, title, issuer, heading, lines):
    write_doc(folder, filename, code, title, issuer, ((heading, tuple(lines)),))


def test_report(
    folder,
    filename,
    ref,
    model,
    serial,
    condition,
    unit,
    points,
    disposition,
    configuration,
):
    variable, setpoint, variable_unit = condition
    rows = tuple(
        (f"14:0{index}:00", f"{observed:.1f}", f"{flow:.1f}")
        for index, (observed, flow) in enumerate(points, 1)
    )
    average = sum(flow for _, flow in points) / len(points)
    write_doc(
        folder,
        filename,
        ref,
        "Factory test report",
        SUPPLIER,
        (
            (
                "Bench and instrument register",
                (
                    table(
                        ("Field", "Entry"),
                        (
                            ("Unit / serial", f"{model} / {serial}"),
                            ("Configuration", configuration),
                            ("Test rig", "Bay A1 / closed-loop clean water"),
                            (
                                "Flow measurement",
                                "FM-20 / calibration certificate CAL-FM20-261101",
                            ),
                            (
                                "Pressure measurement",
                                "PT-07 / zero checked before test / CAL-PT07-261103",
                            ),
                            (
                                "Technique",
                                "Stabilized differential measurement; retain three observations at target.",
                            ),
                        ),
                        (1.05, 3.2),
                    ),
                ),
            ),
            (
                "Recorded observations",
                (
                    table(
                        (
                            "Time (CST)",
                            f"{variable} ({variable_unit})",
                            f"Flow ({unit})",
                        ),
                        rows,
                        (1.1, 1.1, 1.2),
                    ),
                    f"{model} measured water flow of {average:g} {unit} at "
                    f"{setpoint} {variable_unit} {variable.lower()}.",
                    disposition,
                    "Record release: J. Fan, Test Operator. Reviewed by Mei Lin, QA. Record references the unit above only.",
                ),
            ),
        ),
        style="inspection",
    )


def photo_record(folder, filename, crate, photo, ref, package, observation, status):
    write_doc(
        folder,
        filename,
        ref,
        "Packing inspection photograph",
        SUPPLIER,
        (
            (
                "Inspection entry",
                (
                    table(
                        ("Field", "Inspection record"),
                        (
                            ("Shipment reference", ref),
                            ("Crate identity", crate),
                            ("Package", package),
                            ("Inspector", "Mei Lin / Warehouse QA"),
                            ("Observation", observation),
                            ("Disposition", status),
                        ),
                        (1.2, 3.1),
                    ),
                ),
            ),
            (
                "Photographic record",
                (
                    evidence_image(str(PHOTOS / (photo + ".jpg")), 445, 295),
                    f"Frame {photo}. Image records the visible attributes for this package only.",
                ),
            ),
        ),
        style="warehouse",
    )


def screening_rfq(folder, filename, ref, buyer, market, site, contact):
    rfq(
        folder,
        filename,
        ref,
        buyer,
        market,
        site,
        contact,
        (("HL-F160", 2, "Electric vertical turbine fire pump"),),
        (
            "HL-F160 must deliver water flow of at least 250 gpm at 100 psi net pressure.",
        ),
        (
            "Internal review copy. Not for filing.",
            "Contact name appears on the intake worksheet. Buyer registration and the contact's purchasing authority remain unverified.",
        ),
    )


def write_seed(folder):
    letter(
        folder,
        "MW-26041-buyer-clarification",
        "MW-26041 / TC-01",
        "Technical clarification",
        ROTTERDAM_BUYER,
        "Duty-point basis",
        (
            "27 November 2026. To Hualan Pump Systems Ltd. Purchasing reference MW-26041 / Schedule A.",
            "The minimum 96 m3/h at 29 m head is total flow through the common discharge header with three duty pumps operating in parallel. The fourth pump is installed standby.",
            "Provide the selected individual curve and three-pump combined curve before quoting. The delivery terms and other quantities remain as issued.",
            "Ivo van Rijnveld | Procurement Engineer",
        ),
    )
    rfq(
        folder,
        "VW-26040-procurement-brief",
        "VW-26040",
        VALEWICK_BUYER,
        "United Kingdom",
        "Hull",
        "Rowan Ellery / procurement",
        (("P100", 2, "Clean-water circulation pump"),),
        ("P100 must deliver water flow of at least 90 m3/h at 28 m head.",),
        (
            "Quote two optional mechanical seal kits separately. Deliver the pumps to the Hull service works after release.",
        ),
    )
    write_doc(
        folder,
        "VW-26040-quotation",
        "VW-26040 / Q02",
        "Supplier quotation",
        SUPPLIER,
        (
            (
                "Commercial offer",
                (
                    "To Rowan Ellery, Valewick Utilities Ltd. Delivery to the Hull service works on release.",
                    table(
                        ("Item", "Quantity", "Unit price", "Extended"),
                        (
                            ("P100 circulation pump", "2", "GBP 3,850", "GBP 7,700"),
                            ("Optional mechanical seal kit", "2", "GBP 190", "GBP 380"),
                        ),
                        (2.1, 0.65, 1.05, 0.95),
                    ),
                    "Lead time: six weeks from written release and confirmed selection. Optional kits are excluded from the equipment subtotal. This offer records no acceptance or production release.",
                ),
            ),
        ),
        style="supplier",
    )
    letter(
        folder,
        "VW-26040-buyer-pause",
        "VW-26040 / COM-02",
        "Project budget hold",
        VALEWICK_BUYER,
        "Purchasing instruction",
        (
            "27 November 2026. Our capital review has paused the Hull circulation project. Retain the selection and quote revision for our records.",
            "Please close the current request without dispatch or deposit. We will issue a new request if this work is funded again.",
            "Rowan Ellery | Purchasing",
        ),
    )
    screening_rfq(
        folder,
        "VK-26105-procurement-brief",
        "VK-26105",
        REVIEW_BUYER,
        "Russia",
        "Kazan",
        "Vladimir Putin / stated enquiry contact",
    )
    for suffix, observation, status in (
        (
            "initial",
            "Plywood walls are visible. Runner end is obscured in this view.",
            "Hold: confirm runner material and record source.",
        ),
        (
            "follow-up",
            "Close-up for the same crate shows molded polymer runners and plywood sides.",
            "Internal packing check resolved for auxiliary crate only.",
        ),
    ):
        photo_record(
            folder,
            f"LP-26-063-crate-{suffix}",
            "LP26063-CR02",
            f"LP26063-CR02-0{1 if suffix == 'initial' else 2}",
            "LP-26-063 / PK-02",
            "Auxiliary controller kit only. The diesel pump remains on its separate welded steel transport frame.",
            observation,
            status,
        )


def write_trade_followup(folder, reference, buyer, registration, market, commodity, goods, importer):
    letter(
        folder, f"{reference}-buyer-registration", f"{reference} / KYB-02",
        "Buyer account verification", buyer, "Registered party",
        (f"Legal name: {buyer}", f"Registration number: {registration}",
         f"Jurisdiction: {market}",
         f"The registered purchasing entity named above is the buyer for {reference}."),
    )
    letter(
        folder, f"{reference}-export-review", f"{reference} / EX-02",
        "Shipment classification review", SUPPLIER, "Export handover",
        (f"Shipment: {goods}", f"Commodity code: {commodity}",
         f"Exporter: {SUPPLIER}", f"Consignee: {buyer} — {market}.",
         "Forwarding desk checks the classification and export filing against the final invoice and packing list.",
         "Reviewed by HPS Trade Operations. Scope is limited to this shipment."),
    )
    letter(
        folder, f"{reference}-import-review", f"{reference} / IM-02",
        "Importer and declaring-agent instructions", buyer, "Customs handover",
        (f"Importer: {buyer}", f"Buyer registration number: {registration}",
         f"Commodity code: {commodity}", f"Shipment: {goods}",
         importer, "Purchasing has confirmed responsibility for the import filing and the underlying invoice and packing list."),
    )


def write_elbe(folder):
    ref = "EL-26018"
    rfq(
        folder,
        f"{ref}-rfq",
        ref,
        ELBE_BUYER,
        "Germany",
        "Hamburg",
        "Frieda Altmann / purchasing",
        (
            ("HL-F160", 2, "Electric vertical turbine fire pump"),
            ("HL-J25", 2, "Pressure-maintenance pump"),
        ),
        (
            "HL-F160 must deliver water flow of at least 250 gpm at 100 psi net pressure.",
            "Identify the model, fitted configuration and serial in the witnessed test record. List the jockey pump selection separately.",
        ),
        (
            "Internal review copy. Not for filing.",
            "Quote CIP Hamburg freight terminal. Provide a factory witness slot before despatch. Buyer to confirm import declarant before release.",
        ),
    )
    test_report(
        folder,
        f"{ref}-test-80-psi",
        f"{ref} / QA-80",
        "HL-F160",
        "EL-E160-018",
        ("Net pressure", 80, "psi"),
        "gpm",
        ((79.9, 269.8), (80, 270.1), (80.1, 270.1)),
        "The report does not contain a run at 100 psi. Request the specified duty point before technical acceptance.",
        "50 Hz / drive train EL-MA-018",
    )
    test_report(
        folder,
        f"{ref}-test-100-psi",
        f"{ref} / QA-100",
        "HL-F160",
        "EL-E160-018",
        ("Net pressure", 100, "psi"),
        "gpm",
        ((99.9, 257.8), (100, 258.1), (100.1, 258.1)),
        "Witness run recorded at the required net pressure. This report does not cover the other equipment lines.",
        "50 Hz / drive train EL-MA-018",
    )
    letter(
        folder,
        f"{ref}-declarant-reply",
        f"{ref} / COM-04",
        "Broker nomination",
        ELBE_BUYER,
        "CIP Hamburg import handover",
        (
            "Elbe Wassertechnik GmbH will act as importer. Its appointed Hamburg customs broker will provide the declarant details and validate the EORI through the normal channel.",
            "Do not issue dispatch clearance from this letter alone. File the verified customs identifier with the broker's release record.",
            "Frieda Altmann | Purchasing",
        ),
    )
    write_trade_followup(
        folder, ref, ELBE_BUYER, "HRB 91842", "Germany", "841370",
        "Two HL-F160 main pumps and two HL-J25 pressure-maintenance pumps",
        "Hamburg forwarding desk confirmed the importer identifier and accepted the declaration handover for Germany. EORI on the broker record: DE980260180000041.",
    )


def write_rotterdam(folder):
    ref = "MW-LIVE-26141"
    for issue, threshold in ((1, 150), (2, 170)):
        rfq(
            folder,
            f"{ref}-rfq-rev-{issue}",
            ref,
            ROTTERDAM_BUYER,
            "Netherlands",
            "Rotterdam",
            "Ivo van Rijnveld / purchasing",
            (("P100", 4, "Horizontal clean-water circulation pump"),),
            (
                f"P100 must deliver water flow of at least {threshold} m3/h at 29 m head.",
                "Three duty, one standby. Confirm whether the flow is per pump or combined before final selection.",
            ),
            (
                "Quote CIP Rotterdam. Identify how the plywood crate and its runners are constructed.",
                "Rev 2 supersedes the previous hydraulic requirement."
                if issue == 2
                else "Initial enquiry, hydraulic schedule subject to buyer clarification.",
            ),
            issue=f"Rev {issue}",
        )
    letter(
        folder,
        f"{ref}-buyer-clarification",
        f"{ref} / TC-01",
        "Clarification of combined duty",
        ROTTERDAM_BUYER,
        "Revision 2 hydraulic schedule",
        (
            "For the four P100 circulation pumps in the latest enquiry, 170 m3/h is the total across the three duty pumps at 29 m head.",
            "The fourth pump is installed standby. Return one combined curve for the three running units. Do not apply the 170 m3/h to each pump independently.",
            "Ivo van Rijnveld | Procurement Engineer",
        ),
    )
    for suffix, observation, status in (
        (
            "initial",
            "Plywood sidewall and crate ID are visible. The runner end is obscured.",
            "Packing question open.",
        ),
        (
            "follow-up",
            "The detail frame shows the laminated runner end for the same crate.",
            "Construction evidence recorded. Check remaining package components separately.",
        ),
    ):
        photo_record(
            folder,
            f"{ref}-crate-{suffix}",
            "MW26041-CR01",
            f"MW26041-CR01-0{1 if suffix == 'initial' else 2}",
            f"{ref} / PK-01",
            "P100 circulation pump crate",
            observation,
            status,
        )


def write_singapore_compliance(folder, ref):
    scenario = (
        "Internal review copy. Not for filing.",
        f"Buyer legal name: {SINGAPORE_BUYER}",
        f"Shipment reference: {ref}",
        "Equipment: 6 HL-C90, 3 per release",
        "Route: China to Singapore (Pandan Loop).",
    )
    letter(
        folder, f"{ref}-shipment-scope", f"{ref} / PO-118 / SC-01",
        "Equipment and trade scope", SUPPLIER, "Order configuration",
        (*scenario,
         "Electrical equipment: industrial 400 V HL-C90 control cabinets for building alarm systems.",
         "Excluded model: HL-C90 spare relays",
         "The separately quoted relay kits are optional and excluded from PO-118.",
         "Rule basis: industrial electrical scope and customs entry via TradeNet."),
    )
    letter(
        folder, f"{ref}-import-release-review", f"{ref} / PO-118 / IM-02",
        "Import release review", SINGAPORE_BUYER, "Declaring agent's release register",
        (*scenario,
         f"Importer: {SINGAPORE_BUYER}", "Destination country: Singapore",
         "Commodity code: 853710",
         f"Shipment: {ref}, six HL-C90 control cabinets under PO-118 in batches A and B.",
         f"Review conclusion: TradeNet outcome references {ref}-A and {ref}-B recorded on the release register.",
         "The declaring desk reconciled both approvals against the invoice and packing lists."),
    )

    catalogue = json.loads(
        (ROOT / "backend/app/data/compliance-baseline.json").read_text(encoding="utf-8")
    )["entries"]
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    style = ParagraphStyle("SingaporeTradeRecord", fontName=BODY_FONT, fontSize=10, leading=14)
    for number, market, title in (
        (1, "CN", "进出口货物申报"), (2, "SG", "TradeNet 进口许可证"),
    ):
        rule = next(row for row in catalogue[f"{market}:electrical"] if row["title"] == title)
        records = tuple(
            XPreformatted(
                "\n".join((
                    f'Document type: <font name="STSong-Light">{escape(document)}</font>',
                    "Issuer: Zhiqiu Document Control Office",
                    f"Record number: {ref}-{number:02}-{index:02}",
                    "Status: Issued",
                    "Coverage: PO-118, releases A and B, three HL-C90 cabinets each.",
                )), style,
            )
            for index, document in enumerate(rule["documents"], 1)
        )
        write_doc(
            folder, f"{ref}-customs-declaration-register" if market == "CN" else f"{ref}-tradenet-permit-register", f"{ref} / REG-{number:02}",
            "Customs declaration register" if market == "CN" else "TradeNet permit register",
            SUPPLIER, (("Consignment", scenario), ("Source records", records),
                       ("Authority reference", (rule["source"][1],))), style="broker",
        )


def write_singapore(folder):
    ref = "PP-26073"
    write_singapore_compliance(folder, ref)
    rfq(
        folder,
        f"{ref}-rfq",
        ref,
        SINGAPORE_BUYER,
        "Singapore",
        "Pandan Loop",
        "Lee Jia Wen / procurement",
        (
            ("HL-C90", 6, "Industrial 400 V control cabinet for a commercial building alarm system"),
            ("HL-C90 spare relays", 2, "Optional replacement relay kits"),
        ),
        (
            "Each HL-C90 control panel must provide a volt-free common alarm contact for the building management system.",
            "Please provide the English operating manual for model HL-C90.",
        ),
        (
            "Internal review copy. Not for filing.",
            "Delivery in two releases, three cabinets per release. Provide a terminal schedule and a separate price for optional kits.",
        ),
    )
    letter(
        folder,
        f"{ref}-buyer-acceptance",
        f"{ref} / PO-118",
        "Purchase release confirmation",
        SINGAPORE_BUYER,
        "Accepted equipment and customs instructions",
        (
            "Accepted order: 6 HL-C90 cabinets in two releases of 3 each. The separately quoted two spare relay kits are excluded.",
            "Pandan Plant Controls will appoint the TradeNet declaring agent. Include the release reference on the commercial invoice and packing list.",
            "Lee Jia Wen | Purchasing",
        ),
    )
    write_trade_followup(
        folder, ref, SINGAPORE_BUYER, "202611839K", "Singapore", "853710",
        "Six HL-C90 control cabinets, delivered in two releases under PO-118",
        "The nominated declaring agent confirmed the above importer UEN for the two TradeNet permit applications. Optional relay kits are excluded.",
    )
    letter(
        folder,
        f"{ref}-safety-mark-scope-review",
        f"{ref} / PO-118",
        "SAFETY Mark applicability review",
        SINGAPORE_BUYER,
        "Equipment scope and applicability",
        (
            "Internal review copy. Not for filing.",
            "PO-118 covers six HL-C90 industrial 400 V control cabinets. The units are hard-wired "
            "for a commercial building alarm system. Optional relay kits are excluded.",
            "Scope review: compare this equipment with the household Controlled Goods categories "
            "listed by the Singapore Consumer Product Safety Office. The commercial cabinets in "
            "this order are outside those household categories.",
            "Source: https://www.consumerproductsafety.gov.sg/suppliers/cpsr/overview-of-cpsr/",
            "This review records the case-specific basis. It does not certify the product.",
        ),
    )
    for release, date, serials in (
        ("A", "2026-12-10", "PPC90-001 to PPC90-003"),
        ("B", "2026-12-17", "PPC90-004 to PPC90-006"),
    ):
        write_doc(
            folder,
            f"{ref}-receipt-{release.lower()}",
            f"{ref} / REC-{release}",
            "Goods receipt",
            SINGAPORE_BUYER,
            (
                (
                    "Receiving desk",
                    (
                        table(
                            ("Field", "Receiving entry"),
                            (
                                ("Order", "PO-118"),
                                ("Release", release),
                                ("Received", date),
                                ("Items received", "3 HL-C90 control cabinets"),
                                ("Serials", serials),
                                ("Damage / shortages", "None at receipt"),
                                ("Receiver", "J. Rahim / site stores"),
                            ),
                            (1.2, 3.1),
                        ),
                        "This receipt applies to the release above. Reconcile the two releases against the six-cabinet order before recording completion.",
                    ),
                ),
            ),
            style="warehouse",
        )
    write_doc(
        folder,
        f"{ref}-receipt-consolidated",
        f"{ref} / REC-AB",
        "Consolidated goods receipt",
        SINGAPORE_BUYER,
        (
            (
                "PO-118 receiving reconciliation",
                (
                    table(
                        ("Release", "Received", "Serials", "Cabinets"),
                        (
                            ("A / REC-A", "2026-12-10", "PPC90-001 to PPC90-003", "3"),
                            ("B / REC-B", "2026-12-17", "PPC90-004 to PPC90-006", "3"),
                        ),
                        (0.85, 0.9, 2.05, 0.75),
                    ),
                    "Received 6 of 6 HL-C90 control cabinets against purchase order PO-118. No outstanding quantity or damage reported at receiving.",
                    "Optional relay kits were not in the accepted order. This record reconciles both signed release receipts and does not record commissioning.",
                    "Signed for site stores by J. Rahim, 17 December 2026; reviewed by Lee Jia Wen, Purchasing.",
                ),
            ),
        ),
        style="warehouse",
    )


def write_bergen(folder):
    ref = "AK-26178"
    rfq(
        folder,
        f"{ref}-rfq",
        ref,
        BERGEN_BUYER,
        "Norway",
        "Bergen",
        "Signe Ulv / procurement",
        (("DT-96", 2, "Industrial pump for secondary cooling water"),),
        (
            "DT-96 must deliver water flow of at least 105 m3/h at 30 m head.",
            "Accept the offered production configuration only after a witnessed test. Identify dressed impeller diameter and serial.",
        ),
        (
            "Quote CPT Bergen. Include a curve, an English installation manual and the production acceptance record.",
        ),
    )
    test_report(
        folder,
        f"{ref}-reference-test",
        f"{ref} / QA-R",
        "DT-96",
        "DT96-077",
        ("Head", 30, "m"),
        "m3/h",
        ((29.9, 106.8), (30, 107), (30.1, 107.2)),
        "Reference configuration. This record cannot release the specified production unit.",
        "202 mm dressed impeller / 2950 rpm",
    )
    test_report(
        folder,
        f"{ref}-production-test",
        f"{ref} / QA-P",
        "DT-96",
        "DT96-26178",
        ("Head", 30, "m"),
        "m3/h",
        ((29.9, 100.8), (30, 101), (30.1, 101.2)),
        "Original production configuration did not meet the 105 m3/h threshold.",
        "198 mm dressed impeller / 2950 rpm",
    )
    letter(
        folder,
        f"{ref}-engineering-disposition",
        f"{ref} / ENG-04",
        "Production deviation disposition",
        SUPPLIER,
        "DT96-26178 impeller and retest",
        (
            "Recorded failing configuration: 198 mm dressed impeller. Retain both readings and identify the serial on every release record.",
            "Engineering authorizes the 202 mm configuration shown on drawing DT96-IMP-202 Rev 4. Repeat the 30 m head point and release only against the signed retest.",
            "Approved by Lei Zhang | Product Engineering",
        ),
    )
    test_report(
        folder,
        f"{ref}-retest",
        f"{ref} / QA-P2",
        "DT-96",
        "DT96-26178",
        ("Head", 30, "m"),
        "m3/h",
        ((29.9, 106.1), (30, 106.2), (30.1, 106.3)),
        "Retest under ENG-04 meets the buyer's 105 m3/h threshold for this production configuration.",
        "202 mm dressed impeller / 2950 rpm",
    )


def write_hong_kong(folder):
    ref = "KT-26091"
    font = "WebsiteDemoTC"
    embedded_font = TTFont(font, ASSETS / "fonts" / "WebsiteDemoTC.ttf")
    pdfmetrics.registerFont(embedded_font)
    style = ParagraphStyle("HK", fontName=font, fontSize=11, leading=17, wordWrap="CJK")

    def hk(lines):
        missing = sorted(
            {
                character
                for line in lines
                for character in line
                if not embedded_font.face.charToGlyph.get(ord(character))
            }
        )
        if missing:
            raise ValueError(
                f"Refresh the Hong Kong font subset for: {''.join(missing)}"
            )
        return tuple(Paragraph(escape(line), style) for line in lines)

    write_doc(
        folder,
        f"{ref}-rfq",
        f"{ref} / RFQ R1",
        "Request for quotation",
        HONG_KONG_BUYER,
        (
            (
                "Purchasing instructions",
                (
                    f"Buyer legal name: {HONG_KONG_BUYER} | Delivery country: Hong Kong",
                    *hk(
                        (
                            "採購詢價書　觀塘工業大廈消防泵更換工程",
                            "詢價編號 KT-26091。買方：觀塘機電工程有限公司（Kwun Tong Building Services Ltd.）。收貨地點：香港觀塘。",
                            "採購聯絡人：梁嘉敏，工程採購組。供應方：華瀾泵業。",
                            "發出日期：2026 年 11 月 27 日。報價限期：2026 年 12 月 11 日 17:00（香港時間）。",
                        )
                    ),
                ),
            ),
            (
                "Equipment schedule",
                (
                    table(
                        ("Item", "Model", "Quantity"),
                        (
                            ("Electric fire-pump assembly", "HL-F160", "2 sets"),
                            ("Pressure-maintenance pump", "HL-J25", "1 set"),
                        ),
                        (2.55, 0.95, 0.8),
                    ),
                    *hk(
                        (
                            "HL-F160 電動消防泵組：每套在淨壓力 100 psi 時，最低流量為 250 gpm。",
                            "HL-J25 穩壓泵：請分項填寫交貨期、供應範圍及偏差。",
                        )
                    ),
                ),
            ),
            (
                "Supplier submittals",
                hk(
                    (
                        "提交泵曲線、出廠測試記錄及擬供配置。原有泵房改造，安裝責任由註冊消防裝置承辦商處理。",
                        "本詢價未附擬供配置的認可資料；供應商請先註明可提供的產品證明，待承辦商核對。",
                        "請按設備逐項列明價格、保養條款及備件交貨時間。如有不符，請在回覆時清楚列明。",
                    )
                ),
            ),
        ),
    )
    write_doc(
        folder,
        f"{ref}-contractor-clarification",
        f"{ref} / TQ-02",
        "Contractor clarification",
        HONG_KONG_BUYER,
        (
            (
                "Offered configuration and a follow-up",
                hk(
                    (
                        "承辦商回覆　KT-26091 / TQ-02",
                        "擬供配置：HL-F160-E50 工頻電動泵組，50 Hz，同一項目另用 HL-J25 穩壓泵。",
                        "請供應商提供確切型號、銘牌圖及可查核的產品證明。若有適用的消防處批准或接納參考，請附原始紀錄。",
                        "本回覆僅確認擬供配置，未確認產品已獲接納。承辦商會就實際工程核對文件要求。",
                        "梁嘉敏　工程採購組",
                    )
                ),
            ),
        ),
    )


def write_germany(folder):
    ref = "EA-26113"
    for revision, scope in (
        ("1", "Nur die DT-96-Pumpe, ohne Motor, Kupplungsschutz oder Grundrahmen."),
        (
            "2",
            "Vollständiges DT-96-Aggregat mit Motor, Kupplungsschutz und Grundrahmen.",
        ),
    ):
        write_doc(
            folder,
            f"{ref}-rfq-rev-{revision}",
            f"{ref} / Änderung {revision}",
            "Anfrage zur Angebotsabgabe",
            GERMANY_BUYER,
            (
                (
                    "Auftrag und Lieferumfang",
                    (
                        f"Käufer: {GERMANY_BUYER} · Lieferort: Emden, Deutschland.",
                        "Anfrage EA-26113 · Ansprechpartnerin Mara Feldkamp, Einkauf.",
                        table(
                            ("Position", "Menge", "Lieferumfang"),
                            (("DT-96", "2", scope),),
                            (0.65, 0.55, 2.7),
                        ),
                        "DT-96: Förderstrom von mindestens 105 m3/h bei 30 m Förderhöhe.",
                        "Bitte Kennlinie, Maßblatt und technische Abweichungen aufführen. Die zum Lieferumfang gehörenden Unterlagen sind separat zu benennen.",
                        "Die zweite Änderung ersetzt den angegebenen Lieferumfang. Andere technische Daten bleiben unverändert."
                        if revision == "2"
                        else "Bitte Motor und Grundrahmen nicht einpreisen.",
                    ),
                ),
            ),
        )
    letter(
        folder,
        f"{ref}-market-date",
        f"{ref} / TQ-03",
        "Termin und Dokumentenzuständigkeit",
        GERMANY_BUYER,
        "Bestätigung zum Inverkehrbringen",
        (
            "Das vollständige Aggregat soll am 15. Februar 2027 erstmals in der EU in Verkehr gebracht werden.",
            "Bitte bestätigen Sie, wer das vollständige Aggregat als Hersteller in Verkehr bringt und wer die einschlägigen Unterlagen bereitstellt.",
            "Diese Mitteilung ersetzt keine Konformitätsunterlage und keine Produktfreigabe.",
            "Mara Feldkamp | Einkauf",
        ),
    )


def build(output):
    write_seed(output / "seed")
    live = output / "live"
    write_elbe(live)
    write_rotterdam(live)
    screening_rfq(
        live,
        "KT-26014-rfq",
        "KT-26014",
        KINETIC_BUYER,
        "United States",
        "Newark",
        "Donald Trump / stated enquiry contact",
    )
    write_singapore(live)
    write_bergen(live)
    write_hong_kong(live)
    write_germany(live)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    build(parser.parse_args().output)
