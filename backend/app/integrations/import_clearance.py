"""EU customs-clearance evidence and matching against the Commission's EORI register."""

from __future__ import annotations

import re
from dataclasses import dataclass, replace
from xml.etree import ElementTree as ET

import httpx

from app.db.models import utc_now
from app.errors import APIError
from app.integrations.due_diligence import Check, market_key, market_label, name_key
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
EORI_LEAD = re.compile(r"(?<![A-Z0-9])EORI(?![A-Z0-9])", re.I)
CLEARANCE_ROLE = re.compile(
    r"申报|报关|清关|进口商|进口主体|declara(?:nt|tion)|customs|importer", re.I
)
ACTIONABLE = re.compile(r"需|应|必须|核对|确认|提供|准备|required|must|need|confirm|provide", re.I)
COUNTRY_PREFIX_CLAIM = re.compile(r"(?<![A-Z])[A-Z]{2}\s*开头|EORI\s*(?:格式|号码格式)", re.I)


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


def _clearance_leads(research: ProviderResult) -> list[ProviderItem]:
    leads = []
    if research.status != "ok":
        return leads
    for item in research.items:
        if not item.source_url:
            continue
        passages = [
            excerpt.strip()
            for excerpt in re.split(r"[。！？\n]", item.quote or "")
            if EORI_LEAD.search(excerpt) and CLEARANCE_ROLE.search(excerpt)
            and ACTIONABLE.search(excerpt) and not COUNTRY_PREFIX_CLAIM.search(excerpt)
        ]
        if passages:
            quote = max(passages, key=lambda text: ("确认" in text or "confirm" in text, len(text)))
            leads.append(replace(item, quote=quote, summary=f"知乎发现 · {item.title}"))
    return leads[:2]


def assess_clearance(
    provider: ProviderClient, origin: str, market: str, product: str, enquiry: str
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
    destination = market_label(market)
    owner = "买方" if kind == BUYER else "供应商"
    if proposed := proposed_declarant(enquiry):
        checked = validate_eori(provider.client, proposed)
        prefix = checked.message if checked.status == "ok" else "拟用 EORI 尚待核验。"
        return Check(
            CHECK_KEY, kind, "unresolved",
            f"{prefix} 请{owner}确认 {proposed.declarant} 将使用该 EORI 办理本批货物清关。",
            checked if checked.status == "ok" else None,
        )
    research = provider.zhihu(f"{destination} 进口报关 {owner} 申报人 需要提供什么", 5)
    relevant = _clearance_leads(research)
    if not relevant:
        research = provider.zhihu(f"{destination} {term} 进口清关 收货人 报关行 {owner}资料", 5)
        relevant = _clearance_leads(research)
    if not relevant and product:
        research = provider.zhihu(
            f"{destination} {term} 海关进口申报 企业 {owner}资料 报关 {product[:32]}",
            5, global_search=True,
        )
        relevant = _clearance_leads(research)
    if not relevant:
        explanation = (
            "知乎暂未返回可核对的进口资料线索，目的地进口要求待调研。"
            if research.status in {"ok", "no_results"}
            else "知乎检索暂未完成，目的地进口要求待调研。"
        )
        return Check(
            RESEARCH_KEY, "import", "unresolved",
            f"{explanation}重新上传同一份询盘可重试。",
        )
    lead = replace(research, items=relevant)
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
    if details := submission(enquiry):
        checked = validate_eori(provider.client, details)
        if checked.status == "ok":
            return Check(CHECK_KEY, kind, "met", checked.message, checked, (lead, official))
    return Check(
        CHECK_KEY, kind, "unresolved",
        f"知乎发现进口清关资料缺口，已对照欧盟官方指引。{term} · 待{label(kind)}。",
        lead, (official,),
    )


def verify_submission(
    client: httpx.Client,
    text: str,
    buyer: str,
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
    if checked.status == "unavailable":
        raise APIError(503, "feishu_clearance_retry", "EORI 核验暂未完成，请稍后重新提交同一份文件。")
    if checked.status != "ok":
        raise APIError(422, "feishu_clearance_unverified", checked.message)
    return details, checked
