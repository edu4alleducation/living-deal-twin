"""Read sourced purchase quantities from an enquiry's explicit line-item schedule."""

import re
from uuid import uuid4

from sqlalchemy import func, select

from app.db.models import DealEvent, Evidence, utc_now
from app.services.rfq_delivery_timing import parse_buyer_delivery_timing

MODEL = r"[A-Z][A-Z0-9.-]*\d[A-Z0-9.-]*"
QUANTITY = r"(?P<quantity>[1-9]\d{0,6})"
UNITS = r"(?:units?|pieces?|pcs|sets?|台|套|件)"
ROW = re.compile(
    rf"^(?:(?:line|item|序号)\s*)?\d+[.)]?\s*\|\s*(?P<model>{MODEL})\s*\|\s*"
    rf"(?:(?:qty|quantity|数量)\s*[:：]?\s*)?{QUANTITY}\s*(?P<unit>{UNITS})?"
    rf"\s*(?:\|\s*(?P<description>[^|]+))?\s*$",
    re.I,
)
SENTENCE = re.compile(
    rf"^(?:please quote|please supply|we request|we require|请报价|需采购)"
    rf"\s*[:：]?\s*{QUANTITY}\s*(?P<unit>{UNITS})\s*(?:of\s+)?"
    rf"(?P<model>{MODEL})\b(?P<description>[^.;]*)[.;]?\s*$",
    re.I,
)
TABLE_LAYOUTS = (
    (("line", "model", "quantity", "description"), (1, 2, 3, 0)),
    (("line", "model", "qty", "description"), (1, 2, 3, 0)),
    (("item", "model", "quantity"), (1, 2, 0, None)),
    (("position", "menge", "lieferumfang"), (0, 1, 2, None)),
)
CELL_MODEL = re.compile(rf"{MODEL}(?: [\w -]{{1,50}})?", re.I)
CELL_QUANTITY = re.compile(rf"{QUANTITY}\s*(?P<unit>{UNITS})?", re.I)
DELIVERY_PARTY_LABELS = {
    "buyer_address": {"buyer / bill-to address", "bill-to address", "buyer address", "买方地址", "账单地址"},
    "ship_to_address": {"ship-to address", "shipping address", "delivery address", "收货地址", "送货地址"},
    "consignee": {"consignee", "收货方", "收货人"},
}


def parse_delivery_parties(text: str) -> dict[str, str]:
    values: dict[str, set[str]] = {key: set() for key in DELIVERY_PARTY_LABELS}
    for line in text.splitlines():
        label, _, value = line.strip().replace("：", ":", 1).partition(":")
        value = value.strip()
        if not 0 < len(value) <= 500:
            continue
        for key, labels in DELIVERY_PARTY_LABELS.items():
            if label.strip().casefold() in labels:
                values[key].add(value)
    return {key: next(iter(entries)) for key, entries in values.items() if len(entries) == 1}


def _table_rows(lines):
    """Recover table rows when PDF extraction puts each cell on a separate line."""
    headings = [line.casefold() for line in lines]
    for offset in range(len(lines)):
        for header, (model_at, quantity_at, description_at, ordinal_at) in TABLE_LAYOUTS:
            width = len(header)
            if tuple(headings[offset:offset + width]) != header:
                continue
            for start in range(offset + width, len(lines) - width + 1, width):
                cells = lines[start:start + width]
                if ordinal_at is not None and not re.fullmatch(r"[1-9]\d{0,2}", cells[ordinal_at]):
                    break
                model = cells[model_at]
                quantity = CELL_QUANTITY.fullmatch(cells[quantity_at])
                if not CELL_MODEL.fullmatch(model) or quantity is None:
                    break
                yield {
                    "model": model, "quantity": quantity["quantity"], "unit": quantity["unit"],
                    "description": cells[description_at], "quote": "\n".join(cells),
                }


def parse_purchase_lines(parsed) -> list[dict]:
    rows = []
    seen = set()
    for page, text in parsed.pages:
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        explicit = [
            {**match.groupdict(), "quote": line}
            for line in lines if (match := ROW.fullmatch(line) or SENTENCE.fullmatch(line))
        ]
        explicit_items = {(row["model"].casefold(), row["quantity"]) for row in explicit}
        extracted = (
            row for row in _table_rows(lines)
            if (row["model"].casefold(), row["quantity"]) not in explicit_items
        )
        for row in [*explicit, *extracted]:
            pattern = (row["model"].casefold(), row["quantity"], row["quote"])
            if pattern in seen:
                continue
            seen.add(pattern)
            rows.append(
                {
                    "model": row["model"],
                    "quantity": int(row["quantity"]),
                    "unit": row["unit"] or "units",
                    "description": (row["description"] or "").strip()[:240],
                    "quote": row["quote"][:650],
                    "page_index": page,
                }
            )
            if len(rows) == 12:
                return rows
    return rows


def record_purchase_schedule(db, deal, actor, source, parsed) -> None:
    lines = parse_purchase_lines(parsed)
    timing = parse_buyer_delivery_timing(parsed)
    parties = parse_delivery_parties("\n".join(text for _, text in parsed.pages))
    if not lines and not timing and not parties:
        return

    scope = (DealEvent.workspace_id == deal.workspace_id, DealEvent.deal_id == deal.id)
    sequence = (
        db.scalar(
            select(func.max(DealEvent.sequence)).where(
                *scope,
                DealEvent.revision == deal.revision,
            )
        )
        or 0
    )
    items = []
    for fields in lines:
        evidence_id = uuid4()
        db.add(
            Evidence(
                id=evidence_id,
                workspace_id=deal.workspace_id,
                deal_id=deal.id,
                source_snapshot_id=source.source_snapshot_id,
                quote=fields["quote"],
                locator=source.locator,
                page_index=fields["page_index"],
                summary="询盘采购明细",
            )
        )
        items.append({**fields, "evidence_id": str(evidence_id)})
    db.add(
        DealEvent(
            id=uuid4(),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            revision=deal.revision,
            sequence=sequence + 1,
            kind=("enquiry.purchase_schedule" if lines else "enquiry.delivery_timing" if timing
                  else "enquiry.delivery_parties"),
            actor_id=actor.user_id,
            payload_json={
                "items": items,
                "buyer_delivery_timing": timing,
                "buyer_delivery_parties": parties,
                "summary": f"记录 {len(items)} 项采购明细。" if lines else "记录询盘中的交付信息。",
            },
            occurred_at=utc_now(),
        )
    )


def purchase_schedule_payload(deal):
    return (
        select(DealEvent.payload_json)
        .where(
            DealEvent.workspace_id == deal.workspace_id,
            DealEvent.deal_id == deal.id,
            DealEvent.kind == "enquiry.purchase_schedule",
        )
        .order_by(DealEvent.revision.desc(), DealEvent.sequence.desc())
        .limit(1)
        .scalar_subquery()
    )


def buyer_delivery_timing_payload(deal):
    return (
        select(DealEvent.payload_json["buyer_delivery_timing"])
        .where(
            DealEvent.workspace_id == deal.workspace_id,
            DealEvent.deal_id == deal.id,
            DealEvent.kind.in_(("enquiry.purchase_schedule", "enquiry.delivery_timing")),
        )
        .order_by(DealEvent.revision.desc(), DealEvent.sequence.desc())
        .limit(1)
        .scalar_subquery()
    )


def buyer_delivery_parties_payload(deal):
    return (
        select(DealEvent.payload_json["buyer_delivery_parties"])
        .where(
            DealEvent.workspace_id == deal.workspace_id,
            DealEvent.deal_id == deal.id,
            DealEvent.kind.in_(("enquiry.purchase_schedule", "enquiry.delivery_timing", "enquiry.delivery_parties")),
        )
        .order_by(DealEvent.revision.desc(), DealEvent.sequence.desc())
        .limit(1)
        .scalar_subquery()
    )
