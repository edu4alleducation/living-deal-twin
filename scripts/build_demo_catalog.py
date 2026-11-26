"""Generate the synthetic supplier and procurement PDFs used in the demo."""

from pathlib import Path

from demo_portfolio_data import PROJECTS
from reportlab.lib.colors import HexColor, white
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import simpleSplit
from reportlab.pdfgen.canvas import Canvas

ROOT = Path(__file__).resolve().parents[1] / "output" / "pdf" / "catalog-demo"
CATALOG = ROOT / "Company library"
PORTFOLIO = ROOT / "Portfolio documents"
REHEARSAL = ROOT / "Feishu uploads"
INK = HexColor("#113044")
ACCENT = HexColor("#137968")
SUBTLE = HexColor("#516777")


def make_pdf(
    path,
    code,
    title,
    pages,
    *,
    organization="HUALAN PUMP SYSTEMS",
    footer="SYNTHETIC DEMO SPECIMEN  /  No certification or commercial commitment",
):
    path.parent.mkdir(parents=True, exist_ok=True)
    canvas = Canvas(str(path), pagesize=A4, invariant=1)
    canvas.setTitle(title)
    canvas.setAuthor(organization)
    for page_no, (section, paragraphs) in enumerate(pages, 1):
        canvas.setFillColor(INK)
        canvas.rect(0, 727, 595, 115, fill=1, stroke=0)
        canvas.setFillColor(white)
        canvas.setFont("Helvetica-Bold", 13)
        canvas.drawString(47, 805, organization)
        canvas.setFont("Helvetica", 10)
        canvas.drawString(47, 785, code)
        canvas.setFont("Helvetica-Bold", 18)
        canvas.drawString(47, 749, title)
        canvas.setFillColor(ACCENT)
        canvas.rect(47, 686, 40, 3, fill=1, stroke=0)
        canvas.setFont("Helvetica-Bold", 16)
        canvas.drawString(47, 652, section)
        y = 617
        for paragraph in paragraphs:
            is_label = paragraph.endswith(":")
            font = "Helvetica-Bold" if is_label else "Helvetica"
            canvas.setFillColor(ACCENT if is_label else INK)
            canvas.setFont(font, 11)
            for line in simpleSplit(paragraph, font, 11, 493):
                if y < 78:
                    raise ValueError(f"Page overflow in {path.name}")
                canvas.drawString(47, y, line)
                y -= 17
            y -= 14
        canvas.setStrokeColor(HexColor("#C8D9DF"))
        canvas.line(47, 59, 548, 59)
        canvas.setFillColor(SUBTLE)
        canvas.setFont("Helvetica", 9)
        canvas.drawString(
            47,
            39,
            footer,
        )
        canvas.drawRightString(548, 39, f"{page_no} / {len(pages)}")
        canvas.showPage()
    canvas.save()


def library():
    entries = [
        (
            "HL-F160",
            "electric-datasheet",
            "HPS-DS-160 / Rev C / 2026-10-12",
            "Electric vertical turbine fire pump",
            [
                (
                    "Scope and configuration",
                    [
                        "Model HL-F160. Complete vertical turbine assembly for a dedicated fire-water supply.",
                        "Configuration:",
                        "Electric drive, controller and common base. Specify supply voltage, suction conditions and enclosure rating at order entry.",
                        "Published duty is a selection point. Consult the serial-specific factory report for measured results.",
                    ],
                ),
                (
                    "Order handoff",
                    [
                        "Purchasing must confirm quantity, site supply, controller enclosure, required test points and witness method before releasing the order.",
                        "Shipping checklist:",
                        "Match the kit parts against the instrument list, record the crate mark and photograph the packed assembly before dispatch.",
                    ],
                ),
            ],
        ),
        (
            "HL-F160",
            "electric-manual",
            "HPS-OM-160 / Rev B / 2026-08-18",
            "Installation and handover manual",
            [
                (
                    "Installation preparation",
                    [
                        "English installation manual for HL-F160.",
                        "Confirm foundation design and keep room for lifting and servicing.",
                        "Verify the pump nameplate and ordered electrical supply before any commissioning work.",
                        "Use the separate approved drawings and record the results in the site handover log.",
                    ],
                ),
                (
                    "Receipt and storage",
                    [
                        "Compare the serial number against the packing list. Keep the controller dry and reserve the desiccant inspection tag until installation.",
                        "Handover:",
                        "Retain the signed installation checklist, equipment serial log and acceptance record together.",
                    ],
                ),
            ],
        ),
        (
            "HL-F160",
            "electric-factory-report-e100",
            "HPS-FAT-E100 / Rev C / 2026-11-12",
            "Electric pump factory test report",
            [
                (
                    "Test setup",
                    [
                        "Model HL-F160, electric vertical turbine assembly, serial E160-100.",
                        "Witness record: bench A1, instrument set FM-20 and PT-07. Test fluid was clean water.",
                        "Operating points were taken on ascending pressure with the same driver and controller.",
                    ],
                ),
                (
                    "Recorded performance",
                    [
                        "HL-F160 measured water flow 267 gpm at 85 psi net pressure.",
                        "HL-F160 measured water flow 258 gpm at 100 psi net pressure.",
                        "Release note: the 100 psi point was co-signed in the bench log. This release covers the operating points listed above.",
                    ],
                ),
            ],
        ),
        (
            "HL-F160D",
            "diesel-datasheet",
            "HPS-DS-160D / Rev B / 2026-09-23",
            "Diesel vertical turbine fire pump",
            [
                (
                    "Assembly configuration",
                    [
                        "Model HL-F160D. Engine-driven vertical turbine pump for sites requiring an independent motive supply.",
                        "Package includes base, diesel driver and controller interface. Confirm which fuel and exhaust accessories are in the purchase order.",
                        "This data sheet covers the diesel package. Driver-specific tests and attachments are issued with the serial record.",
                    ],
                )
            ],
        ),
        (
            "HL-F160D",
            "diesel-test",
            "HPS-FAT-D62 / Rev A / 2026-10-05",
            "Factory performance test report",
            [
                (
                    "Test record and traceability",
                    [
                        "Serial D160-062. Bench B3. Fluid: filtered water. Test technician: quality team operator Q07.",
                        "The recorded reading is an observation from the diesel assembly and the instruments listed in this report.",
                    ],
                ),
                (
                    "Witnessed test point",
                    [
                        "HL-F160D measured water flow 271 gpm at 110 psi net pressure.",
                        "Repeatability check completed. Pressure transcription was checked against the bench register.",
                        "Review note:",
                        "The test record applies to serial D160-062 and its installed driver configuration.",
                    ],
                ),
            ],
        ),
        (
            "DT-96",
            "test",
            "HPS-FAT-DT96-077 / Rev B / 2026-11-09",
            "Factory acceptance test report",
            [
                (
                    "Scope and instrumentation",
                    [
                        "Model DT-96 industrial centrifugal pump, serial DT96-077. Horizontal close-coupled assembly.",
                        "Test setup:",
                        "Bench A2. Test fluid: clean water at 20 C. Flow meter FM-22 and pressure instrument PT-08 were within their calibration interval.",
                        "Acceptance is assessed at the specified operating point. Results are recorded individually in the data sheet.",
                    ],
                ),
                (
                    "Recorded performance",
                    [
                        "Initial sweep:",
                        "DT-96 measured water flow 119 m3/h at 24 m head.",
                        "Acceptance point:",
                        "DT-96 measured water flow 107 m3/h at 30 m head.",
                        "Retained for traceability: the lower-head sweep was collected before the specified acceptance point. The report is for serial DT96-077.",
                    ],
                ),
            ],
        ),
        (
            "DT-96",
            "english-manual",
            "HPS-OM-DT96 / Rev C / 2026-11-11",
            "Installation and operation manual",
            [
                (
                    "Model identification",
                    [
                        "English installation manual for DT-96.",
                        "Scope: pump receipt, installation handoff, scheduled observation and service records.",
                        "Verify the complete nameplate model and record the serial number on the commissioning form.",
                        "This edition supersedes Revision B for the listed configuration.",
                    ],
                ),
                (
                    "Maintenance records",
                    [
                        "Monthly record fields: equipment serial, service date, observation, technician and next review.",
                        "Keep the installation checklist, service history and replacement parts records in the equipment file.",
                    ],
                ),
            ],
        ),
        (
            "P100",
            "configuration",
            "HPS-DS-P100 / Rev D / 2026-10-28",
            "P100 configuration and selection sheet",
            [
                (
                    "Current selection data",
                    [
                        "Model P100 horizontal clean-water pump. Current nominal selection: 100 m3/h at 30 m head.",
                        "Assembly is supplied with the driver listed on the order acknowledgement. Validate liquid properties and supply before final selection.",
                        "Revision D replaces Revision C. Published figures are selection data; use a factory report for any measured acceptance requirement.",
                    ],
                )
            ],
        ),
        (
            "P100",
            "configuration",
            "HPS-DS-P100 / Rev C / 2025-12-10",
            "P100 configuration and selection sheet",
            [
                (
                    "Superseded selection data",
                    [
                        "Model P100 horizontal clean-water pump. Previous nominal selection: 105 m3/h at 30 m head.",
                        "Revision status: superseded by Revision D. Retain for support of older orders.",
                        "Use the equipment serial plate and the order acknowledgement to determine the installed configuration.",
                    ],
                )
            ],
        ),
        (
            "HL-J25",
            "sizing",
            "HPS-SG-J25 / Rev A / 2026-08-04",
            "Jockey pump sizing and selection",
            [
                (
                    "Pressure maintenance duty",
                    [
                        "Model HL-J25 vertical multistage jockey pump. Use for routine pressure maintenance in a fire-water system.",
                        "Sizing inputs:",
                        "Record static pressure, expected leakage and allowable start frequency. Confirm selected duty with engineering.",
                        "Order record includes the motor supply, controller interface and the field pressure set-point schedule.",
                    ],
                )
            ],
        ),
        (
            "HL-C90",
            "compatibility",
            "HPS-CM-C90 / Rev C / 2026-09-17",
            "Electric fire pump controller matrix",
            [
                (
                    "Supported combinations",
                    [
                        "Model HL-C90 electric fire pump controller.",
                        "HL-F160 | Electric drive interface | Compatible subject to ordered supply and enclosure verification",
                        "HL-F160D | Diesel engine interface | Separate diesel controller required",
                        "Order review:",
                        "Record motor data, project supply, enclosure, remote status points and the installer contact on the interface worksheet.",
                    ],
                ),
                (
                    "Commissioning handoff",
                    [
                        "Confirm the approved wiring schedule and record the controller serial against the pump serial.",
                        "If the driver changes, reopen the equipment compatibility check before releasing the shipment.",
                    ],
                ),
            ],
        ),
    ]
    for sku, key, code, title, pages in entries:
        revision = code.split(" / ")[1].removeprefix("Rev ").lower()
        yield (
            sku,
            key,
            make_and_return(
                CATALOG / f"{sku}-{key}-rev-{revision}.pdf", code, title, pages
            ),
        )


def make_and_return(path, code, title, pages):
    make_pdf(path, code, title, pages)
    return path


def rehearsal():
    cases = [
        (
            "01-dt96-multi-item-rfq.pdf",
            "KW-26-062 / 2026-11-27",
            "Request for quotation",
            "KANALWERK VERSORGUNGSTECHNIK GMBH",
            [
                (
                    "Purchase request",
                    [
                        "Buyer: Kanalwerk Versorgungstechnik GmbH. Destination: Germany.",
                        "Please quote the pump and controller items in the purchase schedule below.",
                        "Line 1 | DT-96 | Quantity: 3 units | Industrial centrifugal pump",
                        "Line 2 | HL-C90 | Quantity: 2 units | Electric fire pump control panel",
                        "DT-96 must deliver water flow of at least 105 m3/h at 30 m head.",
                        "Supply a technical response and identify any clarifications before quotation.",
                    ],
                ),
                (
                    "Commercial and submittal instructions",
                    [
                        "Provide a separate line price and lead time for each model. The two controllers are for a separate replacement installation.",
                        "Give the factory record number and corresponding report page for the requested test point.",
                    ],
                ),
            ],
        ),
        (
            "02-hlf160-evidence-gap-rfq.pdf",
            "FB-26-118 / 2026-11-27",
            "Request for quotation",
            "FALKENRIED BRANDSCHUTZTECHNIK GMBH",
            [
                (
                    "Purchase request",
                    [
                        "Buyer: Falkenried Brandschutztechnik GmbH. Destination: Germany.",
                        "Please quote the electrically driven vertical turbine fire pump and controller listed below.",
                        "Line 1 | HL-F160 | Quantity: 2 units | Electric vertical turbine fire pump",
                        "Line 2 | HL-C90 | Quantity: 2 units | Electric fire pump control panel",
                        "HL-F160 must deliver water flow of at least 260 gpm at 110 psi net pressure.",
                        "Identify the measured source and submit any open technical points before quotation.",
                    ],
                )
            ],
        ),
        (
            "03-hlf160-wrong-pressure.pdf",
            "HPS-FAT-E90 / Rev A / 2026-11-07",
            "Factory performance test report",
            "HUALAN PUMP SYSTEMS",
            [
                (
                    "Test scope",
                    [
                        "Model HL-F160. Serial E160-090. The bench test used the installed electric driver and the order configuration.",
                        "Use the measured conditions recorded on the following page when matching an enquiry.",
                    ],
                ),
                (
                    "Recorded test result",
                    [
                        "HL-F160 measured water flow 276 gpm at 90 psi net pressure.",
                        "Traceability: bench A1, flow meter FM-20. Retain this record with the serial-specific quality pack.",
                    ],
                ),
            ],
        ),
        (
            "04-hlf160-matching-pressure.pdf",
            "HPS-FAT-E110 / Rev A / 2026-11-26",
            "Factory performance test report",
            "HUALAN PUMP SYSTEMS",
            [
                (
                    "Test scope",
                    [
                        "Model HL-F160. Serial E160-110. Electric complete assembly, including the specified driver and controller.",
                        "Bench A1 instrument set FM-20 and PT-07. This record covers the order configuration and selected duty point.",
                    ],
                ),
                (
                    "Recorded test result",
                    [
                        "HL-F160 measured water flow 268 gpm at 110 psi net pressure.",
                        "The test lead checked this transcription against the bench log before release of the serial pack.",
                    ],
                ),
            ],
        ),
    ]
    for filename, code, title, organization, pages in cases:
        make_pdf(
            REHEARSAL / filename,
            code,
            title,
            pages,
            organization=organization,
            footer="Controlled copy  /  Refer to the document number and revision",
        )


def portfolio_files():
    footer = "Controlled copy  /  Refer to the document number and revision"
    for project in PROJECTS:
        make_pdf(
            PORTFOLIO / f"{project.reference}-procurement-brief.pdf",
            f"{project.reference} / Issue 1",
            "Procurement brief",
            [
                (
                    "Purchase schedule",
                    (
                        f"Buyer: {project.buyer}. Destination: {project.country}.",
                        f"Installation location: {project.site}.",
                        *(
                            f"Line {index} | {sku} | Quantity: {count} {'unit' if count == 1 else 'units'} | {description}"
                            for index, (sku, count, description) in enumerate(
                                project.items, 1
                            )
                        ),
                        "Technical scope:",
                        project.specification,
                        "Delivery and commercial terms:",
                        project.commercial_terms,
                    ),
                ),
            ],
            organization=project.buyer.upper(),
            footer=footer,
        )
    make_pdf(
        PORTFOLIO / "NK-26118-flow-verification-addendum.pdf",
        "NK-26118 / QA-96-411 / Rev A",
        "Flow verification addendum",
        [
            (
                "Nordvik cooling-loop build",
                (
                    "Unit: DT-96, serial HPS-D96-411. Impeller: 198 mm after trim.",
                    "DT-96 measured water flow 101 m3/h at 30 m head.",
                    "Witness disposition: Comparison with the 202 mm reference unit is required before release.",
                    "Retain raw meter readings and the approved impeller drawing with the release pack.",
                ),
            ),
        ],
        footer=footer,
    )

    make_pdf(
        PORTFOLIO / "TC-26-087-goods-receipt.pdf",
        "GRN-SG-261124 / Release 2",
        "Goods receiving note",
        [
            (
                "Jurong plant fire-controls retrofit",
                (
                    "Purchase order: TC-26-087. Receiving location: Jurong plant, Singapore.",
                    "Release 1: three HL-C90 cabinets received 17 November 2026 under GRN-SG-261117.",
                    "Six HL-C90 cabinets received in full across both releases.",
                    "Final release: three cabinets received 24 November 2026 at 15:20 SGT.",
                    "Receiving staff checked the cabinet identification labels, outer packaging and terminal schedules. No discrepancies were recorded.",
                    "Disposition: Released to the electrical installation team. Purchase order receiving complete.",
                ),
            ),
        ],
        organization="TEMBUSU CONTROLS PTE. LTD.",
        footer=footer,
    )


if __name__ == "__main__":
    portfolio_files()
    print(f"Generated {len(list(library()))} catalog PDFs.")
    rehearsal()
