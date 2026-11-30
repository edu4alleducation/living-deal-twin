"""Project the saved Zhihu search receipt and its linked article excerpts."""

import json
import re
from urllib.parse import urlsplit
from uuid import UUID

from app.api.schemas import StrictModel
from app.db.models import Evidence, SourceSnapshot
from app.integrations.providers import API_RESPONSE_LOCATOR, _plain


class NewsLead(StrictModel):
    evidence_id: UUID
    title: str
    publisher: str | None = None
    excerpt: str | None = None


class NewsSearch(StrictModel):
    subject: str | None = None
    completed_queries: int | None = None
    total_queries: int | None = None
    leads: list[NewsLead]


def _excerpt(quote: str | None, subject: str | None) -> str | None:
    lines = [
        sentence.strip() for sentence in re.split(r"\n+|(?<=[.!?])\s+|(?<=[。！？])", quote or "")
        if len(sentence.strip()) >= 25
    ]
    sentences = [line for line in lines if line.endswith((".", "?", "!", "。", "？", "！"))] or lines
    selected = next((sentence for sentence in sentences if subject and subject.casefold() in sentence.casefold()),
                    sentences[0] if sentences else "")
    return selected[:177].rstrip() + "…" if len(selected) > 180 else selected or None


def summarize_news_evidence(records: list[tuple[Evidence, SourceSnapshot]]) -> NewsSearch | None:
    if not records:
        return None
    responses = []
    for evidence, _ in records:
        if evidence.locator == API_RESPONSE_LOCATOR:
            try:
                parsed = json.loads(evidence.quote or "null")
            except ValueError:
                continue
            if isinstance(parsed, list):
                responses.extend(entry for entry in parsed if isinstance(entry, dict))
    subject = None
    titles = {}
    for result in responses:
        if subject is None:
            match = re.match(r'^"([^"]+)"', str(result.get("query", "")))
            subject = match[1] if match else None
        response = result.get("response")
        data = response.get("Data") if isinstance(response, dict) else None
        raw_items = data.get("Items") if isinstance(data, dict) else None
        if not isinstance(raw_items, list):
            continue
        for raw in raw_items:
            if not isinstance(raw, dict) or not (title := _plain(raw.get("Title"))):
                continue
            for key in ("Url", "ContentID"):
                if isinstance(raw.get(key), str) and raw[key]:
                    titles.setdefault(raw[key], title[:300])
    leads = []
    for evidence, source in records:
        if evidence.locator == API_RESPONSE_LOCATOR:
            continue
        try:
            publisher = urlsplit(source.source_url or "").hostname
        except ValueError:
            publisher = None
        title = titles.get(source.source_url) or titles.get(source.external_id)
        summary = evidence.summary or ""
        if not title and summary and not summary.startswith("Zhihu research lead"):
            title = summary
        excerpt = _excerpt(evidence.quote, subject)
        if title or excerpt:
            leads.append(NewsLead(
                evidence_id=evidence.id, title=title or "检索摘录",
                publisher=publisher, excerpt=excerpt,
            ))
    return NewsSearch(
        subject=subject,
        completed_queries=sum(result.get("status") in ("ok", "no_results") for result in responses) if responses else None,
        total_queries=len(responses) or None,
        leads=leads[:4],
    )
