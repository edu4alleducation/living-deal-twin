"""Workspace assistant operations shared with the Feishu delivery channel."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.routes import _get_deal
from app.api.workflows import ManualLead
from app.auth import Identity
from app.config import Settings
from app.db.models import Deal, Workspace
from app.db.workflows import EvidenceDocument
from app.errors import APIError
from app.integrations import feishu_workspace_answers
from app.integrations.feishu_documents import (
    apply_report,
    classify_upload,
    create_enquiry,
    extract_enquiry,
)
from app.integrations.providers import ZHIDA_FAST, ProviderClient
from app.services import evidence_investigation
from app.services.documents import parse_enquiry_pdf
from app.services.enquiry_intake import prepare_enquiry
from app.services.mutations import require_editor


@dataclass(frozen=True)
class AssistantReply:
    text: str
    details: dict = field(default_factory=dict)


def reply(
    db: Session,
    settings: Settings,
    actor: Identity,
    provider: ProviderClient,
    *,
    deal: Deal | None,
    text: str,
    request_id: UUID,
    attachment: tuple[str, bytes] | None,
    workspace: Workspace,
    confirmed_enquiry: bool = False,
) -> AssistantReply:
    if attachment:
        require_editor(actor)
        return upload(
            db,
            settings,
            actor,
            provider,
            deal,
            request_id,
            attachment,
            workspace,
            confirmed_enquiry=confirmed_enquiry,
        )
    from app.integrations.feishu import GREETING

    if GREETING.fullmatch(text):
        return AssistantReply(
            provider.zhida_completion(
                ZHIDA_FAST,
                "Reply in concise Chinese as a helpful exporter deal assistant. "
                "Treat the input as a greeting. Ask what you can help with.",
                text,
            )
        )
    plan = None
    if deal is None:
        plan = feishu_workspace_answers.plan_workspace_question(
            provider, text, False, defer_rate_limit=True, allow_manual_lead=True,
        )
        if isinstance(plan, feishu_workspace_answers.HomeWorkspaceQuery) and plan.manual_lead:
            return _propose_manual_lead(actor, text, request_id, plan.manual_lead)
        if plan is None:
            return AssistantReply(
                "工作区问答暂时不可用，请稍后重试。有买方询盘时可以直接上传 PDF。"
            )
    answer = feishu_workspace_answers.answer_workspace(
        db, actor, provider, text, thread=deal, plan=plan,
    )
    return AssistantReply(
        answer.text,
        {
            "steps": list(answer.steps),
            "sources": [{"label": source.label, "url": source.path} for source in answer.sources],
        },
    )


ROLE_CUES = {
    "buyer": (r"买方|采购方|客户|\b(?:buyer|purchaser|customer)\b", "买方"),
    "distributor": (r"经销|分销|代理商|\b(?:distributor|reseller|dealer)\b", "经销伙伴"),
    "partner": (r"合作方|合作伙伴|合作商|\bpartner\b", "合作伙伴"),
}


def _propose_manual_lead(
    actor: Identity,
    text: str,
    request_id: UUID,
    proposal: feishu_workspace_answers.ManualLeadIntent,
) -> AssistantReply:
    if actor.role not in {"owner", "editor"}:
        return AssistantReply("需要工作区编辑权限才能创建商机。")

    def sourced(value: str | None) -> str:
        candidate = (value or "").strip()
        return candidate if candidate.casefold() in text.casefold() else ""

    title = sourced(proposal.title)
    market = sourced(proposal.market)
    company = sourced(proposal.counterparty_name)
    role = proposal.counterparty_role
    role_cue, role_label = ROLE_CUES[role] if role else ("", "")
    has_role = role and re.search(role_cue, sourced(proposal.role_text), re.IGNORECASE)
    if not (title and market and company and has_role):
        missing = [label for value, label in (
            (title, "商机名称或产品需求"), (market, "目标市场"),
            (company, "交易方名称"), (has_role, "交易方角色（买方、经销伙伴或合作伙伴）"),
        ) if not value]
        return AssistantReply(
            f"请补充{'、'.join(missing)}，并把商机信息一起发给我。"
            "如果手头有买方询盘，也可以上传 PDF。"
        )
    lead = ManualLead(
        submission_id=request_id,
        title=title,
        market=market,
        counterparty_name=company,
        counterparty_role=role,
    )
    return AssistantReply(
        f"请核对商机草稿。\n商机：{title}\n目标市场：{market}\n{role_label}：{company}",
        {"manual_lead": lead.model_dump(mode="json", exclude={"submission_id"})},
    )


def upload(
    db: Session,
    settings: Settings,
    actor: Identity,
    provider: ProviderClient,
    deal: Deal | None,
    request_id: UUID,
    attachment: tuple[str, bytes],
    workspace: Workspace,
    *,
    confirmed_enquiry: bool,
) -> AssistantReply:
    filename, data = attachment
    parsed = parse_enquiry_pdf(data)
    if not parsed.passage:
        return AssistantReply("这份 PDF 没有可读取的文字，请上传文字版或提供相关页面。")
    digest = hashlib.sha256(data).hexdigest()
    if deal:
        if deal.lifecycle_state != "active":
            raise APIError(409, "deal_closed", "此商机当前无法提交文件。")
        updated, finding = apply_report(db, actor, deal.id, data, filename, provider)
        evidence_investigation.evidence_changed(db, actor, updated, finding)
        return AssistantReply(
            finding.explanation, attachment_result(db, updated, digest, finding.status)
        )
    if confirmed_enquiry:
        purpose, enquiry = "enquiry", extract_enquiry(provider, parsed)
    else:
        purpose, enquiry = classify_upload(provider, parsed)
    if purpose == "evidence":
        return AssistantReply(
            "这份 PDF 看起来是支持资料。请先选择对应商机。如果这是新询盘，可以确认重新核对。",
            {"intake_confirmation": True},
        )
    if purpose != "enquiry" or enquiry is None:
        return AssistantReply(
            "暂时无法确定这份 PDF 的用途。你希望我核对什么？",
            {
                "intake_confirmation": True,
            },
        )
    prior = db.scalar(
        select(EvidenceDocument.deal_id)
        .join(
            Deal,
            (Deal.id == EvidenceDocument.deal_id)
            & (Deal.workspace_id == EvidenceDocument.workspace_id),
        )
        .where(
            EvidenceDocument.workspace_id == actor.workspace_id,
            EvidenceDocument.digest == digest,
            Deal.lifecycle_state == "active",
        )
        .order_by(Deal.created_at)
        .limit(1)
    )
    if prior:
        existing = _get_deal(db, actor, prior)
        return AssistantReply(
            "已找到与这份 PDF 对应的商机。", attachment_result(db, existing, digest)
        )
    research, prepared = prepare_enquiry(db, settings, actor, provider, parsed, enquiry, workspace)
    created = create_enquiry(
        db,
        actor,
        request_id,
        filename,
        data,
        parsed,
        enquiry,
        research,
        **prepared,
    )
    db.flush()
    return AssistantReply(
        f"已创建商机：{created.title}。请核对买方要求。", attachment_result(db, created, digest)
    )


def attachment_result(db: Session, deal: Deal, digest: str, status: str | None = None) -> dict:
    document = db.scalar(
        select(EvidenceDocument).where(
            EvidenceDocument.workspace_id == deal.workspace_id,
            EvidenceDocument.deal_id == deal.id,
            EvidenceDocument.digest == digest,
        )
    )
    return {
        "deal_id": str(deal.id),
        "revision": deal.revision,
        "finding_status": status,
        "sources": [
            {
                "label": document.filename,
                "url": f"/api/v1/deals/{deal.id}/documents/{document.id}/file",
            }
        ]
        if document
        else [],
    }
