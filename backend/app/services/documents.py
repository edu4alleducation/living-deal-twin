from __future__ import annotations

import re
from dataclasses import dataclass
from io import BytesIO
from urllib.parse import quote, urlsplit

import httpx
from pypdf import PdfReader
from pypdf.errors import PyPdfError

from app.config import Settings
from app.errors import APIError

MAX_PDF_BYTES = 3 * 1024 * 1024
MAX_PAGES = 24
MAX_TEXT = 36_000
MAX_CONTENT_BYTES = 3 * 1024 * 1024
REFERENCE_PATTERN = re.compile(
    r"(?im)^\s*(?:reference\s+id|参考编号|业绩编号)[：:]\s*([\w.-]{1,100})\s*$"
)
QUANTITY_PATTERN = re.compile(
    r"(?im)^\s*(?:quantity|数量)[：:]\s*([1-9]\d{0,7})\s*(?:units?|台|件)?\s*$"
)


@dataclass(frozen=True)
class ParsedEvidence:
    passage: str | None
    page_index: int | None
    reference_id: str | None
    units: int | None


def parse_pdf(data: bytes) -> ParsedEvidence:
    if len(data) > MAX_PDF_BYTES:
        raise APIError(413, "pdf_too_large", "Upload a PDF of at most 3 MiB", {})
    if not data.startswith(b"%PDF-"):
        raise APIError(422, "invalid_pdf", "The uploaded file is not a valid PDF", {})
    try:
        reader = PdfReader(BytesIO(data))
        if reader.is_encrypted:
            raise APIError(422, "encrypted_pdf", "Upload an unlocked PDF", {})
        if len(reader.pages) > MAX_PAGES:
            raise APIError(422, "too_many_pages", "Upload a PDF with at most 24 pages", {})
        pages = []
        for page in reader.pages:
            content = page.get_contents()
            if content is not None and len(content.get_data()) > MAX_CONTENT_BYTES:
                raise APIError(422, "pdf_page_limit", "A page exceeds the processing budget", {})
            pages.append((page.extract_text() or "")[:MAX_TEXT])
    except (PyPdfError, ValueError, TypeError, OverflowError, RecursionError) as exc:
        raise APIError(422, "invalid_pdf", "The PDF could not be read", {}) from exc

    for index, page in enumerate(pages):
        refs = REFERENCE_PATTERN.findall(page)
        units = QUANTITY_PATTERN.findall(page)
        if len(refs) == 1 and len(units) == 1:
            return ParsedEvidence(page[:3000], index, refs[0].upper(), int(units[0]))
    for index, page in enumerate(pages):
        if page.strip():
            return ParsedEvidence(page[:3000], index, None, None)
    return ParsedEvidence(None, None, None, None)


class PrivateStorage:
    def __init__(self, settings: Settings):
        url = urlsplit(settings.supabase_url or "")
        key = settings.supabase_secret_key
        if url.scheme != "https" or not url.hostname or not key:
            raise APIError(503, "storage_unavailable", "Private storage is not configured", {})
        self.base = f"{settings.supabase_url.rstrip('/')}/storage/v1/object"
        self.bucket = quote(settings.evidence_bucket, safe="")
        self.headers = {"apikey": key.get_secret_value()}
        if not key.get_secret_value().startswith("sb_secret_"):
            self.headers["Authorization"] = f"Bearer {key.get_secret_value()}"

    def request(self, method: str, key: str, data: bytes | None = None) -> httpx.Response:
        path = f"{self.base}/{self.bucket}/{quote(key, safe='/')}"
        headers = dict(self.headers)
        if data is not None:
            headers.update({"Content-Type": "application/pdf", "x-upsert": "false"})
        try:
            response = httpx.request(method, path, headers=headers, content=data, timeout=10)
            response.raise_for_status()
            return response
        except httpx.HTTPError as exc:
            raise APIError(
                503, "storage_unavailable", "Private storage could not complete the request", {}
            ) from exc

    def put(self, key: str, data: bytes) -> None:
        self.request("POST", key, data)

    def get(self, key: str) -> bytes:
        return self.request("GET", key).content
