"""Build the accepted-order baseline records for the scheduled portfolio.

These files are deliberately separate from the RFQ/review packet.  The
scheduled baseline contains accepted equipment orders for Singapore, Duisburg,
and the Le Havre project, while the replay builder keeps the latter two cases
under technical and destination review.
"""

from demo_pdf import make_pdf, table
from demo_portfolio_data import PROJECTS

SUPPLIER = "Hualan Pump Systems Demo Ltd."
SUPPLIER_ADDRESS = "7 Example Works Road, Ningbo, China"
ORDERS = {
    "TC-26-087": {
        "quote_date": "2026-11-04",
        "order_date": "2026-11-09",
        "currency": "SGD",
        "prices": {"HL-C90": 18400},
        "trade": "FCA Ningbo freight terminal",
        "payment": "30 days from accepted final receipt",
        "contact": "Elaine Tan Su Lin",
        "delivery": "Two releases of three cabinets; planned receipt dates 17 and 24 November 2026 at Jurong plant.",
    },
    "RA-26-204": {
        "quote_date": "2026-11-12",
        "order_date": "2026-11-18",
        "currency": "EUR",
        "prices": {"HL-F160": 8200, "HL-J25": 740},
        "trade": "FCA Ningbo freight terminal",
        "payment": "30 percent advance; 70 percent against the agreed shipment document pack",
        "contact": "Klara Steinbach",
        "delivery": "Buyer-requested arrival planning deadline: 4 December 2026, 17:00 China Standard Time (10:00 CET). The buyer arranges the international carriage after FCA handover.",
    },
    "LP-26-063": {
        "quote_date": "2026-11-14",
        "order_date": "2026-11-20",
        "currency": "EUR",
        "prices": {"HL-F160D": 14800},
        "trade": "CPT Le Havre terminal",
        "payment": "30 percent advance; 70 percent against the agreed shipment document pack",
        "contact": "Lucie Delmare, Le Havre project coordination for Rheinkai",
        "delivery": "Inspection bench held for 2 December 2026, 13:00-15:00 China Standard Time (06:00-08:00 CET). Dispatch follows the actual release and recorded freight handoff.",
    },
}


def _footer(kind):
    return f"SIMULATED FILE  /  ACCEPTED ORDER BASELINE /  {kind}  /  Internal record; no external approval or payment instruction"


def _control(rows):
    return table(("Document field", "Recorded value"), rows, widths=(1.2, 2.3))


def _parties(project):
    return table(
        ("Party field", "Recorded value"),
        [
            ("Buyer", project.buyer),
            ("Destination site", f"{project.site}, {project.country}"),
            ("Buyer contact", ORDERS[project.reference]["contact"]),
            ("Supplier", SUPPLIER),
            ("Supplier address", SUPPLIER_ADDRESS),
            (
                "Supplier contact",
                "Lin Chen - order coordination - supply@hualan.example",
            ),
        ],
        widths=(1.35, 2.15),
    )


def _lines(project, order):
    rows = []
    for number, (model, quantity, description) in enumerate(project.items, 1):
        unit = order["prices"][model]
        rows.append(
            [
                str(number),
                model,
                str(quantity),
                description,
                f"{order['currency']} {unit:,.2f}",
                f"{order['currency']} {unit * quantity:,.2f}",
            ]
        )
    return table(
        ("Line", "Model", "Qty", "Description", "Unit price", "Line amount"),
        rows,
        widths=(0.4, 0.75, 0.45, 2.0, 0.9, 0.95),
    )


def _signatures(rows):
    return table(
        ("Role", "Name / signature", "Date / status"), rows, widths=(1.05, 1.45, 1.15)
    )


def build_scheduled_order_documents(folder):
    for project in PROJECTS:
        if project.reference not in ORDERS:
            continue
        ref = project.reference
        order = ORDERS[ref]
        total = sum(
            order["prices"][model] * quantity for model, quantity, _ in project.items
        )
        make_pdf(
            folder / f"{ref}-accepted-quotation.pdf",
            f"HPS-Q-{ref} / Rev 1",
            "Accepted commercial quotation",
            [
                (
                    "Quotation control and equipment schedule",
                    (
                        _control(
                            [
                                ("Quote reference", f"HPS-Q-{ref}"),
                                ("Quote date", order["quote_date"]),
                                (
                                    "Accepted under order",
                                    f"{ref} dated {order['order_date']}",
                                ),
                                ("Status", "Accepted equipment quotation"),
                                ("Currency", order["currency"]),
                                (
                                    "Equipment subtotal",
                                    f"{order['currency']} {total:,.2f}",
                                ),
                            ]
                        ),
                        _parties(project),
                        _lines(project, order),
                        f"Equipment subtotal: {order['currency']} {total:,.2f}.",
                    ),
                ),
                (
                    "Commercial terms and release requirements",
                    (
                        table(
                            ("Commercial field", "Agreed entry"),
                            [
                                ("Trade term", order["trade"]),
                                ("Payment", order["payment"]),
                                ("Delivery / inspection", order["delivery"]),
                                ("Technical scope", project.specification),
                                (
                                    "Exclusions",
                                    "Freight, insurance, duties, destination tax and site installation are excluded from the equipment subtotal unless separately agreed.",
                                ),
                                (
                                    "Release documents",
                                    "Packing list, applicable test record, declaration and the buyer's required inspection records",
                                ),
                            ],
                            widths=(1.35, 2.15),
                        ),
                        "The acceptance covers the listed equipment quantities and commercial terms. The technical and inspection conditions in the enquiry remain in force.",
                        _signatures(
                            [
                                (
                                    "Supplier quotation",
                                    "Lin Chen / order coordination",
                                    order["quote_date"],
                                ),
                                (
                                    "Buyer acceptance",
                                    order["contact"],
                                    order["order_date"],
                                ),
                                (
                                    "Controlled revision",
                                    "____________________",
                                    "Required for any model or quantity change",
                                ),
                            ]
                        ),
                    ),
                ),
            ],
            organization=SUPPLIER.upper(),
            style="supplier",
            page_breaks=False,
            footer=_footer("ACCEPTED QUOTATION"),
        )
        make_pdf(
            folder / f"{ref}-purchase-confirmation.pdf",
            f"{ref} / PO-ACK / Issue 1",
            "Purchase confirmation and acceptance record",
            [
                (
                    "Order acknowledgement and line record",
                    (
                        _control(
                            [
                                ("Order reference", ref),
                                ("Order date", order["order_date"]),
                                (
                                    "Quote reference",
                                    f"HPS-Q-{ref} / {order['quote_date']}",
                                ),
                                ("Status", "Accepted equipment order"),
                                (
                                    "Currency / equipment value",
                                    f"{order['currency']} {total:,.2f}",
                                ),
                                ("Transport term", order["trade"]),
                            ]
                        ),
                        _parties(project),
                        _lines(project, order),
                    ),
                ),
                (
                    "Buyer acceptance correspondence",
                    (
                        table(
                            ("Correspondence field", "Recorded value"),
                            [
                                ("From", order["contact"]),
                                ("To", "Lin Chen / Hualan Pump Systems Demo Ltd."),
                                ("Date", order["order_date"]),
                                ("Subject", f"{ref} order acceptance"),
                                ("Delivery record", order["delivery"]),
                            ],
                            widths=(1.2, 2.3),
                        ),
                        f"We accept quotation HPS-Q-{ref} Rev 1 for the listed quantities and commercial terms. Please retain project reference {ref} on the equipment and packing records. The technical and inspection conditions in the enquiry remain in force. Send any configuration or release-timing change for review before dispatch.",
                        _signatures(
                            [
                                (
                                    "Buyer acceptance",
                                    order["contact"],
                                    order["order_date"],
                                ),
                                (
                                    "Supplier acknowledgement",
                                    "Lin Chen / order coordination",
                                    order["order_date"],
                                ),
                                (
                                    "Document control",
                                    "____________________",
                                    "Retain with order packet",
                                ),
                            ]
                        ),
                    ),
                ),
                (
                    "Release conditions and handoff notes",
                    (
                        table(
                            ("Release item", "Recorded requirement", "Current record"),
                            [
                                (
                                    "Equipment",
                                    "Model and quantity as quoted",
                                    "Accepted",
                                ),
                                ("Payment", order["payment"], "Read with order terms"),
                                (
                                    "Inspection",
                                    "Buyer / QA evidence where specified",
                                    "Retain with release",
                                ),
                                (
                                    "Packing",
                                    "Package and serial mapping",
                                    "Issue before handoff",
                                ),
                                (
                                    "Carrier / customs",
                                    "Separate logistics and customs documents",
                                    "Not replaced by this confirmation",
                                ),
                            ],
                            widths=(1.1, 2.0, 1.0),
                        ),
                        "This account record contains no banking instructions. Payment status, carrier release and customs filing must be read from their own controlled records.",
                    ),
                ),
            ],
            organization=project.buyer.upper(),
            style="buyer",
            page_breaks=False,
            footer=_footer("PURCHASE CONFIRMATION"),
        )
        if ref == "RA-26-204":
            _inspection_change(folder, project)
        elif ref == "LP-26-063":
            _inspection_plan(folder, project)


def _inspection_change(folder, project):
    make_pdf(
        folder / "RA-26-204-inspection-correspondence.pdf",
        "RA-26-204 / WIT-CHANGE-01",
        "Buyer witness appointment change",
        [
            (
                "Buyer correspondence",
                (
                    _control(
                        [
                            ("From", "Klara Steinbach / Rheinkai Anlagenbau GmbH"),
                            ("To", "Lin Chen / Hualan Pump Systems Demo Ltd."),
                            ("Date received", "28 November 2026"),
                            ("Subject", "RA-26-204 onsite witness appointment"),
                            (
                                "Priority",
                                "Action required before arrival planning deadline",
                            ),
                        ]
                    ),
                    "Our engineer's travel has changed and they cannot attend the reserved Ningbo bench window on 1 December, 09:00-11:00 China Standard Time. We require an onsite witness of the integrated pump run and do not accept a video session as a substitute. Please propose a different available onsite appointment.",
                    "The arrival planning deadline remains 4 December, 17:00 China Standard Time (10:00 CET). The buyer and supplier must recheck carriage after agreeing a new inspection. No replacement appointment is confirmed by this message.",
                ),
            ),
            (
                "Appointment status and action owners",
                (
                    table(
                        ("Issue", "Recorded status"),
                        [
                            (
                                "Original appointment",
                                "1 December 09:00-11:00 China Standard Time",
                            ),
                            ("Video substitute", "Declined by buyer"),
                            ("Replacement onsite slot", "Not agreed"),
                            (
                                "Other bench booking",
                                "Le Havre has a separate held window; do not displace it automatically",
                            ),
                            (
                                "Arrival planning deadline",
                                "4 December 2026, 17:00 China Standard Time (10:00 CET)",
                            ),
                            (
                                "Action owner",
                                "Buyer contact and supplier scheduling coordinator",
                            ),
                        ],
                        widths=(1.35, 2.15),
                    ),
                    _signatures(
                        [
                            ("Buyer sender", "Klara Steinbach", "28 November 2026"),
                            (
                                "Supplier response",
                                "____________________",
                                "New slot not confirmed",
                            ),
                            (
                                "Carriage check",
                                "____________________",
                                "After appointment agreement",
                            ),
                        ]
                    ),
                ),
            ),
        ],
        organization=project.buyer.upper(),
        style="buyer",
        page_breaks=False,
        footer=_footer("WITNESS CORRESPONDENCE"),
    )


def _inspection_plan(folder, project):
    make_pdf(
        folder / "LP-26-063-inspection-plan.pdf",
        "LP-26-063 / ITP-01 / Rev A",
        "Diesel package inspection and handoff plan",
        [
            (
                "Inspection plan control",
                (
                    _control(
                        [
                            (
                                "Buyer / destination",
                                "Rheinkai Anlagenbau GmbH / Le Havre, France",
                            ),
                            ("Order reference / date", "LP-26-063 / 20 November 2026"),
                            ("Plan issued", "26 November 2026"),
                            ("Project coordination", "Lucie Delmare"),
                            (
                                "Held appointment",
                                "2 December 2026, 13:00-15:00 China Standard Time (06:00-08:00 CET)",
                            ),
                            (
                                "Status",
                                "Appointment held; actual inspection record not supplied",
                            ),
                        ]
                    ),
                    "This is a planned appointment, not a record of a completed test. Dispatch follows the actual release and recorded freight handoff.",
                ),
            ),
            (
                "Release checks and evidence inputs",
                (
                    "Required duty: at least 265 gpm at 110 psi net pressure. Reference serial D160-062 is a different unit; retain the shipment's own inspected build record.",
                    table(
                        ("Release item", "Required entry", "Current status"),
                        [
                            (
                                "Pump / engine",
                                "Record both actual nameplate serials",
                                "Unknown - awaiting inspection",
                            ),
                            (
                                "Run duration",
                                "Record start, stop and elapsed time",
                                "Unknown - awaiting inspection",
                            ),
                            (
                                "Alarm checks",
                                "Record controller alarms and contact response",
                                "Unknown - awaiting inspection",
                            ),
                            (
                                "Measured duty",
                                "Record flow, net pressure and instrument identifiers",
                                "Unknown - awaiting inspection",
                            ),
                            (
                                "Release",
                                "Buyer / QA disposition and freight handoff",
                                "Not released",
                            ),
                        ],
                        widths=(1.0, 2.0, 1.0),
                    ),
                    "The order's first EU market-placement plan remains 2 February 2027. Inspection, dispatch, import and market-placement dates are separate records.",
                    _signatures(
                        [
                            (
                                "Buyer coordinator",
                                "Lucie Delmare",
                                "Held window 2 December 2026",
                            ),
                            (
                                "Supplier inspection lead",
                                "____________________",
                                "Pending",
                            ),
                            (
                                "Buyer / QA disposition",
                                "____________________",
                                "Pending actual inspection",
                            ),
                            ("Freight handoff", "____________________", "Not released"),
                        ]
                    ),
                ),
            ),
        ],
        organization=SUPPLIER.upper(),
        style="inspection",
        page_breaks=False,
        footer=_footer("INSPECTION PLAN"),
    )
