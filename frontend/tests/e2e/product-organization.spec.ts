import { expect, test } from "@playwright/test";
import path from "node:path";

const productId = "00000000-0000-4000-8000-000000000012";

test("company folders stay in their own tab beside the company profile", async ({ page }) => {
  const session = await (await page.request.get("/api/v1/session")).json();
  await page.route("**/api/v1/knowledge", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "x-data-source": "backend" } });
  });
  await page.route("**/api/v1/session", route => route.fulfill({
    json: { ...session, role: "owner" }, headers: { "x-data-source": "backend" },
  }));
  await page.route("**/api/v1/files/company/*", route => route.fulfill({ json: { files: [], folders: [] } }));
  await page.route("**/api/v1/files/company/*/risk", route => route.fulfill({
    json: { files: [], folders: [{ id: "internal-risk", name: "内部材料", parent_id: null }] },
  }));
  await page.route("**/api/v1/files?folder_id=internal-risk", route => route.fulfill({ json: { files: [], folders: [] } }));
  await page.goto("/knowledge");
  const profile = page.getByRole("complementary", { name: "公司档案" });
  const products = page.getByRole("tab", { name: "产品目录", exact: true });
  const files = page.getByRole("tab", { name: "公司文件", exact: true });

  await expect(profile).toBeVisible();
  await expect(products).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "风险资料", exact: true })).toHaveCount(0);

  await products.focus();
  await products.press("ArrowRight");
  await expect(files).toBeFocused();
  await expect(files).toHaveAttribute("aria-selected", "true");
  const panel = page.getByRole("tabpanel", { name: "公司文件" });
  await expect(panel.getByRole("button", { name: "上传 PDF" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "新建文件夹" })).toHaveCount(0);
  await expect(panel.getByRole("textbox", { name: "文件夹名称" })).toHaveCount(0);
  await panel.getByRole("button", { name: "风险资料", exact: true }).click();
  await panel.getByRole("button", { name: "内部材料", exact: true }).click();
  const breadcrumbs = panel.getByRole("navigation", { name: "文件夹路径" });
  await expect(breadcrumbs.getByRole("button", { name: "内部材料" })).toHaveAttribute("aria-current", "location");
  await expect(panel.getByText("此文件夹暂无文件。")).toBeVisible();
  await expect(page).toHaveURL(/\/knowledge$/);
  await expect(profile).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "搜索产品" })).toHaveCount(0);

  await files.press("Home");
  await expect(products).toBeFocused();
  await expect(page.getByRole("searchbox", { name: "搜索产品" })).toBeVisible();
  await products.press("ArrowRight");
  await expect(breadcrumbs.getByRole("button", { name: "内部材料" })).toBeVisible();
  await breadcrumbs.getByRole("button", { name: "公司文件", exact: true }).click();
  await expect(panel.getByRole("button", { name: "产品资料", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

test("company catalogue opens a drawer with product evidence and restores the filtered catalogue", async ({ page }) => {
  await page.request.get("/api/v1/session");
  await page.goto("/knowledge");
  await expect(page.getByRole("heading", { name: "华源流体设备", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: "产品目录", exact: true })).toBeVisible();

  await expect(page.getByRole("searchbox", { name: "搜索产品" })).toBeVisible();
  await page.getByRole("searchbox", { name: "搜索产品" }).fill("zz-no-product");
  await expect(page.getByRole("link", { name: /打开 P100 .*产品详情/ })).toHaveCount(0);
  await page.getByRole("searchbox", { name: "搜索产品" }).fill("P100");

  const productLink = page.getByRole("link", { name: /打开 P100 .*产品详情/ });
  await expect(productLink).toBeVisible();
  const profileName = page.getByRole("heading", { name: "华源流体设备", exact: true });
  const profileSize = await profileName.evaluate(element => parseFloat(getComputedStyle(element).fontSize));
  const productSize = await productLink.getByRole("heading").evaluate(element => parseFloat(getComputedStyle(element).fontSize));
  expect(profileSize).toBeGreaterThan(productSize);
  await productLink.click();

  const drawer = page.getByRole("dialog", { name: /P100 .*工业离心泵/ });
  await expect(drawer).toBeVisible();
  await expect(page).toHaveURL(/\/knowledge$/);
  await expect(drawer.getByRole("tab")).toHaveCount(2);
  const detailsTab = drawer.getByRole("tab", { name: "详情", exact: true });
  const sourcesTab = drawer.getByRole("tab", { name: "来源", exact: true });
  await expect(detailsTab).toHaveAttribute("aria-selected", "true");
  await expect(drawer.getByText("110 m³/h", { exact: true })).toBeVisible();
  await expect(drawer.getByText("P100 产品规格书", { exact: true })).toHaveCount(0);
  await expect(drawer.getByText(/知识版本|制造商：/)).toHaveCount(0);
  await expect(drawer.getByText("正在读取规格来源…", { exact: true })).toHaveCount(0);
  await expect(drawer.getByRole("button", { name: "查看规格来源", exact: true })).toHaveCount(0);

  const viewport = page.viewportSize()!;
  await expect.poll(async () => {
    const position = await drawer.boundingBox();
    return position ? position.x + position.width : 0;
  }).toBeCloseTo(viewport.width, 0);
  const box = await drawer.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBe(0);
  expect(box!.height).toBe(viewport.height);

  await drawer.getByRole("button", { name: "额定流量的来源", exact: true }).click();
  await expect(drawer.locator("blockquote").first()).toContainText("110");

  await detailsTab.focus();
  await detailsTab.press("ArrowRight");
  await expect(sourcesTab).toBeFocused();
  await expect(sourcesTab).toHaveAttribute("aria-selected", "true");
  await expect(drawer.getByText("P100 产品规格书", { exact: true })).toBeVisible();
  await expect(drawer.getByRole("button", { name: "上传 PDF", exact: true })).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await drawer.getByRole("button", { name: "上传 PDF", exact: true }).click();
  await (await chooser).setFiles({
    name: "P100-drawer-test.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\n% isolated drawer fixture test\n%%EOF"),
  });
  await expect(drawer.locator("summary").filter({ hasText: /待复核/ })).toBeVisible({ timeout: 15000 });
  await expect(sourcesTab).toHaveAttribute("aria-selected", "true");

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await drawer.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  const mobileBox = await drawer.boundingBox();
  expect(mobileBox!.width).toBe(390);
  expect(mobileBox!.height).toBe(844);
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(productLink).toBeFocused();
  await expect(page.getByRole("searchbox", { name: "搜索产品" })).toHaveValue("P100");
});

for (const [value, unit] of [["119.7", "m3/h"], ["1100", "m3/h"], ["110", "m3/s"]]) {
  test(`drawer keeps ${value} ${unit} separate from the accepted 110 m³/h source`, async ({ page }) => {
    await page.route("**/api/v1/knowledge", async route => {
      const response = await route.fetch();
      const data = await response.json();
      data.products[0].attributes = [
        { name: "rated_flow", value, unit },
        { name: "material", value: "Stainless steel casing with a long service description", unit: null },
      ];
      await route.fulfill({ response, json: data });
    });
    await page.goto("/knowledge");
    await page.getByRole("link", { name: /打开 P100 .*产品详情/ }).click();
    const drawer = page.getByRole("dialog", { name: /P100/ });
    await expect(drawer.getByText(`${value} ${unit === "m3/h" ? "m³/h" : unit}`, { exact: true })).toBeVisible();
    await expect(drawer.getByText("Stainless steel casing with a long service description", { exact: true })).toBeVisible();
    // The accepted fixture fact is 110 m³/h; different values or units need their own source.
    await expect(drawer.getByRole("button", { name: "额定流量的来源", exact: true })).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await drawer.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  });

}

test("reviewed product citations expose the actual filename and page", async ({ page }) => {
  const session = await (await page.request.get("/api/v1/session")).json();
  await page.route("**/api/v1/session", route => route.fulfill({
    json: { ...session, role: "owner" }, headers: { "x-data-source": "backend" },
  }));
  await page.route("**/api/v1/knowledge", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "x-data-source": "backend" } });
  });
  await page.route(/\/api\/v1\/(documents|claims)\?/, route => route.fulfill({
    json: { items: route.request().url().includes("/documents?") ? [
      { id: "current-document", filename: "Shared-name.pdf", version: 2, created_at: "2026-12-02T00:00:00Z" },
    ] : [], next_cursor: null }, headers: { "x-data-source": "backend" },
  }));
  await page.route(`**/api/v1/workspace/records/product/${productId}`, route => route.fulfill({
    json: {
      id: productId, name: "P100 工业离心泵", sku: "P100", manufacturer_id: "00000000-0000-4000-8000-000000000010",
      revision: 1, fields: {},
      files: [
        { id: "reviewed-file", filename: "P100-technical-manual.pdf", url: "/api/v1/files/reviewed-file/download" },
        { id: "uncited-file", filename: "Shared-name.pdf", url: "/api/v1/files/uncited-file/download" },
      ],
      sources: [{ field: "rated_flow", value: "110 m³/h", file_id: "reviewed-file", page: 2, quote: "Rated flow is 110 m³/h." }],
    }, headers: { "x-data-source": "backend" },
  }));
  await page.goto("/knowledge");
  await page.getByRole("link", { name: /打开 P100 .*产品详情/ }).click();
  const drawer = page.getByRole("dialog", { name: /P100/ });
  await drawer.getByRole("button", { name: "额定流量的来源", exact: true }).click();
  await expect(drawer.getByRole("link", { name: "P100-technical-manual.pdf · 第 2 页", exact: true }))
    .toHaveAttribute("href", "/api/v1/files/reviewed-file/download#page=2");
  await expect(drawer.locator("blockquote")).toContainText("Rated flow is 110 m³/h.");
  await drawer.getByRole("tab", { name: "来源", exact: true }).click();
  await expect(drawer.getByRole("link", { name: "P100-technical-manual.pdf", exact: true })).toBeVisible();
  await expect(drawer.getByRole("link", { name: "Shared-name.pdf", exact: true }))
    .toHaveAttribute("href", "/api/v1/files/uncited-file/download");
});

test("a source read failure keeps specs usable and can be retried", async ({ page }) => {
  let failDocuments = true;
  await page.route(/\/api\/v1\/documents\?/, async route => {
    if (failDocuments) {
      await route.fulfill({ status: 503, json: { error: { code: "temporarily_unavailable", message: "产品来源暂时不可用" } } });
    } else await route.continue();
  });
  await page.goto("/knowledge");
  await page.getByRole("link", { name: /打开 P100 .*产品详情/ }).click();
  const drawer = page.getByRole("dialog", { name: /P100/ });
  await expect(drawer.getByText("110 m³/h", { exact: true })).toBeVisible();
  await drawer.getByRole("tab", { name: "来源", exact: true }).click();
  await expect(drawer.getByText("产品来源暂时不可用", { exact: true })).toBeVisible();
  failDocuments = false;
  await drawer.getByRole("button", { name: "重试", exact: true }).click();
  await expect(drawer.getByText("P100 产品规格书", { exact: true })).toBeVisible();
});

test("product detail supports direct URLs and reports unknown product IDs", async ({ page }) => {
  await page.goto("/knowledge/products/" + productId);
  await expect(page.getByRole("heading", { name: /P100 .*工业离心泵/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "返回公司总览", exact: true })).toBeVisible();

  await page.goto("/knowledge/products/00000000-0000-4000-8000-000000009999");
  await expect(page.getByRole("heading", { name: "找不到这个产品", exact: true })).toBeVisible();
  await expect(page.getByText(/不存在，或者已经不属于当前工作区/)).toBeVisible();
  await page.getByLabel("找不到这个产品").getByRole("link", { name: "返回公司总览", exact: true }).click();
  await expect(page).toHaveURL(/\/knowledge$/);
  await expect(page.getByRole("heading", { name: "华源流体设备", exact: true })).toBeVisible();
});

test("the company profile edits its description while keeping hidden fields intact", async ({ page }) => {
  const session = await (await page.request.get("/api/v1/session")).json();
  const knowledge = await (await page.request.get("/api/v1/knowledge")).json();
  let savedDescription = "生产工业泵与消防供水设备";
  await page.route("**/api/v1/session", route => route.fulfill({
    json: { ...session, role: "owner" }, headers: { "x-data-source": "backend" },
  }));
  await page.route("**/api/v1/knowledge", route => route.fulfill({
    json: { ...knowledge, manufacturer: {
      ...knowledge.manufacturer,
      description: savedDescription,
      profile_details: { market: { value: "荷兰" }, language: { value: "中文、英语" } },
    } },
    headers: { "x-data-source": "backend" },
  }));
  await page.route("**/api/v1/workspace/records/company/*", route => route.fulfill({ json: {
    id: route.request().url().split("/").at(-1), revision: 1, name: "华润消防设备",
    jurisdiction: "CN", description: "生产工业泵与消防供水设备",
    fields: { industry: "消防设备", market: "荷兰", language: "中文、英语" },
  } }));
  await page.route("**/api/v1/workspace/records/company", route => {
    const body = route.request().postDataJSON();
    expect(body.description).toBe("生产工业泵、消防供水设备与控制柜");
    expect(body.fields).toEqual({ website: "https://example.test" });
    expect(body.clear_fields).toEqual([]);
    savedDescription = body.description;
    return route.fulfill({ json: { ...body, revision: 2 } });
  });
  await page.goto("/knowledge");
  const profile = page.getByRole("complementary", { name: "公司档案" });
  await expect(profile.getByText(/主要市场|业务语言/)).toHaveCount(0);
  const description = profile.getByText("生产工业泵与消防供水设备", { exact: true });
  await expect(description).toHaveCSS("font-weight", "400");
  await expect(profile.getByText("公司简介", { exact: true })).toHaveCSS("font-weight", "400");
  await profile.getByRole("button", { name: "编辑公司资料", exact: true }).click();
  await expect(profile.getByText(/主要市场|业务语言/)).toHaveCount(0);
  await profile.getByRole("textbox", { name: "公司简介" }).fill("生产工业泵、消防供水设备与控制柜");
  await profile.getByRole("textbox", { name: "官网" }).fill("https://example.test");
  await profile.getByRole("button", { name: "保存", exact: true }).click();
  await expect(profile.getByRole("button", { name: "编辑公司资料", exact: true })).toBeVisible();
  await expect(profile.getByText("生产工业泵、消防供水设备与控制柜")).toBeVisible();
});

test("the industry multiselect starts with demo industries and can save a custom industry", async ({ page }) => {
  const session = await (await page.request.get("/api/v1/session")).json();
  const knowledge = await (await page.request.get("/api/v1/knowledge")).json();
  const jsonHeaders = { "x-data-source": "backend" };
  let industry: string | undefined;
  let revision = 1;
  await page.route("**/api/v1/session", route => route.fulfill({
    json: { ...session, role: "owner" }, headers: jsonHeaders,
  }));
  await page.route("**/api/v1/knowledge", route => route.fulfill({
    json: { ...knowledge, manufacturer: { ...knowledge.manufacturer,
      profile_details: industry === undefined ? {} : { industry: { value: industry } },
    } }, headers: jsonHeaders,
  }));
  const record = () => ({
    id: knowledge.manufacturer.id, revision, name: knowledge.manufacturer.legal_name,
    jurisdiction: "CN", fields: industry ? { industry } : {},
  });
  await page.route("**/api/v1/workspace/records/company/*", route => route.fulfill({ json: record() }));
  await page.route("**/api/v1/workspace/records/company", route => {
    const body = route.request().postDataJSON();
    if (revision === 1) {
      expect(body.fields.industry).toBe("航空航天\n海底机器人维护");
      industry = body.fields.industry;
    } else {
      expect(body.clear_fields).toEqual(["industry"]);
      industry = "";
    }
    revision += 1;
    return route.fulfill({ json: record() });
  });
  await page.goto("/knowledge");
  const profile = page.getByRole("complementary", { name: "公司档案" });
  const edit = profile.getByRole("button", { name: "编辑公司资料", exact: true });
  const picker = profile.getByRole("combobox", { name: "搜索或选择行业" });
  const clear = profile.getByRole("button", { name: "清空", exact: true });
  const save = profile.getByRole("button", { name: "保存", exact: true });
  await edit.click();
  await picker.click();
  const options = page.getByRole("listbox", { name: "搜索或选择行业" });
  await expect(options).toHaveAttribute("aria-multiselectable", "true");
  await expect(options.getByRole("option", { selected: true })).toHaveCount(3);
  for (const name of ["消防设备", "电气设备", "工业机械"]) {
    await expect(options.getByRole("option", { name, exact: true })).toHaveAttribute("aria-selected", "true");
  }
  await picker.press("Escape");
  await clear.click();
  await picker.fill("航空");
  await options.getByRole("option", { name: "航空航天", exact: true }).click();
  await picker.fill("海底机器人维护");
  await picker.press("Enter");
  await picker.press("Escape");
  await save.click();
  await expect(profile.getByText("航空航天", { exact: true })).toBeVisible();
  await expect(profile.getByText("海底机器人维护", { exact: true })).toBeVisible();
  await edit.click();
  await clear.click();
  await save.click();
  await edit.click();
  await picker.click();
  await expect(options.getByRole("option", { selected: true })).toHaveCount(0);
});

test("the company masthead retains populated contact fields and the complete searchable catalogue", async ({ page }, testInfo) => {
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  const session = await (await page.request.get("/api/v1/session")).json();
  const knowledge = await (await page.request.get("/api/v1/knowledge")).json();
  const company = {
    ...knowledge.manufacturer,
    legal_name: "Hualan Pump Systems Ltd.",
    jurisdiction: "CN",
    description: "虚构的宁波工业泵及消防泵组制造商，供应清水循环泵、电动及柴油消防泵、稳压泵与控制柜，负责选型、工况试验和出口资料交接。全部资料用于演示。",
    profile_details: Object.fromEntries(Object.entries({
      industry: "电气设备\n工业机械\n消防设备", website: "https://example.test",
      phone: "+86 574 5555 0100", email: "sales@example.test", address: "宁波市工业园区", registration: "DEMO-COMPANY-123",
    }).map(([field, value]) => [field, { value, sources: [] }])),
  };
  const products = [
    ["DT-96", "工业离心泵"], ["HL-C90", "消防泵控制柜"], ["HL-F160", "电动立式消防泵"],
    ["HL-F160D", "柴油驱动立式消防泵"], ["HL-J25", "消防稳压泵"], ["P100", "洁净水工业泵"],
  ].map(([sku, name], index) => ({
    ...knowledge.products[0], id: `00000000-0000-4000-8000-00000000010${index}`,
    manufacturer_company_id: company.id, sku, name,
  }));
  const markets = [
    { code: "DE", names: ["Germany", "德国"], currency: "EUR", prices: { "DT-96": 2400 } },
    { code: "CN", names: ["China", "中国大陆"], currency: "CNY", prices: { "DT-96": 18000 } },
  ];
  let savedPrice: string | undefined;
  let logoSaved = false;
  const catalogue = () => ({
    revision: logoSaved ? "2" : savedPrice ? "1" : "0", seeded: true, has_logo: true, default_logo: !logoSaved, markets,
    products: products.map(product => ({
      id: product.id, sku: product.sku, name: product.name,
      overrides: product.sku === "DT-96" && savedPrice ? { DE: { currency: "EUR", unit_price: savedPrice } } : {},
    })),
  });
  await page.route(`**/api/v1/companies/${company.id}/quote-catalogue`, route => route.fulfill({ json: catalogue() }));
  await page.route(`**/api/v1/companies/${company.id}/quote-catalogue/logo?*`, route => route.fulfill({
    path: path.resolve(process.cwd(), "../backend/app/data/quotation/hualan-logo.png"), contentType: "image/png",
  }));
  await page.route(`**/api/v1/companies/${company.id}/quote-catalogue/logo`, route => {
    expect(route.request().method()).toBe("PUT");
    expect(route.request().postData()).toContain("replacement.png");
    logoSaved = true;
    return route.fulfill({ json: catalogue() });
  });
  await page.route(`**/api/v1/workspace/records/company/${company.id}`, route => route.fulfill({ json: {
    id: company.id, revision: 1, name: company.legal_name, jurisdiction: company.jurisdiction,
    description: company.description, fields: {}, files: [], sources: [],
  } }));
  await page.route(`**/api/v1/companies/${company.id}/quote-catalogue/price`, route => {
    expect(route.request().method()).toBe("PUT");
    expect(route.request().postDataJSON()).toEqual({
      revision: "0", product_id: products[0].id, market: "DE", currency: "EUR", unit_price: "2450",
    });
    savedPrice = "2450";
    return route.fulfill({ json: catalogue() });
  });
  let showContactDetails = true;
  await page.route("**/api/v1/session", route => route.fulfill({
    json: { ...session, role: "owner" }, headers: { "x-data-source": "backend" },
  }));
  await page.route("**/api/v1/knowledge", route => route.fulfill({
    json: { ...knowledge, manufacturer: showContactDetails ? company : {
      ...company, profile_details: { industry: company.profile_details.industry },
    }, products }, headers: { "x-data-source": "backend" },
  }));
  await page.setViewportSize({ width: 1448, height: 1086 });
  await page.goto("/knowledge");
  const profile = page.getByRole("complementary", { name: "公司档案" });
  await expect(profile.getByRole("heading", { name: company.legal_name, exact: true })).toBeVisible();
  const logo = profile.getByRole("img", { name: "公司标志" });
  const companyName = profile.getByRole("heading", { name: company.legal_name, exact: true });
  await expect(logo).toBeVisible();
  await expect(profile.getByRole("button", { name: /更换标志|选择图片|上传标志/ })).toHaveCount(0);
  const tile = await logo.locator("..").boundingBox();
  const nameEdge = await companyName.boundingBox();
  const country = await profile.getByText(/中国大陆$/).boundingBox();
  expect(tile!.x + tile!.width).toBeLessThan(nameEdge!.x);
  expect(tile!.y).toBeCloseTo(nameEdge!.y, 0);
  expect(country!.y - nameEdge!.y - nameEdge!.height).toBeLessThan(15);
  expect(tile!.y + tile!.height).toBeCloseTo(country!.y + country!.height, 0);
  await expect(profile.getByText(company.description, { exact: true })).toBeVisible();
  for (const field of ["website", "phone", "email", "address", "registration"]) {
    await expect(profile.getByText(company.profile_details[field].value, { exact: true })).toBeVisible();
  }
  const panel = page.getByRole("tabpanel", { name: "产品目录", exact: true });
  await expect(panel.getByRole("link", { name: /产品详情$/ })).toHaveCount(6);
  await expect(panel.getByText("默认报价单价", { exact: true })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: /^编辑 / })).toHaveCount(6);
  await expect(profile.getByRole("button", { name: "编辑公司资料", exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("company-complete-profile-desktop.png"), fullPage: true, animations: "disabled" });
  showContactDetails = false;
  await page.reload();
  await expect(panel.getByRole("link", { name: /产品详情$/ })).toHaveCount(6);
  await page.screenshot({ path: testInfo.outputPath("company-approved-layout-owner.png"), fullPage: true, animations: "disabled" });
  const search = page.getByRole("searchbox", { name: "搜索产品" });
  await search.fill("hl-f160");
  await expect(panel.getByRole("link", { name: /产品详情$/ })).toHaveCount(2);
  await search.fill("稳压");
  await expect(panel.getByRole("link", { name: /产品详情$/ })).toHaveCount(1);
  await search.fill("no-such-product");
  await expect(panel.getByText("没有匹配的产品。")).toBeVisible();
  await search.fill("");
  await panel.getByRole("button", { name: "添加产品", exact: true }).click();
  const intake = page.getByRole("dialog", { name: "添加产品", exact: true });
  await expect(intake.getByRole("textbox", { name: "产品名称", exact: true })).toBeVisible();
  await expect(intake.getByRole("textbox", { name: "产品型号", exact: true })).toBeVisible();
  await intake.getByRole("button", { name: "关闭", exact: true }).click();
  await page.route(`**/api/v1/workspace/records/product/${products[0].id}`, route => route.fulfill({ json: {
    id: products[0].id, revision: 1, name: products[0].name, sku: products[0].sku, manufacturer_id: company.id, fields: {},
  } }));
  await panel.getByRole("button", { name: "编辑 DT-96", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "编辑 DT-96", exact: true });
  await expect(editor.getByRole("textbox", { name: "产品名称", exact: true })).toHaveValue("工业离心泵");
  await expect(editor.getByRole("textbox", { name: "产品型号", exact: true })).toHaveValue("DT-96");
  const modelBox = await editor.getByRole("textbox", { name: "产品型号", exact: true }).boundingBox();
  const capabilityBox = await editor.getByRole("textbox", { name: "产品能力", exact: true }).boundingBox();
  expect(capabilityBox!.y).toBeGreaterThan(modelBox!.y);
  await editor.getByRole("tab", { name: "产品资料" }).press("ArrowRight");
  const pricing = editor.getByRole("tabpanel", { name: "报价价格" });
  await expect(pricing.getByRole("spinbutton", { name: "单价" })).toHaveValue("2400");
  const market = pricing.getByRole("combobox", { name: "报价市场" });
  await market.click();
  await editor.getByRole("option", { name: /中国大陆/ }).click();
  await expect(pricing.getByRole("textbox", { name: "币种代码" })).toHaveValue("CNY");
  await expect(pricing.getByRole("spinbutton", { name: "单价" })).toHaveValue("18000");
  await market.click();
  await editor.getByRole("option", { name: /德国/ }).click();
  await pricing.getByRole("spinbutton", { name: "单价" }).fill("2450");
  await pricing.getByRole("button", { name: "保存价格" }).click();
  await expect(pricing.getByRole("status")).toHaveText("价格已保存");
  await page.screenshot({ path: testInfo.outputPath("product-quote-pricing.png"), animations: "disabled" });
  await editor.getByRole("button", { name: "关闭", exact: true }).click();
  await panel.getByRole("button", { name: "编辑 DT-96", exact: true }).click();
  await editor.getByRole("tab", { name: "报价价格" }).click();
  await expect(pricing.getByRole("spinbutton", { name: "单价" })).toHaveValue("2450");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await editor.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await editor.getByRole("button", { name: "关闭", exact: true }).click();
  for (const width of [768, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await expect(panel.getByRole("link", { name: /产品详情$/ })).toHaveCount(6);
    await page.screenshot({ path: testInfo.outputPath(`company-complete-profile-${width}.png`), fullPage: true, animations: "disabled" });
  }
  await profile.getByRole("button", { name: "编辑公司资料", exact: true }).click();
  await expect(profile.getByRole("button", { name: "选择图片", exact: true })).toBeVisible();
  await profile.getByLabel("上传公司标志").setInputFiles({
    name: "replacement.png", mimeType: "image/png", buffer: Buffer.from("mock upload"),
  });
  await expect(profile.getByText("replacement.png", { exact: true })).toBeVisible();
  expect(logoSaved).toBe(false);
  await profile.getByRole("button", { name: "保存标志", exact: true }).click();
  await expect(profile.getByRole("status")).toHaveText("公司标志已保存");
  await profile.getByRole("button", { name: "取消", exact: true }).click();
  await expect(logo).toHaveAttribute("src", /v=2$/);
  await expect(profile.getByRole("button", { name: "选择图片", exact: true })).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});
