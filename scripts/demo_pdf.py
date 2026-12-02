"""Small, deterministic PDF primitives for the synthetic demo document pack.

The demo deliberately uses ordinary ReportLab flowables instead of drawing every
line of text directly on a canvas. That keeps tables selectable and makes the
documents useful to the PDF extraction path exercised by the rehearsals.
"""

from __future__ import annotations

from io import BytesIO
from pathlib import Path
import os
from typing import Sequence
from xml.sax.saxutils import escape

from reportlab.graphics.shapes import Drawing, Line, Polygon, Rect, String
from reportlab.lib.colors import HexColor, black, toColor, white
from reportlab.lib.enums import TA_CENTER, TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.pdfbase.pdfmetrics import registerFont, registerFontFamily, stringWidth
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import Flowable, Image, Paragraph, Table, TableStyle

PAGE_WIDTH, PAGE_HEIGHT = A4
MARGIN_X = 46
CONTENT_WIDTH = PAGE_WIDTH - (2 * MARGIN_X)
FOOTER_Y = 39

STYLE_PALETTES = {
    "supplier": {
        "ink": HexColor("#113044"),
        "accent": HexColor("#137968"),
        "soft": HexColor("#E6F2EF"),
        "label": "SUPPLIER CONTROLLED",
    },
    "buyer": {
        "ink": HexColor("#29344D"),
        "accent": HexColor("#B46B2A"),
        "soft": HexColor("#F6EBDD"),
        "label": "BUYER ENQUIRY",
    },
    "inspection": {
        "ink": HexColor("#183D43"),
        "accent": HexColor("#C17B2B"),
        "soft": HexColor("#F7EFD9"),
        "label": "INSPECTION RECORD",
    },
    "broker": {
        "ink": HexColor("#342C52"),
        "accent": HexColor("#A45C86"),
        "soft": HexColor("#F2E6F0"),
        "label": "TRADE WORKSHEET",
        "paragraph_gap": 4,
    },
    "warehouse": {
        "ink": HexColor("#3A3A2B"),
        "accent": HexColor("#A46B25"),
        "soft": HexColor("#F4E9D7"),
        "label": "WAREHOUSE RECORD",
        "paragraph_gap": 4,
    },
    "verification": {
        "ink": HexColor("#1F3655"),
        "accent": HexColor("#647CB0"),
        "soft": HexColor("#E8EDF6"),
        "label": "VERIFICATION RECORD",
        "paragraph_gap": 4,
    },
}


FORMAL = os.getenv("DEMO_PDF_STYLE") == "formal"
SECTION_HEIGHT = 36 if FORMAL else 48
FIRST_SECTION_Y = PAGE_HEIGHT - (127 if FORMAL else 143)
BODY_FONT = "TimesNewRoman" if FORMAL else "Helvetica"
BOLD_FONT = "TimesNewRoman-Bold" if FORMAL else "Helvetica-Bold"

if FORMAL:
    font_dir = Path(os.getenv("DEMO_PDF_FONT_DIR", "/System/Library/Fonts/Supplemental"))
    for suffix, filename in (("", "Times New Roman.ttf"), ("-Bold", "Times New Roman Bold.ttf")):
        registerFont(TTFont("TimesNewRoman" + suffix, str(font_dir / filename)))
    registerFontFamily(BODY_FONT, normal=BODY_FONT, bold=BOLD_FONT)


class MonochromeCanvas(Canvas):
    """Keep authored type, rules, line art and backgrounds on the black and white palette."""

    @staticmethod
    def _ink(value):
        color = toColor(value)
        return white if min(color.red, color.green, color.blue) > 0.88 else black

    def setFillColor(self, aColor, alpha=None):
        super().setFillColor(self._ink(aColor), alpha)

    def setStrokeColor(self, aColor, alpha=None):
        super().setStrokeColor(self._ink(aColor), alpha)


def evidence_image(path, width, height):
    if FORMAL:
        from PIL import Image as PillowImage, ImageOps

        buffer = BytesIO()
        with PillowImage.open(path) as photo:
            ImageOps.grayscale(photo).convert("1", dither=PillowImage.Dither.FLOYDSTEINBERG).save(
                buffer, format="PNG"
            )
        buffer.seek(0)
        path = buffer
    return Image(path, width, height, kind="proportional")


def _style(name: str, **overrides) -> ParagraphStyle:
    base = getSampleStyleSheet()["BodyText"]
    defaults = {
        "parent": base,
        "fontName": BODY_FONT,
        "fontSize": 9.2,
        "leading": 12.3,
        "textColor": STYLE_PALETTES["supplier"]["ink"],
        "spaceAfter": 0,
    }
    defaults.update(overrides)
    return ParagraphStyle(name, **defaults)


_TABLE_HEAD = _style(
    "DemoTableHead",
    fontName=BOLD_FONT,
    fontSize=8.1,
    leading=9.5,
    textColor=black if FORMAL else white,
    alignment=TA_LEFT,
)
_TABLE_CELL = _style(
    "DemoTableCell",
    fontSize=8.1,
    leading=10.4,
    textColor=STYLE_PALETTES["supplier"]["ink"],
)
_TABLE_CELL_CENTER = _style(
    "DemoTableCellCenter",
    fontSize=8.1,
    leading=10.4,
    textColor=STYLE_PALETTES["supplier"]["ink"],
    alignment=TA_CENTER,
)


def _cell(value, *, header: bool = False):
    if isinstance(value, Flowable):
        return value
    text = escape(str(value)).replace("\n", "<br/>")
    if header:
        return Paragraph(text, _TABLE_HEAD)
    return Paragraph(text, _TABLE_CELL)


def _normalised_widths(headers: Sequence, rows: Sequence[Sequence], widths):
    if widths is not None:
        ratios = [float(value) for value in widths]
        if len(ratios) != len(headers) or any(value <= 0 for value in ratios):
            raise ValueError("widths must contain one positive ratio per header")
    else:
        ratios = []
        for index, header in enumerate(headers):
            values = [header]
            values.extend(row[index] for row in rows if index < len(row))
            longest = max((len(str(value)) for value in values), default=1)
            ratios.append(min(max(longest, 8), 42))
        if not any(ratios):
            ratios = [1] * len(headers)
    total = sum(ratios)
    return [CONTENT_WIDTH * ratio / total for ratio in ratios]


def table(headers, rows, widths=None):
    """Return a styled, wrapping table sized to the document content width.

    ``widths`` are ratios, not points. A ratio list such as ``[1, 2, 3]`` is
    normalised to the content width, so callers can use the same table helper
    across A4 documents without needing to know the page geometry.
    """

    header_values = tuple(headers)
    row_values = [tuple(row) for row in rows]
    if not header_values:
        raise ValueError("table requires at least one header")
    if any(len(row) != len(header_values) for row in row_values):
        raise ValueError("every table row must match the header width")
    data = [[_cell(value, header=True) for value in header_values]]
    data.extend([[_cell(value) for value in row] for row in row_values])
    widths_points = _normalised_widths(header_values, row_values, widths)
    result = Table(data, colWidths=widths_points, repeatRows=1, hAlign="LEFT")
    result.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), white if FORMAL else STYLE_PALETTES["supplier"]["ink"]),
                ("TEXTCOLOR", (0, 0), (-1, 0), black if FORMAL else white),
                ("GRID", (0, 0), (-1, -1), 0.35, black if FORMAL else HexColor("#B9CBD1")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                ("ROWBACKGROUNDS", (0, 1), (-1, -1), [white] if FORMAL else [white, HexColor("#F4F8F8")]),
            ]
        )
    )
    return result


def pump_schematic(label: str, *, vertical: bool = False) -> Drawing:
    """Return a compact, labelled pump schematic suitable for a data sheet."""

    drawing = Drawing(CONTENT_WIDTH, 104)
    if vertical:
        drawing.add(
            Rect(
                228,
                16,
                46,
                54,
                fillColor=HexColor("#DDEAE7"),
                strokeColor=HexColor("#2C6670"),
                strokeWidth=1.1,
            )
        )
        drawing.add(
            Rect(
                221,
                70,
                60,
                18,
                fillColor=HexColor("#EFF6F4"),
                strokeColor=HexColor("#2C6670"),
                strokeWidth=1.1,
            )
        )
        drawing.add(
            Line(251, 88, 251, 100, strokeColor=HexColor("#2C6670"), strokeWidth=1.5)
        )
        drawing.add(
            Polygon(
                [242, 33, 260, 33, 268, 44, 234, 44],
                fillColor=HexColor("#8CBDB3"),
                strokeColor=HexColor("#2C6670"),
            )
        )
        drawing.add(
            Line(70, 44, 234, 44, strokeColor=HexColor("#2C6670"), strokeWidth=2)
        )
        drawing.add(
            Line(268, 62, 430, 62, strokeColor=HexColor("#2C6670"), strokeWidth=2)
        )
        drawing.add(
            Polygon(
                [430, 62, 418, 68, 418, 56],
                fillColor=HexColor("#2C6670"),
                strokeColor=HexColor("#2C6670"),
            )
        )
        drawing.add(
            String(
                70,
                26,
                "suction / bowl assembly",
                fontName=BODY_FONT,
                fontSize=8,
                fillColor=HexColor("#3D5660"),
            )
        )
        drawing.add(
            String(
                304,
                77,
                "driver / controller",
                fontName=BODY_FONT,
                fontSize=8,
                fillColor=HexColor("#3D5660"),
            )
        )
        drawing.add(
            String(
                437,
                66,
                "discharge",
                fontName=BODY_FONT,
                fontSize=8,
                fillColor=HexColor("#3D5660"),
            )
        )
    else:
        drawing.add(
            Rect(
                208,
                28,
                112,
                46,
                fillColor=HexColor("#DDEAE7"),
                strokeColor=HexColor("#2C6670"),
                strokeWidth=1.1,
            )
        )
        drawing.add(
            Rect(
                86,
                35,
                88,
                32,
                fillColor=HexColor("#EFF6F4"),
                strokeColor=HexColor("#2C6670"),
                strokeWidth=1.1,
            )
        )
        drawing.add(
            Rect(
                348,
                35,
                86,
                32,
                fillColor=HexColor("#EFF6F4"),
                strokeColor=HexColor("#2C6670"),
                strokeWidth=1.1,
            )
        )
        drawing.add(
            Line(174, 51, 208, 51, strokeColor=HexColor("#2C6670"), strokeWidth=2)
        )
        drawing.add(
            Line(320, 51, 348, 51, strokeColor=HexColor("#2C6670"), strokeWidth=2)
        )
        drawing.add(
            Polygon(
                [434, 51, 422, 57, 422, 45],
                fillColor=HexColor("#2C6670"),
                strokeColor=HexColor("#2C6670"),
            )
        )
        drawing.add(
            String(
                98,
                45,
                "driver",
                fontName=BODY_FONT,
                fontSize=8,
                fillColor=HexColor("#3D5660"),
            )
        )
        drawing.add(
            String(
                226,
                48,
                "pump casing",
                fontName=BODY_FONT,
                fontSize=8,
                fillColor=HexColor("#3D5660"),
            )
        )
        drawing.add(
            String(
                359,
                45,
                "discharge",
                fontName=BODY_FONT,
                fontSize=8,
                fillColor=HexColor("#3D5660"),
            )
        )
        drawing.add(
            String(
                52,
                13,
                "suction",
                fontName=BODY_FONT,
                fontSize=8,
                fillColor=HexColor("#3D5660"),
            )
        )
    drawing.add(
        String(
            4,
            92,
            label,
            fontName=BOLD_FONT,
            fontSize=9,
            fillColor=HexColor("#113044"),
        )
    )
    return drawing


def _body_style(palette, *, label=False):
    return ParagraphStyle(
        "DemoLabel" if label else "DemoBody",
        fontName=BOLD_FONT if label else BODY_FONT,
        fontSize=9.3 if label else 9.2,
        leading=12.2 if label else 12.6,
        textColor=palette["accent"] if label else palette["ink"],
        spaceAfter=0,
        keepWithNext=label,
    )


def _as_flowable(item, palette):
    if isinstance(item, str):
        text = escape(item).replace("\n", "<br/>")
        label = item.rstrip().endswith(":") or item.rstrip().startswith("NOTE:")
        return Paragraph(text, _body_style(palette, label=label))
    if not isinstance(item, Flowable):
        raise TypeError(
            f"document content must be str or ReportLab Flowable, got {type(item)!r}"
        )
    return item


def _draw_header(canvas: Canvas, code: str, title: str, organization: str, style: str):
    palette = STYLE_PALETTES[style]
    ink = palette["ink"]
    if FORMAL:
        canvas.setFillColor(black)
        canvas.setFont(BOLD_FONT, 12)
        canvas.drawString(MARGIN_X, PAGE_HEIGHT - 36, organization)
        canvas.setFont(BODY_FONT, 8.5)
        canvas.drawString(MARGIN_X, PAGE_HEIGHT - 53, code)
        canvas.drawRightString(PAGE_WIDTH - MARGIN_X, PAGE_HEIGHT - 53, palette["label"])
        title_size = min(18, 18 * CONTENT_WIDTH / max(stringWidth(title, BOLD_FONT, 18), 1))
        canvas.setFont(BOLD_FONT, title_size)
        canvas.drawString(MARGIN_X, PAGE_HEIGHT - 86, title)
        canvas.setStrokeColor(black)
        canvas.setLineWidth(0.55)
        canvas.line(MARGIN_X, PAGE_HEIGHT - 106, PAGE_WIDTH - MARGIN_X, PAGE_HEIGHT - 106)
        return
    # Company manuals, test sheets, buyer letters, trade forms and internal
    # memoranda use distinct document conventions while retaining stable margins.
    if style == "supplier":
        canvas.setFillColor(ink)
        canvas.rect(0, PAGE_HEIGHT - 13, PAGE_WIDTH, 13, fill=1, stroke=0)
        canvas.setFont("Helvetica-Bold", 13)
        canvas.drawString(MARGIN_X, PAGE_HEIGHT - 38, organization)
        canvas.setFont("Helvetica", 8.4)
        canvas.drawString(MARGIN_X, PAGE_HEIGHT - 55, code)
        title_y, title_size = PAGE_HEIGHT - 72, 17
    elif style == "inspection":
        canvas.setFillColor(HexColor("#EFF2F2"))
        canvas.rect(MARGIN_X, PAGE_HEIGHT - 61, CONTENT_WIDTH, 25, fill=1, stroke=0)
        canvas.setFillColor(ink)
        canvas.setFont("Helvetica-Bold", 11)
        canvas.drawString(MARGIN_X, PAGE_HEIGHT - 25, organization)
        canvas.setFont("Helvetica", 8.4)
        canvas.drawString(MARGIN_X + 8, PAGE_HEIGHT - 52, code)
        canvas.setFont("Helvetica-Bold", 7.5)
        canvas.drawRightString(
            PAGE_WIDTH - MARGIN_X, PAGE_HEIGHT - 25, "QUALITY RECORD"
        )
        title_y, title_size = PAGE_HEIGHT - 75, 16
    elif style == "buyer":
        canvas.setFillColor(ink)
        canvas.setFont("Helvetica-Bold", 12)
        canvas.drawString(MARGIN_X, PAGE_HEIGHT - 32, organization)
        canvas.setFont("Helvetica", 8.5)
        canvas.drawString(
            MARGIN_X,
            PAGE_HEIGHT - 50,
            "Purchasing and project coordination  |  " + code,
        )
        title_y, title_size = PAGE_HEIGHT - 74, 17
    elif style == "broker":
        canvas.setFillColor(ink)
        canvas.setFont("Helvetica-Bold", 10)
        canvas.drawString(MARGIN_X, PAGE_HEIGHT - 30, organization)
        canvas.setFont("Courier", 8.2)
        canvas.drawString(MARGIN_X, PAGE_HEIGHT - 48, code)
        canvas.setStrokeColor(ink)
        canvas.setLineWidth(0.5)
        canvas.line(MARGIN_X, PAGE_HEIGHT - 57, PAGE_WIDTH - MARGIN_X, PAGE_HEIGHT - 57)
        title_y, title_size = PAGE_HEIGHT - 73, 15
    elif style == "warehouse":
        canvas.setStrokeColor(ink)
        canvas.setLineWidth(0.7)
        canvas.rect(MARGIN_X, PAGE_HEIGHT - 111, CONTENT_WIDTH, 91, fill=0, stroke=1)
        canvas.setFillColor(HexColor("#F0F0EB"))
        canvas.rect(MARGIN_X, PAGE_HEIGHT - 48, CONTENT_WIDTH, 28, fill=1, stroke=0)
        canvas.setFillColor(ink)
        canvas.setFont("Helvetica-Bold", 10)
        canvas.drawString(MARGIN_X + 9, PAGE_HEIGHT - 38, organization)
        canvas.setFont("Helvetica", 8)
        canvas.drawString(MARGIN_X + 9, PAGE_HEIGHT - 64, code)
        title_y, title_size = PAGE_HEIGHT - 78, 15
    else:
        canvas.setFillColor(ink)
        canvas.setFont("Helvetica", 8)
        canvas.drawString(MARGIN_X, PAGE_HEIGHT - 25, "INTERNAL ACCOUNT RECORD")
        canvas.setFont("Helvetica-Bold", 11)
        canvas.drawString(MARGIN_X, PAGE_HEIGHT - 43, organization)
        canvas.setFont("Helvetica", 8.2)
        canvas.drawString(MARGIN_X, PAGE_HEIGHT - 59, code)
        title_y, title_size = PAGE_HEIGHT - 77, 15
    title_style = ParagraphStyle(
        "DemoHeaderTitle",
        fontName=BOLD_FONT,
        fontSize=title_size,
        leading=title_size + 2,
        textColor=ink,
    )
    title_flowable = Paragraph(escape(title), title_style)
    _, height = title_flowable.wrap(
        CONTENT_WIDTH - 18 if style == "warehouse" else CONTENT_WIDTH, 42
    )
    title_flowable.drawOn(
        canvas, MARGIN_X + (9 if style == "warehouse" else 0), title_y - height
    )
    if style != "warehouse":
        canvas.setStrokeColor(palette["accent"])
        canvas.setLineWidth(1 if style != "broker" else 0.5)
        canvas.line(
            MARGIN_X, PAGE_HEIGHT - 113, PAGE_WIDTH - MARGIN_X, PAGE_HEIGHT - 113
        )


def _draw_footer(
    canvas: Canvas, footer: str, page_no: int, page_count: int, style: str
):
    palette = STYLE_PALETTES[style]
    footer_text = footer.strip()
    canvas.setStrokeColor(HexColor("#C8D9DF"))
    canvas.setLineWidth(0.6)
    canvas.line(MARGIN_X, 59, PAGE_WIDTH - MARGIN_X, 59)
    canvas.setFillColor(palette["ink"])
    canvas.setFont(BODY_FONT, 7.2)
    max_width = CONTENT_WIDTH - 48
    if stringWidth(footer_text, BODY_FONT, 7.2) > max_width:
        words = footer_text.split()
        lines = []
        current = ""
        for word in words:
            candidate = f"{current} {word}".strip()
            if stringWidth(candidate, BODY_FONT, 7.2) <= max_width:
                current = candidate
            else:
                lines.append(current)
                current = word
        if current:
            lines.append(current)
        for offset, line in enumerate(lines[:2]):
            canvas.drawString(MARGIN_X, FOOTER_Y - (offset * 8), line)
    else:
        canvas.drawString(MARGIN_X, FOOTER_Y, footer_text)
    canvas.drawRightString(PAGE_WIDTH - MARGIN_X, FOOTER_Y, f"{page_no} / {page_count}")


def _draw_section_heading(canvas: Canvas, section, palette, y):
    canvas.setFillColor(palette["accent"])
    canvas.setFont(BOLD_FONT, 13 if FORMAL else 14.5)
    canvas.drawString(MARGIN_X, y - 14, str(section))
    if FORMAL:
        canvas.setStrokeColor(black)
        canvas.setLineWidth(0.35)
        canvas.line(MARGIN_X, y - 22, PAGE_WIDTH - MARGIN_X, y - 22)
    else:
        canvas.rect(MARGIN_X, y - 26, 34, 2.2, fill=1, stroke=0)
    return y - SECTION_HEIGHT


def _content_items(content, palette):
    items = content if not isinstance(content, str) else (content,)
    return [_as_flowable(item, palette) for item in items]


def _natural_pages(page_specs, palette):
    """Pack sections onto as few pages as practical without clipping flowables."""

    pages = []
    current = []
    y = FIRST_SECTION_Y
    current_section = None

    def flush():
        nonlocal current, y, current_section
        if current:
            pages.append(current)
        current = []
        y = FIRST_SECTION_Y
        current_section = None

    for section, content in page_specs:
        section = str(section)
        section_first = True
        flowables = _content_items(content, palette)
        for item_index, flowable in enumerate(flowables):
            heading_needed = section_first or current_section != section
            heading_space = SECTION_HEIGHT if heading_needed else 0
            probe_available = max(1, y - 76 - heading_space)
            _, height = flowable.wrap(CONTENT_WIDTH, probe_available)
            if (
                heading_needed
                and current
                and y - 76 < heading_space + height + palette.get("paragraph_gap", 7)
            ):
                flush()
                probe_available = max(1, y - 76 - heading_space)
                _, height = flowable.wrap(CONTENT_WIDTH, probe_available)
            if heading_needed:
                current.append((section, None))
                y -= heading_space
                current_section = section
                section_first = False
            available = y - 76
            needed = height
            if flowable.getKeepWithNext() and item_index + 1 < len(flowables):
                _, following_height = flowables[item_index + 1].wrap(
                    CONTENT_WIDTH, available
                )
                needed += palette.get("paragraph_gap", 7) + following_height
            if needed > available + 0.1:
                if current and any(item[1] is not None for item in current):
                    flush()
                    current.append((section, None))
                    y -= SECTION_HEIGHT
                    current_section = section
                    available = y - 76
                    _, height = flowable.wrap(CONTENT_WIDTH, available)
                if height > available + 0.1:
                    parts = flowable.split(CONTENT_WIDTH, available)
                    if not parts or len(parts) == 1:
                        raise ValueError(
                            f"Flowable in section {section!s} needs {height:.1f}pt, "
                            f"more than the natural page content area"
                        )
                    for part_index, part in enumerate(parts):
                        if part_index and y - 76 < part.wrap(CONTENT_WIDTH, y - 76)[1]:
                            flush()
                            current.append((section, None))
                            y -= SECTION_HEIGHT
                            current_section = section
                        _, part_height = part.wrap(CONTENT_WIDTH, y - 76)
                        current.append((section, part))
                        y -= part_height + (
                            10
                            if isinstance(part, (Table, Drawing))
                            else palette.get("paragraph_gap", 7)
                        )
                    continue
            current.append((section, flowable))
            y -= height + (
                10
                if isinstance(flowable, (Table, Drawing))
                else palette.get("paragraph_gap", 7)
            )
    flush()
    return pages


def _render_page(
    canvas, code, title, organization, footer, style, page_no, page_count, items
):
    palette = STYLE_PALETTES[style]
    _draw_header(canvas, str(code), str(title), str(organization), style)
    y = FIRST_SECTION_Y
    for section, flowable in items:
        if flowable is None:
            y = _draw_section_heading(canvas, section, palette, y)
            continue
        available = y - 76
        _, height = flowable.wrap(CONTENT_WIDTH, available)
        if height > available + 0.1:
            raise ValueError(f"Natural page overflow in section {section!s}")
        flowable.drawOn(canvas, MARGIN_X, y - height)
        y -= height + (
            10
            if isinstance(flowable, (Table, Drawing))
            else palette.get("paragraph_gap", 7)
        )
    _draw_footer(canvas, str(footer), page_no, page_count, style)
    canvas.showPage()


def _render(
    canvas: Canvas,
    code,
    title,
    pages,
    *,
    organization,
    footer,
    style,
    page_breaks=True,
):
    palette = STYLE_PALETTES[style]
    page_specs = list(pages)
    if not page_specs:
        raise ValueError("make_pdf requires at least one page")
    if not page_breaks:
        natural = _natural_pages(page_specs, palette)
        for page_no, items in enumerate(natural, 1):
            _render_page(
                canvas,
                code,
                title,
                organization,
                footer,
                style,
                page_no,
                len(natural),
                items,
            )
        return
    for page_no, page_spec in enumerate(page_specs, 1):
        if len(page_spec) != 2:
            raise ValueError("each page must be a (section_title, content) pair")
        section, content = page_spec
        flowables = _content_items(content, palette)
        items = [(section, None), *((section, flowable) for flowable in flowables)]
        _render_page(
            canvas,
            code,
            title,
            organization,
            footer,
            style,
            page_no,
            len(page_specs),
            items,
        )


def make_pdf_bytes(
    code,
    title,
    pages,
    *,
    organization="HUALAN PUMP SYSTEMS",
    footer="Controlled copy",
    style="supplier",
    page_breaks=True,
):
    """Return a deterministic PDF byte string using the shared renderer."""

    if style not in STYLE_PALETTES:
        raise ValueError(f"unknown document style {style!r}")
    buffer = BytesIO()
    canvas_type = MonochromeCanvas if FORMAL else Canvas
    canvas = canvas_type(buffer, pagesize=A4, invariant=1, initialFontName=BODY_FONT)
    canvas.setTitle(str(title))
    canvas.setAuthor(str(organization))
    canvas.setSubject("Procurement and supplier records")
    _render(
        canvas,
        code,
        title,
        pages,
        organization=organization,
        footer=footer,
        style=style,
        page_breaks=page_breaks,
    )
    canvas.save()
    return buffer.getvalue()


def make_pdf(
    path,
    code,
    title,
    pages,
    *,
    organization="HUALAN PUMP SYSTEMS",
    footer="Controlled copy",
    style="supplier",
    page_breaks=True,
):
    """Write a PDF while preserving the historical build-script interface.

    With the default ``page_breaks=True``, every item in ``pages`` is one
    physical PDF page. Set ``page_breaks=False`` for forms whose sections should
    flow naturally; the renderer will paginate and split oversized tables.
    Explicit pages keep the DT-96 acceptance readings on page 2.
    """

    data = make_pdf_bytes(
        code,
        title,
        pages,
        organization=organization,
        footer=footer,
        style=style,
        page_breaks=page_breaks,
    )
    destination = Path(path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(data)
    return destination


__all__ = [
    "CONTENT_WIDTH",
    "make_pdf",
    "make_pdf_bytes",
    "pump_schematic",
    "table",
]
