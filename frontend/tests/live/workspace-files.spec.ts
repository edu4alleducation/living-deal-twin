import { expect, test } from "@playwright/test";
import path from "node:path";

test("stores a PDF in a nested folder and keeps it available after moving it", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "继续本地工作区", exact: true }).click();
  await page.waitForURL("/");
  await page.goto("/files");

  const folderName = page.getByRole("textbox", { name: "文件夹名称" });
  const create = page.getByRole("button", { name: "新建文件夹", exact: true });
  await folderName.fill("进口资料");
  await create.click();
  await page.getByRole("button", { name: "进口资料 /", exact: true }).click();
  await folderName.fill("供应商来件");
  await create.click();
  await page.getByRole("button", { name: "供应商来件 /", exact: true }).click();

  await page.locator('input[type="file"]').setInputFiles(
    path.resolve(process.cwd(), "../backend/tests/fixtures/p100-performance-report.pdf"),
  );
  const detail = page.getByRole("region", { name: "文件详情" });
  await expect(detail.getByRole("heading", { name: "p100-performance-report.pdf" })).toBeVisible();
  const download = await detail.getByRole("link", { name: "下载原始 PDF" }).getAttribute("href");
  const response = await page.request.get(download!);
  expect(response.ok()).toBeTruthy();
  expect((await response.body()).subarray(0, 5).toString()).toBe("%PDF-");

  await detail.getByRole("button", { name: "移动文件", exact: true }).click();
  await detail.getByRole("button", { name: "全部文件", exact: true }).click();
  await detail.getByRole("button", { name: "移到此处", exact: true }).click();
  await expect(page.getByRole("status")).toHaveCount(0);
  await page.getByRole("navigation", { name: "文件夹路径" })
    .getByRole("button", { name: "全部文件", exact: true }).click();
  await page.getByRole("button", { name: "p100-performance-report.pdf", exact: true }).click();
  await expect(detail.getByRole("heading", { name: "p100-performance-report.pdf" })).toBeVisible();
});
