import { expect, test } from "@playwright/test";

const conversationId = "00000000-0000-4000-8000-000000000010";

async function openHomepage(page: import("@playwright/test").Page) {
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({
    json: { id: conversationId, deal_id: null, next_cursor: null, items: [] },
  }));
  const opened = page.waitForResponse(response => response.url().endsWith("/chat/conversations")
    && response.request().method() === "POST" && response.ok());
  await page.goto("/");
  await opened;
  await expect(page.getByRole("button", { name: "用户菜单", exact: true })).toBeVisible();
}

test("temporary compliance chat proposes a sourced market and publishes only after confirmation", async ({ page }) => {
  let writes = 0;
  await page.route("**/api/v1/workspace/records/compliance/preview", route => route.fulfill({
    json: { markets: [{ value: "Singapore", quote: "Applicable market: Singapore", page: 1 }], excerpt: null },
  }));
  await page.route("**/api/v1/workspace/records/compliance/pdf", route => {
    writes++;
    const body = route.request().postData() ?? "";
    expect(body).toMatch(/name="jurisdiction"\r\n\r\nSG\r\n/);
    expect(body).not.toContain('name="deal_id"');
    return route.fulfill({ json: { title: "办理进口手续" } });
  });
  await openHomepage(page);
  await page.getByRole("button", { name: "上传合规资料", exact: true }).click();
  const chat = page.getByRole("region", { name: "上传合规资料" });
  await chat.getByLabel("选择合规 PDF").setInputFiles({
    name: "办理进口手续.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4"),
  });
  await expect(chat.getByRole("combobox", { name: "适用国家/地区" })).toHaveValue("新加坡");
  await chat.getByText("查看 PDF 原文", { exact: true }).click();
  await expect(chat.getByText("Applicable market: Singapore")).toBeVisible();
  expect(writes).toBe(0);
  await chat.getByRole("button", { name: "确认保存", exact: true }).click();
  await expect(chat.getByText("已将「办理进口手续」保存到工作区资料。")).toBeVisible();
  expect(writes).toBe(1);
  await expect(chat.getByRole("link", { name: "查看工作区资料" })).toHaveAttribute("href", /\/compliance\?q=.+#workspace$/);
  await chat.getByRole("button", { name: "返回聊天", exact: true }).click();
  await page.getByRole("button", { name: "上传合规资料", exact: true }).click();
  await expect(chat.getByText("办理进口手续.pdf", { exact: true })).toHaveCount(0);
});

test("temporary compliance chat asks when the market is unclear and lets the user file it as general", async ({ page }) => {
  await page.route("**/api/v1/workspace/records/compliance/preview", route => route.fulfill({
    json: { markets: [], excerpt: null },
  }));
  await page.route("**/api/v1/workspace/records/compliance/pdf", route => {
    expect(route.request().postData()).not.toContain('name="jurisdiction"');
    return route.fulfill({ json: { title: "合规指南" } });
  });
  await openHomepage(page);
  await page.getByRole("button", { name: "上传合规资料", exact: true }).click();
  const chat = page.getByRole("region", { name: "上传合规资料" });
  await chat.getByLabel("选择合规 PDF").setInputFiles({
    name: "合规指南.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4"),
  });
  await expect(chat.getByText(/适用于哪个国家或地区/)).toBeVisible();
  const save = chat.getByRole("button", { name: "确认保存", exact: true });
  await expect(save).toBeDisabled();
  await chat.getByRole("combobox", { name: "适用国家/地区" }).fill("通用");
  await page.getByRole("option", { name: "通用资料", exact: true }).click();
  await save.click();
  await expect(chat.getByText("已将「合规指南」保存到工作区资料。")).toBeVisible();
});

test("typing an upload request with an attachment starts a temporary preview", async ({ page }) => {
  let historyWrites = 0;
  await page.route(`**/api/v1/chat/conversations/${conversationId}/messages`, route => {
    historyWrites++;
    return route.abort();
  });
  await page.route("**/api/v1/workspace/records/compliance/preview", route => route.fulfill({
    json: { markets: [{ value: "DE", quote: "Jurisdiction: DE", page: 1 }], excerpt: null },
  }));
  await openHomepage(page);
  const message = page.getByRole("textbox", { name: "输入消息" });
  await message.fill("请上传这份合规资料");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "添加 PDF", exact: true }).click();
  await (await chooser).setFiles({
    name: "市场要求.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4"),
  });
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.getByRole("region", { name: "上传合规资料" })
    .getByRole("combobox", { name: "适用国家/地区" })).toHaveValue("德国");
  expect(historyWrites).toBe(0);
});
