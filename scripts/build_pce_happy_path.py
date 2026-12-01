"""Build the primary website rehearsal pack using public identity evidence."""

from argparse import ArgumentParser
from pathlib import Path

from demo_pdf import make_pdf, table


BUYER = "PCE Deutschland GmbH"
EORI = "DE7222203"
REGISTRATION = "HRB 8430"
SOURCE = "https://www.pce-instruments.com/deutsch/impressum"
REGISTRY = "https://ec.europa.eu/taxation_customs/dds2/eos/eori_validation.jsp?Lang=en"
CASE = "PCE-DEMO-2612"
NOTICE = (
    "Workflow rehearsal created by the demo team. The shipment, purchasing scenario, "
    "and review notes are simulated. Public company identifiers are included for live registry verification."
)


def build(output: Path) -> None:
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
            "The hypothetical shipment uses protective transport packaging. Confirm which party "
            "would handle registration or reporting if applicable.",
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


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    build(parser.parse_args().output)
