import { expect, test } from "@playwright/test";

test("a delivery case opens on the stable assessment overview", async ({ page }) => {
  await page.goto("/twins/10000000-0000-4000-8000-000000000002");
  await expect(page.getByRole("group", { name: "商机分身关联图" })).toBeVisible();
  await expect(page.getByRole("button", { name: "概览", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("navigation", { name: "商机详情" }).getByRole("button")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "待办", exact: true })).toHaveCount(0);
  await expect(page.locator('img[src*="laptop-reference"]')).toBeVisible();
  await expect(page.locator('img[src*="clipboard"]')).toHaveCount(0);
  await page.getByRole("button", { name: "报价与交付", exact: true }).click();
  await expect(page.getByRole("heading", { name: "交付时间线" })).toBeVisible();
  await expect(page.locator('img[src*="clipboard"]')).toBeVisible();
  await expect(page.getByRole("group", { name: "商机分身关联图" })).toHaveCount(0);
  await page.getByRole("button", { name: "活动记录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "交付时间线" })).toHaveCount(0);
});

test("delivery sign-in return preserves its selected tab", async ({ page }) => {
  const target = "/twins/10000000-0000-4000-8000-000000000002?view=delivery";
  await page.goto(`/sign-in?return_to=${encodeURIComponent(target)}`);
  const href = await page.locator('a[href^="/api/v1/auth/feishu/start"]').getAttribute("href");
  expect(new URL(href!, "http://localhost").searchParams.get("return_to")).toBe(target);
});
