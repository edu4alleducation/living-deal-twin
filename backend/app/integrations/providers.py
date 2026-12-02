from __future__ import annotations

import hashlib
import html
import json
import re
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from email.utils import parsedate_to_datetime
from threading import Lock
from time import sleep
from typing import Any, Literal
from urllib.parse import quote, urlencode, urlsplit
from zoneinfo import ZoneInfo

import httpx
from pydantic import SecretStr

from app.config import Settings

ProviderName = Literal[
    "ted",
    "gleif",
    "zhihu",
    "zhihu_global",
    "zhihu_rag",
    "opensanctions",
    "eping",
    "adverse_news",
    "china_customs",
    "singapore_customs",
    "eu_trade",
    "eur_lex",
]
ProviderStatus = Literal["ok", "no_results", "not_configured", "unavailable"]
JsonObject = dict[str, Any]
API_RESPONSE_LOCATOR = "provider_api_response"

TED_ENDPOINT = "https://api.ted.europa.eu/v3/notices/search"
GLEIF_ENDPOINT = "https://api.gleif.org/api/v1/lei-records"
ZHIHU_ENDPOINT = "https://developer.zhihu.com"
OPENSANCTIONS_ENDPOINT = "https://api.opensanctions.org/match/sanctions"
EPING_SEARCH_ENDPOINT = "https://api.wto.org/eping/notifications/search"
EPING_DOCUMENT_ENDPOINT = "https://eping.wto.org/en/DOL/GetDocument"
ZHIDA_FAST = "zhida-fast-1p5"
ZHIDA_THINKING = "zhida-thinking-1p5"
ZHIDA_AGENT = "zhida-agent"
_ZHIHU_TIMEZONE = ZoneInfo("Asia/Shanghai")
_zhihu_quota_lock = Lock()
_zhihu_exhausted: dict[tuple[str, str], date] = {}
_zhihu_cooldowns: dict[tuple[str, str], datetime] = {}

TED_FIELDS = [
    "publication-number",
    "notice-title",
    "buyer-name",
    "buyer-country",
    "place-of-performance-country-proc",
    "publication-date",
    "deadline-receipt-tender-date-lot",
    "deadline-receipt-tender-time-lot",
    "notice-type",
    "classification-cpv",
    "identifier-lot",
    "procedure-identifier",
    "official-language",
    "selection-criterion-description-lot",
]
NOTICE_ID = re.compile(r"[0-9]{1,8}-[0-9]{4}")
LEI = re.compile(r"[A-Z0-9]{20}")
TED_DAY = re.compile(r"(\d{4}-\d{2}-\d{2})(Z|[+-]\d{2}:\d{2})?")


@dataclass(frozen=True)
class ProviderItem:
    external_id: str
    title: str
    content_sha256: str
    source_url: str | None
    published_at: datetime | None = None
    quote: str | None = None
    summary: str | None = None
    locator: str | None = None
    metadata: JsonObject | None = None


@dataclass(frozen=True)
class TedNotice(ProviderItem):
    buyer_label: str | None = None
    market: str | None = None
    deadline_at: datetime | None = None
    deadline_date: date | None = None


@dataclass(frozen=True)
class ProviderResult[Item: ProviderItem]:
    provider: ProviderName
    status: ProviderStatus
    message: str
    retrieved_at: datetime
    items: list[Item]
    response: JsonObject | None = None
    retryable: bool = False
    retry_after: int | None = None


class UpstreamError(Exception):
    def __init__(self, message: str = "The provider returned an unexpected response."):
        self.message = message


class ProviderRateLimit(UpstreamError):
    def __init__(self, retry_after: str | None):
        super().__init__("The provider quota or rate limit was reached.")
        self.retry_after = None
        if not retry_after:
            return
        try:
            if retry_after.isascii() and retry_after.isdecimal():
                seconds = int(retry_after)
            else:
                until = parsedate_to_datetime(retry_after)
                seconds = int((until.astimezone(UTC) - datetime.now(UTC)).total_seconds()) + 1
            self.retry_after = min(86400, max(1, seconds))
        except (ValueError, TypeError, OverflowError):
            pass


class ProviderQuotaExceeded(ProviderRateLimit):
    pass


def _zhihu_quota_day() -> date:
    return datetime.now(_ZHIHU_TIMEZONE).date()


def _check_zhihu_http_quota(response: httpx.Response) -> None:
    if response.status_code not in {402, 429}:
        return
    try:
        payload = response.json()
    except ValueError:
        return
    error = payload.get("error") if isinstance(payload, dict) else None
    if isinstance(error, dict) and error.get("code") == "insufficient_quota":
        raise ProviderQuotaExceeded(response.headers.get("Retry-After"))


def payload_hash(value: Any) -> str:
    return hashlib.sha256(
        json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def _text(value: Any) -> str:
    return value.replace("\x00", "").strip() if isinstance(value, str) else ""


def _plain(value: Any) -> str:
    return html.unescape(re.sub(r"<[^>]*>", "", _text(value))).strip().replace("\x00", "")


def _object(value: Any) -> JsonObject:
    if not isinstance(value, dict):
        raise UpstreamError()
    return value


def _array(value: Any) -> list[Any]:
    if not isinstance(value, list):
        raise UpstreamError()
    return value


def _texts(value: Any) -> list[str]:
    if isinstance(value, list):
        return [text for item in value if (text := _text(item))]
    return [text] if (text := _text(value)) else []


def _localized(value: Any) -> list[str]:
    if not isinstance(value, dict):
        return _texts(value)
    if english := _texts(value.get("eng")):
        return english
    return next((texts for _, v in sorted(value.items()) if (texts := _texts(v))), [])


def _web_url(value: Any) -> str | None:
    text = _text(value)
    try:
        parsed = urlsplit(text)
        if (
            parsed.scheme == "https"
            and parsed.hostname
            and parsed.username is None
            and parsed.password is None
            and not any(ord(char) < 32 for char in text)
        ):
            return text
    except ValueError:
        pass
    return None


def _secret(secret: SecretStr | None) -> str:
    return secret.get_secret_value().strip() if secret is not None else ""


def _ted_day(value: Any) -> tuple[date | None, str]:
    match = TED_DAY.fullmatch(_text(value))
    if not match:
        return None, ""
    try:
        return date.fromisoformat(match[1]), match[2] or ""
    except ValueError:
        return None, ""


def _publication_timestamp(value: Any) -> datetime | None:
    day, offset = _ted_day(value)
    if day is not None:
        value = f"{day.isoformat()}T00:00:00{offset}"
    try:
        parsed = datetime.fromisoformat(_text(value))
    except ValueError:
        return None
    return parsed.astimezone(UTC) if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _ted_deadline(notice: JsonObject) -> tuple[datetime | None, date | None]:
    if len(set(_texts(notice.get("identifier-lot")))) > 1:
        return None, None
    dates = sorted(set(_texts(notice.get("deadline-receipt-tender-date-lot"))))
    times = sorted(set(_texts(notice.get("deadline-receipt-tender-time-lot"))))
    if len(dates) != 1:
        return None, None
    day, offset = _ted_day(dates[0])
    if day is not None and len(times) == 1:
        try:
            clock = time.fromisoformat(times[0])
            if clock.tzinfo is None and offset:
                clock = time.fromisoformat(times[0] + offset)
            if clock.tzinfo is not None:
                return datetime.combine(day, clock).astimezone(UTC), day
        except ValueError:
            pass
    return None, day


def _ted_notice(notice: JsonObject) -> TedNotice:
    external_id = _text(notice.get("publication-number"))
    title = next(iter(_localized(notice.get("notice-title"))), "")
    if not NOTICE_ID.fullmatch(external_id) or not title:
        raise UpstreamError()
    buyers = _localized(notice.get("buyer-name"))
    markets = _texts(notice.get("place-of-performance-country-proc")) or _texts(
        notice.get("buyer-country")
    )
    deadline, deadline_date = _ted_deadline(notice)
    languages = list(dict.fromkeys(_texts(notice.get("official-language"))))
    criteria = _object(notice.get("selection-criterion-description-lot") or {})
    excerpt_languages = {value.lower() for value in languages} | {"eng"}
    return TedNotice(
        external_id=external_id,
        title=title[:500],
        content_sha256=payload_hash({field: notice.get(field) for field in TED_FIELDS}),
        source_url=f"https://ted.europa.eu/en/notice/-/detail/{external_id}",
        published_at=_publication_timestamp(notice.get("publication-date")),
        buyer_label=", ".join(dict.fromkeys(buyers))[:255] or None,
        market=", ".join(dict.fromkeys(markets))[:120] or None,
        deadline_at=deadline,
        deadline_date=deadline_date,
        metadata={
            "notice_type": _text(notice.get("notice-type")) or None,
            "cpv_codes": list(dict.fromkeys(_texts(notice.get("classification-cpv")))),
            "lot_ids": list(dict.fromkeys(_texts(notice.get("identifier-lot")))),
            "procedure_ids": list(dict.fromkeys(_texts(notice.get("procedure-identifier")))),
            "official_languages": languages,
            "selection_criterion_excerpts": {
                language: [excerpt[:500] for excerpt in _texts(value)[:4]]
                for language, value in criteria.items()
                if language in excerpt_languages
            },
        },
    )


def _eping_source(notice: JsonObject, identifier: str) -> str | None:
    path = re.sub(r"\.pdf$", "", _text(notice.get("dolLink")), flags=re.IGNORECASE)
    path = path.replace("\\", "/")
    if re.fullmatch(r"[0-9]+", identifier) and re.fullmatch(
        r"(?:[A-Za-z0-9_-]+/)+[A-Za-z0-9][A-Za-z0-9_.-]*", path
    ):
        params = urlencode({"dolLink": path, "notificationId": identifier})
        return f"{EPING_DOCUMENT_ENDPOINT}?{params}"

    document_url = _web_url(notice.get("notifiedDocumentLink"))
    if document_url:
        host = urlsplit(document_url).hostname
        if host == "wto.org" or (host and host.endswith(".wto.org")):
            return document_url
    return None


def _eping_notice(notice: JsonObject) -> ProviderItem:
    identifier = _text(notice.get("id"))
    symbol = _text(notice.get("documentSymbol"))
    title = _plain(html.unescape(_text(notice.get("title")))) or symbol
    if not identifier or len(identifier) > 255 or not title:
        raise UpstreamError()
    area = _text(notice.get("area"))
    notification_type = _text(notice.get("notificationType"))
    member = _text(notice.get("notifyingMember"))
    details = ["WTO ePing notification", area, notification_type, member, symbol]
    return ProviderItem(
        external_id=identifier,
        title=title[:500],
        content_sha256=payload_hash(notice),
        source_url=_eping_source(notice, identifier),
        published_at=_publication_timestamp(notice.get("distributionDate")),
        quote=_plain(html.unescape(_text(notice.get("description"))))[:1200] or None,
        summary=" · ".join(part for part in details if part)[:1200],
        locator=f"Notification {symbol or identifier}"[:255],
        metadata={
            "document_symbol": symbol or None,
            "area": area or None,
            "notification_type": notification_type or None,
            "notifying_member": member or None,
            "notifying_member_code": _text(notice.get("notifyingMemberCode")) or None,
            "products": _plain(html.unescape(_text(notice.get("productsFreeText"))))[:1200] or None,
            "hs_codes": _text(notice.get("hsCodeText")) or None,
            "ics_codes": _text(notice.get("icsCodeText")) or None,
        },
    )


class ProviderClient:
    def __init__(self, client: httpx.Client, settings: Settings):
        self.client = client
        self.settings = settings

    def _request(
        self, method: str, url: str, *, retry_rate_limit: bool = False,
        defer_rate_limit: bool = False, zhihu: bool = False, **kwargs: Any,
    ) -> JsonObject:
        try:
            response = self.client.request(method, url, **kwargs)
            if zhihu:
                _check_zhihu_http_quota(response)
            if defer_rate_limit and response.status_code == 429:
                raise ProviderRateLimit(response.headers.get("Retry-After"))
            if retry_rate_limit and response.status_code == 429:
                retry = ProviderRateLimit(response.headers.get("Retry-After"))
                wait = retry.retry_after
                if wait is not None and wait <= 3:
                    sleep(wait)
                    response = self.client.request(method, url, **kwargs)
                    if zhihu:
                        _check_zhihu_http_quota(response)
                    if response.status_code == 429:
                        raise ProviderRateLimit(response.headers.get("Retry-After"))
                else:
                    raise retry
            response.raise_for_status()
            return _object(response.json())
        except httpx.HTTPStatusError as exc:
            status = exc.response.status_code
            if status in {401, 403}:
                raise UpstreamError("The provider denied access.") from None
            if status in {402, 429}:
                raise UpstreamError("The provider quota or rate limit was reached.") from None
            raise UpstreamError("The provider could not complete the request.") from None
        except httpx.TimeoutException:
            raise UpstreamError("The provider request timed out.") from None
        except (httpx.RequestError, ValueError):
            raise UpstreamError() from None

    def _success[Item: ProviderItem](
        self, provider: ProviderName, items: list[Item], found: str, empty: str,
        *, response: JsonObject | None = None,
    ) -> ProviderResult[Item]:
        return ProviderResult(
            provider,
            "ok" if items else "no_results",
            found if items else empty,
            datetime.now(UTC),
            items,
            response,
        )

    def unavailable(self, provider: ProviderName, error: UpstreamError) -> ProviderResult:
        return ProviderResult(
            provider, "unavailable", error.message, datetime.now(UTC), [],
            retryable=not isinstance(error, ProviderQuotaExceeded),
            retry_after=error.retry_after if isinstance(error, ProviderRateLimit) else None,
        )

    def unconfigured(self, provider: ProviderName, message: str) -> ProviderResult:
        return ProviderResult(provider, "not_configured", message, datetime.now(UTC), [])

    def ted(self, query: str, limit: int) -> ProviderResult[TedNotice]:
        if NOTICE_ID.fullmatch(query):
            expert_query = f"publication-number = {query}"
            scope = "ALL"
        else:
            expert_query = "FT ~ " + json.dumps(query, ensure_ascii=False)
            scope = "ACTIVE"
        try:
            payload = self._request(
                "POST",
                TED_ENDPOINT,
                json={
                    "query": expert_query,
                    "scope": scope,
                    "page": 1,
                    "limit": limit,
                    "fields": TED_FIELDS,
                    "onlyLatestVersions": scope == "ACTIVE",
                },
            )
            if payload.get("timedOut") is True:
                raise UpstreamError("TED did not complete the search in time.")
            records = _array(payload.get("notices"))
            notices = [_ted_notice(_object(record)) for record in records[:limit]]
        except UpstreamError as exc:
            return self.unavailable("ted", exc)
        return self._success(
            "ted", notices, "TED returned notices.", "TED returned no notices for this search."
        )

    def gleif(self, query: str, limit: int) -> ProviderResult[ProviderItem]:
        try:
            if LEI.fullmatch(query.upper()):
                response = self.client.get(f"{GLEIF_ENDPOINT}/{query.upper()}")
                if response.status_code == 404:
                    records = []
                else:
                    response.raise_for_status()
                    records = [_object(response.json()).get("data")]
            else:
                payload = self._request(
                    "GET", GLEIF_ENDPOINT, params={"filter[fulltext]": query, "page[size]": limit}
                )
                records = _array(payload.get("data"))
            items = [self._lei_record(_object(record)) for record in records[:limit]]
        except (httpx.HTTPError, ValueError):
            return self.unavailable("gleif", UpstreamError("GLEIF could not complete the lookup."))
        except UpstreamError as exc:
            return self.unavailable("gleif", exc)
        return self._success(
            "gleif",
            items,
            "GLEIF returned registry candidates. Confirm the identifier and jurisdiction.",
            "GLEIF returned no records for this query.",
        )

    def _lei_record(self, record: JsonObject) -> ProviderItem:
        attributes = _object(record.get("attributes"))
        entity = _object(attributes.get("entity"))
        legal_name = _text(_object(entity.get("legalName")).get("name"))
        identifier = _text(record.get("id"))
        if not LEI.fullmatch(identifier) or not legal_name:
            raise UpstreamError()
        legal_address = _object(entity.get("legalAddress") or {})
        address = [
            *_texts(legal_address.get("addressLines")),
            *_texts(legal_address.get("city")),
            *_texts(legal_address.get("postalCode")),
            *_texts(legal_address.get("country")),
        ]
        metadata = {
            "jurisdiction": _text(entity.get("jurisdiction")),
            "registry_identifier": _text(entity.get("registeredAs")),
            "registry_authority": _text(_object(entity.get("registeredAt") or {}).get("id")),
            "entity_status": _text(entity.get("status")),
            "lei_status": _text(_object(attributes.get("registration") or {}).get("status")),
            "legal_address": ", ".join(address),
        }
        labels = {
            "jurisdiction": "Jurisdiction",
            "registry_identifier": "Registry ID",
            "registry_authority": "Registry authority",
            "entity_status": "Entity status",
            "lei_status": "LEI status",
            "legal_address": "Legal address",
        }
        details = " · ".join(f"{labels[key]} {value}" for key, value in metadata.items() if value)
        summary = f"Registry candidate · LEI {identifier}"
        return ProviderItem(
            external_id=identifier,
            title=legal_name[:500],
            content_sha256=payload_hash(record),
            source_url=f"{GLEIF_ENDPOINT}/{identifier}",
            summary=f"{summary} · {details}" if details else summary,
            locator="data.attributes.entity",
            metadata=metadata,
        )

    def opensanctions(
        self, query: str, limit: int, jurisdiction: str | None = None, *,
        lei: str | None = None, person: bool = False
    ) -> ProviderResult[ProviderItem]:
        api_key = _secret(self.settings.opensanctions_api_key)
        if not api_key:
            return self.unconfigured("opensanctions", "OpenSanctions screening is unconfigured.")
        properties = {"name": [query]}
        if jurisdiction:
            properties["country" if person else "jurisdiction"] = [jurisdiction]
        if lei:
            properties["leiCode"] = [lei]
        try:
            payload = self._request(
                "POST",
                OPENSANCTIONS_ENDPOINT,
                params={"limit": limit},
                json={"queries": {"subject": {
                    "schema": "Person" if person else "Organization", "properties": properties,
                }}},
                headers={"Authorization": f"ApiKey {api_key}"},
            )
            response = _object(_object(payload.get("responses")).get("subject"))
            if response.get("status", 200) != 200:
                raise UpstreamError("OpenSanctions could not complete the matching query.")
            items = [
                self._screen_candidate(_object(record))
                for record in _array(response.get("results"))[:limit]
            ]
        except UpstreamError as exc:
            return self.unavailable("opensanctions", exc)
        return self._success(
            "opensanctions",
            items,
            "OpenSanctions returned candidates from its sanctions dataset. "
            "Verify identity and scope.",
            "OpenSanctions returned no candidates from its sanctions dataset. "
            "Screening coverage and clearance remain unverified.",
            response=payload,
        )

    def _screen_candidate(self, record: JsonObject) -> ProviderItem:
        identifier = _text(record.get("id"))
        caption = _text(record.get("caption"))
        if not identifier or not caption:
            raise UpstreamError()
        properties = _object(record.get("properties") or {})
        score = record.get("score")
        metadata = {
            "score": score if isinstance(score, (float, int)) else None,
            "provider_match": record.get("match") is True,
            "datasets": _texts(record.get("datasets")),
            "topics": _texts(properties.get("topics")),
            "aliases": _texts(properties.get("alias"))[:10],
            "program_ids": _texts(properties.get("programId")),
        }
        details = ["Screening candidate"]
        if metadata["score"] is not None:
            details.append(f"Score {metadata['score']}")
        for key, label in (
            ("datasets", "Datasets"),
            ("topics", "Topics"),
            ("aliases", "Aliases"),
            ("program_ids", "Programmes"),
        ):
            if metadata[key]:
                details.append(f"{label} {', '.join(metadata[key])}")
        return ProviderItem(
            external_id=identifier[:255],
            title=caption[:500],
            content_sha256=payload_hash(record),
            source_url=f"https://www.opensanctions.org/entities/{quote(identifier, safe='')}/",
            summary=" · ".join(details)[:4000],
            locator=f"responses.subject.results[{identifier}]"[:255],
            metadata=metadata,
        )

    def _zhihu_keys(self, *, allow_backup: bool = True) -> list[str]:
        primary = _secret(self.settings.zhihu_access_secret)
        if not allow_backup:
            return [primary] if primary else []
        keys = (
            primary,
            _secret(getattr(self.settings, "zhihu_backup_access_secret", None)),
            _secret(getattr(self.settings, "zhihu_second_backup_access_secret", None)),
        )
        return list(dict.fromkeys(key for key in keys if key))

    def _zhihu_headers(self, secret: str | None = None) -> dict[str, str]:
        if secret is None:
            secret = _secret(self.settings.zhihu_access_secret)
        return {
            "Authorization": f"Bearer {secret}",
            "X-Request-Timestamp": str(int(datetime.now(UTC).timestamp())),
            "Content-Type": "application/json",
        }

    def _zhihu_daily_quota_empty(self, key: str, capability: str) -> bool:
        try:
            quota = self._request(
                "GET", ZHIHU_ENDPOINT + "/api/v1/quota", headers=self._zhihu_headers(key),
                params={"APIIDs": capability}, timeout=5.0,
            )
        except UpstreamError:
            return False
        rows = quota.get("Data")
        return quota.get("Code") == 0 and isinstance(rows, list) and any(
            isinstance(row, dict) and row.get("APIID") == capability
            and type(row.get("RemainingQuota")) is int and row["RemainingQuota"] == 0
            for row in rows
        )

    def zhihu_retry_at(self, capability: str) -> datetime | None:
        today = _zhihu_quota_day()
        keys = self._zhihu_keys(allow_backup=capability != "knowledge")
        reset = datetime.combine(today + timedelta(days=1), time(), _ZHIHU_TIMEZONE).astimezone(UTC)
        now = datetime.now(UTC)
        digests = [hashlib.sha256(key.encode()).hexdigest() for key in keys]
        with _zhihu_quota_lock:
            times = [
                reset if _zhihu_exhausted.get((digest, capability)) == today
                else _zhihu_cooldowns.get((digest, capability), now)
                for digest in digests
            ]
        earliest = min(times, default=now)
        return earliest if earliest > now else None

    def _zhihu_request(self, method: str, path: str, capability: str, **kwargs: Any) -> JsonObject:
        # The configured private knowledge base belongs to the primary account.
        keys = self._zhihu_keys(allow_backup=capability != "knowledge")
        if not keys:
            raise UpstreamError("Zhihu is unconfigured.")
        if not kwargs.get("retry_rate_limit"):
            kwargs["defer_rate_limit"] = True
        retry_at = self.zhihu_retry_at(capability)
        for key in keys:
            quota_key = (hashlib.sha256(key.encode()).hexdigest(), capability)
            today = _zhihu_quota_day()
            with _zhihu_quota_lock:
                if _zhihu_exhausted.get(quota_key) == today:
                    continue
                if _zhihu_cooldowns.get(quota_key, datetime.min.replace(tzinfo=UTC)) > datetime.now(UTC):
                    continue
            try:
                response = self._request(
                    method, ZHIHU_ENDPOINT + path, headers=self._zhihu_headers(key),
                    zhihu=True, **kwargs,
                )
                if response.get("Code") == 30002:
                    raise ProviderQuotaExceeded(None)
                if response.get("Code") == 30001:
                    raise ProviderRateLimit(None)
                return response
            except ProviderQuotaExceeded:
                pass
            except ProviderRateLimit as exc:
                if exc.retry_after or not self._zhihu_daily_quota_empty(key, capability):
                    with _zhihu_quota_lock:
                        _zhihu_cooldowns[quota_key] = datetime.now(UTC) + timedelta(
                            seconds=exc.retry_after or 45,
                        )
                    raise
            with _zhihu_quota_lock:
                _zhihu_exhausted[quota_key] = today
        with _zhihu_quota_lock:
            transient = any(
                _zhihu_exhausted.get((hashlib.sha256(key.encode()).hexdigest(), capability))
                != _zhihu_quota_day() for key in keys
            )
        if retry_at and transient:
            delay = (retry_at - datetime.now(UTC)).total_seconds()
            raise ProviderRateLimit(str(max(1, int(delay) + 1)))
        raise ProviderQuotaExceeded(None)

    def analysis_ready(self) -> bool:
        return getattr(self.settings, "zhida_enabled", True) and bool(self._zhihu_keys())

    def analysis_completion(
        self, model: str, instructions: str, content: str, *, schema: JsonObject
    ) -> str:
        schema_text = json.dumps(schema, ensure_ascii=False, separators=(",", ":"))
        return self.zhida_completion(
            model, f"{instructions}\nRespond with JSON matching this schema: {schema_text}", content
        )

    def zhida_completion(self, model: str, instructions: str, content: str) -> str:
        if not self.analysis_ready():
            raise UpstreamError("Zhihu Zhida analysis is disabled or unconfigured.")
        prompt = f"{instructions}\n\n<input_json>\n{content}\n</input_json>"
        read_timeout = {ZHIDA_FAST: 20.0, ZHIDA_THINKING: 35.0, ZHIDA_AGENT: 45.0}[model]
        payload = self._zhihu_request(
            "POST", "/v1/chat/completions", "zhida_openai",
            timeout=httpx.Timeout(read_timeout, connect=5.0),
            retry_rate_limit=True,
            json={
                "model": model,
                "stream": False,
                "messages": [{"role": "user", "content": prompt}],
            },
        )
        choices = _array(payload.get("choices"))
        if len(choices) != 1 or _object(choices[0]).get("finish_reason") != "stop":
            raise UpstreamError("Zhihu Zhida did not complete the analysis.")
        content = _text(_object(choices[0].get("message")).get("content"))
        if not content or len(content) > 20_000:
            raise UpstreamError("Zhihu Zhida did not return a usable analysis.")
        return content

    def zhihu_data(
        self, method: str, path: str, *, defer_rate_limit: bool = False,
        include_envelope: bool = False, **kwargs: Any,
    ) -> JsonObject:
        capability = "knowledge" if path.startswith("/api/v1/knowledge/") else path.rsplit("/", 1)[-1]
        payload = self._zhihu_request(method, path, capability, defer_rate_limit=defer_rate_limit, **kwargs)
        code = payload.get("Code")
        if code == 20001:
            raise UpstreamError("Zhihu denied access to this capability.")
        if code != 0:
            raise UpstreamError("Zhihu could not complete the request.")
        data = _object(payload.get("Data"))
        return payload if include_envelope else data

    def zhihu_search_ready(self) -> bool:
        return bool(self._zhihu_keys())

    def zhihu(
        self, query: str, limit: int, *, global_search: bool = False,
        defer_rate_limit: bool = False,
    ) -> ProviderResult[ProviderItem]:
        provider = "zhihu_global" if global_search else "zhihu"
        if not self._zhihu_keys():
            return self.unconfigured(provider, "Zhihu search is unconfigured.")
        endpoint = "global_search" if global_search else "zhihu_search"
        try:
            payload = self.zhihu_data(
                "GET", f"/api/v1/content/{endpoint}", params={"Query": query, "Count": limit},
                defer_rate_limit=defer_rate_limit, include_envelope=True,
            )
            data = _object(payload.get("Data"))
            records = data.get("Items")
            if global_search and not isinstance(records, list):
                raise UpstreamError("Zhihu global search did not return a results list.")
            items = []
            for record in _array(records)[:limit]:
                if not isinstance(record, dict) or not _plain(record.get("Title")):
                    if global_search:
                        raise UpstreamError("Zhihu global search returned an unreadable result.")
                    continue
                source_url = _web_url(record.get("Url"))
                if not (source_url or global_search):
                    continue
                items.append(self._zhihu_result(record, global_search))
        except ProviderRateLimit as exc:
            if defer_rate_limit:
                raise
            return self.unavailable(provider, exc)
        except UpstreamError as exc:
            return self.unavailable(provider, exc)
        return self._success(
            provider,
            items,
            "Zhihu returned research leads. Verify substantive claims against their sources.",
            "Zhihu returned no leads for this search.",
            response=payload,
        )

    @staticmethod
    def _zhihu_result(record: JsonObject, global_search: bool) -> ProviderItem:
        title = _plain(record.get("Title"))
        source_url = _web_url(record.get("Url"))
        identifier = _text(record.get("ContentID")) or payload_hash(source_url or record)
        author = _plain(record.get("AuthorName"))
        return ProviderItem(
            external_id=identifier[:255],
            title=title[:500],
            content_sha256=payload_hash(record),
            source_url=source_url,
            quote=_plain(record.get("ContentText"))[:1200] or None,
            summary=f"Zhihu research lead · {author}" if author else "Zhihu research lead",
            locator="global_search.Data.Items" if global_search else "zhihu_search.Data.Items",
            metadata={
                "content_type": _text(record.get("ContentType")),
                "author": author or None,
                "provider_timestamp": record.get("EditTime"),
            },
        )

    def zhihu_questions(self, query: str, limit: int) -> ProviderResult[ProviderItem]:
        if not self._zhihu_keys():
            return self.unconfigured("zhihu", "Zhihu question recommendations are unconfigured.")
        count = min(20, max(1, limit))
        try:
            data = self.zhihu_data(
                "GET", "/api/v1/user/question_recommendations",
                params={"Query": query, "Count": count},
            )
        except (ProviderQuotaExceeded, UpstreamError) as exc:
            return self.unavailable("zhihu", exc)
        questions = []
        for record in _array(data.get("Items"))[:count]:
            item = _object(record)
            title = _plain(item.get("Title"))
            link = _web_url(item.get("Url"))
            if not title or not link:
                continue
            url = urlsplit(link)
            if url.scheme != "https" or url.netloc not in {"www.zhihu.com", "zhihu.com"}:
                continue
            if not re.fullmatch(r"/question/\d+/?", url.path):
                continue
            canonical = f"https://www.zhihu.com{url.path.rstrip('/')}"
            questions.append(self._zhihu_result({"Title": title, "Url": canonical}, False))
        return self._success(
            "zhihu", questions, "Zhihu returned related questions.", "Zhihu returned no related questions.",
        )

    def zhihu_rag(self, query: str, limit: int) -> ProviderResult[ProviderItem]:
        base_id = _text(self.settings.zhihu_knowledge_base_id)
        if not self._zhihu_keys(allow_backup=False) or not re.fullmatch(r"[0-9]+", base_id):
            return self.unconfigured(
                "zhihu_rag", "A dedicated Zhihu knowledge base is unconfigured."
            )
        try:
            data = self.zhihu_data(
                "POST",
                "/api/v1/knowledge/search",
                json={"Query": query, "KnowledgeBaseIDs": [base_id], "Limit": limit},
            )
            items = [
                item
                for record in _array(data.get("Items"))[:limit]
                if isinstance(record, dict) and (item := self._rag_result(record, base_id))
            ]
        except UpstreamError as exc:
            return self.unavailable("zhihu_rag", exc)
        return self._success(
            "zhihu_rag",
            items,
            "Zhihu returned document-level passages from the assigned knowledge base.",
            "The assigned Zhihu knowledge base returned no passages.",
        )

    def _rag_result(self, record: JsonObject, base_id: str) -> ProviderItem | None:
        title = _plain(record.get("DocName"))
        if _text(record.get("KnowledgeBaseID")) != base_id or not title:
            return None
        content = record.get("Content")
        if not isinstance(content, list):
            return None
        passages = [text[:6000] for value in content[:6] if (text := _plain(value))]
        if not passages:
            return None
        source_url = _web_url(record.get("OriginUrl"))
        if source_url and urlsplit(source_url).query:
            source_url = None  # File origins may be temporary, signed download URLs.
        return ProviderItem(
            external_id=(_text(record.get("RecallContentID")) or payload_hash(record))[:255],
            title=title[:500],
            content_sha256=payload_hash(record),
            source_url=source_url,
            quote=passages[0][:1200],
            summary="Knowledge base research lead · document-level citation",
            locator=f"Knowledge base {base_id} · document-level excerpt"[:255],
            metadata={"passages": passages},
        )

    def eping(self, query: str, limit: int) -> ProviderResult[ProviderItem]:
        key = _secret(self.settings.wto_eping_subscription_key)
        if not key:
            return self.unconfigured("eping", "WTO ePing requires a notification API subscription.")
        try:
            payload = self._request(
                "GET",
                EPING_SEARCH_ENDPOINT,
                params={"language": "1", "freeText": query, "page": 1, "pageSize": limit},
                headers={"Ocp-Apim-Subscription-Key": key},
                follow_redirects=False,
            )
            items = [
                _eping_notice(_object(record)) for record in _array(payload.get("items"))[:limit]
            ]
        except UpstreamError as exc:
            return self.unavailable("eping", exc)
        return self._success(
            "eping",
            items,
            "WTO ePing returned notifications. Confirm applicability with the underlying measure.",
            "WTO ePing returned no notifications for this search.",
        )
