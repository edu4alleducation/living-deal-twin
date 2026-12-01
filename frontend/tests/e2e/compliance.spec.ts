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

test("market selection synchronizes the globe, flag and document tabs", async ({ page }) => {
  await page.goto("/compliance");
  await expect(page.getByRole("link", { name: "全球合规" }).first()).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "全球合规", exact: true })).toBeVisible();
  await expect(page.getByText("按市场查看官方合规资料、工作区凭证及关联商机。", { exact: true })).toBeVisible();
  const selector = page.getByRole("combobox", { name: "搜索国家或地区" });
  await expect(selector).toHaveValue("全部市场");
  await expect(page.getByRole("img", { name: /旗帜/ })).toHaveCount(0);
  await selector.fill("Macau");
  await selector.press("ArrowDown");
  await selector.press("Enter");
  await expect(selector).toHaveValue("中国澳门");
  await expect(page.getByRole("img", { name: "中国澳门旗帜" })).toBeVisible();
  await expect(page.locator("[data-market=MO]")).toHaveCount(1);
  const results = page.getByRole("region", { name: "合规资料结果" });
  await expect(results.getByRole("listitem").first()).toBeVisible();
  await page.getByRole("tab", { name: "工作区资料" }).click();
  await expect(results).toContainText("没有匹配的工作区资料");
  await selector.fill("中国");
  const mainland = page.getByRole("option", { name: "中国大陆", exact: true });
  await expect(mainland).toContainText("🇨🇳");
  await mainland.click();
  await expect(selector).toHaveValue("中国大陆");
  await expect(page.getByRole("img", { name: "中国大陆旗帜" })).toBeVisible();
  await expect(page.locator("[data-market=CN]")).toHaveCount(1);
  await selector.click();
  await page.getByRole("option", { name: "全部市场" }).click();
  await expect(selector).toHaveValue("全部市场");
  await expect(page.locator("[data-market=CN]")).toHaveCount(0);
  await expect(page.getByText(/NASA Blue Marble|Natural Earth|拖动旋转/)).toHaveCount(0);
  await page.getByRole("link", { name: "商机分身", exact: true }).first().click();
  await expect(page).toHaveURL(/\/twins$/);
});

test("Norway exposes authoritative country sources and sector-specific guidance", async ({ page }, testInfo) => {
  await page.goto("/compliance");
  const search = page.getByRole("combobox", { name: "搜索国家或地区" });
  await search.fill("挪威");
  await page.getByRole("option").filter({ hasText: "挪威" }).click();
  const references = page.getByRole("region", { name: "合规资料结果" });
  await expect(references.locator('a[href="https://www.toll.no/en/corporate/import/import-guide-for-beginners"]')).toBeVisible();
  await expect(references.locator('a[href="https://www.efta.int/eea/policy-areas/goods"]')).toBeVisible();
  await expect(references.getByText(/准入查询|Access2Markets/)).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("norway-official-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("combobox", { name: "行业" }).click();
  await page.getByRole("option", { name: "电气设备", exact: true }).click();
  await expect(references.getByRole("link", { name: /查看 PDF · Digitoll/ })).toBeVisible();
  await expect(references.getByRole("link", { name: /查看 PDF · 适用清水泵/ })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.getByRole("region", { name: "合规资料结果" }).scrollIntoViewIfNeeded();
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
    const panel = page.getByRole("region", { name: "合规资料结果", exact: true });
    const link = panel.getByRole("link", { name: `查看 PDF · ${pdf.title}`, exact: true });
    await expect(link).toHaveAttribute("href", pdf.pdfUrl);
    await expect(link).toHaveAttribute("target", "_blank");
    await panel.getByRole("button", { name: pdf.title, exact: true }).click();
    await expect(panel.getByRole("link", { name: "发布页面" })).toHaveAttribute("href", pdf.sourceUrl);
  }
});

test("drag, zoom and country selection work on the rendered globe", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/compliance");
  const canvas = page.getByRole("img", { name: "交互式 3D 地球" });
  const zoomIn = page.getByRole("button", { name: "放大" });
  await expect(zoomIn).toBeVisible();
  const marker = page.getByRole("button", { name: /^德国商机标记/ });
  const markerPosition = () => marker.boundingBox().then(bounds => bounds?.x ?? -1);
  await expect(marker).toBeVisible();
  const initial = await markerPosition();
  const box = (await canvas.boundingBox())!;
  const radius = Math.min(box.width, box.height) / 2.48;
  // Use Brittany, clear of the larger numbered Germany pin.
  await canvas.click({ position: { x: box.width / 2 - .16 * radius, y: box.height / 2 - .07 * radius } });
  await expect(page.getByRole("combobox", { name: "搜索国家或地区" })).toHaveValue("法国");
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
  await expect(page.getByRole("combobox", { name: "搜索国家或地区" })).toHaveValue("法国");
});

test("country pins show deduplicated active Twin counts and omit empty markets", async ({ page }) => {
  await page.route("**/api/v1/deals?**", route => route.fulfill({
    json: {
      items: [
        { id: "one", status: "active", destination_market: "Germany" },
        { id: "one", status: "active", destination_market: "DE" },
        { id: "two", status: "active", destination_market: "德国" },
        { id: "three", status: "active", destination_market: "NL" },
        { id: "archived", status: "archived", destination_market: "FR" },
      ],
      total: 3, next_cursor: null,
    },
  }));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/compliance");

  const germany = page.getByRole("button", { name: /^德国商机标记/ });
  await expect(germany).toBeVisible();
  await expect(germany).toHaveText("2");
  await expect(germany).toHaveAttribute("aria-label", /2 个活跃商机/);
  const netherlands = page.getByRole("button", { name: /^荷兰商机标记/ });
  await expect(netherlands).toBeVisible();
  await expect(germany).toHaveAttribute("data-show-count", "false");
  await expect(germany.locator("span")).toBeHidden();
  await expect(germany).toHaveAttribute("title", "德国 · 2 个活跃商机");
  const zoomIn = page.getByRole("button", { name: "放大", exact: true });
  for (let step = 0; step < 3; step++) await zoomIn.click();
  // Close countries remain dots even after the minimum zoom threshold.
  await expect(germany).toHaveAttribute("data-show-count", "false");
  for (let step = 0; step < 6; step++) await zoomIn.click();
  await expect(germany).toHaveAttribute("data-show-count", "true");
  await expect(germany.locator("span")).toBeVisible();
  await expect(netherlands).toHaveAttribute("data-show-count", "true");
  await page.getByRole("button", { name: "缩小", exact: true }).click();
  await page.getByRole("button", { name: "重置视角", exact: true }).click();
  await expect(germany).toHaveAttribute("data-show-count", "false");
  await expect(germany.locator("span")).toBeHidden();
  await expect(page.getByRole("button", { name: /^法国商机标记/ })).toHaveCount(0);
  await germany.click({ position: { x: 20, y: 8 } });
  await expect(page.getByRole("combobox", { name: "搜索国家或地区" })).toHaveValue("德国");
  await expect(page.getByRole("link", { name: "查看商机（2）" })).toHaveAttribute("href", "/twins?country=DE&active=1");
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
  await expect(page.getByText("地球暂不可用，可通过国家选择器筛选。")).toBeVisible();
  await page.getByRole("combobox", { name: "搜索国家或地区" }).fill("法国");
  await page.getByRole("option").filter({ hasText: "法国" }).click();
  await expect(page.getByRole("combobox", { name: "搜索国家或地区" })).toHaveValue("法国");
  await expect(page.getByRole("button", { name: "放大", exact: true })).toHaveCount(0);
});

test("document count previews linked deals and opens the selected Twin", async ({ page }) => {
  const twin = { id: "10000000-0000-4000-8000-000000000001", label: "关联商机 A" };
  await page.route("**/api/v1/compliance/library/references?*", async route => {
    const response = await route.fetch();
    const payload = await response.json();
    if (payload.items.length) payload.items[0].twins = [twin, twin];
    await route.fulfill({ response, json: payload });
  });
  await page.goto("/compliance");
  await expect(page.getByRole("tab", { name: "官方资料", exact: true })).toHaveAttribute("aria-selected", "true");
  const count = page.getByRole("button", { name: /1 笔关联商机/ }).first();
  await count.hover();
  await expect(page.getByRole("tooltip")).toContainText(twin.label);
  await count.click();
  const dialog = page.getByRole("dialog", { name: "关联商机" });
  const dealLink = dialog.getByRole("link", { name: twin.label });
  await expect(dealLink).toHaveCount(1);
  await dealLink.click();
  await expect(page).toHaveURL(new RegExp("/twins/" + twin.id));
});

test("official lists hold back FAQ and lookup portals while keeping publisher PDFs", async ({ page }) => {
  const request = async (country: string, industry: string) => {
    const response = await page.request.get(`/api/v1/compliance/library/references?official=true&country=${country}&industry=${industry}&page_size=50`);
    expect(response.ok()).toBeTruthy();
    return response.json() as Promise<{items: Array<{reference: Entry}>}>;
  };
  const [nl, mo] = await Promise.all([request("NL", "machinery"), request("MO", "electrical")]);
  expect(nl.items.filter(item => item.reference.kind === "pdf")).toHaveLength(5);
  expect(nl.items.some(item => item.reference.title.endsWith("准入查询"))).toBe(false);
  expect(mo.items.some(item => /\/faq(?:[/?]|$)/i.test(item.reference.source[1]))).toBe(false);
});

test("the globe and library use a 35–65 desktop panel split and stack on mobile", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/compliance");
  const globe = page.getByRole("region", { name: "全球市场地球" });
  const library = page.getByRole("region", { name: "合规资料库" });
  const left = (await globe.boundingBox())!;
  const right = (await library.boundingBox())!;
  expect(left.width / (left.width + right.width)).toBeCloseTo(.35, 2);
  expect(Math.abs(left.y - right.y)).toBeLessThan(1);
  await expect(globe).toHaveCSS("border-top-width", "1px");
  await expect(library).toHaveCSS("border-top-width", "1px");
  await page.setViewportSize({ width: 390, height: 844 });
  const upper = (await globe.boundingBox())!;
  const lower = (await library.boundingBox())!;
  expect(lower.y).toBeGreaterThan(upper.y + upper.height);
  await expect.poll(async () => Math.abs((await globe.boundingBox())!.width - (await library.boundingBox())!.width)).toBeLessThan(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});


test("workspace materials keep the industry selector and support unclassified files", async ({ page }) => {
  await page.goto("/compliance");
  await page.getByRole("tab", { name: "工作区资料" }).click();
  const industry = page.getByRole("combobox", { name: "行业" });
  await expect(industry).toHaveValue("全部行业");
  await industry.click();
  const requested = page.waitForRequest(request => request.url().includes("/compliance/library/search?")
    && new URL(request.url()).searchParams.get("industry") === "unclassified");
  await page.getByRole("option", { name: "未分类" }).click();
  await requested;
  await expect(industry).toHaveValue("未分类");
  const input = page.getByRole("searchbox", { name: "搜索合规资料" });
  await input.fill("泵");
  await expect(input).toHaveCSS("outline-style", "none");
});

test("thin official markets show a general customs authority source", async ({ page }) => {
  for (const country of ["AL", "KH", "SM", "VA"]) {
    const response = await page.request.get(`/api/v1/compliance/library/references?official=true&country=${country}&industry=textiles`);
    expect(response.ok()).toBeTruthy();
    const { items } = await response.json();
    expect(items.some((item: { reference: Entry }) => item.reference.scope === "通用贸易手续")).toBe(true);
  }
});
