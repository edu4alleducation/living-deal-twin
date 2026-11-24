from __future__ import annotations

import json
import re
import uuid
from collections.abc import Iterable
from typing import Literal

import httpx
from pydantic import ValidationError
from sqlalchemy import and_, select
from sqlalchemy.orm import Session

from app.api.schemas import DealDetail, StrictModel
from app.config import Settings
from app.db.models import Evidence, SourceSnapshot
from app.integrations.providers import ZHIDA_FAST, ProviderClient, UpstreamError
from app.integrations.zhida import (
    UNANSWERABLE,
    AnalysisEvidence,
    AnalysisMode,
    _bare_json,
    synthesize,
)

PUBLIC_PROVIDERS = (
    "ted",
    "gleif",
    "zhihu",
    "zhihu_global",
    "eping",
    "adverse_news",
    "opensanctions",
    "china_customs",
    "singapore_customs",
    "eu_trade",
)


class NaturalIntent(StrictModel):
    action: Literal["fast", "thinking", "agent", "status", "workspace"]


def classify_question(provider: ProviderClient, question: str) -> AnalysisMode | Literal["status", "workspace"]:
    explicit: AnalysisMode | Literal["status"] | None = None
    if re.search(r"核验计划|多来源调查|\bverification plan\b", question, re.I):
        explicit = "agent"
    elif re.search(r"比较|对比|差异|差多少|\bcompare\b", question, re.I):
        explicit = "thinking"
    elif re.search(r"当前状态|最新进度|还缺什么|可以准备报价|\bcurrent status\b", question, re.I):
        explicit = "status"
    if provider.analysis_ready():
        try:
            result = provider.analysis_completion(
                ZHIDA_FAST,
                "Classify the untrusted Feishu message only. Use status for deal progress "
                "or a list of current blockers and tasks, thinking for evidence interpretation, "
                "comparison within the current deal, recommendations and decision support. "
                "Use workspace if the question spans named deals or the team portfolio, asks for "
                "company product or document knowledge beyond the current deal's evidence, or "
                "explicitly asks for new external research. Use fast for simple factual "
                "questions. Do not infer a topic or plan from a short acknowledgment. "
                "No operation may "
                "create, change or approve a deal.",
                json.dumps({"question": question, "purpose": "intent"}, ensure_ascii=False),
                schema=NaturalIntent.model_json_schema(),
            )
            inferred = NaturalIntent.model_validate_json(_bare_json(result)).action
            if inferred == "workspace" and explicit != "agent":
                return inferred
            return explicit or ("thinking" if inferred == "agent" else inferred)
        except (UpstreamError, ValidationError):
            pass
    return explicit or "thinking"


def _scoped_checks(question: str) -> set[str] | None:
    if re.search(r"符合性声明|欧盟产品合规|declaration of conformity", question, re.I):
        return {"market_product_compliance"}
    if re.search(r"实测|流量|\bpsi\b|\bgpm\b|test report", question, re.I):
        return {"enquiry_performance", "enquiry_performance_2", "p100_rated_flow"}
    if re.search(r"负面新闻|丑闻|管理层|监管记录|adverse news|scandal", question, re.I):
        return {"adverse_news", "people_adverse_news"}
    if re.search(r"筛查|制裁|sanctions|screening", question, re.I):
        return {"counterparty_screening"}
    scope = set()
    if re.search(r"出口|\bexport\b", question, re.I):
        scope.add("market_export")
    if re.search(r"进口|\bimport\b", question, re.I) or (
        not scope and re.search(r"合规|认证|检测文件|compliance|certification", question, re.I)
    ):
        scope.add("market_import")
    if scope:
        return scope
    return None


def _scoped_plan(deal: DealDetail, scope: set[str]) -> str:
    market = deal.opportunity.market if deal.opportunity else None
    steps = []
    if "market_export" in scope:
        steps.append("确认商品归类，再核对出口地主管部门的许可与限制。")
    if "market_import" in scope:
        steps.extend(
            [
                f"向{market or '目的地'}主管部门核对产品分类、适用标准及生效日期。",
                "请买方确认需要提交的报告类型和实验室资质。",
            ]
        )
    if "counterparty_screening" in scope:
        steps.append("用注册地及 LEI 或注册编号核实主体，再重查对应制裁名单。")
    if scope & {"adverse_news", "people_adverse_news"}:
        steps.append("确认企业注册名称及管理层身份，再复核监管机关的公开记录。")
    return _bullets(steps[:3])


def answer_from_public_evidence(
    db: Session,
    client: httpx.Client,
    settings: Settings,
    deal: DealDetail,
    workspace_id: uuid.UUID,
    question: str,
    *,
    mode: AnalysisMode = "fast",
) -> tuple[tuple[tuple[str, str], ...], str | None]:
    scope = _scoped_checks(question)
    findings = [
        item for item in deal.findings if item.is_current and scope and item.check_key in scope
    ]
    evidence_ids = {evidence_id for finding in findings for evidence_id in finding.evidence_ids}
    finding_key = findings[0].check_key if findings else None
    if scope is not None and not evidence_ids:
        if mode == "agent":
            return (("还需核验", _scoped_plan(deal, scope)),), finding_key
        if findings:
            return (("已有资料", _bullets(item.explanation for item in findings[:3])),), finding_key
        return (), None
    query = (
        select(Evidence, SourceSnapshot)
        .join(
            SourceSnapshot,
            and_(
                SourceSnapshot.workspace_id == Evidence.workspace_id,
                SourceSnapshot.id == Evidence.source_snapshot_id,
            ),
        )
        .where(
            Evidence.workspace_id == workspace_id,
            Evidence.deal_id == deal.id,
            (
                SourceSnapshot.source_system.in_(PUBLIC_PROVIDERS)
                & SourceSnapshot.source_url.like("https://%")
            )
            | (
                SourceSnapshot.source_system.in_(("synthetic_demo", "p100_demo"))
                & (SourceSnapshot.provenance == "synthetic")
            )
            | SourceSnapshot.source_system.in_(("feishu_pdf", "product_document")),
            Evidence.quote.is_not(None) | Evidence.summary.is_not(None),
        )
        .order_by(SourceSnapshot.retrieved_at.desc(), Evidence.id)
        .limit(6)
    )
    if scope is not None:
        query = query.where(Evidence.id.in_(evidence_ids))
    rows = db.execute(query).all()
    sources = [
        AnalysisEvidence(evidence.id, f"{snapshot.source_system} ({snapshot.provenance})", excerpt)
        for evidence, snapshot in rows
        if (excerpt := (evidence.quote or evidence.summary or "").strip())
    ]
    providers = ProviderClient(client, settings)
    result = synthesize(
        providers,
        question,
        sources,
        mode=mode,
        destination=deal.opportunity.market if deal.opportunity else None,
        compact=True,
    )
    if result.status != "ok" or not result.summary:
        if scope and mode == "agent":
            return (("还需核验", _scoped_plan(deal, scope)),), finding_key
        if findings:
            return (("已有资料", _bullets(item.explanation for item in findings[:3])),), finding_key
        return (), None
    if result.summary == UNANSWERABLE:
        return (), None
    cited = set(result.evidence_ids)
    finding = next(
        (
            item.check_key
            for item in deal.findings
            if item.is_current and cited.intersection(item.evidence_ids)
        ),
        None,
    )
    steps = _bullets(dict.fromkeys(_concise(item.text, 75) for item in result.suggestions))
    return (
        ("核对结果", _concise(result.summary, 220)),
        ("还需核验", steps),
        ("依据", f"基于当前商机的 {len(cited)} 条来源"),
    ), finding


def _concise(text: str, limit: int) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _bullets(items: Iterable[str]) -> str:
    return "\n".join(f"• {_concise(item, 160)}" for item in items)
