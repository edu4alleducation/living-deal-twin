"""Turn cited research into deal checks using a protected official reference library."""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Any, Literal
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.api.providers import _research_evidence
from app.api.schemas import FEISHU_REPORT_ACTION
from app.auth import Identity
from app.db.models import (
    Action,
    Company,
    ComplianceLibrary,
    Deal,
    Evidence,
    Finding,
    FindingEvidence,
    Opportunity,
    Product,
    SourceSnapshot,
    Workspace,
    utc_now,
)
from app.db.workflows import EvidenceDocument
from app.errors import APIError
from app.integrations.due_diligence import Check, market_key, market_label, name_key
from app.integrations.import_clearance import EU, TERM_LINE, TERMS, _is_eu, same_customs_market
from app.integrations.providers import (
    API_RESPONSE_LOCATOR,
    ProviderClient,
    ProviderItem,
    ProviderResult,
    payload_hash,
)
from app.services.documents import ParsedEvidence, parse_enquiry_pdf
from app.services.findings import replace_finding
from app.services.mutations import lock_deal

if TYPE_CHECKING:
    from app.integrations.feishu_workspace_answers import Source
    from app.services.delivery import DeliveryCase

SUPPLIER_EVIDENCE = "supplier_compliance_evidence"
DEMO_PROOF = "SIMULATED PACKING INSPECTION"
DISCOVERY_CHECK = "market_compliance_gap_scan"

PACKING_UNIT = re.compile(
    r"(?im)^[ \t]*(?:packing unit(?: reference| ID| no\.?)?"
    r"|(?:crate|pallet|package)[ \t]*(?:ID|no\.?|number|reference)|"
    r"Kisten(?:nummer|[- ]?Nr\.?)|Packstücknummer|(?:木箱|托盘|包装单元)编号)"
    r"[ \t]*[:：#]?[ \t]*([A-Z0-9][A-Z0-9.-]{2,44})[ \t]*$"
)
SOLID_WOOD = re.compile(
    r"(?im)^([^\n]{0,100}(?:solid[ -]wood|raw[ -]wood|Massivholz|实木)[ -]*"
    r"(?:crate|pallet|dunnage|kiste|palette|木箱|箱|托盘|垫木)[^\n]{0,100})$"
)
EXPLICIT_SOLID_WOOD = re.compile(
    r"(?im)^[ \t]*(?:treated |untreated )?solid[ -]wood (?:crate|pallet|dunnage)\b"
)
PACKING_TOPIC = re.compile(
    r"ISPM[ -]*15|\bIPPC\b|wood[ -]packaging|(?:crate|pallet|warehouse|packing) inspection"
    r"|Verpackungsprüfung|(?:木箱|托盘|包装)(?:检验|检查|处理|标识)",
    re.I,
)
OBSERVED_MARK = re.compile(
    r"(?im)^[ \t]*(?:(?:observed|recorded|verified|applied)[ \t]+(?:IPPC|ISPM[ -]*15)"
    r"[ \t]+(?:mark(?:ing)?|stamp)|(?:IPPC|ISPM[ -]*15)[ \t]+"
    r"(?:mark(?:ing)?|stamp)[ \t]+(?:observed|recorded|verified|applied)"
    r"|vorgefundene[ \t]+IPPC[- ]Kennzeichnung"
    r"|(?:实测|现场记录|现场核对)(?:的)?[ \t]*IPPC[ \t]*标识)"
    r"[ \t]*[:：][ \t]*(?:IPPC[ \t]+)?([A-Z]{2}[-–][A-Z0-9]{2,18})"
    r"[ \t]+(HT|DH|MB|SF)[ \t]*$"
)
UNCERTAIN = re.compile(
    r"\[unclear\]|\b(?:unreadable|illegible|unclear|unverified|example|specimen|"
    r"template|sample mark|expected mark|required mark|planned mark|"
    r"not (?:observed|verified|applied)|"
    r"missing mark)\b|示例标识|未(?:见|核验|加施)|不可辨|无法辨",
    re.I,
)


def packing_units(text: str) -> set[str]:
    return {match[1].upper() for match in PACKING_UNIT.finditer(text)}


@dataclass(frozen=True)
class Gap:
    authority: dict[str, Any]
    case_quote: str
    unit: str | None
    search: ProviderResult | None
    lead: ProviderItem | None


@dataclass(frozen=True)
class Scan:
    gaps: list[Gap]
    complete: bool


def _applies(rule: dict[str, Any], origin: str, market: str) -> bool:
    jurisdiction = rule["jurisdiction"]
    applies = _is_eu(market) if jurisdiction == "EU" else market_key(jurisdiction) == market_key(market)
    return applies and (not rule["external_origin"] or bool(origin and not same_customs_market(origin, market)))


def _check_key(rule: dict[str, Any]) -> str:
    return "market_compliance_" + hashlib.sha256(rule["key"].encode()).hexdigest()[:24]


def _learned_id(workspace_id: UUID, rule: dict[str, Any]) -> str:
    return "learned:" + str(workspace_id) + ":" + hashlib.sha256(rule["key"].encode()).hexdigest()


def scan(
    db: Session,
    actor: Identity,
    provider: ProviderClient,
    origin: str,
    market: str,
    product: str,
    passage: str,
) -> Scan | None:
    authorities = db.scalars(
        select(ComplianceLibrary).where(
            ComplianceLibrary.kind == "authority",
            ComplianceLibrary.workspace_id.is_(None),
        )
    ).all()
    eligible = [row.payload for row in authorities if _applies(row.payload, origin, market)]
    if not eligible:
        return None
    candidates = []
    units = packing_units(passage)
    for rule in eligible:
        wood_packaging = rule["key"] == "eu.wood-packaging.ispm15"
        explicit = re.search(rule["fact_pattern"], passage, re.MULTILINE) or (
            EXPLICIT_SOLID_WOOD.search(passage) if wood_packaging else None
        )
        facts = explicit or (SOLID_WOOD.search(passage) if wood_packaging else None)
        if facts:
            candidates.append(
                (
                    rule,
                    facts[0].strip(),
                    next(iter(units)) if len(units) == 1 else None,
                    bool(explicit),
                )
            )
    if not candidates:
        # Intake still performs its existing general market search for these enquiries.
        return None
    known = {
        row.payload["key"]
        for row in db.scalars(
            select(ComplianceLibrary).where(
                ComplianceLibrary.workspace_id == actor.workspace_id,
                ComplianceLibrary.kind == "learned",
            )
        )
    }
    destination = market_label(market)
    trade_terms = sorted(
        set(re.findall(r"\b[A-Z]{3}\b", " ".join(TERM_LINE.findall(passage)))) & TERMS.keys()
    )
    topics = " ".join(dict.fromkeys(rule["title"] for rule, *_ in candidates))[:180]
    material = " ".join(quote for _, quote, _, _ in candidates)[:100]
    queries = (
        f"{origin} 出口 {destination} {product[:60]} {topics} 合规",
        f"{destination} 进口 {topics} {' '.join(trade_terms)} {material}",
        f"{destination} {topics} 出口商 进口商 需提供的证明资料",
    )
    pending = {rule["key"] for rule, _, _, _ in candidates if rule["key"] not in known}
    matches: dict[str, tuple[ProviderResult, ProviderItem]] = {}
    for query in queries:
        result = provider.zhihu(query, 5)
        for rule, _, _, _ in candidates:
            if rule["key"] not in pending:
                continue
            for item in result.items:
                if item.source_url and re.search(
                    rule["lead_pattern"],
                    f"{item.title}\n{item.quote or ''}",
                    re.IGNORECASE,
                ):
                    matches[rule["key"]] = (result, item)
                    pending.remove(rule["key"])
                    break
        if not pending:
            break
    gaps = []
    for rule, quote, unit, explicit in candidates:
        if rule["key"] in matches:
            result, lead = matches[rule["key"]]
            gaps.append(Gap(rule, quote, unit, result, lead))
        elif rule["key"] in known or explicit:
            gaps.append(Gap(rule, quote, unit, None, None))
            pending.discard(rule["key"])
    # Even a successful result with no sufficiently grounded lead leaves the fact unverified.
    return Scan(gaps, not pending)


def attach_scan(db: Session, deal: Deal, scan_result: Scan, enquiry: Evidence) -> None:
    from app.integrations.feishu_documents import _current_findings, _new_finding

    findings = _current_findings(db, deal)
    for gap in scan_result.gaps:
        rule = gap.authority
        if _check_key(rule) in findings:
            continue
        official = ProviderItem(
            rule["key"],
            rule["source"][0],
            payload_hash(rule),
            rule["source"][1],
            quote=rule["official_excerpt"],
            summary=rule["detail"],
            metadata={"curated_reference": True},
        )
        reference = ProviderResult("eu_trade", "ok", "", utc_now(), [official])
        official_evidence = _research_evidence(db, deal, official, reference)[0]
        evidence = Evidence(
            id=uuid4(),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            source_snapshot_id=enquiry.source_snapshot_id,
            quote=gap.case_quote,
            summary="包装单元 · " + (gap.unit or "询盘未明确"),
            locator=rule["key"],
        )
        db.add(evidence)
        db.flush()
        evidence_ids = [official_evidence.id, evidence.id]
        if gap.search and gap.lead:
            source = replace(
                gap.lead,
                external_id="compliance:" + gap.lead.external_id[:240],
                summary="知乎发现 · " + gap.lead.title,
            )
            evidence_ids.append(_research_evidence(db, deal, source, gap.search)[0].id)
            if gap.search.response is not None:
                receipt = ProviderItem(
                    rule["key"] + ":receipt",
                    "知乎 · 运输包装调研 API 响应",
                    payload_hash(gap.search.response),
                    None,
                    quote=json.dumps(gap.search.response, ensure_ascii=False),
                    summary="知乎检索返回的原始结果",
                    locator=API_RESPONSE_LOCATOR,
                )
                evidence_ids.append(_research_evidence(db, deal, receipt, gap.search)[0].id)
        finding = _new_finding(
            db,
            deal,
            check=_check_key(rule),
            kind=SUPPLIER_EVIDENCE,
            explanation=rule["title"]
            + "｜"
            + ("知乎发现，已核对官方来源。" if gap.lead else "已引用合规库规则。")
            + rule["evidence_prompt"]
            + "。",
            evidence=evidence_ids,
        )
        db.add(
            Action(
                id=uuid4(),
                workspace_id=deal.workspace_id,
                deal_id=deal.id,
                finding_id=finding.id,
                title=rule["evidence_prompt"],
                action_type=FEISHU_REPORT_ACTION,
                state="open",
                dedupe_key=finding.check_key,
            )
        )
    if scan_result.complete and DISCOVERY_CHECK in findings:
        findings[DISCOVERY_CHECK].is_current = False
    elif not scan_result.complete and DISCOVERY_CHECK not in findings:
        _new_finding(
            db,
            deal,
            check=DISCOVERY_CHECK,
            kind="market_compliance_review",
            explanation="仍有合规线索待核对，请重新上传此询盘重试。",
        )


def retry_scan(db: Session, actor: Identity, deal: Deal, provider: ProviderClient) -> None:
    from app.integrations.feishu_documents import _current_findings, demo_input_labels

    if DISCOVERY_CHECK not in _current_findings(db, deal):
        return
    document = db.scalar(
        select(EvidenceDocument)
        .where(
            EvidenceDocument.workspace_id == actor.workspace_id,
            EvidenceDocument.deal_id == deal.id,
        )
        .order_by(EvidenceDocument.created_at, EvidenceDocument.id)
        .limit(1)
    )
    opportunity = db.get(Opportunity, deal.opportunity_id)
    manufacturer = db.get(Company, deal.manufacturer_company_id)
    product = db.get(Product, deal.product_id) if deal.product_id else None
    if (
        document is None
        or not document.local_bytes
        or opportunity is None
        or not opportunity.market
        or manufacturer is None
        or not manufacturer.jurisdiction
    ):
        return
    result = scan(
        db,
        actor,
        provider,
        manufacturer.jurisdiction,
        opportunity.market,
        product.name if product else deal.title,
        parse_enquiry_pdf(document.local_bytes).passage or "",
    )
    if result is None or not result.complete:
        return
    db.execute(select(Workspace.id).where(Workspace.id == actor.workspace_id).with_for_update())
    deal = lock_deal(db, actor, deal.id)
    if DISCOVERY_CHECK not in _current_findings(db, deal):
        return
    deal.revision += 1
    deal.updated_at = utc_now()
    attach_scan(db, deal, result, db.get(Evidence, document.id))
    pending = demo_input_labels(db, deal) or []
    deal.recommendation_state = "clarify_and_prepare" if pending else "ready_for_next_step"
    deal.recommendation_summary = (
        f"待补：{'；'.join(pending)}。" if pending else "演练所需文件已齐。"
    )
    deal.recommendation_main_blocker = deal.recommendation_summary if pending else None


def pending_labels(db: Session, deal: Deal) -> list[str]:
    return list(
        db.scalars(
            select(Action.title)
            .join(Finding, Finding.id == Action.finding_id)
            .where(
                Action.workspace_id == deal.workspace_id,
                Action.deal_id == deal.id,
                Action.state == "open",
                Finding.kind == SUPPLIER_EVIDENCE,
                Finding.is_current.is_(True),
            )
        )
    )


def _packing_checks(db: Session, twin: Deal) -> dict[str, Finding]:
    return {
        row.check_key: row
        for row in db.scalars(
            select(Finding).where(
                Finding.workspace_id == twin.workspace_id,
                Finding.deal_id == twin.id,
                Finding.kind == SUPPLIER_EVIDENCE,
                Finding.is_current.is_(True),
            )
        )
    }


def _expected_unit(db: Session, finding: Finding, rule: dict[str, Any]) -> str | None:
    summary = db.scalar(
        select(Evidence.summary)
        .join(FindingEvidence, FindingEvidence.evidence_id == Evidence.id)
        .where(
            FindingEvidence.finding_id == finding.id,
            Evidence.locator == rule["key"],
            Evidence.workspace_id == finding.workspace_id,
            Evidence.deal_id == finding.deal_id,
        )
    )
    return (
        summary.removeprefix("包装单元 · ")
        if summary and summary != "包装单元 · 询盘未明确"
        else None
    )


def _sync_check_summary(db: Session, twin: Deal) -> None:
    from app.integrations.feishu_documents import demo_input_labels
    from app.services.delivery import quote_checks

    db.flush()
    pending = demo_input_labels(db, twin)
    if pending is None:
        pending, _ = quote_checks(db, twin)
    twin.recommendation_state = "clarify_and_prepare" if pending else "ready_for_next_step"
    twin.recommendation_summary = (
        f"待补：{'；'.join(pending)}。" if pending else "报价所需文件已齐。"
    )
    twin.recommendation_main_blocker = twin.recommendation_summary if pending else None


def try_proof(
    db: Session,
    actor: Identity,
    twin: Deal,
    data: bytes,
    filename: str,
    parsed: ParsedEvidence,
) -> tuple[Deal, Finding] | None:
    from app.integrations.feishu_documents import _current_findings, _pdf, _record_event

    passage = parsed.passage or ""
    units = packing_units(passage)
    demo = DEMO_PROOF in passage.splitlines()
    if passage and not (demo or PACKING_TOPIC.search(passage) or units):
        return None
    if not _packing_checks(db, twin):
        return None
    twin = lock_deal(db, actor, twin.id)
    checks = _packing_checks(db, twin)
    rules = db.scalars(
        select(ComplianceLibrary).where(
            or_(
                (ComplianceLibrary.kind == "learned")
                & (ComplianceLibrary.workspace_id == actor.workspace_id),
                (ComplianceLibrary.kind == "authority") & ComplianceLibrary.workspace_id.is_(None),
            ),
        )
    )
    scoped = {
        key: (row.payload, checks[key])
        for row in rules
        if (key := _check_key(row.payload)) in checks
    }
    if len(scoped) != 1:
        return None
    ((rule, old),) = scoped.values()
    if old.status == "met":
        if not passage:
            return None
        raise APIError(409, "feishu_report_resolved", "此包装资料已核对。")
    expected = _expected_unit(db, old, rule)
    opportunity = db.get(Opportunity, twin.opportunity_id)
    source = db.get(SourceSnapshot, opportunity.source_snapshot_id) if opportunity else None
    simulated = bool(
        (source and source.provenance == "synthetic")
        or "hualan_elbe_demo_profile" in _current_findings(db, twin)
    )
    if demo and not simulated:
        raise APIError(422, "simulation_packing_scope", "演练装箱记录仅可用于演练询盘。")
    quote = ""
    accepted = False
    mismatch = bool(expected and len(units) == 1 and expected not in units)
    if not expected or units != {expected}:
        reason = "包装单元编号与本商机不一致或无法唯一确认。"
    elif demo and simulated:
        mark = re.search(rule["evidence_pattern"], passage) or OBSERVED_MARK.search(passage)
        accepted = mark is not None
        quote = mark[0].strip() if mark else ""
        reason = rule["missing_message"]
    else:
        marks = [
            match[0].strip()
            for page_index, page in parsed.pages
            if page_index not in parsed.ocr_pages and packing_units(page) == {expected}
            for match in OBSERVED_MARK.finditer(page)
        ]
        accepted = len(set(marks)) == 1 and not UNCERTAIN.search(passage)
        quote = marks[0] if marks else ""
        reason = "未能核对同一包装单元上的完整 IPPC 标识。请在网页查看原件。"
    status = "met" if accepted else "not_met" if mismatch else "unresolved"
    explanation = (
        rule["title"]
        + "｜"
        + (
            rule["accepted_message"] + ("（演练资料）" if simulated else "")
            if accepted
            else ("需补交资料。" if mismatch else "待人工复核。") + reason
        )
    )
    if not quote:
        quote = next(
            (
                line.strip()
                for _, page in parsed.pages
                for line in page.splitlines()
                if PACKING_TOPIC.search(line)
            ),
            next((match[0].strip() for match in PACKING_UNIT.finditer(passage)), ""),
        )[:500]
    if expected and not accepted:
        explanation += f" 询盘包装编号 {expected}。"
    source = _pdf(
        db,
        twin,
        data,
        filename,
        parsed,
        quote=quote,
        summary=explanation,
        provenance="synthetic" if simulated else "provided",
        review_state="accepted" if accepted else "rejected" if mismatch else "pending",
    )
    twin.revision += 1
    twin.updated_at = utc_now()
    current = replace_finding(
        db,
        twin,
        old,
        status=status,
        explanation=explanation,
        added_evidence=(
            source.id,
            "supports" if accepted else "contradicts" if mismatch else "context",
        ),
    )
    _sync_check_summary(db, twin)
    _record_event(
        db,
        twin,
        actor,
        "evidence." + ("accepted" if accepted else "rejected" if mismatch else "needs_review"),
        {"finding_id": str(current.id), "evidence_id": str(source.id), "summary": explanation},
    )
    return twin, current


def review_proof(db: Session, twin: Deal, document: EvidenceDocument, accept: bool) -> bool:
    finding = db.scalar(
        select(Finding)
        .join(FindingEvidence, FindingEvidence.finding_id == Finding.id)
        .where(
            Finding.workspace_id == twin.workspace_id,
            Finding.deal_id == twin.id,
            Finding.kind == SUPPLIER_EVIDENCE,
            Finding.is_current.is_(True),
            FindingEvidence.evidence_id == document.id,
            FindingEvidence.relation == "context",
        )
    )
    if finding is None:
        return False
    if finding.status != "met":
        title = finding.explanation.partition("｜")[0]
        explanation = (
            "已人工核对本批包装编号及 IPPC 标识。"
            if accept
            else "包装资料复核未通过，请补交可核对的文件。"
        )
        replace_finding(
            db,
            twin,
            finding,
            status="met" if accept else "unresolved",
            explanation=f"{title}｜{explanation}",
            added_evidence=(document.id, "supports" if accept else "contradicts"),
        )
        _sync_check_summary(db, twin)
    return True


def official_pdfs(db: Session) -> dict:
    versions = db.scalars(
        select(ComplianceLibrary)
        .where(
            ComplianceLibrary.kind == "baseline",
            ComplianceLibrary.workspace_id.is_(None),
            ComplianceLibrary.id.startswith("baseline:official-pdfs:"),
        )
        .order_by(ComplianceLibrary.id)
    ).all()
    if not versions:
        raise APIError(503, "official_pdfs_unavailable", "官方 PDF 目录尚未初始化。")
    items = []
    for record in versions:
        for item in record.payload["items"]:
            if "markets" not in item:
                items.append(item)
                continue
            markets = item["markets"]
            entry = {key: value for key, value in item.items() if key != "markets"}
            items.extend({**entry, "id": f"{entry['id']}:{market}", "market": market} for market in markets)
    return {"items": items}


def _evidence_terms(documents: list[str]) -> set[str]:
    terms = {name_key(document) for document in documents if len(document.strip()) >= 3}
    for document in documents:
        for word in re.findall(r"[A-Za-z][A-Za-z0-9-]{2,}", document):
            if any(character.isupper() or character.isdigit() for character in word[1:]):
                terms.add(name_key(word))
    return terms - {""}


def _public_zhihu_url(value: str | None) -> bool:
    if not value:
        return False
    url = urlsplit(value)
    return bool(
        url.scheme == "https" and not url.username and url.hostname
        and (url.hostname == "zhihu.com" or url.hostname.endswith(".zhihu.com"))
    )


def compliance_rules_for_checks(baseline, origin, destination, industry, keys):
    """Resolve the same applicable library rules for intake and the deal checklist."""
    origin, destination = market_key(origin or "").upper(), market_key(destination or "").upper()
    if origin and destination and not same_customs_market(origin, destination):
        for check, market, direction in (("market_import", destination, "import"),
                                         ("market_export", origin, "export")):
            if check in keys:
                for rule in checklist_rules(baseline, market, industry, kind="customs", direction=direction):
                    yield check, rule
    product_check = "market_product_compliance"
    if industry and product_check not in keys:
        product_check = "market_import"
    if destination and product_check in keys:
        for rule in checklist_rules(baseline, destination, industry, kind="requirement", direction="market"):
            yield product_check, rule


def research_pending_checks(
    db: Session, provider: ProviderClient, checks: list[Check], origin: str,
    destination: str, industry: str | None, *, background: ProviderResult | None = None,
) -> list[Check]:
    baseline = db.get(ComplianceLibrary, "baseline:v1")
    if baseline is None:
        return checks
    pending = {check.key: check for check in checks if check.status in {"unresolved", "not_met", "stale"}}
    responses = {}
    for key, rule in compliance_rules_for_checks(baseline.payload, origin, destination, industry, pending):
        check = pending[key]
        terms = _evidence_terms([rule["title"], rule["documents"][0]])
        existing = {
            item.source_url for source in (check.source, *check.additional_sources) if source
            for item in source.items
        }

        def matching(result: ProviderResult | None) -> list[ProviderItem]:
            if not result or result.status != "ok":
                return []
            return [
                replace(item, locator=item.title) for item in result.items
                if item.quote and _public_zhihu_url(item.source_url) and item.source_url not in existing
                and any(term in name_key(f"{item.title} {item.quote}") for term in terms)
            ]

        result = background
        items = matching(result)
        if not items:
            topic = f"{rule['title']} {' '.join(rule['documents'])}"[:100]
            if topic not in responses:
                responses[topic] = provider.zhihu(topic, 3)
            result = responses[topic]
            items = matching(result)
        if items:
            pending[key] = replace(check, additional_sources=(
                *check.additional_sources, replace(result, items=items, response=None),
            ))
    return [pending.get(check.key, check) for check in checks]


def link_research(
    db: Session, actor: Identity, deal: Deal, topic: str, sources: tuple[Source, ...],
    *, task: str | None = None,
) -> bool:
    """Attach a cited public result to a pending check when it matches a library evidence term."""
    from app.integrations.feishu_documents import _record_event
    from app.services import delivery

    if actor.role not in {"owner", "editor"} or not sources:
        return False
    public = []
    for source in sources:
        quote = source.evidence.excerpt.removeprefix("External research lead: ").strip()
        if _public_zhihu_url(source.path) and quote:
            public.append((source, quote))
    if not public:
        return False

    deal = lock_deal(db, actor, deal.id)
    view = delivery.case_view(db, deal)
    if not view.packet:
        return False
    topic = name_key(topic)
    matches = []
    for followup in view.packet.compliance_followups:
        if task and task != followup.task:
            continue
        terms = {term for term in _evidence_terms(followup.documents) if term in topic}
        finding = next(
            (item for item in view.packet.items if item.label == followup.task and item.checklist_status == "pending"),
            None,
        )
        if not terms or not finding or not finding.finding_id:
            continue
        for source, quote in public:
            if any(term in name_key(f"{source.label} {quote}") for term in terms):
                matches.append((finding.finding_id, source, quote))
    if not matches:
        return False

    existing = {
        (finding_id, url) for finding_id, url in db.execute(
            select(FindingEvidence.finding_id, SourceSnapshot.source_url)
            .join(Evidence, Evidence.id == FindingEvidence.evidence_id)
            .join(SourceSnapshot, SourceSnapshot.id == Evidence.source_snapshot_id)
            .where(FindingEvidence.deal_id == deal.id, FindingEvidence.workspace_id == deal.workspace_id)
        )
    }
    added = []
    for finding_id, source, quote in matches:
        if (finding_id, source.path) in existing:
            continue
        title = source.label.removeprefix("知乎 · ")
        item = ProviderItem(
            str(source.evidence.id), title, payload_hash(quote), source.path,
            quote=quote, summary=title, locator=title,
        )
        evidence = _research_evidence(db, deal, item, ProviderResult("zhihu", "ok", "", utc_now(), [item]))[0]
        db.add(FindingEvidence(
            id=uuid4(), workspace_id=deal.workspace_id, deal_id=deal.id, finding_id=finding_id,
            evidence_id=evidence.id, relation="context",
        ))
        existing.add((finding_id, source.path))
        added.append(str(evidence.id))
    if not added:
        return False
    deal.revision += 1
    deal.updated_at = utc_now()
    _record_event(db, deal, actor, "compliance.discovery_suggested", {"evidence_ids": added})
    db.flush()
    return True


def review_discovery(
    db: Session, actor: Identity, deal_id: UUID, revision: int, evidence_id: UUID,
    decision: Literal["accept", "dismiss"],
) -> DeliveryCase:
    from app.integrations.feishu_documents import _record_event
    from app.services import delivery
    from app.services.mutations import require_revision

    delivery.lock_workspace(db, actor)
    deal = lock_deal(db, actor, deal_id)
    require_revision(deal, revision)
    case = delivery.case_view(db, deal)
    candidate = next((item for item in case.packet.compliance_discoveries if item.evidence_id == evidence_id), None) if case.packet else None
    if candidate is None:
        raise APIError(409, "compliance_discovery_unavailable", "这条合规线索已处理或不再适用，请查看最新清单。")

    if decision == "accept":
        finding = db.get(Finding, candidate.finding_id)
        evidence = db.get(Evidence, evidence_id)
        opportunity = db.get(Opportunity, deal.opportunity_id) if deal.opportunity_id else None
        authorities = db.scalars(select(ComplianceLibrary.payload).where(
            ComplianceLibrary.kind == "authority", ComplianceLibrary.workspace_id.is_(None),
        ))
        rule = next((entry for entry in authorities if _check_key(entry) == finding.check_key), None)
        identity = "learned:" + str(deal.workspace_id) + ":" + hashlib.sha256(candidate.url.encode()).hexdigest()
        if rule and db.get(ComplianceLibrary, _learned_id(deal.workspace_id, rule)) is None:
            identity = _learned_id(deal.workspace_id, rule)
        payload = {
            **(rule or {
                "key": identity, "title": candidate.label, "scope": "", "responsibility": "",
                "detail": candidate.detail, "documents": [], "standard": [candidate.label, candidate.url],
                "source": [candidate.label, candidate.url],
                "jurisdiction": market_key(opportunity.market or "").upper() if opportunity else "",
            }),
            "zhihu_url": candidate.url, "zhihu_title": candidate.label, "zhihu_excerpt": evidence.quote,
            "learned_at": utc_now().isoformat(), "accepted_by": str(actor.user_id),
        }
        db.add(ComplianceLibrary(id=identity, workspace_id=deal.workspace_id, kind="learned", payload=payload))

    deal.revision += 1
    deal.updated_at = utc_now()
    kind = "compliance.discovery_accepted" if decision == "accept" else "compliance.discovery_dismissed"
    _record_event(db, deal, actor, kind, {"url": candidate.url, "evidence_id": str(evidence_id)})
    db.flush()
    case = delivery.case_view(db, deal)
    delivery.record_checklist_turn(
        db, actor, deal, case, kind, None,
        prompt="采纳合规线索" if decision == "accept" else "略过合规线索",
        reply=f"已保存到合规库 · {candidate.label}" if decision == "accept" else f"已略过 · {candidate.label}",
    )
    return case


def checklist_rules(
    baseline: dict, market: str, industry: str | None, *, kind: str, direction: str,
) -> list[dict]:
    markets = {
        key.partition(":")[2]: entries
        for key, entries in baseline.get("entries", {}).items()
        if key.partition(":")[0] == market
    }
    groups = [markets[industry]] if industry in markets else list(markets.values())
    if not groups:
        return []

    def eligible(entry: dict) -> bool:
        if entry.get("kind", "requirement") != kind or not entry.get("documents"):
            return False
        if directions := entry.get("directions"):
            return direction in directions
        if direction == "export":
            # Older catalogue entries express export applicability in their title or scope.
            return bool(re.search(r"出口|\bexports?\b", f"{entry.get('title', '')} {entry.get('scope', '')}", re.I))
        return direction == ("import" if kind == "customs" else "market")

    # With no recorded industry, use only rules shared by every industry for the market.
    return [
        entry for entry in groups[0]
        if eligible(entry) and all(entry in group for group in groups[1:])
    ]


def catalog(db: Session, workspace_id: UUID, market: str, industry: str) -> dict:
    baseline = db.get(ComplianceLibrary, "baseline:v1")
    if baseline is None:
        raise APIError(503, "compliance_library_unavailable", "合规库尚未初始化。")
    entries = list(baseline.payload["entries"].get(f"{market}:{industry}", []))
    for row in db.scalars(
        select(ComplianceLibrary)
        .where(
            ComplianceLibrary.workspace_id == workspace_id,
            ComplianceLibrary.kind == "learned",
        )
        .order_by(ComplianceLibrary.id)
    ):
        rule = row.payload
        if rule["jurisdiction"] == market or (rule["jurisdiction"] == "EU" and market in EU):
            entries.append(
                {
                    **{
                        key: rule[key]
                        for key in (
                            "title",
                            "scope",
                            "responsibility",
                            "detail",
                            "documents",
                            "source",
                        )
                    },
                    "alternate": rule["standard"],
                    "discoveredBy": ["知乎发现", rule["zhihu_url"]],
                }
            )
    return {"entries": entries, "reviewedOn": baseline.payload["reviewedOn"]}
