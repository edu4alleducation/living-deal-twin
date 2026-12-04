import { expect, test } from "@playwright/test";

test("partners show name, country and linked deals in order and open details on the list", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.route("**/api/v1/companies/00000000-0000-4000-8000-000000000014", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), description: null, jurisdiction: null } });
  });
  await page.goto("/companies");
  await expect(page.getByRole("heading", { name: "业务伙伴", exact: true })).toBeVisible();
  await expect(page.getByText("查找合作公司及其关联商机。", { exact: true })).toBeVisible();
  const list = page.getByRole("region", { name: "公司列表", exact: true });
  const partner = list.getByRole("button", { name: "Müller Industrial GmbH", exact: true });
  const nordicPartner = list.getByRole("button", { name: "Nordic Flow Partners", exact: true });
  const partnerRow = partner.locator("..");
  await expect(partner).toBeVisible();
  await expect(partnerRow).toContainText("活跃商机 2");
  await expect(nordicPartner.locator("..")).toContainText("活跃商机 0");
  await expect(list).not.toContainText(/记录编号|记录 ID/);
  const country = partnerRow.getByText("德国", { exact: true });
  const name = partnerRow.getByRole("heading");
  const count = partnerRow.getByText("活跃商机 2", { exact: true });
  expect((await name.boundingBox())!.x).toBeLessThan((await country.boundingBox())!.x);
  expect((await country.boundingBox())!.x).toBeLessThan((await count.boundingBox())!.x);
  const market = page.getByRole("combobox", { name: "国家/地区", exact: true });
  const search = page.getByRole("textbox", { name: "搜索公司", exact: true });
  await market.focus();
  await market.press("ArrowDown");
  const countries = page.getByRole("listbox", { name: "国家/地区", exact: true });
  await expect(countries).toBeVisible();
  const germany = countries.getByRole("option", { name: "德国", exact: true });
  await germany.click();
  await expect(market).toBeFocused();
  await expect(market).toContainText("德国");
  await expect(partner).toBeVisible();
  await expect(nordicPartner).toHaveCount(0);
  const filtered = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === "/api/v1/companies" && url.searchParams.get("q") === "Müller";
  });
  await search.fill("Müller");
  await filtered;
  await expect(partner).toBeVisible();
  await partner.press("Enter");
  const drawer = page.getByRole("dialog", { name: "Müller Industrial GmbH", exact: true });
  await expect(drawer.getByRole("heading", { name: "相关商机" })).toBeVisible();
  await expect(drawer.getByText(/记录 ID/)).toHaveCount(0);
  await expect(page).toHaveURL(/\/companies$/);
  await expect.poll(async () => {
    const bounds = (await drawer.boundingBox())!;
    return Math.round(bounds.x + bounds.width);
  }).toBe(1366);
  expect((await drawer.boundingBox())!.width).toBeLessThan(700);
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(partner).toBeFocused();
  await expect(market).toContainText("德国");
  await expect(search).toHaveValue("Müller");
  await search.fill("Nordic");
  await expect(list.getByText("没有匹配的公司", { exact: true })).toBeVisible();
  await market.click();
  await countries.getByRole("option", { name: "瑞典", exact: true }).click();
  await expect(nordicPartner).toBeVisible();
  await expect(partner).toHaveCount(0);
  await nordicPartner.click();
  const nordicDrawer = page.getByRole("dialog", { name: "Nordic Flow Partners", exact: true });
  await expect(nordicDrawer.getByText("暂无未归档商机", { exact: true })).toBeVisible();
  await expect(nordicDrawer.getByText("0 条商机", { exact: true })).toBeVisible();
  await expect(nordicDrawer.getByText(/公司简介未提供|没有匹配的商机分身|已核对的字段与 PDF/)).toHaveCount(0);
  await nordicDrawer.getByRole("button", { name: "关闭伙伴详情" }).click();
  await expect(nordicDrawer).toBeHidden();
  await expect(nordicPartner).toBeFocused();
  await search.press("ControlOrMeta+a");
  await search.press("Backspace");
  await expect(search).toHaveValue("");
  await market.click();
  await market.press("Home");
  await market.press("Enter");
  await expect(partner).toBeVisible();
  await page.getByRole("heading", { name: "业务伙伴", exact: true }).click();
  await page.screenshot({ path: "/tmp/partners-clean-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await market.click();
  const menu = (await countries.boundingBox())!;
  expect(menu.x).toBeGreaterThanOrEqual(0);
  expect(menu.x + menu.width).toBeLessThanOrEqual(390);
  await market.press("Escape");
  await expect(countries).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "/tmp/partners-clean-mobile.png" });
  await partner.click();
  await expect(drawer.getByRole("heading", { name: "Müller Industrial GmbH", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/companies$/);
  await expect.poll(async () => {
    const bounds = (await drawer.boundingBox())!;
    return Math.round(bounds.x + bounds.width);
  }).toBe(390);
  expect(Math.round((await drawer.boundingBox())!.x)).toBeGreaterThanOrEqual(0);
  expect(Math.round((await drawer.boundingBox())!.width)).toBeLessThanOrEqual(390);
  await drawer.getByRole("button", { name: "关闭伙伴详情" }).click();
  await expect(drawer).toBeHidden();
});

test("calendar highlights today and uses the available screen height", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-27T06:00:00Z"));
  await page.setViewportSize({ width: 1366, height: 900 });
  const workingHours = { timezone: "Asia/Shanghai", weekdays: [0, 1, 2, 3, 4], starts_at: "09:00", ends_at: "19:00" };
  await page.route(/\/api\/v1\/delivery\/schedule$/, async route => {
    const response = await route.fetch();
    const schedule = await response.json();
    const orders = schedule.orders.map((order: { assignment?: { slot: { start: string } } }) => ({
      ...order,
      assignment: order.assignment ? {
        ...order.assignment,
        test_end: new Date(Date.parse(order.assignment.slot.start) + 30 * 60_000).toISOString(),
      } : order.assignment,
    }));
    await route.fulfill({ response, json: { ...schedule, orders, working_hours: workingHours } });
  });
  await page.goto("/schedule");
  const grid = page.getByRole("group", { name: "月度验收日历" });
  await expect(grid).toBeVisible();
  await expect(grid.locator("button")).toHaveCount(30);
  await expect(grid).toHaveAccessibleDescription("2026年11月");
  await expect(page.getByRole("heading", { name: "共享验收台", exact: true })).toHaveCount(0);
  await expect(page.getByText("北京时间", { exact: true })).toBeHidden();
  await expect(page.getByRole("button", { name: /编辑时段|管理时段/ })).toHaveCount(0);
  await expect(grid.locator('time[datetime="2026-11-01"]')).toHaveText("1");
  await expect(grid.locator('time[datetime="2026-11-30"]')).toHaveText("30");
  await expect(grid.locator('time[datetime="2026-12-01"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: "今天", exact: true })).toHaveCount(0);
  const previous = page.getByRole("button", { name: "上个月", exact: true });
  expect((await previous.boundingBox())!.x - (await grid.boundingBox())!.x).toBeLessThan(15);
  const today = grid.locator('button[aria-current="date"]');
  await expect(today).toHaveCount(1);
  const openDay = grid.getByRole("button", { name: /11\/30.*可排程/ });
  const pastWeekday = grid.getByRole("button", { name: /11\/26周四/ });
  const saturday = grid.getByRole("button", { name: /11\/28.*休息日/ });
  const sundayDay = grid.getByRole("button", { name: /11\/29.*休息日/ });
  const background = (locator: typeof today) => locator.evaluate(element => getComputedStyle(element).backgroundColor);
  expect(await background(pastWeekday)).toBe(await background(openDay));
  expect(await background(saturday)).not.toBe(await background(openDay));
  expect(await background(sundayDay)).toBe(await background(saturday));
  expect(await background(today)).not.toBe(await background(openDay));
  await expect(page.getByText("可排程", { exact: true })).toHaveCount(0);
  const gridBounds = (await grid.boundingBox())!;
  expect(gridBounds.height).toBeGreaterThan(540);
  expect(gridBounds.y + gridBounds.height).toBeLessThan(884);
  await page.screenshot({ path: "/tmp/calendar-clean-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const sunday = (await grid.getByText("周日", { exact: true }).boundingBox())!;
  const mobileGrid = (await grid.locator("..").boundingBox())!;
  expect(Math.round(sunday.x + sunday.width)).toBeLessThanOrEqual(Math.round(mobileGrid.x + mobileGrid.width));
  await page.screenshot({ path: "/tmp/calendar-clean-mobile.png" });
  await page.getByRole("button", { name: "验收工作时间", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "验收工作时间" });
  await expect(settings.getByRole("button", { name: "可用时段", exact: true })).toHaveCount(0);
  await settings.getByRole("button", { name: "取消", exact: true }).click();

  const bookedDay = grid.getByRole("button", { name: /11\/30.*1 项验收/ });
  await bookedDay.click();
  const day = page.getByRole("dialog");
  await expect(day.getByRole("button", { name: "管理时段", exact: true })).toHaveCount(0);
  const bookedDelivery = day.getByRole("link", { name: /德国交付订单/ });
  await expect(bookedDelivery).toBeVisible();
  await expect(day.getByText(/验收台占用至/)).toBeVisible();

  const blocked = page.waitForResponse(response =>
    new URL(response.url()).pathname === "/api/v1/delivery/availability-day" && response.request().method() === "PUT");
  await day.getByRole("button", { name: "设为不可用", exact: true }).click();
  const blockResponse = await blocked;
  expect(blockResponse.ok()).toBe(true);
  expect(blockResponse.request().postDataJSON()).toEqual({ day: "2026-11-30", unavailable: true });
  await expect(bookedDelivery).toBeVisible();
  await expect(grid.getByRole("button", { name: /11\/30.*当天不可用/ })).toBeVisible();
  expect(await background(grid.getByRole("button", { name: /11\/30.*当天不可用/ }))).toBe(await background(pastWeekday));

  await day.getByRole("button", { name: "恢复可用", exact: true }).click();
  await expect(day.getByRole("button", { name: "设为不可用", exact: true })).toBeVisible();
  await expect(bookedDelivery).toBeVisible();
  await expect(grid.getByRole("button", { name: /11\/30.*当天不可用/ })).toHaveCount(0);
  await day.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(day).toBeHidden();
});
