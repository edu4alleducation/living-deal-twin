"""Commercial invoice and packing list from a frozen dispatch issue."""

from decimal import Decimal
from io import BytesIO
from typing import Literal

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.utils import ImageReader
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


def render(issue: DispatchIssue, kind: DocumentKind, *, logo: bytes | None = None) -> bytes:
    shipment = issue.shipment
    packing = kind == "packing-list"
    title = TITLES[kind]
    ref = f"{issue.reference}-{'PL' if packing else 'CI'}"
    stream = BytesIO()
    doc = SimpleDocTemplate(
        stream, pagesize=A4, leftMargin=42, rightMargin=42, topMargin=112, bottomMargin=55,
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
        p(title, heading), Spacer(1, 6),
        p(f"{'Packing list no.' if packing else 'Invoice no.'} {ref}", strong),
        p(f"Issue date: {issue.issued_on.isoformat()}", small),
    ]
    if issue.provisional:
        story.append(p("Draft for verification", strong))
    control = [
        ("Seller / exporter", f"{issue.seller}\n{shipment.seller_address}"),
        ("Buyer / bill to", issue.buyer + (f"\n{shipment.buyer_address}" if shipment.buyer_address else "")),
        ("Consignee", shipment.consignee),
        ("Shipper", shipment.shipper),
        ("Exporter registration", "" if packing else shipment.seller_tax_id),
        ("Importer registration", "" if packing else shipment.buyer_tax_id),
        ("Purchase order", shipment.order_reference),
        ("Quotation", issue.quotation_reference),
        ("Shipment batch", issue.release_number),
        ("Dispatch date", shipment.dispatch_date),
        ("Ship from", shipment.origin_location),
        ("Transport", " · ".join(filter(None, [shipment.transport_mode, shipment.carrier]))),
        ("B/L, AWB or tracking no.", shipment.transport_reference),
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
                if item.serials:
                    goods += f"\nSerials: {item.serials}"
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
        rows = [[p(label, strong) for label in ("Model / description", "HS / origin", "Quantity", "Unit price", "Amount")]]
        for line in shipment.lines:
            amount = line.unit_price * line.quantity if line.unit_price is not None else None
            rows.append([p(f"{line.sku}\n{line.description}", small),
                         p("\n".join(filter(None, [line.hs_code, line.origin])), small),
                         p(f"{line.quantity} {line.unit}", right), p(_money(line.unit_price), right), p(_money(amount), right)])
        if shipment.lines and all(line.unit_price is not None for line in shipment.lines):
            total = sum(line.unit_price * line.quantity for line in shipment.lines)
            if shipment.freight_charge is not None or shipment.insurance_charge is not None:
                rows.append([p("Goods subtotal", strong), p(shipment.currency), p(" "), p(" "), p(_money(total), right)])
                for label, charge in (("Freight", shipment.freight_charge), ("Insurance", shipment.insurance_charge)):
                    if charge is not None:
                        total += charge
                        rows.append([p(label), p(shipment.currency), p(" "), p(" "), p(_money(charge), right)])
            rows.append([p("Total invoice value", strong), p(shipment.currency, strong), p(" "), p(" "), p(_money(total), right)])
        story.append(table(rows, [doc.width - 268, 67, 51, 75, 75], header=True))
        story.extend([Spacer(1, 12), p(f"Packing list: {issue.reference}-PL", small)])

    if shipment.authorised_by:
        story.extend([Spacer(1, 14), p(f"Issued by: {shipment.authorised_by}", small)])

    brand = ImageReader(BytesIO(logo)) if logo else None

    def furniture(canvas: Canvas, _document):
        canvas.setStrokeColor(colors.HexColor("#bcbcbc"))
        top = A4[1] - 42
        text_left = 42
        if brand:
            width, height = brand.getSize()
            scale = min(145 / width, 41 / height)
            canvas.drawImage(brand, 42, top - height * scale, width * scale, height * scale, mask="auto")
            text_left = 208
        seller = p(issue.seller, ParagraphStyle("letterhead", parent=strong, alignment=2 if brand else 0))
        address = p(shipment.origin_location, ParagraphStyle("address", parent=small, alignment=2 if brand else 0)) if shipment.origin_location else None
        text_width = A4[0] - 42 - text_left
        y = top
        for line in filter(None, (seller, address)):
            _, height = line.wrap(text_width, 100)
            y -= height
            line.drawOn(canvas, text_left, y)
        canvas.line(42, A4[1] - 96, A4[0] - 42, A4[1] - 96)
        canvas.line(42, 43, A4[0] - 42, 43)
        canvas.setFont("Times-Roman", 9)
        canvas.drawString(42, 29, ref)
        canvas.drawRightString(A4[0] - 42, 29, str(canvas.getPageNumber()))

    doc.build(story, onFirstPage=furniture, onLaterPages=furniture)
    return stream.getvalue()
