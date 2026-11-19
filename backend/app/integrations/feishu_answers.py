from __future__ import annotations

import uuid

import httpx
from sqlalchemy import and_, select
from sqlalchemy.orm import Session

from app.api.schemas import DealDetail
from app.config import Settings
from app.db.models import Evidence, SourceSnapshot
from app.integrations.providers import ProviderClient
from app.integrations.zhida import AnalysisEvidence, AnalysisMode, synthesize

PUBLIC_PROVIDERS = ("ted", "gleif", "zhihu", "zhihu_global")


def answer_from_public_evidence(
    db: Session,
    client: httpx.Client,
    settings: Settings,
    deal: DealDetail,
    workspace_id: uuid.UUID,
    question: str,
    *,
    mode: AnalysisMode = "fast",
) -> tuple[str, str | None]:
    rows = db.execute(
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
                (SourceSnapshot.source_system == "synthetic_demo")
                & (SourceSnapshot.provenance == "synthetic")
            ),
            Evidence.quote.is_not(None) | Evidence.summary.is_not(None),
        )
        .order_by(SourceSnapshot.retrieved_at.desc(), Evidence.id)
        .limit(6)
    ).all()
    sources = [
        AnalysisEvidence(evidence.id, f"{snapshot.source_system} ({snapshot.provenance})", excerpt)
        for evidence, snapshot in rows
        if (excerpt := (evidence.quote or evidence.summary or "").strip())
    ]
    providers = ProviderClient(client, settings)
    label = "OpenAI" if providers.uses_openai else "知答"
    result = synthesize(
        providers,
        question,
        sources,
        mode=mode,
        destination=deal.opportunity.market if deal.opportunity else None,
    )
    if result.status != "ok" or not result.summary:
        messages = {
            "not_configured": f"{label} 尚未启用，可在网页查看已有证据。",
            "insufficient_evidence": f"暂无可用于 {label} 的公开证据，请在网页查看已有材料。",
            "unavailable": f"{label} 暂时无法生成可引用的回答。可在网页查看已有证据。",
        }
        return messages.get(result.status, messages["unavailable"]), None
    cited = set(result.evidence_ids)
    finding = next(
        (
            item.check_key
            for item in deal.findings
            if item.is_current and cited.intersection(item.evidence_ids)
        ),
        None,
    )
    steps = "".join(f"\n{index}. {item.text}" for index, item in enumerate(result.suggestions, 1))
    return f"{label} · 基于当前商机的 {len(cited)} 条来源\n{result.summary}{steps}", finding
