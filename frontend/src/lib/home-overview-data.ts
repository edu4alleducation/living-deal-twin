import { markets } from "@/app/compliance/markets";
import { activityDisplayTitle, displayBusinessText, getListNextStep } from "@/lib/deal-presentation";
import { regionLabel } from "@/lib/display-format";
import type { components } from "@/lib/generated/api";
import type { Activity, DealDetail, DealListItem } from "@/lib/product-api/types";

type Schemas = components["schemas"];
export type HomeSchedule = Schemas["SharedSchedule"];
export type HomeCommercial = Schemas["DeliveryCase"] | Schemas["HomeAttentionState"];
type Order = Schemas["ScheduledOrder"];
export type HomeStep = "complete" | "current" | "pending" | "unknown";
export type HomeAttention = { id: string; title: string; company: string; model: string; action: string; label: string; steps: HomeStep[] };
export type HomeDay = { key: string; weekday: string; day: string; dateLabel: string; today: boolean; hasDelivery: boolean };
export type HomeDelivery = { id: string; title: string; model: string; dateLabel: string; dateKey: string; status: string;
  kind: "acceptance" | "freight"; timeLabel: string; sortAt: string };
export type HomeChange = { id: string; title: string; summary: string; subtitle: string; dealTitle: string; occurredAt: string;
  timeLabel: string; actor: string; actorLabel: string; details: Array<{ label: string; value: string }> };
export type HomeMarket = { code: string; label: string; count: number; percent: number };
export type HomeOverview = { greeting: string; dateLabel: string; weekLabel: string; activeCount: number;
  attentionCount: number; deliveryCount: number; attention: HomeAttention[]; days: HomeDay[]; deliveries: HomeDelivery[];
  changes: HomeChange[]; marketCount: number; companyCount: number; marketDistribution: HomeMarket[]; unknownMarketCount: number };

export const homeZone = "Asia/Shanghai";
export function homeGreeting(now: Date, name: string) {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: homeZone, hour: "2-digit", hourCycle: "h23" }).format(now));
  const greeting = hour >= 5 && hour < 12 ? "早上好" : hour >= 12 && hour < 18 ? "下午好" : "晚上好";
  return name.trim() ? `${greeting}，${name.trim()}` : greeting;
}

const keyFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: homeZone, year: "numeric", month: "2-digit", day: "2-digit" });
const dateFormat = new Intl.DateTimeFormat("zh-CN", { timeZone: homeZone, month: "long", day: "numeric" });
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

function finished(deal: DealListItem) {
  return deal.commercial_stage === "lost" || ("delivery_completed" in deal && Boolean(deal.delivery_completed));
}

function needsReplan(order?: Order) {
  return Boolean(order?.infeasible_slot || order?.assignment?.mode === "remote_declined"
    || (order?.record.disruption && !order.assignment));
}

export function selectHomeAttention(deals: DealListItem[], schedule: HomeSchedule | null) {
  const orders = new Map(schedule?.orders.map(order => [order.deal_id, order]) ?? []);
  const priority = (deal: DealListItem) => needsReplan(orders.get(deal.id)) ? 0
    : orders.get(deal.id)?.assignment?.mode === "remote_pending" ? 1
    : deal.active_jobs.some(job => job.status === "needs_review") ? 2 : 3;
  return activeHomeDeals(deals).filter(deal => !finished(deal) && (Boolean(deal.next_action)
    || deal.recommendation_state === "clarify_and_prepare" || priority(deal) < 3))
    .sort((a, b) => priority(a) - priority(b) || Date.parse(b.updated_at) - Date.parse(a.updated_at));
}

export function homeModel(detail?: DealDetail) {
  const models = [...new Set(detail?.purchase_schedule?.map(item => item.model.trim()).filter(Boolean) ?? [])];
  return models.length ? models.join(" / ") : detail?.product?.sku ?? "";
}

function buyer(deal: Pick<DealListItem, "title" | "counterparty_name">, detail?: DealDetail) {
  return detail?.parties.find(party => party.role === "buyer")?.company_name || deal.counterparty_name || deal.title;
}

export function homeSteps(commercial?: HomeCommercial, order?: Order): HomeStep[] {
  if (!commercial) return ["complete", "unknown", "unknown", "unknown"];
  const ordered = "record" in commercial ? Boolean(commercial.record.order) : commercial.has_order;
  const quoted = "record" in commercial ? Boolean(commercial.record.quote) : commercial.has_quote;
  const ready = "record" in commercial ? !commercial.screening_hold && commercial.blockers.length === 0 : commercial.ready;
  const verification: HomeStep = ready && (quoted || commercial.phase === "review") ? "complete" : "current";
  const quote: HomeStep = ordered ? "complete" : verification === "complete" ? "current" : "pending";
  const completed = order && "completion" in order.record && Boolean(order.record.completion);
  return ["complete", verification, quote, completed ? "complete" : ordered ? "current" : "pending"];
}

export function buildHomeAttention(deal: DealListItem, detail: DealDetail | undefined,
  commercial: HomeCommercial | undefined, order: Order | undefined): HomeAttention {
  const sourceAction = detail?.actions.find(action => action.id === deal.next_action?.id);
  const finding = detail?.findings.find(item => item.id === sourceAction?.finding_id && item.is_current);
  const disruption = order?.record.disruption;
  const replan = needsReplan(order);
  const explanation = replan ? shown(disruption?.buyer_video_declined?.text) || shown(disruption?.reported.text)
    : shown(deal.home_context?.action_explanation ?? finding?.explanation);
  const label = replan ? "待重排" : order?.assignment?.mode === "remote_pending" ? "待确认"
    : deal.active_jobs.some(job => job.status === "needs_review") ? "待复核"
    : commercial?.phase === "awaiting_buyer" ? "待买方确认"
    : commercial && ("record" in commercial ? commercial.record.order : commercial.has_order) ? "待处理" : "待核验";
  return { id: deal.id, title: deal.title, company: deal.home_context?.buyer_name || buyer(deal, detail),
    model: deal.home_context?.model ?? homeModel(detail), label,
    action: explanation || getListNextStep(deal), steps: homeSteps(commercial, order) };
}

export function buildHomeCalendar(now: Date, schedule: HomeSchedule | null, details: Map<string, DealDetail>, deals: DealListItem[] = []) {
  const start = new Date(`${homeDayKey(now)}T00:00:00+08:00`);
  const days: HomeDay[] = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(start.getTime() + index * 86_400_000);
    return { key: homeDayKey(date), weekday: new Intl.DateTimeFormat("zh-CN", { timeZone: homeZone, weekday: "short" }).format(date).replace("星期", "周"),
      day: String(Number(homeDayKey(date).slice(-2))), dateLabel: compactDate.format(date).split("/").reverse().join("/"),
      today: index === 0, hasDelivery: false };
  });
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
      if (key < days[0].key || key > days[6].key) return;
      deliveries.push({ id: `${order.deal_id}:${kind}`, kind, title, model: context?.model ?? homeModel(detail), dateKey: key,
        dateLabel: dateFormat.format(new Date(at)), timeLabel: `${timeFormat.format(new Date(at))}${end && validDate(end) ? `—${timeFormat.format(new Date(end))}` : ""}`,
        sortAt: at, status });
    };
    if (slot) {
      const video = order.assignment?.mode === "remote" || order.assignment?.mode === "remote_pending";
      add("acceptance", slot.start, `${company} · ${video ? "视频验收" : "现场验收"}`,
        replan ? "待重排" : order.assignment?.mode === "remote_pending" ? "待确认" : "已排程", slot.end);
    }
    const freight = order.assignment?.freight;
    if (freight) add("freight", freight.departure, freight.label || `${company} · 发运计划`, replan ? "待重排" : "计划发运");
  }
  deliveries.sort((a, b) => Date.parse(a.sortAt) - Date.parse(b.sortAt));
  for (const day of days) day.hasDelivery = deliveries.some(event => event.dateKey === day.key);
  return { days, deliveries, weekLabel: `${dateFormat.format(start)} — ${dateFormat.format(new Date(start.getTime() + 6 * 86_400_000))}` };
}

export function buildHomeMarkets(deals: DealListItem[], details: Map<string, DealDetail>) {
  const active = activeHomeDeals(deals);
  const counts = new Map<string, { code: string; label: string; count: number }>();
  for (const deal of active) {
    const value = (deal.home_context?.market ?? details.get(deal.id)?.opportunity?.market)?.trim() ?? "";
    const known = markets.find(market => [market.code, market.name, market.english, ...market.aliases].some(alias => alias.toLocaleLowerCase() === value.toLocaleLowerCase()));
    const region = known ? { code: known.code, label: known.name } : recognizedRegion(value);
    const code = region?.code ?? "unknown";
    const label = region?.label ?? "未知市场";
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

let regionIndex: Map<string, { code: string; label: string }> | undefined;
function recognizedRegion(value: string) {
  if (!value || /^(synthetic|unknown|未知|未提供|未确认)$/i.test(value)) return null;
  if (!regionIndex) {
    regionIndex = new Map();
    const english = new Intl.DisplayNames(["en"], { type: "region" });
    const chinese = new Intl.DisplayNames(["zh-CN"], { type: "region" });
    for (let first = 65; first <= 90; first++) for (let second = 65; second <= 90; second++) {
      const code = String.fromCharCode(first, second);
      const name = english.of(code);
      const label = chinese.of(code);
      if (!name || !label || name === code || code === "ZZ") continue;
      const region = { code, label: regionLabel(code) || label };
      for (const alias of [code, name, label]) regionIndex.set(alias.toLocaleLowerCase(), region);
    }
  }
  return regionIndex.get(value.toLocaleLowerCase()) ?? null;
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
    dealTitle: deal.title, occurredAt: event.occurred_at, timeLabel: activityTime.format(new Date(event.occurred_at)), actor, actorLabel, details };
}
