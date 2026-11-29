import { expect, test } from "@playwright/test";

test("the homepage composer toggles the voice and send actions", async ({ page }) => {
  await page.goto("/");
  const draft = page.getByRole("textbox", { name: "输入消息" });
  await expect(page.getByRole("button", { name: "麦克风" })).toBeVisible();
  await expect(draft).toHaveCSS("font-size", "14px");
  const attachment = page.getByRole("button", { name: "添加 PDF" });
  await expect(attachment).toHaveText("");
  await expect(attachment).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await draft.fill("哪单最急？");
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible();
  const initialHeight = (await draft.boundingBox())!.height;
  await draft.fill(Array.from({ length: 5 }, (_, index) => `第 ${index + 1} 行`).join("\n"));
  await expect.poll(async () => (await draft.boundingBox())!.height).toBeGreaterThan(initialHeight + 30);
  await expect.poll(() => draft.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await draft.clear();
  await expect(page.getByRole("button", { name: "麦克风" })).toBeVisible();
});

test("the task drawer is the homepage entry point for existing deals", async ({ page }) => {
  const dealId = "10000000-0000-4000-8000-000000000001";
  await page.route("**/api/v1/chat/conversations", route => {
    if (route.request().method() === "GET") return route.continue();
    return route.fulfill({ json: {
      id: "00000000-0000-4000-8000-000000000321",
      deal_id: route.request().postDataJSON().deal_id,
      items: [],
      next_cursor: null,
      mascot_slot: 0,
    } });
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "新建商机", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "更新商机", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "待办", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "待办与对话" });
  await drawer.getByRole("searchbox", { name: "搜索商机对话" }).fill("P100");
  const scopedRequest = page.waitForRequest(request =>
    request.url().endsWith("/api/v1/chat/conversations") &&
    request.method() === "POST" && request.postDataJSON().deal_id === dealId
  );
  await drawer.getByRole("button", { name: /P100 工业泵 · 德国供货合作/ }).click();
  await expect(drawer).not.toBeVisible();
  await scopedRequest;
  await expect(page).toHaveURL(new RegExp(`deal=${dealId}$`));
  await expect(page.getByRole("button", { name: "记录验收变更" })).toHaveCount(0);
  const composer = page.locator('textarea[aria-label="输入消息"]');
  const chatBounds = await composer.boundingBox();
  await page.getByRole("button", { name: "查看商机", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "商机详情" });
  await expect(preview.getByRole("heading", { name: "产品适配" })).toBeVisible();
  await expect(preview.getByRole("button", { name: "查看产品适配判断" })).toBeVisible();
  await expect.poll(() => preview.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return bounds.width > window.innerWidth * .8 && Math.abs(bounds.right - window.innerWidth) < 1;
  })).toBe(true);
  expect(await composer.boundingBox()).toEqual(chatBounds);
  const tabs = preview.getByRole("navigation", { name: "商机详情" });
  await tabs.getByRole("button", { name: "报价与交付" }).click();
  await expect(preview.getByRole("region", { name: "报价与交付" }).first()).toBeVisible();
  await tabs.getByRole("button", { name: "商机进展" }).click();
  await expect(preview.getByRole("region", { name: "商机进展" })).toBeVisible();
  await expect(preview.getByRole("list", { name: "左侧分支" })).toBeVisible();
  await expect(preview.locator('[data-progress-edge][data-branch="true"]').first()).toHaveAttribute("d", /^M /);
  await expect(page).toHaveURL(new RegExp(`deal=${dealId}$`));
  await preview.getByRole("button", { name: "关闭商机概览" }).click();
  await expect(page.getByRole("link", { name: "返回首页" })).toHaveCount(0);
  await page.locator('header[aria-label="首页对话工具栏"]').getByRole("button", { name: "开启新对话", exact: true }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { name: "今天想推进什么？" })).toBeVisible();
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
  await expect(panel.getByText("商机操作", { exact: true })).toBeVisible();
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
  let created = 0;
  await page.route("**/api/v1/chat/conversations/new-home", route => {
    created += 1;
    return route.fulfill({ json: feed });
  });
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
        { ...proposal, position: 3, content: "已创建商机：廊桥传感器供货。", details: {
          deal_id: dealId,
          sources: [{ label: "查看更新后的记录", url: `/twins/${dealId}` },
            { label: "查看公司资料", url: "/knowledge" }],
        } },
      ],
    } });
  });

  await page.goto("/");
  const panel = page.locator("main");
  await expect(page.getByRole("button", { name: "待办", exact: true })).toBeEnabled();
  await panel.getByRole("textbox", { name: "输入消息" }).fill(question);
  expect(created).toBe(0);
  await panel.getByRole("button", { name: "发送", exact: true }).click();
  await expect(panel.getByText(proposal.content)).toBeVisible();
  expect(created).toBe(1);
  await expect(panel.getByRole("button", { name: "打开商机" })).toHaveCount(0);
  expect(confirmations).toBe(0);
  const confirm = panel.getByRole("button", { name: "确认创建商机" });
  await confirm.click();
  await expect(panel.getByText("已创建商机：廊桥传感器供货。", { exact: true })).toBeVisible();
  await expect(confirm).toHaveCount(0);
  expect(confirmations).toBe(1);
  await expect(panel.getByRole("link", { name: "查看更新后的记录" })).toHaveCount(0);
  await expect(panel.getByRole("link", { name: "查看公司资料" })).toBeVisible();
  await panel.getByRole("button", { name: "打开商机" }).click();
  await expect(page).toHaveURL(new RegExp(`/twins/${dealId}$`));
});
