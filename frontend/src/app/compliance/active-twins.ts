import { productApi } from "@/lib/product-api/client";
import { markets } from "./markets";

export const activeTwinsQuery = { status: "active", include_list_state: "true", limit: 100 } as const;

export async function loadActiveTwins(api: Pick<typeof productApi, "listDeals" | "getDeal"> = productApi) {
  const countries = new Map<string, Set<string>>();
  const ids = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await api.listDeals({ ...activeTwinsQuery, ...(cursor ? { cursor } : {}) });
    const twins = await Promise.all(page.items.filter(twin => twin.status === "active").map(async twin => ({
      id: twin.id,
      // Older backends omit list-state fields; use the saved Twin's destination.
      country: twin.destination_market === undefined
        ? (await api.getDeal(twin.id)).opportunity?.market
        : twin.destination_market,
    })));
    for (const twin of twins) {
      ids.add(twin.id);
      const destination = twin.country?.trim().toLocaleLowerCase();
      const code = destination && markets.find(market =>
        [market.code, market.name, market.english, ...market.aliases]
          .some(alias => alias.toLocaleLowerCase() === destination))?.code;
      if (!code) continue;
      const countryIds = countries.get(code) ?? new Set<string>();
      countryIds.add(twin.id);
      countries.set(code, countryIds);
    }
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  return { total: ids.size, countries: [...countries].map(([code, twins]) => ({ code, count: twins.size })) };
}
