import type { components } from "@/lib/generated/api";
import { displayActionText, type DealNextStep } from "@/lib/deal-presentation";
import type { Activity, DealDetail } from "@/lib/product-api/types";

type Schemas = components["schemas"];
type Context = NonNullable<DealNextStep["context"]>;
type Disruption = Schemas["Disruption"];
type Order = Schemas["ScheduledOrder"];
type Receipt = { at: string; text?: string | null; document_id?: string };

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
  continuation?: string;
};

const slotDate = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
  hourCycle: "h23", timeZone: "Asia/Shanghai",
});
const slotTime = (value: string) => slotDate.format(new Date(value));

function receiptNode(id: string, title: string, receipt: Receipt, tone: ProgressTone = "recorded"): ProgressNode {
  return {
    id, title, at: receipt.at, decision: displayActionText(receipt.text) ?? undefined,
    evidenceIds: receipt.document_id ? [receipt.document_id] : undefined, tone, recorded: true,
  };
}

function inspectionDecision(
  id: string, disruption: Disruption, order: Order | undefined, historical: boolean, chosen?: ProgressNode,
): ProgressNode {
  const windows = (order?.recovery_windows ?? [])
    .filter(window => Date.parse(window.slot.start) >= Date.parse(disruption.reported.at));
  const slots: ProgressNode[] = windows.map(window => {
    const lateness = window.assignment?.lateness_seconds ?? 0;
    const reason = window.occupied_by ? "验收台已占用。"
      : !window.assignment ? "这个时段没有可行的运输安排。"
      : lateness > 0 ? `预计晚到 ${Math.ceil(lateness / 3600)} 小时。` : "符合当前交付条件，仍需双方确认。";
    return {
      id: `${id}:slot:${window.slot.start}`, title: slotTime(window.slot.start), decision: reason,
      tone: window.occupied_by || !window.assignment || lateness > 0 ? "issue" : "recorded",
      context: "commercial",
    };
  });
  const onsite: ProgressNode = chosen ?? {
    id: `${id}:onsite`, title: "改期现场验收",
    decision: historical ? "当时可评估其他现场验收时段。"
      : slots.length === 0 ? "暂无可比较的时段，请在共享排程中核对。"
      : slots.every(slot => slot.tone === "issue") ? "现有时段均有占用、运输或到货期限问题。"
      : "比较验收台、买方到场时间和预计到货时间。",
    tone: !historical && (slots.length === 0 || slots.every(slot => slot.tone === "issue")) ? "issue" : "recorded",
    branches: slots.length ? slots : undefined,
    historical, context: historical ? undefined : "commercial",
  };
  const { buyer_video_declined: declined, buyer } = disruption;
  const qaBlock = Object.values(disruption.qa_blocked ?? {})[0];
  const confirmed = !declined && !qaBlock && Boolean(buyer) &&
    (order?.assignment?.mode === "remote" || Boolean(disruption.qa || (disruption.qa_time && disruption.qa_video)));
  const videoReceipt = declined ?? qaBlock ?? (confirmed ? buyer : null);
  const video: ProgressNode = videoReceipt ? {
    ...receiptNode(`${id}:video`, declined ? "买方拒绝视频验收" : qaBlock ? "质检无法配合视频验收" : "已确认视频验收",
      videoReceipt, confirmed ? "success" : "issue"),
    decision: displayActionText(videoReceipt.text) ?? (confirmed ? "买方和质检已确认。" : "视频验收暂不可行。"),
  } : {
    id: `${id}:video`, title: "视频验收", tone: "recorded", historical,
    decision: buyer ? "买方已同意，仍需质检确认。" : "需买方同意并确认质检档期和视频见证条件。",
    context: historical ? undefined : "commercial",
  };
  const delegate = disruption.leads?.find(lead => lead.technique === "local_representative");
  return {
    ...receiptNode(id, "验收安排受阻", disruption.reported, "issue"),
    branches: [onsite, video, ...(!historical && delegate ? [{
      id: `${id}:delegate`, title: "委托现场代表", decision: delegate.action,
      tone: "recorded" as const, context: "commercial" as const,
    }] : [])],
    continuation: chosen?.id ?? (confirmed ? video.id : undefined),
  };
}

export function buildProgressTree(
  deal: DealDetail, milestones: ProgressNode[], delivery: Schemas["DeliveryCase"] | null,
  order: Order | undefined, nextStep: DealNextStep,
): ProgressNode[] {
  const record = order?.record ?? delivery?.record;
  const terminal = deal.delivery_completed || deal.commercial_stage === "lost"
    || deal.status === "archived" || delivery?.phase === "rejected" || delivery?.phase === "completed";
  const covered = new Set<string>();
  const receipts: ProgressNode[] = [];
  if (record?.quote) {
    covered.add("delivery.quote_approved");
    receipts.push(receiptNode("quote", "报价已批准", record.quote));
  }
  if (record?.order) {
    covered.add("delivery.buyer_confirmed");
    receipts.push(receiptNode("order", "买方确认订单", record.order));
  }

  const disruptions = (record?.reschedules ?? []).filter(change => change.disruption);
  if (record?.disruption || disruptions.length || record?.onsite_restorations?.length) {
    for (const kind of ["delivery.inspector_unavailable", "delivery.remote_buyer_declined",
      "delivery.remote_buyer_confirmed", "delivery.remote_qa_confirmed"]) covered.add(kind);
  }
  if (record?.reschedules?.length) covered.add("delivery.test_rescheduled");
  for (const [index, change] of (record?.reschedules ?? []).entries()) {
    const chosen = {
      ...receiptNode(`reschedule:${index}`, "已重新安排验收", change.receipt),
      decision: `${slotTime(change.previous.start)} → ${slotTime(change.confirmed.start)}。`,
    };
    receipts.push(change.disruption ? inspectionDecision(`prior-disruption:${index}`, change.disruption, undefined, true, chosen) : chosen);
  }
  if (record?.onsite_restorations?.length) covered.add("delivery.onsite_restored");
  for (const [index, change] of (record?.onsite_restorations ?? []).entries()) {
    const chosen = receiptNode(`onsite-restored:${index}`, "恢复原时段现场验收", change.receipt);
    receipts.push(inspectionDecision(`restored-disruption:${index}`, change.disruption, undefined, true, chosen));
  }
  if (record?.disruption) receipts.push(inspectionDecision("disruption", record.disruption, terminal ? undefined : order, terminal));
  if (record?.completion) {
    covered.add("delivery.completed");
    covered.add("delivery.delivery_completed");
    receipts.push(receiptNode("completed", "已交付", record.completion, "success"));
  }
  if (record?.rejected) {
    covered.add("delivery.deal_rejected");
    receipts.push(receiptNode("rejected", "商机已结束", record.rejected, "lost"));
  }
  const path = [...milestones.filter(node => !covered.has(node.activity?.kind ?? "")), ...receipts]
    .sort((a, b) => Date.parse(a.activity?.occurred_at ?? a.at ?? deal.updated_at) - Date.parse(b.activity?.occurred_at ?? b.at ?? deal.updated_at));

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
  if (!terminal && nextStep.context && !record?.disruption && !nextStep.text.startsWith("查看") && path.at(-1)?.title !== nextStep.text) {
    path.push({
      id: "next", title: nextStep.text, context: nextStep.context,
      tone: delivery?.screening_hold || delivery?.blockers.length ? "issue" : "recorded",
      decision: delivery?.blockers.length ? delivery.blockers.join(" · ") : "当前待办",
    });
  }
  return path;
}
