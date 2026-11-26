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
  await expect(page.getByRole("combobox", { name: "按商业阶段筛选" })).toBeVisible();
  await expect(page.getByLabel("加载中")).toBeVisible();

  releaseDeals();
  await expect(page.getByRole("link", { name: /P100/ }).first()).toBeVisible();
});

test("product overview defers document and claim reads until their tabs open", async ({ page }) => {
  const detailRequests: string[] = [];
  await page.route(/\/api\/v1\/claims\?/, (route) => route.fulfill({ json: { items: [], next_cursor: null } }));
  page.on("request", (request) => {
    if (/\/api\/v1\/(documents|claims)\?/.test(request.url())) detailRequests.push(request.url());
  });

  await page.goto("/knowledge/products/00000000-0000-4000-8000-000000000012");
  await expect(page.getByRole("heading", { name: "产品概览", exact: true })).toBeVisible();
  expect(detailRequests).toEqual([]);
  const acceptedFactsCard = page.getByText("已接受事实", { exact: true }).locator("..");
  await expect(acceptedFactsCard).toContainText("—");

  await page.getByRole("tab", { name: "规格", exact: true }).click();
  await expect.poll(() => detailRequests.filter((url) => url.includes("/claims?")).length).toBe(1);
  expect(detailRequests.some((url) => url.includes("/documents?"))).toBeFalsy();
  await page.getByRole("tab", { name: "概览", exact: true }).click();
  await expect(acceptedFactsCard).toContainText("0");

  await page.getByRole("tab", { name: "资料", exact: true }).click();
  await expect.poll(() => detailRequests.filter((url) => url.includes("/documents?")).length).toBe(1);
});

test("backend company overview uses the knowledge response without a detail read", async ({ page }) => {
  let companyRequested = false;
  await page.route("**/api/v1/session", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "x-data-source": "backend" } });
  });
  await page.route("**/api/v1/knowledge", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "x-data-source": "backend" } });
  });
  await page.route(/\/api\/v1\/companies\/[^/?]+$/, async (route) => {
    companyRequested = true;
    await route.fulfill({ status: 500, json: { error: { message: "unexpected company detail read" } } });
  });

  await page.goto("/knowledge");
  await expect(page.getByRole("heading", { name: "产品列表", exact: true })).toBeVisible();
  expect(companyRequested).toBeFalsy();
});
