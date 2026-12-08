import { expect, test } from "@playwright/test";

test("guest preview uses the workspace and opens seeded cases in read-only mode", async ({ page, context }) => {
  const workspaceApiRequests: string[] = [];
  const guestWrites: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) workspaceApiRequests.push(path);
    if (path.startsWith("/preview/data/") && request.method() !== "GET") guestWrites.push(path);
  });

  await page.goto("/sign-in");
  await page.getByRole("link", { name: "免登录预览" }).click();
  await expect(page.getByRole("navigation", { name: "主导航" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("textbox", { name: "输入消息" })).toBeEditable();
  await expect(page.getByRole("button", { name: "添加 PDF" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "麦克风" })).toBeDisabled();
  const draft = page.getByRole("textbox", { name: "输入消息" });
  await draft.click();
  const suggestions = page.getByRole("group", { name: "快捷提问选项" });
  const suggestion = suggestions.getByRole("button").first();
  const prompt = (await suggestion.textContent())!;
  await suggestion.click();
  await expect(draft).toHaveValue(prompt);
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeDisabled();
  await draft.fill("访客试写");
  await draft.press("Enter");
  await expect(draft).toHaveValue("访客试写");
  await expect(page.locator('[aria-label="聊天记录"]').getByText("访客试写", { exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "对话", exact: true }).click();
  await page.getByRole("button", { name: /勒阿弗尔罐区柴油消防泵交付/ }).click();
  await expect(page.getByRole("button", { name: "开启新对话" })).toBeDisabled();
  await expect(page.getByRole("complementary", { name: "商机详情" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "输入消息" })).toBeEditable();
  await draft.click();
  await expect(suggestions.getByRole("button", { name: "预计什么时候到货？" })).toBeVisible();
  await draft.press("Escape");
  await page.getByRole("button", { name: "买方确认", exact: true }).click();
  await expect(page.getByRole("heading", { name: "接受摘要" })).toBeVisible();
  await expect(page.getByRole("img", { name: "买方确认原件第 1 页" })).toBeVisible();
  const download = page.getByRole("link", { name: "下载 PDF" });
  const pdf = await page.request.get((await download.getAttribute("href"))!);
  expect(pdf.headers()["content-type"]).toContain("application/pdf");

  await page.getByRole("link", { name: "商机分身", exact: true }).click();
  await expect(page.getByRole("link", { name: /勒阿弗尔/ })).toHaveAttribute("href", /^\/preview\/twins\//);
  await page.getByRole("link", { name: "登录", exact: true }).press("Enter");
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(await context.cookies()).toEqual([]);
  expect(workspaceApiRequests).toEqual([]);
  expect(guestWrites).toEqual([]);
});

test("guest data only allows reads of the seven seeded cases", async ({ request }) => {
  const path = "/preview/data/deals";
  const list = await request.get(path);
  expect(list.ok()).toBe(true);
  expect((await list.json()).items).toHaveLength(7);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    expect((await request.fetch(path, { method, data: {} })).status()).toBe(405);
    expect((await request.fetch("/preview/data/chat/conversations", { method, data: {} })).status()).toBe(405);
  }
  expect((await request.get("/preview/data/deals/00000000-0000-4000-8000-000000000000")).status()).toBe(404);
  expect((await request.get("/preview/data/workspace/onboarding")).status()).toBe(404);
  const rootFiles = await request.get("/preview/data/files");
  const projects = (await rootFiles.json()).folders.find((folder: { name: string }) => folder.name === "采购项目");
  const projectFiles = await request.get(`/preview/data/files?folder_id=${projects.id}`);
  expect((await projectFiles.json()).folders.map((folder: { name: string }) => folder.name)).toContain("MW-26041");
});

test("guest drawer, transcript and schedule match the saved demo portfolio", async ({ page }) => {
  const privateApiRequests: string[] = [];
  const guestWrites: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) privateApiRequests.push(path);
    if (path.startsWith("/preview/data/") && request.method() !== "GET") guestWrites.push(path);
  });

  await page.goto("/preview");
  await expect(page.getByRole("button", { name: "新建商机", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "上传合规资料", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "对话", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "待办与对话" });
  await expect(drawer.getByText("需处理")).toBeVisible();
  await expect(drawer.getByText("等待核验更新")).toHaveCount(0);
  await expect(drawer.getByText("喀山消防泵询盘 · HL-F160")).toBeVisible();
  await expect(drawer.getByText("请按审核后的要求核验证据：P100 · water flow ≥ 96 m3/h。")).toBeVisible();
  await expect(drawer.getByText("复核新上传的资料")).toBeVisible();
  await expect(drawer.getByText(/2026-12-30.*13:00—15:00.*现场验收/)).toBeVisible();
  await expect(drawer.getByText(/2026-12-30.*17:00.*预留交接计划/)).toBeVisible();

  await drawer.getByRole("button", { name: /鹿特丹码头循环水泵更新/ }).click();
  await expect(page.locator('[aria-label="聊天记录"]')
    .getByText("报价前还有核验事项。", { exact: true }).last()).toBeVisible();
  const clarification = page.getByRole("link", { name: "MW-26041-buyer-clarification.pdf", exact: true }).first();
  const file = await page.request.get((await clarification.getAttribute("href"))!);
  expect(file.headers()["content-type"]).toContain("application/pdf");
  const panel = page.getByRole("complementary", { name: "商机详情" });
  await expect(panel.getByRole("button", { name: "核验与证据", exact: true })).toBeVisible();
  await expect(panel.getByText("0/1", { exact: true })).toHaveCount(0);
  await page.locator('[aria-label="聊天记录"]').getByRole("button", { name: "进口合规", exact: true }).last().click();
  await expect(panel.getByRole("heading", { name: "合规", exact: true })).toBeVisible();
  await expect(panel.locator("[data-revealed-finding]")).toContainText("进口合规");
  expect(privateApiRequests).toEqual([]);
  expect(guestWrites).toEqual([]);
});

test("phone case toolbar opens the full details and returns to the same chat", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/preview/LP-26-063");
  const toolbar = page.locator('header[aria-label="首页对话工具栏"]');
  const openDetails = toolbar.getByRole("button", { name: "商机详情", exact: true });
  await expect(openDetails).toBeVisible({ timeout: 15_000 });
  await openDetails.click();
  const details = page.getByRole("dialog", { name: "商机详情", exact: true });
  const stages = details.getByRole("navigation", { name: "商机阶段" });
  await expect(stages).toBeVisible();
  await expect(stages.getByRole("button")).toHaveCount(4);
  expect(await stages.evaluate(nav => nav.scrollWidth)).toBeLessThanOrEqual(await stages.evaluate(nav => nav.clientWidth));
  const milestones = details.getByRole("group", { name: "交付里程碑" });
  await expect(milestones).toBeVisible();
  expect(await milestones.evaluate(timeline => timeline.scrollWidth)).toBeLessThanOrEqual(await milestones.evaluate(timeline => timeline.clientWidth));
  await stages.getByRole("button", { name: "买方确认" }).click();
  await expect(details.getByRole("img", { name: "买方确认原件第 1 页" })).toBeVisible();
  await details.getByRole("button", { name: "关闭商机概览" }).click();
  await expect(details).toHaveCount(0);
  await expect(openDetails).toBeFocused();
  await expect(page.getByRole("textbox", { name: "输入消息" })).toBeEditable();
  await openDetails.click();
  await expect(stages.getByRole("button", { name: "买方确认" })).toHaveAttribute("aria-current", "step");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("a checklist link opens the matching detail on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/preview/MW-26041");
  const history = page.locator('[aria-label="聊天记录"]');
  await history.getByRole("button", { name: "进口合规", exact: true }).last().click({ timeout: 15_000 });
  const details = page.getByRole("dialog", { name: "商机详情", exact: true });
  await expect(details.getByRole("heading", { name: "合规", exact: true })).toBeVisible();
  await expect(details.locator("[data-revealed-finding]")).toContainText("进口合规");
});

test("accepted Le Havre keeps the incomplete contact search as a reference", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/preview/LP-26-063");
  const panel = page.getByRole("complementary", { name: "商机详情" });
  const stages = panel.getByRole("navigation", { name: "商机阶段" });
  await expect(stages.getByRole("button", { name: "交付", exact: true })).toHaveAttribute("aria-current", "step");
  await stages.getByRole("button", { name: "核验与证据", exact: true }).click();
  await panel.getByRole("button", { name: "查看风险", exact: true }).click();
  await expect(panel.getByRole("progressbar", { name: "核验进度" })).toHaveAttribute("aria-valuenow", "8");
  await expect(panel.getByRole("progressbar", { name: "核验进度" })).toHaveAttribute("aria-valuemax", "8");
  await expect(panel.getByText("无待处理项", { exact: true })).toBeVisible();
  const search = panel.getByRole("button", { name: /知乎负面新闻 · 买方联系人.*参考/ });
  await search.click();
  await expect(panel.getByText(/部分查询未完成/).first()).toBeVisible();
});
