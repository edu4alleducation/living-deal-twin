import type { components } from "@/lib/generated/api";
import { displayActionText, findingContext, type DealNextStep } from "@/lib/deal-presentation";
import type { Activity, DealDetail, Finding } from "@/lib/product-api/types";

type Schemas = components["schemas"];
type Context = NonNullable<DealNextStep["context"]>;
export type ProgressTone = "recorded" | "issue" | "success" | "lost";
export type ProgressNode = {
  id: string;
  title: string;
  tone: ProgressTone;
  activity?: Activity;
  decision?: string;
  evidenceIds?: string[];
  at?: string;
  context?: Context;
  recorded?: boolean;
  historical?: boolean;
  branches?: ProgressNode[];
  checks?: ProgressCheck[];
};

export type ProgressCheck = { id: string; title: string; status: string; explanation: string | null; evidenceIds: string[] };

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

function historicalOptions(nodes: ProgressNode[]): ProgressNode[] {
  return nodes.map(node => ({ ...node, context: undefined, historical: true }));
}

function receiptNode(
  id: string, title: string, receipt: { at: string; text?: string | null; document_id?: string },
  tone: ProgressTone = "recorded",
): ProgressNode {
  return {
    id, title, at: receipt.at, decision: displayActionText(receipt.text) ?? undefined,
    evidenceIds: receipt.document_id ? [receipt.document_id] : undefined, tone, recorded: true,
  };
}

function checkDetail(deal: DealDetail, finding: Finding): ProgressCheck {
  const requirement = deal.requirements.find(item => item.id === finding.requirement_id);
  const title = requirement?.label ?? checkTitles[finding.check_key] ??
    (finding.kind === "supplier_compliance_evidence" ? "供应方合规凭证" : "补充核验");
  return { id: finding.id, title, status: statusLabels[finding.status],
    explanation: displayActionText(finding.explanation), evidenceIds: finding.evidence_ids ?? [] };
}

const verificationActions = {
  requirements: ["补交产品证据", "澄清买方要求", "requirements"],
  risks: ["补充交易方身份资料", "复核筛查命中", "risks"],
  compliance: ["补齐合规文件", "确认买卖双方的申报责任", "commercial"],
} as const;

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
  const reviewPast = terminal || Boolean(record?.order);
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
    const reviewOptions = [
      option("requirements-accept", "核对原文后接受", "requirements"),
      option("requirements-correct", "修改提取内容", "requirements"),
      option("requirements-reject", "拒绝不适用的要求", "requirements"),
    ];
    path.push({
      id: "requirements-review", title: "买方要求待复核", tone: "issue",
      decision: proposed.map(item => item.label).join(" · "),
      evidenceIds: proposed.flatMap(item => item.clause_evidence_id ? [item.clause_evidence_id] : []),
      branches: reviewPast ? historicalOptions(reviewOptions) : reviewOptions,
    });
  }
  const checks = deal.findings.filter(item => item.is_current);
  for (const key of Object.keys(categoryLabels) as Category[]) {
    const findings = checks.filter(item => category(item) === key);
    if (!findings.length) continue;
    const issues = findings.filter(item => item.status !== "met" && item.status !== "not_applicable");
    const [evidenceAction, reviewAction, context] = verificationActions[key];
    const options = issues.length ? [
      option(`checks:${key}:evidence`, evidenceAction, context),
      option(`checks:${key}:review`, reviewAction, context),
    ] : [];
    path.push({
      id: `checks:${key}`, title: categoryLabels[key], tone: issues.length ? "issue" : "recorded",
      decision: `当前核验 · ${findings.length} 项检查 · ${issues.length} 项待核验或未通过`,
      checks: findings.map(item => checkDetail(deal, item)),
      branches: reviewPast ? historicalOptions(options) : options,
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
  if (record?.quote) {
    path.push({
      id: "quote-decision", title: "决定是否批准报价", tone: "recorded",
      decision: "当时已批准报价，进入买方确认。",
      branches: historicalOptions([
        option("quote-defer", "暂缓报价，补齐资料", undefined, "补齐资料后可重新提交审批。"),
      ]),
    }, receiptNode("quote", "报价已批准", record.quote));
  }
  if (record?.order) {
    path.push({
      id: "buyer-decision", title: "买方是否接受报价", tone: "recorded",
      decision: "已记录买方接受报价。",
      branches: historicalOptions([
        option("buyer-follow-up", "等待买方回复"),
        option("buyer-revise", "按买方反馈修订报价"),
      ]),
    }, receiptNode("order", "买方确认已记录", record.order));
  }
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
    const blocker = delivery ? delivery.blockers.length > 0 || delivery.screening_hold
      : path.some(node => node.tone === "issue");
    const next = nextStep.context && nextStep.text !== "批准报价"
      ? [option("next", nextStep.text, nextStep.context)] : [];
    path.push({
      id: "quote-readiness", title: "报价前核验", tone: blocker ? "issue" : "recorded",
      decision: delivery?.blockers.length ? delivery.blockers.join(" · ") : nextStep.text,
      branches: [
        ...next,
        ...(!blocker && delivery?.phase === "review" ? [option("quote-review", "批准报价", "commercial")] : []),
        ...(blocker ? [option("quote-defer", "暂缓报价并复核阻碍项", "commercial")] : []),
        ...(delivery?.screening_hold ? [option("quote-reject", "拒绝商机", "commercial")] : []),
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
