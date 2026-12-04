import { expect, test } from "@playwright/test";

const dealId = "10000000-0000-4000-8000-000000000001";

test("activity updates a paused evidence investigation without reloading the deal", async ({ page }) => {
  await page.route("**/api/v1/session", async route => {
    const response = await route.fetch();
    const session = await response.json();
    await route.fulfill({ response, json: {
      ...session, capabilities: [...session.capabilities, "evidence_investigation"],
    } });
  });
  let completed = false;
  await page.route(`**/api/v1/deals/${dealId}/investigations`, async route => {
    await route.fulfill({ json: { enabled: true, items: [{
      id: "1deec415-6f6b-4ffe-a949-c96b6b05c537",
      mode: "fixed",
      goal: "验收测试流量",
      status: completed ? "succeeded" : "waiting",
      question: completed ? null : "请补充该工况的实测报告。",
      outcome: completed ? "已收到并核验新证据。" : null,
      steps: [],
      revision: 1,
    }] } });
  });
  await page.goto(`/twins/${dealId}`);
  await page.getByRole("button", { name: "活动记录", exact: true }).click();
  await expect(page.getByRole("button", { name: "活动记录", exact: true })).toHaveAttribute("aria-pressed", "true");
  const panel = page.getByRole("region", { name: "证据核查", exact: true });
  await expect(panel.getByText("待补充", { exact: false })).toBeVisible();
  completed = true;
  await expect(panel.getByText("已完成", { exact: false })).toBeVisible({ timeout: 12_000 });
});
