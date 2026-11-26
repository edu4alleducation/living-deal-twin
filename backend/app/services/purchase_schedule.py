"""Read sourced purchase quantities from an enquiry's explicit line-item schedule."""

import re
from uuid import uuid4

from sqlalchemy import func, select

from app.db.models import DealEvent, Evidence, utc_now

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


def parse_purchase_lines(parsed) -> list[dict]:
    rows = []
    seen = set()
    for page, text in parsed.pages:
        for passage in text.splitlines():
            match = ROW.fullmatch(passage.strip()) or SENTENCE.fullmatch(passage.strip())
            if not match:
                continue
            row = match.groupdict()
            pattern = (row["model"].casefold(), row["quantity"], passage.strip())
            if pattern in seen:
                continue
            seen.add(pattern)
            rows.append(
                {
                    "model": row["model"],
                    "quantity": int(row["quantity"]),
                    "unit": row["unit"] or "units",
                    "description": (row["description"] or "").strip()[:240],
                    "quote": passage.strip()[:650],
                    "page_index": page,
                }
            )
            if len(rows) == 12:
                return rows
    return rows


def record_purchase_schedule(db, deal, actor, source, parsed) -> None:
    lines = parse_purchase_lines(parsed)
    if not lines:
        return
    from app.db.models import DealEvent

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
            kind="enquiry.purchase_schedule",
            actor_id=actor.user_id,
            payload_json={"items": items, "summary": f"记录 {len(items)} 项采购明细。"},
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
