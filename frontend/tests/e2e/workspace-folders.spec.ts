import { expect, test } from "@playwright/test";

test("workspace and official folders share a grid and keep official PDFs read-only", async ({ page }) => {
  const official = "https://www.customs.gov.sg/files/permit_application_overview_guide.pdf";
  const files = (name: string, parent: string | null) => ({
    files: [],
    folders: [{ id: name, name, parent_id: parent }],
  });
  await page.route(url => url.pathname === "/api/v1/files", route => route.fulfill({
    json: new URL(route.request().url()).searchParams.get("folder_id") === "采购"
      ? files("供应商来件", "采购") : files("采购", null),
  }));
  await page.route("**/api/v1/compliance/official-pdfs", route => route.fulfill({
    json: {
      items: [{
        id: "sg-permits",
        title: "贸易许可申请指引",
        publisher: "新加坡海关",
        sourceUrl: "https://www.customs.gov.sg/doing-business/getting-started/complete-setup-checklist/",
        pdfUrl: official,
        market: "SG",
        industries: ["electrical"],
      }],
    },
  }));

  let allowSession!: () => void;
  const sessionGate = new Promise<void>(resolve => { allowSession = resolve; });
  await page.route(url => url.pathname === "/api/v1/session", async route => {
    await sessionGate;
    await route.continue();
  });
  await page.goto("/files");
  await expect(page.getByRole("status").filter({ hasText: "正在确认登录状态" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "工作区导航" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "合规资料", exact: true })).toHaveCount(0);
  allowSession();
  const breadcrumbs = page.getByRole("navigation", { name: "文件夹路径" });
  const folders = page.getByRole("region", { name: "文件夹", exact: true });
  await folders.getByRole("button", { name: "采购", exact: true }).click();
  await expect(folders.getByRole("button", { name: "供应商来件", exact: true })).toBeVisible();
  await breadcrumbs.getByRole("button", { name: "全部文件" }).click();
  await folders.getByRole("button", { name: "合规资料", exact: true }).click();
  const officialRoot = page.getByRole("region", { name: "合规资料", exact: true });
  await expect(officialRoot.getByRole("button")).toHaveText(["工业机械与泵", "电气设备", "纺织品"]);
  await officialRoot.getByRole("button", { name: "电气设备" }).click();
  const industry = page.getByRole("region", { name: "电气设备", exact: true });
  const marketFolder = industry.getByRole("button", { name: "新加坡", exact: true });
  await expect(marketFolder).toContainText("🇸🇬 新加坡");
  await marketFolder.click();

  const country = page.getByRole("region", { name: "新加坡", exact: true });
  await expect(country.getByRole("heading", { name: "新加坡", exact: true })).toContainText("🇸🇬 新加坡");
  await expect(country).toContainText("官方资料 · 只读");
  await expect(country.getByRole("link", { name: "查看官方 PDF · 贸易许可申请指引" })).toHaveAttribute("href", official);
  await expect(country.getByRole("link", { name: "发布页面 · 贸易许可申请指引" })).toBeVisible();
  await expect(page.getByRole("button", { name: "上传 PDF", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "新建文件夹", exact: true })).toHaveCount(0);
  await expect(breadcrumbs.getByRole("button")).toHaveText(["全部文件", "合规资料", "电气设备", "🇸🇬 新加坡"]);

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await breadcrumbs.getByRole("button", { name: "合规资料", exact: true }).click();
  await expect(officialRoot.getByRole("button", { name: "纺织品", exact: true })).toBeVisible();
  await breadcrumbs.getByRole("button", { name: "全部文件" }).click();
  await expect(folders.getByRole("button", { name: "采购", exact: true })).toBeVisible();
});
