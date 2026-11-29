import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import path from "node:path";

const filename = "workspace-record-intake-report.pdf";
const sourcePdf = path.resolve(process.cwd(), "../backend/tests/fixtures/p100-performance-report.pdf");

test("reviews a standalone partner, a catalogue product and a linked compliance PDF", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "继续本地工作区", exact: true }).click();
  await page.waitForURL("/");
  await page.goto("/companies");
  await page.getByRole("button", { name: "添加业务伙伴", exact: true }).click();
  const partner = page.getByRole("dialog", { name: "添加业务伙伴" });
  await partner.getByRole("textbox", { name: "公司名称" }).fill("Live Record Partner");
  await partner.getByRole("textbox", { name: "国家/地区代码" }).fill("SG");
  await partner.getByRole("textbox", { name: "公司简介" }).fill("Equipment distributor");
  await partner.getByRole("button", { name: "核对匹配记录" }).click();
  await expect(partner.getByRole("status")).toContainText("将创建新记录");
  await partner.getByRole("button", { name: "确认保存" }).click();
  await expect(page).toHaveURL(/\/companies\/[a-f0-9-]{36}$/);
  await expect(page.getByRole("heading", { name: "Live Record Partner", level: 1 })).toBeVisible();
  const companyId = new URL(page.url()).pathname.split("/").at(-1);
  const beforeDeal = await page.request.get(`/api/v1/companies/${companyId}`);
  expect((await beforeDeal.json()).deal_ids).toEqual([]);

  await page.getByRole("button", { name: "复核并更新公司资料" }).click();
  const edit = page.getByRole("dialog", { name: "复核并更新公司资料" });
  await edit.getByRole("textbox", { name: "注册地址" }).fill("Singapore");
  await edit.getByRole("button", { name: "核对匹配记录" }).click();
  await expect(edit.getByRole("status")).toContainText("将更新当前记录");
  await edit.getByRole("button", { name: "确认保存" }).click();
  await expect(edit).toHaveCount(0);
  await page.getByText("已核对的字段与 PDF", { exact: true }).click();
  await expect(page.getByText("注册地址 · Singapore", { exact: true })).toBeVisible();

  await page.goto("/knowledge");
  await page.getByRole("button", { name: "添加产品", exact: true }).click();
  const product = page.getByRole("dialog", { name: "添加产品" });
  await product.getByLabel("上传 PDF").setInputFiles({
    name: filename, mimeType: "application/pdf", buffer: await readFile(sourcePdf),
  });
  await expect(product.getByRole("link", { name: filename })).toBeVisible();
  await product.getByRole("textbox", { name: "产品名称" }).fill("Live Metering Unit");
  await product.getByRole("textbox", { name: "产品型号" }).fill("LIVE-MTR-01");
  await product.getByRole("textbox", { name: "产品能力" }).fill("Metering");
  await product.getByRole("button", { name: "核对匹配记录" }).click();
  await product.getByRole("button", { name: "确认保存" }).click();
  await page.getByRole("link", { name: "打开 LIVE-MTR-01 Live Metering Unit 产品详情" }).click();
  await expect(page.getByRole("heading", { name: "LIVE-MTR-01 Live Metering Unit" })).toBeVisible();
  const productId = new URL(page.url()).pathname.split("/").at(-1);
  const productRecord = await page.request.get(`/api/v1/workspace/records/product/${productId}`);
  expect((await productRecord.json()).files).toHaveLength(1);

  await page.goto("/compliance");
  await page.getByRole("button", { name: "上传合规 PDF" }).click();
  const compliance = page.getByRole("dialog", { name: "复核合规 PDF" });
  await compliance.getByRole("button", { name: "从工作区文件选择" }).click();
  await compliance.getByRole("button", { name: filename, exact: true }).click();
  await expect(compliance.getByRole("link", { name: filename })).toBeVisible();
  await compliance.getByText("关联公司或产品", { exact: true }).click();
  await compliance.getByRole("searchbox", { name: "公司名称" }).fill("Live Record Partner");
  await compliance.getByRole("button", { name: "搜索公司" }).click();
  await compliance.getByRole("checkbox", { name: "Live Record Partner", exact: true }).check();
  await compliance.getByRole("button", { name: "读取产品目录" }).click();
  await compliance.getByRole("checkbox", { name: "LIVE-MTR-01 · Live Metering Unit", exact: true }).check();
  await compliance.getByRole("textbox", { name: "资料标题" }).fill("Live certification document");
  await compliance.getByRole("button", { name: "确认保存到合规资料库" }).click();
  await expect(compliance).toHaveCount(0);
  const saved = await page.request.get(`/api/v1/compliance/library/search?company_id=${companyId}&product_id=${productId}`);
  expect(saved.status()).toBe(200);
  expect((await saved.json()).items).toMatchObject([{
    title: "Live certification document",
    document_type: "uploaded_pdf",
    companies: [{ id: companyId }],
    products: [{ id: productId }],
  }]);
});
