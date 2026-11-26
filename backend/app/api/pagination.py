from __future__ import annotations

import base64
import binascii
import json
import uuid
from collections.abc import Iterable, Mapping
from typing import Any


class InvalidCursor(ValueError):
    """Raised when a cursor cannot be trusted for the requested list."""


_CURSOR_VERSION = 1
_MAX_CURSOR_LENGTH = 4096


def _urlsafe_encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _urlsafe_decode(value: str) -> bytes:
    if not value or len(value) % 4 == 1:
        raise InvalidCursor("invalid cursor encoding")
    try:
        encoded = value.encode("ascii")
        return base64.b64decode(encoded + b"=" * (-len(encoded) % 4), altchars=b"-_", validate=True)
    except (binascii.Error, UnicodeEncodeError, ValueError) as exc:
        raise InvalidCursor("invalid cursor encoding") from exc


def encode_cursor(
    endpoint: str,
    workspace_id: uuid.UUID,
    filters: Mapping[str, Any],
    sort: Mapping[str, Any],
) -> str:
    payload = {
        "version": _CURSOR_VERSION,
        "endpoint": endpoint,
        "workspace": str(workspace_id),
        "filters": dict(filters),
        "sort": dict(sort),
    }
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    return _urlsafe_encode(raw.encode("utf-8"))


def decode_cursor(
    cursor: str,
    endpoint: str,
    workspace_id: uuid.UUID,
    filters: Mapping[str, Any],
    sort_keys: Iterable[str],
) -> dict[str, Any]:
    if not isinstance(cursor, str) or not cursor or len(cursor) > _MAX_CURSOR_LENGTH:
        raise InvalidCursor("invalid cursor")
    try:
        payload = json.loads(_urlsafe_decode(cursor).decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise InvalidCursor("invalid cursor payload") from exc
    if not isinstance(payload, dict):
        raise InvalidCursor("invalid cursor payload")
    required_keys = {"version", "endpoint", "workspace", "filters", "sort"}
    if set(payload) != required_keys:
        raise InvalidCursor("invalid cursor payload")
    if (
        type(payload["version"]) is not int
        or payload["version"] != _CURSOR_VERSION
        or type(payload["endpoint"]) is not str
        or payload["endpoint"] != endpoint
        or type(payload["workspace"]) is not str
        or payload["workspace"] != str(workspace_id)
    ):
        raise InvalidCursor("cursor does not match this request")
    expected_filters = dict(filters)
    actual_filters = payload["filters"]
    if not isinstance(actual_filters, dict) or set(actual_filters) != set(expected_filters):
        raise InvalidCursor("cursor does not match this request")
    for key, expected in expected_filters.items():
        actual = actual_filters[key]
        if expected is None:
            if actual is not None:
                raise InvalidCursor("cursor does not match this request")
        elif type(actual) is not type(expected) or actual != expected:
            raise InvalidCursor("cursor does not match this request")
    sort = payload.get("sort")
    expected_keys = set(sort_keys)
    if (
        not isinstance(sort, dict)
        or set(sort) != expected_keys
        or any(type(value) not in {str, int, float} for value in sort.values())
    ):
        raise InvalidCursor("invalid cursor sort key")
    return sort
