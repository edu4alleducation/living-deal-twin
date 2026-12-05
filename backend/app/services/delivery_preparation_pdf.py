"""Commercial invoice and packing list from a frozen dispatch issue."""

from decimal import Decimal
from io import BytesIO
from typing import Literal

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import LongTable, Paragraph, SimpleDocTemplate, Spacer, TableStyle

from app.services.delivery_preparation_models import DispatchIssue
from app.services.sales_quote_pdf import _runs

DocumentKind = Literal["invoice", "packing-list"]
TITLES = {"invoice": "Commercial Invoice", "packing-list": "Packing List"}


def _plain(value) -> str:
    return format(value.normalize(), "f") if isinstance(value, Decimal) else str(value or "—")


def _money(value: Decimal | None) -> str:
    if value is None:
        return "—"
    digits = 2 if value == value.quantize(Decimal("0.01")) else 3
    return f"{value:,.{digits}f}"


def render(issue: DispatchIssue, kind: DocumentKind) -> bytes:
    shipment = issue.shipment
    packing = kind == "packing-list"
    title = TITLES[kind]
    ref = f"{issue.reference}-{'PL' if packing else 'CI'}"
    stream = BytesIO()
    doc = SimpleDocTemplate(
        stream, pagesize=A4, leftMargin=42, rightMargin=42, topMargin=44, bottomMargin=55,
        title=f"{title} | {ref}", author=issue.seller, invariant=True,
    )
    body = ParagraphStyle("body", fontName="Times-Roman", fontSize=10, leading=13)
    heading = ParagraphStyle("heading", parent=body, fontName="Times-Bold", fontSize=21, leading=25)
    strong = ParagraphStyle("strong", parent=body, fontName="Times-Bold")
    small = ParagraphStyle("small", parent=body, fontSize=9, leading=11)
    right = ParagraphStyle("right", parent=small, alignment=2)

    def p(text, style=body):
        content = "<br/>".join(_runs(line, style.fontName) for line in _plain(text).splitlines())
        return Paragraph(content, style)

    def table(rows, widths, *, header=False):
        result = LongTable(rows, colWidths=widths, repeatRows=int(header), hAlign="LEFT")
        result.setStyle(TableStyle([
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("TOPPADDING", (0, 0), (-1, -1), 7),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#ececec") if header else colors.white),
            ("LINEBELOW", (0, 0), (-1, -1), 0.35, colors.HexColor("#bcbcbc")),
        ]))
        return result

    story = [
        p(issue.seller, strong), p(shipment.seller_address),
        Spacer(1, 16), p(title, heading), Spacer(1, 4),
        p(f"{'Packing list no.' if packing else 'Invoice no.'} {ref}  |  {issue.issued_on.isoformat()}"),
    ]
    if issue.provisional:
        story.append(p("Draft for verification", strong))
    control = [
        ("Buyer", issue.buyer + (f"\n{shipment.buyer_address}" if shipment.buyer_address else "")),
        ("Consignee", shipment.consignee),
        ("Purchase order", shipment.order_reference),
        ("Quotation", issue.quotation_reference),
        ("Shipment batch", issue.release_number),
        ("Dispatch date", shipment.dispatch_date),
        ("Delivery terms", " ".join(filter(None, [shipment.delivery_term, shipment.delivery_place]))),
    ]
    control.append(("Commercial invoice" if packing else "Payment terms",
                    f"{issue.reference}-CI" if packing else shipment.payment_terms))
    story.extend([Spacer(1, 8), table([[p(label, strong), p(value)] for label, value in control if value],
                                     [129, doc.width - 129]), Spacer(1, 14)])
    if packing:
        descriptions = {line.sku.upper(): line.description for line in shipment.lines}
        rows = [[p(label, strong) for label in (
            "Package mark / type", "Contents", "Qty", "L × W × H (cm)", "Net / gross (kg)",
        )]]
        for package in shipment.packages:
            dimensions = " × ".join(_plain(value) for value in (package.length_cm, package.width_cm, package.height_cm))
            weights = f"{_plain(package.net_kg)} / {_plain(package.gross_kg)}"
            for index, item in enumerate(package.items):
                description = item.description or descriptions.get(item.sku.upper(), "")
                goods = " · ".join(filter(None, [item.sku, description]))
                rows.append([p(f"{package.mark}\n{package.kind}" if not index else " ", small),
                             p(goods, small), p(item.quantity, right),
                             p(dimensions if not index else " ", small), p(weights if not index else " ", right)])
        story.append(table(rows, [109, doc.width - 326, 39, 92, 86], header=True))
        story.extend([Spacer(1, 10), p(f"Total packages: {len(shipment.packages)}", strong)])
        if shipment.packages and all(package.net_kg is not None and package.gross_kg is not None for package in shipment.packages):
            net = sum(package.net_kg for package in shipment.packages)
            gross = sum(package.gross_kg for package in shipment.packages)
            story.append(p(f"Total net weight: {_plain(net)} kg   |   Total gross weight: {_plain(gross)} kg"))
    else:
        rows = [[p(label, strong) for label in ("Model / description", "HS / origin", "Qty", "Unit price", "Amount")]]
        for line in shipment.lines:
            amount = line.unit_price * line.quantity if line.unit_price is not None else None
            rows.append([p(f"{line.sku}\n{line.description}", small),
                         p("\n".join(filter(None, [line.hs_code, line.origin])), small),
                         p(line.quantity, right), p(_money(line.unit_price), right), p(_money(amount), right)])
        if shipment.lines and all(line.unit_price is not None for line in shipment.lines):
            total = sum(line.unit_price * line.quantity for line in shipment.lines)
            rows.append([p("Total", strong), p(shipment.currency, strong), p(" "), p(" "), p(_money(total), right)])
        story.append(table(rows, [doc.width - 251, 67, 34, 75, 75], header=True))
        story.extend([Spacer(1, 12), p(f"Packing list: {issue.reference}-PL", small)])

    def footer(canvas: Canvas, _document):
        canvas.setStrokeColor(colors.HexColor("#bcbcbc"))
        canvas.line(42, 43, A4[0] - 42, 43)
        canvas.setFont("Times-Roman", 9)
        canvas.drawString(42, 29, ref)
        canvas.drawRightString(A4[0] - 42, 29, str(canvas.getPageNumber()))

    doc.build(story, onFirstPage=footer, onLaterPages=footer)
    return stream.getvalue()
