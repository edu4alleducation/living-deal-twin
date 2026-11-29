import { expect, test } from "@playwright/test";

test("partners show their country and linked deals, filter together and retain company navigation", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto("/companies");
  await expect(page.getByRole("heading", { name: "业务伙伴", exact: true })).toBeVisible();
  await expect(page.getByText("查找合作公司及其关联商机。", { exact: true })).toBeVisible();
  const list = page.getByRole("region", { name: "公司列表", exact: true });
  const partner = list.getByRole("link").filter({ hasText: "Müller Industrial GmbH" });
  const nordicPartner = list.getByRole("link").filter({ hasText: "Nordic Flow Partners" });
  await expect(partner).toBeVisible();
  await expect(partner).toContainText("关联商机 2");
  await expect(nordicPartner).toContainText("关联商机 0");
  await expect(list).not.toContainText(/记录编号|记录 ID/);
  const country = partner.getByText("德国", { exact: true });
  expect((await country.boundingBox())!.x).toBeLessThan((await partner.getByRole("heading").boundingBox())!.x);
  expect(await partner.evaluate(element => getComputedStyle(element).borderRadius)).toBe("0px");
  const market = page.getByRole("combobox", { name: "国家/地区", exact: true });
  const search = page.getByRole("textbox", { name: "搜索公司", exact: true });
  await expect(market.getByRole("option", { name: "🇩🇪 德国", exact: true })).toBeAttached();
  await market.selectOption("DE");
  await expect(partner).toBeVisible();
  await expect(nordicPartner).toHaveCount(0);
  await search.fill("Nordic");
  await expect(list.getByText("没有匹配的公司", { exact: true })).toBeVisible();
  await market.selectOption("SE");
  await expect(nordicPartner).toBeVisible();
  await expect(partner).toHaveCount(0);
  await search.clear();
  await market.selectOption("");
  await expect(partner).toBeVisible();
  await page.getByRole("heading", { name: "业务伙伴", exact: true }).click();
  await page.screenshot({ path: "/tmp/partners-clean-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "/tmp/partners-clean-mobile.png" });
  await partner.click();
  await expect(page.getByRole("heading", { name: "Müller Industrial GmbH", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "全部业务伙伴", exact: true })).toBeVisible();
});

test("calendar highlights today and uses the available screen height", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-27T06:00:00Z"));
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto("/schedule");
  const grid = page.getByRole("group", { name: "四周验收日历" });
  await expect(grid).toBeVisible();
  await expect(grid.locator("button")).toHaveCount(28);
  const today = grid.locator('button[aria-current="date"]');
  await expect(today).toHaveCount(1);
  const colors = await grid.locator("button").evaluateAll(buttons => buttons.map(button => ({
    today: button.getAttribute("aria-current") === "date", color: getComputedStyle(button).backgroundColor,
  })));
  const normal = colors.filter(day => !day.today).map(day => day.color);
  expect(new Set(normal).size).toBe(1);
  const brightness = (color: string) => (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number).reduce((a, b) => a + b, 0);
  expect(brightness(colors.find(day => day.today)!.color)).toBeGreaterThan(brightness(normal[0]) + 10);
  const gridBounds = (await grid.boundingBox())!;
  expect(gridBounds.height).toBeGreaterThan(540);
  expect(gridBounds.y + gridBounds.height).toBeLessThan(884);
  await page.screenshot({ path: "/tmp/calendar-clean-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "/tmp/calendar-clean-mobile.png" });
  await today.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
});
