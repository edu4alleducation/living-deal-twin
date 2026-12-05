import type { components } from "@/lib/generated/api";
import type { Action, Activity, DealDetail, DealListItem, DealPhase, Finding } from "@/lib/product-api/types";

type Schemas = components["schemas"];

export const checklistBadges = {
  verified: { label: "已核对", tone: "good", icon: "check" },
  pending: { label: "待处理", tone: "warn", icon: "clock" },
  approved_to_proceed: { label: "已批准继续", tone: "good", icon: "check" },
  reference: { label: "待处理", tone: "warn", icon: "clock" },
} as const satisfies Record<NonNullable<Schemas["QuotePacketItem"]["checklist_status"]>,
  { label: string; tone: "good" | "warn" | "muted"; icon: string }>;

export function dealPhase(deal: Pick<DealListItem, "status" | "commercial_stage" | "delivery_completed">): DealPhase {
  if (deal.status === "archived" || deal.commercial_stage === "lost" || deal.delivery_completed) return "ended";
  return deal.commercial_stage === "won" ? "fulfillment" : "pre_sale";
}
export type ActionContext = "requirements" | "risks" | "compliance" | "evidence" | "commercial";
export type DealNextStep = { stage: string; text: string; context: ActionContext | null; actionId?: string };

// Presentation only: source records and evidence remain unchanged.
const testCommentary = /synthetic end[ -]to[ -]end validation|simulated buyer acceptance|recorded by the test operator|fixture (?:mode|data)|mock data|演练验证|测试操作员/i;
export function displayBusinessText(value: string | null | undefined): string | null {
  const text = value?.trim();
  if (!text) return null;
  if (!testCommentary.test(text)) return text;
  const parts = text.split(/\s*[·\n]\s*|(?<=[。.!])\s+/);
  return parts.filter(part => !testCommentary.test(part)).join(" · ").trim() || null;
}

export function displayActionText(value: string | null | undefined): string | null {
  return displayBusinessText(value)
    ?.replace(/^请在飞书补充[：:]\s*/, "补充")
    .replace(/^在飞书商机卡片下补充/, "补充") ?? null;
}

export function findingContext(finding: Finding): ActionContext {
  if (/^market_(export|import)(?:_|$)|^trade_/.test(finding.check_key)) return "commercial";
  if (/screening|adverse_news|identity/.test(finding.kind) || /screening|adverse_news|identity/.test(finding.check_key)) return "risks";
  if (finding.requirement_id || finding.kind === "requirement" || finding.kind === "fit") return "requirements";
  return "compliance";
}

export function actionSection(deal: DealDetail, action: Action): ActionContext {
  const finding = deal.findings.find(item => item.id === action.finding_id);
  if (finding) return findingContext(finding);
  if (/quote|trade|delivery|reschedul|^qa_|buyer_accept|confirm_buyer/.test(action.action_type)) return "commercial";
  if (/screening|identity|investigat|verify_buyer/.test(action.action_type)) return "risks";
  if (["provide_reference", "provide_performance_report", "clarify_and_prepare", "review_requirement"].includes(action.action_type)) return "requirements";
  return "evidence";
}

export function actionPriority(deal: DealDetail, action: Action): number {
  const finding = deal.findings.find(item => item.id === action.finding_id && item.is_current);
  if (finding?.status === "not_met") return 0;
  if (["provide_reference", "provide_performance_report"].includes(action.action_type)) return 10;
  if (action.action_type === "clarify_and_prepare") return 15;
  if (actionSection(deal, action) === "risks") return 20;
  return 40;
}

export function sortOpenActions(deal: DealDetail): Action[] {
  return deal.actions.filter(action => action.state === "open").sort((a, b) =>
    actionPriority(deal, a) - actionPriority(deal, b) || a.id.localeCompare(b.id));
}

export const workflowStageLabels = {
  verification: "核验与证据",
  quote_approval: "我方报价",
  buyer_confirmation: "买方确认",
  fulfillment: "交付",
} as const;

export function getListNextStep(deal: DealListItem): string {
  if (deal.delivery_completed) return "查看签收记录";
  if (deal.status === "archived" || deal.commercial_stage === "lost") return "—";
  const title = displayActionText(deal.next_action?.title);
  if (title) return title;
  if (deal.active_jobs.some(job => job.status === "needs_review")) return "复核新提取的事实";
  if (deal.active_jobs.some(job => job.status === "queued" || job.status === "running")) return "正在更新评估";
  if (deal.commercial_stage === "won") return "查看验收与发运安排";
  if (deal.commercial_stage === "negotiating") return "跟进报价与买方沟通";
  if (deal.commercial_stage === "preparing_quote") return "核对报价条件与贸易资料";
  return deal.recommendation_state === "ready_for_next_step" ? "查看报价准备情况" : "核对待确认的评估项";
}

export function getDetailNextStep(deal: DealDetail, commercial?: Schemas["DeliveryCase"] | null, order?: Schemas["ScheduledOrder"]): DealNextStep {
  if (deal.status === "archived") return { stage: "已归档", text: "此商机已归档", context: null };
  if (deal.commercial_stage === "lost" || commercial?.phase === "rejected") return { stage: "已结束", text: "商机已结束", context: null };
  if (deal.delivery_completed || commercial?.phase === "completed") {
    return { stage: "已交付", text: "查看签收记录", context: "commercial" };
  }
  const stage = commercial?.phase === "ongoing" || deal.commercial_stage === "won" ? "履约中"
    : commercial?.phase === "awaiting_buyer" ? "待买方确认"
    : deal.commercial_stage === "preparing_quote" ? "准备报价"
    : deal.commercial_stage === "negotiating" ? "谈判中" : "评估中";
  if (deal.active_jobs?.some(job => job.status === "needs_review")) return { stage, text: "复核新提取的事实", context: "evidence" };
  if (deal.active_jobs?.some(job => job.status === "queued" || job.status === "running")) return { stage, text: "正在更新评估", context: null };
  const action = sortOpenActions(deal).find(item => displayActionText(item.title));
  if (action) return { stage, text: displayActionText(action.title)!, context: actionSection(deal, action), actionId: action.id };
  if (deal.requirements.some(item => item.review_status === "proposed" && !deal.requirements.some(other => other.supersedes_id === item.id))) {
    return { stage, text: "审核买方要求", context: "requirements" };
  }
  if (commercial?.screening_hold) return { stage, text: "核对交易方筛查结果", context: "risks" };
  if (commercial?.phase === "ongoing" || deal.commercial_stage === "won") {
    return { stage, text: order?.record.inputs === null ? "填写交付条件"
      : order?.record.disruption ? "确认验收安排与运输方案"
      : order && !order.assignment ? "选择可用验收时段" : "查看验收与发运安排", context: "commercial" };
  }
  if (commercial?.phase === "awaiting_buyer") return { stage, text: "等待买方确认报价", context: "commercial" };
  if (commercial?.phase === "review") return { stage, text: commercial.blockers.length ? "补齐报价前核验与贸易资料" : commercial.record.quotation_verified ? "生成我方报价" : "确认核验结果", context: "commercial" };
  if (deal.commercial_stage === "preparing_quote" || deal.commercial_stage === "negotiating" || deal.recommendation.state === "ready_for_next_step") {
    return { stage, text: "查看报价准备情况", context: "commercial" };
  }
  const unresolved = deal.findings.find(item => item.is_current && ["unresolved", "not_met", "stale"].includes(item.status));
  return { stage, text: unresolved ? "核对待确认的评估项" : "等待评估更新", context: unresolved ? findingContext(unresolved) : null };
}

export function activityDisplayTitle(activity: Activity): string {
  const summary = displayBusinessText(activity.summary);
  if (summary && summary !== activity.kind) return summary;
  if (/accept|confirm_buyer/.test(activity.kind)) return "买方确认已记录";
  if (/approve|quote/.test(activity.kind)) return "报价记录已更新";
  if (/reschedul/.test(activity.kind)) return "验收安排已调整";
  if (/delivery/.test(activity.kind)) return "交付安排已更新";
  if (/requirement/.test(activity.kind)) return "买方要求已更新";
  if (/action/.test(activity.kind)) return "待处理事项已更新";
  if (/evidence|document/.test(activity.kind)) return "证据资料已更新";
  return "商机记录已更新";
}
