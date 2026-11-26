import { expect, test } from "@playwright/test";

test.use({ launchOptions: { args: ["--enable-unsafe-swiftshader"] } });

for (const width of [1366, 390]) {
  test(`save a country reference to the workspace at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/compliance");
    const add = page.getByRole("button", { name: "添加合规资料", exact: true });
    await expect(add).toBeEnabled({ timeout: 30000 });
    const before = await page.request.get("/api/v1/compliance/library/search");
    const initial = await before.json();
    await add.click();
    const dialog = page.getByRole("dialog", { name: "添加合规资料", exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("combobox", { name: "参考国家或地区" }).selectOption("DE");
    const catalogue = await page.request.get("/api/v1/compliance/library/references?country=DE");
    const { items } = await catalogue.json();
    const reference = items.find((item: { in_workspace?: boolean }) => !item.in_workspace);
    expect(reference).toBeTruthy();
    await dialog.getByRole("searchbox", { name: "搜索合规参考" }).fill(reference.title);
    await expect(dialog.getByRole("heading", { name: reference.title, exact: true })).toBeVisible();
    const response = page.waitForResponse(response => response.url().endsWith("/compliance/library/references") && response.request().method() === "POST");
    await dialog.getByRole("button", { name: "添加到工作区", exact: true }).first().click();
    expect((await response).status()).toBe(200);
    await expect(dialog.getByRole("button", { name: "已在工作区", exact: true }).first()).toBeDisabled();
    await page.screenshot({ path: `/tmp/compliance-save-dialog-${width}.png` });
    await dialog.getByRole("button", { name: "关闭添加合规资料" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(add).toBeFocused();
    await page.getByRole("button", { name: "查看", exact: true }).click();
    const results = page.getByRole("region", { name: "合规资料结果" });
    await expect(results.getByRole("heading", { name: reference.title, exact: true })).toBeVisible();
    await page.reload();
    const after = await page.request.get("/api/v1/compliance/library/search");
    const saved = await after.json();
    expect(saved.total).toBe(initial.total + 1);
    expect(saved.items.some((item: { id: string; in_workspace?: boolean }) => item.id === reference.id && item.in_workspace)).toBe(true);
    await expect(page.getByRole("region", { name: "合规资料结果" }).getByRole("heading", { name: reference.title, exact: true })).toBeVisible();
    await expect(page.locator("[data-compliance-list-scroll]").getByText("合规要求", { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: `/tmp/compliance-save-library-${width}.png` });
  });
}

test("picker starts with the globe country, handles empty search and closes with Escape", async ({ page }) => {
  await page.goto("/compliance");
  await page.getByRole("combobox", { name: "搜索国家或地区" }).fill("德国");
  await page.getByRole("option").filter({ hasText: "德国" }).click();
  const add = page.getByRole("button", { name: "添加合规资料", exact: true });
  await add.click();
  const dialog = page.getByRole("dialog", { name: "添加合规资料", exact: true });
  await expect(dialog.getByRole("combobox", { name: "参考国家或地区" })).toHaveValue("DE");
  await dialog.getByRole("searchbox", { name: "搜索合规参考" }).fill("no-such-reference-987654");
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
  await page.goto("/compliance");
  await page.getByRole("button", { name: "添加合规资料", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "添加合规资料", exact: true });
  await expect(dialog.getByRole("alert")).toContainText("合规资料服务返回的数据格式不正确");
  expect(errors).toEqual([]);
  legacy = false;
  await dialog.getByRole("button", { name: "重试", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "添加到工作区", exact: true }).first()).toBeVisible();
  await dialog.getByRole("button", { name: "关闭添加合规资料" }).click();
  await expect(page.getByRole("heading", { name: "全球合规", exact: true })).toBeVisible();
});
