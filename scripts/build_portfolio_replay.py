"""Build the five portfolio document packs from the supplied case records.

The PDFs use fictional parties and identifiers, while following the working
shape of the issuer that creates each record. Stable line strings and evidence
sentences are retained because the replay loader extracts them.
"""

from argparse import ArgumentParser
from pathlib import Path

from build_demo_catalog import make_pdf
from demo_pdf import table
from demo_portfolio_data import PROJECTS
from reportlab.platypus import Image, Table

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "output" / "pdf" / "portfolio-replay"
SUPPLIER = "Hualan Pump Systems Ltd."
SUPPLIER_ADDRESS = "7 Yonggang Works Road, Ningbo, China"
COMPLETE_ASSEMBLY = (
    "Supplied configuration: complete, ready-to-operate fire pump assembly"
)
PORTFOLIO_IDENTITY = "INTERNAL COUNTERPARTY REVIEW"
CRATE = "RA204-CR07"
CRATE_PHOTOS = Path(__file__).parent / "demo_assets" / "crate-photos"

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
BUYER_RECORDS = {
    "MW-26041": {
        "address": "18 Kadeweg, Rotterdam, Netherlands",
        "domain": "maaskade.example",
        "identifier": "NL-ACCT-MW26041",
        "reviewer": "Ningbo HPS / A. Zhou",
        "contact_role": "Procurement engineer",
        "buyer_country": "Netherlands",
        "review_scope": "identity, purchasing contact and project destination",
        "customs_note": "Importer EORI and the customs declarant are not supplied.",
    },
    "NK-26118": {
        "address": "12 Kuldeveien, Bergen, Norway",
        "domain": "nordvik.example",
        "identifier": "NO-ACCT-NK26118",
        "reviewer": "Ningbo HPS / A. Zhou",
        "contact_role": "Project procurement coordinator",
        "buyer_country": "Norway",
        "review_scope": "identity, purchasing contact and witness-test request",
        "customs_note": "Consignee import identifier and broker/declarant handover remain open; do not infer an EU EORI.",
    },
    "TC-26-087": {
        "address": "26 Pioneer Sector Walk, Singapore",
        "domain": "tembusu.example",
        "identifier": "SG-ACCT-TC26087",
        "reviewer": "Ningbo HPS / A. Zhou",
        "contact_role": "Controls project purchaser",
        "buyer_country": "Singapore",
        "review_scope": "identity, purchasing contact and two-release delivery plan",
        "customs_note": "Buyer provided the permit coordination contact. No UEN verification or permit result is on file.",
        "import_account": "TC-FILE-26087",
        "permit_agent": "Harbourline Customs Services Pte. Ltd.",
    },
    "RA-26-204": {
        "address": "42 Hafenring, Duisburg, Germany",
        "domain": "rheinkai.example",
        "identifier": "DE-ACCT-RA26204",
        "reviewer": "Ningbo HPS / A. Zhou",
        "contact_role": "Project purchasing coordinator",
        "buyer_country": "Germany",
        "review_scope": "identity, purchasing contact and warehouse fire-water project",
        "customs_note": "EU importer EORI and responsible import declarant are unresolved.",
    },
    "LP-26-063": {
        "address": "42 Hafenring, Duisburg, Germany",
        "domain": "rheinkai.example",
        "identifier": "DE-ACCT-LP26063",
        "reviewer": "Ningbo HPS / A. Zhou",
        "contact_role": "Le Havre site project contact",
        "buyer_country": "Germany",
        "review_scope": "identity, purchasing contact and French delivery site",
        "customs_note": "French import EORI and responsible import declarant are unresolved.",
    },
}
NEXT_STEPS = {
    "MW-26041": "Confirm the individual pump flow point and the three-duty/one-standby operating arrangement.",
    "NK-26118": "Reconcile the 202 mm reference result with the 198 mm released-build result before quotation.",
    "TC-26-087": "Confirm the first installation window and retain the two accepted delivery release records.",
    "RA-26-204": "Confirm the onsite witness window and complete the destination importer/declarant handover.",
    "LP-26-063": "Prepare the diesel inspection release; record serial, runtime and alarm checks during the actual inspection.",
}


def _table(headers, rows, widths=None):
    return table(headers, rows, widths)


def _common_footer(kind):
    return f"{kind}  /  Controlled copy"


def _render(
    path,
    code,
    title,
    pages,
    *,
    organization=SUPPLIER,
    style="supplier",
    footer=None,
    page_breaks=False,
):
    make_pdf(
        path,
        code,
        title,
        pages,
        organization=organization,
        footer=footer or _common_footer("DOCUMENT"),
        style=style,
        page_breaks=page_breaks,
    )


def _record(ref):
    return BUYER_RECORDS[ref]


def _email(ref):
    return f"{CONTACTS[ref].lower().replace(' ', '.').replace('å', 'a')}@{_record(ref)['domain']}"


def _quantity(project):
    return sum(qty for _, qty, _ in project.items)


def _line_items(project):
    # These strings are parse-critical. Keep their delimiters and quantities stable.
    return tuple(
        f"Line {number} | {sku} | Quantity: {units} units | {description}"
        for number, (sku, units, description) in enumerate(project.items, 1)
    )


def _control(rows):
    return _table(("Document field", "Recorded value"), rows, (1.15, 2.35))


def _parties(project):
    record = _record(project.reference)
    return _table(
        ("Party field", "Recorded value"),
        [
            ("Buyer", project.buyer),
            ("Buyer address", record["address"]),
            ("Project / destination", f"{project.site}, {project.country}"),
            (
                "Buyer contact",
                f"{CONTACTS[project.reference]} - {record['contact_role']} - {_email(project.reference)}",
            ),
            ("Supplier", SUPPLIER),
            ("Supplier address", SUPPLIER_ADDRESS),
            (
                "Supplier contact",
                "Lin Chen - order coordination - supply@hualan.example",
            ),
        ],
        (1.35, 2.15),
    )


def _line_table(project, prices=None, currency=""):
    if prices is None:
        rows = [
            [str(number), sku, str(qty), description]
            for number, (sku, qty, description) in enumerate(project.items, 1)
        ]
        return _table(
            ("Line", "Model", "Qty", "Description"), rows, (0.45, 0.8, 0.55, 2.7)
        )
    rows = []
    for number, (model, qty, description) in enumerate(project.items, 1):
        price = prices.get(model, "Pending")
        if isinstance(price, (int, float)):
            unit = f"{currency} {price:,.2f}".strip()
            amount = f"{currency} {price * qty:,.2f}".strip()
        else:
            unit, amount = str(price), "Pending"
        rows.append([str(number), model, str(qty), description, unit, amount])
    return _table(
        ("Line", "Model", "Qty", "Description", "Unit price", "Line amount"),
        rows,
        (0.4, 0.7, 0.45, 2.0, 0.9, 0.95),
    )


def _signatures(rows):
    return _table(
        ("Role", "Name / signature", "Date / status"), rows, (1.05, 1.45, 1.15)
    )


def _build_procurement_brief(folder, project):
    ref = project.reference
    trade, hs, application, packing, terms, requirement = SCOPE[ref]
    manual_model = {"LP-26-063": "HL-F160D", "RA-26-204": "HL-F160"}.get(ref)
    record = _record(ref)
    issue_date = {
        "MW-26041": "2026-11-23",
        "NK-26118": "2026-11-16",
        "TC-26-087": "2026-11-02",
        "RA-26-204": "2026-11-10",
        "LP-26-063": "2026-11-12",
    }[ref]
    special = {
        "MW-26041": (
            "Operating arrangement",
            "Three duty pumps and one installed standby",
            "Confirm whether the 96 m3/h at 29 m head point applies to one duty pump or the operating bank.",
        ),
        "NK-26118": (
            "Acceptance configuration",
            "Trimmed impeller on the released production build",
            "Reference and production test records must be reconciled before release.",
        ),
        "TC-26-087": (
            "Delivery releases",
            "Release 1 = three cabinets; release 2 = three cabinets",
            "Each cabinet shall expose the common alarm contact to the building-management system.",
        ),
        "RA-26-204": (
            "Witness hold point",
            "Buyer will nominate an onsite witness for the integrated run test",
            "Planned first placing on the EU market: 2026-12-08",
        ),
        "LP-26-063": (
            "Inspection release",
            "Engine serial, run duration and controller alarm checks",
            "Planned first placing on the EU market: 2027-02-02",
        ),
    }[ref]
    _render(
        folder / f"{ref}-procurement-brief.pdf",
        f"{ref} / RFQ-01 / Rev 1",
        "Request for quotation",
        [
            (
                "RFQ control and correspondence",
                (
                    _control(
                        [
                            ("RFQ reference", ref),
                            ("Revision / issue date", f"Rev 1 / {issue_date}"),
                            (
                                "Status",
                                "Open for supplier quotation and technical response",
                            ),
                            ("Buyer", project.buyer),
                            (
                                "Project / destination",
                                f"{project.site}, {project.country}",
                            ),
                            (
                                "Response contact",
                                f"{CONTACTS[ref]} - {record['contact_role']} - {_email(ref)}",
                            ),
                            ("Requested supplier contact", "supply@hualan.example"),
                        ]
                    ),
                    _table(
                        ("From", "To", "Date", "Subject"),
                        [
                            [
                                project.buyer,
                                SUPPLIER,
                                issue_date,
                                f"RFQ {ref} - {project.site} equipment request",
                            ]
                        ],
                        (1.15, 1.25, 0.85, 1.75),
                    ),
                    f"Buyer legal name: {project.buyer} | Delivery country: {project.country}",
                    "Please return the completed line schedule, technical exceptions and document list with the quotation.",
                ),
            ),
            (
                "Equipment schedule",
                (
                    _line_table(project),
                    *_line_items(project),
                    _table(
                        ("Schedule field", "Buyer requirement", "Supplier response"),
                        [
                            ("Application", application, "Included / exception"),
                            ("Trade term", trade, "Confirm in quotation"),
                            ("Packing", packing, "Describe final pack"),
                            ("Working HS", hs, "Confirm against shipped configuration"),
                            (
                                "Quantity",
                                f"{_quantity(project)} units",
                                "Confirm line by line",
                            ),
                        ],
                        (1.0, 2.25, 1.35),
                    ),
                ),
            ),
            (
                "Technical and commercial requirements",
                (
                    _table(
                        ("Requirement", "Buyer instruction", "Response / exception"),
                        [
                            (
                                "Performance / document",
                                requirement,
                                "State evidence and revision",
                            ),
                            (
                                "Project specification",
                                project.specification,
                                "Confirm configuration",
                            ),
                            (special[0], special[1], special[2]),
                            (
                                "Commercial terms",
                                terms,
                                "State currency, validity and lead time",
                            ),
                        ],
                        (1.05, 2.3, 1.25),
                    ),
                    f"Critical buyer requirement: {requirement}",
                    *((f"Please provide the English installation and operating manual for {manual_model}.",)
                      if manual_model else ()),
                    "Supplier response must identify the serial-specific performance record, operating manual revision, packing list and any declaration document that will accompany a later order.",
                ),
            ),
            (
                "Return schedule and open fields",
                (
                    _table(
                        ("Requested return item", "Required content", "Supplier entry"),
                        [
                            (
                                "Line pricing",
                                "Currency, unit price and extension",
                                "____________________",
                            ),
                            (
                                "Lead time",
                                "Manufacturing and release date",
                                "____________________",
                            ),
                            (
                                "Transport",
                                "Incoterm, handover point and freight assumptions",
                                "____________________",
                            ),
                            (
                                "Documents",
                                "Manual, test report, packing list, declaration",
                                "____________________",
                            ),
                            (
                                "Destination parties",
                                "Importer / applicable identifier / declarant",
                                "____________________",
                            ),
                        ],
                        (1.2, 2.1, 1.3),
                    ),
                    "Please return the destination UEN and declaring-agent details; retain subsequent TradeNet coordination with the order."
                    if ref == "TC-26-087"
                    else "Please nominate the destination customs declarant and provide the applicable importer identifier with your response.",
                    f"Open item for {ref}: {NEXT_STEPS[ref]}.",
                    _signatures(
                        [
                            ("Buyer issuer", CONTACTS[ref], f"Issued {issue_date}"),
                            (
                                "Supplier response",
                                "____________________",
                                "Date: ____________________",
                            ),
                            (
                                "Buyer acknowledgement",
                                "____________________",
                                "Date: ____________________",
                            ),
                        ]
                    ),
                ),
            ),
        ],
        organization=project.buyer.upper(),
        style="buyer",
        footer=_common_footer("RFQ"),
    )


def _build_buyer_verification(folder, project):
    ref = project.reference
    record = _record(ref)
    if ref == "TC-26-087":
        customs = [
            (
                "Singapore import account",
                record["import_account"],
                "Internal account reference; UEN pending verification",
            ),
            (
                "TradeNet coordination",
                record["permit_agent"],
                "Permit application reference pending",
            ),
            (
                "EU EORI",
                "Not applicable to Singapore route",
                "Do not request as a destination field",
            ),
            ("Permit / waybill", "Not attached to this review copy", "Open"),
        ]
        disposition = "Identity and handover fields are usable for the order record; permit and carrier evidence remain open."
    elif ref == "NK-26118":
        customs = [
            ("Norwegian importer identifier", "Not provided", "Buyer / broker action"),
            ("EU EORI", "Do not infer for Norway", "Open"),
            ("Customs declarant", "Not nominated", "Buyer / broker action"),
            ("Delivery appointment", "Not provided", "Buyer action"),
        ]
        disposition = "Identity fields are retained for technical review; destination handover is incomplete."
    else:
        customs = [
            ("Importer identifier", "Not provided", "Buyer / broker action"),
            ("Customs declarant", "Not nominated", "Buyer / broker action"),
            ("Legal registration number", "Not supplied", "Source document required"),
            ("Delivery appointment", "Not provided", "Buyer action"),
        ]
        disposition = "Identity fields are retained for internal review; no destination clearance is marked complete."
    _render(
        folder / f"{ref}-buyer-verification.pdf",
        f"{ref} / KYB-01 / Rev 1",
        "Internal buyer verification",
        [
            (
                "Review control and counterparty identity",
                (
                    _control(
                        [
                            ("Review record", f"HPS-KYB-{ref}"),
                            ("Review date", "2026-11-29"),
                            ("Reviewer", record["reviewer"]),
                            ("Review scope", record["review_scope"]),
                            ("Disposition", "Open fields listed below"),
                        ]
                    ),
                    _parties(project),
                    _table(
                        ("Identity field", "Recorded value"),
                        [
                            ("Legal name", project.buyer),
                            (
                                "Jurisdiction / buyer country",
                                f"{project.jurisdiction} / {record['buyer_country']}",
                            ),
                            ("Listed business address", record["address"]),
                            ("Contact domain", record["domain"]),
                            ("Internal account reference", record["identifier"]),
                        ],
                        (1.45, 2.05),
                    ),
                ),
            ),
            (
                "Source records and review scope",
                (
                    _table(
                        ("Source record", "Fields used", "Review result"),
                        [
                            (
                                f"{ref}-procurement-brief.pdf",
                                "Buyer, contact, destination, line schedule",
                                "Matches account record",
                            ),
                            (
                                f"{ref} project handover",
                                "Application, site and requested documents",
                                "Recorded for project scope",
                            ),
                            (
                                "Contact line",
                                f"{CONTACTS[ref]} / {_email(ref)}",
                                "Internal contact field only",
                            ),
                        ],
                        (1.45, 1.75, 1.45),
                    ),
                    f"Project scope: {'; '.join(f'{sku} x {quantity}' for sku, quantity, _ in project.items)} / {project.site}; {SCOPE[ref][2]}.",
                    "The review compares supplied account fields and the buyer enquiry. It is not an incorporation, beneficial-ownership, sanctions, tax, credit or external-registry search.",
                ),
            ),
            (
                "Customs fields and reviewer disposition",
                (
                    _table(
                        ("Handover field", "Current value", "Owner / status"),
                        customs,
                        (1.3, 1.75, 1.6),
                    ),
                    f"Customs note: {record['customs_note']}",
                    disposition,
                    _signatures(
                        [
                            ("Reviewer", record["reviewer"], "Review date: 2026-11-29"),
                            ("Escalation owner", "Buyer / nominated broker", "Open"),
                            ("Approval", "____________________", "Not recorded"),
                        ]
                    ),
                ),
            ),
        ],
        organization=SUPPLIER.upper(),
        style="verification",
        footer=_common_footer("BUYER VERIFICATION"),
    )


def _build_broker_worksheet(folder, project, check):
    ref = project.reference
    trade, hs, application, packing, terms, _ = SCOPE[ref]
    record = _record(ref)
    export = check == "market_export"
    status = {
        "MW-26041": "Hold - destination declarant data missing",
        "NK-26118": "Review - Norwegian buyer handover incomplete",
        "TC-26-087": "Handover recorded - external permit not recorded",
        "RA-26-204": "Review - importer and declarant unresolved",
        "LP-26-063": "Review - French importer and declarant unresolved",
    }[ref]
    if export and ref == "TC-26-087":
        status = "Handover recorded - order and two releases matched"
    elif export and ref in {"RA-26-204", "LP-26-063"}:
        status = "Review - draft order packet; customs filing not issued"
    if export and ref == "TC-26-087":
        identifier, declarant = (
            "Supplier export account: internal HPS record; no external filing result",
            "Origin handover: supplier logistics desk",
        )
    elif export:
        identifier, declarant = (
            "Exporter registration: not supplied",
            "Exporter of record: Hualan Pump Systems Ltd.; Chinese export declarant not supplied",
        )
    elif ref == "TC-26-087":
        identifier, declarant = (
            f"Singapore import account: {record['import_account']}; UEN verification pending | EU EORI: not applicable to this Singapore handover",
            f"TradeNet declaring-agent contact: {record['permit_agent']} - permitdesk@harbourline.example",
        )
    elif ref == "NK-26118":
        identifier, declarant = (
            "Norwegian importer identifier / customs account: not provided; do not infer an EU EORI",
            "Norwegian customs broker / declarant: not nominated",
        )
    else:
        identifier, declarant = (
            "Importer EORI: not provided - no external EORI lookup or validation is claimed",
            "Customs declarant: not nominated by the buyer",
        )
    invoice = (
        f"{ref}-commercial-invoice-draft.pdf - draft only"
        if ref in {"TC-26-087", "RA-26-204", "LP-26-063"}
        else "No invoice issued for this pending enquiry"
    )
    docs = [
        ("Commercial invoice", invoice, "Supplier / commercial"),
        (
            "Packing list",
            "Required after package and serial checks",
            "Supplier / warehouse",
        ),
        (
            "Transport document",
            "Not assigned" if ref != "TC-26-087" else "Pending carrier handoff",
            "Logistics",
        ),
        (
            "Origin statement",
            "Supplier-origin field; supporting evidence not attached",
            "Supplier",
        ),
        ("Import / export filing", "Not issued", "Broker / declarant"),
    ]
    if ref == "TC-26-087":
        docs[-1] = (
            "Import / export filing",
            "TradeNet coordination contact recorded; permit number pending",
            "Declaring-agent contact",
        )
    _render(
        folder / f"{ref}-{check}.pdf",
        f"{ref} / {check.upper()} / Rev 1",
        "Origin export broker worksheet"
        if export
        else "Destination import broker worksheet",
        [
            (
                "Shipment case control",
                (
                    _control(
                        [
                            ("Case reference", ref),
                            (
                                "Review side",
                                "Exporter / origin file"
                                if export
                                else "Importer / consignee file",
                            ),
                            (
                                "Review location",
                                "Ningbo, China"
                                if export
                                else f"{project.site}, {project.country}",
                            ),
                            ("Working status", status),
                            ("Application", application),
                            ("Trade term", trade),
                            ("Packing basis", packing),
                            ("Supplier / buyer", f"{SUPPLIER} / {project.buyer}"),
                            (
                                "Ship-to / contact",
                                f"{project.site}, {project.country} / {CONTACTS[ref]}",
                            ),
                            ("Buyer address", record["address"]),
                        ]
                    ),
                ),
            ),
            (
                "Classification and quantity check",
                (
                    _table(
                        ("Line", "Model", "Qty", "Description", "Working HS"),
                        [
                            [str(n), sku, str(qty), desc, hs]
                            for n, (sku, qty, desc) in enumerate(project.items, 1)
                        ],
                        (0.45, 0.75, 0.5, 2.15, 0.85),
                    ),
                    *_line_items(project),
                    _table(
                        ("Classification field", "Recorded value", "Review note"),
                        [
                            (
                                "Working HS",
                                hs,
                                "Confirm against shipped configuration and destination tariff",
                            ),
                            (
                                "Origin",
                                "China",
                                "Supplier-origin field; evidence not attached",
                            ),
                            (
                                "Destination",
                                project.country,
                                f"Ship-to: {project.site}",
                            ),
                            (
                                "Requested quantity",
                                f"{_quantity(project)} units",
                                "Reconcile against order or RFQ",
                            ),
                            ("Commercial terms", terms, "Retain with quotation"),
                        ],
                        (1.1, 1.45, 1.6),
                    ),
                ),
            ),
            (
                "Parties, documents and open actions",
                (
                    _table(
                        ("Customs party / identifier", "Current record", "Status"),
                        [
                            (
                                "Importer / exporter identifier",
                                identifier,
                                "Open or internal only",
                            ),
                            ("Declarant / broker", declarant, "Open"),
                            ("Buyer address", record["address"], "Recorded"),
                            (
                                "Origin / destination",
                                f"China / {project.country}",
                                "Recorded",
                            ),
                        ],
                        (1.35, 1.9, 1.0),
                    ),
                    _table(
                        ("Document", "Current value", "Owner"), docs, (1.25, 2.0, 1.0)
                    ),
                    _table(
                        ("Action", "Owner", "Current status"),
                        [
                            (
                                "Confirm legal importer and applicable identifier",
                                "Buyer / broker",
                                "Open",
                            ),
                            (
                                "Nominate declarant and provide transport reference",
                                "Buyer / broker",
                                "Open",
                            ),
                            (
                                "Issue final packing list after serial checks",
                                "Supplier warehouse",
                                "Pending release",
                            ),
                            (
                                "Retain source documents with the case",
                                "Document control",
                                "Open",
                            ),
                        ],
                        (2.2, 1.0, 1.05),
                    ),
                    "This worksheet is a preparation record, not a customs declaration, screening result or broker acceptance.",
                ),
            ),
        ],
        organization=(SUPPLIER if export else project.buyer).upper(),
        style="broker",
        footer=_common_footer("BROKER WORKSHEET"),
    )


def _build_nk_flow_verification(folder):
    _render(
        folder / "NK-26118-flow-verification.pdf",
        "NK-26118 / QA-96-411 / Rev A",
        "Witnessed test record",
        [
            (
                "Test identity and acceptance basis",
                (
                    _control(
                        [
                            ("Enquiry reference", "NK-26118"),
                            ("Product", "DT-96 secondary cooling-water pump"),
                            (
                                "Test date / location",
                                "2026-11-24 / HPS Ningbo hydraulic bench A2",
                            ),
                            ("Buyer witness", "Maja Fjordsvik"),
                            ("Supplier witness", "Q07 quality operator"),
                        ]
                    ),
                    "Acceptance requirement: DT-96 must deliver water flow of at least 105 m3/h at 30 m head.",
                    _table(
                        ("Rig", "Impeller / serial", "Role"),
                        [
                            ("Reference", "202 mm / DT96-077", "Catalogue comparison"),
                            (
                                "Production",
                                "198 mm trimmed / HPS-D96-411",
                                "Released-build observation",
                            ),
                        ],
                        (1.0, 2.0, 1.7),
                    ),
                ),
            ),
            (
                "Recorded readings and disposition",
                (
                    "Reference rig: 202 mm impeller, original catalogue configuration.",
                    "DT-96 measured water flow 107 m3/h at 30 m head.",
                    "Production rig: serial HPS-D96-411, trimmed 198 mm impeller.",
                    "DT-96 measured water flow 101 m3/h at 30 m head.",
                    _table(
                        ("Observation", "Flow", "Head", "Use in disposition"),
                        [
                            (
                                "202 mm reference rig",
                                "107 m3/h",
                                "30 m",
                                "Reference only",
                            ),
                            (
                                "198 mm production rig",
                                "101 m3/h",
                                "30 m",
                                "Below 105 m3/h requirement",
                            ),
                        ],
                        (1.35, 1.0, 0.8, 2.0),
                    ),
                    "Disposition: REJECT / HOLD SHIPMENT pending engineering release of the final configuration.",
                    "Required corrective record: confirm impeller diameter, serial, revised performance curve and a repeat witness reading at 30 m head.",
                    _signatures(
                        [
                            ("Supplier witness", "____________________", "2026-11-24"),
                            ("Buyer witness", "____________________", "2026-11-24"),
                            (
                                "Engineering disposition",
                                "____________________",
                                "Pending",
                            ),
                        ]
                    ),
                ),
            ),
        ],
        organization=SUPPLIER.upper(),
        style="inspection",
        footer=_common_footer("WITNESS TEST"),
        page_breaks=True,
    )


def _build_hlc90_manual(folder):
    from build_demo_catalog import controller_manual_pages

    _render(
        folder / "HL-C90-english-operating-manual.pdf",
        "HPS-C90-M-EN / Rev A / 2026-11-18",
        "HL-C90 English operating manual",
        controller_manual_pages(),
        organization=SUPPLIER.upper(),
        style="supplier",
        footer=_common_footer("ENGLISH MANUAL"),
        page_breaks=True,
    )


DECLARATIONS = {
    "RA-26-204": {
        "model": "HL-F160",
        "serial": "HPS-E160-204",
        "reference_serial": "E160-100",
        "reference_file": "RA-26-204-performance-reference.pdf",
        "law": "Directive 2006/42/EC",
        "placing": "2026-12-08",
        "buyer": "Rheinkai Anlagenbau GmbH",
        "site": "Duisburg, Germany",
        "signature": "Mira Chen, Quality Manager",
        "drive": "electric vertical turbine fire pump with controller and HL-J25 pressure-maintenance package",
    },
    "LP-26-063": {
        "model": "HL-F160D",
        "serial": "HPS-D160-063",
        "reference_serial": "D160-062",
        "reference_file": "LP-26-063-performance-reference.pdf",
        "law": "Regulation (EU) 2023/1230",
        "placing": "2027-02-02",
        "buyer": "Rheinkai Anlagenbau GmbH",
        "site": "Le Havre, France",
        "signature": "Mira Chen, Quality Manager",
        "drive": "diesel vertical turbine fire pump with engine, controller interface and non-wood transport frame",
    },
}


def _build_declaration(folder, reference):
    item = DECLARATIONS[reference]
    scope = (
        "Order scope: two HL-F160 main pump assemblies, HPS-E160-204 and HPS-E160-205; two HL-J25 pressure-maintenance units, HPS-J25-204 and HPS-J25-205. All four units form the identified RA-26-204 supply set."
        if reference == "RA-26-204"
        else "Order scope: one HL-F160D complete diesel fire-pump assembly, HPS-D160-063. The engine's actual nameplate serial and witnessed run record remain release inputs."
    )
    _render(
        folder / f"{reference}-declaration.pdf",
        f"{reference} / DOC-A / Rev 1",
        "Declaration of conformity",
        [
            (
                "Document control and product identity",
                (
                    _control(
                        [
                            ("Document reference", f"{reference} / DOC-A / Rev 1"),
                            (
                                "Issue status",
                                "Draft for controlled technical-file review",
                            ),
                            ("Manufacturer", SUPPLIER),
                            ("Manufacturer address", SUPPLIER_ADDRESS),
                            (
                                "Intended buyer / site",
                                f"{item['buyer']} / {item['site']}",
                            ),
                            ("Planned first placing on the EU market", item["placing"]),
                        ]
                    ),
                    _table(
                        ("Product field", "Recorded value"),
                        [
                            ("Model", item["model"]),
                            ("Product designation", item["model"]),
                            ("Shipment assembly serial", item["serial"]),
                            ("Product description", item["drive"]),
                            ("Configuration", COMPLETE_ASSEMBLY),
                            ("Legislation", item["law"]),
                        ],
                        (1.45, 2.05),
                    ),
                    scope,
                ),
            ),
            (
                "Declaration scope and evidence boundary",
                (
                    _table(
                        ("Declaration field", "Recorded statement", "Release note"),
                        [
                            (
                                "Object",
                                "Identified pump, driver and control assembly in the order scope",
                                "Serial and configuration must match",
                            ),
                            (
                                "Applicable law",
                                item["law"],
                                "Review against planned placing date",
                            ),
                            (
                                "Reference performance",
                                f"{item['reference_serial']} in {item['reference_file']}",
                                "Reference serial is not the shipment serial",
                            ),
                            (
                                "Hydraulic acceptance",
                                "Serial-specific report not attached",
                                "Required before release",
                            ),
                            (
                                "Witness / inspection",
                                "Required release record not attached",
                                "Buyer / QA action",
                            ),
                        ],
                        (1.0, 2.25, 1.25),
                    ),
                    f"Related reference attachment: {item['reference_file']} reports catalogue/reference serial {item['reference_serial']}.",
                    f"The reference test for {item['reference_serial']} does NOT prove that the actual shipped serial {item['serial']} was tested.",
                    "The technical-file index includes the assembly drawing, electrical schematic, risk-assessment worksheet, operating manual, serial record and factory test reference. A serial-specific release report remains required.",
                    "No notified-body, market-surveillance, customs or external legal review is recorded in this document.",
                ),
            ),
            (
                "Responsible person and controlled sign-off",
                (
                    _table(
                        ("Sign-off field", "Entry"),
                        [
                            ("Responsible person", item["signature"]),
                            ("Technical-file custodian", "Mira Chen, Quality Manager"),
                            ("Signature", "Pending controlled issue"),
                            ("Place", "Ningbo, China"),
                            ("Date", "2026-11-18"),
                            ("Revision history", "Rev 1 - draft document-control copy"),
                        ],
                        (1.45, 2.05),
                    ),
                    "This draft identifies the intended declaration scope; it does not close the separate serial, witness, customs or delivery records.",
                ),
            ),
        ],
        organization=SUPPLIER.upper(),
        style="verification",
        footer=_common_footer("DECLARATION"),
    )


def _build_crate_inspection(folder):
    photo_rows = []
    for suffix, height, caption in (
        ("01", 144, "Closed crate and handling marks."),
        (
            "02",
            144,
            "Crate ID and lower edge. Treatment mark is not visible in this view.",
        ),
        ("03", 136, "Assembly serial plate before closure."),
    ):
        photo_id = f"{CRATE}-{suffix}"
        photo_rows.extend(
            (
                (
                    Image(
                        str(CRATE_PHOTOS / f"{photo_id}.jpg"),
                        335,
                        height,
                        kind="proportional",
                    ),
                ),
                (f"{photo_id} · {caption}",),
            )
        )
    contact_sheet = Table(photo_rows, colWidths=[380], hAlign="LEFT")
    _render(
        folder / "RA-26-204-crate-inspection.pdf",
        "RA-26-204 / WH-QA-147 / Rev 1",
        "Packing inspection record",
        [
            (
                "Inspection control and traceability",
                (
                    _control(
                        [
                            (
                                "Project / buyer / site",
                                "RA-26-204 / Rheinkai Anlagenbau GmbH / Duisburg, Germany",
                            ),
                            ("Crate ID", CRATE),
                            (
                                "Inspection date / place",
                                "2026-11-20 / Hualan Pump Systems Ltd., Ningbo",
                            ),
                            ("Inspector", "Mei Lin / Warehouse QA"),
                            (
                                "Assembly serial / model",
                                "HPS-E160-204 / HL-F160 electric main pump",
                            ),
                            (
                                "Packing scope",
                                "Solid-wood crate for the main pump drive train",
                            ),
                        ]
                    ),
                    COMPLETE_ASSEMBLY,
                    "The remaining order lines are retained in the buyer packet; this inspection record is limited to the identified crate and visible packing checks.",
                ),
            ),
            (
                "Crate, marking and preservation checks",
                (
                    _table(
                        ("Check", "Observed / recorded value", "Status"),
                        [
                            (
                                "Structure",
                                "Solid-wood panels, closed corners, screws tightened",
                                "Pass - visual",
                            ),
                            (
                                "Blocking",
                                "Non-slip blocking around drive train; no free movement",
                                "Pass - visual",
                            ),
                            (
                                "Moisture protection",
                                "Barrier film and desiccant pouch logged",
                                "Pass - record",
                            ),
                            (
                                "Handling marks",
                                "Lift arrows, centre-of-gravity mark and gross-weight field",
                                "Pass - mark",
                            ),
                            (
                                "Wood treatment",
                                "Treatment label not visible in the submitted photographs",
                                "Pending verification",
                            ),
                            ("Crate identity", CRATE, "Matched to packing list"),
                            (
                                "Gross weight / dimensions",
                                "Not recorded in source inspection",
                                "Pending logistics record",
                            ),
                        ],
                        (1.35, 2.35, 1.0),
                    ),
                    "The treatment label could not be read from the submitted photographs. Obtain the legible mark and supporting treatment record before packing release.",
                    "Photograph references: RA204-CR07-01 (closed crate), RA204-CR07-02 (lower crate panel), RA204-CR07-03 (serial plate). See the inspection contact sheet.",
                ),
            ),
            (
                "Release record and limitations",
                (
                    _table(
                        ("Release field", "Recorded value"),
                        [
                            (
                                "Packing disposition",
                                "Crate identity and construction recorded; treatment check remains open",
                            ),
                            ("First EU market placing", "2026-12-08"),
                            (
                                "Hydraulic performance",
                                "Not established by this packing inspection",
                            ),
                            (
                                "Integrated witness run",
                                "Buyer witness window remains open",
                            ),
                            ("Customs declarant", "Unresolved in the broker worksheet"),
                            ("Packing list", "RA-26-204-packing-list.pdf"),
                            ("Draft order", "RA-26-204-order-draft.pdf"),
                        ],
                        (1.45, 2.05),
                    ),
                    _signatures(
                        [
                            ("Inspector", "Mei Lin / Warehouse QA", "2026-11-20"),
                            (
                                "Warehouse release",
                                "____________________",
                                "Pending dispatch control",
                            ),
                            ("Document control", "____________________", "Open"),
                        ]
                    ),
                ),
            ),
            (
                "Inspection contact sheet",
                (contact_sheet,),
            ),
        ],
        organization=SUPPLIER.upper(),
        style="warehouse",
        footer=_common_footer("PACKING INSPECTION"),
    )


def _build_goods_receipt(folder):
    _render(
        folder / "TC-26-087-goods-receipt.pdf",
        "TC-26-087 / GRN-SG-261124 / Rev 1",
        "Goods receiving note",
        [
            (
                "Receiving control and order identity",
                (
                    _control(
                        [
                            ("Purchase order", "TC-26-087"),
                            ("Purchase order date", "2026-11-09"),
                            (
                                "Buyer / receiving site",
                                "Tembusu Controls Pte. Ltd. / Jurong North Process Campus, Singapore",
                            ),
                            ("Supplier", SUPPLIER),
                            ("Currency / order value", "SGD / SGD 110,400"),
                            ("Payment terms", "30 days from accepted final receipt"),
                            ("Receiving clerk", "Elaine Tan Su Lin"),
                            ("Document date", "2026-11-24"),
                        ]
                    ),
                    "Singapore handover: account file TC-FILE-26087; TradeNet coordination with Harbourline Customs Services Pte. Ltd..",
                    "Order quantity: 6 units across two releases of three cabinets.",
                    "Receiving note covers quantity and visible receipt only; commissioning and controller acceptance remain separate records.",
                ),
            ),
            (
                "Release-by-release quantity record",
                (
                    _table(
                        (
                            "Release",
                            "Receipt date",
                            "Quantity",
                            "Serial / package references",
                            "Condition",
                        ),
                        [
                            (
                                "Release 1",
                                "2026-11-17",
                                "3 units",
                                "C90-261117-01 to C90-261117-03",
                                "Cartons intact; count matched",
                            ),
                            (
                                "Release 2",
                                "2026-11-24",
                                "3 units",
                                "C90-261124-01 to C90-261124-03",
                                "Cartons intact; count matched",
                            ),
                        ],
                        (0.8, 1.0, 0.75, 1.9, 1.5),
                    ),
                    "Shipment line 1: three HL-C90 cabinets received 2026-11-17.",
                    "Shipment line 2: three HL-C90 cabinets received 2026-11-24.",
                    "Delivery reference: TC-26-087-delivery-release-1.pdf and TC-26-087-delivery-release-2.pdf.",
                    "Packing basis: double-wall cartons with molded polymer corners on plastic pallets.",
                    "Count check: 3 + 3 = 6 HL-C90 cabinets received against the purchase order quantity.",
                ),
            ),
            (
                "Receiving inspection and acknowledgement",
                (
                    _table(
                        ("Receiving check", "Recorded result", "Scope"),
                        [
                            (
                                "Quantity / model",
                                "Six HL-C90 cabinets received in full",
                                "Accepted",
                            ),
                            (
                                "External packaging",
                                "Cartons intact; no visible damage recorded",
                                "Accepted",
                            ),
                            (
                                "Labels / release paperwork",
                                "Matched to both release records",
                                "Accepted",
                            ),
                            (
                                "Internal wiring",
                                "Not inspected at receipt",
                                "Commissioning activity",
                            ),
                            (
                                "Alarm function",
                                "Not tested at receipt",
                                "Commissioning activity",
                            ),
                        ],
                        (1.35, 2.0, 1.0),
                    ),
                    "Receiving inspection disposition: Accepted and released to installation.",
                    "Manual cross-reference: HL-C90-english-operating-manual.pdf. Required interface: TB4.01/TB4.02 volt-free common alarm contact to the building-management system.",
                    _signatures(
                        [
                            ("Received by", "Elaine Tan Su Lin", "2026-11-24"),
                            (
                                "Recorded by",
                                "Lin Chen / supplier order coordination",
                                "2026-11-24",
                            ),
                            (
                                "Installation release",
                                "____________________",
                                "Follow-up commissioning record",
                            ),
                        ]
                    ),
                ),
            ),
        ],
        organization="TEMBUSU CONTROLS PTE. LTD.",
        style="warehouse",
        footer=_common_footer("GOODS RECEIPT"),
    )


def _build_performance_reference(folder, reference):
    item = DECLARATIONS[reference]
    measurement, bench = (
        (
            "HL-F160 measured water flow 258 gpm at 100 psi net pressure.",
            "Electric reference report E100 / bench A1; instrument set FM-20 / PT-07.",
        )
        if reference == "RA-26-204"
        else (
            "HL-F160D measured water flow 271 gpm at 110 psi net pressure.",
            "Diesel reference report D62 / bench B3; instrument set FM-24 / PT-11.",
        )
    )
    _render(
        folder / item["reference_file"],
        f"{reference} / REF-FAT / Rev 1",
        "Serial applicability reference",
        [
            (
                "Reference test identification",
                (
                    _control(
                        [
                            ("Project reference", reference),
                            ("Model", item["model"]),
                            ("Reference test serial", item["reference_serial"]),
                            ("Reference bench", bench),
                            ("Test fluid", "Clean water"),
                            (
                                "Record status",
                                "Reference observation for engineering comparison",
                            ),
                        ]
                    ),
                    measurement,
                    "This record identifies the source performance observation; it is not a shipment acceptance certificate.",
                ),
            ),
            (
                "Applicability boundary",
                (
                    _table(
                        ("Trace field", "Recorded value", "Applicability"),
                        [
                            (
                                "Reference serial",
                                item["reference_serial"],
                                "Catalogue / reference unit",
                            ),
                            (
                                "Actual order assembly serial",
                                item["serial"],
                                "Shipment record",
                            ),
                            (
                                "Serial comparison",
                                f"{item['reference_serial']} differs from {item['serial']}",
                                "Do not merge records",
                            ),
                            (
                                "Serial-specific factory report",
                                "Not attached",
                                "Required before shipment acceptance",
                            ),
                            (
                                "Witness record",
                                "Not attached",
                                "Required where applicable",
                            ),
                        ],
                        (1.35, 1.75, 1.6),
                    ),
                    f"The reference test for {item['reference_serial']} does NOT prove that the actual shipped serial {item['serial']} was tested.",
                    "The reference record does not close the import, declaration or delivery gaps.",
                ),
            ),
        ],
        organization=SUPPLIER.upper(),
        style="inspection",
        footer=_common_footer("PERFORMANCE REFERENCE"),
    )


def _build_quote(folder, reference):
    project = next(item for item in PROJECTS if item.reference == reference)
    trade, hs, application, packing, terms, requirement = SCOPE[reference]
    confirmed = reference == "TC-26-087"
    issue_date = "2026-11-04" if confirmed else "2026-11-29"
    currency = "SGD" if confirmed else "To be confirmed"
    prices = (
        {"HL-C90": 18400}
        if confirmed
        else {model: "Pending technical review" for model, _, _ in project.items}
    )
    _render(
        folder / f"{reference}-quote.pdf",
        f"{reference} / QUO-01 / Rev 1",
        "Quotation" if confirmed else "Quotation preparation worksheet",
        [
            (
                "Quotation control and parties",
                (
                    _control(
                        [
                            ("Quote reference", f"HPS-Q-{reference}"),
                            ("Issue date", issue_date),
                            (
                                "Status",
                                "Order-linked quotation"
                                if confirmed
                                else "Draft - technical and commercial inputs pending",
                            ),
                            ("Currency", currency),
                            ("Supplier", SUPPLIER),
                            ("Buyer", project.buyer),
                            (
                                "Buyer contact",
                                f"{CONTACTS[reference]} - {_email(reference)}",
                            ),
                            ("Delivery term", trade),
                        ]
                    ),
                    _parties(project),
                    _table(
                        ("Correspondence field", "Recorded value"),
                        [
                            ("From", "Lin Chen / supplier order coordination"),
                            ("To", f"{CONTACTS[reference]} / {project.buyer}"),
                            ("Subject", f"HPS-Q-{reference} - equipment quotation"),
                            (
                                "Validity",
                                "30 days from issue"
                                if confirmed
                                else "To be set after technical clarification",
                            ),
                        ],
                        (1.35, 2.15),
                    ),
                ),
            ),
            (
                "Equipment and price schedule",
                (
                    _line_table(project, prices, currency if confirmed else ""),
                    *_line_items(project),
                    _table(
                        ("Commercial field", "Recorded value", "Notes"),
                        [
                            (
                                "Equipment subtotal",
                                "SGD 110,400"
                                if confirmed
                                else "Pending technical review",
                                "Line quantity is carried from the RFQ",
                            ),
                            (
                                "Payment",
                                "30 days from accepted final receipt"
                                if confirmed
                                else "To be confirmed",
                                "No bank instructions in this record",
                            ),
                            ("Application", application, "Project use"),
                            ("Working HS", hs, "Confirm against shipped configuration"),
                            (
                                "Packing",
                                packing,
                                "Final dimensions and weights at release",
                            ),
                        ],
                        (1.15, 1.55, 1.55),
                    ),
                    f"Performance / document requirement: {requirement}",
                ),
            ),
            (
                "Conditions, exclusions and release documents",
                (
                    _table(
                        ("Condition", "Quotation entry"),
                        [
                            ("Commercial terms", terms),
                            (
                                "Delivery plan",
                                "Release 1: 3 cabinets on 2026-11-17; Release 2: 3 cabinets on 2026-11-24"
                                if confirmed
                                else "To be agreed after technical review",
                            ),
                            (
                                "Included documents",
                                "Operating manual, applicable test/reference record, packing list and declaration draft",
                            ),
                            (
                                "Excluded",
                                "Freight, insurance, duties, local installation and destination tax unless separately agreed",
                            ),
                            (
                                "Tax invoice",
                                "This quotation is not a tax invoice or payment demand",
                            ),
                        ],
                        (1.25, 3.0),
                    ),
                    "Serial-specific test reports and final packing details must be issued at release; a catalogue/reference test does not prove a different shipped serial.",
                ),
            ),
        ],
        organization=SUPPLIER.upper(),
        style="supplier",
        footer=_common_footer("QUOTATION"),
    )


def _build_order_confirmation(folder, reference):
    project = next(item for item in PROJECTS if item.reference == reference)
    confirmed = reference == "TC-26-087"
    if confirmed:
        order_rows = [
            ("Order reference", "TC-26-087"),
            ("Order date", "2026-11-09"),
            ("Quote reference", "HPS-Q-TC-26-087 / 2026-11-04"),
            ("Currency / order value", "SGD / SGD 110,400"),
            ("Payment", "30 days from accepted final receipt"),
            ("Status", "CONFIRMED - two releases of three cabinets"),
        ]
        prices, schedule = (
            {"HL-C90": 18400},
            [
                (
                    "Release 1",
                    "2026-11-17",
                    "3",
                    "C90-261117-01 to C90-261117-03",
                    "Received",
                ),
                (
                    "Release 2",
                    "2026-11-24",
                    "3",
                    "C90-261124-01 to C90-261124-03",
                    "Received",
                ),
            ],
        )
        note = "The accepted final receipt records both releases; the installation window remains a separate buyer confirmation."
    else:
        planned = "2026-12-08" if reference == "RA-26-204" else "2027-02-02"
        order_rows = [
            ("Draft reference", f"HPS-DRAFT-OC-{reference}"),
            ("Prepared date", "2026-11-29"),
            (
                "Quote status",
                "Quotation preparation worksheet / technical and commercial inputs pending",
            ),
            ("Currency / order value", "Pending commercial agreement"),
            ("Status", "DRAFT - technical and buyer review open"),
        ]
        prices, schedule = (
            {model: "Pending" for model, _, _ in project.items},
            [
                (
                    "Planned first EU placing",
                    planned,
                    "-",
                    "Not a shipment date",
                    "Planning field",
                )
            ],
        )
        note = "No dispatch date, freight cutoff or arrival is recorded. The packet remains subject to the technical and destination-party actions below."
    _render(
        folder
        / (
            f"{reference}-order-confirmation.pdf"
            if confirmed
            else f"{reference}-order-draft.pdf"
        ),
        f"{reference} / OC-01 / Rev 1",
        "Order acknowledgement" if confirmed else "Draft order worksheet",
        [
            (
                "Order control and parties",
                (
                    _control(order_rows),
                    _parties(project),
                    _table(
                        ("Correspondence field", "Recorded value"),
                        [
                            ("From", "Lin Chen / supplier order coordination"),
                            ("To", f"{CONTACTS[reference]} / {project.buyer}"),
                            ("Subject", f"{reference} order acknowledgement"),
                            ("Delivery term", SCOPE[reference][0]),
                        ],
                        (1.35, 2.15),
                    ),
                ),
            ),
            (
                "Line quantities and release schedule",
                (
                    _line_table(project, prices, "SGD" if confirmed else ""),
                    *_line_items(project),
                    _table(
                        (
                            "Release",
                            "Date / planning field",
                            "Qty",
                            "Package or evidence reference",
                            "Status",
                        ),
                        schedule,
                        (0.9, 1.15, 0.55, 1.6, 1.05),
                    ),
                    note,
                ),
            ),
            (
                "Release conditions and acknowledgement",
                (
                    _table(
                        ("Release condition", "Current record", "Owner"),
                        [
                            (
                                "Technical requirement",
                                SCOPE[reference][5],
                                "Engineering / buyer",
                            ),
                            (
                                "Serial record",
                                "Required before controlled release",
                                "Supplier warehouse",
                            ),
                            (
                                "Packing list",
                                "Required after package checks",
                                "Supplier warehouse",
                            ),
                            (
                                "Customs parties",
                                "Importer / identifier / declarant fields remain open"
                                if not confirmed
                                else "Singapore account and TradeNet contact recorded; UEN verification pending",
                                "Buyer / broker",
                            ),
                            (
                                "Witness / inspection",
                                NEXT_STEPS[reference],
                                "Buyer / QA",
                            ),
                        ],
                        (1.3, 2.0, 0.9),
                    ),
                    _signatures(
                        [
                            (
                                "Supplier acknowledgement",
                                "Lin Chen / supplier order coordination"
                                if confirmed
                                else "____________________",
                                "2026-11-09" if confirmed else "Pending",
                            ),
                            (
                                "Buyer acknowledgement",
                                "Elaine Tan Su Lin"
                                if confirmed
                                else "____________________",
                                "2026-11-09" if confirmed else "Pending",
                            ),
                            (
                                "Change control",
                                "____________________",
                                "Revision required for any model, quantity or date change",
                            ),
                        ]
                    ),
                ),
            ),
        ],
        organization=SUPPLIER.upper(),
        style="verification",
        footer=_common_footer("ORDER ACKNOWLEDGEMENT"),
    )


def _build_commercial_invoice_draft(folder, reference):
    project = next(item for item in PROJECTS if item.reference == reference)
    trade, hs, application, packing, _, _ = SCOPE[reference]
    linked = reference == "TC-26-087"
    currency, prices = (
        ("SGD", {"HL-C90": 18400})
        if linked
        else ("Pending", {model: "Pending" for model, _, _ in project.items})
    )
    _render(
        folder / f"{reference}-commercial-invoice-draft.pdf",
        f"{reference} / INV-DRAFT / Rev 1",
        "Draft commercial invoice",
        [
            (
                "Invoice control and parties",
                (
                    _control(
                        [
                            ("Invoice reference", f"HPS-DRAFT-INV-{reference}"),
                            ("Issue status", "Draft - not an issued customs invoice"),
                            (
                                "Order / RFQ basis",
                                "TC-26-087 order dated 2026-11-09"
                                if linked
                                else f"{reference} RFQ - no confirmed order in this document",
                            ),
                            ("Seller / origin", f"{SUPPLIER} / China"),
                            (
                                "Buyer / destination",
                                f"{project.buyer} / {project.country}",
                            ),
                            ("Currency", currency),
                            ("Delivery term", trade),
                        ]
                    ),
                    _parties(project),
                    "DRAFT PRO FORMA - NOT AN ISSUED CUSTOMS INVOICE",
                ),
            ),
            (
                "Goods and declared value schedule",
                (
                    _line_table(project, prices, currency if linked else ""),
                    *_line_items(project),
                    _table(
                        ("Invoice field", "Recorded value", "Status"),
                        [
                            (
                                "Quantity",
                                f"{_quantity(project)} units",
                                "Matches RFQ / order-linked quantity",
                            ),
                            (
                                "Equipment subtotal",
                                "SGD 110,400" if linked else "Pending technical review",
                                "No tax or freight included",
                            ),
                            (
                                "Payment",
                                "30 days from accepted final receipt"
                                if linked
                                else "Pending commercial agreement",
                                "No bank instructions",
                            ),
                            ("Working HS", hs, "Confirm actual shipped configuration"),
                            (
                                "Country of origin",
                                "China",
                                "Supplier-origin field; evidence not attached",
                            ),
                        ],
                        (1.25, 1.8, 1.25),
                    ),
                ),
            ),
            (
                "Packing, customs and issue conditions",
                (
                    _table(
                        ("Field", "Current entry", "Open action"),
                        [
                            (
                                "Packing reference",
                                packing,
                                "Issue final dimensions and weights at release",
                            ),
                            (
                                "Importer / identifier",
                                "Singapore account TC-FILE-26087; UEN verification pending"
                                if linked
                                else "Not provided",
                                "Buyer / broker",
                            ),
                            (
                                "Declarant",
                                "Harbourline Customs Services Pte. Ltd."
                                if linked
                                else "Not nominated",
                                "Permit or broker record",
                            ),
                            (
                                "Transport document",
                                "Pending carrier handoff",
                                "Logistics",
                            ),
                            (
                                "Issue condition",
                                "Replace with responsible commercial team's controlled document before shipment",
                                "Document control",
                            ),
                        ],
                        (1.35, 1.85, 1.1),
                    ),
                    "Singapore handover uses the UEN and TradeNet coordination fields above; an EU EORI is not applicable to this Singapore route."
                    if linked
                    else "Destination importer identifier and customs declarant remain unresolved in the broker worksheet.",
                    "No external customs or registry result is claimed by this draft.",
                    _signatures(
                        [
                            (
                                "Prepared by",
                                "Lin Chen / supplier order coordination",
                                "2026-11-29",
                            ),
                            (
                                "Commercial issuer",
                                "____________________",
                                "Pending controlled issue",
                            ),
                            ("Customs review", "____________________", "Not recorded"),
                        ]
                    ),
                ),
            ),
        ],
        organization=SUPPLIER.upper(),
        style="broker",
        footer=_common_footer("DRAFT INVOICE"),
    )


def _build_delivery_release(folder, reference, release_no, date, quantity, serials):
    project = next(item for item in PROJECTS if item.reference == reference)
    _render(
        folder / f"{reference}-delivery-release-{release_no}.pdf",
        f"{reference} / DR-{release_no} / Rev 1",
        f"Delivery release {release_no}",
        [
            (
                "Release control and handoff parties",
                (
                    _control(
                        [
                            ("Project reference", reference),
                            ("Buyer", project.buyer),
                            ("Release number / date", f"{release_no} / {date}"),
                            (
                                "Product / quantity",
                                f"{project.items[0][0]} / {quantity} units",
                            ),
                            ("Trade term", SCOPE[reference][0]),
                            ("Release scope", "Quantity and package handoff only"),
                        ]
                    ),
                    _table(
                        ("Handoff field", "Entry"),
                        [
                            ("Released by", "Lin Chen / supplier logistics"),
                            ("Received by", "Elaine Tan Su Lin / Tembusu Controls"),
                            (
                                "Carrier / waybill",
                                "Not reproduced in this release copy",
                            ),
                            (
                                "Import coordination",
                                "UEN TC-FILE-26087 / TradeNet contact recorded",
                            ),
                        ],
                        (1.35, 2.15),
                    ),
                ),
            ),
            (
                "Package and serial record",
                (
                    _table(
                        (
                            "Package",
                            "Model",
                            "Quantity",
                            "Serial / label reference",
                            "Condition",
                        ),
                        [
                            [
                                f"{release_no}-01",
                                project.items[0][0],
                                str(quantity),
                                serials,
                                "External packaging intact",
                            ]
                        ],
                        (0.8, 0.85, 0.65, 2.05, 1.05),
                    ),
                    "Packing list cross-reference: quantities and labels are to be checked against the carrier handoff.",
                    "This release is not a destination customs filing or hydraulic acceptance test.",
                ),
            ),
            (
                "Acknowledgement",
                (
                    _signatures(
                        [
                            ("Supplier release", "Lin Chen / supplier logistics", date),
                            ("Buyer receipt", "Elaine Tan Su Lin", date),
                            (
                                "Installation acceptance",
                                "____________________",
                                "Separate commissioning record",
                            ),
                        ]
                    ),
                ),
            ),
        ],
        organization=SUPPLIER.upper(),
        style="warehouse",
        footer=_common_footer("DELIVERY RELEASE"),
    )


def _build_packing_list(folder, reference):
    project = next(item for item in PROJECTS if item.reference == reference)
    if reference == "RA-26-204":
        packages = [
            (
                "RA204-CR07",
                "HL-F160 drive train",
                "1",
                "HPS-E160-204",
                "Solid wood crate / treatment record pending",
            ),
            (
                "Open",
                "HL-F160 main pump",
                "1",
                "HPS-E160-205",
                "Physical package mapping pending",
            ),
            (
                "Open",
                "HL-J25 jockey pump",
                "1",
                "HPS-J25-204",
                "Physical package mapping pending",
            ),
            (
                "Open",
                "HL-J25 jockey pump",
                "1",
                "HPS-J25-205",
                "Physical package mapping pending",
            ),
        ]
        packing, status = (
            "Solid-wood crate RA204-CR07; legible treatment mark and record pending.",
            "Draft packing list - crate inspection recorded; remaining package fields open",
        )
    else:
        packages = [
            (
                "Open",
                "HL-F160D complete assembly",
                "1",
                "HPS-D160-063 - nameplate verification pending",
                "Welded steel transport frame",
            )
        ]
        packing, status = (
            "Welded steel transport frame with non-wood blocking; no solid-wood crate in the stated package.",
            "Draft packing list - frame and serial fields open pending inspection",
        )
    _render(
        folder / f"{reference}-packing-list.pdf",
        f"{reference} / PL-01 / Rev 1",
        "Packing list",
        [
            (
                "Packing list, logistics and release record",
                (
                    _control(
                        [
                            ("Packing list reference", f"HPS-PL-{reference}"),
                            ("Issue status", status),
                            (
                                "Buyer / destination",
                                f"{project.buyer} / {project.site}, {project.country}",
                            ),
                            ("Supplier / origin", f"{SUPPLIER} / Ningbo, China"),
                            ("Packing basis", packing),
                            ("Trade term", SCOPE[reference][0]),
                        ]
                    ),
                    _table(
                        (
                            "Package",
                            "Description",
                            "Qty",
                            "Serial / label",
                            "Packing method",
                        ),
                        packages,
                        (0.8, 1.35, 0.45, 1.5, 1.35),
                    ),
                    f"Total packed quantity planned: {_quantity(project)} units.",
                    _table(
                        ("Logistics field", "Entry", "Owner / status"),
                        [
                            (
                                "Gross weight",
                                "____________________",
                                "Warehouse - pending",
                            ),
                            (
                                "Dimensions",
                                "____________________",
                                "Warehouse - pending",
                            ),
                            (
                                "Carrier / waybill",
                                "____________________",
                                "Logistics - pending",
                            ),
                            (
                                "Importer / declarant",
                                "Not provided / not nominated",
                                "Buyer / broker",
                            ),
                        ],
                        (1.35, 2.0, 1.05),
                    ),
                    _signatures(
                        [
                            ("Prepared by", "____________________", "2026-11-29"),
                            (
                                "Packing inspector",
                                "____________________",
                                "Pending actual packing inspection",
                            ),
                            (
                                "Warehouse release",
                                "____________________",
                                "Not released in this record",
                            ),
                        ]
                    ),
                ),
            ),
        ],
        organization=SUPPLIER.upper(),
        style="warehouse",
        footer=_common_footer("PACKING LIST"),
    )


def build(folder: Path):
    folder.mkdir(parents=True, exist_ok=True)
    for project in PROJECTS:
        _build_procurement_brief(folder, project)
        _build_buyer_verification(folder, project)
        _build_broker_worksheet(folder, project, "market_export")
        _build_broker_worksheet(folder, project, "market_import")
    _build_nk_flow_verification(folder)
    _build_hlc90_manual(folder)
    _build_declaration(folder, "RA-26-204")
    _build_declaration(folder, "LP-26-063")
    _build_crate_inspection(folder)
    _build_goods_receipt(folder)
    for reference in ("TC-26-087", "RA-26-204", "LP-26-063"):
        _build_quote(folder, reference)
        _build_order_confirmation(folder, reference)
        _build_commercial_invoice_draft(folder, reference)
    _build_delivery_release(
        folder, "TC-26-087", "1", "2026-11-17", 3, "C90-261117-01 to C90-261117-03"
    )
    _build_delivery_release(
        folder, "TC-26-087", "2", "2026-11-24", 3, "C90-261124-01 to C90-261124-03"
    )
    _build_packing_list(folder, "RA-26-204")
    _build_packing_list(folder, "LP-26-063")
    _build_performance_reference(folder, "RA-26-204")
    _build_performance_reference(folder, "LP-26-063")


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    build(parser.parse_args().output)
