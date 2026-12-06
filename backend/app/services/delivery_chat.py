"""Read-only delivery preparation replies with explicit shipment scope."""

import re

from pydantic import ValidationError
from sqlalchemy import select

from app.db.models import Requirement
from app.services.mutations import lock_deal
from app.errors import APIError
from app.services import delivery, delivery_preparation
from app.services.deal_assistant import AssistantReply

INSPECTION_REQUEST = re.compile(
    r"(?:准备|生成|建议|查看|整理|列出|制作|给我).{0,16}验收清单|"
    r"\b(?:prepare|draft|show|create|generate)\b.{0,50}\binspection checklist\b", re.I,
)
DISPATCH_REQUEST = re.compile(
    r"(?:准备|生成|查看|整理|制作|给我).{0,20}(?:发运单据|商业发票|装箱单)|"
    r"\b(?:prepare|draft|show|create|generate)\b.{0,50}\b(?:dispatch documents|packing list|commercial invoice)\b", re.I,
)


CHAT_DISPATCH_FIELDS = {
    "卖方地址": "seller_address", "买方地址": "buyer_address", "收货地址": "ship_to_address",
    "收货方": "consignee", "约定交货地点": "delivery_place",
}


def update_dispatch_in_chat(db, actor, deal, content, attachment, release) -> AssistantReply | None:
    filename, payload = attachment or ("", None)
    packing_pdf = payload is not None and bool(re.search(r"包装表|packing[-_ ](?:sheet|list)", f"{filename} {content}", re.I))
    rows = content.splitlines()
    packing_rows = any(re.match(r"^\s*(?:package|包装)[:：].*\|", row, re.I) for row in rows)
    changes = {}
    for row in rows:
        label, separator, value = row.strip().replace("：", ":", 1).partition(":")
        if separator and label in CHAT_DISPATCH_FIELDS and value.strip():
            changes[CHAT_DISPATCH_FIELDS[label]] = value.strip()
    if not packing_pdf and not packing_rows and not changes:
        return None

    deal = lock_deal(db, actor, deal.id)
    record = delivery.record_for(deal)
    if not record.order or record.completion:
        return AssistantReply("请在交付阶段准备发运资料。")
    plan = delivery.release_plan(record, release)
    inspection = plan.actual.get("inspection")
    dispatch = plan.actual.get("dispatch")
    if not inspection or inspection.outcome != "passed" or (dispatch and dispatch.outcome == "dispatched"):
        return AssistantReply("请在验收通过后、记录成功发运前提交本批发运资料。")
    draft = delivery_preparation.view(db, deal, release).dispatch
    if packing_pdf or packing_rows:
        packages = (delivery_preparation.read_packing_sheet(payload, draft) if packing_pdf
                    else delivery_preparation.read_packing_rows(rows, draft))
        previous = [item.model_copy(update={"checked": False}) for item in draft.packages]
        if previous and previous != packages and not re.search(r"替换(?:包装|装箱)|replace packing", content, re.I):
            return AssistantReply("本批已有包装明细。如需替换，请附上新包装表并发送「替换包装」。")
        if previous != packages:
            changes["packages"] = packages
    try:
        updated = type(draft).model_validate({**draft.model_dump(), **changes})
    except ValidationError as error:
        raise APIError(422, "dispatch_invalid_chat_fields", "发运资料未保存。请缩短地址或名称后重试。") from error
    if updated != draft:
        delivery_preparation.save_dispatch(db, deal, actor, record, plan, updated, issue=False, announce=False)
    missing = [delivery_preparation.DISPATCH_FIELDS[field] for field in delivery_preparation.missing_dispatch_fields(updated)]
    summary = f"已填入 {len(updated.packages)} 件包装。" if packing_pdf or packing_rows else "已更新右侧发运资料。"
    guidance = f"还需补充{'、'.join(missing)}。" if missing else dispatch_guidance(plan)
    return AssistantReply(summary + guidance, {
        "delivery_preparation": {"mode": "dispatch", "release_number": release},
        "packing_import": True, "revision": deal.revision,
    })


def dispatch_guidance(plan) -> str:
    inspection = plan.actual.get("inspection")
    if not inspection or inspection.outcome != "passed":
        return "验收通过并交接后，可在右侧生成商业发票和装箱单。"
    if not delivery_preparation.dispatch_documents_ready(plan):
        return "请在右侧核对发运资料并生成商业发票和装箱单。"
    if not delivery_preparation.packing_verified(plan):
        return "请按装箱单逐件核对右侧包装并保存。"
    return "装箱已核对。承运方提货后，请记录实际发运。"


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
        plan = delivery.release_plan(delivery.record_for(deal), release)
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
        if (inspection := plan.actual.get("inspection")) and inspection.outcome == "passed":
            guidance = "本批验收已通过，可以查看已保存的清单。"
        elif not prepared.inspection.reviewed:
            guidance = f"已整理 {len(items)} 项验收检查，请在右侧确认清单。"
        elif delivery_preparation.inspection_checklist_ready(plan):
            guidance = "验收项目已核对，请在右侧记录验收结果并交接。"
        else:
            guidance = "请在右侧逐项核对验收清单并保存。"
        return AssistantReply(heading + guidance, details)

    draft = prepared.dispatch
    goods = "、".join(f"{line.sku} × {line.quantity}" for line in draft.lines) or "待填写货物"
    missing = [delivery_preparation.DISPATCH_FIELDS[field] for field in delivery_preparation.missing_dispatch_fields(draft)
               if field != "packages"]
    if not draft.packages:
        missing.append("包装明细")
    note = f"待补充{'、'.join(missing)}。" if missing else dispatch_guidance(plan)
    if any(CHAT_DISPATCH_FIELDS.get(label) for label in missing):
        note += "地址或交货地点可在对话按「字段：值」回复，也可在右侧填写。"
    if not draft.packages:
        note += "可在对话上传仓库包装表 PDF，或回复「包装: 标记 | 类型 | 长 | 宽 | 高 | 净重 | 毛重 | 型号 | 数量 | 序列号」（厘米、千克，每箱一行）。"
    return AssistantReply(f"{heading}本批货物 {goods}。{note}", details)
