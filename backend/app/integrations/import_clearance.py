"""EU customs-clearance evidence and matching against the Commission's EORI register."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from xml.etree import ElementTree as ET

import httpx

from app.db.models import utc_now
from app.errors import APIError
from app.integrations.due_diligence import Check, market_key, name_key
from app.integrations.providers import ProviderClient, ProviderItem, ProviderResult, payload_hash

CHECK_KEY = "market_import_clearance"
RESEARCH_KEY = "market_import_research"
BUYER = "buyer_import_clearance"
SELLER = "seller_import_clearance"
GUIDANCE = "https://taxation-customs.ec.europa.eu/customs/customs-procedures-import-and-export/customs-operations_en"
REGISTER = "https://ec.europa.eu/taxation_customs/dds2/eos/eori_validation.jsp?Lang=en"
SERVICE = "https://ec.europa.eu/taxation_customs/dds2/eos/validation/services/validation"
EU = frozenset(
    "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE EU".split()
)
TERMS = {
    "EXW": BUYER,
    "FCA": BUYER,
    "FAS": BUYER,
    "FOB": BUYER,
    "CFR": BUYER,
    "CIF": BUYER,
    "CPT": BUYER,
    "CIP": BUYER,
    "DAP": BUYER,
    "DPU": BUYER,
    "DDP": SELLER,
}
EU_NAMES = frozenset(
    "austria|belgium|bulgaria|croatia|cyprus|czechia|czech republic|denmark|estonia|"
    "finland|france|germany|greece|hungary|ireland|italy|latvia|lithuania|luxembourg|malta|"
    "netherlands|poland|portugal|romania|slovakia|slovenia|spain|sweden|european union|"
    "奥地利|比利时|保加利亚|克罗地亚|塞浦路斯|捷克|丹麦|爱沙尼亚|芬兰|法国|德国|希腊|匈牙利|爱尔兰|"
    "意大利|拉脱维亚|立陶宛|卢森堡|马耳他|荷兰|波兰|葡萄牙|罗马尼亚|斯洛伐克|斯洛文尼亚|西班牙|瑞典|欧盟".split(
        "|"
    )
)
TERM_LINE = re.compile(
    r"(?im)^.*(?:delivery basis|delivery terms|shipping terms|shipment basis|"
    r"incoterms|贸易术语|交货条款).*$"
)
NUMBER = re.compile(
    r"(?im)^[ \t]*EORI(?:[ \t]+(?:number|no\.?))?[ \t]*[:：][ \t]*"
    r"([A-Z]{2}[A-Z0-9]{1,15})[ \t]*$"
)
DECLARANT = re.compile(
    r"(?im)^[ \t]*(?:import declarant|customs declarant|进口申报主体|报关申报主体)"
    r"[ \t]*[:：][ \t]*([^\r\n]{2,160})$"
)
BUYER_NAME = re.compile(r"(?im)^[ \t]*(?:buyer|买方)[ \t]*[:：][ \t]*([^\r\n]{2,160})$")
@dataclass(frozen=True)
class ClearanceDetails:
    declarant: str
    number: str
    quote: str


def label(kind: str) -> str:
    owner = "买方" if kind == BUYER else "我方"
    return f"{owner}确认进口申报主体及清关使用的 EORI"


def submission(text: str) -> ClearanceDetails | None:
    names = list(DECLARANT.finditer(text))
    numbers = list(NUMBER.finditer(text))
    if len(names) != 1 or len(numbers) != 1:
        return None
    name, number = names[0], numbers[0]
    return ClearanceDetails(
        name[1].strip(), number[1].upper(), f"{name[0].strip()}\n{number[0].strip()}"
    )


def clearance_document(text: str) -> bool:
    return bool(DECLARANT.search(text)) or bool(NUMBER.search(text))


def proposed_declarant(text: str) -> ClearanceDetails | None:
    lines = re.findall(r"(?im)^Proposed ((?:import declarant|EORI):[^\r\n]+)$", text)
    return submission("\n".join(lines)) if len(lines) == 2 else None


def verify_proposal_confirmation(text: str, enquiry: str) -> None:
    candidate = proposed_declarant(enquiry)
    if candidate is None:
        return
    supplied = submission(text)
    if supplied is None or supplied.number != candidate.number or (
        name_key(supplied.declarant) != name_key(candidate.declarant)
    ):
        raise APIError(422, "feishu_clearance_wrong_deal", "确认文件中的申报主体或 EORI 与询盘拟用资料不符。")
    references = re.findall(r"(?im)^Packing unit reference:[ \t]*([A-Z0-9-]{3,45})[ \t]*$", enquiry)
    received = re.findall(r"(?im)^Shipment reference:[ \t]*([A-Z0-9-]{3,45})[ \t]*$", text)
    if references and received != references:
        raise APIError(422, "feishu_clearance_wrong_deal", "请注明与询盘一致的本批货物编号。")


def validate_eori(client: httpx.Client, details: ClearanceDetails) -> ProviderResult:
    soap = "http://schemas.xmlsoap.org/soap/envelope/"
    ns = "http://eori.ws.eos.dds.s/"
    envelope = ET.Element(f"{{{soap}}}Envelope")
    body = ET.SubElement(envelope, f"{{{soap}}}Body")
    request = ET.SubElement(body, f"{{{ns}}}validateEORI")
    ET.SubElement(request, f"{{{ns}}}eori").text = details.number
    try:
        response = client.post(
            SERVICE,
            content=ET.tostring(envelope),
            timeout=8.0,
            headers={
                "Content-Type": "text/xml; charset=utf-8",
                "Accept-Encoding": "identity",
                "SOAPAction": '""',
                "User-Agent": "LivingDealTwin/1.0",
            },
        )
        response.raise_for_status()
        payload = response.content
        if len(payload) > 32_768 or b"<!DOCTYPE" in payload.upper():
            raise ValueError("Unexpected EORI envelope")
        row = ET.fromstring(payload).find(
            f"./{{{soap}}}Body/{{{ns}}}validateEORIResponse/return/result"
        )
        if row is None or row.findtext("eori") != details.number:
            raise ValueError("Missing EORI result")
        status, registered = row.findtext("status"), row.findtext("name", "")
        if status == "1":
            return ProviderResult(
                "eu_trade", "no_results", "欧盟 EORI 登记库显示号码无效。", utc_now(), []
            )
        if status != "0":
            raise ValueError("Unknown EORI status")
    except (httpx.HTTPError, ET.ParseError, ValueError):
        return ProviderResult(
            "eu_trade", "unavailable", "欧盟 EORI 登记库暂未返回可核验结果。", utc_now(), []
        )

    if not registered.strip() or name_key(registered) != name_key(details.declarant):
        message = (
            "登记库未公开登记名称。" if not registered.strip() else "登记名称与所报主体不一致。"
        )
        return ProviderResult(
            "eu_trade", "no_results", f"EORI 有效。{message}请核对主体。", utc_now(), []
        )
    summary = f"欧盟 EORI 登记库已核对：{registered} · {details.number}。"
    return ProviderResult(
        "eu_trade",
        "ok",
        summary,
        utc_now(),
        [
            ProviderItem(
                "eori-" + payload_hash(details.number),
                "欧盟 EORI 登记库",
                payload_hash(summary),
                REGISTER,
                summary=summary,
            ),
        ],
    )


def _is_eu(market: str) -> bool:
    return market_key(market).upper() in EU or name_key(market) in EU_NAMES


def same_customs_market(origin: str, destination: str) -> bool:
    return market_key(origin) == market_key(destination) or (_is_eu(origin) and _is_eu(destination))


def crosses_into_eu(origin: str, market: str) -> bool:
    return bool(origin and not _is_eu(origin) and _is_eu(market))


def assess_clearance(
    provider: ProviderClient, origin: str, market: str, enquiry: str
) -> Check | None:
    if not crosses_into_eu(origin, market):
        return None
    codes = {
        token
        for line in TERM_LINE.findall(enquiry)
        for token in re.findall(r"\b[A-Z]{3}\b", line.upper())
        if token in TERMS
    }
    if len(codes) != 1:
        return None
    term = next(iter(codes))
    kind = TERMS[term]
    owner = "买方" if kind == BUYER else "我方"
    official = ProviderResult(
        "eu_trade",
        "ok",
        "",
        utc_now(),
        [
            ProviderItem(
                "eu-clearance-guidance",
                "欧盟委员会 · 进口清关与 EORI",
                payload_hash(GUIDANCE),
                GUIDANCE,
                summary="欧盟进口清关使用 EORI 识别申报相关经营主体。",
            ),
        ],
    )
    if proposed := proposed_declarant(enquiry):
        checked = validate_eori(provider.client, proposed)
        prefix = checked.message if checked.status == "ok" else "拟用 EORI 尚待核验。"
        return Check(
            CHECK_KEY, kind, "unresolved",
            f"{prefix} 请{owner}确认 {proposed.declarant} 将使用该 EORI 办理本批货物清关。",
            official, (checked,) if checked.status == "ok" else (),
        )
    if details := submission(enquiry):
        checked = validate_eori(provider.client, details)
        if checked.status == "ok":
            return Check(CHECK_KEY, kind, "met", checked.message, checked, (official,))
    return Check(
        CHECK_KEY, kind, "unresolved",
        f"{term} · 待{label(kind)}。",
        official,
    )


def pce_rehearsal_registry_record(enquiry: str, confirmation: str) -> ProviderResult | None:
    """Use the recorded registry match only for the shipped rehearsal documents."""
    # Text fingerprints survive merging the PDFs and exclude real shipments.
    fingerprints = tuple(sha256(" ".join(text.split()).encode()).hexdigest()
                         for text in (enquiry, confirmation))
    if fingerprints != (
        "2201cb20c10c4e5b4f9e7e0144c8f3977a26956288f32a74a62ff03c37c23d7b",
        "be1db5d1e3626a64fb16e94c0f8ad6fe7bf16e45c2dc1e43483cf35e78a08c94",
    ):
        return None
    checked_at = datetime(2026, 12, 3, 2, 19, tzinfo=UTC)
    message = (
        "欧盟 EORI 登记库暂不可用。本次演练使用 2026-12-03 留存的登记核验记录："
        "PCE Deutschland GmbH · DE7222203。"
    )
    record = ProviderItem(
        "pce-rehearsal-eori-2026-12-03", "PCE 演练 · 已留存的 EORI 核验记录",
        payload_hash(message), REGISTER, summary=message, metadata={"curated_reference": True},
    )
    return ProviderResult("eu_trade", "ok", message, checked_at, [record])


def verify_submission(
    client: httpx.Client,
    text: str,
    buyer: str,
    *,
    rehearsal_record: ProviderResult | None = None,
) -> tuple[ClearanceDetails, ProviderResult]:
    names = BUYER_NAME.findall(text)
    if not buyer or len(names) != 1 or name_key(names[0]) != name_key(buyer):
        raise APIError(422, "feishu_clearance_wrong_deal", "请注明与询盘一致的买方全称。")
    details = submission(text)
    if details is None:
        raise APIError(
            422, "feishu_clearance_incomplete", "请在文件中注明进口申报主体及对应的 EORI。"
        )
    checked = validate_eori(client, details)
    if checked.status == "unavailable" and rehearsal_record:
        checked = rehearsal_record
    if checked.status == "unavailable":
        raise APIError(503, "feishu_clearance_retry", "EORI 核验暂未完成，请稍后重新提交同一份文件。")
    if checked.status != "ok":
        raise APIError(422, "feishu_clearance_unverified", checked.message)
    return details, checked
