"""Mirror the authoritative inspection assignment onto the designated Feishu calendar."""

from __future__ import annotations

import hashlib
import json
from uuid import NAMESPACE_URL, UUID, uuid5

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings
from app.db.models import Workspace
from app.integrations.feishu_http import FeishuClient
from app.integrations.feishu_models import FeishuInbox
from app.services import delivery


def reconcile_calendar(db: Session, settings: Settings, upstream: FeishuClient, job: FeishuInbox) -> None:
    # Re-read under the same lock as schedule changes. A delayed job always sees the latest plan.
    calendar_id = job.parameters["calendar_id"]
    if calendar_id != settings.feishu_calendar_id or job.workspace_id != settings.feishu_workspace_id:
        return
    workspace = db.scalar(select(Workspace).where(Workspace.id == job.workspace_id).with_for_update())
    if workspace is None:
        return
    deal_id = UUID(job.parameters["deal_id"])
    previous = db.scalar(select(FeishuInbox).where(
        FeishuInbox.operation == job.operation,
        FeishuInbox.workspace_id == job.workspace_id,
        FeishuInbox.parameters["deal_id"].as_string() == str(deal_id),
        FeishuInbox.parameters["calendar_id"].as_string() == calendar_id,
        FeishuInbox.finished_at.is_not(None),
        FeishuInbox.last_error.is_(None),
        FeishuInbox.response.is_not(None),
    ).order_by(FeishuInbox.finished_at.desc(), FeishuInbox.id.desc()).limit(1))
    state = previous.response if previous and previous.response else {}
    orders = [item for item in delivery.schedule(db, workspace).orders if item.deal_id == deal_id]
    if not any(order.release_number for order in orders) and "releases" not in state:
        order = orders[0] if orders else None
        job.response = _reconcile_event(upstream, settings, calendar_id, deal_id, "", order, state)
        return
    states = state.get("releases") or ({"": state} if state.get("event_id") else {})
    by_release = {str(order.release_number or ""): order for order in orders}
    job.response = {"releases": {
        key: result
        for key in sorted(states.keys() | by_release.keys())
        if (result := _reconcile_event(
            upstream, settings, calendar_id, deal_id, key, by_release.get(key), states.get(key, {}),
        )) is not None
    }}


def _reconcile_event(upstream, settings, calendar_id, deal_id, release_key, order, state):
    event_id = state.get("event_id")
    generation = state.get("generation", 0)
    plan = order.assignment if order else None
    held = order.infeasible_slot if order else None
    if not plan and not held:
        if event_id:
            upstream.remove_calendar_event(calendar_id, event_id)
            return {"generation": generation + 1}
        return state or None
    busy = bool(held or plan and plan.mode in {"onsite", "remote"})
    if not busy and not event_id:
        return state or None
    if held:
        start, end = held.start, held.end
        mode = "原时段暂留 · 待改期"
    else:
        start, end = plan.slot.start, plan.test_end
        mode = {"onsite": "现场验收", "remote": "视频验收"}.get(plan.mode, "验收调整待确认")
    title = f"{mode} · {order.title}"[:180]
    from app.integrations.feishu import _case_link

    description = _case_link(settings, deal_id)
    if description and release_key:
        description += f"?view=delivery&release={release_key}"
    fingerprint = hashlib.sha256(json.dumps([
        title, description, start.isoformat(), end.isoformat(), busy,
    ], ensure_ascii=False).encode()).hexdigest()
    if state.get("fingerprint") != fingerprint:
        event_key = f"{deal_id}/{release_key}" if release_key else str(deal_id)
        event_id = upstream.put_calendar_event(
            calendar_id, event_id,
            uuid5(NAMESPACE_URL, f"feishu-calendar/{calendar_id}/{event_key}/{generation}"),
            title, description, start, end, busy=busy,
        )
    return {"event_id": event_id, "fingerprint": fingerprint, "generation": generation}


def enqueue_calendar_reset(db: Session, settings: Settings, workspace_id: UUID) -> None:
    """Keep event references until the normal worker can remove the workspace's bookings."""
    from app.integrations.feishu import CALENDAR_SYNC, _enqueue_outbound

    rows = db.scalars(select(FeishuInbox).where(
        FeishuInbox.operation == CALENDAR_SYNC,
        FeishuInbox.workspace_id == workspace_id,
        FeishuInbox.parameters["calendar_id"].as_string() == settings.feishu_calendar_id,
        FeishuInbox.finished_at.is_not(None),
        FeishuInbox.last_error.is_(None),
        FeishuInbox.response.is_not(None),
    ).order_by(FeishuInbox.finished_at.desc(), FeishuInbox.id.desc()))
    seen = set()
    for row in rows:
        deal_id = row.parameters["deal_id"]
        if deal_id in seen:
            continue
        seen.add(deal_id)
        has_events = row.response.get("event_id") or any(
            status.get("event_id") for status in row.response.get("releases", {}).values()
        )
        if has_events and workspace_id == settings.feishu_workspace_id:
            _enqueue_outbound(db, row, CALENDAR_SYNC, {
                "calendar_id": settings.feishu_calendar_id, "deal_id": deal_id, "reset": True,
            })
