import type { components } from "@/lib/generated/api";
import { displayActionText, findingContext, type DealNextStep } from "@/lib/deal-presentation";
import type { Activity, DealDetail, Finding } from "@/lib/product-api/types";

type Schemas = components["schemas"];
type Context = NonNullable<DealNextStep["context"]>;
export type ProgressTone = "recorded" | "issue" | "success" | "lost";
export type ProgressNode = {
  id: string;
  title: string;
  shortTitle?: string;
  tone: ProgressTone;
  activity?: Activity;
  decision?: string;
  evidenceIds?: string[];
  at?: string;
  context?: Context;
  recorded?: boolean;
  branches?: ProgressNode[];
};

const statusLabels: Record<Finding["status"], string> = {
  met: "已有证据支持", unresolved: "待核验", not_met: "未通过", stale: "待重新核验", not_applicable: "不适用",
};

const categoryLabels = {
  requirements: "产品适配核验", risks: "交易方与风险筛查", compliance: "进口、出口与市场合规",
} as const;
type Category = keyof typeof categoryLabels;

function category(finding: Finding): Category {
  return findingContext(finding) === "risks" ? "risks"
    : /compliance|clearance/.test(finding.kind) || (/^market_|^trade_/.test(finding.check_key) && !finding.requirement_id)
      ? "compliance"
      : findingContext(finding) === "requirements" ? "requirements" : "compliance";
}

const checkTitles: Record<string, string> = {
  counterparty_screening: "企业名单筛查",
  counterparty_person_screening: "买方联系人名单筛查",
  counterparty_identity: "企业身份核验",
  adverse_news: "企业负面信息",
  people_adverse_news: "买方联系人负面信息",
  market_import: "目的地进口资料",
  market_export: "出口资料",
  market_import_clearance: "申报主体与进口登记",
  market_import_research: "目的地进口补充调研",
  market_product_compliance: "目的地产品合规",
  market_research_context: "公开市场参考",
};

const option = (id: string, title: string, context?: Context, decision?: string, branches?: ProgressNode[]): ProgressNode =>
  ({ id, title, context, decision, branches, tone: "recorded" });

function receiptNode(
  id: string, title: string, receipt: { at: string; text?: string | null; document_id?: string },
  tone: ProgressTone = "recorded",
): ProgressNode {
  return {
    id, title, at: receipt.at, decision: displayActionText(receipt.text) ?? undefined,
    evidenceIds: receipt.document_id ? [receipt.document_id] : undefined, tone, recorded: true,
  };
}

function checkBranches(deal: DealDetail, groups: Finding[], terminal: boolean): ProgressNode[] {
  return groups.map(finding => {
    const requirement = deal.requirements.find(item => item.id === finding.requirement_id);
    const title = requirement?.label ?? checkTitles[finding.check_key] ??
      (finding.kind === "supplier_compliance_evidence" ? "供应方合规凭证" : "补充核验");
    const issue = !["met", "not_applicable"].includes(finding.status);
    const context = findingContext(finding);
    const action = deal.actions.find(item => item.finding_id === finding.id && item.state === "open");
    return {
      id: finding.id, title: `${title} · ${statusLabels[finding.status]}`, shortTitle: title, tone: issue ? "issue" : "recorded",
      recorded: true, at: finding.evaluated_at, decision: displayActionText(finding.explanation) ?? undefined,
      context, evidenceIds: finding.evidence_ids,
      branches: issue && !terminal ? [option(
        `${finding.id}:review`, displayActionText(action?.title) ?? "查看并复核证据", context,
      )] : undefined,
    };
  });
}

const receiptActivity = new Set([
  "delivery.quote_approved", "delivery.buyer_confirmed", "delivery.inspector_unavailable",
  "delivery.remote_buyer_declined", "delivery.test_rescheduled", "delivery.remote_buyer_confirmed",
  "delivery.remote_qa_confirmed", "delivery.onsite_restored", "delivery.completed",
  "delivery.delivery_completed", "delivery.deal_rejected",
]);

export function buildProgressTree(
  deal: DealDetail,
  milestones: ProgressNode[],
  delivery: Schemas["DeliveryCase"] | null,
  order: Schemas["ScheduledOrder"] | undefined,
  nextStep: DealNextStep,
): ProgressNode[] {
  const record = order?.record ?? delivery?.record;
  const terminal = deal.delivery_completed || deal.commercial_stage === "lost"
    || deal.status === "archived" || delivery?.phase === "rejected" || delivery?.phase === "completed";
  const path: ProgressNode[] = [];
  if (deal.opportunity || deal.purchase_schedule?.length) {
    path.push({
      id: "intake", title: "采购询盘已记录", tone: "recorded",
      decision: deal.purchase_schedule?.map(item => `${item.model} × ${item.quantity} ${item.unit}`).join(" · "),
      evidenceIds: deal.purchase_schedule?.map(item => item.evidence_id),
    });
  }
  const proposed = deal.requirements.filter(item => item.review_status === "proposed" &&
    !deal.requirements.some(newer => newer.supersedes_id === item.id));
  if (proposed.length) {
    path.push({
      id: "requirements-review", title: "买方要求待复核", tone: "issue",
      decision: proposed.map(item => item.label).join(" · "),
      evidenceIds: proposed.flatMap(item => item.clause_evidence_id ? [item.clause_evidence_id] : []),
      branches: terminal ? undefined : [
        option("requirements-accept", "核对原文后接受", "requirements"),
        option("requirements-correct", "修改提取内容", "requirements"),
        option("requirements-reject", "拒绝不适用的要求", "requirements"),
      ],
    });
  }
  const checks = deal.findings.filter(item => item.is_current);
  for (const key of Object.keys(categoryLabels) as Category[]) {
    const branches = checkBranches(deal, checks.filter(item => category(item) === key), terminal);
    if (!branches.length) continue;
    const issues = branches.filter(node => node.tone === "issue").length;
    path.push({
      id: `checks:${key}`, title: categoryLabels[key], tone: issues ? "issue" : "recorded",
      decision: `当前核验快照 · ${branches.length} 项已记录 · ${issues} 项待核验或未通过`,
      branches,
    });
  }

  // Keep actual evidence and requirement decisions visible. Delivery receipts are
  // inserted at their workflow position once their corresponding records exist.
  const covered = new Set<string>();
  if (record?.quote) covered.add("delivery.quote_approved");
  if (record?.order) covered.add("delivery.buyer_confirmed");
  if (record?.rejected) covered.add("delivery.deal_rejected");
  if (record?.completion) {
    covered.add("delivery.completed");
    covered.add("delivery.delivery_completed");
  }
  if (record?.disruption || record?.reschedules?.some(item => item.disruption)) {
    covered.add("delivery.inspector_unavailable");
    covered.add("delivery.remote_buyer_declined");
    covered.add("delivery.remote_buyer_confirmed");
    covered.add("delivery.remote_qa_confirmed");
  }
  if (record?.reschedules?.length) covered.add("delivery.test_rescheduled");
  const events = milestones.filter(node => !covered.has(node.activity?.kind ?? ""));
  path.push(...events.filter(node => !receiptActivity.has(node.activity?.kind ?? "")));
  if (record?.quote) path.push(receiptNode("quote", "报价已批准", record.quote));
  if (record?.order) path.push(receiptNode("order", "买方确认已记录", record.order));
  if (order?.assignment || record?.inputs) {
    const slot = order?.assignment?.slot ?? record?.disruption?.slot;
    path.push({
      id: "delivery-plan", title: slot ? "验收排程已记录" : "已填写交付条件",
      tone: "recorded", context: "commercial",
      at: slot?.start, decision: slot?.label ?? "查看交付计划与运输选择。",
    });
  }
  for (const [index, change] of (record?.reschedules ?? []).entries()) {
    if (change.disruption) path.push(disruptionNode(`prior-disruption:${index}`, change.disruption));
    path.push(receiptNode(`reschedule:${index}`, "已重新安排验收", change.receipt));
  }
  if (record?.disruption) {
    const disruption = disruptionNode("disruption", record.disruption);
    const earliestRecovery = Math.max(
      Date.parse(record.disruption.reported.at),
      record.inputs ? Date.parse(record.inputs.ready_at) : 0,
    );
    const windows = (order?.recovery_windows ?? [])
      .filter(window => Date.parse(window.slot.start) >= earliestRecovery);
    if (!terminal) {
      disruption.branches = [
        ...disruption.branches ?? [],
        option("onsite", "改期现场验收", "commercial", "核对买方、质检和验收台的可用时段。",
          windows.map(window => option(
            `window:${window.slot.start}`,
            new Intl.DateTimeFormat("zh-CN", {
              month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
              hourCycle: "h23", timeZone: "Asia/Shanghai",
            }).format(new Date(window.slot.start)),
            "commercial",
            window.occupied_by ? "验收台已占用。" : window.assignment ? "当前排程可用，仍需确认。" : "尚无可行的运输安排。",
          ))),
        ...(!record.disruption.buyer_video_declined && !record.disruption.buyer
          ? [option("video", "评估视频验收", "commercial", "需买方与质检确认。")] : []),
        option("delegate", "征询买方现场代表", "commercial", "需买方确认代表有权见证和签署验收。"),
      ];
    }
    path.push(disruption);
  } else if (!terminal && (deal.commercial_stage === "won" || delivery?.phase === "awaiting_buyer")) {
    const awaitingBuyer = delivery?.phase === "awaiting_buyer";
    path.push({
      id: "pending", title: awaitingBuyer ? "待买方确认报价" : "待验收与交付",
      tone: "recorded", context: "commercial", decision: nextStep.text,
      branches: awaitingBuyer
        ? [option("confirm-order", "记录买方确认", "commercial"), option("follow-up", "跟进报价反馈", "commercial")]
        : [option("onsite", "按排程验收并交接", "commercial"), option("disruption", "报告验收变更", "commercial")],
    });
  } else if (!terminal && !record?.order) {
    const blocker = delivery?.blockers.length || path.some(node => node.tone === "issue");
    path.push({
      id: "quote-readiness", title: "报价前核验", tone: blocker ? "issue" : "recorded",
      decision: delivery?.blockers.length ? delivery.blockers.join(" · ") : nextStep.text,
      branches: [
        option("next", nextStep.text, nextStep.context ?? undefined),
        option("quote-review", blocker ? "条件满足后批准报价" : "查看报价审批", "commercial"),
        option("stop", "暂停或结束商机", "commercial"),
      ],
    });
  }
  path.push(...events.filter(node => receiptActivity.has(node.activity?.kind ?? "")));
  if (record?.completion) path.push(receiptNode("completed", "已交付", record.completion, "success"));
  else if (record?.rejected) path.push(receiptNode("rejected", "商机已结束", record.rejected, "lost"));
  else if (deal.delivery_completed && !path.some(node => node.tone === "success")) {
    path.push({ id: "completed", title: "已交付", tone: "success" });
  } else if (deal.commercial_stage === "lost" && !path.some(node => node.tone === "lost")) {
    path.push({ id: "rejected", title: "商机已结束", tone: "lost" });
  }
  if (deal.status === "archived") path.push({ id: "archived", title: "已归档", tone: "recorded" });
  return path;
}

function disruptionNode(id: string, disruption: Schemas["Disruption"]): ProgressNode {
  const { buyer_video_declined: declined, buyer, qa } = disruption;
  const branches = [];
  if (declined) branches.push(receiptNode(`${id}:declined`, "买方拒绝视频验收", declined, "issue"));
  if (buyer) branches.push(receiptNode(`${id}:buyer`, "买方接受视频验收", buyer));
  if (qa) branches.push(receiptNode(`${id}:qa`, "质检已确认", qa));
  return { ...receiptNode(id, "验收安排受阻", disruption.reported, "issue"), branches };
}
