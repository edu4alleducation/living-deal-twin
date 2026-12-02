from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import time
import uuid
from collections.abc import Mapping
from datetime import datetime
from email.message import Message
from typing import Any
from urllib.parse import quote

import httpx
from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from fastapi import Request
from pydantic import SecretStr

from app.config import Settings
from app.errors import APIError
from app.services.documents import MAX_PDF_BYTES

MAX_CALLBACK_BYTES = 64 * 1024
SIGNATURE_MAX_AGE = 300


def secret_value(secret: SecretStr | str | None) -> str:
    if isinstance(secret, SecretStr):
        return secret.get_secret_value()
    return secret or ""


def secret_matches(candidate: object, expected: str) -> bool:
    return bool(
        expected
        and isinstance(candidate, str)
        and hmac.compare_digest(
            candidate.encode("utf-8", errors="surrogatepass"), expected.encode("utf-8")
        )
    )


def json_object(value: object) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def parse_json(value: str | bytes) -> dict[str, Any]:
    try:
        return json_object(json.loads(value))
    except (ValueError, RecursionError):
        return {}


async def read_callback(request: Request) -> bytes:
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_CALLBACK_BYTES:
            raise APIError(413, "feishu_body_too_large", "Feishu callback is too large")
        body.extend(chunk)
    return bytes(body)


def _verify_signature(body: bytes, headers: Mapping[str, str], key: str) -> bool:
    timestamp = headers.get("X-Lark-Request-Timestamp", "")
    nonce = headers.get("X-Lark-Request-Nonce", "")
    if not timestamp.isascii() or not timestamp.isdigit() or len(timestamp) > 16:
        return False
    if not nonce or len(nonce) > 128 or abs(time.time() - int(timestamp)) > SIGNATURE_MAX_AGE:
        return False
    digest = hashlib.sha256((timestamp + nonce + key).encode("utf-8") + body).hexdigest()
    return secret_matches(headers.get("X-Lark-Signature"), digest)


def _decrypt(encrypted: str, key: str) -> dict[str, Any]:
    try:
        data = base64.b64decode(encrypted, validate=True)
        decryptor = Cipher(
            algorithms.AES(hashlib.sha256(key.encode("utf-8")).digest()), modes.CBC(data[:16])
        ).decryptor()
        padded = decryptor.update(data[16:]) + decryptor.finalize()
        unpadder = padding.PKCS7(128).unpadder()
        return parse_json(unpadder.update(padded) + unpadder.finalize())
    except (binascii.Error, ValueError):
        return {}


def verify_callback(raw: bytes, headers: Mapping[str, str], settings: Settings) -> dict[str, Any]:
    token = secret_value(settings.feishu_verification_token)
    key = secret_value(settings.feishu_encrypt_key)
    if not token:
        raise APIError(503, "feishu_disabled", "Feishu is not configured")
    payload = parse_json(raw)
    if key:
        encrypted = payload.get("encrypt")
        if not isinstance(encrypted, str):
            raise APIError(401, "feishu_unauthorized", "Invalid Feishu callback")
        has_signature = any(
            name in headers
            for name in ("X-Lark-Signature", "X-Lark-Request-Timestamp", "X-Lark-Request-Nonce")
        )
        if has_signature and not _verify_signature(raw, headers, key):
            raise APIError(401, "feishu_unauthorized", "Invalid Feishu callback")
        payload = _decrypt(encrypted, key)
        # Feishu's encrypted URL verification request may omit the signature headers.
        if payload.get("type") != "url_verification" and not has_signature:
            raise APIError(401, "feishu_unauthorized", "Invalid Feishu callback")
    received_token = (
        payload.get("token")
        if payload.get("type") == "url_verification"
        else json_object(payload.get("header")).get("token")
    )
    if not secret_matches(received_token, token):
        raise APIError(401, "feishu_unauthorized", "Invalid Feishu callback")
    return payload


class FeishuUpstreamError(Exception):
    """A recoverable outbound Feishu service failure."""


def open_feishu_http() -> httpx.Client:
    return httpx.Client(base_url="https://open.feishu.cn", timeout=8.0, follow_redirects=False)


class FeishuClient:
    def __init__(self, client: httpx.Client, settings: Settings):
        self.client = client
        self.settings = settings
        self.token: str | None = None

    def _response_json(self, response: httpx.Response) -> dict[str, Any]:
        response.raise_for_status()
        data = parse_json(response.content)
        if data.get("code") != 0:
            raise FeishuUpstreamError()
        return data

    def _headers(self) -> dict[str, str]:
        if self.token is None:
            data = self._response_json(
                self.client.post(
                    "/open-apis/auth/v3/tenant_access_token/internal",
                    json={
                        "app_id": self.settings.feishu_app_id,
                        "app_secret": secret_value(self.settings.feishu_app_secret),
                    },
                )
            )
            token = data.get("tenant_access_token")
            if not isinstance(token, str) or not token:
                raise FeishuUpstreamError()
            self.token = token
        return {"Authorization": f"Bearer {self.token}"}

    def send(
        self,
        chat_id: str,
        key: uuid.UUID,
        message: dict[str, Any],
        *,
        reply_to: str | None = None,
    ) -> str | None:
        payload = {
            "uuid": str(key),
            "msg_type": message["msg_type"],
            "content": json.dumps(message["content"], ensure_ascii=False),
        }
        if reply_to:
            result = self._response_json(
                self.client.post(
                    f"/open-apis/im/v1/messages/{reply_to}/reply",
                    headers=self._headers(),
                    json={**payload, "reply_in_thread": True},
                )
            )
        else:
            result = self._response_json(
                self.client.post(
                    "/open-apis/im/v1/messages",
                    headers=self._headers(),
                    params={"receive_id_type": "chat_id"},
                    json={**payload, "receive_id": chat_id},
                )
            )
        message_id = json_object(result.get("data")).get("message_id")
        return message_id if isinstance(message_id, str) else None

    def replace_card(self, message_id: str, content: dict[str, Any]) -> bool:
        response = self.client.patch(
            f"/open-apis/im/v1/messages/{quote(message_id, safe='')}",
            headers=self._headers(),
            json={"content": json.dumps(content, ensure_ascii=False)},
        )
        code = parse_json(response.content).get("code")
        if response.status_code == 429 or response.status_code >= 500 or code == 99991400:
            raise FeishuUpstreamError()
        return response.is_success and code == 0

    def put_calendar_event(
        self, calendar_id: str, event_id: str | None, create_key: uuid.UUID,
        title: str, description: str, start: datetime, end: datetime, *, busy: bool = True,
    ) -> str:
        path = f"/open-apis/calendar/v4/calendars/{quote(calendar_id, safe='')}/events"
        payload = {
            "summary": title,
            "description": description,
            "start_time": {"timestamp": str(int(start.timestamp())), "timezone": "Asia/Shanghai"},
            "end_time": {"timestamp": str(int(end.timestamp())), "timezone": "Asia/Shanghai"},
            "visibility": "default",
            "free_busy_status": "busy" if busy else "free",
        }
        headers = self._headers()
        if event_id:
            self._response_json(self.client.patch(
                f"{path}/{quote(event_id, safe='')}", headers=headers, json=payload,
            ))
            return event_id
        data = self._response_json(self.client.post(
            path, headers=headers, params={"idempotency_key": str(create_key)}, json=payload,
        ))
        event = json_object(json_object(data.get("data")).get("event"))
        result = event.get("event_id")
        if not isinstance(result, str) or not result:
            raise FeishuUpstreamError()
        return result

    def remove_calendar_event(self, calendar_id: str, event_id: str) -> None:
        path = f"/open-apis/calendar/v4/calendars/{quote(calendar_id, safe='')}/events"
        result = self.client.delete(f"{path}/{quote(event_id, safe='')}", headers=self._headers())
        if result.status_code == 404 and parse_json(result.content).get("code") == 193001:
            return  # Feishu has already removed the event.
        self._response_json(result)

    def get_message(self, message_id: str) -> dict[str, Any]:
        result = self._response_json(
            self.client.get(f"/open-apis/im/v1/messages/{message_id}", headers=self._headers())
        )
        items = json_object(result.get("data")).get("items")
        if not isinstance(items, list) or len(items) != 1:
            raise APIError(422, "feishu_enquiry_file", "请回复买方的询盘 PDF。")
        return json_object(items[0])

    def download_pdf(
        self, message_id: str, file_key: str, filename: str | None
    ) -> tuple[bytes, str]:
        with self.client.stream(
            "GET",
            f"/open-apis/im/v1/messages/{message_id}/resources/{file_key}",
            headers=self._headers(),
            params={"type": "file"},
        ) as response:
            response.raise_for_status()
            if filename is None:
                disposition = Message()
                disposition["Content-Disposition"] = response.headers.get("Content-Disposition", "")
                filename = disposition.get_filename() or "evidence.pdf"
            filename = filename.replace("\\", "/").rsplit("/", 1)[-1].strip()
            if (
                not filename.lower().endswith(".pdf")
                or len(filename) > 240
                or not filename.isprintable()
            ):
                raise APIError(422, "feishu_pdf_only", "请上传 PDF 附件。")
            data = bytearray()
            for chunk in response.iter_bytes(chunk_size=65536):
                if len(data) + len(chunk) > MAX_PDF_BYTES:
                    limit = MAX_PDF_BYTES // (1024 * 1024)
                    raise APIError(
                        413, "feishu_pdf_too_large", f"PDF 附件须小于或等于 {limit} MiB。"
                    )
                data.extend(chunk)
            if not data.startswith(b"%PDF-"):
                raise APIError(422, "feishu_pdf_only", "请上传 PDF 附件。")
            return bytes(data), filename
