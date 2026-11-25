import { productApi } from '@/lib/product-api/client';
import type { CompanySummary, DealListItem, Page } from '@/lib/product-api/types';

export type CompanyRelationship = { company: CompanySummary; deals: DealListItem[] };
export type MarketRelationship = { code: string; companies: CompanyRelationship[]; activeDeals: number };

async function allPages<T>(read: (cursor?: string) => Promise<Page<T>>) {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    items.push(...page.items);
    cursor = page.next_cursor ?? undefined;
    if (cursor && seen.has(cursor)) throw new Error('公司关联资料未能完整读取。');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return items;
}

export async function loadRelationships(): Promise<MarketRelationship[]> {
  const companies = await allPages(cursor => productApi.listCompanies({ cursor, limit: 100 }));
  const relationships: CompanyRelationship[] = [];
  // Bound parallel reads: existing deal queries provide exact company relationships.
  for (let index = 0; index < companies.length; index += 4) {
    const batch = await Promise.all(companies.slice(index, index + 4).map(async company => ({
      company,
      deals: await allPages(cursor => productApi.listDeals({ company_id: company.id, status: 'active', cursor, limit: 100 })),
    })));
    relationships.push(...batch);
  }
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
