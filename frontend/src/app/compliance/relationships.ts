import { productApi } from '@/lib/product-api/client';
import type { CompanySummary, DealListItem } from '@/lib/product-api/types';

export type CompanyRelationship = { company: CompanySummary; deals: Array<Pick<DealListItem, "id" | "title">>; unavailable?: boolean };
export type MarketRelationship = { code: string; companies: CompanyRelationship[]; activeDeals: number };

export async function loadRelationships(api: Pick<typeof productApi, "getCompanyRelationships"> = productApi): Promise<MarketRelationship[]> {
  const { items: relationships } = await api.getCompanyRelationships();
  const grouped = new Map<string, MarketRelationship>();
  for (const relationship of relationships) {
    const code = relationship.company.jurisdiction?.trim().toUpperCase() || 'unknown';
    const group = grouped.get(code) ?? { code, companies: [], activeDeals: 0 };
    group.companies.push(relationship);
    group.activeDeals += relationship.deals.length;
    grouped.set(code, group);
  }
  return [...grouped.values()];
}
