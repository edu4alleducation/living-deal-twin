import { expect, test } from "@playwright/test";

test("a delivery case opens on overview and retains separate commercial and progress tabs", async ({ page }) => {
  await page.goto("/twins/10000000-0000-4000-8000-000000000002");
  await expect(page.getByRole("group", { name: "商机分身关联图" })).toBeVisible();
  await expect(page.getByRole("region", { name: /^证据档案/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "概览", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("navigation", { name: "商机详情" }).getByRole("button")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "对话", exact: true })).toHaveCount(0);
  await expect(page.locator("[data-twin-dog]")).toBeVisible();
  await expect(page.locator('img[src*="clipboard"]')).toHaveCount(0);
  await page.getByRole("button", { name: "报价与交付", exact: true }).click();
  const commercial = page.getByRole("region", { name: "报价与交付", exact: true });
  await expect(commercial.getByRole("heading", { name: "验收与交付安排", exact: true })).toBeVisible();
  await expect(page.locator('img[src*="clipboard"]')).toHaveCount(0);
  await expect(page.getByRole("group", { name: "商机分身关联图" })).toHaveCount(0);
  await page.getByRole("button", { name: "商机进展", exact: true }).click();
  await expect(page.getByRole("region", { name: "报价与交付", exact: true })).toHaveCount(0);
});

test("delivery sign-in return preserves its selected tab", async ({ page }) => {
  const target = "/twins/10000000-0000-4000-8000-000000000002?view=delivery";
  await page.goto(`/sign-in?return_to=${encodeURIComponent(target)}`);
  await expect(page.locator('input[name="return_to"]')).toHaveValue(target);
});

test("the complete Twin overview fits a laptop viewport with a long partner name", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const twinId = "10000000-0000-4000-8000-000000000002";
  const partnerName = "Elbe Industrial Safety Test Buyers";
  await page.route(`**/api/v1/deals/${twinId}?*`, async route => {
    const response = await route.fetch();
    const deal = await response.json();
    deal.title = `HL–F160 · ${partnerName}`;
    for (const party of deal.parties) {
      if (party.role === "buyer") party.company_name = partnerName;
    }
    await route.fulfill({ response, json: deal });
  });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/twins/${twinId}`, { waitUntil: "domcontentloaded" });
  const graph = page.getByRole("group", { name: "商机分身关联图" });
  await expect(graph).toBeVisible();
  const partner = page.getByRole("button", { name: "查看交易方资料", exact: true });
  await expect(partner).toContainText(partnerName);
  await partner.click();
  const companyDrawer = page.getByRole("dialog", { name: partnerName, exact: true });
  await expect(companyDrawer).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/twins/${twinId}$`));
  await page.keyboard.press("Escape");
  await expect(companyDrawer).toBeHidden();
  for (const viewport of [{ width: 1366, height: 768 }, { width: 1440, height: 820 }, { width: 1280, height: 720 }]) {
    await page.setViewportSize(viewport);
    const box = (await graph.boundingBox())!;
    expect(box.y).toBeGreaterThan(0);
    expect(box.y + box.height, `entire overview fits ${viewport.width}×${viewport.height}`).toBeLessThanOrEqual(viewport.height - 12);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.evaluate(() => scrollY)).toBe(0);
    await page.screenshot({ path: testInfo.outputPath(`twin-laptop-fit-${viewport.width}.png`) });
  }
  for (const [path, heading, padding] of [
    ["/twins", "商机分身", "24px"],
    ["/companies", "业务伙伴", "24px"],
    ["/knowledge", "我们公司", "24px"],
    ["/schedule", "交付排程", "24px"],
    ["/settings", "工作区设置", "24px"],
  ]) {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await expect(main).toHaveCSS("padding-top", padding);
  }
});
