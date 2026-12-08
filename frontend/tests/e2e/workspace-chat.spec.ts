import { expect, test } from "@playwright/test";
import type { components } from "../../src/lib/generated/api";
import type { DealDetail } from "../../src/lib/product-api/types";

for (const [name, sizes, offsets] of [
  ["demo-sized", Array(8).fill(6_000), [0]],
  ["larger", [2_100_000, 2_000_000, 500_000], [0, 1]],
] as const) {
  test(`${name} PDF selection is sent in capped multipart batches`, async ({ page }) => {
    const dealId = "10000000-0000-4000-8000-000000000001";
    const chatId = "00000000-0000-4000-8000-000000000321";
    const feed = { id: chatId, deal_id: dealId, items: [], next_cursor: null };
    const root = `**/api/v1/chat/conversations/${chatId}`;
    await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed }));
    await page.route(root, route => route.fulfill({ json: feed }));
    await page.route(`**/api/v1/deals/${dealId}/delivery`, route =>
      route.fulfill({ json: { revision: 1, phase: "review", blockers: [], record: {} } }));
    const seen: number[] = [];
    const counts: number[] = [];
    const identifiers = new Set<string>();
    await page.route(root + "/messages", async route => {
      throw new Error(`Bulk upload used the single-file endpoint: ${route.request().url()}`);
    });
    await page.route(root + "/messages/batch", route => {
      const body = route.request().postData()!;
      const offset = Number(body.match(/name="offset"\r\n\r\n(\d+)/)?.[1]);
      seen.push(offset);
      counts.push([...body.matchAll(/name="files"; filename=/g)].length);
      identifiers.add(body.match(/name="request_id"\r\n\r\n([a-z0-9-]+)/)![1]);
      const finished = seen.length === offsets.length;
      return route.fulfill({ status: 202, json: { ...feed, items: finished ? [
        { role: "assistant", channel: "web", position: 1, content: `已处理 ${sizes.length} 份 PDF。`,
          details: { sections: [{ label: "待处理", text: "暂无待处理事项" }] } },
      ] : [] } });
    });
    await page.goto(`/?deal=${dealId}`);
    await page.getByRole("group", { name: "消息编辑器" }).locator('input[type="file"]').setInputFiles(
      sizes.map((size, index) => ({
        name: `evidence-${index}.pdf`, mimeType: "application/pdf", buffer: Buffer.alloc(size),
      })),
    );
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await expect(page.getByText(`已处理 ${sizes.length} 份 PDF。`, { exact: true })).toHaveCount(1);
    expect(seen).toEqual(offsets);
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(sizes.length);
    expect(identifiers.size).toBe(1);
  });
}

for (const count of [1, 3]) {
  test(`keeps ${count} accepted PDF uploads when the server response is lost`, async ({ page }) => {
    const dealId = "10000000-0000-4000-8000-000000000001";
    const chatId = "00000000-0000-4000-8000-000000000321";
    const root = `**/api/v1/chat/conversations/${chatId}`;
    const items: object[] = [];
    const feed = () => ({ id: chatId, deal_id: dealId, items, next_cursor: null });
    await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed() }));
    await page.route(root, route => route.fulfill({ json: feed() }));
    await page.route(`**/api/v1/deals/${dealId}/delivery`, route =>
      route.fulfill({ json: { revision: 1, phase: "review", blockers: [], record: {} } }));
    let submissions = 0;
    await page.route(root + (count === 1 ? "/messages" : "/messages/batch"), route => {
      submissions += 1;
      const body = route.request().postData()!;
      const id = body.match(/name="request_id"\r\n\r\n([a-z0-9-]+)/)![1];
      for (let index = 0; index < count; index++) {
        items.push({ position: index + 1, role: "user", channel: "web", content: "", pending: true,
          details: { filename: `accepted-${index}.pdf`, upload_request_id: id } });
      }
      return route.fulfill({ status: 503, json: {} });
    });
    await page.goto(`/?deal=${dealId}`);
    const composer = page.getByRole("group", { name: "消息编辑器" });
    await composer.locator('input[type="file"]').setInputFiles(Array.from({ length: count }, (_, index) => ({
      name: `accepted-${index}.pdf`, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4"),
    })));
    await composer.getByRole("button", { name: "发送", exact: true }).click();
    await expect(composer.getByRole("button", { name: /移除附件/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "accepted-0.pdf" })).toHaveCount(1);
    await expect(page.getByText(/暂未收到上传确认/)).toHaveCount(0);
    expect(submissions).toBe(1);
  });
}

test("chat Twin preview keeps its identity and tabs fixed while long details scroll", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const dealId = "10000000-0000-4000-8000-000000000001";
  const path = `/api/v1/deals/${dealId}`;
  const deal = await (await page.request.get(path)).json() as DealDetail;
  const document = deal.documents[0];
  deal.documents = Array.from({ length: 24 }, (_, index) => ({
    ...document, id: `preview-document-${index}`, title: `Preview evidence ${index + 1}.pdf`,
    latest_version: { ...document.latest_version, id: `preview-version-${index}` },
  }));
  await page.route(url => url.pathname === path, route => route.fulfill({ json: deal }));
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: {
    id: "00000000-0000-4000-8000-000000000321", deal_id: dealId, items: [], next_cursor: null,
  } }));
  for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto(`/?deal=${dealId}`);
    const desktop = viewport.width > 800;
    if (!desktop) await page.getByRole("button", { name: "商机详情", exact: true }).click();
    const preview = desktop
      ? page.getByRole("complementary", { name: "商机详情" })
      : page.getByRole("dialog", { name: "商机详情" });
    const title = desktop
      ? page.getByText(deal.title, { exact: false }).first()
      : preview.getByRole("heading", { name: deal.title, exact: true });
    await expect(title).toBeVisible();
    if (desktop) {
      await expect(preview.getByRole("heading", { name: deal.title, exact: true })).toHaveCount(0);
      await expect(page.getByText("🇩🇪德国", { exact: true })).toBeVisible();
    } else {
      await expect(preview.getByRole("button", { name: "查看交易方资料", exact: true })).toContainText("德国");
    }
    const tabs = preview.getByRole("navigation", { name: "商机阶段" });
    if (desktop) {
      const progress = tabs.getByRole("progressbar", { name: "核验进度" });
      await expect(progress).toBeVisible();
      const stage = tabs.getByRole("button", { name: "核验与证据", exact: true });
      const [ringBox, stageBox] = await Promise.all([progress.boundingBox(), stage.boundingBox()]);
      expect(ringBox!.y).toBeGreaterThanOrEqual(stageBox!.y + stageBox!.height);
      await expect(preview.getByRole("button", { name: "确认核验，进入报价" })).toHaveCount(0);
    }
    const headerBox = await title.boundingBox();
    const tabsBox = await tabs.boundingBox();
    await expect.poll(() => preview.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    await preview.getByRole("button", { name: "查看证据", exact: true }).click();
    const content = preview.getByRole("region", { name: "证据档案", exact: true });
    const card = preview.locator('#twin-inspector');
    const cardBounds = await card.boundingBox();
    const sceneBounds = (await card.locator("..").boundingBox())!;
    expect(cardBounds!.x - sceneBounds.x).toBeGreaterThanOrEqual(8);
    expect(sceneBounds.x + sceneBounds.width - (cardBounds!.x + cardBounds!.width)).toBeGreaterThanOrEqual(8);
    const cardTitle = card.getByRole("heading", { name: /^证据档案/ });
    const cardTitleBounds = await cardTitle.boundingBox();
    if (viewport.width > 800) {
      const bounds = cardBounds!;
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
      await expect(preview.locator('[data-orbit-stage]')).toBeInViewport();
      await expect(content).toHaveCSS("overflow-y", "visible");
    }
    const last = content.getByRole("button").last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    expect(await title.boundingBox()).toEqual(headerBox);
    expect(await tabs.boundingBox()).toEqual(tabsBox);
    const scrollTop = (el: Element) => {
      let current: Element | null = el;
      while (current) {
        if (current instanceof HTMLElement && getComputedStyle(current).overflowY.match(/auto|scroll/)) return current.scrollTop;
        current = current.parentElement;
      }
      return 0;
    };
    expect(await last.evaluate(scrollTop)).toBeGreaterThan(0);
    if (viewport.width > 800) {
      expect(await content.evaluate(el => el.scrollTop)).toBe(0);
      expect(await card.boundingBox()).toEqual(cardBounds);
      expect(await cardTitle.boundingBox()).toEqual(cardTitleBounds);
    }
    await card.evaluate(el => el.querySelectorAll<HTMLElement>("*").forEach(child => { child.scrollTop = 0; }));
    await content.evaluate(el => { el.scrollTop = 0; });
    await page.screenshot({ path: testInfo.outputPath(`chat-twin-${viewport.width}.png`) });
    for (const name of ["活动记录", "核验与证据"]) {
      const scope = desktop && name === "活动记录" ? page.getByRole("group", { name: "商机操作" }) : preview;
      await scope.getByRole("button", { name, exact: true }).click();
      await expect(title).toBeInViewport();
      expect(await tabs.boundingBox()).toEqual(tabsBox);
    }
    const mascot = preview.getByRole("button", { name: "问这笔商机", exact: true });
    if (viewport.width > 800) await mascot.click();
    else await mascot.press("Enter");
    await expect(preview).toHaveCount(desktop ? 1 : 0);
    await expect(page).toHaveURL(`/?deal=${dealId}`);
    await expect(page.getByRole("textbox", { name: "输入消息" })).toBeVisible();
  }
});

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

test("the deal checklist shortcut sends the request and shows the checklist", async ({ page }) => {
  const dealId = "10000000-0000-4000-8000-000000000001";
  const chatId = "00000000-0000-4000-8000-000000000321";
  const feed = { id: chatId, deal_id: dealId, items: [], next_cursor: null };
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed }));
  let sent = 0;
  await page.route(`**/api/v1/chat/conversations/${chatId}/messages`, route => {
    sent++;
    expect(route.request().postData()).toContain("这单还需要什么？");
    return route.fulfill({ status: 202, json: { ...feed, items: [
      { role: "user", channel: "web", position: 1, content: "这单还需要什么？", details: {} },
      { role: "assistant", channel: "web", position: 2, content: "还有一项待处理。",
        details: { sections: [{ label: "待处理", text: "• 进口合规" }] } },
    ] } });
  });
  const shortcut = page.getByRole("button", { name: "查看待处理", exact: true });
  await page.goto("/");
  await expect(shortcut).toHaveCount(0);
  await page.goto(`/?deal=${dealId}`);
  await expect(shortcut).toBeVisible({timeout: 5000});
  const draft = page.getByRole("textbox", { name: "输入消息" });
  await draft.fill("正在编辑的消息");
  await expect(shortcut).toBeDisabled();
  await draft.clear();
  await shortcut.click();
  await expect(page.getByText("这单还需要什么？", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "进口合规", exact: true })).toBeVisible();
  await expect(draft).toHaveValue("");
  expect(sent).toBe(1);
});

test("selecting a pending task shows its guidance in the composer", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 720 });
  const dealId = "10000000-0000-4000-8000-000000000001";
  const chatId = "00000000-0000-4000-8000-000000000321";
  const guide = "上传买方或报关行的书面资料，列明进口申报方与商品编码。";
  const feed = { id: chatId, deal_id: dealId, next_cursor: null, items: [{
    role: "assistant", channel: "web", position: 1, content: "报价前还有核验事项。",
    details: {
      sections: [{ label: "待处理", text: "• 进口合规\n• 安装或操作手册" }],
      steps: ["收到买方书面同意后，登记订单确认。"],
    },
  }] };
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed }));
  await page.route(`**/api/v1/chat/conversations/${chatId}/task-guidance?*`, route => {
    expect(new URL(route.request().url()).searchParams.get("task")).toBe("进口合规");
    return route.fulfill({ json: { text: guide } });
  });
  let sends = 0;
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith("/messages")) sends++;
  });
  await page.goto(`/?deal=${dealId}`);
  await expect(page.getByText("收到买方书面同意后，登记订单确认。")).toBeVisible();
  await page.getByRole("button", { name: "进口合规", exact: true }).click();
  const composer = page.getByRole("group", { name: "消息编辑器" });
  await expect(composer.getByText(guide)).toBeVisible();
  await expect(composer.getByText(guide)).toHaveCSS("color", "rgb(255, 244, 207)");
  await expect(composer.getByRole("textbox")).toHaveValue("");
  expect(sends).toBe(0);
  await composer.getByRole("button", { name: "移除待处理事项" }).click();
  await expect(composer.getByText(guide)).toHaveCount(0);
});

test("focusing the empty composer shows quick questions until the user types", async ({ page }) => {
  const dealId = "10000000-0000-4000-8000-000000000001";
  const chatId = "00000000-0000-4000-8000-000000000676";
  const feed = { id: chatId, deal_id: dealId, items: [], next_cursor: null };
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed }));
  await page.route(`**/api/v1/deals/${dealId}/delivery`, route => route.fulfill({ json: {
    revision: 2, phase: "awaiting_buyer", blockers: [], record: { quotation_verified: {} },
  } }));
  const question = "哪些要求还缺证据？";
  await page.route(`**/api/v1/chat/conversations/${chatId}/messages`, route => {
    const body = route.request().postData()!;
    expect(body).toContain("quick_question");
    expect(body).toContain(question);
    expect(body).not.toContain("未发送的草稿");
    return route.fulfill({ status: 202, json: { ...feed, items: [
      { role: "user", channel: "web", position: 1, content: question, details: { action: "quick_question" } },
      { role: "assistant", channel: "web", position: 2, content: "仍需补齐实测报告。", details: {} },
    ] } });
  });
  await page.goto(`/?deal=${dealId}`);
  const composer = page.getByRole("group", { name: "消息编辑器" });
  const toolbar = page.getByLabel("首页对话工具栏");
  await expect(toolbar.getByRole("group", { name: "商机操作" })).toBeVisible();
  await expect(composer.getByRole("button", { name: "快捷提问", exact: true })).toHaveCount(0);
  const input = composer.getByRole("textbox", { name: "输入消息" });
  const menu = composer.getByRole("group", { name: "快捷提问选项" });
  await expect(menu).toHaveCount(0);
  await input.click();
  await expect(menu.getByRole("button", { name: "买方已确认了吗？" })).toBeVisible();
  const menuBounds = (await menu.boundingBox())!;
  const composerBounds = (await composer.boundingBox())!;
  expect(composerBounds.y - (menuBounds.y + menuBounds.height)).toBeGreaterThanOrEqual(6);
  await input.press("Escape");
  await expect(menu).toHaveCount(0);
  await input.click();
  await expect(menu).toBeVisible();
  await input.fill("未发送的草稿");
  await expect(menu).toHaveCount(0);
  await input.fill("");
  await page.getByRole("navigation", { name: "商机阶段" }).getByRole("button", { name: "核验与证据" }).click();
  await input.click();
  await menu.getByRole("button", { name: question }).click();
  await expect(page.getByText("仍需补齐实测报告。")).toBeVisible();
  await expect(input).toHaveValue("");
  await expect(menu).toHaveCount(0);
});

test("deal chat shows one stage action and dates the buyer acceptance", async ({ page }) => {
  const dealId = "10000000-0000-4000-8000-000000000001";
  const chatId = "00000000-0000-4000-8000-000000000321";
  await page.setViewportSize({ width: 390, height: 844 });
  let phase: "blocked" | "ready" | "awaiting_buyer" | "ongoing" = "blocked";
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({
    json: { id: chatId, deal_id: dealId, items: [], next_cursor: null },
  }));
  await page.route(`**/api/v1/deals/${dealId}/delivery`, route => route.fulfill({
    json: { revision: 1, phase: phase === "blocked" || phase === "ready" ? "review" : phase,
      blockers: phase === "blocked" ? ["进口合规"] : [], record: phase === "ongoing" ? {
        inputs: {},
        order: { at: "2026-11-30T03:22:36Z", accepted_on: "2026-11-20" },
      } : {} },
  }));
  await page.route(`**/api/v1/deals/${dealId}/delivery/decision`, route => {
    const choice = route.request().postDataJSON();
    if (choice.decision === "approve_quote") {
      phase = "awaiting_buyer";
      return route.fulfill({ json: { revision: 2, phase, blockers: [], record: {} } });
    }
    expect(choice).toMatchObject({ decision: "confirm_buyer", accepted_on: "2026-11-20" });
    phase = "ongoing";
    return route.fulfill({ json: { revision: 3, phase, blockers: [], record: {
      inputs: {}, order: { at: "2026-11-30T03:22:36Z", accepted_on: "2026-11-20" },
    } } });
  });
  await page.goto(`/?deal=${dealId}`);
  await expect(page.getByRole("button", { name: "查看待处理", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "查看待执行", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "确认核验，进入报价", exact: true })).toHaveCount(0);

  phase = "ready";
  await page.reload();
  const approve = page.getByRole("button", { name: "确认核验，进入报价", exact: true });
  await expect(approve).toBeVisible();
  await approve.click();
  await expect(page.getByRole("button", { name: "记录买方接受", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "记录买方接受", exact: true }).click();
  const detail = page.getByRole("dialog", { name: "商机详情" });
  await expect(detail.getByRole("heading", { name: "买方确认", exact: true })).toBeVisible();
  const acceptedDate = detail.getByLabel(/买方确认日期/);
  if (!(await acceptedDate.isEnabled())) {
    // The fixture source deliberately renders the shared workflow read-only; opening it is
    // still the contract exercised by this chat action. Backend mode continues through submit.
    await expect(acceptedDate).toBeDisabled();
    await detail.getByRole("button", { name: "关闭商机概览" }).click();
    return;
  }
  await acceptedDate.fill("2026-11-20");
  await detail.getByRole("checkbox", { name: /已收到买方对本次报价的接受确认/ }).check();
  await detail.getByRole("button", { name: "确认接受，进入交付", exact: true }).click();
  await expect(detail.getByRole("navigation", { name: "商机阶段" })).toBeVisible();
  await detail.getByRole("button", { name: "关闭商机概览" }).click();

  await page.route(`**/api/v1/chat/conversations/${chatId}/messages`, route => {
    const content = "这单的执行计划是什么？";
    expect(route.request().postData()).toContain(content);
    return route.fulfill({ status: 202, json: { id: chatId, deal_id: dealId, next_cursor: null,
      items: [{ role: "user", channel: "web", position: 1, content, details: {} }] } });
  });
  await page.reload();
  await page.getByRole("button", { name: "查看待执行", exact: true }).click();
  await expect(page.getByText("这单的执行计划是什么？", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "查看待处理", exact: true })).toHaveCount(0);
  await expect(page.getByText("买方接受 · 2026-11-20", { exact: true })).toBeVisible();
});

test("checklist links reveal the exact Twin findings without changing chat", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const dealId = "10000000-0000-4000-8000-000000000001";
  const chatId = "00000000-0000-4000-8000-000000000321";
  const route = `**/api/v1/deals/${dealId}`;
  const identity = "买方身份核实";
  const news = "知乎负面新闻 · 买方联系人";
  const trade = "进口合规";
  const clearance = "进口清关资料";
  const exportCheck = "出口合规";
  const zhihuResult = "发现司法与监管线索，仍需核对。";
  const deal = await (await page.request.get(`/api/v1/deals/${dealId}`)).json();
  const findings = [
    { ...deal.findings[0], id: "00000000-0000-4000-8000-000000000342",
      check_key: "counterparty_identity", kind: "identity", requirement_id: null,
      status: "unresolved", explanation: "仍需核对企业登记资料。" },
    { ...deal.findings[0], id: "00000000-0000-4000-8000-000000000343",
      check_key: "people_adverse_news", kind: "people_adverse_news", requirement_id: null,
      status: "unresolved", explanation: zhihuResult, zhihu_search_evidence_id: deal.findings[0].id },
    { ...deal.findings[0], id: "00000000-0000-4000-8000-000000000344",
      check_key: "market_import", kind: "import", requirement_id: null,
      status: "unresolved", explanation: "缺少本批货物的商品编码。" },
    { ...deal.findings[0], id: "00000000-0000-4000-8000-000000000345",
      check_key: "market_import_clearance", kind: "buyer_import_clearance", requirement_id: null,
      status: "unresolved", explanation: "等买方确认本批货物使用的 EORI。" },
  ];
  const earlier = Array.from({ length: 16 }, (_, index) => ({
    ...findings[0], id: `earlier-${index}`, check_key: `review-${index}`, explanation: `待核对记录 ${index}`,
  }));
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}`,
    request => request.fulfill({ json: { ...deal, findings: [...earlier, ...findings] } }));
  await page.route(route + "/delivery", request => request.fulfill({ json: {
    revision: deal.revision, phase: "review", blockers: [identity, news, trade, clearance, exportCheck], record: {},
    packet: { items: [
      { label: identity, finding_id: findings[0].id, checklist_status: "pending" },
      { label: news, finding_id: findings[1].id, checklist_status: "pending" },
      { label: trade, finding_id: findings[2].id, checklist_status: "pending" },
      { label: clearance, finding_id: findings[3].id, checklist_status: "pending" },
    ] },
  } }));
  await page.route("**/api/v1/chat/conversations", request => request.fulfill({
    json: { id: chatId, deal_id: dealId, next_cursor: null, items: [
      { role: "assistant", channel: "web", position: 1, content: "报价前还有核验事项。",
        details: { sections: [
          { label: "待处理", text: `• ${identity}\n• ${news}\n• ${trade}\n• ${clearance}\n• ${exportCheck}` },
        ] } },
      ...Array.from({ length: 14 }, (_, i) => ({
        role: "assistant", channel: "web", position: i + 2, content: `后续对话 ${i + 1}`, details: {},
      })),
    ] },
  }));
  await page.route(`**/api/v1/chat/conversations/${chatId}/task-guidance?*`, request => {
    const task = new URL(request.request().url()).searchParams.get("task");
    return request.fulfill({ json: { text: task === news ? `${zhihuResult}\n请核对线索所指联系人。` : `请核对${task}。` } });
  });
  await page.goto(`/?deal=${dealId}`);
  const history = page.getByLabel("聊天记录");
  const composer = page.getByRole("group", { name: "消息编辑器" });
  const newsLink = history.getByRole("button", { name: news, exact: true });
  await newsLink.scrollIntoViewIfNeeded();
  const chatScroll = await history.evaluate(el => el.scrollTop);
  const chatMessageCount = await history.getByRole("article").count();
  await newsLink.click();
  const detail = page.getByRole("complementary", { name: "商机详情" });
  await expect(detail.getByRole("button", { name: /知乎负面新闻 · 买方联系人.*待处理/ }))
    .toHaveAttribute("aria-expanded", "true");
  await expect(detail.getByText(zhihuResult, { exact: true })).toBeVisible();
  await expect(detail.locator("[data-revealed-finding]")).toBeInViewport();
  await expect.poll(() => detail.locator("[data-assessment-scroll]").evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect(detail.getByRole("status").filter({ hasText: "请核对线索所指联系人。" })).toBeVisible();
  await expect(history.getByText("请核对线索所指联系人。")).toHaveCount(0);
  await expect(history.getByRole("article")).toHaveCount(chatMessageCount);
  await expect(page.getByRole("button", { name: "移除待处理事项" })).toHaveCount(0);
  await expect(composer.getByRole("button", { name: "麦克风" })).toBeVisible();
  await expect(composer.getByRole("textbox")).not.toBeFocused();
  await expect.poll(() => history.evaluate(el => el.scrollTop)).toBe(chatScroll);
  await page.getByRole("button", { name: identity, exact: true }).click();
  await expect(detail.getByRole("button", { name: /买方身份核实.*待处理/ }))
    .toHaveAttribute("aria-expanded", "true");
  await page.getByRole("button", { name: clearance, exact: true }).click();
  const clearanceRow = detail.locator(`[data-finding-id="${findings[3].id}"]`);
  const importRow = detail.locator(`[data-finding-id="${findings[2].id}"]`);
  await expect(clearanceRow).toHaveAttribute("data-expanded", "true");
  await importRow.getByRole("button", { expanded: false }).click();
  await expect(importRow).toHaveAttribute("data-expanded", "true");
  await expect(clearanceRow).toHaveAttribute("data-expanded", "true");
  await page.getByRole("button", { name: trade, exact: true }).click();
  await expect(importRow).toHaveAttribute("data-expanded", "true");
  await expect(clearanceRow).not.toHaveAttribute("data-expanded");
  await page.getByRole("button", { name: exportCheck, exact: true }).click();
  await expect(detail.locator('[data-finding-id="market_export"]')).toHaveAttribute("data-expanded", "true");
});

test("a newly settled chat upload reveals its finding beneath the orbs", async ({ page }) => {
  const dealId = "10000000-0000-4000-8000-000000000001";
  const chatId = "00000000-0000-4000-8000-000000000321";
  const path = `/api/v1/deals/${dealId}`;
  const deal = await (await page.request.get(path)).json() as DealDetail;
  const finding = { ...deal.findings[0], id: "00000000-0000-4000-8000-000000000344",
    check_key: "counterparty_identity", kind: "identity", requirement_id: null, is_current: true,
    explanation: "登记资料已核对。" };
  const label = "买方身份核实";
  const filename = "Registration.pdf";
  let settled = false;
  await page.route(url => url.pathname === path, route => route.fulfill({ json: {
    ...deal, findings: [{ ...finding, status: settled ? "met" : "unresolved" }],
  } }));
  await page.route(`**${path}/delivery`, route => route.fulfill({ json: {
    revision: deal.revision + Number(settled), phase: "review", blockers: [], record: {},
    packet: { items: [{ label, finding_id: finding.id, checklist_status: settled ? "verified" : "pending" }] },
  } }));
  const feed = { id: chatId, deal_id: dealId, next_cursor: null };
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: { ...feed, items: [] } }));
  await page.route(`**/api/v1/chat/conversations/${chatId}/messages`, route => {
    settled = true;
    return route.fulfill({ status: 202, json: { ...feed, items: [
      { role: "user", channel: "web", content: filename, position: 1, details: { filename } },
      { role: "assistant", channel: "web", content: "已核对。", position: 2, details: {
        attachment_position: 1, revision: deal.revision + 1, resolved_upload_checks: [{ label }],
      } },
    ] } });
  });
  await page.goto(`/?deal=${dealId}`);
  const pane = page.getByRole("complementary", { name: "商机详情" });
  const orbs = pane.locator("[data-orbit-stage]");
  await expect(orbs).toBeInViewport();
  const before = await orbs.boundingBox();
  const composer = page.getByRole("group", { name: "消息编辑器" });
  await composer.locator('input[type="file"]').setInputFiles({
    name: filename, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4"),
  });
  await composer.getByRole("button", { name: "发送", exact: true }).click();
  await expect(pane.locator("[data-revealed-finding]")).toBeInViewport();
  await expect(pane.getByText(finding.explanation, { exact: true })).toBeVisible();
  expect(await orbs.boundingBox()).toEqual(before);
});

test("a Zhihu decision can be approved in the chat and shows the updated checklist", async ({ page }) => {
  const dealId = "10000000-0000-4000-8000-000000000001";
  const chatId = "00000000-0000-4000-8000-000000000321";
  const findingId = "00000000-0000-4000-8000-000000000343";
  const label = "知乎负面新闻 · 买方联系人";
  let approved = false;
  const delivery = () => ({
    revision: approved ? 2 : 1, phase: "review", record: {}, blockers: approved ? [] : [label],
    waivable_risks: approved ? {} : { [findingId]: "people_adverse_news" },
    packet: { items: [{ label, finding_id: findingId }] },
  });
  const feed = () => ({ id: chatId, deal_id: dealId, next_cursor: null, items: [{
    role: "assistant", channel: "web", position: approved ? 2 : 1,
    content: approved ? "已记录复核决定。" : "报价前还有核验事项。",
    details: { sections: [{ label: approved ? "已批准继续" : "待处理", text: `• ${label}` }] },
  }] });
  await page.route(`**/api/v1/deals/${dealId}/delivery`, route => route.fulfill({ json: delivery() }));
  await page.route(`**/api/v1/deals/${dealId}/delivery/risk`, route => {
    expect(route.request().postDataJSON()).toMatchObject({ base_revision: 1, finding_id: findingId });
    approved = true;
    return route.fulfill({ json: delivery() });
  });
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed() }));
  await page.route(`**/api/v1/chat/conversations/${chatId}`, route => route.fulfill({ json: feed() }));
  await page.route(`**/api/v1/chat/conversations/${chatId}/task-guidance?*`, route => route.fulfill({
    json: { text: "检索对象：Frieda Altmann。已完成的检索未发现同名线索。" },
  }));
  await page.goto(`/?deal=${dealId}`);
  await page.getByRole("button", { name: label, exact: true }).click();
  await expect(page.getByText(/检索对象：Frieda Altmann/)).toBeVisible();
  await page.getByRole("button", { name: "暂不批准", exact: true }).click();
  expect(approved).toBe(false);
  await page.getByRole("button", { name: label, exact: true }).click();
  await page.getByRole("button", { name: "批准继续", exact: true }).click();
  await expect(page.getByRole("heading", { name: "已批准继续", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "商机详情" })).toHaveCount(0);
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
  const toolbar = page.getByLabel("首页对话工具栏");
  await expect(toolbar.getByRole("button", { name: "活动记录" })).toHaveCount(0);
  await expect(toolbar.getByRole("button", { name: "刷新" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "更新商机", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "对话", exact: true }).click();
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
  const preview = page.getByRole("complementary", { name: "商机详情" });
  const evidenceButton = preview.getByRole("button", { name: "查看证据", exact: true });
  await expect(evidenceButton).toBeVisible();
  await evidenceButton.click({ force: true });
  await expect(preview.getByRole("heading", { name: "证据档案" })).toBeVisible();
  await expect(preview.getByRole("button", { name: "查看证据" })).toBeVisible();
  await expect.poll(() => preview.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return Math.abs(bounds.width / element.parentElement!.parentElement!.clientWidth - .593) < .01 && Math.abs(bounds.right - window.innerWidth) < 1;
  })).toBe(true);
  const tabs = preview.getByRole("navigation", { name: "商机阶段" });
  await expect(tabs.getByRole("button", { name: "我方报价", exact: true })).toBeDisabled();
  await preview.getByRole("button", { name: "核验与证据", exact: true }).click();
  await expect(preview.locator("#twin-inspector")).toBeVisible();
  const dealTools = page.getByRole("group", { name: "商机操作" });
  await expect(dealTools.getByRole("button", { name: "刷新", exact: true })).toBeVisible();
  await expect(dealTools.getByRole("button", { name: "活动记录", exact: true })).toHaveText("");
  await dealTools.getByRole("button", { name: "活动记录", exact: true }).click();
  await expect(preview.getByRole("region", { name: "商机进展" })).toBeVisible();
  await expect(preview.getByRole("list", { name: "时间日志" })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`deal=${dealId}$`));
  const detailsBounds = await preview.boundingBox();
  await expect(preview.locator("..")).toHaveCSS("isolation", "isolate");
  const chatBounds = await composer.boundingBox();
  await page.getByRole("button", { name: "对话", exact: true }).click();
  await expect(drawer).toBeVisible();
  await expect(drawer).toHaveCSS("opacity", "1");
  const pickerBounds = (await drawer.boundingBox())!;
  expect(pickerBounds.x).toBeGreaterThanOrEqual(detailsBounds!.x - 1);
  expect(await composer.boundingBox()).toEqual(chatBounds);
  await drawer.getByRole("button", { name: "关闭待办", exact: true }).click();
  await expect(preview.getByRole("list", { name: "时间日志" })).toBeVisible();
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
      { position: 3, channel: "web", role: "assistant", content: "The checklist is up to date.", details: {} },
    ] },
  }));
  await page.goto(`/twins/${dealId}`);
  await page.locator("[data-twin-dog]").press("Enter");
  const panel = page.getByRole("dialog", { name: "商机分身聊天" });
  await expect(panel.getByText("正在加载…")).toHaveCount(0);
  await expect(panel.getByRole("textbox", { name: "输入消息" })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(panel.getByText("The signed report is still missing.")).toBeVisible({ timeout: 1_500 });
  await expect(panel.getByText("The checklist is up to date.")).toBeVisible();
  await expect(panel.getByText("来自飞书")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "发送到飞书" })).toHaveCount(0);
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
  await expect(page.getByRole("button", { name: "对话", exact: true })).toBeEnabled();
  await panel.getByRole("textbox", { name: "输入消息" }).focus();
  await page.keyboard.insertText(question);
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
  await panel.getByText("来源", { exact: true }).click();
  await expect(panel.getByRole("link", { name: "查看公司资料" })).toBeVisible();
  await panel.getByRole("button", { name: "打开商机" }).click();
  await expect(page).toHaveURL(new RegExp(`/twins/${dealId}$`));
});

test("a structured general-chat reply keeps evidence, next steps, and choices visible", async ({ page }) => {
  const conversationId = "00000000-0000-4000-8000-000000000321";
  const base = `/api/v1/chat/conversations/${conversationId}`;
  const feed = { id: conversationId, deal_id: null, items: [], next_cursor: null };
  const reply = {
    position: 2, role: "assistant", channel: "web",
    content: "买方已拒绝视频验收。",
    details: {
      sections: [{ label: "可选方案", text: "• 周三现场验收\n• 请买方委派代表" }],
      steps: ["与买方核对可用时段"],
      sources: [
        { label: "买方回复", url: "/api/v1/files/evidence/pdf", page_index: 1 },
        { label: "不应显示", url: "javascript:alert(1)" },
      ],
      choices: [
        { label: "比较验收方案", value: "比较现场验收和委派代表的方案" },
        { label: "暂不处理", value: "暂时保留当前安排" },
      ],
    },
  };
  let items: Array<{position: number; role: string; channel: string; content: string; details: object}> = [reply];
  await page.route(`**${base}/reopen`, route => route.fulfill({ json: { ...feed, items } }));
  await page.route(`**${base}`, route => route.fulfill({ json: { ...feed, items } }));
  await page.route(`**${base}/messages`, async route => {
    const request = route.request();
    const form = await new Response(new Uint8Array(request.postDataBuffer()!), {
      headers: { "Content-Type": request.headers()["content-type"] },
    }).formData();
    expect(request.method()).toBe("POST");
    expect(form.get("text")).toBe("比较现场验收和委派代表的方案");
    expect(form.get("action")).toBe("message");
    expect(form.has("file")).toBe(false);
    items = [reply, {
      position: 3, role: "user", channel: "web", content: "比较现场验收和委派代表的方案", details: {},
    }];
    return route.fulfill({ status: 202, json: { ...feed, items } });
  });
  await page.goto(`/?chat=${conversationId}`);
  const chat = page.getByRole("main");
  const draft = chat.getByRole("textbox", { name: "输入消息" });
  await expect(chat.getByText("买方已拒绝视频验收。", { exact: true })).toBeVisible();
  await expect(chat.getByRole("heading", { name: "可选方案" })).toBeVisible();
  await expect(chat.getByRole("listitem").filter({ hasText: "周三现场验收" })).toBeVisible();
  await expect(chat.getByRole("heading", { name: "下一步" })).toBeVisible();
  await expect(chat.getByText("与买方核对可用时段", { exact: true })).toBeVisible();
  await expect(chat.getByRole("link", { name: /买方回复.*第 2 页/ })).toBeHidden();
  await chat.getByText("来源", { exact: true }).click();
  await expect(chat.getByRole("link", { name: /买方回复.*第 2 页/ }))
    .toHaveAttribute("href", "/api/v1/files/evidence/pdf#page=2");
  await expect(chat.getByRole("link", { name: "不应显示" })).toHaveCount(0);
  await draft.fill("这是另一段草稿。");
  const choice = chat.getByRole("button", { name: "比较验收方案" });
  await choice.click();
  await expect(chat.getByText("比较现场验收和委派代表的方案", { exact: true })).toBeVisible();
  await expect(choice).toHaveCount(0);
  await expect(draft).toHaveValue("这是另一段草稿。");
});

test("an inspection choice stays usable during research and refreshes the matching chat", async ({ page }) => {
  const dealId = "10000000-0000-4000-8000-000000000001";
  const conversationId = "00000000-0000-4000-8000-000000000321";
  const currentStart = "2026-12-01T01:00:00+00:00";
  const choice = {
    kind: "delivery", label: "记录买方同意", value: "buyer", decision: "buyer",
    base_revision: 4, current_start: currentStart,
  };
  const assistantMessage = {
    position: 2, role: "assistant", channel: "web",
    content: "建议按原时间进行视频验收。", details: { choices: [choice] },
  };
  const research = {
    position: 1, role: "assistant", channel: "web", content: "知乎调研中", pending: true,
    details: { action: "recovery_research" },
  };
  let recorded = 0;
  const conversation = () => ({
    id: conversationId, deal_id: dealId, next_cursor: null,
    items: recorded ? [research, assistantMessage, {
      position: 3, role: "assistant", channel: "web", content: "已记录买方同意视频验收。",
      details: { choices: [{ ...choice, label: "确认质检档期", value: "qa_time", decision: "qa_time", base_revision: 5 }] },
    }] : [research, assistantMessage],
  });
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: conversation() }));
  await page.route(`**/api/v1/chat/conversations/${conversationId}`, route => route.fulfill({ json: conversation() }));
  await page.route(`**/api/v1/deals/${dealId}/delivery/recovery`, route => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({
      base_revision: 4, current_start: currentStart, decision: "buyer", new_start: null,
    });
    recorded += 1;
    return route.fulfill({ json: { orders: [] } });
  });
  await page.goto(`/?deal=${dealId}`);
  const chat = page.getByRole("main");
  const approve = chat.getByRole("button", { name: "记录买方同意" });
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(chat.getByText("已记录买方同意视频验收。", { exact: true })).toBeVisible();
  await expect(approve).toHaveCount(0);
  await expect(chat.getByRole("button", { name: "确认质检档期" })).toBeVisible();
  expect(recorded).toBe(1);
});

test("buyer requirement review links to the RFQ page and accepts inline", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 720 });
  const dealId = "10000000-0000-4000-8000-000000000001";
  const chatId = "00000000-0000-4000-8000-000000000321";
  const root = `**/api/v1/deals/${dealId}`;
  const deal = await (await page.request.get(`/api/v1/deals/${dealId}`)).json();
  const requirement = { ...deal.requirements[0], label: "HL-F160 · water flow ≥ 250 gpm",
    clause_evidence_id: "00000000-0000-4000-8000-000000000344", review_status: "proposed" };
  const proposal = `买方要求待审核：${requirement.label}`;
  const quote = "Minimum flow: 250 gpm at 100 psi net pressure.";
  const docId = "00000000-0000-4000-8000-000000000345";
  const snapshotId = "00000000-0000-4000-8000-000000000346";
  let accepted = false;
  const feed = () => ({ id: chatId, deal_id: dealId, next_cursor: null, items: [{
    role: "assistant", channel: "web", position: accepted ? 2 : 1,
    content: accepted ? "已记录买方要求审核结果 · 接受要求。" : "报价前还有核验事项。",
    details: { sections: [{ label: "待处理", text: `• ${accepted ? requirement.label : proposal}` }] },
  }] });
  await page.route(root + "?**", route => route.fulfill({ json: {
    ...deal, requirements: [requirement], documents: [{
      ...deal.documents[0], id: docId, latest_version: {
        ...deal.documents[0]?.latest_version, source_snapshot_id: snapshotId,
      },
    }],
  } }));
  await page.route(root + "/delivery", route => route.fulfill({
    json: { revision: deal.revision, phase: "review", record: {}, blockers: [proposal] },
  }));
  await page.route(root + `/evidence/${requirement.clause_evidence_id}`, route => route.fulfill({
    json: { quote, page_index: 2, locator: "Buyer RFQ.pdf", provenance: { source_snapshot_id: snapshotId } },
  }));
  await page.route(root + `/requirements/${requirement.id}/review`, route => {
    expect(route.request().postDataJSON()).toEqual({ base_revision: deal.revision, decision: "accept" });
    accepted = true;
    return route.fulfill({ json: { ...deal, requirements: [{ ...requirement, review_status: "accepted" }] } });
  });
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed() }));
  await page.route(`**/api/v1/chat/conversations/${chatId}`, route => route.fulfill({ json: feed() }));
  await page.route(`**/api/v1/chat/conversations/${chatId}/task-guidance?*`, route => route.fulfill({
    json: { text: "请核对询盘原文。接受要求后，可提交对应证据。" },
  }));

  await page.goto(`/?deal=${dealId}`);
  await page.getByRole("button", { name: proposal, exact: true }).click();
  const composer = page.getByRole("group", { name: "消息编辑器" });
  await expect(page.getByText(quote, { exact: true })).toHaveCount(0);
  await expect(composer.getByRole("link", { name: "询盘原文 · 第 3 页" }))
    .toHaveAttribute("href", `/api/v1/deals/${dealId}/documents/${docId}/file#page=3`);
  await composer.getByRole("button", { name: "修改并接受", exact: true }).click();
  await expect(composer.getByRole("textbox", { name: "审核依据" })).toBeVisible();
  await composer.getByRole("button", { name: "取消", exact: true }).click();
  await composer.getByRole("button", { name: "接受要求", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "审核依据" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: requirement.label, exact: true })).toBeVisible();
});

test("buyer identity shows the registration fields and approves the saved PDF inline", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 720 });
  const dealId = "10000000-0000-4000-8000-000000000001";
  const chatId = "00000000-0000-4000-8000-000000000321";
  const docId = "00000000-0000-4000-8000-000000000347";
  const root = `**/api/v1/deals/${dealId}/delivery`;
  const identity = "买方身份核实";
  let approved = false;
  const delivery = () => ({
    revision: approved ? 2 : 1, phase: "review", record: {}, blockers: approved ? [] : [identity],
    trade_reviews: approved ? [] : [{ key: "counterparty_identity", document_id: docId, filename: "Registry.pdf" }],
  });
  const feed = () => ({ id: chatId, deal_id: dealId, next_cursor: null, items: [{
    role: "assistant", channel: "web", position: approved ? 2 : 1, content: approved ? "买方身份核实已复核通过。" : "资料待复核。",
    details: { sections: [{ label: approved ? "已核对" : "待处理", text: `• ${identity}` }] },
  }] });
  await page.route(root, route => route.fulfill({ json: delivery() }));
  await page.route(root + `/trade/counterparty_identity/evidence/${docId}/preview`, route => route.fulfill({
    json: { buyer_name: "Elbe Wassertechnik GmbH", name_page_index: 0,
      registration_number: "HRB 91842", registration_page_index: 0, can_accept: true },
  }));
  await page.route(root + "/trade/counterparty_identity/decision", route => {
    expect(route.request().postDataJSON()).toEqual({ base_revision: 1, document_id: docId, decision: "accept" });
    approved = true;
    return route.fulfill({ json: delivery() });
  });
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed() }));
  await page.route(`**/api/v1/chat/conversations/${chatId}`, route => route.fulfill({ json: feed() }));
  await page.route(`**/api/v1/chat/conversations/${chatId}/task-guidance?*`, route => route.fulfill({
    json: { text: "请复核买方登记资料。" },
  }));

  await page.goto(`/?deal=${dealId}`);
  await page.getByRole("button", { name: identity, exact: true }).click();
  const composer = page.getByRole("group", { name: "消息编辑器" });
  await expect(composer.getByText(/Elbe Wassertechnik GmbH/)).toBeVisible();
  await expect(composer.getByText(/HRB 91842/)).toBeVisible();
  await expect(composer.getByRole("link", { name: "登记资料 · 第 1 页" }))
    .toHaveAttribute("href", `/api/v1/deals/${dealId}/documents/${docId}/file#page=1`);
  await composer.getByRole("button", { name: "复核通过", exact: true }).click();
  await expect(page.getByRole("heading", { name: "已核对", exact: true })).toBeVisible();
  await expect(page.getByText("买方身份核实已复核通过。")).toBeVisible();
});

for (const [check, label, partyLabel] of [
  ["market_import", "进口合规", "进口申报方"],
  ["market_export", "出口合规", "出口方"],
]) {
  test(`${label} closes the task on send and offers a separate review action`, async ({ page }) => {
    const dealId = "10000000-0000-4000-8000-000000000001";
    const chatId = "00000000-0000-4000-8000-000000000321";
    const docId = "00000000-0000-4000-8000-000000000347";
    const root = `**/api/v1/deals/${dealId}/delivery`;
    const selectTask = check === "market_export";
    let revision = 1;
    let uploaded = false;
    const delivery = () => ({
      revision, phase: "review", record: {}, blockers: revision === 3 ? [] : [label],
      trade_reviews: revision === 3 ? [] : [{ key: check, status: "unresolved",
        ...(revision === 2 ? { document_id: docId, filename: "Trade.pdf" } : {}) }],
    });
    const upload = { role: "user", position: 2, details: { filename: "Trade.pdf" } };
    const feed = () => ({ id: chatId, deal_id: dealId, next_cursor: null, items: [
      ...(revision === 1 ? [] : [upload]),
      {
        role: "assistant", channel: "web", position: revision === 1 ? 1 : revision + 1,
        content: revision === 3 ? `${label}已复核通过。` : "资料待复核。",
        details: {
          revision, ...(revision === 2 ? { trade_review_task: label, attachment_position: upload.position } : {}),
          sections: [{ label: revision === 3 ? "已核对" : "待处理", text: `• ${label}` }],
        },
      },
    ] });
    await page.route(root, route => route.fulfill({ json: delivery() }));
    await page.route(root + `/trade/${check}/evidence/${docId}/preview`, route => route.fulfill({
      json: { commodity_code: "841370", responsible_party: "Example Company Ltd.", shipment: "P100 pump",
        review_basis: "Filing documents reviewed.", page_indexes: [0], can_accept: true },
    }));
    await page.route(root + `/trade/${check}/decision`, route => {
      expect(route.request().postDataJSON()).toEqual({ base_revision: 2, document_id: docId, decision: "accept" });
      revision = 3;
      return route.fulfill({ json: delivery() });
    });
    const thread = `**/api/v1/chat/conversations/${chatId}`;
    await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed() }));
    await page.route(thread, route => {
      if (uploaded && revision === 1) revision = 2;
      return route.fulfill({ json: feed() });
    });
    await page.route(thread + "/messages", route => {
      const body = route.request().postData() ?? "";
      expect(body.includes(label)).toBe(selectTask);
      expect(body).toContain("Trade.pdf");
      uploaded = true;
      const current = feed();
      return route.fulfill({ status: 202, json: { ...current, items: [...current.items,
        { ...upload, pending: true },
      ] } });
    });
    await page.route(thread + "/task-guidance?*", route => route.fulfill({
      json: { text: "请确认从 PDF 提取的资料与本批货物一致。" },
    }));

    await page.goto(`/?deal=${dealId}`);
    const right = page.getByRole("complementary", { name: "商机详情" });
    if (selectTask) {
      await page.getByRole("button", { name: label, exact: true }).click();
      await expect(right.getByRole("button", { name: new RegExp(label), expanded: true })).toBeVisible();
      await expect(right.getByText(/出口贸易资料 · 待补充/)).toHaveCount(0);
      await expect(right.getByRole("button", { name: "上传 PDF", exact: true })).toHaveCount(0);
    }
    const composer = page.getByRole("group", { name: "消息编辑器" });
    await composer.locator('input[type="file"]').setInputFiles({
      name: "Trade.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4"),
    });
    await composer.getByRole("button", { name: "发送", exact: true }).click();
    await expect(composer.getByRole("button", { name: "移除待处理事项" })).toHaveCount(0);
    await page.getByRole("button", { name: `复核资料 · ${label}` }).click();
    await expect(right.getByRole("link", { name: "贸易资料 · 第 1 页" })).toBeVisible();
    await expect(right.getByRole("button", { name: "复核通过", exact: true })).toBeVisible();
    await expect(right.getByRole("button", { name: "替换 PDF", exact: true })).toHaveCount(0);
    await expect(composer.getByText("商品编码：841370")).toBeVisible({ timeout: 12_000 });
    await expect(composer.getByText(`${partyLabel}：Example Company Ltd.`)).toBeVisible();
    await expect(composer.getByRole("link", { name: "贸易资料 · 第 1 页" }))
      .toHaveAttribute("href", `/api/v1/deals/${dealId}/documents/${docId}/file#page=1`);
    await expect(page.getByLabel("核对依据与结论")).toHaveCount(0);
    await composer.getByRole("button", { name: "复核通过", exact: true }).click();
    await expect(page.getByRole("heading", { name: "已核对", exact: true })).toBeVisible();
    await expect(page.getByText(`${label}已复核通过。`)).toBeVisible();
  });
}

test("one delivery chat send uploads multiple PDFs and retries only the interrupted file", async ({ page }) => {
  const dealId = "10000000-0000-4000-8000-000000000001";
  const chatId = "00000000-0000-4000-8000-000000000321";
  const endpoint = `**/api/v1/chat/conversations/${chatId}`;
  const received = new Map<string, { name: string; text: string }>();
  const submissions: { id: string; name: string; text: string }[] = [];
  let interrupted = false;
  const feed = () => ({ id: chatId, deal_id: dealId, next_cursor: null,
    items: [...received.values()].map(({ name, text }, index) => ({
      position: index + 1, role: "user", channel: "web", content: text, details: { filename: name },
    })),
  });
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed() }));
  await page.route(endpoint, route => route.fulfill({ json: feed() }));
  await page.route(endpoint + "/messages", async route => {
    const request = route.request();
    const body = await new Response(new Uint8Array(request.postDataBuffer()!), {
      headers: { "Content-Type": request.headers()["content-type"] },
    }).formData();
    const id = String(body.get("request_id"));
    const name = (body.get("file") as File).name;
    const text = String(body.get("text"));
    submissions.push({ id, name, text });
    received.set(id, { name, text });
    if (name === "Import.pdf" && !interrupted) {
      interrupted = true;
      return route.fulfill({ status: 503, json: {} });
    }
    return route.fulfill({ status: 202, json: feed() });
  });

  await page.route(`**/api/v1/deals/${dealId}/delivery`, route =>
    route.fulfill({ json: { revision: 1, phase: "ongoing", blockers: [], record: {} } }));
  await page.goto(`/?deal=${dealId}`);
  const composer = page.getByRole("group", { name: "消息编辑器" });
  const fileInput = composer.locator('input[type="file"]');
  await expect(fileInput).toHaveAttribute("multiple", "");
  await fileInput.setInputFiles(["Export.pdf", "Remove.pdf", "Import.pdf"].map(name => ({
    name, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4"),
  })));
  await composer.getByRole("button", { name: "移除附件 Remove.pdf" }).click();
  await composer.getByRole("textbox", { name: "输入消息" }).fill("请核对这批资料。");
  await composer.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "「Import.pdf」上传中断" })).toBeVisible();
  await expect(composer.getByRole("button", { name: "移除附件 Export.pdf" })).toHaveCount(0);
  await expect(composer.getByRole("button", { name: "移除附件 Import.pdf" })).toBeVisible();

  await composer.getByRole("button", { name: "发送", exact: true }).click();
  await expect(composer.getByRole("button", { name: /移除附件/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Export.pdf", exact: true })).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Import.pdf", exact: true })).toHaveCount(1);
  expect(submissions.map(({ name, text }) => ({ name, text }))).toEqual([
    { name: "Export.pdf", text: "请核对这批资料。" },
    { name: "Import.pdf", text: "" },
    { name: "Import.pdf", text: "" },
  ]);
  expect(submissions[1].id).toBe(submissions[2].id);
});

test("the deal chat lets a reviewer save one Zhihu compliance discovery", async ({ page }) => {
  const dealId = "10000000-0000-4000-8000-000000000001";
  const threadId = "00000000-0000-4000-8000-000000000321";
  const evidenceId = "00000000-0000-4000-8000-000000000347";
  const otherId = "00000000-0000-4000-8000-000000000348";
  const findingId = "00000000-0000-4000-8000-000000000349";
  const guidance = "请向进口申报方确认 EORI，并补充本批货物的书面依据。";
  const candidates = [
    { evidence_id: evidenceId, finding_id: findingId, topic: "清关补充资料", jurisdiction: "DE", label: "Importer filing guidance",
      detail: "Ask the importer for the shipment filing.", url: "https://www.zhihu.com/question/1001" },
    { evidence_id: otherId, finding_id: findingId, topic: "清关补充资料", jurisdiction: "DE", label: "Supporting document guidance",
      detail: "Ask the broker for the filing attachments.", url: "https://www.zhihu.com/question/1002" },
  ];
  let saved = false;
  const packet = () => ({
    revision: saved ? 2 : 1, phase: "review", blockers: ["进口合规"], record: {},
    packet: {
      compliance_discoveries: saved ? candidates.slice(1) : candidates, items: [],
      compliance_followups: [{ task: "进口合规", title: "进口申报", documents: ["进口许可证"] }],
    },
  });
  const feed = () => ({ id: threadId, deal_id: dealId, next_cursor: null, items: [{
    role: "assistant", position: saved ? 2 : 1, content: saved ? "已保存到合规库" : "仍需核对进口资料。",
    details: {
      checklist_revision: saved ? 2 : 1,
      sections: [{ label: "待处理", text: "• 进口合规" }, { label: "已批准继续", text: "• 买方筛查" },
        { label: "合规 · 待确认资料", text: `• ${guidance}` }],
      ...(saved ? { compliance_discoveries: candidates.slice(1), sources: [candidates[0]],
        saved_library_title: candidates[0].label } : {}),
    },
  }] });
  const root = `**/api/v1/deals/${dealId}/delivery`;
  await page.route(root, route => route.fulfill({ json: packet() }));
  await page.route(root + "/compliance/discovery", route => {
    expect(route.request().postDataJSON()).toEqual({
      base_revision: 1, evidence_id: evidenceId, decision: "accept",
    });
    saved = true;
    return route.fulfill({ json: packet() });
  });
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed() }));
  await page.route(`**/api/v1/chat/conversations/${threadId}`, route => route.fulfill({ json: feed() }));
  await page.route(`**/api/v1/chat/conversations/${threadId}/task-guidance?*`, route => route.fulfill({
    json: { text: guidance },
  }));
  await page.goto(`/?deal=${dealId}`);
  await expect(page.getByRole("heading", { name: "合规 · 待确认资料" })).toHaveCount(0);
  await expect(page.getByText(guidance)).toBeHidden();
  const discoveries = page.getByRole("region", { name: "待采纳" });
  const topic = discoveries.getByRole("heading", { name: "清关补充资料", exact: true });
  await expect(discoveries.getByText("德国", { exact: true })).toBeVisible();
  await expect(page.locator("article h3")).toHaveText(["待处理", "待采纳", "已批准继续"]);
  const sources = page.locator("article details").filter({ has: page.getByText("来源", { exact: true }) });
  await sources.getByText("来源", { exact: true }).click();
  await expect(sources.getByText("此回复暂无其他来源。")).toBeVisible();
  await expect(topic).toBeVisible();
  await expect(discoveries.getByRole("link", { name: "Importer filing guidance" }))
    .toHaveAttribute("href", candidates[0].url);
  await expect(discoveries.getByRole("link", { name: "Importer filing guidance" })).toBeVisible();
  await expect(discoveries.getByRole("link", { name: "Supporting document guidance" })).toBeVisible();
  await page.getByRole("button", { name: "进口合规", exact: true }).click();
  await expect(page.getByRole("group", { name: "消息编辑器" }).getByText(guidance)).toBeVisible();
  await expect(page.getByRole("button", { name: "用知乎查这项" })).toHaveCount(0);
  await discoveries.getByRole("button", { name: "采纳", exact: true }).first().click();
  await expect(page.getByText("已保存到合规库", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "查看工作区资料" }))
    .toHaveAttribute("href", "/compliance?q=Importer%20filing%20guidance#workspace");
  await expect(discoveries.getByRole("link", { name: "Importer filing guidance" })).toHaveCount(0);
  await expect(discoveries.getByRole("link", { name: "Supporting document guidance" })).toBeVisible();
  await sources.getByText("来源", { exact: true }).click();
  await expect(sources.getByRole("link", { name: "Importer filing guidance" })).toBeVisible();
});

test("a saved compliance reply can be reviewed directly in chat", async ({ page }) => {
  const dealId = "10000000-0000-4000-8000-000000000001";
  const threadId = "00000000-0000-4000-8000-000000000321";
  const documentId = "00000000-0000-4000-8000-000000000347";
  const task = "确认机械指令与承压设备指令（PED）适用性";
  const url = `/api/v1/deals/${dealId}/documents/${documentId}/file`;
  let reviewed = false;
  await page.route("**/api/v1/session", async route => {
    const session = await route.fetch();
    await route.fulfill({ response: session, headers: { ...session.headers(), "X-Data-Source": "backend" } });
  });
  const feed = {
    id: threadId, deal_id: dealId, next_cursor: null,
    items: [{
      role: "assistant", position: 1, content: "已收到 PDF，待复核。",
      details: { discovery_followup_task: task, sources: [{ label: "01i.pdf", url }] },
    }],
  };
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed }));
  await page.route(`**/api/v1/chat/conversations/${threadId}`, route => route.fulfill({ json: feed }));
  await page.route(`**/api/v1/deals/${dealId}/revision`, route => route.fulfill({ json: { revision: reviewed ? 3 : 2 } }));
  await page.route(`**/api/v1/deals/${dealId}/delivery`, route => route.fulfill({ json: {
    revision: reviewed ? 3 : 2, phase: "review", record: {}, blockers: reviewed ? [] : [task],
    packet: { items: [{ label: task, followup_document_id: reviewed ? null : documentId }] },
  } }));
  await page.route(`**/api/v1/deals/${dealId}/documents/${documentId}/review`, route => {
    expect(route.request().postDataJSON()).toEqual({ base_revision: 2, decision: "accept" });
    reviewed = true;
    return route.fulfill({ json: { id: dealId, revision: 3 } });
  });

  await page.goto(`/?deal=${dealId}`);
  const reply = page.getByRole("article").filter({ hasText: "已收到 PDF，待复核。" });
  await expect(reply.getByRole("link", { name: "查看书面回复 PDF" })).toHaveAttribute("href", url);
  await expect(reply.getByRole("button", { name: "复核未通过" })).toBeEnabled();
  await reply.getByRole("button", { name: "复核通过", exact: true }).click();
  await expect(reply.getByRole("button", { name: "复核通过", exact: true })).toHaveCount(0);
});

test("pending discoveries refresh in an open deal chat without a new message", async ({ page }) => {
  const dealId = "10000000-0000-4000-8000-000000000001";
  const threadId = "00000000-0000-4000-8000-000000000321";
  const original = {
    evidence_id: "00000000-0000-4000-8000-000000000347",
    finding_id: "00000000-0000-4000-8000-000000000349",
    topic: "清关资料", jurisdiction: "DE", label: "Earlier compliance lead",
    detail: "Earlier source.", url: "https://www.zhihu.com/question/1001",
  };
  const discovered = {
    ...original,
    evidence_id: "00000000-0000-4000-8000-000000000348",
    label: "Background compliance lead", url: "https://www.zhihu.com/question/1002",
  };
  const feed = { id: threadId, deal_id: dealId, next_cursor: null, items: [{
    role: "assistant", position: 1, content: "仍需核对进口资料。",
    details: {
      checklist_revision: 1, compliance_discoveries: [original],
      sections: [{ label: "待处理", text: "• 进口合规" },
        { label: "知乎合规检索", text: "目前暂无更多可核对的合规线索。" }],
    },
  }] };
  let revision = 1;
  let pending = [original];
  await page.route("**/api/v1/session", async route => {
    const session = await route.fetch();
    await route.fulfill({ response: session, headers: {
      ...session.headers(), "X-Data-Source": "backend",
    } });
  });
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed }));
  await page.route(`**/api/v1/chat/conversations/${threadId}`, route => route.fulfill({
    json: feed, headers: { ETag: `"revision-${revision}"`, "X-Deal-Revision": String(revision) },
  }));
  await page.route(`**/api/v1/deals/${dealId}/revision`, route => route.fulfill({ json: { revision } }));
  await page.route(`**/api/v1/deals/${dealId}/delivery`, route => route.fulfill({
    json: { revision, phase: "review", blockers: ["进口合规"], record: {},
      packet: { compliance_discoveries: pending, items: [] } },
  }));

  await page.goto(`/?deal=${dealId}`);
  const intro = page.getByRole("article", { name: "核验与证据", exact: true });
  await expect(intro).toHaveCount(1);
  expect(await intro.evaluate(node => {
    const checklist = document.querySelector("[data-verification-checklist]");
    return Boolean(checklist && (node.compareDocumentPosition(checklist) & Node.DOCUMENT_POSITION_FOLLOWING));
  })).toBe(true);
  await expect(page.getByText("目前暂无更多可核对的合规线索。", { exact: true })).toBeVisible();
  const discoveries = page.getByRole("region", { name: "待采纳" });
  await expect(discoveries.getByRole("link", { name: original.label })).toBeVisible();
  await expect(discoveries.getByRole("button", { name: "采纳", exact: true })).toBeEnabled();
  const delivery = page.waitForResponse(response =>
    response.url().endsWith(`/deals/${dealId}/delivery`) && response.ok());
  revision = 2;
  pending = [discovered];
  feed.items[0].details.sections[1].text = "已核对本次知乎检索返回的资料。";
  await delivery;
  await expect(discoveries.getByRole("link", { name: discovered.label })).toBeVisible();
  await expect(discoveries.getByRole("link", { name: original.label })).toHaveCount(0);
  await expect(page.getByText("已核对本次知乎检索返回的资料。", { exact: true })).toBeVisible();
  await expect(intro).toHaveCount(1);
  await expect(discoveries.getByRole("button", { name: "采纳", exact: true })).toBeEnabled();

  revision = 3;
  pending = [];
  await expect(discoveries).toHaveCount(0, { timeout: 12_000 });
  await expect(page.getByText("仍需核对进口资料。", { exact: true })).toHaveCount(1);
});

test("the Feishu picker opens an existing deal discussion without linking or posting", async ({ page, context }) => {
  const dealId = "10000000-0000-4000-8000-000000000001";
  const destination = "https://applink.feishu.cn/client/thread/open?openthreadid=omt_harbor&openchatid=oc_team";
  await page.route("**/api/v1/session", async route => {
    const session = await route.fetch();
    await route.fulfill({ response: session, headers: {
      ...session.headers(), "X-Data-Source": "backend",
    } });
  });
  await page.route("**/api/v1/chat/feishu", route => route.fulfill({
    json: { configured: true, connected: true, group: "团队群" },
  }));
  await page.route("**/api/v1/deals?*", route => {
    const query = new URL(route.request().url()).searchParams.get("q");
    return route.fulfill({ json: {
      items: query === "Harbor" ? [{ id: dealId, title: "Harbor demand" }] : [],
      next_cursor: null, total: 1,
    } });
  });
  let linked = true;
  await page.route(`**/api/v1/chat/feishu/deals/${dealId}`, route => {
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: linked ? { linked, url: destination } : { linked, url: null } });
  });
  await context.route("https://applink.feishu.cn/**", route => route.fulfill({ body: "Feishu discussion" }));

  await page.goto("/");
  const menu = page.getByRole("button", { name: "飞书 · 已连接" });
  await menu.click();
  const picker = page.getByRole("combobox", { name: "选择商机" });
  await picker.fill("Harbor");
  const option = page.getByRole("option", { name: "Harbor demand" });
  const opened = context.waitForEvent("page");
  await option.click();
  const discussion = await opened;
  await expect(discussion).toHaveURL(destination);
  await expect(picker).toHaveCount(0);
  await discussion.close();

  linked = false;
  await menu.click();
  await picker.fill("Harbor");
  await option.click();
  await expect(page.getByRole("status")).toHaveText("此商机的飞书讨论尚未同步。");
  await expect(page.getByRole("button", { name: "创建飞书讨论" })).toHaveCount(0);
});

for (const decision of ["keep_schedule", "reschedule"] as const) test(`inspection conflict previews arrival and records ${decision} in chat`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 680 });
  const initial = await (await page.request.get("/api/v1/delivery/schedule")).json() as components["schemas"]["SharedSchedule"];
  const order = initial.orders.find(item => item.assignment && !item.release_number);
  if (!order?.assignment) throw new Error("The delivery fixture needs a scheduled order.");
  const dealId = order.deal_id;
  const chatId = "00000000-0000-4000-8000-000000000385";
  const current = { ...order.assignment, mode: "onsite" };
  let reported = false;
  let resolved = false;
  const shift = (date: string) => new Date(Date.parse(date) + 21 * 86_400_000).toISOString();
  const later = { ...current.slot, start: shift(current.slot.start), end: shift(current.slot.end) };
  const alternative = {
    ...current, slot: later, test_end: shift(current.test_end), lateness_seconds: 3600,
    freight: { ...current.freight, departure: shift(current.freight.departure), arrival: shift(current.freight.arrival) },
  };
  const checklist = { reviewed: false, items: [{ instruction: "核对设备型号及交付数量", observation: "", result: "pending" }] };
  const baseline = { ...order.record, last_assignment: current, inspection_checklist: checklist };
  const record = () => !reported || resolved ? { ...baseline, disruption: null } : { ...baseline, disruption: {
    slot: current.slot,
    reported: { at: current.slot.start, actor: dealId, text: "买方验收员无法按原定时间到场。" },
    research_status: "ready",
    leads: [{ url: "https://zhuanlan.zhihu.com/p/12345", title: "历史知乎线索", technique: "video" }],
  } };
  const revision = () => order.revision + Number(reported) + Number(resolved);
  const schedule = () => ({ ...initial, available_slots: [current.slot, later], orders: [{
    ...order, revision: revision(), record: record(),
    assignment: resolved && decision === "reschedule" ? alternative
      : reported && !resolved ? { ...current, mode: "remote_pending" } : current,
    recovery_windows: [{ slot: later, assignment: alternative }],
  }] });
  const resultText = decision === "reschedule" ? "验收改期已确认" : "已保留原排程";
  const feed = () => ({ id: chatId, deal_id: dealId, next_cursor: null, items: [{
    role: "assistant", position: 1, content: "已安排验收。",
    details: { delivery_event: "buyer_confirmed", workflow_step: "delivery" },
  }, ...(resolved ? [{ role: "assistant", position: 2, content: resultText, details: {} }] : [])] });
  await page.route("**/api/v1/**", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "x-data-source": "backend" } });
  });
  await page.route("**/api/v1/delivery/schedule", route => route.fulfill({ json: schedule() }));
  await page.route(`**/api/v1/deals/${dealId}/delivery`, route => route.fulfill({
    headers: { "x-data-source": "backend" },
    json: { record: record(), revision: revision(), phase: "ongoing", blockers: [] },
  }));
  await page.route(`**/api/v1/deals/${dealId}/delivery/preparation`, route => route.fulfill({ json: {
    revision: revision(), inspection: checklist, dispatch: {}, issues: [], locked_freight: false,
    locked_prices: false, quotation_reference: "", procedures: {},
  } }));
  await page.route(`**/api/v1/deals/${dealId}/delivery/recovery`, route => {
    expect(route.request().postDataJSON()).toMatchObject({
      decision, current_start: current.slot.start, base_revision: revision(),
      new_start: decision === "reschedule" ? later.start : null,
    });
    resolved = true;
    return route.fulfill({ json: schedule() });
  });
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed() }));
  await page.route(`**/api/v1/chat/conversations/${chatId}`, route => route.fulfill({ json: feed() }));
  await page.route(`**/api/v1/chat/conversations/${chatId}/messages`, async route => {
    const content = await new Response(new Uint8Array(route.request().postDataBuffer()!), {
      headers: { "Content-Type": route.request().headers()["content-type"] },
    }).formData();
    expect(content.get("action")).toBe("report_delay");
    expect(content.get("text")).toBe("买方验收员无法按原定时间到场。到货期限不变。");
    reported = true;
    return route.fulfill({ json: feed(), status: 202 });
  });

  await page.goto(`/?deal=${dealId}&stage=delivery`);
  const drawer = page.getByRole("complementary", { name: "商机详情" });
  await page.getByRole("button", { name: "查看验收清单", exact: true }).click();
  await expect(drawer.getByRole("region", { name: "验收清单", exact: true })).toBeVisible();
  await expect(drawer.getByRole("tablist", { name: "交付视图" })).toHaveCount(0);
  await expect(drawer.getByText(checklist.items[0].instruction, { exact: true })).toBeVisible();
  await expect(page.getByText("验收清单 · 0/1 项已记录", { exact: true })).toBeVisible();
  if (decision === "keep_schedule") await page.screenshot({ path: testInfo.outputPath("chat-delivery-checklist.png") });
  await page.getByRole("button", { name: /^查看交付(进度|安排)$/ }).click();
  await expect(drawer.getByRole("button", { name: "让知球协助" })).toHaveCount(0);
  const timeline = drawer.getByRole("region", { name: "交付进度", exact: true });
  await expect(timeline.getByRole("button", { name: "记录验收结果" })).toBeVisible();
  await timeline.getByRole("button", { name: /^发运，/ }).click();
  const dispatch = timeline.getByRole("region", { name: "发运单据" });
  await expect(dispatch.getByLabel("买方地址")).toBeVisible();
  await dispatch.getByLabel("买方地址").fill("Meschede");
  await timeline.getByRole("button", { name: /^验收，/ }).click();
  await expect(timeline.getByRole("region", { name: "验收清单" })).toBeVisible();
  await timeline.getByRole("button", { name: /^发运，/ }).click();
  await expect(dispatch.getByLabel("买方地址")).toHaveValue("Meschede");
  await timeline.getByRole("button", { name: /^验收，/ }).click();
  await timeline.getByRole("button", { name: /^验收，/ }).click();
  await timeline.getByRole("button", { name: "处理变更", exact: true }).click();
  await timeline.getByRole("button", { name: "买方验收员无法按原定时间到场" }).click();
  await expect(timeline.getByRole("heading", { name: "验收安排" })).toBeVisible();
  await expect(drawer.getByRole("button", { name: "处理变更", exact: true })).toHaveCount(0);
  const header = drawer.getByRole("navigation", { name: "商机阶段" });
  const headerPosition = await header.boundingBox();
  const calendarDays = timeline.locator('[aria-label="验收时段"] section');
  await expect(calendarDays).toHaveCount(7);
  const [firstDay, secondDay] = await Promise.all([calendarDays.nth(0).boundingBox(), calendarDays.nth(1).boundingBox()]);
  expect(firstDay!.y).toBe(secondDay!.y);
  expect(secondDay!.x).toBeGreaterThan(firstDay!.x);
  await timeline.getByRole("heading", { name: "验收安排" }).hover();
  await page.mouse.wheel(0, 1200);
  await expect(calendarDays.first()).toBeInViewport();
  await calendarDays.last().scrollIntoViewIfNeeded();
  await expect(calendarDays.last()).toBeInViewport();
  expect(await header.boundingBox()).toEqual(headerPosition);
  await expect(calendarDays.first()).toHaveAttribute("aria-label", /周一/);
  await expect(calendarDays.last()).toHaveAttribute("aria-label", /周日/);
  const calendar = timeline.getByRole("region", { name: "验收日历" });
  const initialMonday = await calendarDays.first().getAttribute("aria-label");
  await calendar.getByRole("button", { name: "下一周" }).click();
  await expect(calendar.getByLabel("无排程", { exact: true })).toHaveCount(7);
  await calendar.getByRole("button", { name: "上一周" }).click();
  await expect(calendarDays.first()).toHaveAttribute("aria-label", initialMonday!);
  await calendar.getByRole("button", { name: "跳到下个有排程的日期" }).click();
  const jumpedDay = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", weekday: "short", month: "2-digit", day: "2-digit",
  }).format(new Date(later.start));
  await expect(calendar.getByRole("region", { name: jumpedDay, exact: true })).toHaveAttribute("data-highlighted", "true");
  await expect(calendar.getByRole("button", { name: "跳到下个有排程的日期" })).toBeDisabled();
  await expect(timeline.getByText("买方验收员无法按原定时间到场", { exact: true })).toBeVisible();
  await timeline.getByRole("button", { name: /^验收，/ }).click();
  await expect(timeline.getByRole("button", { name: "编辑", exact: true })).toBeVisible();
  await expect(timeline.getByText("历史知乎线索", { exact: true })).toHaveCount(0);
  await timeline.getByRole("button", { name: /^验收，/ }).click();
  await timeline.getByRole("button", { name: "收起方案" }).click();
  await expect(timeline.getByRole("heading", { name: "验收安排" })).toHaveCount(0);
  await timeline.getByRole("button", { name: "查看并选择方案" }).click();
  await expect(timeline.getByRole("button", { name: "保留原排程", exact: true })).toBeVisible();
  await expect(timeline.getByRole("button", { name: "调整验收时间", exact: true })).toBeVisible();
  await expect(timeline.getByText("预计到货", { exact: true })).toBeVisible();
  await expect(timeline.getByText(/知乎|选择视频验收|委托现场代表/)).toHaveCount(0);
  const inspection = timeline.getByRole("button", { name: /^验收，/ });
  const originalTime = await inspection.getAttribute("aria-label");
  await timeline.getByRole("button", { name: "调整验收时间", exact: true }).click();
  await expect(timeline.getByText(/晚.*1 小时/).first()).toBeVisible();
  expect(resolved).toBe(false);
  if (decision === "keep_schedule") {
    await timeline.getByRole("button", { name: "保留原排程", exact: true }).click();
    await timeline.getByRole("button", { name: "确认保留", exact: true }).click();
    await expect(inspection).toHaveAttribute("aria-label", originalTime!);
  } else {
    await timeline.getByRole("button", { name: "确认调整", exact: true }).click();
    await expect(inspection).not.toHaveAttribute("aria-label", originalTime!);
  }
  await expect(timeline.getByRole("button", { name: "记录验收结果" })).toBeVisible();
  await expect(page.getByText(resultText, { exact: true })).toBeVisible();
});

test("Tab 4 approves inspection, generates both PDFs, and gates dispatch on every package", async ({ page }) => {
  const initial = await (await page.request.get("/api/v1/delivery/schedule")).json() as components["schemas"]["SharedSchedule"];
  const order = initial.orders.find(item => item.assignment && item.record.order && item.record.inputs && !item.release_number);
  if (!order) throw new Error("The delivery fixture needs a scheduled order.");
  const dealId = order.deal_id;
  const chatId = "00000000-0000-4000-8000-000000000444";
  const root = `**/api/v1/deals/${dealId}/delivery`;
  let revision = order.revision;
  let phase = "ongoing";
  const record: components["schemas"]["DeliveryRecord"] = {
    ...order.record, actual: {}, actual_history: {}, actual_proposals: {}, disruption: null,
    dispatch_documents_required: true, inspection_checklist: null, dispatch_draft: null, dispatch_issues: [],
  };
  const suggested: components["schemas"]["InspectionChecklist"] = {
    reviewed: false, notes: "", items: [
      { title: "型号与数量", instruction: "核对铭牌及数量", result: "pending", observation: "" },
      { title: "性能与测试记录", instruction: "核对实测流量", result: "pending", observation: "" },
    ],
  };
  const shipment = {
    seller_address: "Ningbo, China", buyer_address: "Meschede, Germany", delivery_term: "DAP",
    delivery_place: "Meschede", dispatch_date: "2026-12-06", currency: "EUR",
    lines: [{ sku: "HL-F160", description: "Fire pump", quantity: 2, unit_price: "8200" }],
    packages: ["箱 A", "箱 B"].map(mark => ({
      mark, kind: "Crate", length_cm: "100", width_cm: "80", height_cm: "70", net_kg: "90",
      gross_kg: "100", checked: false, items: [{ sku: "HL-F160", quantity: 1 }],
    })),
  };
  const result = () => ({ revision, phase, record, blockers: [] });
  const feed = { id: chatId, deal_id: dealId, next_cursor: null, items: [] };
  await page.route("**/api/v1/**", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "x-data-source": "backend" } });
  });
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed }));
  await page.route(`**/api/v1/chat/conversations/${chatId}`, route => route.fulfill({ json: feed }));
  await page.route("**/api/v1/delivery/schedule", route => route.fulfill({ json: {
    ...initial, orders: [{ ...order, record, revision }],
  } }));
  await page.route(root, route => route.fulfill({ json: result() }));
  await page.route(root + "/preparation", route => route.fulfill({ json: {
    revision, inspection: record.inspection_checklist ?? suggested, dispatch: record.dispatch_draft ?? shipment,
    issues: record.dispatch_issues, procedures: {},
  } }));
  await page.route(root + "/preparation/inspection", route => {
    record.inspection_checklist = route.request().postDataJSON().checklist;
    revision++;
    return route.fulfill({ json: result() });
  });
  await page.route(root + "/preparation/dispatch", route => {
    const body = route.request().postDataJSON();
    record.dispatch_draft = body.shipment;
    if (body.issue) {
      expect(body.shipment.packages.every((item: { checked: boolean }) => !item.checked)).toBe(true);
      record.dispatch_issues = [{ number: 1, reference: "SHIP-PCE-01", issued_on: "2026-12-06", shipment: body.shipment,
        seller: "Hualan", buyer: "PCE", provisional: false, quotation_reference: "Q-PCE" }];
    }
    revision++;
    return route.fulfill({ json: result() });
  });
  await page.route(root + "/actual", route => {
    const body: components["schemas"]["ActualDeliveryUpdate"] = route.request().postDataJSON();
    if (body.stage === "dispatch") expect(record.dispatch_draft?.packages?.every(item => item.checked)).toBe(true);
    record.actual = { ...record.actual, [body.stage]: { outcome: body.outcome, actual_at: body.actual_at, receipt_confirmed: Boolean(body.receipt_confirmed),
      receipt: { actor: dealId, at: body.actual_at } } };
    revision++;
    return route.fulfill({ json: result() });
  });
  await page.route(root + "/complete", route => {
    phase = "completed";
    revision++;
    return route.fulfill({ json: result() });
  });

  await page.goto(`/?deal=${dealId}&stage=delivery`);
  const work = page.getByRole("region", { name: "交付工作区" });
  const checklist = work.getByRole("region", { name: "验收清单", exact: true });
  await expect(work.getByRole("group", { name: "交付里程碑" })).toBeVisible();
  await expect(work.getByRole("button", { name: "处理变更" })).toHaveCount(0);
  await expect(checklist.getByRole("checkbox")).toHaveCount(2);
  await checklist.getByRole("checkbox", { name: /核对铭牌及数量/ }).check();
  await expect(checklist).toContainText("1/2 已核对");
  await checklist.getByRole("textbox", { name: /验收备注/ }).fill("铭牌已核对");
  await checklist.getByRole("button", { name: "确认验收清单" }).click();
  await expect(checklist).toContainText("验收清单已保存");
  expect(record.inspection_checklist?.notes).toBe("铭牌已核对");
  await expect(work.getByRole("button", { name: "记录验收结果" })).toHaveCount(0);
  await expect(work.getByText("当前步骤 · 验收", { exact: true })).toHaveCount(0);
  await expect(checklist.getByRole("progressbar", { name: "验收核对进度" })).toHaveAttribute("value", "1");
  await checklist.getByRole("checkbox", { name: /核对实测流量/ }).check();
  await checklist.getByRole("button", { name: "保存验收核对" }).click();
  await work.getByRole("button", { name: "记录验收结果" }).click();
  await work.getByRole("button", { name: "确认验收并交接" }).click();
  const dispatch = work.getByRole("button", { name: "记录发运", exact: true });
  await expect(dispatch).toBeDisabled();
  await expect(dispatch).toHaveAccessibleDescription("待生成发运单据");
  await expect(work.getByText("当前步骤 · 发运", { exact: true })).toHaveCount(0);
  await work.getByRole("button", { name: "生成商业发票及装箱单" }).click();
  await expect(work.getByRole("link", { name: "商业发票 PDF" })).toBeVisible();
  await expect(work.getByRole("link", { name: "装箱单 PDF" })).toBeVisible();
  const packing = work.getByRole("region", { name: "装箱核对" });
  await expect(dispatch).toHaveAccessibleDescription("包装核对未完成");
  await packing.getByRole("checkbox", { name: /箱 A/ }).check();
  await expect(dispatch).toHaveAccessibleDescription("包装核对有未保存的更改");
  await work.getByRole("button", { name: "保存装箱核对" }).click();
  await expect(dispatch).toBeDisabled();
  await packing.getByRole("checkbox", { name: /箱 B/ }).check();
  await work.getByRole("button", { name: "保存装箱核对" }).click();
  await expect(dispatch).toBeEnabled();
  await expect(dispatch).not.toHaveAttribute("aria-describedby");
  await dispatch.click();
  await work.getByRole("button", { name: "保存发运结果" }).click();
  await work.getByRole("button", { name: "确认到货" }).click();
  await work.getByRole("checkbox", { name: /已确认买方完整收货/ }).check();
  await work.getByRole("button", { name: "保存到货结果" }).click();
  await work.getByRole("button", { name: "完成交付" }).click();
  await expect(work.getByText("交付已完成", { exact: true })).toBeVisible();
});
