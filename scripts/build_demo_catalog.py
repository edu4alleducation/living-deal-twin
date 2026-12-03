"""Generate the synthetic supplier, buyer, and procurement PDF packs.

All names, addresses, serials, measurements, and document numbers in this file
are fictional. The documents are detailed enough to exercise PDF extraction and
evidence-review flows without masquerading as certification.
"""

from __future__ import annotations

import json
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import XPreformatted

from demo_pdf import BODY_FONT, make_pdf, table
from demo_portfolio_data import PROJECTS
from demo_technical_manuals import (
    controller_manual_pages as _controller_manual_pages,
)
from demo_technical_manuals import (
    dt96_manual_pages,
    general_arrangement,
    hlf160_manual_pages,
)
from demo_test_records import enrich_report

ROOT = Path(__file__).resolve().parents[1] / "output" / "pdf" / "catalog-demo"
CATALOG = ROOT / "Company library"
PORTFOLIO = ROOT / "Portfolio documents"
REHEARSAL = ROOT / "Feishu uploads"

SUPPLIER_LEGAL = "Hualan Pump Systems Ltd."
SUPPLIER_ADDRESS = "7 Yonggang Works Road, Ningbo, China"
SUPPLIER_HEADER = "HUALAN PUMP SYSTEMS"
CONTROLLED_FOOTER = "Controlled copy  /  Refer to the document number and revision"
BUYER_CONTACTS = {
    "MW-26041": (
        "Ivo van Rijnveld",
        "18 Kadeweg, Rotterdam, Netherlands",
        "maaskade.example",
    ),
    "NK-26118": ("Maja Fjordsvik", "12 Kuldeveien, Bergen, Norway", "nordvik.example"),
    "TC-26-087": (
        "Elaine Tan Su Lin",
        "26 Pioneer Sector Walk, Singapore",
        "tembusu.example",
    ),
    "RA-26-204": (
        "Klara Steinbach",
        "42 Hafenring, Duisburg, Germany",
        "rheinkai.example",
    ),
    "LP-26-063": (
        "Lucie Delmare",
        "42 Hafenring, Duisburg, Germany",
        "rheinkai.example",
    ),
}
PROJECT_HANDOFF = {
    "MW-26041": "Review per-pump flow and confirm the three-duty / one-standby arrangement.",
    "NK-26118": "Reconcile the two flow reports against the dressed-impeller configuration.",
    "TC-26-087": "Confirm the first three-panel installation window and the manual submittal.",
    "RA-26-204": "Confirm the onsite witness time for the main pump package.",
    "LP-26-063": "Prepare the diesel inspection record and freight handoff.",
}


def _control_rows(
    document,
    revision,
    issued,
    status,
    *,
    issuer=SUPPLIER_LEGAL,
    address=SUPPLIER_ADDRESS,
    domain="hualan.example",
):
    return table(
        ("Field", "Recorded value"),
        (
            ("Document number", document),
            ("Revision / issue date", f"{revision} / {issued}"),
            ("Document status", status),
            ("Legal issuer", issuer),
            ("Correspondence address", address),
            ("Account domain", domain),
        ),
        widths=(1.1, 2.3),
    )


def _kv_rows(rows):
    """Use labelled rows so the evidence parser can cite exact values."""

    return table(("Specification", "Declared value"), rows, widths=(1.2, 2.2))


def _trace_rows(rows):
    return table(("Trace field", "Recorded value"), rows, widths=(1.25, 2.15))


def _make_and_return(path, code, title, pages, **kwargs):
    make_pdf(path, code, title, pages, **kwargs)
    return path


def _hlf160_datasheet():
    return [
        (
            "Product identity and duty envelope",
            (
                _control_rows(
                    "HPS-DS-160",
                    "Rev C",
                    "2026-10-12",
                    "Current catalogue selection sheet",
                ),
                "Model HL-F160 is an electric vertical turbine fire-pump assembly for dedicated fire-water supply. This sheet describes catalogue selection data; serial-specific factory reports remain the source for measured performance.",
                _kv_rows(
                    (
                        (
                            "Rated flow:",
                            "250 gpm at 100 psi net pressure (nominal selection reference)",
                        ),
                        ("Rated head:", "100 psi net pressure (selection point)"),
                        (
                            "Rated power:",
                            "22 kW electric driver (selection value; confirm on order acknowledgement)",
                        ),
                        (
                            "Voltage:",
                            "400 V / 50 Hz, three-phase (ordered supply to be confirmed)",
                        ),
                        (
                            "Material:",
                            "Cast-iron bowl and casing; stainless-steel shaft (catalogue construction)",
                        ),
                    )
                ),
            ),
        ),
        (
            "Hydraulic selection and assembly schematic",
            (
                general_arrangement("HL-F160", vertical=True),
                "The published selection point is a sizing reference, not a blanket guarantee for an installed unit. Confirm suction conditions, bowl stages, driver rating, controller enclosure, and ordered test points before release.",
                table(
                    (
                        "Selection item",
                        "Current catalogue entry",
                        "Order-stage confirmation",
                    ),
                    (
                        (
                            "Pump arrangement",
                            "Vertical turbine, multi-stage bowl",
                            "Foundation and suction conditions",
                        ),
                        (
                            "Driver",
                            "Electric motor, 400 V / 50 Hz reference",
                            "Nameplate and controller match",
                        ),
                        (
                            "Discharge",
                            "Top discharge head with flanged outlet",
                            "Flange standard and orientation",
                        ),
                        (
                            "Performance evidence",
                            "Serial-specific report required",
                            "Witness point and instrument set",
                        ),
                    ),
                    widths=(1.1, 1.6, 1.25),
                ),
            ),
        ),
        (
            "Dimensions and connection schedule",
            (
                table(
                    ("Dimension / interface", "Reference value", "Field confirmation"),
                    (
                        (
                            "Discharge flange",
                            "DN150 / PN16 reference",
                            "Match approved piping drawing",
                        ),
                        (
                            "Foundation opening",
                            "Refer to issued outline drawing",
                            "Survey before lift",
                        ),
                        (
                            "Pump bowl outside diameter",
                            "310 mm reference",
                            "Measure crate and access route",
                        ),
                        (
                            "Shaft line",
                            "Vertical, keyed coupling",
                            "Check alignment and guards",
                        ),
                        (
                            "Service clearance",
                            "Top lift plus motor removal path",
                            "Reserve lifting beam zone",
                        ),
                    ),
                    widths=(1.35, 1.45, 1.15),
                ),
                "Dimension values in this sheet are reference values for planning. The approved project outline drawing and the serial nameplate govern installation.",
                "Connections: suction bowl below the foundation, discharge above the head, electrical termination at the ordered controller. Do not infer the 110 psi electric duty point from this catalogue sheet; the corresponding serial report is intentionally absent here.",
            ),
        ),
        (
            "Order handoff and evidence boundary",
            (
                table(
                    ("Handoff check", "Required record", "Status"),
                    (
                        (
                            "Configuration",
                            "Model, driver, controller and enclosure",
                            "Confirm before order release",
                        ),
                        (
                            "Hydraulic duty",
                            "Flow / pressure point and liquid conditions",
                            "Buyer to nominate",
                        ),
                        (
                            "Factory test",
                            "Serial report with calibrated instruments",
                            "Issue with supplied unit",
                        ),
                        (
                            "Shipping pack",
                            "Packing list, crate mark and outline drawing",
                            "Photograph before dispatch",
                        ),
                        (
                            "Commissioning",
                            "Installation and witnessed run sheets",
                            "Complete at site",
                        ),
                    ),
                    widths=(1.15, 1.8, 1.0),
                ),
                "The HPS-FAT-E100 report records reference serial E160-100. It is not evidence that every supplied HL-F160 unit meets a project requirement at another pressure.",
            ),
        ),
    ]


def _hlf160_manual():
    return hlf160_manual_pages()


def _hlf160_factory_report():
    return [
        (
            "Report identity and test boundary",
            (
                _control_rows(
                    "HPS-FAT-E100",
                    "Rev C",
                    "2026-11-12",
                    "Factory reference test record",
                ),
                _trace_rows(
                    (
                        ("Model / serial", "HL-F160 / E160-100"),
                        ("Test bench", "A1"),
                        (
                            "Test fluid",
                            "Clean water at 20 C; internal bench record E100-LOG-261112",
                        ),
                        (
                            "Driver / controller",
                            "Electric complete assembly used for serial E160-100",
                        ),
                        (
                            "Evidence class",
                            "Manufacturer reference test; not a supplied project unit",
                        ),
                    )
                ),
                "This report records a reference serial and is provided for traceability. It must not be substituted for the report of a supplied unit with a different serial or configuration.",
            ),
        ),
        (
            "Measured performance readings",
            (
                table(
                    ("Point", "Net pressure", "Measured flow", "Instrument trace"),
                    (
                        ("E100-01", "85 psi", "267 gpm", "FM-20 / PT-07"),
                        ("E100-02", "100 psi", "258 gpm", "FM-20 / PT-07"),
                    ),
                    widths=(0.8, 1.0, 1.1, 1.0),
                ),
                table(
                    ("Test condition", "Recorded value"),
                    (
                        ("Test fluid", "Clean water at 20 C"),
                        ("Driver speed", "1475 rpm, recorded at the reference test"),
                        ("Controller frequency", "50 Hz reference"),
                        (
                            "Flow calibration",
                            "FM-20 / CAL-FM20-260715 / valid to 2027-07-15",
                        ),
                        (
                            "Pressure calibration",
                            "PT-07 / CAL-PT07-260715 / valid to 2027-07-15",
                        ),
                        (
                            "Configuration",
                            "E160-100 reference serial / electric assembly",
                        ),
                    ),
                    widths=(1.35, 2.05),
                ),
                "HL-F160 measured water flow 267 gpm at 85 psi net pressure.",
                "HL-F160 measured water flow 258 gpm at 100 psi net pressure.",
                "The two readings were recorded on the same reference serial with the same driver and controller. No 110 psi observation is included in this report.",
            ),
        ),
        (
            "Instrument, review, and witness record",
            (
                table(
                    ("Instrument / role", "Identifier", "Calibration / record"),
                    (
                        (
                            "Flow meter",
                            "FM-20",
                            "Calibration interval checked in bench register",
                        ),
                        (
                            "Pressure transmitter",
                            "PT-07",
                            "Calibration interval checked in bench register",
                        ),
                        ("Bench operator", "Q07", "Quality team operator"),
                        (
                            "Quality reviewer",
                            "Mei Zhou / MZ",
                            "2026-11-12; internal QA review",
                        ),
                        (
                            "Buyer witness",
                            "Not applicable",
                            "Internal reference test; not an order witness",
                        ),
                    ),
                    widths=(1.25, 1.0, 1.65),
                ),
                "Review note:",
                "The 100 psi point was co-signed in the bench log. This release covers only the operating points listed above and the E160-100 reference configuration.",
                "Status: reference record retained. Supplied-unit acceptance remains open until the matching serial report and requested duty point are available.",
            ),
        ),
    ]


def _hlf160d_datasheet():
    return [
        (
            "Product identity and package scope",
            (
                _control_rows(
                    "HPS-DS-160D",
                    "Rev B",
                    "2026-09-23",
                    "Current catalogue selection sheet",
                ),
                "Model HL-F160D is a diesel-driven vertical turbine fire-pump package for sites requiring an independent motive supply. The package includes a diesel driver, controller interface, base, bowl assembly, and discharge head.",
                _kv_rows(
                    (
                        (
                            "Rated flow:",
                            "265 gpm at 110 psi net pressure (nominal selection reference)",
                        ),
                        ("Rated head:", "110 psi net pressure (selection point)"),
                        (
                            "Rated power:",
                            "30 kW diesel driver (selection value; confirm engine plate)",
                        ),
                        (
                            "Voltage:",
                            "24 V DC starting and controller circuit reference",
                        ),
                        (
                            "Material:",
                            "Cast-iron bowl and casing; stainless-steel shaft (catalogue construction)",
                        ),
                    )
                ),
            ),
        ),
        (
            "Driver and control interfaces",
            (
                general_arrangement("HL-F160D", vertical=True),
                table(
                    ("Package item", "Reference configuration", "Verify at order"),
                    (
                        (
                            "Engine",
                            "Diesel driver with radiator and exhaust connection",
                            "Engine serial / fuel",
                        ),
                        (
                            "Starting",
                            "24 V battery and charger reference",
                            "Battery and charger rating",
                        ),
                        (
                            "Controller",
                            "Diesel controller interface",
                            "Alarm and remote contacts",
                        ),
                        (
                            "Pump",
                            "Vertical turbine bowl and discharge head",
                            "Bowl stages / foundation",
                        ),
                    ),
                    widths=(1.05, 1.75, 1.05),
                ),
                "The HPS-FAT-D62 report is a manufacturer reference test for reference serial D160-062. A supplied unit requires its own engine serial and release record.",
            ),
        ),
        (
            "Dimensions, fuel, and exhaust planning",
            (
                table(
                    ("Interface", "Planning reference", "Site action"),
                    (
                        (
                            "Discharge",
                            "DN150 / PN16 reference",
                            "Confirm piping standard",
                        ),
                        (
                            "Fuel service",
                            "Dedicated tank and filtered supply",
                            "Size tank for required run duration",
                        ),
                        (
                            "Exhaust",
                            "Engine outlet with flexible section",
                            "Route and support per approved drawing",
                        ),
                        (
                            "Ventilation",
                            "Combustion and radiator airflow",
                            "Check room heat rejection",
                        ),
                        (
                            "Service clearance",
                            "Battery, filters and belt access",
                            "Reserve maintenance zone",
                        ),
                    ),
                    widths=(1.1, 1.55, 1.2),
                ),
                "Reference dimensions are not a substitute for the released outline drawing. Keep all fuel and exhaust work within the site safety plan.",
            ),
        ),
        (
            "Order and evidence handoff",
            (
                table(
                    ("Handoff item", "Required record", "State"),
                    (
                        (
                            "Engine identity",
                            "Engine serial, controller serial, battery date",
                            "Record on release",
                        ),
                        (
                            "Performance",
                            "Serial-specific test with instrument IDs",
                            "Issue with unit",
                        ),
                        (
                            "Run test",
                            "Start duration, alarms, pressure and flow",
                            "Witness at commissioning",
                        ),
                        (
                            "Shipment",
                            "Fuel drain, exhaust protection, crate mark",
                            "Photograph before dispatch",
                        ),
                    ),
                    widths=(1.1, 1.8, 0.95),
                ),
                "Do not infer the diesel reference result from the electric HL-F160 reports. Keep the model suffix, engine configuration, and serial number visible in every release record.",
            ),
        ),
    ]


def _hlf160d_test():
    return [
        (
            "Test record and traceability",
            (
                _control_rows(
                    "HPS-FAT-D62",
                    "Rev A",
                    "2026-10-05",
                    "Factory reference test record",
                ),
                _trace_rows(
                    (
                        ("Model / serial", "HL-F160D / D160-062"),
                        ("Bench", "B3"),
                        ("Test fluid", "Filtered water"),
                        ("Operator", "Quality team operator Q07"),
                        (
                            "Evidence class",
                            "Manufacturer reference test; not a supplied project unit",
                        ),
                    )
                ),
                "The recorded reading belongs to the diesel assembly and driver configuration identified above. Do not reuse it as a supplied-unit acceptance record without serial matching.",
            ),
        ),
        (
            "Witnessed performance point",
            (
                table(
                    ("Point", "Net pressure", "Measured flow", "Record"),
                    (("D62-01", "110 psi", "271 gpm", "FM-24 / PT-11"),),
                    widths=(0.9, 1.1, 1.1, 1.0),
                ),
                table(
                    ("Test condition", "Recorded value"),
                    (
                        ("Test fluid", "Filtered water"),
                        ("Engine speed", "1800 rpm, recorded at the reference test"),
                        (
                            "Flow calibration",
                            "FM-24 / CAL-FM24-260715 / valid to 2027-07-15",
                        ),
                        (
                            "Pressure calibration",
                            "PT-11 / CAL-PT11-260715 / valid to 2027-07-15",
                        ),
                        (
                            "Configuration",
                            "D160-062 reference serial / diesel assembly",
                        ),
                    ),
                    widths=(1.35, 2.05),
                ),
                "HL-F160D measured water flow 271 gpm at 110 psi net pressure.",
                "Repeatability check completed. Pressure transcription was checked against the bench register.",
                "The test point is evidence for reference serial D160-062 only; the supplied unit still requires an engine serial, run duration, alarm check, and release signature.",
            ),
        ),
        (
            "Review, calibration, and release fields",
            (
                table(
                    ("Record", "Entry"),
                    (
                        ("Flow instrument", "FM-24 / calibration register reference"),
                        (
                            "Pressure instrument",
                            "PT-11 / calibration register reference",
                        ),
                        (
                            "Engine run duration",
                            "Reference run 2026-10-05, 09:15-09:45; elapsed 30 minutes; log D62-RUN-261005",
                        ),
                        (
                            "Quality review",
                            "Mei Zhou / MZ / 2026-10-05; internal QA approval",
                        ),
                        (
                            "Buyer witness",
                            "Not an order witness; internal reference record only",
                        ),
                        ("Open actions", "Match supplied serial before shipment"),
                    ),
                    widths=(1.55, 1.85),
                ),
                "Review note:",
                "The report applies to serial D160-062 and its installed driver configuration. A project requirement is not closed until the supplied unit record is reviewed against the requested operating point.",
            ),
        ),
    ]


def _dt96_test():
    return [
        (
            "Scope, serial, and instruments",
            (
                _control_rows(
                    "HPS-FAT-DT96-077",
                    "Rev B",
                    "2026-11-09",
                    "Factory reference acceptance test",
                ),
                _trace_rows(
                    (
                        ("Model / serial", "DT-96 / DT96-077"),
                        (
                            "Assembly",
                            "Horizontal close-coupled industrial centrifugal pump",
                        ),
                        ("Bench", "A2"),
                        ("Test fluid", "Clean water at 20 C"),
                        (
                            "Instrument set",
                            "Flow meter FM-22; pressure instrument PT-08",
                        ),
                        (
                            "Evidence class",
                            "Manufacturer reference test; supplied units must be matched by serial",
                        ),
                    )
                ),
                "The initial sweep and the specified acceptance point are recorded separately. Keep the impeller configuration and serial visible when comparing this reference report with a supplied unit.",
            ),
        ),
        (
            "Recorded performance readings",
            (
                table(
                    ("Reading", "Head", "Measured water flow", "Interpretation"),
                    (
                        ("Sweep A", "24 m head", "119 m3/h", "Lower-head sweep"),
                        (
                            "Acceptance point",
                            "30 m head",
                            "107 m3/h",
                            "Specified reference point",
                        ),
                    ),
                    widths=(1.0, 1.0, 1.25, 1.15),
                ),
                table(
                    ("Test condition", "Recorded value"),
                    (
                        ("Liquid", "Clean water at 20 C"),
                        ("Bench speed", "2950 rpm, recorded at the reference test"),
                        (
                            "Flow instrument",
                            "FM-22 / CAL-FM22-260715 / valid to 2027-07-15",
                        ),
                        (
                            "Pressure instrument",
                            "PT-08 / CAL-PT08-260715 / valid to 2027-07-15",
                        ),
                        ("Configuration", "DT96-077 reference assembly"),
                    ),
                    widths=(1.35, 2.05),
                ),
                "DT-96 measured water flow 119 m3/h at 24 m head.",
                "DT-96 measured water flow 107 m3/h at 30 m head.",
                "The 30 m reading is the retained acceptance point for reference serial DT96-077. The lower-head sweep is not interchangeable with the acceptance point.",
            ),
        ),
        (
            "Review and witness fields",
            (
                table(
                    ("Role / record", "Entry"),
                    (
                        ("Bench operator", "Q11 / quality team"),
                        ("Flow meter", "FM-22 / CAL-FM22-260715 / valid to 2027-07-15"),
                        (
                            "Pressure instrument",
                            "PT-08 / CAL-PT08-260715 / valid to 2027-07-15",
                        ),
                        (
                            "Impeller configuration",
                            "202 mm reference impeller, 2950 rpm; log DT96-LOG-261109",
                        ),
                        ("Quality reviewer", "Mei Zhou / MZ / 2026-11-09"),
                        (
                            "Buyer witness",
                            "Not an order witness; internal reference record only",
                        ),
                    ),
                    widths=(1.55, 1.85),
                ),
                "Release boundary:",
                "This report is for serial DT96-077. A supplied Bergen unit with a dressed impeller must be reviewed with its own serial, impeller diameter, and witness sheet.",
            ),
        ),
    ]


def _dt96_manual():
    return dt96_manual_pages()


def _p100_datasheet(revision: str):
    current = revision.lower() == "d"
    flow = "100 m3/h at 30 m head" if current else "105 m3/h at 30 m head"
    status = "Current nominal selection" if current else "Superseded nominal selection"
    issued = "2026-10-28" if current else "2025-12-10"
    return [
        (
            "Configuration identity and selection status",
            (
                _control_rows("HPS-DS-P100", f"Rev {revision}", issued, status),
                (
                    "Model P100 horizontal clean-water pump. Current nominal selection: 100 m3/h at 30 m head."
                    if current
                    else "Model P100 horizontal clean-water pump. Previous nominal selection: 105 m3/h at 30 m head."
                ),
                f"Revision {revision} records a published selection value; it is not a measured acceptance result.",
                _kv_rows(
                    (
                        ("Rated flow:", f"{flow} (nominal selection only)"),
                        ("Rated head:", "30 m head (selection point)"),
                        (
                            "Rated power:",
                            "15 kW motor reference; confirm driver on order",
                        ),
                        ("Voltage:", "400 V / 50 Hz, three-phase reference"),
                        (
                            "Material:",
                            "Cast-iron casing; stainless-steel shaft (selection construction)",
                        ),
                    )
                ),
            ),
        ),
        (
            "Configuration and interface schedule",
            (
                general_arrangement("P100"),
                table(
                    ("Configuration field", "Recorded value", "Confirm before release"),
                    (
                        (
                            "Liquid",
                            "Clean water; temperature and solids to be declared",
                            "Buyer data sheet",
                        ),
                        ("Driver", "Electric motor reference", "Nameplate / coupling"),
                        (
                            "Nozzles",
                            "Flanged suction and discharge reference",
                            "Piping drawing",
                        ),
                        (
                            "Duty schedule",
                            "Revision-specific nominal point",
                            "Per-pump versus bank duty",
                        ),
                    ),
                    widths=(1.2, 1.7, 1.0),
                ),
                "Use the equipment serial plate and order acknowledgement to determine the installed configuration. Do not merge Revision C and Revision D values.",
                table(
                    (
                        "Edition",
                        "Issue date",
                        "Controlled selection entry",
                        "Disposition",
                    ),
                    (
                        (
                            "C",
                            "2025-12-10",
                            "105 m3/h at 30 m head; nominal",
                            "Retain for quotations citing C",
                        ),
                        (
                            "D",
                            "2026-10-28",
                            "100 m3/h at 30 m head; nominal",
                            "Current selection issue",
                        ),
                    ),
                    widths=(0.45, 0.9, 1.9, 1.5),
                ),
                "Revision note: the published nominal flow entry changed in issue D. The revision record does not describe a retest, prove an impeller change or amend a previously accepted order. Reconfirm any quotation that cites an older issue before substituting the current sheet.",
            ),
        ),
        (
            "Selection notes and document handoff",
            (
                table(
                    ("Review question", "Required answer"),
                    (
                        (
                            "Flow basis",
                            "Confirm whether the listed flow is per pump or for the operating bank",
                        ),
                        (
                            "Evidence",
                            "Request a serial-specific factory report for any measured claim",
                        ),
                        (
                            "Installation",
                            "Confirm foundation, nozzle orientation, alignment and liquid conditions",
                        ),
                        (
                            "Revision",
                            "Retain superseded Revision C for older orders; use Revision D for current selection",
                        ),
                    ),
                    widths=(1.2, 2.2),
                ),
                "The current Revision D figure remains a nominal selection only. The superseded Revision C figure is retained for support of older orders and must not silently replace the current configuration.",
            ),
        ),
    ]


def _j25_sizing():
    return [
        (
            "Pressure-maintenance duty and identity",
            (
                _control_rows(
                    "HPS-SG-J25", "Rev A", "2026-08-04", "Sizing and selection guide"
                ),
                "Model HL-J25 is a vertical multistage jockey pump for routine pressure maintenance in a fire-water system. Its sizing is driven by leakage, static pressure, allowable starts, and the selected fire-pump set point.",
                _kv_rows(
                    (
                        (
                            "Rated flow:",
                            "2.5 m3/h nominal sizing reference; confirm system leakage",
                        ),
                        ("Rated head:", "85 m head sizing reference"),
                        ("Rated power:", "2.2 kW motor reference"),
                        ("Voltage:", "400 V / 50 Hz, three-phase reference"),
                        (
                            "Material:",
                            "Stainless-steel staged hydraulic section; confirm ordered trim",
                        ),
                    )
                ),
            ),
        ),
        (
            "Sizing inputs and control sequence",
            (
                table(
                    ("Input", "Record", "Why it matters"),
                    (
                        (
                            "Static pressure",
                            "________________",
                            "Sets normal pressure window",
                        ),
                        (
                            "Expected leakage",
                            "________________",
                            "Sets minimum maintenance flow",
                        ),
                        (
                            "Start / stop set points",
                            "________________",
                            "Avoids nuisance cycling",
                        ),
                        (
                            "Main-pump response",
                            "________________",
                            "Coordinates pressure thresholds",
                        ),
                        (
                            "Allowable starts",
                            "________________",
                            "Protects motor and seals",
                        ),
                    ),
                    widths=(1.25, 1.2, 1.35),
                ),
                "Confirm the selected duty with engineering before release. The sizing guide does not establish fire-system compliance or a measured site result.",
                "Selection procedure: establish the normal static pressure at the sensing location and measure or estimate the closed-system leakage. Select a maintenance pump that replaces that leakage within the allowed run time without masking a sustained fire-water demand. Check the chosen point on the offered pump curve and review the pressure differential with the main-pump controller designer.",
                "A capacity copied from the main fire-pump rating is not a leakage calculation. Review tank volume, pressure-vessel drawdown, pipework leakage and allowable motor starts together; a very small pressure band can cause repeated short starts even when the nominal pump duty appears adequate.",
                table(
                    ("Selection check", "Calculation / required confirmation"),
                    (
                        (
                            "Reference hydraulic power",
                            "At 2.5 m3/h and 85 m: 1000 x 9.81 x (2.5/3600) x 85 = 579 W, approximately 0.58 kW.",
                        ),
                        (
                            "Motor sizing",
                            "The 2.2 kW reference motor allows for losses and the required operating envelope. Confirm absorbed power across the selected curve; hydraulic power alone does not size the motor.",
                        ),
                        (
                            "Pressure hierarchy",
                            "Record the jockey start/stop settings and main-pump start threshold on the approved setting schedule. Project values are not assigned by this guide.",
                        ),
                        (
                            "Cycling",
                            "Record run duration and starts during the closed-system observation. Investigate leakage or control deadband before changing pump size.",
                        ),
                    ),
                    widths=(1.1, 2.5),
                ),
            ),
        ),
        (
            "Order and commissioning handoff",
            (
                table(
                    ("Handoff record", "Required entry"),
                    (
                        ("Motor supply", "Voltage, frequency, protection and starter"),
                        (
                            "Controller interface",
                            "Pressure transmitter, alarm and remote status",
                        ),
                        ("Field pressure", "Set points and calibrated instrument"),
                        (
                            "Commissioning",
                            "Start/stop sequence and leakage observation",
                        ),
                    ),
                    widths=(1.45, 1.95),
                ),
                "Retain the pressure set-point schedule with the order acknowledgement and the site commissioning record.",
                table(
                    ("Observed condition", "Review before adjustment"),
                    (
                        (
                            "Frequent short starts",
                            "Check leakage, check-valve tightness, sensing-pipe blockage, trapped air and effective pressure band.",
                        ),
                        (
                            "Pump runs continuously",
                            "Compare measured leakage with the selected duty; inspect bypasses and open drains. Do not raise the stop setting to hide insufficient flow.",
                        ),
                        (
                            "Pressure rises with no demand",
                            "Check sensing location, gauge zero and stop command. Isolate safely if the approved pressure envelope is exceeded.",
                        ),
                        (
                            "Main pump starts during a maintenance test",
                            "Record both pressure traces and controller events. Reconcile the control hierarchy with the fire-system designer.",
                        ),
                    ),
                    widths=(1.3, 2.4),
                ),
            ),
        ),
    ]


def _c90_compatibility():
    return [
        (
            "Controller identity and compatibility scope",
            (
                _control_rows(
                    "HPS-CM-C90", "Rev C", "2026-09-17", "Compatibility matrix"
                ),
                "Model HL-C90 is an electric fire-pump controller. This matrix records interfaces to be checked at order stage; it is not a wiring approval or a certification.",
                _kv_rows(
                    (
                        (
                            "Rated power:",
                            "Controller sized to connected motor; verify motor schedule",
                        ),
                        ("Voltage:", "400 V / 50 Hz reference; ordered supply governs"),
                        (
                            "Material:",
                            "Powder-coated steel enclosure; enclosure rating to be ordered",
                        ),
                    )
                ),
            ),
        ),
        (
            "Supported combinations",
            (
                table(
                    ("Pump model", "Driver interface", "Compatibility status"),
                    (
                        (
                            "HL-F160",
                            "Electric motor interface",
                            "Compatible subject to supply, motor and enclosure verification",
                        ),
                        (
                            "HL-F160D",
                            "Diesel engine interface",
                            "Separate diesel controller required",
                        ),
                        (
                            "HL-J25",
                            "Jockey pump starter interface",
                            "Review starter and pressure-control schedule",
                        ),
                        (
                            "DT-96 / P100",
                            "Industrial motor control",
                            "Use the ordered industrial panel scope, not this fire-pump matrix",
                        ),
                    ),
                    widths=(1.15, 1.45, 1.8),
                ),
                "Record motor data, project supply, enclosure, remote status points, alarm contacts, and installer contact on the interface worksheet.",
            ),
        ),
        (
            "Terminal and alarm worksheet",
            (
                table(
                    ("Interface", "Field value", "Review status"),
                    (
                        ("Incoming supply", "________________", "Open"),
                        ("Motor data", "________________", "Open"),
                        (
                            "Common alarm",
                            "Volt-free output / terminal schedule",
                            "Confirm",
                        ),
                        ("Remote start / stop", "________________", "Confirm"),
                        (
                            "Fire-system interlock",
                            "________________",
                            "Approved drawing",
                        ),
                    ),
                    widths=(1.25, 1.55, 1.05),
                ),
                "Terminal pair TB4.01 and TB4.02 provides a volt-free common alarm output; record the continuity check on the site handover form.",
                "Do not energize the panel until phase sequence, insulation, protective devices, and approved terminal schedule have been checked by a qualified electrician.",
            ),
        ),
        (
            "Commissioning handoff",
            (
                table(
                    ("Release check", "Required record"),
                    (
                        (
                            "Configuration",
                            "Controller serial matched to pump and motor serial",
                        ),
                        (
                            "Functional test",
                            "Start, stop, alarm and remote status recorded",
                        ),
                        (
                            "Document pack",
                            "Wiring schedule, manual, factory report and spare parts",
                        ),
                        (
                            "Change control",
                            "Reopen compatibility review if driver or supply changes",
                        ),
                    ),
                    widths=(1.3, 2.1),
                ),
                "The English operating manual for HL-C90 is issued separately for the buyer's request. Keep this matrix with the project-specific wiring schedule.",
            ),
        ),
    ]


def _c90_manual():
    return _controller_manual_pages()


def controller_manual_pages():
    """Return the shared HL-C90 manual pages for replay and catalogue builds."""

    return _c90_manual()


def hlf160_conformity_files(output: Path):
    """Build the controlled manufacturer records included in the demo catalogue."""
    source = Path(__file__).resolve().parents[1] / "backend/app/data/compliance-baseline.json"
    baseline = json.loads(source.read_text())
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    style = ParagraphStyle("ControlledRecord", fontName=BODY_FONT, fontSize=9, leading=12)
    for edition, title, records in (
        ("framework", "机械产品符合性", (
            ("HPS-CE-160-31", "EU machinery conformity and transition register", (
                "Scope covers the 400 V, 50 Hz electric vertical turbine assembly with its factory control panel.",
                "The placing-on-market date determines whether the EC declaration or subsequent EU declaration applies.",
                "Release control records the governing instrument on the serial-specific handover sheet.",
            )),
            ("HPS-TCF-160-12", "Technical file and risk assessment", (
                "Hazard assessment covers rotating couplings, electrical isolation, stored hydraulic energy, and lifting.",
                "Guard verification uses the factory assembly drawing. Restart inhibition is verified under the control test.",
                "The build dossier retains drawing revisions, electrical diagrams, and the inspection references.",
            )),
            ("HPS-MK-160-07", "CE marking control", (
                "The nameplate identifies the manufacturer, equipment model, year, and serial number.",
                "Document control releases the CE marking only against the applicable signed declaration.",
            )),
        )),
        ("directive", "现行机械指令及声明", (
            ("HPS-EC-160-09", "EC Declaration of Conformity", (
                "Manufacturer capacity: manufacturer of the complete electric pump assembly within the defined scope.",
                "Legislation: 2006/42/EC. Technical file contact: Hualan product engineering, Ningbo.",
                "Scope excludes independent wireless equipment supplied separately.",
            )),
            ("HPS-TCF-160-11", "Technical file", (
                "Controlled drawings identify the discharge head, coupling guard, base, motor, and controller.",
                "Design verification records cover pressure containment, protective bonding, and isolation.",
            )),
            ("HPS-OM-160-B", "Operating instructions", (
                "The instruction record covers lifting, alignment, electrical isolation, priming, inspection, and service.",
                "Issue B applies to the electric assembly and is released in English.",
            )),
        )),
    ):
        rule = next(rule for rule in baseline["entries"]["DE:machinery"] if rule["title"] == title)
        pages = []
        for document_type, (reference, heading, body) in zip(rule["documents"], records, strict=True):
            fields = (
                "Model: HL-F160", "Market: EU",
                f'Requirement: <font name="STSong-Light">{escape(title)}</font>',
                f'Rule source: {escape(rule["source"][1])}',
                "Valid until: 2027-12-31", "Internal review copy. Not for filing.",
                f'Document type: <font name="STSong-Light">{escape(document_type)}</font>',
                f"Issuer: {SUPPLIER_LEGAL}", f"Record number: {reference}", "Status: Issued",
            )
            pages.append((heading, (*body, XPreformatted("\n".join(fields), style))))
        yield _make_and_return(
            output / f"HL-F160-product-conformity-{edition}-rev-a.pdf",
            f"HPS-CF-160-{edition.upper()} / Rev A / 2026-12-03",
            "Manufacturer conformity file", pages, organization=SUPPLIER_HEADER,
            footer=CONTROLLED_FOOTER, style="verification", page_breaks=True,
        )


def library():
    """Yield ``(sku, document_key, path)`` for every catalog document."""

    for path in hlf160_conformity_files(CATALOG):
        yield "HL-F160", path.stem.removeprefix("HL-F160-").rsplit("-rev-", 1)[0], path

    entries = (
        (
            "HL-F160",
            "electric-datasheet",
            "HPS-DS-160 / Rev C / 2026-10-12",
            "Electric vertical turbine fire pump",
            _hlf160_datasheet(),
        ),
        (
            "HL-F160",
            "electric-manual",
            "HPS-OM-160 / Rev B / 2026-08-18",
            "Installation and handover manual",
            _hlf160_manual(),
        ),
        (
            "HL-F160",
            "electric-factory-report-e100",
            "HPS-FAT-E100 / Rev C / 2026-11-12",
            "Electric pump factory test report",
            _hlf160_factory_report(),
        ),
        (
            "HL-F160D",
            "diesel-datasheet",
            "HPS-DS-160D / Rev B / 2026-09-23",
            "Diesel vertical turbine fire pump",
            _hlf160d_datasheet(),
        ),
        (
            "HL-F160D",
            "diesel-test",
            "HPS-FAT-D62 / Rev A / 2026-10-05",
            "Factory performance test report",
            _hlf160d_test(),
        ),
        (
            "DT-96",
            "test",
            "HPS-FAT-DT96-077 / Rev B / 2026-11-09",
            "Factory acceptance test report",
            _dt96_test(),
        ),
        (
            "DT-96",
            "english-manual",
            "HPS-OM-DT96 / Rev C / 2026-11-11",
            "Installation and operation manual",
            _dt96_manual(),
        ),
        (
            "P100",
            "configuration",
            "HPS-DS-P100 / Rev D / 2026-10-28",
            "P100 configuration and selection sheet",
            _p100_datasheet("D"),
        ),
        (
            "P100",
            "configuration",
            "HPS-DS-P100 / Rev C / 2025-12-10",
            "P100 configuration and selection sheet",
            _p100_datasheet("C"),
        ),
        (
            "HL-J25",
            "sizing",
            "HPS-SG-J25 / Rev A / 2026-08-04",
            "Jockey pump sizing and selection",
            _j25_sizing(),
        ),
        (
            "HL-C90",
            "compatibility",
            "HPS-CM-C90 / Rev C / 2026-09-17",
            "Electric fire pump controller matrix",
            _c90_compatibility(),
        ),
        (
            "HL-C90",
            "english-manual",
            "HPS-C90-M-EN / Rev A / 2026-11-18",
            "HL-C90 English operating manual",
            _c90_manual(),
        ),
    )
    for sku, key, code, title, pages in entries:
        revision = code.split(" / ")[1].removeprefix("Rev ").lower()
        report_key = {
            "electric-factory-report-e100": "E100",
            "diesel-test": "D62",
            "test": "DT96",
        }.get(key)
        if report_key:
            pages = enrich_report(pages, report_key)
        # Manuals, selection sheets, and compatibility records read as continuous
        # forms. Keep measured reports explicitly paged so the known acceptance
        # readings remain on page 2.
        natural = key not in {"test", "electric-factory-report-e100", "diesel-test"}
        yield (
            sku,
            key,
            _make_and_return(
                CATALOG / f"{sku}-{key}-rev-{revision}.pdf",
                code,
                title,
                pages,
                organization=SUPPLIER_HEADER,
                footer=CONTROLLED_FOOTER,
                style="inspection" if report_key else "supplier",
                page_breaks=not natural,
            ),
        )


def _rehearsal_rfq_pages(
    reference, buyer, destination, items, requirement, clarifications
):
    line_sentences = tuple(
        f"Line {line} | {model} | Quantity: {quantity} | {description}"
        for line, model, quantity, description in items
    )
    return [
        (
            "Purchase request and item schedule",
            (
                table(
                    ("Line", "Model", "Quantity", "Description"),
                    items,
                    widths=(0.45, 0.85, 0.75, 1.35),
                ),
                *line_sentences,
                f"Buyer: {buyer}. Destination: {destination}.",
                f"Enquiry reference: {reference}.",
                "Quote each line separately and retain this enquiry reference in your response. State the offered configuration and list exclusions against each line.",
            ),
        ),
        (
            "Technical requirement and evidence request",
            (
                requirement,
                "Request a technical response that identifies the model, configuration, measurement source, test pressure or head, instrument set, serial number, and report page for the requested point.",
                "A catalogue selection value and a measured factory result are different evidence classes. Do not close a requirement when the pressure, head, model suffix, or supplied serial does not match.",
                table(
                    ("Review field", "Buyer request", "Supplier response"),
                    (
                        ("Requested point", "As stated above", "________________"),
                        (
                            "Evidence source",
                            "Report number and page",
                            "________________",
                        ),
                        ("Open clarification", clarifications, "________________"),
                    ),
                    widths=(1.0, 1.65, 1.0),
                ),
            ),
        ),
        (
            "Commercial and submittal instructions",
            (
                "Provide a separate line price, lead time, packing description, and document list for each model. Identify any exception before quotation.",
                "Submittal pack:",
                "Include the current data sheet, English manual, dimensional outline, serial-specific factory report where requested, spare-parts list, and proposed inspection record.",
                table(
                    ("Response item", "Status"),
                    (
                        ("Line price / currency", "________________"),
                        ("Lead time / planned dispatch", "________________"),
                        ("Incoterm / packing", "________________"),
                        ("Technical exceptions", "________________"),
                        ("Configuration / serial", "________________"),
                        ("Inspection method / witness", "________________"),
                        ("Document routing / revision", "________________"),
                        ("Supplier contact / date", "________________"),
                    ),
                    widths=(1.7, 1.7),
                ),
                "Review gate: the project owner records open clarifications before accepting a quotation. A missing source report or an unresolved quantity basis remains an open action.",
                "Document routing: send the response against the purchase reference and retain the revision in the project evidence file.",
            ),
        ),
    ]


def rehearsal():
    """Generate the four manually uploaded rehearsal PDFs."""

    cases = (
        (
            "01-dt96-multi-item-rfq.pdf",
            "KW-26-062 / 2026-11-27",
            "Request for quotation",
            "KANALWERK VERSORGUNGSTECHNIK GMBH",
            _rehearsal_rfq_pages(
                "KW-26-062",
                "Kanalwerk Versorgungstechnik GmbH",
                "Germany",
                (
                    ("1", "DT-96", "3 units", "Industrial centrifugal pump"),
                    ("2", "HL-C90", "2 units", "Electric fire pump control panel"),
                ),
                "DT-96 must deliver water flow of at least 105 m3/h at 30 m head.",
                "The two controllers are for a separate replacement installation.",
            ),
        ),
        (
            "02-hlf160-evidence-gap-rfq.pdf",
            "FB-26-118 / 2026-11-27",
            "Request for quotation",
            "FALKENRIED BRANDSCHUTZTECHNIK GMBH",
            _rehearsal_rfq_pages(
                "FB-26-118",
                "Falkenried Brandschutztechnik GmbH",
                "Germany",
                (
                    ("1", "HL-F160", "2 units", "Electric vertical turbine fire pump"),
                    ("2", "HL-C90", "2 units", "Electric fire pump control panel"),
                ),
                "HL-F160 must deliver water flow of at least 260 gpm at 110 psi net pressure.",
                "The required duty is 260 gpm at 110 psi net pressure. Supply the corresponding electric-pump test record with the quotation.",
            ),
        ),
        (
            "03-hlf160-wrong-pressure.pdf",
            "HPS-FAT-E90 / Rev A / 2026-11-07",
            "Factory performance test report",
            "HUALAN PUMP SYSTEMS",
            [
                (
                    "Test scope and serial",
                    (
                        _control_rows(
                            "HPS-FAT-E90",
                            "Rev A",
                            "2026-11-07",
                            "Controlled copy / uploaded evidence",
                        ),
                        "Model HL-F160. Serial E160-090. The bench test used the installed electric driver and the order configuration.",
                        _trace_rows(
                            (
                                ("Bench", "A1"),
                                ("Instrument", "FM-20 / PT-07"),
                                ("Evidence class", "Supplied-unit candidate report"),
                            )
                        ),
                    ),
                ),
                (
                    "Recorded test result",
                    (
                        table(
                            ("Serial", "Net pressure", "Measured flow", "Review"),
                            (
                                (
                                    "E160-090",
                                    "90 psi",
                                    "276 gpm",
                                    "Recorded bench point",
                                ),
                            ),
                            widths=(1.0, 1.15, 1.15, 1.2),
                        ),
                        table(
                            ("Test condition", "Recorded value"),
                            (
                                ("Test fluid", "Clean water"),
                                (
                                    "Driver speed",
                                    "1475 rpm, recorded at the reference test",
                                ),
                                ("Flow instrument", "FM-20 / interval checked"),
                                ("Pressure instrument", "PT-07 / interval checked"),
                                (
                                    "Serial configuration",
                                    "E160-090 / electric complete assembly",
                                ),
                            ),
                            widths=(1.35, 2.05),
                        ),
                        "HL-F160 measured water flow 276 gpm at 90 psi net pressure.",
                        "The test was stopped at the 90 psi point recorded above. No 110 psi observation is included in this issue. Any additional duty requires a separate test entry.",
                        "Traceability: bench A1, flow meter FM-20. Retain this record with the serial-specific quality pack.",
                    ),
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
                    "Test scope and serial",
                    (
                        _control_rows(
                            "HPS-FAT-E110",
                            "Rev A",
                            "2026-11-26",
                            "Controlled copy / uploaded evidence",
                        ),
                        "Model HL-F160. Serial E160-110. Electric complete assembly, including the specified driver and controller.",
                        _trace_rows(
                            (
                                ("Bench", "A1"),
                                ("Instrument set", "FM-20 / PT-07"),
                                ("Evidence class", "Supplied-unit candidate report"),
                            )
                        ),
                    ),
                ),
                (
                    "Recorded test result",
                    (
                        table(
                            ("Serial", "Net pressure", "Measured flow", "Review"),
                            (
                                (
                                    "E160-110",
                                    "110 psi",
                                    "268 gpm",
                                    "Recorded bench point",
                                ),
                            ),
                            widths=(1.0, 1.15, 1.15, 1.2),
                        ),
                        table(
                            ("Test condition", "Recorded value"),
                            (
                                ("Test fluid", "Clean water"),
                                (
                                    "Driver speed",
                                    "1475 rpm, recorded at the reference test",
                                ),
                                ("Flow instrument", "FM-20 / interval checked"),
                                ("Pressure instrument", "PT-07 / interval checked"),
                                (
                                    "Serial configuration",
                                    "E160-110 / electric complete assembly",
                                ),
                            ),
                            widths=(1.35, 2.05),
                        ),
                        "HL-F160 measured water flow 268 gpm at 110 psi net pressure.",
                        "The test lead checked the result against the bench log before release. This issue records serial E160-110 at the stated duty; it does not amend results for any other serial.",
                    ),
                ),
            ],
        ),
    )
    for filename, code, title, organization, pages in cases:
        if filename.startswith(("03-", "04-")):
            pages = enrich_report(
                pages, "E90" if filename.startswith("03-") else "E110"
            )
        make_pdf(
            REHEARSAL / filename,
            code,
            title,
            pages,
            organization=organization,
            footer=CONTROLLED_FOOTER,
            style="buyer" if filename.startswith(("01-", "02-")) else "inspection",
            page_breaks=not filename.startswith(("01-", "02-")),
        )


def _project_item_rows(project):
    return tuple(
        (str(index), sku, f"{count} {'unit' if count == 1 else 'units'}", description)
        for index, (sku, count, description) in enumerate(project.items, 1)
    )


def _portfolio_brief_pages(project):
    contact, address, domain = BUYER_CONTACTS[project.reference]
    email = {
        "MW-26041": "ivo.van.rijnveld@maaskade.example",
        "NK-26118": "maja.fjordsvik@nordvik.example",
        "TC-26-087": "elaine.tan.su.lin@tembusu.example",
        "RA-26-204": "klara.steinbach@rheinkai.example",
        "LP-26-063": "lucie.delmare@rheinkai.example",
    }[project.reference]
    handoff = PROJECT_HANDOFF[project.reference]
    manual_request = (
        "Please provide the English operating manual for model HL-C90."
        if project.reference == "TC-26-087"
        else ""
    )
    line_sentences = tuple(
        f"Line {index} | {sku} | Quantity: {count} {'unit' if count == 1 else 'units'} | {description}"
        for index, (sku, count, description) in enumerate(project.items, 1)
    )
    issue_date = {
        "MW-26041": "2026-11-23",
        "NK-26118": "2026-11-16",
        "TC-26-087": "2026-11-02",
        "RA-26-204": "2026-11-10",
        "LP-26-063": "2026-11-12",
    }[project.reference]
    line_sentences = (f"Enquiry issued: {issue_date}.", *line_sentences)
    return [
        (
            "Purchase schedule",
            (
                table(
                    ("Line", "Model", "Quantity", "Description"),
                    _project_item_rows(project),
                    widths=(0.45, 0.8, 0.8, 1.35),
                ),
                *line_sentences,
                f"Buyer: {project.buyer} | Destination: {project.country}.",
                f"Installation location: {project.site}.",
                f"Buyer contact: {contact}.",
                f"Buyer address: {address}.",
                f"Quotation return: {email}.",
                f"Purchase reference: {project.reference}.",
            ),
        ),
        (
            "Technical scope and clarification schedule",
            (
                "Technical scope:",
                project.specification,
                "Buyer clarification:",
                project.commercial_terms,
                table(
                    ("Review field", "Current record", "Owner"),
                    (
                        (
                            "Model / quantity",
                            "; ".join(
                                f"{sku} x {count}" for sku, count, _ in project.items
                            ),
                            "Buyer and supplier",
                        ),
                        (
                            "Acceptance evidence",
                            project.specification,
                            "Quality reviewer",
                        ),
                        ("Clarification", handoff, "Project owner"),
                    ),
                    widths=(1.0, 1.9, 0.8),
                ),
            ),
        ),
        (
            "Quotation return and document schedule",
            (
                table(
                    ("Submittal", "Required content", "Supplier response"),
                    (
                        (
                            "Quotation",
                            "Line price, currency and lead time",
                            "To confirm",
                        ),
                        (
                            "Technical pack",
                            "Data sheet, manual, outline and test evidence",
                            "To confirm",
                        ),
                        (
                            "Inspection",
                            "Witness method, site contact and appointment",
                            "To confirm",
                        ),
                        (
                            "Delivery",
                            "Packing, incoterm and destination handoff",
                            "To confirm",
                        ),
                        (
                            "Serial trace",
                            "Serial list and factory report match",
                            "To confirm",
                        ),
                        (
                            "Revision control",
                            "Document number and revision",
                            "To confirm",
                        ),
                        ("Open action", handoff, "Open"),
                    ),
                    widths=(1.15, 1.85, 0.8),
                ),
                manual_request,
                "Return the completed document schedule with the quotation. Identify the report number and serial scope supporting each claimed duty point, and list unavailable documents separately with an expected submission date.",
                "Please identify any exceptions against the requested scope. Submit a revised quotation if the model, configuration, delivery term or inspection basis changes.",
            ),
        ),
    ]


def portfolio_files():
    """Generate the original portfolio documents used by the scheduled demo."""

    for project in PROJECTS:
        make_pdf(
            PORTFOLIO / f"{project.reference}-procurement-brief.pdf",
            f"{project.reference} / Issue 1",
            "Procurement brief",
            _portfolio_brief_pages(project),
            organization=project.buyer.upper(),
            footer=CONTROLLED_FOOTER,
            style="buyer",
            page_breaks=False,
        )

    make_pdf(
        PORTFOLIO / "NK-26118-flow-verification-addendum.pdf",
        "NK-26118 / QA-96-411 / Rev A",
        "Flow verification addendum",
        [
            (
                "Unit identity and comparison scope",
                (
                    _control_rows(
                        "QA-96-411",
                        "Rev A",
                        "2026-11-24",
                        "Controlled comparison record",
                    ),
                    _trace_rows(
                        (
                            ("Unit", "DT-96, serial HPS-D96-411"),
                            ("Application", "Bergen secondary cooling-water loop"),
                            ("Production impeller", "198 mm after trim"),
                            ("Reference impeller", "202 mm catalogue configuration"),
                            ("Disposition", "Hold pending engineering release"),
                        )
                    ),
                    "This addendum distinguishes the reference-unit test from the production unit. The two configurations must not be merged.",
                ),
            ),
            (
                "Measured comparison at the stated head",
                (
                    table(
                        (
                            "Configuration",
                            "Impeller",
                            "Head",
                            "Measured flow",
                            "Evidence class",
                        ),
                        (
                            (
                                "Reference unit",
                                "202 mm",
                                "30 m",
                                "107 m3/h",
                                "HPS-FAT-DT96-077",
                            ),
                            (
                                "Production unit HPS-D96-411",
                                "198 mm",
                                "30 m",
                                "101 m3/h",
                                "QA-96-411",
                            ),
                        ),
                        widths=(1.25, 0.85, 0.65, 0.9, 1.05),
                    ),
                    "DT-96 measured water flow 101 m3/h at 30 m head.",
                    "The reference report records DT-96 measured water flow 107 m3/h at 30 m head. The reference and production observations are separate records.",
                ),
            ),
            (
                "Disposition and required release evidence",
                (
                    table(
                        ("Release question", "Required action", "Status"),
                        (
                            (
                                "Impeller drawing",
                                "Attach approved 198 mm drawing and trim record",
                                "Open",
                            ),
                            (
                                "Unit test",
                                "Retain raw meter readings and signed witness sheet",
                                "Open",
                            ),
                            (
                                "Acceptance",
                                "Confirm 105 m3/h minimum at 30 m head",
                                "Hold",
                            ),
                            (
                                "Shipment",
                                "Do not release until engineering disposition",
                                "Hold",
                            ),
                        ),
                        widths=(1.15, 1.8, 0.85),
                    ),
                    "Witness disposition: comparison with the 202 mm reference unit is required before release. Retain the raw meter readings and approved impeller drawing with the release pack.",
                ),
            ),
        ],
        organization=SUPPLIER_HEADER,
        footer=CONTROLLED_FOOTER,
        style="inspection",
        page_breaks=False,
    )

    make_pdf(
        PORTFOLIO / "TC-26-087-goods-receipt.pdf",
        "GRN-SG-261124 / Release 2",
        "Goods receiving note",
        [
            (
                "Shipment summary and purchase reference",
                (
                    _control_rows(
                        "GRN-SG-261124",
                        "Release 2",
                        "2026-11-24",
                        "Controlled warehouse record",
                        issuer="Tembusu Controls Pte. Ltd.",
                        address="26 Pioneer Sector Walk, Singapore",
                        domain="tembusu.example",
                    ),
                    table(
                        ("Release", "Receipt date", "Model", "Quantity", "Location"),
                        (
                            (
                                "Release 1",
                                "17 November 2026",
                                "HL-C90",
                                "3 cabinets",
                                "Jurong plant",
                            ),
                            (
                                "Final release",
                                "24 November 2026",
                                "HL-C90",
                                "3 cabinets",
                                "Jurong plant",
                            ),
                        ),
                        widths=(0.95, 1.1, 0.8, 0.85, 1.0),
                    ),
                    table(
                        ("Shipment field", "Recorded value"),
                        (
                            ("Purchase order", "TC-26-087"),
                            ("Buyer", "Tembusu Controls Pte. Ltd."),
                            ("Consignee", "Jurong plant, Singapore"),
                            ("Release plan", "Two releases of three cabinets"),
                            ("Receiving time", "Final release 15:20 SGT"),
                        ),
                        widths=(1.25, 2.15),
                    ),
                    "This note reconciles the two releases against the purchase order; it does not replace the cabinet serial list or installation handover.",
                ),
            ),
            (
                "Receiving inspection and quantity reconciliation",
                (
                    "Release 1: three HL-C90 cabinets received 17 November 2026 under GRN-SG-261117.",
                    "Final release: three cabinets received 24 November 2026 at 15:20 SGT.",
                    "Six HL-C90 cabinets received in full across both releases.",
                    table(
                        ("Inspection item", "Observation", "Disposition"),
                        (
                            (
                                "Cabinet identification",
                                "Labels matched the receiving schedule",
                                "No discrepancy",
                            ),
                            (
                                "Outer packaging",
                                "Cartons and corner protection inspected",
                                "No discrepancy",
                            ),
                            (
                                "Terminal schedules",
                                "Documents present for installation handoff",
                                "Released",
                            ),
                            ("Quantity", "Two releases of three cabinets", "Complete"),
                            (
                                "Water / impact damage",
                                "Exterior inspection recorded at receipt",
                                "No discrepancy",
                            ),
                            (
                                "Loose parts / manuals",
                                "Counted against packing list",
                                "Open only if missing",
                            ),
                            (
                                "Serial register",
                                "To be reconciled with installation team",
                                "Handoff action",
                            ),
                        ),
                        widths=(1.3, 1.65, 0.95),
                    ),
                    "Receiving staff should preserve photos and the packing list with this record if a later installation discrepancy is reported.",
                ),
            ),
            (
                "Handover and receiving close-out",
                (
                    table(
                        ("Record", "Entry"),
                        (
                            (
                                "Receiving staff",
                                "Elaine Tan Su Lin / typed receiving acknowledgement",
                            ),
                            ("Condition exceptions", "None recorded at receiving"),
                            ("Released to", "Electrical installation team"),
                            (
                                "Document pack",
                                "Packing list, terminal schedules and release notes",
                            ),
                            (
                                "Cabinet serial register",
                                "Release 1: C90-261117-01 to -03; release 2: C90-261124-01 to -03",
                            ),
                            (
                                "Installation contact",
                                "Elaine Tan Su Lin / site handover coordination",
                            ),
                            ("Close-out date", "24 November 2026"),
                        ),
                        widths=(1.4, 2.0),
                    ),
                    "Receiving staff checked cabinet identification labels, outer packaging, and terminal schedules. No discrepancies were recorded.",
                    "Disposition: Released to the electrical installation team. Purchase order receiving complete. The installation team remains responsible for site commissioning and final alarm checks.",
                ),
            ),
        ],
        organization="TEMBUSU CONTROLS PTE. LTD.",
        footer=CONTROLLED_FOOTER,
        style="warehouse",
        page_breaks=False,
    )

    from demo_order_documents import build_scheduled_order_documents

    build_scheduled_order_documents(PORTFOLIO)


if __name__ == "__main__":
    portfolio_files()
    print(f"Generated {len(list(library()))} catalog PDFs.")
    rehearsal()
