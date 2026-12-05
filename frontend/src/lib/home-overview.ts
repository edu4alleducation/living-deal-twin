"use client";

import { useEffect, useState } from "react";
import { useSession } from "@/components/app-shell";
import { ApiError, getApiSource, invalidateApiRead, productApi } from "@/lib/product-api/client";
import type { DealListItem } from "@/lib/product-api/types";
import { buildHomeAttention, buildHomeDeliveries,
  type HomeAttention, type HomeDelivery, type HomeSchedule } from "./home-overview-data";

type TaskErrors = Partial<Record<"deals" | "schedule", string>>;
type Tasks = { scope: string; attention: HomeAttention[]; deliveries: HomeDelivery[]; errors: TaskErrors; activeIds: string[]; dealSearchTerms: Map<string, string> };
const filters = () => ({
  status: "active" as const,
  limit: 100,
  include_list_state: "true" as const,
  ...(getApiSource() === "backend" ? { include_home: "true" as const, include_home_activity: "false" as const } : {}),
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
      const orders = new Map<string, HomeSchedule["orders"]>();
      for (const order of schedule?.orders ?? []) {
        const batch = orders.get(order.deal_id) ?? [];
        batch.push(order);
        orders.set(order.deal_id, batch);
      }
      const now = Date.now();
      const attention = deals.map(deal => buildHomeAttention(deal, orders.get(deal.id) ?? [], schedule !== null, now));
      setState({
        scope, errors, attention, activeIds: deals.map(deal => deal.id),
        dealSearchTerms: new Map(deals.map(deal => [
          deal.id, [deal.counterparty_name, deal.home_context?.buyer_name, deal.home_context?.model].filter(Boolean).join(" "),
        ])),
        deliveries: buildHomeDeliveries(schedule, new Map(), deals),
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
