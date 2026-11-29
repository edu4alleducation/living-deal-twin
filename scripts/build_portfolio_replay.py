"""Build the PDF inputs for the five evidence-backed portfolio rehearsals."""

from argparse import ArgumentParser
from pathlib import Path

from build_demo_catalog import make_pdf
from demo_portfolio_data import PROJECTS

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "output" / "pdf" / "portfolio-replay"
SUPPLIER = "Hualan Pump Systems Demo Ltd."
SUPPLIER_ADDRESS = "7 Example Works Road, Ningbo, China"

SCOPE = {
    "MW-26041": (
        "CIP Rotterdam terminal",
        "841370",
        "closed-loop quay service water",
        "Plywood shipping boxes with composite runners.",
        "Three duty pumps and one installed standby. The procurement engineer must clarify whether the schedule value applies to each duty pump.",
        "P100 must deliver water flow of at least 96 m3/h at 29 m head.",
    ),
    "NK-26118": (
        "CPT Bergen terminal",
        "841370",
        "secondary cooling-water circulation",
        "Steel stillages with reusable polymer feet.",
        "Witness testing applies to the trimmed impeller on the actual released build.",
        "DT-96 must deliver water flow of at least 105 m3/h at 30 m head.",
    ),
    "TC-26-087": (
        "FCA Ningbo freight terminal",
        "853710",
        "fire-pump driver control",
        "Double-wall cartons with molded polymer corners on plastic pallets.",
        "Ship separate releases of three cabinets. Common alarm outputs must connect to the plant building-management system.",
        "Please provide the English operating manual for model HL-C90.",
    ),
    "RA-26-204": (
        "FCA Ningbo freight terminal",
        "841370",
        "warehouse sprinkler water supply",
        "Solid-wood crate for main pump drive train. ISPM 15 mark required.",
        "Buyer will nominate an onsite witness for the integrated run test.",
        "HL-F160 must deliver water flow of at least 250 gpm at 100 psi net pressure.",
    ),
    "LP-26-063": (
        "CPT Le Havre terminal",
        "841370",
        "tank-farm firefighting water supply",
        "Welded steel transport frame with non-wood blocking.",
        "Record diesel engine serial number, run duration and controller alarm checks on the inspection release.",
        "HL-F160D must deliver water flow of at least 265 gpm at 110 psi net pressure.",
    ),
}
CONTACTS = {
    "MW-26041": "Ivo van Rijnveld",
    "NK-26118": "Maja Fjordsvik",
    "TC-26-087": "Elaine Tan Su Lin",
    "RA-26-204": "Klara Steinbach",
    "LP-26-063": "Lucie Delmare",
}
PORTFOLIO_IDENTITY = "SIMULATED BUYER VERIFICATION"
COMPLETE_ASSEMBLY = (
    "Supplied configuration: complete, ready-to-operate fire pump assembly"
)
CRATE = "RA204-CR07"


def build(folder: Path):
    for project in PROJECTS:
        ref = project.reference
        model = project.items[0][0]
        trade_term, hs, application, packaging, terms, requirement = SCOPE[ref]
        country_line = f"Buyer: {project.buyer} | Destination: {project.country}"
        item_lines = tuple(
            f"Line {number} | {sku} | Quantity: {units} units | {description}"
            for number, (sku, units, description) in enumerate(project.items, 1)
        )
        special = {
            "RA-26-204": (
                f"Crate ID: {CRATE}",
                COMPLETE_ASSEMBLY,
                "Planned first placing on the EU market: 2026-12-08",
            ),
            "LP-26-063": (
                COMPLETE_ASSEMBLY,
                "Planned first placing on the EU market: 2027-02-02",
            ),
        }.get(ref, ())
        make_pdf(
            folder / f"{ref}-procurement-brief.pdf",
            f"{ref} / Issue 1",
            "Request for quotation",
            [
                (
                    "Buyer and item schedule",
                    (
                        "SIMULATED BUYER ENQUIRY",
                        country_line,
                        f"Buyer contact: {CONTACTS[ref]}",
                        f"Installation location: {project.site}",
                        f"Please quote the equipment listed for {application}.",
                        *item_lines,
                    ),
                ),
                (
                    "Acceptance and transport",
                    (
                        requirement,
                        terms,
                        f"Incoterms: {trade_term}",
                        packaging,
                        *special,
                    ),
                ),
            ],
            organization=project.buyer.upper(),
        )
        make_pdf(
            folder / f"{ref}-buyer-verification.pdf",
            f"{ref} / KYB-01",
            "Internal buyer verification",
            [
                (
                    "Synthetic supplier account record",
                    (
                        PORTFOLIO_IDENTITY,
                        f"Enquiry reference: {ref}",
                        f"Buyer: {project.buyer}",
                        f"Buyer jurisdiction: {project.jurisdiction}",
                        f"Destination: {project.country}",
                        f"Model: {model}",
                        f"Manufacturer: {SUPPLIER}",
                        f"Internal buyer record: HPS-KYB-{ref}",
                        "Procurement account and email domain checked in training account directory.",
                    ),
                )
            ],
            organization=SUPPLIER.upper(),
        )
        for check, label, terminal, controls in (
            (
                "market_export",
                "Origin broker worksheet",
                "Ningbo, China",
                "Commercial invoice, end-use declaration and export commodity code reviewed.",
            ),
            (
                "market_import",
                "Destination broker worksheet",
                project.site,
                "Consignee, destination commodity code and shipment documents reviewed.",
            ),
        ):
            if check == "market_import" and ref == "TC-26-087":
                controls += " TradeNet permit scope was checked against both release references."
            if check == "market_import" and ref in {
                "RA-26-204",
                "LP-26-063",
                "MW-26041",
            }:
                controls += (
                    " TARIC and intended declarant were checked for this shipment."
                )
            make_pdf(
                folder / f"{ref}-{check}.pdf",
                f"{ref} / {check.upper()}",
                label,
                [
                    (
                        "Case review record",
                        (
                            f"Buyer: {project.buyer}",
                            f"Product model: {model}",
                            f"End use: {application}",
                            f"Review location: {terminal}",
                            f"Commodity code {hs}.",
                            f"Incoterms: {trade_term}",
                            controls,
                            f"Packaging: {packaging}",
                            "This simulation records internal review of this shipment.",
                        ),
                    )
                ],
            )

    make_pdf(
        folder / "NK-26118-flow-verification.pdf",
        "NK-26118 / QA-96-411 / Rev A",
        "Witnessed test record",
        [
            (
                "Test bench readings",
                (
                    "DT-96 measured water flow 107 m3/h at 30 m head.",
                    "Reference rig: 202 mm impeller, original catalogue configuration.",
                    "DT-96 measured water flow 101 m3/h at 30 m head.",
                    "Production rig: serial HPS-D96-411, trimmed 198 mm impeller.",
                    "Disposition: Hold shipment pending engineering release of the final configuration.",
                ),
            )
        ],
    )
    make_pdf(
        folder / "HL-C90-english-operating-manual.pdf",
        "HPS-C90-M-EN / Rev A",
        "HL-C90 English operating manual",
        [
            (
                "English operating manual for model HL-C90",
                (
                    "This English operating manual applies to model HL-C90.",
                    "Check phase sequence and insulation resistance before energizing the control cabinet.",
                    "Terminal pair TB4.01 and TB4.02 provides a volt-free common alarm output.",
                    "Record alarm-check results before handing the cabinet over for plant operation.",
                ),
            )
        ],
    )
    for reference, model, law, serial in (
        ("RA-26-204", "HL-F160", "Directive 2006/42/EC", "HPS-E160-204"),
        ("LP-26-063", "HL-F160D", "Regulation (EU) 2023/1230", "HPS-D160-063"),
    ):
        make_pdf(
            folder / f"{reference}-declaration.pdf",
            f"{reference} / DOC-A",
            "Declaration of conformity specimen",
            [
                (
                    "Manufacturer declaration record",
                    (
                        "SIMULATED CONFORMITY DECLARATION - DEMO ONLY",
                        f"Manufacturer: {SUPPLIER}",
                        f"Address: {SUPPLIER_ADDRESS}",
                        f"Model: {model}",
                        f"Product: {model} pump, driver and controls",
                        f"Serial number: {serial}",
                        "Configuration: Complete fire pump assembly",
                        f"Legislation: {law}",
                        "Place and date: Ningbo, 2026-11-18",
                        "Signed for: HPS demo quality department",
                    ),
                )
            ],
        )
    make_pdf(
        folder / "RA-26-204-crate-inspection.pdf",
        "RA-26-204 / WH-QA-147",
        "Packing inspection record",
        [
            (
                "Crate identification and marking",
                (
                    "SIMULATED PACKING INSPECTION",
                    f"Crate ID: {CRATE}",
                    "Observed IPPC mark: CN-DEMO204 HT",
                    "Inspector matched all marked panels to the assembled crate.",
                    "Record accompanies the specific drive train crate for the Duisburg project.",
                ),
            )
        ],
    )
    make_pdf(
        folder / "TC-26-087-goods-receipt.pdf",
        "TC-26-087 / GRN-SG-261124",
        "Goods receiving note",
        [
            (
                "Jurong plant final receiving report",
                (
                    "Purchase order: TC-26-087",
                    "Buyer: Tembusu Controls Pte. Ltd.",
                    "Shipment line 1: three HL-C90 cabinets received 2026-11-17.",
                    "Shipment line 2: three HL-C90 cabinets received 2026-11-24.",
                    "Six HL-C90 cabinets received in full across both releases.",
                    "Receiving inspection disposition: Accepted and released to installation.",
                ),
            )
        ],
        organization="TEMBUSU CONTROLS PTE. LTD.",
    )


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    build(parser.parse_args().output)
