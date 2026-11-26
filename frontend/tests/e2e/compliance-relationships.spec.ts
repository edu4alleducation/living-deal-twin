import { expect, test } from "@playwright/test";
import { loadRelationships } from "../../src/app/compliance/relationships";
import type { CompanySummary } from "../../src/lib/product-api/types";

function company(id: string, jurisdiction: string | null): CompanySummary {
  return { id, jurisdiction, legal_name: "Same buyer name", description: null, knowledge_revision: 1 };
}

test("one aggregate read groups exact company relationships without merging duplicate names", async () => {
  let reads = 0;
  const result = await loadRelationships({ getCompanyRelationships: async () => {
    reads++;
    return { items: [
      { company: company("one", "DE"), deals: [{ id: "deal-one", title: "Deal one" }] },
      { company: company("two", "DE"), deals: [] },
      { company: company("three", null), deals: [{ id: "deal-three", title: "Deal three" }] },
    ] };
  } });
  expect(reads).toBe(1);
  const germany = result.find(group => group.code === "DE")!;
  expect(germany.activeDeals).toBe(1);
  expect(germany.companies.map(row => row.company.id)).toEqual(["one", "two"]);
  expect(germany.companies[1].deals).toEqual([]);
  expect(result.find(group => group.code === "unknown")?.activeDeals).toBe(1);
});

test("aggregate failures surface for retry instead of reporting missing relationships", async () => {
  await expect(loadRelationships({ getCompanyRelationships: async () => { throw new Error("temporary failure"); } })).rejects.toThrow("temporary failure");
});
