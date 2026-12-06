"""Extract explicit, timezone-qualified buyer dates from an approved RFQ."""

import re
from datetime import datetime, tzinfo
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.services.documents import ParsedEvidence

DATE = r"\d{4}-\d{2}-\d{2}"
CLOCK = r"\d{2}:\d{2}(?::\d{2})?"
TIME = rf"{CLOCK}(?:\s*(?:Z|[+-]\d{{2}}:\d{{2}}))?"
STAMP = rf"{DATE}[ T]{TIME}"
DEADLINE = re.compile(
    r"^(?:buyer delivery deadline|requested delivery deadline|delivery deadline|"
    r"required delivery by|deliver by|买方到货期限|到货期限)\b\s*[:：|]?\s*(.*)$", re.I,
)
AVAILABILITY = re.compile(
    r"^(?:buyer available for factory inspection|buyer inspection availability|"
    r"buyer witness window|买方可验收时段|买方验收窗口)\b\s*[:：|]?\s*(.*)$", re.I,
)
BACKUP_AVAILABILITY = re.compile(
    r"^(?:backup buyer inspection window|备选买方验收窗口)\b\s*[:：|]?\s*(.*)$", re.I,
)
WINDOW = re.compile(rf"({STAMP})\s*(?:to\b|至|–|—|\s-\s)\s*({STAMP}|{TIME})", re.I)
OFFSET = re.compile(r"\b(?:UTC|GMT)\s*([+-]\d{2}:\d{2})\b", re.I)
ZONE = re.compile(r"\b(?:schedule timezone|all times in|times are shown in)\s*[:：]?\s*([A-Za-z_]+/[A-Za-z_]+)\b", re.I)


def _page_zone(text: str) -> tzinfo | None:
    offsets = set(OFFSET.findall(text))
    if len(offsets) == 1:
        try:
            return datetime.fromisoformat(f"2000-01-01T00:00{offsets.pop()}").tzinfo
        except ValueError:
            return None
    if offsets:
        return None
    if "beijing time" in text.casefold() or "北京时间" in text:
        return ZoneInfo("Asia/Shanghai")
    if match := ZONE.search(text):
        try:
            return ZoneInfo(match[1])
        except ZoneInfoNotFoundError:
            return None
    return None


def _timestamp(value: str, zone: tzinfo | None) -> datetime | None:
    value = re.sub(r"\s+(?=Z$|[+-]\d{2}:\d{2}$)", "", value.strip(), flags=re.I)
    try:
        parsed = datetime.fromisoformat(value.upper())
    except ValueError:
        return None
    if parsed.tzinfo is not None:
        return parsed
    if zone is None:
        return None
    first = parsed.replace(tzinfo=zone)
    return first if first.utcoffset() == parsed.replace(tzinfo=zone, fold=1).utcoffset() else None


def parse_buyer_delivery_timing(parsed: ParsedEvidence) -> dict[str, str | int]:
    durations: set[int] = set()
    departures: set[datetime] = set()
    cutoffs: set[datetime] = set()
    deadlines: set[datetime] = set()
    windows: set[tuple[datetime, datetime]] = set()
    backups: set[tuple[datetime, datetime]] = set()
    default_zone = _page_zone(parsed.passage or "")
    for _, text in parsed.pages:
        zone = _page_zone(text) or default_zone
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        for index, line in enumerate(lines):
            following = lines[index + 1] if index + 1 < len(lines) else ""
            if match := re.fullmatch(r"Requested inspection duration:\s*(\d{1,4}) minutes", line, re.I):
                minutes = int(match[1])
                if 1 <= minutes <= 1440:
                    durations.add(minutes)
            elif match := re.fullmatch(rf"(Requested fixed departure|Cargo cutoff):\s*({STAMP})", line, re.I):
                if value := _timestamp(match[2], zone):
                    (departures if match[1].casefold() == "requested fixed departure" else cutoffs).add(value)
            elif match := DEADLINE.fullmatch(line):
                value = re.fullmatch(STAMP, match[1] or following, re.I)
                if value and (deadline := _timestamp(value[0], zone)):
                    deadlines.add(deadline)
            elif match := (AVAILABILITY.fullmatch(line) or BACKUP_AVAILABILITY.fullmatch(line)):
                interval = WINDOW.fullmatch(match[1] or following)
                if interval and (start := _timestamp(interval[1], zone)):
                    end_value = interval[2]
                    if not re.match(DATE, end_value):
                        end_value = f"{start.date()} {end_value}"
                    if (end := _timestamp(end_value, start.tzinfo)) and end > start:
                        (backups if BACKUP_AVAILABILITY.fullmatch(line) else windows).add((start, end))

    timing: dict[str, str | int] = {}
    if len(durations) == 1:
        timing["test_minutes"] = durations.pop()
    if len(departures) == len(cutoffs) == 1:
        departure, cutoff = departures.pop(), cutoffs.pop()
        if departure >= cutoff:
            timing.update(fixed_departure=departure.isoformat(), cargo_cutoff=cutoff.isoformat())
    if len(deadlines) == 1:
        timing["due_at"] = next(iter(deadlines)).isoformat()
    if len(windows) == 1:
        start, end = next(iter(windows))
        if not deadlines or (len(deadlines) == 1 and end <= next(iter(deadlines))):
            timing.update(buyer_available_from=start.isoformat(), buyer_available_until=end.isoformat())
            if len(backups) == 1:
                backup_start, backup_end = next(iter(backups))
                if backup_start >= end:
                    timing.update(buyer_backup_from=backup_start.isoformat(), buyer_backup_until=backup_end.isoformat())
    return timing
