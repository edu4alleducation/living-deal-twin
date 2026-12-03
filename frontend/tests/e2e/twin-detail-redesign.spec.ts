import { expect, test, type Page } from "@playwright/test";
import type { DealDetail } from "../../src/lib/product-api/types";

const id = "10000000-0000-4000-8000-000000000001";
const detailPath = `/api/v1/deals/${id}`;
const openPanel = async (page: Page, name: string) => {
  const button = page.getByRole("group", { name: "商机分身关联图" }).getByRole("button", { name, exact: true });
  await button.focus();
  await button.press("Enter");
};

test.use({ viewport: { width: 1602, height: 982 }, contextOptions: { reducedMotion: "reduce" } });

test("keeps the context and card fixed while requirements expand with conditions and right chevrons", async ({ page }) => {
  const response = await page.request.get(detailPath);
  const deal = await response.json() as DealDetail;
  deal.requirements[0].test_conditions = ["110 psi net pressure"];
  await page.route(url => url.pathname === detailPath, route => route.fulfill({ json: deal }));
  await page.goto(`/twins/${id}?panel=requirements`);
  const region = page.getByRole("region", { name: "产品适配", exact: true });
  await expect(region).toBeVisible();
  const company = page.getByRole("button", { name: "查看交易方资料", exact: true });
  await expect(company).toBeVisible();
  const heading = await page.getByRole("heading", { level: 1 }).boundingBox();
  const companyBox = await company.boundingBox();
  expect(companyBox!.y).toBeGreaterThan(heading!.y + heading!.height);
  await expect(page.locator("[data-node]")).toHaveCount(4);
  for (const label of ["产品适配", "风险", "合规", "证据档案"]) {
    await expect(page.locator("[data-node]").getByText(label, { exact: true })).toBeVisible();
  }
  const row = region.locator(`[data-requirement-id="${deal.requirements[0].id}"]`);
  const toggle = row.locator("[data-panel-toggle]");
  await expect(row.getByText(/110 psi net pressure/)).toBeHidden();
  const frame = await page.locator("#twin-inspector").boundingBox();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(row.getByText(/110 psi net pressure/)).toBeVisible();
  const expandedFrame = await page.locator("#twin-inspector").boundingBox();
  expect(expandedFrame!.height).toBeCloseTo(frame!.height, 0);
  expect(expandedFrame!.y).toBeCloseTo(frame!.y, 0);
  const chevron = await toggle.locator("svg").last().boundingBox();
  const rowBox = await toggle.boundingBox();
  expect(chevron!.x).toBeGreaterThan(rowBox!.x + rowBox!.width * .9);
  await toggle.press("Enter");
  await expect(row.getByText(/110 psi net pressure/)).toBeHidden();
});

test("keeps human checks visible beside flagged checks and opens actual source evidence without boxed excerpts", async ({ page }) => {
  const response = await page.request.get(detailPath);
  const deal = await response.json() as DealDetail;
  const template = deal.findings[0];
  const source = template.evidence_ids?.[0] ?? deal.requirements[0].clause_evidence_id!;
  const newsId = "00000000-0000-4000-8000-000000000971";
  const identityId = "00000000-0000-4000-8000-000000000972";
  const cleanId = "00000000-0000-4000-8000-000000000973";
  const changed = (findingId: string, key: string, kind: string, status: typeof template.status, explanation: string) => ({
    ...template, id: findingId, check_key: key, kind, status, explanation,
    requirement_id: null, freshness: "current" as const, is_current: true,
    evidence_ids: [source], provider_response_evidence_id: null,
    zhihu_search_evidence_id: key === "adverse_news" ? source : null,
  });
  deal.findings = [
    ...deal.findings.filter(item => item.requirement_id),
    changed(newsId, "adverse_news", "adverse_news", "unresolved", "发现同名线索，需核对来源主体。"),
    changed(identityId, "counterparty_identity", "identity", "unresolved", "请补充买方注册编号或 LEI。"),
    changed(cleanId, "counterparty_screening", "screening", "met", "未发现候选匹配。"),
  ];
  await page.route(url => url.pathname === detailPath, route => route.fulfill({ json: deal }));
  const deliveryResponse = await page.request.get(`${detailPath}/delivery`);
  const delivery = await deliveryResponse.json();
  delivery.packet = { ...delivery.packet, items: [{
    ...(delivery.packet?.items?.[0] ?? {}), finding_id: newsId, label: "知乎负面新闻 · 买方企业",
    explanation: "发现同名线索，需核对来源主体。", news_search: {
      subject: "Example buyer", completed_queries: 2, total_queries: 2,
      leads: [{ evidence_id: source, publisher: "example.org", title: "Recorded source title", excerpt: "Recorded source excerpt." }],
    },
  }] };
  await page.route(url => url.pathname === `${detailPath}/delivery`, route => route.fulfill({ json: delivery }));
  await page.goto(`/twins/${id}?panel=risks`);
  const region = page.getByRole("region", { name: "风险", exact: true });
  await expect(region.getByRole("heading", { name: "需关注", exact: true })).toBeVisible();
  await expect(region.getByRole("heading", { name: "未发现问题", exact: true })).toBeVisible();
  const human = region.locator(`[data-finding-id="${identityId}"]`);
  await expect(human).toBeVisible();
  await expect(human).toContainText("待处理");
  const clean = region.locator(`[data-finding-id="${cleanId}"]`);
  await expect(clean).toBeVisible();
  await expect(clean).not.toContainText("待处理");
  const news = region.locator(`[data-finding-id="${newsId}"]`);
  const toggle = news.locator("[data-panel-toggle]");
  const before = await toggle.boundingBox();
  await toggle.click();
  await expect(news.getByText("Recorded source excerpt.", { exact: true })).toBeVisible();
  const after = await toggle.boundingBox();
  expect(after!.height).toBeCloseTo(before!.height, 0);
  await expect(news.getByRole("button", { name: "Recorded source title", exact: true })).toHaveCSS("color", "rgb(7, 131, 255)");
  await news.getByRole("button", { name: "Recorded source title", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("evidence rows expose the existing excerpt and fit the card on small screens", async ({ page }) => {
  await page.goto(`/twins/${id}`);
  const region = page.getByRole("region", { name: /^证据档案/ });
  const toggle = region.locator("[data-panel-toggle]").first();
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(region.getByRole("button", { name: /查看原文/ }).first()).toBeVisible();
  for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await openPanel(page, "查看产品适配判断");
    await openPanel(page, "查看证据");
    const last = region.locator("[data-panel-toggle]").last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
  }
});

test("all three tabs share identical header geometry and card frame styling", async ({ page }, testInfo) => {
  await page.goto(`/twins/${id}`);
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toBeVisible();
  const header = page.locator("header").filter({ has: heading });
  const nav = page.getByRole("navigation", { name: "商机详情" });
  const inspectHeader = async () => ({
    header: await header.boundingBox(),
    nav: await nav.boundingBox(),
    titleFont: await heading.evaluate(el => getComputedStyle(el).font),
    companyFont: await page.getByRole("button", { name: "查看交易方资料", exact: true }).evaluate(el => getComputedStyle(el).font),
    tabFonts: await nav.getByRole("button").evaluateAll(els => els.map(el => getComputedStyle(el).font)),
  });
  const inspectFrame = async (selector: string) => page.locator(selector).first().evaluate(el => {
    const style = getComputedStyle(el);
    const corner = getComputedStyle(el, "::before");
    return { border: style.border, radius: style.borderRadius, background: style.backgroundImage,
      cornerColor: corner.borderTopColor, cornerWidth: corner.borderTopWidth,
      cornerSize: [corner.width, corner.height] };
  });
  const sharedHeader = await inspectHeader();
  const overviewFrame = await inspectFrame("#twin-inspector");
  for (const name of ["报价与交付", "商机进展", "概览"]) {
    await nav.getByRole("button", { name, exact: true }).click();
    await expect.poll(inspectHeader).toEqual(sharedHeader);
    if (name !== "概览") {
      const frame = page.locator('[class*="twin-card-frame_frame"]').first();
      await expect(frame).toBeVisible();
      expect(await inspectFrame('[class*="twin-card-frame_frame"]')).toEqual(overviewFrame);
    }
    await page.mouse.move(1450, 20);
    await page.screenshot({ path: testInfo.outputPath(`shared-header-${name}.png`) });
  }
});
