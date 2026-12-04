import { expect, test } from "@playwright/test";

test("list summaries are opt-in and destination filters are validated", async ({ request }) => {
  const legacy = await request.get("/api/v1/deals");
  expect(legacy.ok()).toBeTruthy();
  for (const item of (await legacy.json()).items) {
    expect(item.list_stage).toBeNull();
    expect(item.needs_attention).toBeNull();
  }
  const summary = await request.get("/api/v1/deals?include_list_state=true");
  expect(summary.ok()).toBeTruthy();
  const items = (await summary.json()).items;
  expect(items.every((item: { list_stage: string | null }) => item.list_stage !== null)).toBe(true);
  const timestamps = items.map((item: { updated_at: string }) => Date.parse(item.updated_at));
  expect(timestamps).toEqual([...timestamps].sort((left, right) => right - left));
  expect((await request.get("/api/v1/deals?destination_country=Germany")).status()).toBe(422);
});

for (const width of [1440, 390]) {
  test(`deal index, stage filtering and row attention links at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 950 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route(/\/api\/v1\/deals(?:\?.*)?$/, async route => {
      const url = new URL(route.request().url());
      const seed = new URL(url);
      seed.searchParams.delete("list_stage");
      seed.searchParams.delete("q");
      const response = await route.fetch({ url: seed.href });
      const body = await response.json();
      const base = body.items[0];
      const stages = ["verification", "quote_approval", "buyer_confirmation", "fulfillment", "delivered", "closed"];
      let items = stages.map((stage, i) => ({
        ...base,
        id: i ? `10000000-0000-4000-8000-${String(i + 10).padStart(12, "0")}` : base.id,
        title: `商机 ${i + 1} · 工业设备采购`,
        counterparty_name: `Buyer ${i + 1} GmbH`,
        destination_market: i === 2 ? null : "DE",
        updated_at: new Date(Date.now() - (i * 60 + 2) * 60_000).toISOString(),
        list_stage: stage,
        needs_attention: i === 0 || i === 3,
        attention_context: i === 0 ? (width > 780 ? "risks" : "requirements") : "commercial",
        attention_finding: null,
      }));
      const filter = url.searchParams.get("list_stage");
      if (filter) items = items.filter(item => item.list_stage === filter);
      const q = url.searchParams.get("q");
      if (q) items = items.filter(item => item.title.includes(q));
      await route.fulfill({ response, json: { ...body, items, total: items.length, next_cursor: null } });
    });
    await page.goto("/twins");
    const list = page.getByRole("region", { name: "商机列表", exact: true });
    await expect(list.getByRole("heading", { level: 3 })).toHaveCount(6);
    await expect(list.getByText("下一步", { exact: true })).toHaveCount(0);
    await expect(list.getByRole("link", { name: /查看待处理事项/ })).toHaveCount(2);
    await expect(list.locator("time")).toHaveCount(6);
    await expect(list.locator("time").first()).toHaveAttribute("title", /\d{4}/);
    await expect(list.locator("time").nth(1)).toHaveText("1 小时前");
    await expect(list.getByText("未知", { exact: true })).toBeVisible();
    for (const label of ["核验中", "待报价审批", "待买方确认", "履约中", "已交付", "已关闭"]) {
      await expect(list.getByText(label, { exact: true })).toHaveCount(1);
    }
    if (width > 780) {
      const header = list.locator('[aria-hidden="true"]').filter({ hasText: "商机" }).first();
      await expect(header.locator(":scope > span")).toHaveText(["商机", "目的地", "阶段", "最近更新"]);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`twin-list-${width}.png`) });
    const filter = page.getByRole("combobox", { name: "按阶段筛选", exact: true });
    await filter.click();
    await page.getByRole("option", { name: "待买方确认", exact: true }).click();
    await expect(list.getByRole("heading", { level: 3 })).toHaveCount(1);
    await expect(list.getByRole("link", { name: /查看待处理事项/ })).toHaveCount(0);
    await expect(page.getByText("显示 1–1 条，共 1 条", { exact: true })).toBeVisible();
    await filter.click();
    await page.getByRole("option", { name: "全部阶段", exact: true }).click();
    await expect(list.getByRole("heading", { level: 3 })).toHaveCount(6);
    const search = page.getByRole("textbox", { name: "搜索机会", exact: true });
    await search.fill("商机 1");
    await expect(list.getByRole("heading", { level: 3 })).toHaveCount(1);
    const attention = list.getByRole("link", { name: /查看待处理事项/ });
    await attention.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(width > 780 ? /\/twins\/[0-9a-f-]+$/ : /\/twins\/.+\?view=requirements$/);
    if (width > 780) await expect(page.getByRole("button", { name: "核验与证据", exact: true })).toBeVisible();
    else await expect(page.getByRole("heading", { name: "产品适配", exact: true })).toBeVisible();
  });
}
