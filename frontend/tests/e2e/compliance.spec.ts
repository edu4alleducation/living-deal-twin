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

test.beforeEach(async ({ page }) => {
  await page.route("**/api/v1/compliance/*/*", (route) => {
    const [, market, industry] = new URL(route.request().url()).pathname.split("/").slice(-3);
    return route.fulfill({ json: { entries: baseline.entries[`${market}:${industry}`], reviewedOn: baseline.reviewedOn } });
  });
});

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

test("the standalone library browses official sources by market and industry", async ({ page }) => {
  await page.goto("/compliance");
  await expect(page.getByRole("link", { name: "全球合规" }).first()).toHaveAttribute("aria-current", "page");
  const library = page.getByRole("region", { name: "德国" });
  await expect(library).toBeVisible();
  await library.getByText("进口申报与 EORI", { exact: true }).click();
  await expect(library.getByRole("link", { name: "欧盟委员会 · EORI" })).toHaveAttribute("href", /taxation-customs\.ec\.europa\.eu/);

  const search = page.getByRole("combobox", { name: "搜索国家或地区" });
  await search.fill("Macau");
  await search.press("ArrowDown");
  await search.press("Enter");
  await expect(page.getByRole("heading", { name: "中国澳门", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "电气设备" }).click();
  await expect(page.getByText("受管制无线电通信器材")).toBeVisible();

  await search.fill("Timor");
  await page.getByRole("option", { name: /Timor-Leste/ }).click();
  await expect(page.getByRole("heading", { name: "东帝汶", exact: true })).toBeVisible();
  await expect(page.getByText("商业货物进口申报")).toBeVisible();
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
  await expect(page.getByRole("heading", { name: "法国", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "放大" }).click();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 110, box.y + box.height / 2 + 10, { steps: 6 });
  await page.mouse.up();
  await page.getByRole("button", { name: "重置视角" }).click();
  await expect(page.getByRole("heading", { name: "法国", exact: true })).toBeVisible();
});
