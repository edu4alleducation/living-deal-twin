"""Move active seeded delivery schedules without replaying or resetting the workspace."""

from argparse import ArgumentParser
from copy import deepcopy
from datetime import date, datetime, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db.models import Deal, Workspace, utc_now
from app.services import delivery
from app.services.demo_reset import BASELINE


BEIJING = ZoneInfo("Asia/Shanghai")
PLAN_TIMES = (
    "ready_at", "due_at", "cargo_cutoff", "departure_at",
    "buyer_available_from", "buyer_available_until", "buyer_backup_from", "buyer_backup_until",
)


def retime_inputs(inputs, shift):
    values = {field: getattr(inputs, field) + shift
              for field in PLAN_TIMES if getattr(inputs, field) is not None}
    values["freight"] = [
        option.model_copy(update={field: getattr(option, field) + shift
                                  for field in ("cutoff", "departure", "arrival")})
        for option in inputs.freight
    ]
    return inputs.model_copy(update=values)


def assignments(schedule, excluded):
    return {order.key: (order.assignment, order.infeasible_slot)
            for order in schedule.orders if order.deal_id not in excluded}


def retime(db, workspace_id, earliest):
    workspace = db.scalar(select(Workspace).where(Workspace.id == workspace_id).with_for_update())
    baseline = deepcopy((workspace.setup or {}).get(BASELINE)) if workspace else None
    if not baseline:
        raise ValueError("The selected workspace has no captured demo baseline.")
    slots = baseline["test_slots"] or []
    if (workspace.test_slots or []) != slots:
        raise ValueError("The workspace calendar differs from the captured baseline.")
    original = min(datetime.fromisoformat(slot["start"]).astimezone(BEIJING).date() for slot in slots)
    weeks = max(0, ((earliest - original).days + 6) // 7)
    if not weeks:
        return []
    shift = timedelta(weeks=weeks)
    before = delivery.schedule(db, workspace)
    affected = set()
    changes = []
    for seed in baseline["rows"][Deal.__tablename__]:
        seeded = delivery.DeliveryRecord.model_validate(seed.get("delivery") or {})
        if not seeded.inputs or seeded.completion:
            continue
        key = UUID(seed["id"])
        deal = db.scalar(select(Deal).where(Deal.id == key, Deal.workspace_id == workspace_id).with_for_update())
        if not deal:
            raise ValueError("A seeded deal no longer exists.")
        current = delivery.record_for(deal)
        if current.inputs != seeded.inputs or any(
            (current.actual, current.actual_history, current.actual_proposals, current.completion,
             current.releases, current.disruption, current.reschedules, seeded.disruption, seeded.reschedules)
        ):
            raise ValueError(f"{deal.title} has live schedule changes or execution records.")
        previous = current.inputs.ready_at
        for record in (current, seeded):
            record.inputs = retime_inputs(record.inputs, shift)
            if record.automatic_from:
                record.automatic_from += shift
        seed["delivery"] = seeded.model_dump(mode="json")
        receipt = delivery.Receipt(actor=deal.created_by, at=utc_now(), text="演示交付排程已更新")
        delivery.save(db, deal, current, receipt, "delivery.demo_schedule_retimed")
        affected.add(key)
        changes.append(f"{deal.title}  {previous.isoformat()} → {current.inputs.ready_at.isoformat()}")

    shifted_slots = [
        {**slot, **{field: (datetime.fromisoformat(slot[field]) + shift).isoformat()
                    for field in ("start", "end")}}
        for slot in slots
    ]
    baseline["test_slots"] = shifted_slots
    workspace.test_slots = shifted_slots
    workspace.setup = {**workspace.setup, BASELINE: baseline}
    db.flush()
    after = delivery.schedule(db, workspace)
    if assignments(before, affected) != assignments(after, affected):
        raise ValueError("Retiming would also change an active schedule outside the selected demo seeds.")
    if any(not order.assignment for order in after.orders if order.deal_id in affected):
        raise ValueError("A moved seed no longer has a feasible assignment.")
    return [f"{len(slots)} shared bench slots moved to {shifted_slots[0]['start']} onward.", *changes]


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("workspace", type=UUID)
    parser.add_argument("earliest", type=date.fromisoformat)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    with Session(create_engine(get_settings().database_url)) as db:
        changes = retime(db, args.workspace, args.earliest)
        print("\n".join(changes) or "The seed calendar already meets the requested dates.")
        if args.apply and changes:
            db.commit()
            print("Saved the live seed schedule and its reset baseline.")
        else:
            db.rollback()
            print("Dry run. No changes saved.")
