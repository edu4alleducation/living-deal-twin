import { expect, test } from "@playwright/test";

test("the homepage mascot opens chat and toggles the composer action", async ({ page }) => {
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: {
    id: "00000000-0000-4000-8000-000000000321", deal_id: null, items: [], next_cursor: null,
  } }));
  await page.goto("/");
  await page.getByRole("button", { name: "问商机分身" }).click();
  await page.getByRole("button", { name: "聊整个工作区" }).click();
  const draft = page.getByRole("textbox", { name: "输入消息" });
  await expect(page.getByRole("button", { name: "麦克风" })).toBeVisible();
  await draft.fill("哪单最急？");
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible();
  await draft.clear();
  await expect(page.getByRole("button", { name: "麦克风" })).toBeVisible();
});

test("the chooser keeps chat open with the selected deal context", async ({ page }) => {
  const dealId = "10000000-0000-4000-8000-000000000001";
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: {
    id: "00000000-0000-4000-8000-000000000321",
    deal_id: route.request().postDataJSON().deal_id ?? null,
    items: [],
    next_cursor: null,
  } }));
  await page.goto("/");
  await page.getByRole("button", { name: "问商机分身" }).click();
  const panel = page.getByRole("dialog", { name: "商机分身聊天" });
  await panel.getByRole("textbox", { name: "搜索商机" }).fill("P100");
  const scopedRequest = page.waitForRequest(request =>
    request.url().endsWith("/api/v1/chat/conversations") &&
    request.method() === "POST" && request.postDataJSON().deal_id === dealId
  );
  await panel.getByRole("button", { name: /P100 工业泵 · 德国供货合作/ }).click();
  await scopedRequest;
  await expect(page).toHaveURL(new RegExp(`/twins/${dealId}$`));
  await expect(panel.getByText("问这笔商机", { exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "开启新对话" })).toHaveCount(0);
  await page.goBack();
  await expect(panel.getByRole("textbox", { name: "搜索商机" })).toBeVisible();
});
