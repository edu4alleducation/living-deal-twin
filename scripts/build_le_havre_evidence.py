"""Build the Le Havre records used to exercise the ordinary review gates."""

from argparse import ArgumentParser
from pathlib import Path

from build_portfolio_replay import _control, _render, _table

REGISTRATION = "HRB 60428"
FOLDER = Path(__file__).resolve().parents[1] / "output/pdf/website-demo/seed"


def build(folder: Path):
    folder.mkdir(parents=True, exist_ok=True)
    _render(
        folder / "LP-26-063-buyer-registration.pdf", "LP-26-063 / KYB-02 / Rev A",
        "Customer onboarding verification",
        [
            ("Legal entity and procurement authority", (
                "Legal name: Rheinkai Anlagenbau GmbH",
                f"Registration number: {REGISTRATION}",
                "Registration jurisdiction: Germany",
                "Registered office: 42 Hafenring, Duisburg",
                _control([
                    ("Account reference", "DE-ACCT-LP26063"),
                    ("Responsible reviewer", "A. Zhou / Supplier compliance"),
                    ("Buyer contact", "Lucie Delmare / Project purchasing"),
                    ("Project scope", "LP-26-063 / Le Havre tank-farm water supply"),
                ]),
                "The company registration details were matched to the signed onboarding packet. "
                "The buyer contact was confirmed against the order correspondence for this project.",
                "This is an internal onboarding record. Shipment-specific import responsibility is recorded separately.",
            )),
        ],
    )
    _render(
        folder / "LP-26-063-manual-confirmation.pdf", "LP-26-063 / TC-02",
        "Operating documentation confirmation",
        [("Supplier document schedule", (
            "Please provide the English installation and operating manual for HL-F160D.",
            "Identify the issue and revision in the document schedule. The manual is required for the supplied "
            "diesel assembly and controller. The witness record and handover release remain separate.",
            "Lucie Delmare / Project procurement",
        ))],
        organization="Rheinkai Anlagenbau GmbH", style="buyer",
    )
    _render(
        folder / "HL-F160D-english-operating-manual.pdf", "HPS-F160D-OM / Rev A",
        "HL-F160D English installation and operating manual",
        [
            ("Identification and installation", (
                _control([
                    ("Equipment", "HL-F160D diesel vertical turbine fire pump assembly"),
                    ("Controller", "Diesel start and alarm controller as identified on the approved drawing"),
                    ("Audience", "Qualified installation and commissioning personnel"),
                    ("Reference", "Use this manual with the released drawings and engine supplier instructions"),
                ]),
                "Verify pump, engine and controller nameplates against the order before installing the equipment. "
                "Check base and lifting points using the issued drawing. Have the responsible installer record "
                "alignment, shaft rotation, suction conditions and isolation before releasing the assembly for testing.",
            )),
            ("Pre-start and operating checks", (
                _table(("Check", "Required record"), [
                    ("Mechanical", "Record the approved alignment, coupling guard, and suction and discharge condition."),
                    ("Engine", "Use the engine instructions to check fluid levels, fuel supply and ventilation."),
                    ("Controller", "Verify the wiring revision, normal indications and remote monitoring points."),
                    ("Authorization", "Agree test limits and witnesses before running the pump. Record authorization."),
                ]),
                "Stop the test if an abnormal leak, vibration or controller indication appears. Follow the approved "
                "site procedure for isolation and reset. Record the event and obtain the responsible person's release.",
            )),
            ("Witness test and handover record", (
                _table(("Entry", "What to record"), [
                    ("Configuration", "Pump, engine and controller serial numbers and the issued drawing revision."),
                    ("Run duration", "Start and stop times, elapsed run time and operator."),
                    ("Duty point", "Actual flow, net pressure and meter identifiers at the required witness condition."),
                    ("Alarm response", "Initiated condition, controller code, monitoring contact response and reset."),
                    ("Disposition", "Buyer or QA witness signature, exceptions and next action."),
                ]),
                "File the signed inspection record separately. The manual itself provides operating guidance "
                "and records no acceptance result for any serial number.",
            )),
        ], page_breaks=True,
    )
    for direction, label, partner in (
        ("export", "Origin shipment review", "Hualan export desk / Ningbo"),
        ("import", "Destination broker appointment", "Harbour Seine Logistics / Le Havre"),
    ):
        details = (
            "The exporter and designated origin declarant confirmed responsibility for the dispatch documents."
            if direction == "export" else
            "Rheinkai Anlagenbau GmbH confirmed the importer role and appointed Harbour Seine Logistics "
            "for this shipment. The broker confirmed the importer identifier against its account-file receipt."
        )
        _render(
            folder / f"LP-26-063-{direction}-review-supplement.pdf",
            f"LP-26-063 / {direction.upper()}-02 / Rev A", label,
            [("Shipment scope and reviewer disposition", (
                "Commodity code: 841370",
                _control([
                    ("Order", "LP-26-063 / HL-F160D diesel pump assembly, one unit"),
                    ("Delivery term", "CPT Le Havre terminal"),
                    ("Responsible party", partner),
                    ("Scope", "Quotation-stage review for the described shipment"),
                ]),
                details,
                "The review documents the responsible party and classification reviewed for the quotation. "
                "The actual commercial invoice, carrier release and filed declaration are retained at dispatch.",
                "Reviewed for the above scope by the assigned trade reviewer.",
            ))],
        )


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=FOLDER)
    build(parser.parse_args().output)
