"""Read-only delivery preparation replies with explicit shipment scope."""

import re

from sqlalchemy import select

from app.db.models import Requirement
from app.errors import APIError
from app.services import delivery_preparation
from app.services.deal_assistant import AssistantReply

INSPECTION_REQUEST = re.compile(
    r"(?:准备|生成|建议|查看|整理|列出|制作|给我).{0,16}验收清单|"
    r"\b(?:prepare|draft|show|create|generate)\b.{0,50}\binspection checklist\b", re.I,
)
DISPATCH_REQUEST = re.compile(
    r"(?:准备|生成|查看|整理|制作|给我).{0,20}(?:发运单据|商业发票|装箱单)|"
    r"\b(?:prepare|draft|show|create|generate)\b.{0,50}\b(?:dispatch documents|packing list|commercial invoice)\b", re.I,
)


def preparation_reply(db, deal, content: str, release: int | None) -> AssistantReply | None:
    if DISPATCH_REQUEST.search(content):
        mode = "dispatch"
    elif INSPECTION_REQUEST.search(content):
        mode = "inspection"
    else:
        return None

    named = re.search(r"第\s*(\d+)\s*批|\bbatch\s+(\d+)\b", content, re.I)
    if named and int(next(group for group in named.groups() if group is not None)) != release:
        return AssistantReply("请先在聊天中选择要处理的交付批次，再发送请求。")
    try:
        prepared = delivery_preparation.view(db, deal, release)
    except APIError as error:
        if error.code in {"delivery_release_required", "order_confirmation_required"}:
            return AssistantReply(error.message)
        raise

    heading = f"第 {release} 批 · " if release is not None else ""
    details = {"delivery_preparation": {"mode": mode, "release_number": release}}
    if mode == "inspection":
        items = prepared.inspection.items
        requirements = {item.requirement_id for item in items if item.requirement_id}
        sources = [
            {"label": label, "url": f"/api/v1/deals/{deal.id}/evidence/{evidence}"}
            for label, evidence in db.execute(select(Requirement.label, Requirement.clause_evidence_id).where(
                Requirement.deal_id == deal.id, Requirement.workspace_id == deal.workspace_id,
                Requirement.id.in_(requirements), Requirement.clause_evidence_id.is_not(None),
            ).order_by(Requirement.label))
        ]
        sources.extend(
            {"label": prepared.procedures[document], "url": f"/api/v1/deals/{deal.id}/documents/{document}/file"}
            for document in dict.fromkeys(item.procedure_document_id for item in items)
            if document in prepared.procedures
        )
        details["sources"] = sources[:12]
        summary = f"已整理 {len(items)} 项验收检查。" if items else "需要补充本单的验收项目。"
        return AssistantReply(f"{heading}{summary} 打开验收清单后可核对并保存。", details)

    draft = prepared.dispatch
    goods = "、".join(f"{line.sku} × {line.quantity}" for line in draft.lines) or "待填写货物"
    missing = [
        label for label, value in (("买方地址", draft.buyer_address), ("卖方地址", draft.seller_address),
          ("发运日期", draft.dispatch_date), ("贸易术语及交货地点", draft.delivery_term and draft.delivery_place),
          ("币种及成交价", draft.currency and draft.lines and all(line.unit_price is not None for line in draft.lines)))
        if not value
    ]
    if not draft.packages or any(not all((package.mark, package.kind, package.items, package.net_kg,
        package.gross_kg, package.length_cm, package.width_cm, package.height_cm)) for package in draft.packages):
        missing.append("包装内容、尺寸及重量")
    note = f"待补充{'、'.join(missing)}。" if missing else "请核对发运资料。"
    return AssistantReply(f"{heading}本批货物 {goods}。{note} 核对后可生成商业发票和装箱单。", details)
