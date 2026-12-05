import type { components } from "@/lib/generated/api";
import { displayActionText, type DealNextStep } from "@/lib/deal-presentation";
import type { Activity, DealDetail } from "@/lib/product-api/types";
import { getAssessmentCounts } from "@/lib/twin-overview-assessment";

type Schemas = components["schemas"];
type Context = NonNullable<DealNextStep["context"]>;
type Disruption = Schemas["Disruption"];
type Order = Schemas["ScheduledOrder"];
type Receipt = { actor?: string | null; at: string; text?: string | null; document_id?: string | null };

export type ProgressTone = "recorded" | "issue" | "success" | "lost";
export type ProgressNode = {
  id: string;
  title: string;
  tone: ProgressTone;
  activity?: Activity;
  decision?: string;
  actorId?: string;
  actorName?: string;
  attention?: string;
  evidenceIds?: string[];
  at?: string;
  context?: Context;
  recorded?: boolean;
  /** An issue can remain open while it exposes possible next actions. */
  state?: "pending" | "resolved";
  branches?: ProgressNode[];
  continuation?: string;
  actionLabel?: string;
  sourceLabel?: string;
  /** A current actionable task, not a historical event. */
  isNextStep?: boolean;
};

/** Highlight the active workflow, independently of unrelated later audit entries. */
export function currentTimelineStage(
  path: ProgressNode[], deal: DealDetail, delivery: Schemas["DeliveryCase"] | null, order?: Order,
): { nodeId: string; hasIssue: boolean } | null {
  const record = order?.record ?? delivery?.record;
  if (deal.delivery_completed || deal.commercial_stage === "lost" || deal.status === "archived" ||
    delivery?.phase === "completed" || delivery?.phase === "rejected" || record?.completion || record?.rejected) return null;
  const recorded = path.filter(node => node.recorded && !node.isNextStep);
  const inspection = delivery ? delivery.phase === "ongoing" : deal.commercial_stage === "won";
  let node: ProgressNode | undefined;
  let hasIssue = false;
  if (inspection) {
    node = recorded.findLast(item => item.state === "pending");
    hasIssue = Boolean(node || order?.infeasible_slot || !record?.inputs || !order?.assignment ||
      ["remote_pending", "remote_declined"].includes(order?.assignment?.mode ?? "") || (order?.assignment?.lateness_seconds ?? 0) > 0);
    node ??= recorded.findLast(item => /^(?:delivery\.(?:buyer_confirmed|inputs_updated|inspector_unavailable|remote_|test_rescheduled|onsite_restored))/.test(item.activity?.kind ?? "") ||
      /^(?:order|disruption|prior-disruption|reschedule|onsite-restored|restored-disruption)(?::|$)/.test(item.id));
  } else if (delivery?.phase === "awaiting_buyer" || (!delivery && deal.commercial_stage === "preparing_quote")) {
    node = recorded.findLast(item => item.activity?.kind === "delivery.quote_approved" || item.id === "quote");
    hasIssue = Boolean(delivery?.screening_hold || delivery?.blockers.length);
  } else {
    node = recorded.findLast(item => /^(?:deal\.|fixture\.case_created|enquiry\.|requirement\.|evidence\.|trade\.|source\.)/.test(item.activity?.kind ?? ""));
    if (delivery) hasIssue = Boolean(delivery.blockers.length || delivery.screening_hold || deal.active_jobs.some(job => job.status === "needs_review"));
    else {
      const counts = getAssessmentCounts(deal);
      hasIssue = counts.pendingRequirements + counts.pendingRisks + counts.pendingCompliance > 0 ||
        deal.requirements.some(item => item.review_status === "proposed");
    }
  }
  // With no matching event, leave the audit neutral rather than highlighting an unrelated entry.
  return node ? { nodeId: node.id, hasIssue } : null;
}

const slotDate = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
  hourCycle: "h23", timeZone: "Asia/Shanghai",
});
const slotTime = (value: string) => {
  const parts = Object.fromEntries(slotDate.formatToParts(new Date(value)).map(part => [part.type, part.value]));
  return `${parts.month}月${parts.day}日 ${parts.hour}:${parts.minute}`;
};

function receiptNode(id: string, title: string, receipt: Receipt, tone: ProgressTone = "recorded"): ProgressNode {
  const decision = displayActionText(receipt.text);
  const normalizedTitle = title.replace(/[\s。！？!?,，、·]/g, "");
  const normalizedDecision = decision?.replace(/[\s。！？!?,，、·]/g, "");
  return {
    id, title, at: receipt.at,
    decision: decision && normalizedDecision !== normalizedTitle && !normalizedDecision?.includes(normalizedTitle) ? decision : undefined,
    actorId: receipt.actor ?? undefined,
    evidenceIds: receipt.document_id ? [receipt.document_id] : undefined, tone, recorded: true,
  };
}

function firstActivity(milestones: ProgressNode[], kind: string, at?: string) {
  return milestones.find(node => node.activity?.kind === kind && (!at || Date.parse(node.activity.occurred_at) === Date.parse(at)));
}

function receiptDocumentId(receipt: Receipt | null | undefined) {
  const value = (receipt as (Receipt & { document_id?: unknown }) | null | undefined)?.document_id;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function actualActivityNode(
  milestones: ProgressNode[], kind: string, fallback: ProgressNode,
): ProgressNode {
  const activity = firstActivity(milestones, kind, fallback.at);
  return activity ? { ...activity, recorded: true } : fallback;
}

function inspectionDecision(
  id: string,
  disruption: Disruption,
  order: Order | undefined,
  resolved: boolean,
  milestones: ProgressNode[],
  reportKind = "delivery.inspector_unavailable",
): ProgressNode {
  const report = actualActivityNode(milestones, reportKind, receiptNode(id, "买方验收员无法到场", disruption.reported, "issue"));
  const issue: ProgressNode = {
    ...report,
    id,
    title: "买方验收员无法到场",
    tone: resolved ? "recorded" : "issue",
    state: resolved ? "resolved" : "pending",
    recorded: true,
    decision: displayActionText(disruption.reported.text) ?? report.decision,
  };
  if (resolved) return issue;

  const windows = (order?.recovery_windows ?? [])
    .filter(window => Date.parse(window.slot.start) >= Date.parse(disruption.reported.at));
  const best = windows.filter(window => window.assignment && !window.occupied_by).sort((a, b) =>
    (a.assignment?.lateness_seconds ?? 0) - (b.assignment?.lateness_seconds ?? 0) || Date.parse(a.slot.start) - Date.parse(b.slot.start)
  )[0];
  const lateness = best?.assignment?.lateness_seconds ?? 0;
  const arrival = best?.assignment?.freight?.arrival;
  const due = order?.record.inputs?.due_at;
  const slack = arrival && due ? (Date.parse(due) - Date.parse(arrival)) / 3600000 : null;
  const attention = lateness > 0 ? `预计晚到 ${Math.ceil(lateness / 3600)} 小时`
    : slack !== null && slack >= 0 && slack <= 3 ? `距期限仅 ${Number(slack.toFixed(1))} 小时` : undefined;
  const onsite: ProgressNode = {
    id: `${id}:onsite`, title: "改期现场验收",
    decision: best ? `${slotTime(best.slot.start)}${arrival ? ` · 预计到货 ${slotTime(arrival)}` : " · 到货时间待核实"}`
      : windows.length ? "现有时段均有占用或运输问题，需重新核对。" : "暂无可比较的时段，请在共享排程中核对。",
    attention,
    tone: !best || lateness > 0 ? "issue" : "recorded",
    context: "commercial", recorded: false, actionLabel: "比较时段",
  };
  const { buyer_video_declined: declined, buyer } = disruption;
  const qaBlock = Object.values(disruption.qa_blocked ?? {})[0];
  const heldSlot = disruption.slot?.start ? `保留${slotTime(disruption.slot.start)}原时段` : null;
  const plannedArrival = order?.assignment?.freight?.arrival ? `预计到货 ${slotTime(order.assignment.freight.arrival)}` : null;
  const plan = [heldSlot, plannedArrival].filter(Boolean).join(" · ");
  const videoDecision = declined ? displayActionText(declined.text) ?? "买方暂不接受视频验收。"
    : qaBlock ? displayActionText(qaBlock.text) ?? "质检暂时无法配合视频验收。"
    : buyer ? "买方已同意，仍需质检确认。" : "需买方与质检确认视频验收条件。";
  const video: ProgressNode = {
    id: `${id}:video`, title: "视频验收", tone: declined || qaBlock ? "issue" : "recorded",
    decision: plan ? `${videoDecision}\n${plan}。` : videoDecision,
    context: "commercial", recorded: false, actionLabel: "查看方案",
  };
  const delegate = disruption.leads?.find(lead => lead.technique === "local_representative");
  const branches = [video, onsite];
  if (delegate) branches.push({
    id: `${id}:delegate`, title: "委托现场代表", decision: delegate.action,
    tone: "recorded", context: "commercial", recorded: false, actionLabel: "核实条件",
  });
  return { ...issue, branches };
}

function pushActualReceipt(
  receipts: ProgressNode[], milestones: ProgressNode[], covered: Set<string>,
  kind: string, id: string, title: string, receipt: Receipt | null | undefined,
) {
  if (!receipt) return;
  const existing = firstActivity(milestones, kind, receipt.at);
  if (existing) {
    receipts.push({ ...existing, id, recorded: true });
    covered.add(kind);
    return;
  }
  receipts.push(receiptNode(id, title, receipt));
  covered.add(kind);
}

function resolutionReceipts(
  id: string, disruption: Disruption, milestones: ProgressNode[], covered: Set<string>,
): ProgressNode[] {
  const receipts: ProgressNode[] = [];
  pushActualReceipt(receipts, milestones, covered, "delivery.remote_buyer_confirmed", `${id}:buyer`, "买方同意视频验收", disruption.buyer);
  if (disruption.qa) {
    pushActualReceipt(receipts, milestones, covered, "delivery.remote_qa_confirmed", `${id}:qa`, "质检确认视频与档期", disruption.qa);
  } else {
    pushActualReceipt(receipts, milestones, covered, "delivery.remote_qa_confirmed", `${id}:qa-time`, "质检确认验收档期", disruption.qa_time);
    if (disruption.qa_video?.at !== disruption.qa_time?.at) pushActualReceipt(receipts, milestones, covered, "delivery.remote_qa_confirmed", `${id}:qa-video`, "质检确认视频条件", disruption.qa_video);
  }
  if (disruption.buyer_video_declined) {
    pushActualReceipt(receipts, milestones, covered, "delivery.remote_buyer_declined", `${id}:declined`, "买方拒绝视频验收", disruption.buyer_video_declined);
  }
  return receipts;
}

function hasUnresolvedBranches(nodes: ProgressNode[]): boolean {
  return nodes.some(node => (node.state === "pending" && Boolean(node.branches?.length)) || hasUnresolvedBranches(node.branches ?? []));
}

function nextStepNode(
  deal: DealDetail,
  delivery: Schemas["DeliveryCase"] | null,
  order: Order | undefined,
  nextStep: DealNextStep,
  path: ProgressNode[],
  terminal: boolean,
): ProgressNode | null {
  if (terminal || hasUnresolvedBranches(path)) return null;
  const record = order?.record ?? delivery?.record;
  const fulfillment = delivery?.phase === "ongoing" || deal.commercial_stage === "won";
  const actionText = nextStep.text.trim();
  const genericAction = /^(查看|等待|正在)/.test(actionText);
  let text: string | null = null;
  let context: Context | null = null;

  if (nextStep.actionId && nextStep.context && actionText && !genericAction) {
    text = actionText;
    context = nextStep.context;
  } else if (deal.active_jobs.some(job => job.status === "needs_review")) {
    text = "复核新提取的事实";
    context = "evidence";
  } else if (deal.requirements.some(item => item.review_status === "proposed" &&
    !deal.requirements.some(other => other.supersedes_id === item.id))) {
    text = "审核买方要求";
    context = "requirements";
  } else if (delivery?.screening_hold) {
    text = "核对交易方筛查结果";
    context = "risks";
  } else if (delivery?.phase === "review") {
    text = delivery.blockers.length ? "补齐报价前核验与贸易资料" : "批准报价";
    context = "commercial";
  } else if (fulfillment && record?.inputs == null) {
    text = "填写交付条件";
    context = "commercial";
  } else if (fulfillment && order && !order.assignment) {
    text = "选择可用验收时段";
    context = "commercial";
  } else if (fulfillment && order?.assignment && ["onsite", "remote"].includes(order.assignment.mode) &&
    !record?.completion && !record?.rejected) {
    const mode = order.assignment.mode === "remote" ? "视频" : "现场";
    text = `按已确认时段完成${mode}验收 · ${slotTime(order.assignment.slot.start)}`;
    context = "commercial";
  }

  if (!text || !context) return null;
  return {
    id: `next-step:${nextStep.actionId ?? text}`,
    title: "下一步 · 待执行",
    decision: text,
    tone: "recorded",
    context,
    isNextStep: true,
  };
}

export function buildProgressTree(
  deal: DealDetail, milestones: ProgressNode[], delivery: Schemas["DeliveryCase"] | null,
  order: Order | undefined, nextStep: DealNextStep,
): ProgressNode[] {
  const record = order?.record ?? delivery?.record;
  const covered = new Set<string>();
  const receipts: ProgressNode[] = [];
  const terminal = deal.delivery_completed || deal.commercial_stage === "lost" || deal.status === "archived" || delivery?.phase === "completed" || delivery?.phase === "rejected";

  pushActualReceipt(receipts, milestones, covered, "delivery.quote_approved", "quote", "报价已批准", record?.quote);
  pushActualReceipt(receipts, milestones, covered, "delivery.buyer_confirmed", "order", "买方确认订单", record?.order);

  const reschedules = record?.reschedules ?? [];
  for (const [index, change] of reschedules.entries()) {
    const disruption = change.disruption;
    if (disruption) {
      const issue = inspectionDecision(`prior-disruption:${index}`, disruption, undefined, true, milestones);
      receipts.push(issue, ...resolutionReceipts(`prior-disruption:${index}`, disruption, milestones, covered));
      covered.add("delivery.inspector_unavailable");
    }
    receipts.push({
      ...receiptNode(`reschedule:${index}`, "已重新安排验收", change.receipt),
      decision: `${slotTime(change.previous.start)} → ${slotTime(change.confirmed.start)}。`,
      sourceLabel: receiptDocumentId(change.receipt) ? "查看确认依据" : undefined,
    });
  }
  if (reschedules.length) covered.add("delivery.test_rescheduled");

  for (const [index, restoration] of (record?.onsite_restorations ?? []).entries()) {
    const issue = inspectionDecision(`restored-disruption:${index}`, restoration.disruption, undefined, true, milestones);
    receipts.push(issue, ...resolutionReceipts(`restored-disruption:${index}`, restoration.disruption, milestones, covered));
    covered.add("delivery.inspector_unavailable");
    receipts.push({
      ...receiptNode(`onsite-restored:${index}`, "恢复现场验收", restoration.receipt),
      sourceLabel: receiptDocumentId(restoration.receipt) ? "查看确认依据" : undefined,
    });
  }
  if (record?.onsite_restorations?.length) covered.add("delivery.onsite_restored");

  if (record?.disruption) {
    const disruption = record.disruption;
    const resolved = order?.assignment?.mode === "remote" || (!disruption.buyer_video_declined &&
      !Object.keys(disruption.qa_blocked ?? {}).length && Boolean(disruption.buyer) &&
      Boolean(disruption.qa || (disruption.qa_time && disruption.qa_video)) &&
      (Boolean(disruption.qa) || Boolean(disruption.qa_time && disruption.qa_video)));
    const issue = inspectionDecision("disruption", disruption, resolved ? undefined : order, resolved, milestones);
    covered.add("delivery.inspector_unavailable");
    if (terminal) { issue.branches = undefined; issue.state = resolved ? "resolved" : undefined; issue.tone = "recorded"; }
    receipts.push(issue, ...resolutionReceipts("disruption", disruption, milestones, covered));
  }

  if (record?.completion) pushActualReceipt(receipts, milestones, covered, "delivery.completed", "completed", "已交付", record.completion);
  if (record?.rejected) pushActualReceipt(receipts, milestones, covered, "delivery.deal_rejected", "rejected", "商机已结束", record.rejected);

  const path = [...milestones.filter(node => !covered.has(node.activity?.kind ?? "") || !receipts.some(receipt =>
    receipt.activity?.id === node.activity?.id || (receipt.at && node.activity && Date.parse(receipt.at) === Date.parse(node.activity.occurred_at))
  )), ...receipts]
    .sort((a, b) => Date.parse(a.activity?.occurred_at ?? a.at ?? deal.updated_at) - Date.parse(b.activity?.occurred_at ?? b.at ?? deal.updated_at));

  const actorNames = new Map(milestones.flatMap(node => {
    const actorId = node.activity?.actor_id;
    const actorName = node.activity?.actor_display_name?.trim();
    return actorId && actorName ? [[actorId, actorName] as const] : [];
  }));
  path.forEach(node => {
    if (!node.actorName && node.actorId) node.actorName = actorNames.get(node.actorId);
  });

  if (!path.length && (deal.opportunity || deal.purchase_schedule?.length)) {
    path.push({
      id: "intake", title: "采购询盘已记录", tone: "recorded", recorded: true,
      decision: deal.purchase_schedule?.map(item => `${item.model} × ${item.quantity} ${item.unit}`).join(" · "),
      evidenceIds: deal.purchase_schedule?.map(item => item.evidence_id),
    });
  }
  if (deal.delivery_completed && !path.some(node => node.id === "completed" || node.tone === "success" && node.title === "已交付")) {
    path.push({ id: "completed", title: "已交付", tone: "success", recorded: true });
  } else if (deal.commercial_stage === "lost" && !path.some(node => node.tone === "lost")) {
    path.push({ id: "rejected", title: "商机已结束", tone: "lost", recorded: true });
  } else if (deal.status === "archived" && !path.some(node => node.title === "商机已结束")) {
    path.push({ id: "archived", title: "商机已结束", tone: "lost", recorded: true });
  }
  const next = nextStepNode(deal, delivery, order, nextStep, path, terminal || Boolean(record?.completion) || Boolean(record?.rejected));
  if (next) path.push(next);
  return path;
}
