from __future__ import annotations

import csv
import re
import subprocess
import sys
from dataclasses import dataclass
from io import BytesIO, StringIO
from urllib.parse import quote, urlsplit

import httpx
from pypdf import PdfReader, PdfWriter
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
    pages: tuple[tuple[int, str], ...] = ()
    ocr_pages: frozenset[int] = frozenset()
    page_count: int = 0
    incomplete_pages: tuple[int, ...] = ()


def _pdf_pages(data: bytes) -> list[str]:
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

    return pages


def parse_pdf(data: bytes) -> ParsedEvidence:
    pages = _pdf_pages(data)
    search_pages = tuple((index, page) for index, page in enumerate(pages) if page.strip())
    for index, page in enumerate(pages):
        refs = REFERENCE_PATTERN.findall(page)
        units = QUANTITY_PATTERN.findall(page)
        if len(refs) == 1 and len(units) == 1:
            return ParsedEvidence(page[:3000], index, refs[0].upper(), int(units[0]), search_pages)
    for index, page in enumerate(pages):
        if page.strip():
            return ParsedEvidence(page[:3000], index, None, None, search_pages)
    return ParsedEvidence(None, None, None, None)


def _ocr_page(data: bytes, index: int) -> str:
    image = subprocess.run(
        [sys.executable, "-m", "app.services.ocr_render", str(index)],
        input=data,
        capture_output=True,
        check=True,
        timeout=6,
    ).stdout
    result = subprocess.run(
        ["tesseract", "stdin", "stdout", "-l", "eng+chi_sim", "tsv"],
        input=image,
        capture_output=True,
        check=True,
        timeout=8,
    )
    lines: dict[tuple[str, ...], list[str]] = {}
    for row in csv.DictReader(StringIO(result.stdout.decode("utf-8")), delimiter="\t"):
        value = (row.get("text") or "").strip()
        if not value:
            continue
        confidence = float(row["conf"])
        if confidence < (85 if any(char.isdigit() for char in value) else 60):
            # Keep an explicit break so a low-confidence token cannot become
            # an apparently exact quote after concatenation.
            value = "[unclear]"
        key = tuple(row[field] for field in ("block_num", "par_num", "line_num"))
        lines.setdefault(key, []).append(value)
    return "\n".join(" ".join(words) for words in lines.values())


def parse_enquiry_pdf(data: bytes) -> ParsedEvidence:
    pages = _pdf_pages(data)
    blank_pages = [index for index, page in enumerate(pages) if not page.strip()]
    ocr_pages = set()
    for index in blank_pages[:3]:
        try:
            pages[index] = _ocr_page(data, index)
            ocr_pages.add(index)
        except (OSError, ValueError, subprocess.SubprocessError):
            # Keep extracted text when the OCR runtime or a scanned page is unavailable.
            break
    budget = 48000
    excerpts = []
    incomplete = []
    for index, page in enumerate(pages):
        original = page.strip()
        text = original[:budget]
        if not text or len(text) != len(original) or len(page) >= MAX_TEXT or "[unclear]" in page.casefold():
            incomplete.append(index + 1)
        if text:
            excerpts.append((index, text))
            budget -= len(text)
    if not excerpts:
        return ParsedEvidence(None, None, None, None, page_count=len(pages),
                              incomplete_pages=tuple(incomplete))
    passage = "\n\n".join(text for _, text in excerpts)
    return ParsedEvidence(
        passage, excerpts[0][0], None, None, tuple(excerpts), frozenset(ocr_pages),
        len(pages), tuple(incomplete),
    )


def split_evidence_bundle(filename: str, data: bytes, parsed: ParsedEvidence) -> list[tuple[str, bytes]]:
    """Recover document boundaries from printed page-number resets in a merged PDF."""
    if parsed.page_count < 2:
        return []
    starts = [0]
    for index, page in parsed.pages:
        if not index or index in parsed.ocr_pages:
            continue
        lines = page.splitlines()
        header = "\n".join(lines[:6])
        if re.search(r"\b(?:addendum|annex|appendix)\b|附录|补充页", header, re.I):
            continue
        if any(re.fullmatch(r"\s*(?:page\s+)?1\s*(?:/|of)\s*[1-9]\d?\s*", line, re.I)
               for line in [*lines[:5], *lines[-3:]]):
            starts.append(index)
    if len(starts) == 1:
        return []
    reader = PdfReader(BytesIO(data))
    parts = []
    for start, end in zip(starts, [*starts[1:], parsed.page_count], strict=True):
        writer = PdfWriter()
        writer.append(reader, pages=(start, end), import_outline=False)
        output = BytesIO()
        writer.write(output)
        page_label = str(start + 1) if end == start + 1 else f"{start + 1}–{end}"
        parts.append((f"{filename[:-4][:130]} · 第 {page_label} 页.pdf", output.getvalue()))
    return parts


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

    def remove(self, keys: list[str]) -> None:
        try:
            response = httpx.request(
                "DELETE", f"{self.base}/{self.bucket}", headers=self.headers, json={"prefixes": keys}, timeout=8
            )
            response.raise_for_status()
        except httpx.HTTPError as exc:
            raise APIError(
                503, "storage_unavailable", "Private storage could not remove PDFs"
            ) from exc
