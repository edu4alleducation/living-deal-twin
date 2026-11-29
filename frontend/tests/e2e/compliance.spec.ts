import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { industries, type Entry, type OfficialCompliancePdf } from "../../src/app/compliance/catalog";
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

test("globe market choices show official references separately from team documents", async ({ page }) => {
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
  await expect(page.getByRole("region", { name: "中国澳门官方合规参考" })).toBeVisible();
  await expect(page.getByRole("region", { name: "合规资料结果" }).getByText(corpus.items[0].title, { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "清除国家筛选", exact: true }).click();
  await expect(page.getByText("全部市场", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "中国澳门官方合规参考" })).toHaveCount(0);
  await page.getByRole("link", { name: "商机分身", exact: true }).first().click();
  await expect(page).toHaveURL(/\/twins$/);
});

test("Norway exposes authoritative country sources and sector-specific guidance", async ({ page }, testInfo) => {
  await page.goto("/compliance");
  const search = page.getByRole("combobox", { name: "搜索国家或地区" });
  await search.fill("挪威");
  await page.getByRole("option").filter({ hasText: "挪威" }).click();
  const references = page.getByRole("region", { name: "挪威官方合规参考" });
  await expect(references.getByRole("link", { name: "挪威海关 · 企业进口指南", exact: true })).toHaveAttribute(
    "href", "https://www.toll.no/en/corporate/import/import-guide-for-beginners",
  );
  await expect(references.getByRole("link", { name: "欧洲自由贸易联盟 · 商品规则", exact: true })).toHaveAttribute(
    "href", "https://www.efta.int/eea/policy-areas/goods",
  );
  await expect(references.getByText("机械与泵准入查询", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("norway-official-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await references.getByRole("combobox", { name: "行业" }).selectOption("electrical");
  await expect(references.getByText("电气设备准入查询", { exact: true })).toBeVisible();
  await expect(references.getByText("机械与泵准入查询", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "合规资料结果" })).toContainText("没有匹配的团队资料");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.getByRole("region", { name: "挪威官方合规参考" }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("norway-official-mobile.png") });
});

test("each seeded deal market opens its own source-published PDF", async ({ page }) => {
  const response = await page.request.get("/api/v1/compliance/official-pdfs");
  const { items } = await response.json() as { items: OfficialCompliancePdf[] };
  await page.goto("/compliance");
  const search = page.getByRole("combobox", { name: "搜索国家或地区" });
  for (const code of ["CN", "DE", "FR", "NL", "NO", "SG"]) {
    const market = markets.find(item => item.code === code)!;
    const documents = items.filter(item => item.market === code && item.industries.includes("machinery"));
    expect(documents.length).toBeGreaterThanOrEqual(4);
    const [pdf] = documents;
    await search.fill(market.name);
    await page.getByRole("option").filter({ hasText: market.name }).first().click();
    const panel = page.getByRole("region", { name: `${market.name}官方合规参考`, exact: true });
    const link = panel.getByRole("link", { name: `查看 PDF · ${pdf.title}`, exact: true });
    await expect(link).toHaveAttribute("href", pdf.pdfUrl);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(panel.getByRole("link", { name: "发布页面" }).first()).toHaveAttribute("href", pdf.sourceUrl);
  }
});

test("drag, zoom and country selection work on the rendered globe", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/compliance");
  const canvas = page.getByRole("img", { name: "交互式 3D 地球" });
  const zoomIn = page.getByRole("button", { name: "放大" });
  await expect(zoomIn).toBeVisible();
  const marker = page.getByRole("button", { name: /^德国公司标记/ });
  const markerPosition = () => marker.boundingBox().then(bounds => bounds?.x ?? -1);
  await expect(marker).toBeVisible();
  const initial = await markerPosition();
  const box = (await canvas.boundingBox())!;
  const radius = Math.min(box.width, box.height) / 2.2;
  // Use an exposed point in France beside the nearby company markers.
  await canvas.click({ position: { x: box.width / 2 - .14 * radius, y: box.height / 2 - .10 * radius } });
  await expect(page.getByText("法国 · 筛选中", { exact: true })).toBeVisible();
  await expect.poll(markerPosition).toBeGreaterThan(initial);
  const selected = await markerPosition();
  await zoomIn.click();
  await expect.poll(markerPosition).toBeGreaterThan(selected);
  const zoomed = await markerPosition();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 110, box.y + box.height / 2 + 10, { steps: 6 });
  await page.mouse.up();
  await expect.poll(markerPosition).not.toBe(zoomed);
  await page.getByRole("button", { name: "重置视角" }).click();
  await expect.poll(markerPosition).toBe(selected);
  await expect(page.getByText("法国 · 筛选中", { exact: true })).toBeVisible();
});

for (const first of ["texture", "geography"] as const) {
  test(`the globe stays hidden until both assets are ready (${first} first)`, async ({ page }, testInfo) => {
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
    if (first === "geography") await page.screenshot({ path: testInfo.outputPath("globe-loading.png") });
    if (first === "texture") releaseGeography(); else releaseTexture();
    await expect(surface).toHaveAttribute("data-ready", "true");
    await expect(surface).toHaveCSS("transition-property", "opacity");
    await expect(surface).toHaveCSS("transition-duration", "0.18s");
    await expect(surface).toHaveCSS("opacity", "1");
    await expect(surface.locator("canvas")).toHaveCount(1);
    const after = await surface.boundingBox();
    expect(after).toEqual(before);
    if (first === "geography") await page.screenshot({ path: testInfo.outputPath("globe-ready.png") });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(surface).toHaveCSS("transition-duration", "0s");
  });
}

test("the globe reveals after the tab is hidden between painting and reveal", async ({ page }) => {
  await page.addInitScript(() => {
    const drawElements = WebGL2RenderingContext.prototype.drawElements;
    let interrupted = false;
    WebGL2RenderingContext.prototype.drawElements = function (...args) {
      drawElements.apply(this, args);
      if (interrupted || !(this.canvas instanceof HTMLCanvasElement) ||
          this.canvas.getAttribute("aria-label") !== "交互式 3D 地球") return;
      interrupted = true;
      queueMicrotask(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
      });
    };
  });
  await page.goto("/compliance");
  await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe("hidden");
  const surface = page.locator("[data-ready]");
  await expect(surface).toHaveAttribute("data-ready", "false");
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(surface).toHaveAttribute("data-ready", "true");
  await expect(surface).toHaveCSS("opacity", "1");
});

test("a globe asset failure keeps market search available", async ({ page }) => {
  await page.route("**/compliance/blue-marble.jpg", route => route.fulfill({ status: 503, body: "" }));
  await page.goto("/compliance", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("使用搜索或市场列表选择国家或地区")).toBeVisible();
  await page.getByRole("combobox", { name: "搜索国家或地区" }).fill("法国");
  await page.getByRole("option").filter({ hasText: "法国" }).click();
  await expect(page.getByText("法国 · 筛选中", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "放大", exact: true })).toHaveCount(0);
});
