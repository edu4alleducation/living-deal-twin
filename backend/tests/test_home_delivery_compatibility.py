from __future__ import annotations

from datetime import datetime
from types import SimpleNamespace
from uuid import uuid4

from app.services.delivery import DeliveryRecord, schedule


def test_schedule_reads_persisted_completion_receipt_without_writing() -> None:
    actor = uuid4()
    document_id = uuid4()
    completed_at = datetime.fromisoformat("2026-11-27T09:00:00+00:00")
    persisted = {
        "order": {"actor": str(actor), "at": completed_at.isoformat()},
        "completion": {
            "actor": str(actor),
            "at": completed_at.isoformat(),
            "document_id": str(document_id),
        },
        "inputs": {
            "ready_at": "2026-11-27T08:00:00+00:00",
            "due_at": "2026-11-28T08:00:00+00:00",
            "test_minutes": 60,
            "freight": [
                {
                    "label": "standard freight",
                    "cutoff": "2026-11-27T12:00:00+00:00",
                    "departure": "2026-11-27T13:00:00+00:00",
                    "arrival": "2026-11-28T08:00:00+00:00",
                    "cost": 10,
                }
            ],
        },
    }

    record = DeliveryRecord.model_validate(persisted)
    assert record.completion is not None
    assert record.completion.document_id == document_id
    assert DeliveryRecord.model_validate(record.model_dump(mode="json")).model_dump(
        mode="json"
    ) == record.model_dump(mode="json")

    deal = SimpleNamespace(id=uuid4(), title="completed order", delivery=persisted, revision=3)

    class ReadOnlyDB:
        def __init__(self):
            self.writes = []

        def scalars(self, *_args, **_kwargs):
            return [deal]

        def add(self, *args, **kwargs):
            self.writes.append(("add", args, kwargs))

        def flush(self, *args, **kwargs):
            self.writes.append(("flush", args, kwargs))

    db = ReadOnlyDB()
    workspace = SimpleNamespace(
        id=uuid4(),
        test_slots=[
            {
                "label": "inspection",
                "start": "2026-11-27T09:00:00+00:00",
                "end": "2026-11-27T10:00:00+00:00",
            }
        ],
    )

    result = schedule(db, workspace)

    assert len(result.orders) == 1
    assert result.orders[0].record.completion is not None
    assert result.orders[0].record.completion.document_id == document_id
    assert deal.delivery == persisted
    assert db.writes == []
