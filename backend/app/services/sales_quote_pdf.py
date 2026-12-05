"""Render the same commercial terms into language-specific quotation files."""

from datetime import date
from decimal import Decimal
from functools import lru_cache
from io import BytesIO
from typing import NamedTuple
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import Paragraph

from app.services.quote_catalogue import DATA
from app.services.sales_quote_models import SalesTerms


class Labels(NamedTuple):
    name: str
    title: str
    buyer: str
    reference: str
    issue: str
    valid: str
    product: str
    quantity: str
    unit: str
    net: str
    total: str
    delivery: str
    payment: str
    notes: str


@lru_cache(maxsize=1)
def languages() -> dict[str, Labels]:
    result = {}
    for line in (DATA / "languages.txt").read_text().splitlines():
        code, *labels = line.split("|")
        result[code] = Labels(*labels)
    return result


FONTS = {
    "zh-Hans": "notosanssc",
    "zh-Hant": "notosanstc",
    "hy": "notosansarmenian",
    "ka": "notosansgeorgian",
    "km": "notosanskhmer",
    "lo": "notosanslao",
    "my": "notosansmyanmar",
    "th": "notosansthai",
}


@lru_cache(maxsize=1)
def payment_labels() -> dict[str, str]:
    return dict(line.split("|", 1) for line in (DATA / "payment.txt").read_text().splitlines())


@lru_cache(maxsize=1)
def freight_labels() -> dict[str, str]:
    return dict(line.split("|", 1) for line in (DATA / "freight.txt").read_text().splitlines())


SHIPMENT_PAYMENT = {
    "en": "{deposit}% advance. {balance}% against the agreed shipment documents.",
    "fr": "{deposit} % d’acompte. {balance} % contre remise des documents d’expédition convenus.",
    "zh-Hans": "预付 {deposit}%，凭双方约定的装运单证支付余款 {balance}%。",
    "zh-Hant": "預付 {deposit}%，憑雙方約定的裝運單證支付餘款 {balance}%。",
}


# Translate known catalogue descriptions while preserving model names and buyer-specific notes.
DESCRIPTIONS = {
    "diesel vertical turbine fire pump": {
        "fr": "Pompe incendie à turbine verticale à moteur diesel",
        "zh-Hans": "柴油机驱动立式长轴消防泵",
    },
    "electric vertical turbine fire pump assembly": {
        "de": "Elektrisch angetriebene Vertikalturbinen-Feuerlöschpumpeneinheit",
        "zh-Hans": "电动立式长轴消防泵机组",
        "zh-Hant": "電動立式長軸消防泵機組",
    },
}
WIDTH, HEIGHT = A4
LEFT, RIGHT = 46, WIDTH - 46
CHINESE_BOLD_FONTS = {"zh-Hans": "notosansscbold", "zh-Hant": "notosanstcbold"}
SERIF_LANGUAGES = {"en", "de", "fr", "es", "it", "nl", "pt", "ca"}
ORDERING = {
    "en": ("Ordering", "Please cite the quotation reference on your written purchase order."),
    "de": (
        "Bestellung",
        "Bitte geben Sie die Angebotsnummer auf Ihrer schriftlichen Bestellung an.",
    ),
    "fr": ("Commande", "Veuillez indiquer la référence du devis sur votre bon de commande."),
    "zh-Hans": ("订购", "请在书面采购订单上注明报价编号。"),
    "zh-Hant": ("訂購", "請在書面採購訂單上註明報價編號。"),
}
ACCEPTANCE_SUBJECT = "Quotation with buyer acceptance section"
BUYER_ACCEPTANCE = {
    "en": (
        "Buyer acceptance",
        "By signing below, the buyer accepts this quotation and its stated terms.",
        ("Authorised representative", "Position", "Signature / company stamp", "Date signed"),
    ),
    "de": (
        "Annahme durch den Käufer",
        "Mit der Unterschrift nimmt der Käufer dieses Angebot zu den genannten Bedingungen an.",
        ("Bevollmächtigte Person", "Funktion", "Unterschrift / Firmenstempel", "Datum"),
    ),
    "fr": (
        "Acceptation du devis",
        "En signant ci-dessous, l’acheteur accepte ce devis et les conditions qui y figurent.",
        (
            "Représentant habilité",
            "Fonction",
            "Signature / cachet de l’entreprise",
            "Date de signature",
        ),
    ),
    "zh-Hans": (
        "买方确认",
        "买方签署即确认接受本报价及所列条款。",
        ("授权代表", "职务", "签名 / 公司盖章", "签署日期"),
    ),
    "zh-Hant": (
        "買方確認",
        "買方簽署即確認接受本報價及所列條款。",
        ("授權代表", "職務", "簽名 / 公司蓋章", "簽署日期"),
    ),
}
ACCEPTANCE_LINE_WIDTH = 155
INK = colors.HexColor("#16191b")
MUTED = colors.HexColor("#44484d")
RULE = colors.HexColor("#c0c2c4")


@lru_cache(maxsize=16)
def _font(key: str) -> str:
    pdfmetrics.registerFont(TTFont(key, DATA / "fonts" / f"{key}.ttf"))
    return key


def _runs(text: str, preferred: str) -> str:
    """Keep native scripts together for shaping and use an embedded fallback for names."""
    runs: list[tuple[str, str]] = []
    for char in text:
        code = ord(char)
        font = preferred
        if preferred.startswith("Times-"):
            if char not in "\t" and not char.encode("cp1252", errors="ignore"):
                font = _font("notosans")
        elif code not in pdfmetrics.getFont(font).face.charWidths:
            font = _font("notosans")
        if not font.startswith("Times-") and code not in pdfmetrics.getFont(font).face.charWidths:
            font = _font("notosanssc")
        if runs and runs[-1][0] == font:
            runs[-1] = (font, runs[-1][1] + char)
        else:
            runs.append((font, char))
    return "".join(f'<font name="{name}">{escape(run)}</font>' for name, run in runs)


def render(
    terms: SalesTerms,
    language: str,
    *,
    buyer: str,
    seller: str,
    address: str,
    reference: str,
    issued: date,
    valid_to: date | None,
    logo: bytes | None,
) -> bytes:
    labels = languages()[language]
    font = _font(FONTS.get(language, "notosans"))
    serif = language in SERIF_LANGUAGES
    body_font = "Times-Roman" if serif else font
    heading_font = "Times-Bold" if serif else font
    if language in CHINESE_BOLD_FONTS:
        heading_font = _font(CHINESE_BOLD_FONTS[language])
    stream = BytesIO()
    pdf = Canvas(stream, pagesize=A4, pageCompression=1, lang=language)
    pdf.setTitle(f"{labels.title} | {reference}")
    pdf.setAuthor(seller)
    pdf.setSubject(ACCEPTANCE_SUBJECT)

    def text(
        value: str,
        x: float,
        top: float,
        width: float,
        *,
        size=10.5,
        right=False,
        color=INK,
        bold=False,
    ) -> float:
        face = heading_font if bold else body_font
        style = ParagraphStyle(
            "quote",
            fontName=face,
            fontSize=size,
            leading=size * 1.32,
            textColor=color,
            alignment=2 if right else 0,
            wordWrap="CJK" if language.startswith("zh") else None,
            shaping=True,
        )
        body = "<br/>".join(_runs(line, face) for line in value.splitlines()) or " "
        p = Paragraph(body, style)
        _, used = p.wrap(width, HEIGHT)
        p.drawOn(pdf, x, top - used)
        return top - used

    def rule(y: float):
        pdf.setStrokeColor(RULE)
        pdf.setLineWidth(0.6)
        pdf.line(LEFT, y, RIGHT, y)

    def heading() -> float:
        y = HEIGHT - 53
        if logo:
            im = ImageReader(BytesIO(logo))
            w, h = im.getSize()
            scale = min(164 / w, 49 / h)
            pdf.drawImage(im, LEFT, y - h * scale, width=w * scale, height=h * scale, mask="auto")
        legal_y = text(
            seller,
            LEFT + 168 if logo else LEFT,
            y,
            RIGHT - LEFT - (168 if logo else 0),
            right=bool(logo),
        )
        if address:
            legal_y = text(
                address,
                LEFT + 175 if logo else LEFT,
                legal_y - 3,
                RIGHT - LEFT - (175 if logo else 0),
                right=bool(logo),
                color=MUTED,
                size=9,
            )
        y = min(y - 50, legal_y - 6)
        rule(y)
        return text(labels.title, LEFT, y - 15, RIGHT - LEFT, size=31, bold=True) - 16

    def snapshot_footer():
        rule(57)
        # Retain stable identifiers so the existing evidence verifier can read all languages.
        if language not in {"en", "zh-Hans"}:
            text("Quotation", LEFT, 53, 140, size=7.5, color=MUTED)
        if language != "en":
            text(f"Buyer: {buyer}", LEFT, 40, 280, size=7.5, color=MUTED)
        text(
            f"{language.upper()}  /  {pdf.getPageNumber()}",
            RIGHT - 95,
            53,
            95,
            size=8,
            right=True,
            color=MUTED,
        )
        if language not in {"en", "zh-Hans"}:
            text(
                f"Quote reference: {reference}",
                RIGHT - 230,
                40,
                230,
                size=7.5,
                right=True,
                color=MUTED,
            )

    def money(value: Decimal) -> str:
        rendered = f"{value:,.3f}".rstrip("0")
        if rendered.endswith("."):
            rendered += "00"
        elif len(rendered.rsplit(".", 1)[-1]) == 1:
            rendered += "0"
        if language in {"de", "es", "it", "nl", "pt", "ca"}:
            rendered = rendered.translate(str.maketrans(",.", ".,"))
        elif language == "fr":
            rendered = rendered.translate(str.maketrans(",.", " ,"))
        return f"{terms.currency} {rendered}"

    y = heading()
    meta_width = (RIGHT - LEFT - 25) / 2
    buyer_y = text(f"{labels.buyer}: {buyer}", LEFT, y, meta_width, size=12, bold=True)
    info_y = text(f"{labels.reference}: {reference}", RIGHT - meta_width, y, meta_width, right=True)
    info_y = text(
        f"{labels.issue}: {issued.isoformat()}",
        RIGHT - meta_width,
        info_y - 2,
        meta_width,
        right=True,
        color=MUTED,
    )
    if valid_to:
        info_y = text(
            f"{labels.valid}: {valid_to.isoformat()}",
            RIGHT - meta_width,
            info_y - 2,
            meta_width,
            right=True,
            color=MUTED,
        )
    place = f"{terms.delivery_term} {terms.delivery_place}".strip()
    buyer_y = text(f"{labels.delivery}: {place}", LEFT, buyer_y - 5, meta_width)
    y = min(buyer_y, info_y) - 23

    columns = [
        (LEFT + 8, 30),
        (LEFT + 43, 215),
        (RIGHT - 239, 45),
        (RIGHT - 185, 83),
        (RIGHT - 94, 86),
    ]

    def table_header(y: float) -> float:
        pdf.setFillColor(colors.HexColor("#eff0f1"))
        pdf.rect(LEFT, y - 25, RIGHT - LEFT, 25, stroke=0, fill=1)
        for index, (label, (x, width)) in enumerate(
            zip(
                ("#", labels.product, labels.quantity, labels.unit, labels.net),
                columns,
                strict=True,
            )
        ):
            text(label, x, y - 6, width, right=index > 1, size=8.6, bold=True)
        return y - 33

    y = table_header(y)
    total = Decimal(0)
    for index, line in enumerate(terms.lines, 1):
        assert line.unit_price is not None
        if y < 270:
            snapshot_footer()
            pdf.showPage()
            y = table_header(heading() - 8)
        extended = line.unit_price * line.quantity
        total += extended
        number_x, number_width = columns[0]
        text(f"{index:03}", number_x, y, number_width, size=9, color=MUTED)
        product_x, product_width = columns[1]
        bottom = text(line.sku, product_x, y, product_width, size=12, bold=True)
        if line.description:
            description = "\n".join(
                DESCRIPTIONS.get(part.casefold(), {}).get(language, part)
                for part in line.description.splitlines()
            )
            bottom = text(description, product_x, bottom - 3, product_width, size=9.5, color=MUTED)
        for number, (x, width) in zip(
            (str(line.quantity), money(line.unit_price), money(extended)),
            columns[2:],
            strict=True,
        ):
            text(number, x, y, width, right=True)
        y = bottom - 9
        rule(y)
        y -= 10
    if terms.freight and terms.freight.charge is not None:
        freight_label = freight_labels()[language]
        total += terms.freight.charge
        text(money(terms.freight.charge), RIGHT - 94, y, 86, right=True)
        y = text(freight_label, LEFT + 43, y, 245, size=10, bold=True)
        rule(y - 2)
        y -= 12
    text(labels.total, LEFT + 43, y, 245, size=12, bold=True)
    text(money(total), RIGHT - 220, y, 211, size=14, right=True, bold=True)
    y -= 35
    payment_labels_for_terms = (
        SHIPMENT_PAYMENT if terms.balance_due == "shipment_documents" else payment_labels()
    )
    payment = payment_labels_for_terms.get(language, payment_labels_for_terms["en"]).format(
        deposit=terms.deposit_percent,
        balance=100 - terms.deposit_percent,
    )
    notes = []
    for block in terms.notes.get(language, "").split("\n\n"):
        title, separator, body = block.partition("\n")
        if separator and title.endswith((":", "：")) and len(title) < 64:
            notes.append((title[:-1], body))
        elif block.strip():
            notes.append((labels.notes if not notes else "", block))
    ordering = ORDERING.get(language)
    sections = [*notes, (labels.payment, payment)]
    if ordering:
        sections.append(ordering)
    for label, value in sections:
        remaining = sum(max(1, (len(line) + 39) // 40) for line in value.splitlines())
        if y < min(375, 82 + 14 * remaining):
            snapshot_footer()
            pdf.showPage()
            y = heading()
        if label:
            y = text(label, LEFT, y, RIGHT - LEFT, size=11.5, bold=True) - 2
        y = text(value, LEFT, y, RIGHT - LEFT) - 11
    acceptance_title, statement, fields = BUYER_ACCEPTANCE.get(language, BUYER_ACCEPTANCE["en"])
    if y < 214:
        snapshot_footer()
        pdf.showPage()
        y = heading()
    rule(y)
    y = text(acceptance_title, LEFT, y - 10, RIGHT - LEFT, size=13, bold=True) - 3
    y = text(statement, LEFT, y, RIGHT - LEFT) - 10
    field_columns = LEFT, LEFT + (RIGHT - LEFT) / 2 + 10
    names = ("representative", "title", "signature", "acceptance_date")
    for index, (name, label) in enumerate(zip(names, fields, strict=True)):
        x = field_columns[index % 2]
        row_top = y - (index // 2) * 49
        text(label, x, row_top, ACCEPTANCE_LINE_WIDTH, size=9, color=MUTED)
        pdf.acroForm.textfield(
            name=name,
            tooltip=label,
            x=x,
            y=row_top - 30,
            width=ACCEPTANCE_LINE_WIDTH,
            height=16,
            fontName="Times-Roman",
            fontSize=10.5,
            fillColor=colors.white,
            textColor=INK,
            borderColor=RULE,
            borderWidth=0.6,
            borderStyle="underlined",
            forceBorder=False,
        )
    snapshot_footer()
    pdf.showPage()
    pdf.save()
    return stream.getvalue()
