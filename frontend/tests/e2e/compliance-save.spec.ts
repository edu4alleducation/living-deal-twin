import { expect, test, type Page } from "@playwright/test";

test.use({ launchOptions: { args: ["--enable-unsafe-swiftshader"] } });

async function openFixtureLibrary(page: Page) {
  const session = await page.request.get("/api/v1/session");
  expect(session.headers()["x-data-source"], "Save tests must only use isolated fixtures").toBe("fixtures");
  await page.goto("/compliance");
  await expect(page.getByRole("button", { name: "添加资料", exact: true })).toBeEnabled();
}

for (const width of [1366, 390]) {
  test(`search, save a general reference, link multiple Twins and remove links at ${width}px`, async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openFixtureLibrary(page);
    const initial = await (await page.request.get("/api/v1/compliance/library/search")).json();
    const deals = (await (await page.request.get("/api/v1/deals?limit=10")).json()).items;
    expect(deals.length).toBeGreaterThanOrEqual(2);
    const originals = await Promise.all(deals.slice(0, 2).map(async (deal: { id: string }) =>
      (await page.request.get(`/api/v1/deals/${deal.id}`)).json()));
    let corpusRequests = 0;
    page.on("request", request => {
      if (request.method() === "GET" && new URL(request.url()).pathname.endsWith("/compliance/library/references") && !new URL(request.url()).searchParams.has("official")) corpusRequests++;
    });
    const add = page.getByRole("button", { name: "添加资料", exact: true });
    await add.click();
    await page.getByRole("button", { name: "添加参考资料", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "添加合规资料", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "添加到工作区", exact: true })).toHaveCount(0);
    expect(corpusRequests).toBe(0);
    await dialog.getByRole("combobox", { name: "参考国家或地区" }).fill("德国");
    await dialog.getByRole("option", { name: "德国", exact: true }).click();
    await dialog.getByRole("searchbox", { name: "搜索合规参考" }).fill("电磁兼容");
    expect(corpusRequests).toBe(0);
    await dialog.getByRole("button", { name: "搜索资料", exact: true }).click();
    const heading = dialog.getByRole("heading", { name: /电磁兼容/ }).first();
    await expect(heading).toBeVisible();
    const title = (await heading.textContent())!.trim();
    const response = page.waitForResponse(response => response.url().endsWith("/compliance/library/references") && response.request().method() === "POST");
    await dialog.getByRole("button", { name: "添加到工作区", exact: true }).first().click();
    const savedResponse = await response;
    expect(savedResponse.status()).toBe(200);
    const saved = (await savedResponse.json()).item;
    expect(saved.twins).toEqual([]);
    await expect(dialog.getByRole("button", { name: "已在工作区", exact: true }).first()).toBeDisabled();
    await page.screenshot({ path: `/tmp/compliance-document-search-${width}.png` });
    await dialog.getByRole("button", { name: "关闭添加合规资料" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(add).toBeFocused();
    const mainSearch = page.getByRole("searchbox", { name: "搜索合规资料", exact: true });
    await mainSearch.fill(title);
    const results = page.getByRole("region", { name: "合规资料结果" });
    await expect(results.getByRole("button", { name: title, exact: true })).toHaveCount(1);
    await results.getByRole("button", { name: title, exact: true }).click();
    await expect(results.getByRole("button", { name: /笔关联商机/ })).toHaveCount(0);
    await results.getByRole("button", { name: "管理关联Twin", exact: true }).click();
    const links = page.getByRole("dialog", { name: "管理关联Twin", exact: true });
    for (const deal of deals.slice(0, 2)) await links.getByRole("checkbox", { name: `选择 Twin ${deal.title}`, exact: true }).check();
    const linking = page.waitForResponse(response => response.url().endsWith("/references/links") && response.request().method() === "PUT");
    await links.getByRole("button", { name: "保存关联", exact: true }).click();
    expect((await linking).status()).toBe(200);
    await expect(links).toHaveCount(0);
    await page.reload();
    await page.getByRole("tab", { name: "工作区资料" }).click();
    await expect(mainSearch).toBeVisible();
    await mainSearch.fill(title);
    await expect(results.getByRole("button", { name: title, exact: true })).toHaveCount(1);
    await expect(results.getByRole("button", { name: `2 笔关联商机 · ${title}`, exact: true })).toBeVisible();
    const linked = await (await page.request.get(`/api/v1/compliance/library/search?q=${encodeURIComponent(title)}`)).json();
    expect(linked.items.find((item: { id: string }) => item.id === saved.id).twins.map((twin: { id: string }) => twin.id).sort()).toEqual(deals.slice(0, 2).map((deal: { id: string }) => deal.id).sort());
    await results.getByRole("button", { name: title, exact: true }).click();
    await results.getByRole("button", { name: "管理关联Twin", exact: true }).click();
    for (const deal of deals.slice(0, 2)) await links.getByRole("checkbox", { name: `选择 Twin ${deal.title}`, exact: true }).uncheck();
    await links.getByRole("button", { name: "保存关联", exact: true }).click();
    await expect(links).toHaveCount(0);
    await expect(results.getByRole("button", { name: /笔关联商机/ })).toHaveCount(0);
    const after = await (await page.request.get("/api/v1/compliance/library/search")).json();
    expect(after.total).toBe(initial.total + 1);
    const final = await (await page.request.get(`/api/v1/compliance/library/search?q=${encodeURIComponent(title)}`)).json();
    expect(final.items.find((item: { id: string }) => item.id === saved.id).twins).toEqual([]);
    const unchanged = await Promise.all(deals.slice(0, 2).map(async (deal: { id: string }) => (await page.request.get(`/api/v1/deals/${deal.id}`)).json()));
    for (let i = 0; i < originals.length; i++) {
      expect(unchanged[i].revision).toBe(originals[i].revision);
      expect(unchanged[i].findings).toEqual(originals[i].findings);
      expect(unchanged[i].documents).toEqual(originals[i].documents);
    }
    await expect(page.getByRole("tab", { name: /全部探索|合规要求|证据文档/ })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);

    await page.screenshot({ path: `/tmp/compliance-team-documents-${width}.png` });
  });
}

test("picker uses the globe country but waits for explicit search, handles empty results and Escape", async ({ page }) => {
  await openFixtureLibrary(page);
  await page.getByRole("combobox", { name: "搜索国家或地区" }).fill("德国");
  await page.getByRole("option").filter({ hasText: "德国" }).click();
  const add = page.getByRole("button", { name: "添加资料", exact: true });
  await add.click();
  await page.getByRole("button", { name: "添加参考资料", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "添加合规资料", exact: true });
  await expect(dialog.getByRole("combobox", { name: "参考国家或地区" })).toHaveValue("德国");
  await expect(dialog.getByRole("img", { name: "德国旗帜" })).toBeVisible();
  await dialog.getByRole("searchbox", { name: "搜索合规参考" }).fill("no-such-reference-987654");
  await dialog.getByRole("button", { name: "搜索资料", exact: true }).click();
  await expect(dialog.getByText(/没有.*参考|没有.*资料|未找到/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();
});

test("an outdated catalogue response stays inside the picker and can be retried", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  let legacy = true;
  await page.route("**/api/v1/compliance/library/references?*", async route => {
    if (legacy) await route.fulfill({ json: { entries: [], reviewedOn: "2026-11-22" } });
    else await route.continue();
  });
  await openFixtureLibrary(page);
  await page.getByRole("button", { name: "添加资料", exact: true }).click();
  await page.getByRole("button", { name: "添加参考资料", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "添加合规资料", exact: true });
  await expect(dialog.getByRole("searchbox", { name: "搜索合规参考" })).toBeFocused();
  await dialog.getByRole("combobox", { name: "参考国家或地区" }).fill("德国");
  await dialog.getByRole("option", { name: "德国", exact: true }).click();
  await dialog.getByRole("button", { name: "搜索资料", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("合规资料服务返回的数据格式不正确");
  expect(errors).toEqual([]);
  legacy = false;
  await dialog.getByRole("button", { name: "重试", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "添加到工作区", exact: true }).first()).toBeVisible();
  await dialog.getByRole("button", { name: "关闭添加合规资料" }).click();
  await expect(page.getByRole("heading", { name: "全球合规", exact: true })).toBeVisible();
});

test("a corpus search result can be added directly with multiple selected Twins", async ({ page }) => {
  await openFixtureLibrary(page);
  const deals = (await (await page.request.get("/api/v1/deals?limit=10")).json()).items.slice(0, 2);
  await page.getByRole("button", { name: "添加资料", exact: true }).click();
  await page.getByRole("button", { name: "添加参考资料", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "添加合规资料", exact: true });
  await expect(dialog.getByRole("searchbox", { name: "搜索合规参考" })).toBeFocused();
  await dialog.getByRole("combobox", { name: "参考国家或地区" }).fill("德国");
  await dialog.getByRole("option", { name: "德国", exact: true }).click();
  await dialog.getByRole("searchbox", { name: "搜索合规参考" }).fill("电磁兼容");
  await dialog.getByRole("button", { name: "搜索资料", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: /电磁兼容/ }).first()).toBeVisible();
  await dialog.getByText("关联 Twin（可选）", { exact: true }).click();
  await dialog.getByRole("button", { name: "搜索 Twin", exact: true }).click();
  for (const deal of deals) await dialog.getByRole("checkbox", { name: `选择 Twin ${deal.title}`, exact: true }).check();
  const saving = page.waitForResponse(response => response.url().endsWith("/compliance/library/references") && response.request().method() === "POST");
  await dialog.getByRole("button", { name: "添加到工作区", exact: true }).first().click();
  const result = await saving;
  expect(result.status()).toBe(200);
  expect((await result.json()).item.twins.map((twin: { id: string }) => twin.id).sort()).toEqual(deals.map((deal: { id: string }) => deal.id).sort());
});
