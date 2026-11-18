import { expect, test } from "@playwright/test";

const seedDealId = "10000000-0000-4000-8000-000000000001";

type SeedDeal = {
  id: string;
  title: string;
  revision: number;
  recommendation: {
    state: "investigate" | "clarify_and_prepare" | "ready_for_next_step" | "deprioritise";
    summary: string;
  };
  parties: Array<{ company_name: string }>;
  provenance: Array<{ provenance: string; source_system: string }>;
};

const recommendationLabels: Record<SeedDeal["recommendation"]["state"], string> = {
  investigate: "继续调查",
  clarify_and_prepare: "澄清后准备",
  ready_for_next_step: "可以进入下一步",
  deprioritise: "暂缓推进",
};

test("renders the seeded deal returned by the live API", async ({ page, request }) => {
  const apiBaseUrl = process.env.API_BASE_URL ?? "http://127.0.0.1:8000";
  const apiResponse = await request.get(`${apiBaseUrl}/api/v1/deals/${seedDealId}`, {
    headers: { Accept: "application/json", "X-Demo-User": "demo" },
  });

  expect(apiResponse.status()).toBe(200);
  const deal = (await apiResponse.json()) as SeedDeal;
  expect(deal.id).toBe(seedDealId);

  await page.goto("/");

  await expect(page.getByTestId("deal-id")).toHaveText(deal.id);
  await expect(page.getByRole("heading", { name: deal.title, exact: true })).toBeVisible();
  await expect(page.getByText(`案例修订 ${deal.revision}`, { exact: true })).toBeVisible();
  await expect(page.getByText(deal.recommendation.summary, { exact: true })).toBeVisible();
  await expect(page.getByText(recommendationLabels[deal.recommendation.state], { exact: true })).toBeVisible();

  const provenanceLabel = deal.provenance.map((item) => `${item.provenance} · ${item.source_system}`).join(" / ");
  const provenanceLabels = page.getByText(provenanceLabel, { exact: true });
  await expect(provenanceLabels).toHaveCount(2);
  await expect(provenanceLabels.first()).toBeVisible();

  for (const party of deal.parties) {
    await expect(page.locator("dd").filter({ hasText: party.company_name }).first()).toBeVisible();
  }

  await expect(page.getByText("本地 FastAPI · 合成演示")).toBeVisible();
  await expect(page.getByText("已返回的安全状态")).toBeVisible();
});
