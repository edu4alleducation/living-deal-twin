import { expect, test } from "@playwright/test";
import path from "node:path";

test("edits the company profile in place and uploads to a company folder", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "继续本地工作区", exact: true }).click();
  await page.waitForURL("/");
  await page.goto("/knowledge");

  const profile = page.getByRole("complementary", { name: "公司档案" });
  await expect(profile.getByText("中国大陆", { exact: false })).toBeVisible();
  await expect(profile.getByText("已核对的字段与 PDF", { exact: true })).toHaveCount(0);
  await profile.getByRole("button", { name: "编辑公司资料", exact: true }).click();
  const region = profile.getByRole("combobox", { name: "国家/地区" });
  await expect(region).toHaveText("中国大陆");
  await expect(profile.getByRole("img", { name: "中国大陆旗帜" })).toHaveText("🇨🇳");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const industry = profile.getByRole("combobox", { name: "搜索或选择行业" });
  await industry.click();
  const options = page.getByRole("listbox", { name: "搜索或选择行业" });
  for (const name of ["工业机械", "电气设备"]) {
    const option = options.getByRole("option", { name, exact: true });
    if (await option.getAttribute("aria-selected") !== "true") await option.click();
  }
  await industry.press("Escape");
  await profile.getByRole("textbox", { name: "官网" }).fill("https://example.com");
  await profile.getByRole("textbox", { name: "电话" }).fill("+86 21 5555 0100");
  await profile.getByRole("button", { name: "保存", exact: true }).click();

  await expect(profile.getByRole("button", { name: "编辑公司资料", exact: true })).toBeVisible();
  await page.reload();
  await expect(profile.getByText(/工业机械/)).toBeVisible();
  await expect(profile.getByText(/电气设备/)).toBeVisible();
  await expect(profile.getByText("https://example.com", { exact: true })).toBeVisible();
  await expect(profile.getByText("+86 21 5555 0100", { exact: true })).toBeVisible();

  const editProduct = page.getByRole("tabpanel", { name: "产品目录", exact: true }).getByRole("button", { name: /^编辑 / }).first();
  const pencil = editProduct.locator("svg");
  await expect(editProduct).toBeVisible();
  await expect(pencil).toBeVisible();
  const buttonBox = (await editProduct.boundingBox())!;
  const pencilBox = (await pencil.boundingBox())!;
  expect(pencilBox.width).toBe(15);
  expect(pencilBox.x + pencilBox.width / 2).toBeCloseTo(buttonBox.x + buttonBox.width / 2);
  expect(pencilBox.y + pencilBox.height / 2).toBeCloseTo(buttonBox.y + buttonBox.height / 2);

  await page.getByRole("tab", { name: "公司文件", exact: true }).click();
  const files = page.getByRole("tabpanel", { name: "公司文件" });
  await files.getByRole("button", { name: "风险资料", exact: true }).click();
  await expect(page).toHaveURL(/\/knowledge$/);
  const folderPath = files.getByRole("navigation", { name: "文件夹路径" });
  await expect(folderPath.getByRole("button", { name: "风险资料", exact: true })).toHaveAttribute("aria-current", "location");

  await files.getByRole("textbox", { name: "文件夹名称" }).fill("内部风险核验");
  await files.getByRole("button", { name: "新建文件夹", exact: true }).click();
  await files.getByRole("button", { name: "内部风险核验", exact: true }).click();
  await expect(folderPath.getByRole("button", { name: "内部风险核验", exact: true })).toHaveAttribute("aria-current", "location");
  const fileChooser = page.waitForEvent("filechooser");
  await files.getByRole("button", { name: "上传 PDF", exact: true }).click();
  const pdf = "p100-performance-report.pdf";
  await (await fileChooser).setFiles(path.resolve(process.cwd(), "../backend/tests/fixtures", pdf));
  await expect(files.getByRole("button", { name: pdf })).toBeVisible();
  await expect(profile).toBeVisible();
  await page.reload();
  await page.getByRole("tab", { name: "公司文件", exact: true }).click();
  await files.getByRole("button", { name: "风险资料", exact: true }).click();
  await files.getByRole("button", { name: "内部风险核验", exact: true }).click();
  await files.getByRole("button", { name: pdf }).click();
  const detail = files.getByRole("region", { name: "文件详情" });
  await expect(detail.getByRole("heading", { name: pdf })).toBeVisible();
  const openUrl = await detail.getByRole("link", { name: "打开 PDF" }).getAttribute("href");
  const downloadUrl = await detail.getByRole("link", { name: "下载原始 PDF" }).getAttribute("href");
  const [open, download] = await Promise.all([page.request.get(openUrl!), page.request.get(downloadUrl!)]);
  expect(open.headers()["content-disposition"]).toMatch(/^inline;/);
  expect(download.headers()["content-disposition"]).toMatch(/^attachment;/);
  expect((await download.body()).subarray(0, 5).toString()).toBe("%PDF-");
  await folderPath.getByRole("button", { name: "公司文件", exact: true }).click();
  await files.getByRole("button", { name: "产品资料", exact: true }).click();
  await expect(files.getByText("此文件夹暂无文件。")).toBeVisible();
  await expect(files.getByRole("button", { name: pdf })).toHaveCount(0);
});
