"use client";

import { useEffect, useState } from "react";
import { useSession } from "@/components/app-shell";
import { ApiError, getApiSource, invalidateApiRead, productApi } from "@/lib/product-api/client";
import type { DealDetail, DealListItem } from "@/lib/product-api/types";
import { buildHomeAttention, buildHomeCalendar, selectHomeAttention,
  type HomeAttention, type HomeCommercial, type HomeDelivery, type HomeSchedule } from "./home-overview-data";

type TaskErrors = Partial<Record<"deals" | "attention" | "schedule", string>>;
type Tasks = { scope: string; attention: HomeAttention[]; deliveries: HomeDelivery[]; errors: TaskErrors; activeIds: string[]; dealSearchTerms: Map<string, string> };
const filters = () => ({
  status: "active" as const,
  limit: 100,
  ...(getApiSource() === "backend" ? { include_home: "true" as const } : {}),
});

async function readDeals() {
  const items: DealListItem[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await productApi.listDeals({ ...filters(), ...(cursor ? { cursor } : {}) });
    items.push(...page.items);
    cursor = page.next_cursor ?? undefined;
    if (cursor && cursors.has(cursor)) throw new Error("Repeated cursor");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return items;
}

async function withRetry<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof ApiError) || ![0, 500, 502, 503, 504].includes(error.status)) throw error;
    return read();
  }
}

async function readAttention(deals: DealListItem[], schedule: HomeSchedule | null, active: () => boolean) {
  const candidates = selectHomeAttention(deals, schedule);
  const orders = new Map(schedule?.orders.map(order => [order.deal_id, order]));
  const details = new Map<string, DealDetail>();
  const checks = new Map<string, HomeCommercial>();
  let failed = false;
  for (let start = 0; start < candidates.length && active(); start += 3) {
    const batch = candidates.slice(start, start + 3);
    if (getApiSource() === "backend") {
      try {
        for (const check of await withRetry(() => productApi.getHomeAttention(batch.map(deal => deal.id)))) {
          checks.set(check.deal_id, check);
        }
      } catch {
        failed = true;
      }
    } else {
      for (const deal of batch) {
        if (!active()) break;
        const [detail, check] = await Promise.allSettled([
          deal.home_context ? Promise.resolve(undefined) : withRetry(() => productApi.getDeal(deal.id)),
          withRetry(() => productApi.getDelivery(deal.id)),
        ]);
        if (detail.status === "fulfilled" && detail.value) details.set(deal.id, detail.value);
        if (check.status === "fulfilled") checks.set(deal.id, check.value);
        if (detail.status === "rejected" || check.status === "rejected") failed = true;
      }
    }
  }
  return { failed, items: candidates.map(deal => buildHomeAttention(deal, details.get(deal.id), checks.get(deal.id), orders.get(deal.id))) };
}

export function useHomeTasks(refreshVersion: number) {
  const { session } = useSession();
  const scope = session ? `${session.workspace.id}:${session.user.id}` : null;
  const [state, setState] = useState<Tasks | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!scope) return;
    let current = true;
    async function read() {
      const [dealResult, scheduleResult] = await Promise.allSettled([
        withRetry(readDeals), withRetry(() => productApi.getSchedule()),
      ]);
      if (!current || !scope) return;
      const errors: TaskErrors = {};
      const deals = dealResult.status === "fulfilled" ? dealResult.value : [];
      const schedule = scheduleResult.status === "fulfilled" ? scheduleResult.value : null;
      if (dealResult.status === "rejected") errors.deals = "商机暂时无法读取";
      if (scheduleResult.status === "rejected") errors.schedule = "排程暂时无法读取";
      const { failed, items } = await readAttention(deals, schedule, () => current);
      if (!current) return;
      if (failed) errors.attention = "部分商机流程暂时无法读取";
      setState({
        scope, errors, attention: items, activeIds: deals.map(deal => deal.id),
        dealSearchTerms: new Map(deals.map(deal => [
          deal.id, [deal.counterparty_name, deal.home_context?.buyer_name, deal.home_context?.model].filter(Boolean).join(" "),
        ])),
        deliveries: buildHomeCalendar(new Date(), schedule, new Map(), deals).deliveries,
      });
    }
    void read();
    return () => { current = false; };
  }, [scope, attempt, refreshVersion]);

  const tasks = state?.scope === scope ? state : null;
  function retry() {
    invalidateApiRead("listDeals", filters());
    invalidateApiRead("getSchedule");
    tasks?.activeIds.forEach(id => {
      invalidateApiRead("getDeal", id);
      invalidateApiRead("getDelivery", id);
    });
    setAttempt(value => value + 1);
  }
  return { tasks, retry };
}
