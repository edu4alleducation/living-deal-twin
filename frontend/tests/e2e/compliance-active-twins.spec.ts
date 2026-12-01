import { expect, test } from "@playwright/test";
import { activeTwinsQuery, loadActiveTwins } from "../../src/app/compliance/active-twins";
import type { DealDetail, DealListItem } from "../../src/lib/product-api/types";

const twin = (id: string, destination_market: string | null, status = "active") =>
  ({ id, destination_market, status }) as DealListItem;

test("active Twin country counts span every page, normalize destinations and exclude archived Twins", async () => {
  const calls: unknown[] = [];
  const result = await loadActiveTwins({
    listDeals: async filters => {
      calls.push(filters);
      return filters?.cursor
        ? { items: [twin("one", "DE"), twin("two", "德国"), twin("old", "FR", "archived"), twin("unknown", null)], total: 3, next_cursor: null }
        : { items: [twin("one", " Germany ")], total: 3, next_cursor: "page-two" };
    },
    getDeal: async () => { throw new Error("Summary destinations must not require detail reads"); },
  });
  expect(calls).toEqual([activeTwinsQuery, { ...activeTwinsQuery, cursor: "page-two" }]);
  expect(result).toEqual({ total: 3, countries: [{ code: "DE", count: 2 }] });
});

test("older backend summaries use the saved Twin destination instead of company jurisdiction", async () => {
  const detailReads: string[] = [];
  const result = await loadActiveTwins({
    listDeals: async () => ({ items: [{ id: "legacy", status: "active" } as DealListItem, twin("known-empty", null)], total: 2, next_cursor: null }),
    getDeal: async id => {
      detailReads.push(id);
      return { opportunity: { market: "Singapore" } } as DealDetail;
    },
  });
  expect(detailReads).toEqual(["legacy"]);
  expect(result).toEqual({ total: 2, countries: [{ code: "SG", count: 1 }] });
});
