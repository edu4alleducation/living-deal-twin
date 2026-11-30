"""Restore the documented Le Havre order and inspection to the seeded portfolio."""

from argparse import ArgumentParser
from datetime import datetime
from pathlib import Path
from uuid import UUID
from zoneinfo import ZoneInfo

from app.db.models import Deal, Membership, Workspace, utc_now
from app.integrations.feishu_documents import _pdf, parse_enquiry_pdf
from app.services.delivery import (
    BenchCalendar,
    DeliveryInputs,
    Receipt,
    record_for,
    save,
    schedule,
)
from app.services.demo_reset import BASELINE, DEAL_ROWS, _deal_rows, _serialize
from sqlalchemy import create_engine, make_url, select
from sqlalchemy.orm import Session

REFERENCE = "LP-26-063"
TITLE = "勒阿弗尔罐区柴油消防泵交付 · HL-F160D"
DOCUMENTS = (
    Path(__file__).resolve().parents[1] / "output/pdf/catalog-demo/Portfolio documents"
)
HOSTED_WORKSPACE = UUID("90bbe5c3-05b6-4bed-9f00-560689449aa5")
SOURCE_EXCERPTS = {
    "accepted-quotation": "Accepted equipment quotation",
    "purchase-confirmation": "We accept quotation HPS-Q-LP-26-063 Rev 1",
    "inspection-plan": "Appointment held; actual inspection record not supplied",
}
BEIJING = ZoneInfo("Asia/Shanghai")


def window(day, hour):
    return {
        "label": "泵组验收台",
        "start": datetime(2026, 12, day, hour, tzinfo=BEIJING),
        "end": datetime(2026, 12, day, hour + 2, tzinfo=BEIJING),
    }


BENCH_WINDOWS = (window(1, 9), window(2, 13), window(3, 9))


def record_booking(db, workspace, deal, actor_id, documents=DOCUMENTS):
    record = record_for(deal)
    if record.order:
        return
    if deal.title != TITLE or deal.lifecycle_state != "active" or record.rejected:
        raise ValueError("Expected the active Le Havre seed.")
    for kind, excerpt in SOURCE_EXCERPTS.items():
        filename = f"{REFERENCE}-{kind}.pdf"
        source = (documents / filename).read_bytes()
        parsed = parse_enquiry_pdf(source)
        if parsed.incomplete_pages or excerpt not in (parsed.passage or ""):
            raise ValueError(f"Missing source excerpt in {filename}.")
        _pdf(
            db,
            deal,
            source,
            filename,
            parsed,
            quote=excerpt,
            summary="原始订单与验收资料",
            source_system="portfolio_order_record",
        )

    accepted_at = datetime(2026, 11, 20, 12, tzinfo=BEIJING)
    record.quote = Receipt(
        actor=actor_id, at=accepted_at, text="HPS-Q-LP-26-063 · 已接受报价"
    )
    record.order = Receipt(
        actor=actor_id, at=accepted_at, text="LP-26-063 · 买方采购确认"
    )
    arrival = datetime(2026, 12, 5, 9, tzinfo=BEIJING)
    record.inputs = DeliveryInputs(
        ready_at=BENCH_WINDOWS[1]["start"],
        due_at=arrival,
        test_minutes=90,
        release_minutes=30,
        buyer_timezone="Europe/Paris",
        freight=[
            {
                "label": "预留交接计划",
                "cutoff": datetime(2026, 12, 2, 15, 30, tzinfo=BEIJING),
                "departure": datetime(2026, 12, 2, 17, tzinfo=BEIJING),
                "arrival": arrival,
            }
        ],
    )
    # The ready time and release cutoff make the confirmed slot the only
    # eligible assignment for this order on the shared bench.
    existing = {
        slot.start: slot
        for slot in BenchCalendar(slots=workspace.test_slots or []).slots
    }
    calendar = BenchCalendar(
        slots=[
            *existing.values(),
            *(slot for slot in BENCH_WINDOWS if slot["start"] not in existing),
        ]
    )
    workspace.test_slots = [slot.model_dump(mode="json") for slot in calendar.slots]
    deal.commercial_stage = "won"
    receipt = Receipt(
        actor=actor_id,
        at=utc_now(),
        text="已根据订单确认书登记买方接受。12 月 2 日 13:00–15:00 已保留现场验收，实际验收待执行。",
    )
    record.latest_update = receipt
    save(db, deal, record, receipt, "delivery.buyer_confirmed")
    verify_booking(db, workspace, deal)


def verify_booking(db, workspace, deal):
    order = next(
        item for item in schedule(db, workspace).orders if item.deal_id == deal.id
    )
    if not order.assignment or order.assignment.slot.start != BENCH_WINDOWS[1]["start"]:
        raise ValueError(
            "The documented Le Havre inspection was not assigned to the shared bench."
        )
    return order


def refresh_seed(db, workspace, deal):
    setup = dict(workspace.setup or {})
    baseline = dict(setup[BASELINE])
    if len(baseline["rows"]["deals"]) != 7:
        raise ValueError("Expected the existing seven-case seed baseline.")
    if str(deal.id) not in {row["id"] for row in baseline["rows"]["deals"]}:
        raise ValueError("The scheduled deal is not part of the baseline.")
    rows = dict(baseline["rows"])
    for model in (Deal, *DEAL_ROWS):
        current = _deal_rows(db, model, workspace.id, [deal.id])
        key = "id" if model is Deal else "deal_id"
        name = model.__tablename__
        rows[name] = [row for row in rows[name] if row[key] != str(deal.id)] + [
            _serialize(row) for row in current
        ]
    baseline.update(rows=rows, test_slots=workspace.test_slots)
    setup[BASELINE] = baseline
    workspace.setup = setup


def main():
    import os

    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=UUID, required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    url = make_url(os.environ["DATABASE_URL"])
    if (
        url.host not in {"127.0.0.1", "localhost", "::1"}
        and args.workspace != HOSTED_WORKSPACE
    ):
        parser.error(
            "Remote changes are restricted to the dedicated presentation workspace."
        )
    with Session(create_engine(url, hide_parameters=True)) as db:
        workspace = db.scalars(
            select(Workspace).where(Workspace.id == args.workspace).with_for_update()
        ).one()
        owner = db.scalars(
            select(Membership).where(
                Membership.workspace_id == workspace.id, Membership.role == "owner"
            )
        ).one()
        deal = db.scalars(
            select(Deal)
            .where(
                Deal.workspace_id == workspace.id,
                Deal.title == TITLE,
            )
            .with_for_update()
        ).one()
        baseline = (workspace.setup or {})[BASELINE]
        original = next(
            row for row in baseline["rows"]["deals"] if row["id"] == str(deal.id)
        )
        clean_revisions = {
            original["revision"],
            workspace.setup.get("demo_reset_revisions", {}).get(str(deal.id)),
        }
        if deal.revision not in clean_revisions:
            raise ValueError(
                "The live Le Havre deal contains edits beyond the captured baseline."
            )
        if (workspace.test_slots or []) != (baseline.get("test_slots") or []):
            raise ValueError(
                "The live calendar contains edits beyond the captured baseline."
            )
        record_booking(db, workspace, deal, owner.user_id)
        order = verify_booking(db, workspace, deal)
        refresh_seed(db, workspace, deal)
        if args.apply:
            db.commit()
        print(
            f"{'Applied' if args.apply else 'Dry run'}: {TITLE} · {order.assignment.slot.start.isoformat()}"
        )


if __name__ == "__main__":
    main()
