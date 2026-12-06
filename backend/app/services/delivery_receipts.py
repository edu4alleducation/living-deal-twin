"""Verify order completion against reviewed, readable buyer records.

The selected receipt must reconcile the accepted order by buyer, order reference and
model quantities in a single signed PDF. A final cumulative receipt can include dated
release rows, which must add up to its stated total. Separate partial PDFs are never
added together. See docs/delivery-receipts.md for the supported document layouts.
"""

import re
from collections import Counter
from dataclasses import dataclass, field, replace
from datetime import date, datetime
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings
from app.db.models import Company, Deal, DealParty, Opportunity
from app.db.workflows import EvidenceDocument
from app.errors import APIError
from app.services.documents import PrivateStorage, parse_enquiry_pdf
from app.services.purchase_schedule import MODEL, parse_delivery_parties
from app.services.sales_quote_pdf import BUYER_ACCEPTANCE

ORDER_ID = r"[A-Z0-9][A-Z0-9.-]{0,49}"
COUNT = r"[1-9][0-9]{0,6}"
ITEM = rf"({COUNT}) ({MODEL})(?: (?:control cabinets?|cabinets?|units?|pumps?|sets?))?"
DATE = r"(?:\d{4}-\d{2}-\d{2}|\d{1,2} [A-Za-z]+ \d{4})"

ORDER_TITLES = {
    "purchase confirmation",
    "purchase confirmation and acceptance record",
    "purchase release confirmation",
    "purchase order confirmation",
}
RECEIPT_TITLES = {"goods receipt", "consolidated goods receipt", "goods receiving note"}
MONTHS = dict(
    zip(
        (
            (
                "january february march april may june "
                "july august september october november december"
            ).split()
        ),
        range(1, 13),
        strict=True,
    )
)


@dataclass(frozen=True)
class OrderScope:
    reference: str
    quantities: dict[str, int]
    accepted_on: date | None
    releases: tuple[dict[str, int], ...] = ()
    delivery_parties: dict[str, str] = field(default_factory=dict)


def reviewed_document(
    db: Session,
    deal: Deal,
    document_id: UUID | None,
) -> EvidenceDocument | None:
    if document_id is None:
        return None
    return db.scalar(
        select(EvidenceDocument).where(
            EvidenceDocument.id == document_id,
            EvidenceDocument.workspace_id == deal.workspace_id,
            EvidenceDocument.deal_id == deal.id,
            EvidenceDocument.review_state == "accepted",
        )
    )


def _document_bytes(document: EvidenceDocument, settings: Settings) -> bytes | None:
    return (
        PrivateStorage(settings).get(document.storage_key)
        if document.storage_key
        else document.local_bytes
    )
def _lines(document: EvidenceDocument, settings: Settings) -> list[str]:
    return _pdf_lines(_document_bytes(document, settings))


def _pdf_lines(data: bytes | None, *, preserve_case: bool = False) -> list[str]:
    if not data:
        return []
    try:
        parsed = parse_enquiry_pdf(data)
    except APIError as error:
        if error.status_code >= 500:
            raise
        return []
    if parsed.incomplete_pages:
        return []
    return [
        " ".join(line.split() if preserve_case else line.casefold().split())
        for _, text in parsed.pages
        for line in text.splitlines()
        if line.strip()
    ]


def _field_values(lines: list[str], *labels: str) -> set[str]:
    values = set()
    for index, line in enumerate(lines):
        for label in labels:
            if line.startswith(f"{label}:"):
                values.add(line.removeprefix(f"{label}:").strip())
            elif line == label and index + 1 < len(lines):
                values.add(lines[index + 1])
    return values


def _field(lines: list[str], *labels: str) -> str | None:
    values = _field_values(lines, *labels)
    return values.pop() if len(values) == 1 else None


def _buyer_matches(lines: list[str], buyer: str, titles: set[str]) -> bool:
    normalized = " ".join(buyer.split()).casefold().rstrip(".")
    explicit = _field_values(lines, "buyer")
    if explicit:
        return {value.rstrip(".") for value in explicit} == {normalized}
    return any(
        buyer_line.rstrip(".") == normalized
        and any(line in titles for line in lines[index + 1 : index + 4])
        for index, buyer_line in enumerate(lines)
    )


def _read_date(value: str | None) -> date | None:
    if not value:
        return None
    try:
        if "-" in value:
            return date.fromisoformat(value)
        day, month, year = value.split()
        return date(int(year), MONTHS[month], int(day))
    except (ValueError, KeyError):
        return None


def buyer_acceptance_date(document: EvidenceDocument, settings: Settings) -> date | None:
    """Read explicit buyer date fields, ignoring issue, validity and delivery dates."""
    from io import BytesIO

    from pypdf import PdfReader
    from pypdf.errors import PyPdfError

    data = _document_bytes(document, settings)
    lines = _pdf_lines(data)
    if not lines:
        return None

    dates = set()
    labels = ("accepted on", "date signed", "date de signature", "签署日期", "簽署日期",
              "签字日期", "买方确认日期", "買方確認日期")
    labeled = _field_values([line.replace("：", ":") for line in lines], *labels)
    dates.update(parsed for value in labeled if (parsed := _read_date(value)))
    try:
        field = (PdfReader(BytesIO(data)).get_fields() or {}).get("acceptance_date", {})
        if value := field.get("/V"):
            if parsed := _read_date(str(value).strip().casefold()):
                dates.add(parsed)
    except (PyPdfError, ValueError):
        pass

    stops = {title.casefold() for title in ORDER_TITLES}
    for title, _, fields in BUYER_ACCEPTANCE.values():
        heading = title.casefold()
        label = fields[-1].casefold()
        for index, line in enumerate(lines):
            if line != heading:
                continue
            # Flattened copies can append form values after all printed field labels.
            for offset, candidate in enumerate(lines[index + 1:index + 9], index + 1):
                if candidate in stops:
                    break
                if candidate == label:
                    for value in lines[offset + 1:offset + 6]:
                        if value in stops or ":" in value:
                            break
                        if parsed := _read_date(value):
                            dates.add(parsed)
                    break

    found = next(iter(dates)) if len(dates) == 1 else None
    return found if found and found <= datetime.now(ZoneInfo("Asia/Shanghai")).date() else None


def _table_rows(lines: list[str], headings: tuple[str, ...], columns: tuple[str, ...]):
    width = len(headings)
    for index in range(len(lines) - width + 1):
        if tuple(lines[index : index + width]) != headings:
            continue
        for start in range(index + width, len(lines) - width + 1, width):
            row = lines[start : start + width]
            if not all(
                re.fullmatch(pattern, cell, re.I)
                for cell, pattern in zip(row, columns, strict=True)
            ):
                break
            yield row


def _unique_quantities(rows: list[tuple[str, int]]) -> dict[str, int]:
    result = dict(rows)
    return result if len(result) == len(rows) else {}


def _quantity_lines(lines: list[str], label: str) -> list[tuple[str, int]]:
    entries = [line for line in lines if line.startswith(f"{label}:")]
    matches = [re.fullmatch(rf"{label}: {ITEM}", entry, re.I) for entry in entries]
    if not all(matches):
        return []
    return [(match[2], int(match[1])) for match in matches]


def _order_scope(lines: list[str], buyer: str) -> OrderScope | None:
    if not ORDER_TITLES.intersection(lines) or not _buyer_matches(lines, buyer, ORDER_TITLES):
        return None
    reference = _field(lines, "order reference", "purchase order", "order")
    raw_dates = _field_values(lines, "order date", "accepted on")
    order_dates = {_read_date(value) for value in raw_dates}
    if None in order_dates or len(order_dates) > 1:
        return None
    accepted_on = order_dates.pop() if order_dates else None
    releases: tuple[dict[str, int], ...] = ()
    if "purchase release confirmation" in lines:
        references = {
            match[1]
            for line in lines
            if (match := re.fullmatch(rf"(?:.+? \| )?{ORDER_ID} / (po-[0-9]+)", line, re.I))
        }
        if len(references) > 1 or (reference and references and reference not in references):
            return None
        if reference is None and len(references) == 1:
            reference = references.pop()
        entries = [
            (match[2], int(match[1]), 2 if match[3] == "two" else int(match[3]), int(match[4]))
            for line in lines
            if (match := re.fullmatch(
                rf"accepted order: {ITEM} in (two|{COUNT}) releases of ({COUNT}) each\."
                r"(?: .* excluded\.)?", line, re.I,
            ))
        ]
        if not entries or any(quantity != count * each for _, quantity, count, each in entries):
            return None
        accepted = [(model, quantity) for model, quantity, _, _ in entries]
        counts = {count for _, _, count, _ in entries}
        if len(counts) == 1:
            count = counts.pop()
            if 2 <= count <= 100:
                releases = tuple({model: each for model, _, _, each in entries} for _ in range(count))
    else:
        accepted = _quantity_lines(lines, "ordered")
        if "accepted equipment order" in lines:
            accepted += [
                (model, int(quantity))
                for _, model, quantity, *_ in _table_rows(
                    lines,
                    ("line", "model", "qty", "description", "unit price", "line amount"),
                    (COUNT, MODEL, COUNT, r".+", r"[a-z]{3} [\d,.]+", r"[a-z]{3} [\d,.]+"),
                )
            ]
    quantities = _unique_quantities(accepted)
    if not reference or not re.fullmatch(ORDER_ID, reference, re.I) or not quantities:
        return None
    return OrderScope(reference, quantities, accepted_on, releases)


def _release_labels(raw: set[str], count: int) -> tuple[str, ...]:
    ordinal = tuple(str(number) for number in range(1, count + 1))
    if raw == set(ordinal):
        return ordinal
    letters = tuple(chr(97 + index) for index in range(count)) if count <= 26 else ()
    return letters if raw == set(letters) else ()


def _actual_receipt(
    lines: list[str],
    buyer: str,
    order: OrderScope,
) -> list[date]:
    if not RECEIPT_TITLES.intersection(lines) or not _buyer_matches(lines, buyer, RECEIPT_TITLES):
        return []
    if "consolidated goods receipt" in lines:
        return _consolidated_receipt(lines, order)
    if _field(lines, "purchase order", "order reference", "order") != order.reference:
        return []
    if "goods receiving note" in lines:
        acknowledgement = _field(lines, "receiving staff")
        if not acknowledgement or "receiving acknowledgement" not in acknowledgement:
            return []
        rows = list(
            _table_rows(
                lines,
                ("release", "receipt date", "model", "quantity", "location"),
                (
                    r"(?:release [\w-]+|final release)",
                    DATE,
                    MODEL,
                    rf"{COUNT} (?:cabinets?|units?|pumps?|sets?)",
                    r".+",
                ),
            )
        )
        quantities = Counter()
        for _, _, model, quantity, _ in rows:
            quantities[model] += int(quantity.split()[0])
        if quantities != order.quantities or len(
            {(release, model) for release, _, model, _, _ in rows}
        ) != len(rows):
            return []
        if order.releases:
            by_release: dict[str, dict[str, int]] = {}
            release_dates: dict[str, set[date | None]] = {}
            count = len(order.releases)
            for release, day, model, quantity, _ in rows:
                label = release.removeprefix("release ") if release != "final release" else "final"
                by_release.setdefault(label, {})[model] = int(quantity.split()[0])
                release_dates.setdefault(label, set()).add(_read_date(day))
            labels = _release_labels(set(by_release), count)
            if not labels and "final" in by_release:
                earlier = _release_labels(set(by_release) - {"final"}, count - 1)
                if earlier:
                    labels = (*earlier, "final")
            if not labels or any(
                by_release[label] != items or len(release_dates[label]) != 1
                for label, items in zip(labels, order.releases, strict=True)
            ):
                return []
            dates = [next(iter(release_dates[label])) for label in labels]
        else:
            dates = [_read_date(day) for _, day, *_ in rows]
        closed_on = _read_date(_field(lines, "close-out date"))
        return dates if dates and all(dates) and closed_on == max(dates) else []

    receiver = _field(lines, "received by", "receiver")
    if not receiver or receiver in {"n/a", "none", "pending", "tbd"}:
        return []
    explicit = _quantity_lines(lines, "received")
    received = _read_date(_field(lines, "received on", "receipt date"))
    if not order.releases and _unique_quantities(explicit) == order.quantities and received:
        return [received]
    return []


def _consolidated_receipt(lines: list[str], order: OrderScope) -> list[date]:
    totals = [
        match.groups()
        for index, line in enumerate(lines)
        if line.startswith("received ")
        and (
            match := re.match(
                rf"^received ({COUNT}) of ({COUNT}) ({MODEL})"
                r" (?:control cabinets?|cabinets?|units?|pumps?|sets?)"
                rf" against purchase order ({ORDER_ID})\."
                r" no outstanding quantity or damage reported at receiving\.",
                " ".join(lines[index : index + 2]),
                re.I,
            )
        )
    ]
    if len(totals) != 1:
        return []
    actual, ordered, model, reference = totals[0]
    if (
        reference != order.reference
        or actual != ordered
        or {model: int(actual)} != order.quantities
    ):
        return []
    rows = list(
        _table_rows(
            lines,
            ("release", "received", "serials", "cabinets"),
            (r"[a-z0-9-]+ / [a-z0-9-]+", DATE, r"[a-z0-9-]+(?: to [a-z0-9-]+)?", COUNT),
        )
    )
    if (
        sum(int(row[3]) for row in rows) != int(actual)
        or len({row[0].split(" / ")[0] for row in rows}) != len(rows)
        or len({row[2] for row in rows}) != len(rows)
    ):
        return []
    # Release labels, rather than the order in which the PDF prints the rows,
    # associate each recorded receipt with its release plan.
    if order.releases:
        release_labels = {row[0].split(" / ")[0] for row in rows}
        count = len(order.releases)
        labels = _release_labels(release_labels, count)
        if not labels:
            return []
        rows.sort(key=lambda row: labels.index(row[0].split(" / ")[0]))
        if any({model: int(row[3])} != expected for row, expected in zip(rows, order.releases, strict=True)):
            return []
    dates = [_read_date(day) for _, day, _, _ in rows]
    signatures = [
        _read_date(match[1])
        for line in lines
        if (match := re.fullmatch(rf"signed for site stores by [^,]+, ({DATE})[.;].*", line, re.I))
    ]
    if not dates or not all(dates) or len(signatures) != 1 or signatures[0] != max(dates):
        return []
    return dates


def _order_buyer(db: Session, deal: Deal) -> str | None:
    buyer = db.scalar(
        select(Company.legal_name)
        .join(
            DealParty,
            (DealParty.workspace_id == Company.workspace_id) & (DealParty.company_id == Company.id),
        )
        .where(
            DealParty.workspace_id == deal.workspace_id,
            DealParty.deal_id == deal.id,
            DealParty.role == "buyer",
        )
    )
    if buyer is None and deal.opportunity_id:
        buyer = db.scalar(
            select(Opportunity.buyer_label).where(
                Opportunity.workspace_id == deal.workspace_id,
                Opportunity.id == deal.opportunity_id,
            )
        )
    return buyer


def read_order_releases(
    db: Session, deal: Deal, document: EvidenceDocument, settings: Settings,
) -> tuple[dict[str, int], ...]:
    buyer = _order_buyer(db, deal)
    scope = _order_scope(_lines(document, settings), buyer) if buyer else None
    return scope.releases if scope else ()


def verify_order_document(db: Session, deal: Deal, document: EvidenceDocument, settings: Settings) -> OrderScope:
    buyer = _order_buyer(db, deal)
    lines = _pdf_lines(_document_bytes(document, settings), preserve_case=True) if buyer else []
    scope = _order_scope([line.casefold() for line in lines], buyer) if buyer else None
    if scope is None:
        raise APIError(422, "delivery_order_scope_required",
                       "请选择可核对本商机买方、订单号、型号和数量的已审核买方确认单。")
    return replace(scope, delivery_parties=parse_delivery_parties("\n".join(lines)))


def verify_quotation_document(db: Session, deal: Deal, document: EvidenceDocument, settings: Settings) -> None:
    titles = {"quotation", "sales quotation", "commercial quotation", "报价单", "销售报价单"}
    buyer = _order_buyer(db, deal)
    lines = _lines(document, settings)
    reference = _field(lines, "quote reference", "quotation reference", "quotation no", "报价编号")
    if not buyer or not titles.intersection(lines) or not reference or not _buyer_matches(lines, buyer, titles):
        raise APIError(422, "quotation_document_scope", "请选择列明本商机买方和报价编号的报价文件。")


def verify_receipt(
    db: Session,
    deal: Deal,
    confirmation_id: UUID | None,
    receipt: EvidenceDocument,
    settings: Settings,
) -> tuple[OrderScope, list[date]]:
    buyer = _order_buyer(db, deal)
    confirmation = (
        reviewed_document(db, deal, confirmation_id) if confirmation_id != receipt.id else None
    )
    order = _order_scope(_lines(confirmation, settings), buyer) if buyer and confirmation else None
    if order is None:
        raise APIError(
            422,
            "delivery_order_scope_required",
            "请选择可核对本商机买方、订单号、型号和数量的已审核买方确认单。",
        )
    dates = _actual_receipt(_lines(receipt, settings), buyer, order)
    if not dates:
        raise APIError(
            422,
            "delivery_receipt_scope_mismatch",
            "请上传已审核的全量签收单，核对买方、订单号、各型号实收数量、签收人和日期。",
        )
    return order, dates
