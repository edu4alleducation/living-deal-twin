import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { industries, type Entry } from "../../src/app/compliance/catalog";
import { markets } from "../../src/app/compliance/markets";

test.use({ launchOptions: { args: ["--enable-unsafe-swiftshader"] } });
const baseline = JSON.parse(readFileSync(resolve(__dirname, "../../../backend/app/data/compliance-baseline.json"), "utf8")) as {
  reviewedOn: string;
  entries: Record<string, Entry[]>;
};

test("each covered market has official material for all three industries", () => {
  expect(markets.filter(({ group }) => group === "eu")).toHaveLength(27);
  expect(markets.filter(({ group }) => group === "asean")).toHaveLength(11);
  expect(new Set(markets.map(({ code }) => code)).size).toBe(markets.length);
  for (const market of markets) {
    for (const industry of Object.keys(industries)) {
      const entries = baseline.entries[`${market.code}:${industry}`];
      expect(entries.length, `${market.code}/${industry}`).toBeGreaterThan(0);
      for (const entry of entries) expect(entry.source[1]).toMatch(/^https:\/\//);
    }
  }
});

test("the fixture compliance endpoint serves the reviewed baseline", async ({ page }) => {
  const response = await page.request.get("/api/v1/compliance/DE/machinery");
  expect(response.status()).toBe(200);
  expect(response.headers()["x-data-source"]).toBe("fixtures");
  await expect(response.json()).resolves.toEqual({
    entries: baseline.entries["DE:machinery"],
    reviewedOn: baseline.reviewedOn,
  });

  const unknown = await page.request.get("/api/v1/compliance/ZZ/unknown");
  expect(unknown.status()).toBe(200);
  await expect(unknown.json()).resolves.toEqual({ entries: [], reviewedOn: baseline.reviewedOn });
});

test("globe market choices filter collected documents without browsing the corpus", async ({ page }) => {
  await page.goto("/compliance");
  await expect(page.getByRole("link", { name: "全球合规" }).first()).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "合规资料库", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: /全部探索|合规要求|证据文档/ })).toHaveCount(0);
  const search = page.getByRole("combobox", { name: "搜索国家或地区" });
  await search.fill("Macau");
  await search.press("ArrowDown");
  await search.press("Enter");
  await expect(page.getByText("中国澳门 · 筛选中", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "合规资料结果" })).toContainText("没有匹配的团队资料");
  const library = await (await page.request.get("/api/v1/compliance/library/search?country=MO")).json();
  expect(library.total).toBe(0);
  const corpus = await (await page.request.get("/api/v1/compliance/library/references?country=MO")).json();
  expect(corpus.total).toBeGreaterThan(0);
  await expect(page.getByRole("heading", { name: corpus.items[0].title, exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "清除国家筛选", exact: true }).click();
  await expect(page.getByText("全部市场", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "商机分身", exact: true }).first().click();
  await expect(page).toHaveURL(/\/twins$/);
});

test("drag, zoom and country selection work on the rendered globe", async ({ page }) => {
  await page.goto("/compliance");
  const canvas = page.getByRole("img", { name: "交互式 3D 地球" });
  await expect(page.getByRole("button", { name: "放大" })).toBeVisible();
  const box = (await canvas.boundingBox())!;
  const radius = Math.min(box.width, box.height) / 2.2;
  await canvas.click({ position: { x: box.width / 2 - .098 * radius, y: box.height / 2 - .047 * radius } });
  await expect(page.getByText("法国 · 筛选中", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "放大" }).click();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 110, box.y + box.height / 2 + 10, { steps: 6 });
  await page.mouse.up();
  await page.getByRole("button", { name: "重置视角" }).click();
  await expect(page.getByText("法国 · 筛选中", { exact: true })).toBeVisible();
});

for (const first of ["texture", "geography"] as const) {
  test(`the globe stays hidden until both assets are ready (${first} first)`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    let releaseTexture!: () => void;
    let releaseGeography!: () => void;
    const textureGate = new Promise<void>(resolve => { releaseTexture = resolve; });
    const geographyGate = new Promise<void>(resolve => { releaseGeography = resolve; });
    await page.route("**/compliance/blue-marble.jpg", async route => { await textureGate; await route.continue(); });
    await page.route("**/compliance/countries.json", async route => { await geographyGate; await route.continue(); });
    await page.goto("/compliance", { waitUntil: "domcontentloaded" });
    const surface = page.locator('[data-ready]');
    await expect(surface).toHaveAttribute("data-ready", "false");
    const before = await surface.boundingBox();
    const placeholder = page.locator('[role="status"]').filter({ hasText: "正在加载地球" });
    await expect(placeholder).toBeVisible();
    await expect(placeholder).toHaveCSS("background-image", "none");
    const firstResponse = page.waitForResponse(first === "texture" ? "**/compliance/blue-marble.jpg" : "**/compliance/countries.json");
    if (first === "texture") releaseTexture(); else releaseGeography();
    await (await firstResponse).finished();
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(surface).toHaveAttribute("data-ready", "false");
    await expect(surface).toHaveCSS("opacity", "0");
    if (first === "geography") await page.screenshot({ path: "test-results/globe-loading.png" });
    if (first === "texture") releaseGeography(); else releaseTexture();
    await expect(surface).toHaveAttribute("data-ready", "true");
    await expect(surface).toHaveCSS("transition-property", "opacity");
    await expect(surface).toHaveCSS("transition-duration", "0.36s");
    await expect(surface).toHaveCSS("opacity", "1");
    await expect(surface.locator("canvas")).toHaveCount(1);
    const after = await surface.boundingBox();
    expect(after).toEqual(before);
    if (first === "geography") await page.screenshot({ path: "test-results/globe-ready.png" });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(surface).toHaveCSS("transition-duration", "0s");
  });
}

test("a globe asset failure keeps market search available", async ({ page }) => {
  await page.route("**/compliance/blue-marble.jpg", route => route.fulfill({ status: 503, body: "" }));
  await page.goto("/compliance", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("使用搜索或市场列表选择国家或地区")).toBeVisible();
  await page.getByRole("combobox", { name: "搜索国家或地区" }).fill("法国");
  await page.getByRole("option").filter({ hasText: "法国" }).click();
  await expect(page.getByText("法国 · 筛选中", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "放大", exact: true })).toHaveCount(0);
});
