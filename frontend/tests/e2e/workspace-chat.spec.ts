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

test("returning to a linked deal refreshes Feishu messages immediately", async ({ page }) => {
  const dealId = "10000000-0000-4000-8000-000000000001";
  const conversationId = "00000000-0000-4000-8000-000000000321";
  const feed = { id: conversationId, deal_id: dealId, items: [], next_cursor: null };
  await page.clock.install();
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed }));
  await page.route(`**/api/v1/chat/feishu/deals/${dealId}`, route => route.fulfill({ json: { linked: true } }));
  await page.route(`**/api/v1/chat/conversations/${conversationId}`, route => route.fulfill({
    json: { ...feed, items: [
      { position: 1, channel: "feishu", role: "user", content: "Do we have a signed report?", details: {} },
      { position: 2, channel: "feishu", role: "assistant", content: "The signed report is still missing.", details: {} },
    ] },
  }));
  await page.goto(`/twins/${dealId}`);
  await page.getByRole("button", { name: "问这笔商机" }).click();
  const panel = page.getByRole("dialog", { name: "商机分身聊天" });
  await expect(panel.getByText("正在加载…")).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(panel.getByText("来自飞书")).toHaveCount(2, { timeout: 1_500 });
  await expect(panel.getByText("The signed report is still missing.")).toBeVisible();
});

test("a homepage chat proposal requires confirmation before opening the new deal", async ({ page }) => {
  const conversationId = "00000000-0000-4000-8000-000000000321";
  const dealId = "10000000-0000-4000-8000-000000000001";
  const base = `/api/v1/chat/conversations/${conversationId}`;
  const question = "登记一笔商机：廊桥传感器供货，瑞典市场，买方 Nordholm AB。";
  const proposal = {
    position: 2, role: "assistant", channel: "web",
    content: "请核对商机草稿。廊桥传感器供货 · 瑞典 · Nordholm AB",
    details: { manual_lead: { title: "廊桥传感器供货" } },
  };
  const feed = { id: conversationId, deal_id: null, items: [], next_cursor: null };
  let confirmations = 0;
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed }));
  await page.route(`**${base}/messages`, route => {
    expect(route.request().postData()).toContain(question);
    return route.fulfill({ status: 202, json: { ...feed, items: [proposal] } });
  });
  await page.route(`**${base}/lead-proposals/2/confirm`, route => {
    expect(route.request().method()).toBe("POST");
    confirmations += 1;
    return route.fulfill({ json: {
      ...feed,
      items: [
        { ...proposal, details: {} },
        { ...proposal, position: 3, content: "已创建商机：廊桥传感器供货。", details: { deal_id: dealId } },
      ],
    } });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "问商机分身" }).click();
  await page.getByRole("button", { name: "聊整个工作区" }).click();
  const panel = page.getByRole("dialog", { name: "商机分身聊天" });
  await panel.getByRole("textbox", { name: "输入消息" }).fill(question);
  await panel.getByRole("button", { name: "发送", exact: true }).click();
  await expect(panel.getByText(proposal.content)).toBeVisible();
  await expect(panel.getByRole("button", { name: "打开商机" })).toHaveCount(0);
  expect(confirmations).toBe(0);
  const confirm = panel.getByRole("button", { name: "确认创建商机" });
  await confirm.click();
  await expect(panel.getByText("已创建商机：廊桥传感器供货。", { exact: true })).toBeVisible();
  await expect(confirm).toHaveCount(0);
  expect(confirmations).toBe(1);
  await panel.getByRole("button", { name: "打开商机" }).click();
  await expect(page).toHaveURL(new RegExp(`/twins/${dealId}$`));
});
