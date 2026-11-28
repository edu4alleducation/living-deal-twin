"use client";

import { useEffect, useMemo, useState } from "react";
import { useSession } from "@/components/app-shell";
import { ApiError, getApiSource, invalidateApiRead, productApi } from "@/lib/product-api/client";
import type { Activity, DealDetail, DealListItem } from "@/lib/product-api/types";
import { activeHomeDeals, buildHomeAttention, buildHomeCalendar, buildHomeChange, buildHomeMarkets,
  homeZone, homeGreeting, selectHomeAttention, type HomeChange, type HomeCommercial, type HomeOverview, type HomeSchedule } from "./home-overview-data";
export type { HomeAttention, HomeChange, HomeDay, HomeDelivery, HomeOverview, HomeStep } from "./home-overview-data";

type Errors = Partial<Record<"deals" | "attention" | "schedule" | "changes" | "markets", string>>;
type State = {
  scope: string | null; loaded: boolean; now: Date | null; deals: DealListItem[]; schedule: HomeSchedule | null;
  details: Map<string, DealDetail>; commercial: Map<string, HomeCommercial>; changes: HomeChange[];
  attentionReady: boolean; marketsReady: boolean; changesReady: boolean; errors: Errors;
};
const initial: State = { scope: null, loaded: false, now: null, deals: [], schedule: null, details: new Map(), commercial: new Map(),
  changes: [], attentionReady: false, marketsReady: false, changesReady: false, errors: {} };

function homeDealFilters() {
  return { status: "active" as const, limit: 100, ...(getApiSource() === "backend" ? { include_home: "true" as const } : {}) };
}

// Bound detail reads while reusing the application's identity-scoped read cache.
async function readSome<T, R>(items: T[], read: (item: T) => Promise<R>, run: <V>(read: () => Promise<V>) => Promise<V>): Promise<PromiseSettledResult<R>[]> {
  const result: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      try { result[index] = { status: "fulfilled", value: await run(() => read(items[index])) }; }
      catch (reason) { result[index] = { status: "rejected", reason }; }
    }
  }));
  return result;
}

async function readDeals() {
  const items: DealListItem[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  let homeActivity: { dealId: string; activity: Activity }[] | undefined;
  do {
    const page = await productApi.listDeals({ ...homeDealFilters(), ...(cursor ? { cursor } : {}) });
    if (!cursor) homeActivity = page.homeActivity;
    items.push(...page.items);
    cursor = page.next_cursor ?? undefined;
    if (cursor && cursors.has(cursor)) throw new Error("Repeated cursor");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return { deals: activeHomeDeals(items), homeActivity };
}

export function useHomeOverview() {
  const { session } = useSession();
  const workspace = session?.workspace.id;
  const user = session?.user.id;
  const name = session?.user.display_name ?? "";
  const scope = workspace && user ? `${workspace}:${user}` : null;
  const [state, setState] = useState<State>(initial);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!workspace || !user) return;
    let current = true;
    const nextScope = `${workspace}:${user}`;
    async function read() {
      // Share one queue across panels; separate per-panel limits can otherwise
      // open fourteen concurrent database reads on a fresh homepage.
      let activeReads = 0;
      const waiting: Array<() => void> = [];
      async function run<T>(fetchRead: () => Promise<T>): Promise<T> {
        if (activeReads >= 2) await new Promise<void>(resolve => waiting.push(resolve));
        activeReads++;
        try {
          if (!current) throw new Error("Homepage read cancelled");
          try { return await fetchRead(); }
          catch (error) {
            if (!current || !(error instanceof Error) || !("status" in error)
              || ![0, 500, 502, 503, 504].includes(Number(error.status))) throw error;
            return await fetchRead();
          }
        } finally {
          activeReads--;
          waiting.shift()?.();
        }
      }
      const [dealsResult, scheduleResult] = await Promise.allSettled([readDeals(), productApi.getSchedule()]);
      if (!current) return;
      const errors: Errors = {};
      const deals = dealsResult.status === "fulfilled" ? dealsResult.value.deals : [];
      const homeActivity = dealsResult.status === "fulfilled" ? dealsResult.value.homeActivity : undefined;
      const dealIndex = new Map(deals.map(deal => [deal.id, deal]));
      const initialChanges = homeActivity?.flatMap(({ dealId, activity }) => {
        const deal = dealIndex.get(dealId);
        const change = deal && buildHomeChange(activity, deal);
        return change ? [change] : [];
      });
      const schedule = scheduleResult.status === "fulfilled" ? scheduleResult.value : null;
      if (dealsResult.status === "rejected") {
        errors.deals = "商机暂时无法读取";
        errors.changes = "商机变化暂时无法读取";
        errors.markets = "商机市场暂时无法读取";
      }
      if (scheduleResult.status === "rejected") errors.schedule = "排程暂时无法读取";
      const empty = deals.length === 0;
      const missingContexts = deals.filter(deal => !deal.home_context);
      setState({ ...initial, scope: nextScope, loaded: true, now: new Date(), deals, schedule, errors,
        details: new Map(), commercial: new Map(), changes: initialChanges ?? [], attentionReady: empty,
        marketsReady: missingContexts.length === 0, changesReady: empty || initialChanges !== undefined });
      if (empty) return;
      const attention = selectHomeAttention(deals, schedule).slice(0, 3);
      const attentionDetailsTask = (async () => {
        const missing = attention.filter(deal => !deal.home_context);
        if (!missing.length) return;
        const results = await readSome(missing, deal => productApi.getDeal(deal.id), run);
        if (!current) return;
        setState(previous => {
          const details = new Map(previous.details);
          results.forEach((result, index) => { if (result.status === "fulfilled") details.set(missing[index].id, result.value); });
          return { ...previous, details, errors: { ...previous.errors,
            ...(results.some(result => result.status === "rejected") ? { attention: "部分商机详情暂时无法读取" } : {}) } };
        });
      })();
      const commercialTask = (async () => {
        if (!attention.length) return;
        if (initialChanges !== undefined) {
          try {
            const summaries = await run(() => productApi.getHomeAttention(attention.map(deal => deal.id)));
            if (current) setState(previous => ({ ...previous, commercial: new Map(summaries.map(item => [item.deal_id, item])) }));
            return;
          } catch (error) {
            if (!current) return;
            // Older backends still support the individual delivery reads.
            if (!(error instanceof ApiError) || error.status !== 404) {
              setState(previous => ({ ...previous, errors: { ...previous.errors, attention: "商机流程暂时无法读取" } }));
              return;
            }
          }
        }
        const results = await readSome(attention, deal => productApi.getDelivery(deal.id), run);
        if (!current) return;
        const commercial = new Map(results.flatMap((result, index) => result.status === "fulfilled" ? [[attention[index].id, result.value] as const] : []));
        setState(previous => ({ ...previous, commercial, errors: { ...previous.errors,
          ...(results.some(result => result.status === "rejected") ? { attention: "部分商机流程暂时无法读取" } : {}) } }));
      })();
      const changesTask = (async () => {
        if (initialChanges !== undefined) return;
        // Explicitly scoped to the six most recently updated active Twins.
        const recent = deals.slice(0, 6);
        const results = await readSome(recent, async deal => {
          const page = await productApi.getActivity(deal.id);
          return page.items.flatMap(event => { const change = buildHomeChange(event, deal); return change ? [change] : []; });
        }, run);
        if (!current) return;
        const changes = results.flatMap(result => result.status === "fulfilled" ? result.value : [])
          .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt)).slice(0, 3);
        setState(previous => ({ ...previous, changes, changesReady: true, errors: { ...previous.errors,
          ...(results.some(result => result.status === "rejected") ? { changes: "部分商机变化暂时无法读取" } : {}) } }));
      })();
      const detailsTask = (async () => {
        if (!missingContexts.length) return;
        const results = await readSome(missingContexts, deal => productApi.getDeal(deal.id), run);
        if (!current) return;
        const details = new Map(results.flatMap((result, index) => result.status === "fulfilled" ? [[missingContexts[index].id, result.value] as const] : []));
        setState(previous => ({ ...previous, details, marketsReady: true, errors: { ...previous.errors,
          ...(results.some(result => result.status === "rejected") ? { markets: "部分商机市场暂时无法读取" } : {}) } }));
      })();
      await Promise.all([attentionDetailsTask, commercialTask]);
      if (current) setState(previous => ({ ...previous, attentionReady: true }));
      await Promise.all([detailsTask, changesTask]);
    }
    void read();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") setState(previous => ({ ...previous, now: new Date() })); }, 60_000);
    return () => { current = false; window.clearInterval(timer); };
  }, [workspace, user, attempt]);

  const overview = useMemo<HomeOverview | null>(() => {
    if (state.scope !== scope || !state.loaded || !state.now) return null;
    const calendar = buildHomeCalendar(state.now, state.schedule, state.details, state.deals);
    const markets = buildHomeMarkets(state.deals, state.details);
    const attention = selectHomeAttention(state.deals, state.schedule);
    const orders = new Map(state.schedule?.orders.map(order => [order.deal_id, order]) ?? []);
    return { ...calendar, ...markets, greeting: homeGreeting(state.now, name),
      dateLabel: new Intl.DateTimeFormat("zh-CN", { timeZone: homeZone, month: "long", day: "numeric", weekday: "long" }).format(state.now),
      activeCount: state.deals.length, attentionCount: attention.length, deliveryCount: calendar.deliveries.filter(event => event.kind === "acceptance").length,
      attention: attention.slice(0, 3).map(deal => buildHomeAttention(deal, state.details.get(deal.id), state.commercial.get(deal.id), orders.get(deal.id))),
      changes: state.changes, companyCount: new Set(state.deals.flatMap(deal => deal.home_context?.company_ids
        ?? state.details.get(deal.id)?.parties.filter(party => party.role !== "manufacturer").map(party => party.company_id) ?? [])).size };
  }, [state, scope, name]);

  function retry() {
    invalidateApiRead("listDeals", homeDealFilters());
    invalidateApiRead("getSchedule");
    for (const deal of state.deals) invalidateApiRead("getDeal", deal.id);
    for (const deal of selectHomeAttention(state.deals, state.schedule).slice(0, 3)) invalidateApiRead("getDelivery", deal.id);
    for (const deal of state.deals.slice(0, 6)) invalidateApiRead("getActivity", deal.id);
    setAttempt(value => value + 1);
  }
  const matching = state.scope === scope;
  return { overview, loading: !overview, attentionLoading: !matching || !state.attentionReady,
    marketsLoading: !matching || !state.marketsReady, changesLoading: !matching || !state.changesReady,
    errors: matching ? state.errors : {}, retry };
}
