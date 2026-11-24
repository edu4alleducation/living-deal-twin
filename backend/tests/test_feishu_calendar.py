from datetime import UTC, datetime
from uuid import UUID

import httpx

from app.config import Settings
from app.integrations.feishu_http import FeishuClient


def test_calendar_create_is_idempotent_and_reuses_event_on_move():
    requests = []

    def calendar(request):
        requests.append(request)
        if request.url.path.endswith("/events"):
            assert request.url.params["idempotency_key"] == "99999999-9999-4999-8999-999999999999"
            return httpx.Response(200, json={"code": 0, "data": {"event": {"event_id": "evt-1"}}})
        return httpx.Response(200, json={"code": 0})

    with httpx.Client(base_url="https://open.feishu.cn", transport=httpx.MockTransport(calendar)) as http:
        client = FeishuClient(http, Settings())
        client.token = "test-token"
        start = datetime(2026, 12, 1, 1, tzinfo=UTC)
        end = datetime(2026, 12, 1, 2, tzinfo=UTC)
        event = client.put_calendar_event(
            "demo@group.calendar.feishu.cn", None, UUID("99999999-9999-4999-8999-999999999999"),
            "现场验收", "", start, end,
        )
        assert client.put_calendar_event(
            "demo@group.calendar.feishu.cn", event, UUID("99999999-9999-4999-8999-999999999999"),
            "视频验收", "", start.replace(day=2), end.replace(day=2),
        ) == event
        client.remove_calendar_event("demo@group.calendar.feishu.cn", event)
    assert [r.method for r in requests] == ["POST", "PATCH", "DELETE"]
    assert requests[1].url.path.endswith("/events/evt-1")
    assert b'"timestamp":"1796173200"' in requests[1].content
