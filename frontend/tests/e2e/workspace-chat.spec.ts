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
