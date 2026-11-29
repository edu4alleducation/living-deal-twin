import { expect, test } from "@playwright/test";

const dealId = "00000000-0000-4000-8000-000000000141";
const personalId = "00000000-0000-4000-8000-000000000142";
const sharedId = "00000000-0000-4000-8000-000000000143";

test("homepage chat, actionable drawer and all saved chats share the same workspace", async ({ page }) => {
  await page.route("**/api/v1/chat/conversations", async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: [
      { id: personalId, title: "询盘整理", active: true, deal_id: null },
      { id: sharedId, title: "鹿特丹项目", active: true, deal_id: dealId },
    ] });
    const id = route.request().postDataJSON()?.deal_id;
    return route.fulfill({ json: { id: id ? sharedId : personalId, deal_id: id ?? null, items: [], next_cursor: null } });
  });
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "输入消息" })).toBeVisible();
  await expect(page.getByRole("button", { name: "问商机分身", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "安排验收", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "待办" }).click();
  const drawer = page.getByRole("dialog", { name: "待办与对话" });
  await expect(drawer.getByRole("heading", { name: "需要你关注" })).toBeVisible();
  await drawer.getByRole("button", { name: "查看全部对话" }).click();
  await expect(drawer.getByRole("region", { name: "工作区对话" }).getByRole("button", { name: "询盘整理" })).toBeVisible();
  await drawer.getByRole("region", { name: "商机对话" }).getByRole("button", { name: "鹿特丹项目" }).click();
  await expect(drawer).not.toBeVisible();
  await expect(page).toHaveURL(new RegExp(`deal=${dealId}`));
  await expect(page.getByRole("link", { name: "查看商机" })).toHaveAttribute("href", `/twins/${dealId}`);
  await expect(page.getByText("商机操作")).toBeVisible();
});

test("a PDF assessment can be reviewed and approved without leaving the chat", async ({ page }) => {
  const fileId = "00000000-0000-4000-8000-000000000144";
  const assessment = {
    status: "ready",
    title: "船厂循环泵询盘",
    buyer: "Rotterdam Marine",
    market: "NL",
    requirements: ["核对 96 m³/h 工况"],
  };
  const feed = { id: personalId, deal_id: null, next_cursor: null, items: [{
    position: 1, role: "assistant", channel: "web", content: "询盘已评估。",
    details: { assessment_file_id: fileId },
  }] };
  await page.route(`**/api/v1/chat/conversations/${personalId}/reopen`, route => route.fulfill({ json: feed }));
  await page.route(`**/api/v1/files/${fileId}`, route => route.fulfill({ json: { id: fileId, assessment } }));
  let approvals = 0;
  await page.route(`**/api/v1/files/${fileId}/approve-enquiry`, route => {
    expect(route.request().postDataJSON()).toEqual({ title: "船厂循环泵项目" });
    approvals += 1;
    return route.fulfill({ json: { id: fileId, assessment: { ...assessment, status: "approved", deal_id: dealId } } });
  });
  await page.goto(`/?chat=${personalId}`);
  await expect(page.getByText("核对 96 m³/h 工况")).toBeVisible();
  expect(approvals).toBe(0);
  await page.getByRole("textbox", { name: "商机名称" }).fill("船厂循环泵项目");
  await page.getByRole("button", { name: "确认创建商机" }).click();
  await expect(page.getByRole("link", { name: "查看已创建的商机" })).toHaveAttribute("href", `/twins/${dealId}`);
  expect(approvals).toBe(1);
  await expect(page).toHaveURL(`/?chat=${personalId}`);
});

test("the homepage stays blank until a new message or an explicitly selected chat", async ({ page }) => {
  const previous = {
    id: personalId, deal_id: null, next_cursor: null,
    items: [{ position: 1, role: "user", channel: "web", content: "上次的采购讨论", details: {} }],
  };
  let automaticOpens = 0;
  await page.route("**/api/v1/chat/conversations", route => {
    if (route.request().method() === "GET") return route.fulfill({
      json: [{ id: personalId, title: "上次的采购讨论", active: true, deal_id: null }],
    });
    automaticOpens++;
    return route.fulfill({ json: previous });
  });
  await page.route(`**/api/v1/chat/conversations/${personalId}/reopen`, route => route.fulfill({ json: previous }));

  await page.goto("/");
  await expect(page.getByRole("button", { name: "待办", exact: true })).toBeEnabled();
  await expect(page.getByRole("heading", { name: "今天想推进什么？" })).toBeVisible();
  await expect(page.getByText("上次的采购讨论", { exact: true })).toHaveCount(0);
  expect(automaticOpens).toBe(0);

  await page.getByRole("button", { name: "待办", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "待办与对话" });
  await drawer.getByRole("button", { name: "查看全部对话" }).click();
  await drawer.getByRole("button", { name: "上次的采购讨论" }).click();
  await expect(page).toHaveURL(`/?chat=${personalId}`);
  await expect(page.getByText("上次的采购讨论", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "开启新对话" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { name: "今天想推进什么？" })).toBeVisible();
  await expect(page.getByText("上次的采购讨论", { exact: true })).toHaveCount(0);
});

test("replying uses an assistant label and dots, and the brand resets an open chat", async ({ page }) => {
  const feed = { id: personalId, deal_id: null, next_cursor: null, items: [] };
  await page.route("**/api/v1/chat/conversations/new-home", route => route.fulfill({ json: feed }));
  let release!: () => void;
  const response = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/v1/chat/conversations/${personalId}/messages`, async route => {
    await response;
    await route.fulfill({ json: { ...feed, items: [
      { position: 1, role: "user", channel: "web", content: "有哪些待办？", details: {} },
      { position: 2, role: "assistant", channel: "web", content: "请核对采购资料。", details: {} },
    ] } });
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "待办", exact: true })).toBeEnabled();
  await page.getByRole("textbox", { name: "输入消息" }).fill("有哪些待办？");
  try {
    await page.getByRole("button", { name: "发送", exact: true }).click();
    const status = page.getByRole("status", { name: "知球正在回复" });
    await expect(status).toBeVisible();
    await expect(status.locator("i")).toHaveCount(3);
  } finally { release(); }
  const reply = page.getByRole("article").filter({ hasText: "请核对采购资料。" });
  await expect(reply.getByText("知球", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "知球", exact: true }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { name: "今天想推进什么？" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "输入消息" })).toHaveValue("");
});
