import { markets } from "@/app/compliance/markets";
import { activityDisplayTitle, displayActionText, displayBusinessText, getListNextStep, workflowStageLabels } from "@/lib/deal-presentation";
import { regionCode, regionLabel } from "@/lib/display-format";
import type { components } from "@/lib/generated/api";
import type { Activity, DealDetail, DealListItem } from "@/lib/product-api/types";

type Schemas = components["schemas"];
export type HomeSchedule = Schemas["SharedSchedule"];
type Order = Schemas["ScheduledOrder"];
export type HomeAttention = { id: string; title: string; action: string; label: string; closed: boolean; waiting: boolean; delivery: boolean };
export type HomeDay = { key: string; weekday: string; day: string; dateLabel: string; today: boolean; hasDelivery: boolean };
export type HomeDelivery = { id: string; dealId: string; dealTitle: string; buyer: string; title: string; model: string; dateKey: string; status: string;
  kind: "acceptance" | "freight"; timeLabel: string; sortAt: string };
export type HomeChange = { id: string; title: string; summary: string; subtitle: string; dealTitle: string; occurredAt: string;
  timeLabel: string; compactTimeLabel: string; actor: string; actorLabel: string; details: Array<{ label: string; value: string }> };
export type HomeMarket = { code: string; label: string; count: number; percent: number };
export type HomeOverview = { activeCount: number; attention: HomeAttention[]; days: HomeDay[]; deliveries: HomeDelivery[];
  changes: HomeChange[]; marketCount: number; marketDistribution: HomeMarket[]; unknownMarketCount: number };

export const homeZone = "Asia/Shanghai";
const keyFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: homeZone, year: "numeric", month: "2-digit", day: "2-digit" });
const compactDate = new Intl.DateTimeFormat("en-GB", { timeZone: homeZone, month: "2-digit", day: "2-digit" });
const timeFormat = new Intl.DateTimeFormat("en-GB", { timeZone: homeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const activityTime = new Intl.DateTimeFormat("zh-CN", { timeZone: homeZone, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
export const homeDayKey = (value: Date | string) => keyFormat.format(new Date(value));
const validDate = (value: string) => Number.isFinite(Date.parse(value));
const shown = (value: string | null | undefined) => displayBusinessText(value) ?? "";

export function activeHomeDeals(items: DealListItem[]) {
  return [...new Map(items.filter(item => item.status === "active").map(item => [item.id, item])).values()]
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
}

function needsReplan(order: Order) {
  return Boolean(order.infeasible_slot || order.assignment?.mode === "remote_declined"
    || Object.keys(order.record.disruption?.qa_blocked ?? {}).length);
}

type DeliveryTask = { waiting: boolean; action: string; received?: boolean };

function deliveryTask(order: Order, now: number): DeliveryTask {
  const { assignment, record } = order;
  const actual = record.actual;
  if (actual?.arrival?.outcome === "received") return { waiting: false, action: "核对并完成交付", received: true };
  if (needsReplan(order) || actual?.inspection?.outcome === "failed"
    || actual?.dispatch?.outcome === "failed" || actual?.arrival?.outcome === "issue") {
    return { waiting: false, action: "处理交付异常" };
  }
  const hasNewProposal = (["inspection", "dispatch", "arrival"] as const).some(stage => {
    const latest = actual?.[stage];
    const recorded = record.actual_history?.[stage] ?? (latest ? [latest] : []);
    return record.actual_proposals?.[stage]?.some(proposal => !recorded.some(event =>
      Date.parse(event.actual_at ?? "") === Date.parse(proposal.actual_at ?? "")
      && event.outcome === proposal.outcome && event.document_id === proposal.document_id));
  });
  if (hasNewProposal) {
    return { waiting: false, action: "复核交付进展" };
  }
  if (assignment?.mode === "remote_pending") return { waiting: true, action: "等待买方确认视频验收" };
  if (!assignment) return { waiting: false, action: record.inputs ? "确认验收与发运安排" : "填写交付条件" };
  if (assignment.lateness_seconds > 0) return { waiting: false, action: "处理交期风险" };
  const next = actual?.dispatch?.outcome === "dispatched"
    ? { at: assignment.freight.arrival, name: "到货" }
    : actual?.inspection?.outcome === "passed"
      ? { at: assignment.freight.departure, name: "发运" }
      : { at: assignment.test_end, name: "验收" };
  return Date.parse(next.at) <= now
    ? { waiting: false, action: `记录${next.name}结果` }
    : { waiting: true, action: `等待${next.name}` };
}

function dealDeliveryTask(orders: Order[], scheduleAvailable: boolean, now: number): DeliveryTask {
  if (!orders.length) return scheduleAvailable
    ? { waiting: false, action: "填写交付条件" }
    : { waiting: true, action: "" };
  const tasks = orders.map(order => ({ order, task: deliveryTask(order, now) }));
  if (tasks.every(({ task }) => task.received)) return { waiting: false, action: "核对并完成交付" };
  const next = tasks.find(({ task }) => !task.waiting && !task.received)
    ?? tasks.find(({ task }) => task.waiting);
  if (!next) return { waiting: false, action: "核对并完成交付" };
  return {
    waiting: next.task.waiting,
    action: next.order.release_number ? `第 ${next.order.release_number} 批 · ${next.task.action}` : next.task.action,
  };
}

export function homeModel(detail?: DealDetail) {
  const models = [...new Set(detail?.purchase_schedule?.map(item => item.model.trim()).filter(Boolean) ?? [])];
  return models.length ? models.join(" / ") : detail?.product?.sku ?? "";
}

function buyer(deal: Pick<DealListItem, "title" | "counterparty_name">, detail?: DealDetail) {
  return detail?.parties.find(party => party.role === "buyer")?.company_name || deal.counterparty_name || deal.title;
}

export function buildHomeAttention(deal: DealListItem, orders: Order[], scheduleAvailable: boolean, now: number): HomeAttention {
  const stage = deal.list_stage ?? (deal.delivery_completed ? "delivered" : deal.commercial_stage === "lost" ? "closed"
    : deal.commercial_stage === "won" ? "fulfillment" : "verification");
  const closed = stage === "closed" || stage === "delivered";
  const label = stage === "closed" ? "已结束"
    : stage === "delivered" ? workflowStageLabels.fulfillment
    : stage === "quote_approval" && deal.home_context?.quotation_started === false ? workflowStageLabels.verification
    : workflowStageLabels[stage];
  const evidenceNeedsReview = deal.attention_context === "evidence" && deal.needs_attention
    || deal.active_jobs.some(job => job.status === "needs_review");
  const evaluating = deal.active_jobs.some(job => job.status === "queued" || job.status === "running");
  const explanation = displayActionText(deal.home_context?.action_explanation);
  const task = closed ? { waiting: false, action: "" }
    : evidenceNeedsReview ? { waiting: false, action: stage === "buyer_confirmation" ? "复核买方确认资料" : "复核新上传的资料" }
    : stage === "fulfillment" ? dealDeliveryTask(orders, scheduleAvailable, now)
    : stage === "buyer_confirmation" ? { waiting: true, action: "等待买方确认报价" }
    : stage === "quote_approval" ? { waiting: false, action: label === workflowStageLabels.verification ? "确认核验结果" : "准备或核对我方报价" }
    : deal.needs_attention || Boolean(deal.next_action) ? { waiting: false, action: explanation || getListNextStep(deal) }
    : { waiting: true, action: evaluating ? "正在更新评估" : "等待核验更新" };
  return { id: deal.id, title: deal.title, label, closed, delivery: stage === "fulfillment", ...task };
}

export function buildHomeCalendar(now: Date, schedule: HomeSchedule | null, details: Map<string, DealDetail>, deals: DealListItem[] = []) {
  const start = new Date(`${homeDayKey(now)}T00:00:00+08:00`);
  const days: HomeDay[] = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(start.getTime() + index * 86_400_000);
    return { key: homeDayKey(date), weekday: new Intl.DateTimeFormat("zh-CN", { timeZone: homeZone, weekday: "short" }).format(date).replace("星期", "周"),
      day: String(Number(homeDayKey(date).slice(-2))), dateLabel: compactDate.format(date).split("/").reverse().join("/"),
      today: index === 0, hasDelivery: false };
  });
  const deliveries = buildHomeDeliveries(schedule, details, deals)
    .filter(event => event.dateKey >= days[0].key && event.dateKey <= days[6].key);
  for (const day of days) day.hasDelivery = deliveries.some(event => event.dateKey === day.key);
  return { days, deliveries };
}

export function buildHomeDeliveries(schedule: HomeSchedule | null, details: Map<string, DealDetail>, deals: DealListItem[]) {
  const deliveries: HomeDelivery[] = [];
  const contexts = new Map(deals.map(deal => [deal.id, deal.home_context]));
  for (const order of schedule?.orders ?? []) {
    if (order.record.rejected || ("completion" in order.record && order.record.completion)) continue;
    const detail = details.get(order.deal_id);
    const context = contexts.get(order.deal_id);
    const company = context?.buyer_name || buyer({ title: order.title, counterparty_name: null }, detail);
    const slot = order.assignment?.slot ?? order.infeasible_slot;
    const replan = needsReplan(order);
    const add = (kind: HomeDelivery["kind"], at: string, title: string, status: string, end?: string) => {
      if (!validDate(at)) return;
      const key = homeDayKey(at);
      const release = order.release_number;
      deliveries.push({ id: `${order.deal_id}:${release ? `${release}:` : ""}${kind}`, dealId: order.deal_id, dealTitle: order.title, buyer: company,
        kind, title: release ? `第 ${release} 批 · ${title}` : title, model: context?.model ?? homeModel(detail), dateKey: key, timeLabel: `${timeFormat.format(new Date(at))}${end && validDate(end) ? `—${timeFormat.format(new Date(end))}` : ""}`,
        sortAt: at, status });
    };
    if (slot) {
      const video = order.assignment?.mode === "remote" || order.assignment?.mode === "remote_pending";
      add("acceptance", slot.start, video ? "视频验收" : "现场验收",
        replan ? "待重排" : order.assignment?.mode === "remote_pending" ? "待确认" : "已排程", slot.end);
    }
    const freight = order.assignment?.freight;
    if (freight) add("freight", freight.departure, freight.label || "发运计划", replan ? "待重排" : "计划发运");
  }
  deliveries.sort((a, b) => Date.parse(a.sortAt) - Date.parse(b.sortAt));
  return deliveries;
}

export function buildHomeMarkets(deals: DealListItem[], details: Map<string, DealDetail>) {
  const active = activeHomeDeals(deals);
  const counts = new Map<string, { code: string; label: string; count: number }>();
  for (const deal of active) {
    const value = (deal.home_context?.market ?? details.get(deal.id)?.opportunity?.market)?.trim() ?? "";
    const known = markets.find(market => [market.code, market.name, market.english, ...market.aliases].some(alias => alias.toLocaleLowerCase() === value.toLocaleLowerCase()));
    const region = known?.code ?? regionCode(value);
    const code = region ?? "unknown";
    const label = region ? regionLabel(region) : "未知市场";
    const entry = counts.get(code) ?? { code, label, count: 0 };
    entry.count++;
    counts.set(code, entry);
  }
  const known = [...counts.values()].filter(item => item.code !== "unknown").sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "zh-CN"));
  const displayed = known.slice(0, 5);
  const others = known.slice(5).reduce((sum, item) => sum + item.count, 0);
  if (others) displayed.push({ code: "other", label: "其他市场", count: others });
  const unknown = counts.get("unknown");
  if (unknown) displayed.push(unknown);
  return { marketDistribution: displayed.map(item => ({ ...item, percent: active.length ? Math.round(item.count / active.length * 1000) / 10 : 0 })),
    marketCount: known.length, unknownMarketCount: unknown?.count ?? 0 };
}

export function buildHomeChange(event: Activity, deal: DealListItem): HomeChange | null {
  if (!validDate(event.occurred_at)) return null;
  const summary = shown(event.summary) || activityDisplayTitle(event);
  const purchase = event.kind === "enquiry.purchase_schedule";
  const sourceItems = event.payload?.items;
  const items = Array.isArray(sourceItems) ? sourceItems.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object") : [];
  const company = deal.counterparty_name || deal.title;
  const actor = event.actor_display_name || (event.actor_kind === "human" ? "团队成员" : event.actor_kind === "agent" ? "智能助手" : "系统");
  const actorLabel = event.actor_display_name || (event.actor_kind === "human" ? "团队记录" : event.actor_kind === "agent" ? "助手记录" : "系统记录");
  const details: HomeChange["details"] = [];
  const labels: Record<string, string> = { reason: "原因", explanation: "说明", previous_value: "此前", new_value: "更新为", title: "事项", source_name: "来源", filename: "文件", message: "详情" };
  for (const [key, label] of Object.entries(labels)) {
    const value = event.payload?.[key];
    if (typeof value === "string" && value.trim() && value !== summary) details.push({ label, value });
  }
  if (purchase) for (const [index, item] of items.entries()) {
    const parts = [typeof item.model === "string" ? item.model : "", typeof item.quantity === "number" ? `${item.quantity} ${typeof item.unit === "string" ? item.unit : ""}` : "", typeof item.description === "string" ? item.description : ""].filter(Boolean);
    if (parts.length) details.push({ label: `采购明细 ${index + 1}`, value: parts.join(" · ") });
  }
  return { id: `${deal.id}:${event.id}`, title: purchase ? "记录采购明细" : summary.length > 24 ? activityDisplayTitle({ ...event, summary: "" }) : activityDisplayTitle(event), summary,
    subtitle: purchase && items.length ? `${deal.title} · ${items.length} 项采购明细` : deal.title || company,
    dealTitle: deal.title, occurredAt: event.occurred_at, timeLabel: activityTime.format(new Date(event.occurred_at)),
    compactTimeLabel: `${homeDayKey(event.occurred_at).slice(5).replace("-", "/")} ${timeFormat.format(new Date(event.occurred_at))}`,
    actor, actorLabel, details };
}
