import { expect, test } from "@playwright/test";
import path from "node:path";

test("edits the company profile in place and uploads to a company folder", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "继续本地工作区", exact: true }).click();
  await page.waitForURL("/");
  await page.goto("/knowledge");

  const profile = page.getByRole("complementary", { name: "公司档案" });
  await expect(profile.getByText("中国大陆", { exact: false })).toBeVisible();
  await profile.getByRole("button", { name: "编辑", exact: true }).click();
  const region = profile.getByRole("combobox", { name: "国家/地区" });
  await expect(region.locator("option:checked")).toHaveText("🇨🇳 中国大陆");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await profile.getByRole("checkbox", { name: "工业机械", exact: true }).check();
  await profile.getByRole("checkbox", { name: "电气设备", exact: true }).check();
  await profile.getByRole("textbox", { name: "官网" }).fill("https://example.com");
  await profile.getByRole("textbox", { name: "电话" }).fill("+86 21 5555 0100");
  await profile.getByRole("button", { name: "保存", exact: true }).click();

  await expect(profile.getByRole("button", { name: "编辑", exact: true })).toBeVisible();
  await page.reload();
  await expect(profile.getByText(/工业机械/)).toBeVisible();
  await expect(profile.getByText(/电气设备/)).toBeVisible();
  await expect(profile.getByText("https://example.com", { exact: true })).toBeVisible();
  await expect(profile.getByText("+86 21 5555 0100", { exact: true })).toBeVisible();

  await profile.getByRole("link", { name: "风险资料", exact: true }).click();
  await expect(page).toHaveURL(/\/files\?company=[\w-]+&category=risk$/);
  const folderPath = page.getByRole("navigation", { name: "文件夹路径" });
  await expect(folderPath.getByRole("button", { name: "风险资料", exact: true })).toHaveAttribute("aria-current", "location");
  const fileChooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "上传 PDF", exact: true }).click();
  const pdf = "p100-performance-report.pdf";
  await (await fileChooser).setFiles(path.resolve(process.cwd(), "../backend/tests/fixtures", pdf));
  await expect(page.getByRole("button", { name: pdf })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: pdf })).toBeVisible();
  await folderPath.getByRole("link", { name: "公司文件" }).click();
  await page.getByRole("link", { name: "产品资料", exact: true }).click();
  await expect(page.getByRole("button", { name: pdf })).toHaveCount(0);
});
