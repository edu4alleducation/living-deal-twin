import { expect, test } from "@playwright/test";

test("collection shells stay visible while the first page is loading", async ({ page }) => {
  let releaseDeals!: () => void;
  const dealsReleased = new Promise<void>((resolve) => { releaseDeals = resolve; });
  await page.route(/\/api\/v1\/deals(?:\?.*)?$/, async (route) => {
    await dealsReleased;
    await route.continue();
  });

  await page.goto("/twins");
  await expect(page.getByRole("heading", { name: "商机分身", exact: true })).toBeVisible();
  await expect(page.getByPlaceholder("搜索买方、产品或机会")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "按阶段筛选" })).toBeVisible();
  await expect(page.getByLabel("加载中")).toBeVisible();

  releaseDeals();
  await expect(page.getByRole("link", { name: /P100/ }).first()).toBeVisible();
});

test("twin pages replace cursor pages, expose counts, and reset on filters", async ({ page }) => {
  await page.route(/\/api\/v1\/deals(?:\?.*)?$/, async (route) => {
    // Seed the mocked list from a valid fixture request; "page-two" is a test-only cursor.
    const seedUrl = new URL(route.request().url());
    seedUrl.searchParams.delete("cursor");
    const response = await route.fetch({ url: seedUrl.href });
    const body = await response.json() as { items: Array<Record<string, unknown>>; next_cursor: string | null; total?: number };
    const url = new URL(route.request().url());
    const base = body.items[0] ?? {
      id: "10000000-0000-4000-8000-000000000001",
      title: "测试商机",
      revision: 1,
      status: "active",
      updated_at: "2026-11-26T00:00:00Z",
      counterparty_name: null,
      commercial_stage: "evaluating",
      recommendation_state: "investigate",
      next_action: null,
      active_jobs: [],
    };
    const syntheticItems = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({
      ...base,
      id: `10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      title: `${prefix} ${index + 1}`,
    }));
    if (url.searchParams.has("q")) {
      await route.fulfill({ response, json: { ...body, items: syntheticItems("筛选结果", 3), next_cursor: null, total: 3 } });
      return;
    }
    const pageTwo = url.searchParams.get("cursor") === "page-two";
    await route.fulfill({ response, json: { ...body, items: syntheticItems(pageTwo ? "第二页商机" : "第一页商机", pageTwo ? 7 : 10), next_cursor: pageTwo ? null : "page-two", total: 17 } });
  });

  await page.goto("/twins");
  const deals = page.getByRole("region", { name: "商机列表", exact: true });
  const dealTitles = deals.getByRole("heading", { level: 3 });
  await expect(page.getByText("显示 1–10 条，共 17 条", { exact: true })).toBeVisible();
  await expect(page.getByText("1 / 2", { exact: true })).toBeVisible();
  await expect(dealTitles).toHaveCount(10);
  await expect(page.getByRole("button", { name: "上一页", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(page.getByText("显示 11–17 条，共 17 条", { exact: true })).toBeVisible();
  await expect(page.getByText("2 / 2", { exact: true })).toBeVisible();
  await expect(dealTitles).toHaveCount(7);
  await expect(dealTitles.filter({ hasText: /^第二页商机 1$/ })).toBeVisible();
  await expect(dealTitles.filter({ hasText: /^第一页商机 1$/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "上一页", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "上一页", exact: true }).click();
  await expect(page.getByText("显示 1–10 条，共 17 条", { exact: true })).toBeVisible();
  await expect(dealTitles).toHaveCount(10);

  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(page.getByText("显示 11–17 条，共 17 条", { exact: true })).toBeVisible();
  await page.getByPlaceholder("搜索买方、产品或机会").fill("筛选");
  await expect(page.getByText("显示 1–3 条，共 3 条", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "上一页", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "下一页", exact: true })).toHaveCount(0);
  await expect(dealTitles).toHaveCount(3);
});

test("company pages use replacement navigation and counted filter results", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 550 });
  await page.route(/\/api\/v1\/companies(?:\?.*)?$/, async (route) => {
    // Seed the mocked list from a valid fixture request; "page-two" is a test-only cursor.
    const seedUrl = new URL(route.request().url());
    seedUrl.searchParams.delete("cursor");
    const response = await route.fetch({ url: seedUrl.href });
    const body = await response.json() as { items: Array<Record<string, unknown>>; next_cursor: string | null; total?: number };
    const url = new URL(route.request().url());
    const base = body.items[0] ?? {
      id: "20000000-0000-4000-8000-000000000001",
      legal_name: "测试公司",
      jurisdiction: "DE",
      description: "测试公司简介。",
      knowledge_revision: 1,
    };
    const syntheticItems = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({
      ...base,
      id: `20000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      legal_name: `${prefix} ${index + 1}`,
    }));
    if (url.searchParams.has("q")) {
      await route.fulfill({ response, json: { ...body, items: syntheticItems("筛选公司", 3), next_cursor: null, total: 3 } });
      return;
    }
    const pageTwo = url.searchParams.get("cursor") === "page-two";
    await route.fulfill({ response, json: { ...body, items: syntheticItems(pageTwo ? "第二页公司" : "第一页公司", pageTwo ? 7 : 10), next_cursor: pageTwo ? null : "page-two", total: 17 } });
  });

  await page.route("**/api/v1/companies/20000000-0000-4000-8000-000000000007", async (route) => {
    const response = await route.fetch({ url: new URL("/api/v1/companies/00000000-0000-4000-8000-000000000011", route.request().url()).href });
    await route.fulfill({ response, json: {
      ...(await response.json()), id: "20000000-0000-4000-8000-000000000007", legal_name: "第二页公司 7",
    } });
  });

  await page.goto("/companies");
  const companyList = page.getByRole("region", { name: "公司列表", exact: true });
  const companyRows = companyList.locator('button[aria-haspopup="dialog"]');
  await expect(page.getByText("显示 1–10 条，共 17 条", { exact: true })).toBeVisible();
  await expect(companyRows).toHaveCount(10);
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(page.getByText("显示 11–17 条，共 17 条", { exact: true })).toBeVisible();
  await expect(companyRows).toHaveCount(7);
  await expect(page.getByRole("button", { name: "上一页", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: /第一页公司 1/ })).toHaveCount(0);
  const lastCompany = companyList.getByRole("button", { name: "第二页公司 7", exact: true });
  await lastCompany.scrollIntoViewIfNeeded();
  const scrollTop = await companyList.evaluate(element => element.scrollTop);
  expect(scrollTop).toBeGreaterThan(0);
  await lastCompany.click();
  const drawer = page.getByRole("dialog", { name: "第二页公司 7", exact: true });
  await expect(drawer.getByRole("heading", { name: "第二页公司 7", exact: true })).toBeVisible();
  await drawer.getByRole("button", { name: "关闭伙伴详情" }).click();
  await expect(lastCompany).toBeFocused();
  await expect(page.getByText("显示 11–17 条，共 17 条", { exact: true })).toBeVisible();
  expect(await companyList.evaluate(element => element.scrollTop)).toBe(scrollTop);

  await page.getByPlaceholder("搜索公司名称").fill("筛选");
  await expect(page.getByText("显示 1–3 条，共 3 条", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "上一页", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "下一页", exact: true })).toHaveCount(0);
  await expect(companyRows).toHaveCount(3);
});

test("company profile related twins replace cursor pages and reset on status", async ({ page }) => {
  await page.route(/\/api\/v1\/deals\?.*company_id=/, async (route) => {
    // Seed the mocked list from a valid fixture request; "page-two" is a test-only cursor.
    const seedUrl = new URL(route.request().url());
    seedUrl.searchParams.delete("cursor");
    const response = await route.fetch({ url: seedUrl.href });
    const body = await response.json() as { items: Array<Record<string, unknown>>; next_cursor: string | null; total?: number };
    const url = new URL(route.request().url());
    const base = body.items[0] ?? {
      id: "30000000-0000-4000-8000-000000000001",
      title: "测试相关 Twin",
      revision: 1,
      status: "active",
      updated_at: "2026-11-26T00:00:00Z",
      counterparty_name: null,
      commercial_stage: "evaluating",
      recommendation_state: "investigate",
      next_action: null,
      active_jobs: [],
    };
    const syntheticItems = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({
      ...base,
      id: `30000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      title: `${prefix} ${index + 1}`,
    }));
    const archived = url.searchParams.get("status") === "archived";
    const pageTwo = url.searchParams.get("cursor") === "page-two";
    await route.fulfill({
      response,
      json: archived
        ? { ...body, items: syntheticItems("筛选后相关 Twin", 3), next_cursor: null, total: 3 }
        : { ...body, items: syntheticItems(pageTwo ? "第二页相关 Twin" : "第一页相关 Twin", pageTwo ? 7 : 10), next_cursor: pageTwo ? null : "page-two", total: 17 },
    });
  });

  await page.goto("/companies/00000000-0000-4000-8000-000000000011");
  await expect(page.getByRole("heading", { name: "相关商机", exact: true })).toBeVisible();
  const dealLinks = page.locator('a[href^="/twins/"]');
  await expect(page.getByText("显示 1–10 条，共 17 条", { exact: true })).toBeVisible();
  await expect(dealLinks).toHaveCount(10);
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(page.getByText("显示 11–17 条，共 17 条", { exact: true })).toBeVisible();
  await expect(dealLinks).toHaveCount(7);
  await expect(page.getByRole("link", { name: /第二页相关 Twin 1/ })).toBeVisible();

  await page.getByRole("button", { name: "已归档", exact: true }).click();
  const relatedDeals = page.getByRole("region", { name: "相关商机" });
  await expect(relatedDeals.getByText("3 条商机", { exact: true })).toBeVisible();
  await expect(relatedDeals.getByRole("navigation", { name: "相关商机分页" })).toHaveCount(0);
  await expect(dealLinks).toHaveCount(3);
  await expect(page.getByRole("link", { name: /第二页相关 Twin 1/ })).toHaveCount(0);
});

test("product overview renders before its knowledge counts and reuses the tab data", async ({ page }) => {
  let releaseDetails!: () => void;
  const detailsReleased = new Promise<void>((resolve) => { releaseDetails = resolve; });
  const detailRequests = { documents: 0, claims: 0 };
  await page.route(/\/api\/v1\/(documents|claims)\?/, async (route) => {
    const resource = new URL(route.request().url()).pathname.endsWith("/documents") ? "documents" : "claims";
    detailRequests[resource]++;
    await detailsReleased;
    await route.continue();
  });

  const acceptedFactsCount = page.getByText("已接受事实", { exact: true }).locator("..").locator("dd");
  try {
    await page.goto("/knowledge/products/00000000-0000-4000-8000-000000000012");
    const overview = page.getByRole("tabpanel", { name: "概览" });
    await expect(overview.getByRole("heading", { name: "产品规格", exact: true })).toBeVisible();
    await expect(overview.getByText("110 m³/h", { exact: true })).toBeVisible();
    await expect(acceptedFactsCount).toHaveText("—");
    await expect.poll(() => detailRequests).toEqual({ documents: 1, claims: 1 });
  } finally {
    releaseDetails();
  }

  await expect(acceptedFactsCount).toHaveText("1");
  await page.getByRole("tab", { name: "规格", exact: true }).click();
  await expect(page.getByRole("table", { name: "已接受事实" })).toContainText("110");
  await page.getByRole("tab", { name: "资料", exact: true }).click();
  await expect(page.getByText("P100 产品规格书", { exact: true })).toBeVisible();
  expect(detailRequests).toEqual({ documents: 1, claims: 1 });
});

test("backend company overview renders the catalogue before loading company identifiers", async ({ page }) => {
  let releaseCompany!: () => void;
  const companyReleased = new Promise<void>((resolve) => { releaseCompany = resolve; });
  const companyRequests: string[] = [];
  await page.route("**/api/v1/session", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "x-data-source": "backend" } });
  });
  await page.route("**/api/v1/knowledge", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "x-data-source": "backend" } });
  });
  await page.route(/\/api\/v1\/companies\/[^/?]+$/, async (route) => {
    companyRequests.push(new URL(route.request().url()).pathname);
    await companyReleased;
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), "x-data-source": "backend" },
      json: { ...await response.json(), identifiers: [{ scheme: "注册编号", value: "PROFILE-123" }] },
    });
  });

  try {
    await page.goto("/knowledge");
    await expect(page.getByRole("heading", { name: "华源流体设备", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: /打开 P100 .*产品详情/ })).toBeVisible();
    await expect(page.getByText("注册编号 · PROFILE-123", { exact: true })).toHaveCount(0);
    await expect.poll(() => companyRequests.length).toBe(1);
  } finally {
    releaseCompany();
  }
  await expect(page.getByText("注册编号 · PROFILE-123", { exact: true })).toBeVisible();
  expect(companyRequests).toHaveLength(1);
});
