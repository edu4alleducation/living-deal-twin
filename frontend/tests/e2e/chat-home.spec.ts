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
  await page.getByRole("button", { name: "对话" }).click();
  const drawer = page.getByRole("dialog", { name: "待办与对话" });
  await expect(drawer.getByRole("heading", { name: /^需处理/ })).toBeVisible();
  await drawer.getByRole("tab", { name: "其他对话" }).click();
  const other = drawer.getByRole("tabpanel", { name: "其他对话" });
  const personalSearch = other.getByRole("searchbox", { name: "搜索其他对话" });
  const personal = other.getByRole("button", { name: "询盘整理", exact: true });
  await personalSearch.fill("出口");
  await expect(personal).toHaveCount(0);
  await expect(other.getByText("没有匹配的其他对话。")).toBeVisible();
  await personalSearch.fill("  询盘  ");
  await expect(personal).toBeVisible();
  await drawer.getByRole("tab", { name: "商机对话" }).click();
  await drawer.getByRole("tabpanel", { name: "商机对话" }).getByRole("button", { name: "鹿特丹项目" }).click();
  await expect(drawer).not.toBeVisible();
  await expect(page).toHaveURL(new RegExp(`deal=${dealId}`));
  await expect(page.getByRole("complementary", { name: "商机详情" })).toBeVisible();
  await expect(page.getByText("商机操作", { exact: true })).toHaveCount(0);
});

test("approving a compact PDF review opens the deal chat with its checklist", async ({ page }) => {
  const fileId = "00000000-0000-4000-8000-000000000144";
  const assessment = {
    status: "ready",
    title: "船厂循环泵询盘",
    buyer: "Rotterdam Marine",
    market: "NL",
    requirements: ["核对 96 m³/h 工况"],
    findings: [
      { kind: "product", status: "met", explanation: "A long finding that belongs in the deal details." },
      { kind: "compliance", status: "unresolved", explanation: "Provide the tariff code for the shipment." },
    ],
  };
  const feed = { id: personalId, deal_id: null, next_cursor: null, items: [{
    position: 1, role: "assistant", channel: "web", content: "询盘已评估。",
    details: { assessment_file_id: fileId },
  }] };
  await page.route(`**/api/v1/chat/conversations/${personalId}/reopen`, route => route.fulfill({ json: feed }));
  await mockApprovedDealChat(page);
  await page.route(`**/api/v1/files/${fileId}`, route => route.fulfill({ json: { id: fileId, assessment } }));
  let approvals = 0;
  await page.route(`**/api/v1/files/${fileId}/approve-enquiry`, route => {
    expect(route.request().postDataJSON()).toEqual({ title: "船厂循环泵项目" });
    approvals += 1;
    return route.fulfill({ json: { id: fileId, assessment: { ...assessment, status: "approved", deal_id: dealId } } });
  });
  await page.goto(`/?chat=${personalId}`);
  await expect(page.getByText("核对 96 m³/h 工况")).toBeVisible();
  await expect(page.getByText("已核对 1 项")).toBeVisible();
  await expect(page.getByText("待核验 1 项")).toBeVisible();
  await expect(page.getByText(assessment.findings[0].explanation)).toHaveCount(0);
  expect(approvals).toBe(0);
  await page.getByRole("textbox", { name: "商机名称" }).fill("船厂循环泵项目");
  await page.getByRole("button", { name: "确认创建商机" }).click();
  const confirmation = page.getByText("商机已创建。你现在可以在此商机对话中继续处理。", { exact: true });
  await expect(confirmation).toBeVisible();
  await expect(confirmation.locator("xpath=ancestor::article").locator("[data-enquiry-created]"))
    .not.toHaveCSS("box-shadow", "none");
  const pending = page.getByRole("heading", { name: "待处理", exact: true });
  await expect(pending).toBeVisible();
  await expect(confirmation.locator("xpath=ancestor::article").getByRole("heading")).toHaveCount(0);
  expect((await confirmation.boundingBox())!.y).toBeLessThan((await pending.boundingBox())!.y);
  expect(approvals).toBe(1);
  await expect(page).toHaveURL(`/?deal=${dealId}`);
  await expect(page.getByRole("link", { name: "查看买方要求" })).toHaveCount(0);
});

async function mockApprovedDealChat(page: import("@playwright/test").Page) {
  await page.route("**/api/v1/chat/conversations", route => {
    if (route.request().method() !== "POST") return route.fallback();
    expect(route.request().postDataJSON()).toEqual({ deal_id: dealId });
    return route.fulfill({ json: { id: sharedId, deal_id: dealId, next_cursor: null, items: [{
      position: 2, role: "assistant", channel: "web",
      content: "商机已创建。你现在可以在此商机对话中继续处理。",
      details: { enquiry_created: true },
    }, {
      position: 3, role: "assistant", channel: "web", content: "报价前还有核验事项。",
      details: { sections: [
        { label: "已核对", text: "• 实测流量" },
        { label: "待处理", text: "• 进口合规" },
      ] },
    }] } });
  });
}

test("an interrupted approval response recovers the deal that was created", async ({ page }) => {
  const fileId = "00000000-0000-4000-8000-000000000145";
  const assessment = { status: "ready", title: "船厂循环泵询盘" };
  let approved = false;
  let submissions = 0;
  await mockApprovedDealChat(page);

  await page.route(`**/api/v1/chat/conversations/${personalId}/reopen`, route => route.fulfill({
    json: { id: personalId, deal_id: null, next_cursor: null, items: [{
      position: 1, role: "assistant", channel: "web", content: "询盘已评估。",
      details: { assessment_file_id: fileId },
    }] },
  }));
  await page.route(`**/api/v1/files/${fileId}`, route => route.fulfill({
    json: { id: fileId, assessment: approved ? { ...assessment, status: "approved", deal_id: dealId } : assessment },
  }));
  await page.route(`**/api/v1/files/${fileId}/approve-enquiry`, route => {
    submissions++;
    approved = true;
    return route.fulfill({ status: 503, json: { error: { code: "backend_unavailable", message: "暂时无法连接业务服务，请稍后重试。" } } });
  });

  await page.goto(`/?chat=${personalId}`);
  await page.getByRole("button", { name: "确认创建商机", exact: true }).click();
  await expect(page).toHaveURL(`/?deal=${dealId}`);
  await expect(page.getByRole("heading", { name: "待处理", exact: true })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "暂时无法连接业务服务" })).toHaveCount(0);
  expect(submissions).toBe(1);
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
  await expect(page.getByRole("button", { name: "对话", exact: true })).toBeEnabled();
  await expect(page.getByRole("heading", { name: "今天想推进什么？" })).toBeVisible();
  await expect(page.getByText("上次的采购讨论", { exact: true })).toHaveCount(0);
  expect(automaticOpens).toBe(0);

  await page.getByRole("button", { name: "对话", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "待办与对话" });
  await drawer.getByRole("tab", { name: "其他对话" }).click();
  await drawer.getByRole("button", { name: "上次的采购讨论", exact: true }).click();
  await expect(page).toHaveURL(`/?chat=${personalId}`);
  await expect(page.getByText("上次的采购讨论", { exact: true })).toBeVisible();
  for (const name of ["选择商机", "更新商机", "新建商机", "上传合规资料"]) {
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
  }

  await page.getByRole("button", { name: "开启新对话" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { name: "今天想推进什么？" })).toBeVisible();
  await expect(page.getByText("上次的采购讨论", { exact: true })).toHaveCount(0);
});

test("new deal sends an intake request immediately and asks for the buyer enquiry", async ({ page }) => {
  const prompt = "我想新建商机。";
  const guidance = "请上传买方询盘 PDF。也可以直接告诉我买方名称、目的地和所需产品或规格。收到后，我会整理商机草稿供你确认。";
  const feed = { id: personalId, deal_id: null, next_cursor: null, items: [] };
  await page.route("**/api/v1/chat/conversations/new-home", route => route.fulfill({ json: feed }));
  await page.route(`**/api/v1/chat/conversations/${personalId}/messages`, async route => {
    const data = await new Response(new Uint8Array(route.request().postDataBuffer()!), {
      headers: { "Content-Type": route.request().headers()["content-type"] },
    }).formData();
    expect(data.get("text")).toBe(prompt);
    await route.fulfill({ json: { ...feed, items: [
      { position: 1, role: "user", channel: "web", content: prompt, details: {} },
      { position: 2, role: "assistant", channel: "web", content: guidance, details: {} },
    ] } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "新建商机", exact: true }).click();
  await expect(page.getByText(prompt, { exact: true })).toBeVisible();
  await expect(page.getByText(guidance, { exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "输入消息" })).toHaveValue("");
  await expect(page.getByRole("button", { name: "添加 PDF" })).toBeEnabled();
});

test("replying uses an assistant label and dots, and the brand restores an open chat", async ({ page }) => {
  const feed = { id: personalId, deal_id: null, next_cursor: null, items: [] };
  await page.route("**/api/v1/chat/conversations/new-home", route => route.fulfill({ json: feed }));
  const items = [
    { position: 1, role: "user", channel: "web", content: "有哪些待办？", details: {} },
    { position: 2, role: "assistant", channel: "web", content: "请核对采购资料。", details: {} },
  ];
  await page.route(`**/api/v1/chat/conversations/${personalId}/reopen`, route => route.fulfill({ json: { ...feed, items } }));
  let release!: () => void;
  const response = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/v1/chat/conversations/${personalId}/messages`, async route => {
    await response;
    await route.fulfill({ json: { ...feed, items } });
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "对话", exact: true })).toBeEnabled();
  await page.getByRole("textbox", { name: "输入消息" }).fill("有哪些待办？");
  try {
    await page.getByRole("button", { name: "发送", exact: true }).click();
    const status = page.getByRole("status", { name: "知球正在回复" });
    await expect(status).toBeVisible();
    await expect(status.locator("i")).toHaveCount(3);
  } finally { release(); }
  const reply = page.getByRole("article").filter({ hasText: "请核对采购资料。" });
  await expect(reply.getByText("知球", { exact: true })).toBeVisible();
  await expect(reply.getByText("请核对采购资料。")).toHaveCSS("font-size", "14px");
  await page.getByRole("textbox", { name: "输入消息" }).fill("保留这条草稿");
  await page.getByRole("link", { name: "交付排程", exact: true }).click();
  await expect(page).toHaveURL(/\/schedule$/);
  await page.getByRole("link", { name: "知球", exact: true }).click();
  await expect(reply).toBeVisible();
  await expect(page.getByRole("textbox", { name: "输入消息" })).toHaveValue("保留这条草稿");
  await page.getByRole("button", { name: "开启新对话", exact: true }).click();
  await expect(page.getByRole("heading", { name: "今天想推进什么？" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "输入消息" })).toHaveValue("");
});

test("only other chats reveal a delete control and deal mascot colors stay stable", async ({ page }) => {
  const portfolio = Array.from({ length: 45 }, (_, slot) => ({
    title: `颜色商机 ${slot}`,
    id: `00000000-0000-4000-8000-${String(400 + slot).padStart(12, "0")}`,
    deal_id: `00000000-0000-4000-8000-${String(400 + slot).padStart(12, "0")}`,
    active: true, mascot_slot: slot, closed: false,
  }));
  let deleted = false;
  let title = "荷兰清关资料清单";
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: [
    ...portfolio,
    ...(!deleted ? [{ id: personalId, title, active: true, deal_id: null }] : []),
  ] }));
  await page.route(`**/api/v1/chat/conversations/${personalId}`, route => {
    if (route.request().method() === "PATCH") {
      title = route.request().postDataJSON().title;
      return route.fulfill({ json: { id: personalId, title, active: true, deal_id: null } });
    }
    expect(route.request().method()).toBe("DELETE");
    deleted = true;
    return route.fulfill({ status: 204 });
  });
  await page.goto("/");
  const toggle = page.getByRole("button", { name: "对话", exact: true });
  await toggle.click();
  const drawer = page.getByRole("dialog", { name: "待办与对话" });
  const deals = drawer.getByRole("tabpanel", { name: "商机对话" });
  const paths = deals.getByRole("button", { name: /^颜色商机/ }).locator("svg path:first-child");
  await expect(paths).toHaveCount(45);
  const fills = await paths.evaluateAll(nodes => nodes.map(node => node.getAttribute("fill")));
  expect(new Set(fills).size).toBe(45);
  expect(fills[0]).toContain(" 66%");
  expect(fills[10]).toContain(" 82%");
  expect(fills[20]).toContain(" 50%");
  expect(fills[30]).toContain(" 58%");
  await expect(deals.getByRole("button", { name: /^(删除|编辑对话名称)/ })).toHaveCount(0);
  await expect(deals.getByRole("button", { name: "颜色商机 0", exact: true }).locator("svg")).toHaveCount(1);

  await drawer.getByRole("tab", { name: "其他对话" }).click();
  const other = drawer.getByRole("tabpanel", { name: "其他对话" });
  await other.getByRole("button", { name: "荷兰清关资料清单", exact: true }).hover();
  await other.getByRole("button", { name: /^编辑对话名称/ }).click();
  const rename = page.getByRole("dialog", { name: "编辑对话名称" });
  await rename.getByRole("textbox", { name: "对话名称" }).fill("荷兰泵清关准备");
  await rename.getByRole("button", { name: "保存", exact: true }).click();
  await expect(rename).not.toBeVisible();
  await page.mouse.move(20, 20);
  await page.getByRole("tab", { name: "其他对话" }).focus();
  const row = other.getByRole("button", { name: "荷兰泵清关准备", exact: true });
  await expect(row.locator("svg path").first()).toHaveAttribute("fill", "#adb4be");
  const remove = other.getByRole("button", { name: /删除对话/ });
  await expect(remove).toHaveCSS("opacity", "0");
  const rowBackground = await row.evaluate(element => getComputedStyle(element).backgroundColor);
  await row.hover();
  await expect(row).toHaveCSS("background-color", rowBackground);
  await expect(row).toHaveCSS("border-color", "rgb(98, 173, 255)");
  await expect(row).not.toHaveCSS("box-shadow", "none");
  await expect(remove).toHaveCSS("opacity", "1");
  await expect(remove).toHaveCSS("color", "rgb(255, 177, 181)");
  await remove.hover();
  await expect(remove).toHaveCSS("color", "rgb(255, 97, 117)");
  await expect(remove).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(row).toHaveCSS("border-color", "rgb(98, 173, 255)");
  await remove.click();
  await other.getByRole("button", { name: "取消" }).click();
  expect(deleted).toBe(false);
  await remove.click();
  await other.getByRole("button", { name: "删除", exact: true }).click();
  await expect(row).toHaveCount(0);
  expect(deleted).toBe(true);

  portfolio[0].closed = true;
  portfolio.reverse();
  await drawer.getByRole("button", { name: "关闭待办" }).click();
  await toggle.click();
  await drawer.getByText(/已结束/).click();
  await expect(deals.getByRole("button", { name: "颜色商机 0", exact: true }).locator("svg path").first()).toHaveAttribute("fill", fills[0]!);
});


test("a deal avatar appears only once its saved color is known", async ({ page }) => {
  const id = "10000000-0000-4000-8000-000000000001";
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/chat/conversations", async route => {
    await wait;
    return route.fulfill({ json: [{
      id, deal_id: id, title: "P100 工业泵 · 德国供货合作", active: true, mascot_slot: 0,
    }] });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "对话", exact: true }).click();
  const row = page.getByRole("dialog").getByRole("button", { name: /P100 工业泵 · 德国供货合作/ });
  try {
    await expect(row).toBeVisible();
    await expect(row.locator("svg")).toHaveCount(0);
  } finally {
    release();
  }
  await expect(row.locator("svg path").first()).toHaveAttribute("fill", "hsl(0 72% 66%)");
});
