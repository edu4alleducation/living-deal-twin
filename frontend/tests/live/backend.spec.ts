import { expect, test, type APIResponse, type Page, type Response } from "@playwright/test";
import { readFile } from "node:fs/promises";
import path from "node:path";

const dealId = "10000000-0000-4000-8000-000000000001";
const companyId = "00000000-0000-4000-8000-000000000011";
const evidenceId = "00000000-0000-4000-8000-000000000040";
const dealUrl = `/api/v1/deals/${dealId}`;
const dealTitle = "600-unit reference portfolio vs 700-unit opportunity";
const counterparty = "Synthetic Procurement Counterparty (illustrative)";
const editedTitle = "Reviewed 800-unit reference portfolio";
const filename = "live-reference-review.pdf";

function expectBackend(response: Response | APIResponse, status = 200) {
  expect(response.status()).toBe(status);
  expect(response.headers()["x-data-source"]).toBe("backend");
}

async function storedRevision(page: Page): Promise<number> {
  const response = await page.request.get(dealUrl);
  expectBackend(response);
  return (await response.json()).revision;
}

test("local sign-in opens PostgreSQL pages and persists reassessment, PDF review, and edits", async ({ page }) => {
  await test.step("sign in through the same-origin backend session route", async () => {
    const anonymous = await page.request.get("/api/v1/session");
    expectBackend(anonymous, 401);
    expectBackend(await page.request.get("/api/v1/deals?status=active&include_home=true"), 401);

    const homeReads: string[] = [];
    const trackHomeRead = (request: { url: () => string }) => {
      const pathname = new URL(request.url()).pathname;
      if (/^\/api\/v1\/deals\/[^/]+(?:\/activity)?$/.test(pathname)) homeReads.push(pathname);
    };
    page.on("request", trackHomeRead);
    await page.goto("/sign-in");
    const signIn = page.getByRole("link", { name: "继续本地工作区", exact: true });
    await expect(signIn).toHaveAttribute("href", "/api/v1/auth/local/start?return_to=/");
    const redirect = page.waitForResponse(response => new URL(response.url()).pathname === "/api/v1/auth/local/start");
    await signIn.click();
    expectBackend(await redirect, 303);
    await expect(page).toHaveURL('/');

    const session = await page.request.get("/api/v1/session");
    expectBackend(session);
    expect(await session.json()).toMatchObject({
      workspace: { name: "Synthetic demo workspace" },
      role: "owner",
    });
    expect((await page.context().cookies()).some(cookie => cookie.name === "ldt_session" && cookie.httpOnly)).toBe(true);
    for (const name of ["待处理", "最新变化", "市场分布"]) {
      await expect(page.getByRole("region", { name, exact: true })).toHaveAttribute("aria-busy", "false");
    }
    expect(homeReads).toEqual([]);
    page.off("request", trackHomeRead);
  });

  await test.step("read the stored opportunity and open its cited passage", async () => {
    await page.getByRole("link", { name: "商机分身", exact: true }).click();
    await page.getByRole("link", { name: new RegExp(dealTitle) }).click();
    await expect(page).toHaveURL(new RegExp(`/twins/${dealId}$`));
    await expect(page.getByRole("heading", { name: dealTitle, exact: true })).toBeVisible();

    await page.getByRole("button", { name: "概览", exact: true }).click();
    await page.getByRole("button", { name: "查看证据", exact: true }).click();
    const sources = page.getByRole("region", { name: "证据档案" });
    await sources.getByText("买方要求原文", { exact: true }).click();
    const evidence = page.waitForResponse(response => new URL(response.url()).pathname === `${dealUrl}/evidence/${evidenceId}`);
    await sources.getByRole("button", { name: "查看证据", exact: true }).click();
    expectBackend(await evidence);
    const drawer = page.getByRole("dialog", { name: "原文与解释" });
    await expect(drawer.locator("blockquote")).toContainText("a reference portfolio of 600 units");
    await drawer.getByRole("button", { name: "关闭证据", exact: true }).click();
  });

  await test.step("read the counterparty without leaving the Twin", async () => {
    const company = page.waitForResponse(response => new URL(response.url()).pathname === `/api/v1/companies/${companyId}`);
    await page.getByRole("button", { name: "查看交易方资料", exact: true }).click();
    expectBackend(await company);
    const panel = page.getByRole("region", { name: "所选商机详情" });
    await expect(panel.getByRole("heading", { name: counterparty, exact: true })).toBeVisible();
    await expect(panel.getByText("注册地")).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/twins/${dealId}$`));
  });

  await test.step("read Companies, version product knowledge and open workspace settings", async () => {
    await page.getByRole("link", { name: "业务伙伴", exact: true }).click();
    await expect(page).toHaveURL(/\/companies$/);
    expectBackend(await page.request.get("/api/v1/companies"));
    await page.getByRole("button", { name: counterparty, exact: true }).click();
    const partner = page.getByRole("dialog", { name: counterparty, exact: true });
    await expect(partner.getByRole("heading", { name: counterparty, exact: true })).toBeVisible();
    await partner.getByRole("button", { name: "关闭伙伴详情" }).click();

    await page.locator('a[href="/knowledge"]:visible').first().click();
    await expect(page).toHaveURL(/\/knowledge$/);
    expectBackend(await page.request.get("/api/v1/knowledge"));
    await expect(page.locator("main")).toContainText("SYNTH-UNIT-700");
    await page.locator('main a[href^="/knowledge/products/"]').first().click();
    await page.getByRole("tab", { name: "资料", exact: true }).click();
    const productPdf = await readFile(path.resolve("../backend/tests/fixtures/demo-reference.pdf"));
    const productFilename = "catalog-validation.pdf";
    const input = page.locator('input[type="file"]');
    const versions = [productPdf, Buffer.concat([productPdf, Buffer.from("\n% revised PDF\n")])];
    for (const [index, buffer] of versions.entries()) {
      const uploaded = page.waitForResponse(response =>
        response.request().method() === "PUT" && response.url().includes("/knowledge/products/")
      );
      await input.setInputFiles({ name: productFilename, mimeType: "application/pdf", buffer });
      const response = await uploaded;
      expectBackend(response);
      const record = await response.json();
      expect(record.version).toBe(index + 1);
      const document = page.getByRole("article").filter({
        has: page.getByRole("heading", { name: productFilename, exact: true }),
      });
      await expect(document.getByText(`v${record.version}`, { exact: true })).toBeVisible();
      const download = await page.request.get(
        `/api/v1/knowledge/products/${record.product_id}/documents/${record.id}/file`
      );
      expectBackend(download);
      expect(await download.body()).toEqual(buffer);
    }
    await expect(page.getByRole("heading", { name: productFilename, exact: true })).toHaveCount(1);

    await page.getByRole("button", { name: "用户菜单", exact: true }).click();
    await page.getByRole("menuitem", { name: "工作区设置", exact: true }).click();
    expectBackend(await page.request.get("/api/v1/connections"));
    expectBackend(await page.request.get("/api/v1/members"));
    await page.getByRole("link", { name: "查看连接", exact: true }).click();
    await expect(page.getByRole("heading", { name: "飞书连接", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "飞书连接" }).getByText("待配置", { exact: true })).toBeVisible();
    await expect(page.getByLabel("资源 ID", { exact: true })).toHaveCount(0);
    await page.goto("/settings/team");
    await expect(page.getByRole("heading", { name: "Local demo user", exact: true })).toBeVisible();
    await expect(page.getByLabel("Local demo user 角色", { exact: true })).toHaveCount(0);
  });

  await test.step("reassess expired evidence and read the persisted revision after reloading", async () => {
    await page.goto(`/twins/${dealId}`);
    expect(await storedRevision(page)).toBe(1);
    const pendingRefresh = page.waitForResponse(response =>
      response.request().method() === "POST" && new URL(response.url()).pathname === `${dealUrl}/refresh`,
    );
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    const refresh = await pendingRefresh;
    expectBackend(refresh, 200);
    expect(refresh.request().postDataJSON()).toEqual({ base_revision: 1 });
    expect(refresh.request().headers()["x-csrf-token"]).toBeTruthy();

    expect(await storedRevision(page)).toBe(2);
    await page.reload();
    await expect(page.getByRole("heading", { name: dealTitle, exact: true })).toBeVisible();
    const detail = await page.request.get(dealUrl);
    expectBackend(detail);
    expect(await detail.json()).toMatchObject({ id: dealId, revision: 2 });
  });

  await test.step("upload a PDF, reopen the original, and accept its documented quantity", async () => {
    const sample = await readFile(path.resolve(__dirname, "../../../backend/tests/fixtures/demo-reference.pdf"));
    // Keep the sample passages while forcing the normal manual-review path.
    const pdf = Buffer.concat([sample, Buffer.from("\n% live browser review\n")]);
    await page.getByRole("button", { name: "概览", exact: true }).click();
    await page.getByRole("button", { name: "查看证据", exact: true }).click();
    const upload = page.waitForResponse(response =>
      response.request().method() === "POST" && new URL(response.url()).pathname === `${dealUrl}/documents`,
    );
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "上传 PDF 证据", exact: true }).click();
    await (await chooser).setFiles({ name: filename, mimeType: "application/pdf", buffer: pdf });
    const uploaded = await upload;
    expectBackend(uploaded);
    expect(await uploaded.json()).toMatchObject({ result_revision: 3 });

    const document = page.locator("article").filter({ has: page.getByRole("heading", { name: filename, exact: true }) });
    await expect(document).toContainText("待人工复核");
    await document.getByRole("button", { name: "查看摘录", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "原文与解释" });
    await expect(drawer.locator("blockquote")).toContainText("Reference ID: DEMO-PLUS-200");
    await drawer.getByRole("button", { name: "关闭证据", exact: true }).click();

    const pendingDownload = page.waitForEvent("download");
    await document.getByRole("button", { name: "下载原文件", exact: true }).click();
    const download = await pendingDownload;
    expect(download.suggestedFilename()).toBe(filename);
    expect(await readFile(await download.path())).toEqual(pdf);

    const reviewForm = document.getByRole("form", { name: `复核 ${filename}`, exact: true });
    await expect(reviewForm).toBeVisible();
    await reviewForm.getByLabel("业绩编号", { exact: true }).fill("DEMO-PLUS-200");
    await reviewForm.getByLabel("可计入的数量", { exact: true }).fill("200");
    const pendingReview = page.waitForResponse(response => {
      const endpoint = new URL(response.url()).pathname;
      return response.request().method() === "POST" && endpoint.startsWith(`${dealUrl}/documents/`) && endpoint.endsWith("/review");
    });
    await reviewForm.getByRole("button", { name: "采纳文件", exact: true }).click();
    const review = await pendingReview;
    expectBackend(review);
    expect(review.request().postDataJSON()).toEqual({
      base_revision: 3, decision: "accept", reference_id: "DEMO-PLUS-200", units: 200,
    });
    expect(await review.json()).toMatchObject({
      result_revision: 4,
      deal: {
        documents: [{ filename, review_state: "accepted", reference_id: "DEMO-PLUS-200", units: 200 }],
        findings: expect.arrayContaining([expect.objectContaining({
          check_key: "qualifying_reference_units", explanation: expect.stringContaining("800 documented units"),
        })]),
      },
    });
    await expect(document).toContainText("已采纳");
    expect(await storedRevision(page)).toBe(4);
  });

  await test.step("edit the stored opportunity and verify the change after a full reload", async () => {
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    await page.getByLabel("机会标题", { exact: true }).fill(editedTitle);
    const pendingEdit = page.waitForResponse(response =>
      response.request().method() === "PATCH" && new URL(response.url()).pathname === dealUrl,
    );
    await page.getByRole("button", { name: "保存更新", exact: true }).click();
    expectBackend(await pendingEdit);
    await expect(page.getByRole("heading", { name: editedTitle, exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: editedTitle, exact: true })).toBeVisible();
    expect(await storedRevision(page)).toBe(5);
  });
});

test("a queued Feishu evidence upload refreshes the open deal after review", async ({ page }) => {
  const jobId = "00000000-0000-4000-8000-000000000099";
  const receiptMessage = "实测报告与已有证据冲突，请人工复核。";
  const refreshedTitle = "Opportunity after evidence review";
  let receiptChecks = 0;
  await page.goto(`/twins/${dealId}?view=upload`);
  await page.getByRole("link", { name: "继续本地工作区", exact: true }).click();
  const uploadButton = page.getByRole("button", { name: "上传资料", exact: true });
  await expect(uploadButton).toBeEnabled();

  await page.route(`**${dealUrl}/feishu-evidence`, route =>
    route.fulfill({ status: 202, json: { queued: true, job_id: jobId } }),
  );
  await page.route(`**${dealUrl}/feishu-evidence/${jobId}`, route => {
    receiptChecks += 1;
    return route.fulfill({ json: receiptChecks === 1
      ? { status: "queued" }
      : { status: "checked", finding_status: "unresolved", message: receiptMessage } });
  });
  await page.route(url => url.pathname === dealUrl, async route => {
    const response = await route.fetch();
    const deal = await response.json();
    await route.fulfill({
      response,
      json: receiptChecks >= 2 ? { ...deal, title: refreshedTitle, revision: deal.revision + 1 } : deal,
    });
  });

  const chooser = page.waitForEvent("filechooser");
  await uploadButton.click();
  await (await chooser).setFiles({
    name: "independent-report.pdf",
    mimeType: "application/pdf",
    buffer: await readFile(path.resolve("../backend/tests/fixtures/demo-reference.pdf")),
  });
  await expect(page.getByText("文件已提交，正在核验…", { exact: true })).toBeVisible();
  await expect(page.getByText(receiptMessage, { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: refreshedTitle, exact: true })).toBeVisible();
  await expect(uploadButton).toBeEnabled();
  expect(receiptChecks).toBe(2);
});

test("protected deep links return after sign-in and logout revokes the backend session", async ({ page }) => {
  const detailPath = `/twins/${dealId}`;
  const findingLink = `${detailPath}?finding=qualifying_reference_units`;
  await page.goto(findingLink);
  await expect(page).toHaveURL(/\/sign-in\?return_to=/);
  const signIn = page.getByRole("link", { name: "继续本地工作区", exact: true });
  await expect(signIn).toHaveAttribute("href", `/api/v1/auth/local/start?return_to=${detailPath}%3Ffinding%3Dqualifying_reference_units`);
  await signIn.click();

  const edit = page.getByRole("button", { name: "编辑", exact: true });
  await expect(edit).toBeEnabled();
  expect(new URL(page.url()).pathname).toBe(detailPath);
  expect(new URL(page.url()).searchParams.get("finding")).toBe("qualifying_reference_units");
  await expect(page.getByRole("region", { name: "产品适配", exact: true })).toBeVisible();

  const session = await page.request.get("/api/v1/session");
  expectBackend(session);
  const { csrf_token: csrfToken } = await session.json();
  const before = await page.request.get(dealUrl);
  expectBackend(before);
  const { title, revision } = await before.json();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();

  const origin = new URL(page.url()).origin;
  const data = { title: "Rejected edit", base_revision: revision + 1 };
  const noCsrf = await page.request.patch(dealUrl, { data, headers: { Origin: origin } });
  expectBackend(noCsrf, 403);
  expect(await noCsrf.json()).toMatchObject({ error: { code: "csrf_rejected" } });
  const stale = await page.request.patch(dealUrl, {
    data,
    headers: { Origin: origin, "X-CSRF-Token": csrfToken },
  });
  expectBackend(stale, 409);
  expect(await stale.json()).toMatchObject({
    error: { code: "stale_revision", details: { current_revision: revision } },
  });

  const cookie = (await page.context().cookies()).find(cookie => cookie.name === "ldt_session");
  expect(cookie).toBeDefined();
  await page.getByRole("button", { name: "用户菜单", exact: true }).click();
  const deletion = page.waitForResponse(response =>
    response.request().method() === "DELETE" && new URL(response.url()).pathname === "/api/v1/session",
  );
  await page.getByRole("menuitem", { name: "退出登录", exact: true }).click();
  expectBackend(await deletion, 204);
  await expect(page).toHaveURL(/\/sign-in$/);
  expectBackend(await page.request.get(dealUrl), 401);
  expectBackend(await page.request.get("/api/v1/session", {
    headers: { Cookie: `ldt_session=${cookie!.value}` },
  }), 401);

  await page.goto(detailPath);
  await page.getByRole("link", { name: "继续本地工作区", exact: true }).click();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  expect(await storedRevision(page)).toBe(revision);
});

test("a backend outage shows an explicit retry, then recovers the real deal list", async ({ page }) => {
  test.setTimeout(120_000);
  const apiPid = Number(process.env.PLAYWRIGHT_LIVE_BACKEND_PID);
  if (!Number.isSafeInteger(apiPid) || apiPid < 2) {
    throw new Error("Launch the disposable backend using the live test runner.");
  }
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "继续本地工作区", exact: true }).click();
  await page.getByRole("link", { name: "商机分身", exact: true }).click();
  const deal = page.locator(`a[href="/twins/${dealId}"]`);
  await expect(deal).toBeVisible();
  const search = page.getByPlaceholder("搜索买方、产品或机会");
  const isSearch = (response: Response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/v1/deals" && url.searchParams.get("q") === "portfolio";
  };

  // Pause only the Uvicorn child started by run.sh. Next sees a real upstream timeout.
  process.kill(apiPid, "SIGSTOP");
  try {
    const failed = page.waitForResponse(isSearch, { timeout: 70_000 });
    await search.fill("portfolio");
    const response = await failed;
    expectBackend(response, 503);
    expect(await response.json()).toMatchObject({ error: { code: "provider_unavailable" } });
    await expect(page.getByText("暂时无法连接业务服务，请稍后重试。", { exact: true })).toBeVisible();
    await expect(deal).toHaveCount(0);
  } finally {
    process.kill(apiPid, "SIGCONT");
  }

  const recovered = page.waitForResponse(isSearch);
  await page.getByRole("button", { name: "重试", exact: true }).click();
  expectBackend(await recovered);
  await expect(deal).toBeVisible();
});

test("quote opens after both trade reviews and closes on a new submission", async ({ page }) => {
  const fixtures = process.env.PLAYWRIGHT_TRADE_FIXTURES!;
  await page.goto(`/twins/${dealId}?view=trade`);
  await page.getByRole("link", { name: "继续本地工作区", exact: true }).click();
  await expect(page).toHaveURL(/\?view=trade$/);
  const approve = page.getByRole("button", { name: "批准报价", exact: true });
  await expect(approve).toBeDisabled();
  const checks = [
    { label: "出口贸易资料", name: "export.pdf" },
    { label: "进口贸易资料", name: "import.pdf" },
  ];
  for (const { label, name } of checks) {
    const review = page.locator("details").filter({ has: page.locator("summary").getByText(new RegExp(`^${label}`)) });
    await review.locator("summary").click();
    await review.getByLabel(`上传${label} PDF`).setInputFiles(path.join(fixtures, name));
    await expect(review.getByRole("link", { name: "贸易资料 · 第 1 页" })).toBeVisible();
    await expect(review.getByText("商品编码：841370")).toBeVisible();
    await expect(review.getByRole("textbox")).toHaveCount(0);
    await review.getByRole("button", { name: "复核通过", exact: true }).click();
    await expect(review.locator("summary")).toContainText("已核对");
  }
  await approve.click();
  await expect(page.getByRole("button", { name: "确认买方已接受", exact: true })).toBeEnabled();
  await page.getByLabel("上传进口贸易资料 PDF").setInputFiles(path.join(fixtures, "replacement.pdf"));
  await expect(approve).toBeDisabled();
  await expect(page.getByText("replacement.pdf", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("资料提到尚待核对的事项或许可要求，请上传写明处理结果的资料。")).toBeVisible();
  await expect(page.getByRole("button", { name: "复核通过", exact: true })).toHaveCount(0);
});

test("reviews a sourced buyer requirement and retains version history", async ({ page }) => {
  await page.goto(`/twins/${dealId}`);
  await page.getByRole("link", { name: "继续本地工作区", exact: true }).click();
  await page.getByRole("button", { name: "概览", exact: true }).click();
  await page.getByRole("button", { name: "查看产品适配判断", exact: true }).click();
  const pending = page.getByRole("button", { name: /待审核/ });
  await expect(pending).toHaveCount(1);
  if (await pending.getAttribute("aria-expanded") !== "true") await pending.click();
  await page.getByRole("button", { name: "买方要求原文", exact: true }).click();
  const source = page.getByRole("dialog", { name: "原文与解释" });
  await expect(source.locator("blockquote")).not.toBeEmpty();
  await source.getByRole("button", { name: "关闭证据", exact: true }).click();
  await page.getByRole("button", { name: "修改并接受", exact: true }).click();
  await page.getByLabel("要求名称").fill("Buyer reference portfolio");
  await page.getByLabel("审核依据").fill("已核对买方原文。");
  const review = page.waitForResponse(response =>
    response.request().method() === "POST" && response.url().endsWith("/review")
  );
  await page.getByRole("button", { name: "修改并接受", exact: true }).click();
  expectBackend(await review);
  const revised = page.getByRole("button", { name: /Buyer reference portfolio/ });
  await expect(revised).toBeVisible();
  await revised.click();
  await page.getByRole("button", { name: "停用要求", exact: true }).click();
  await page.getByLabel("审核依据").fill("买方撤回本项要求。");
  await page.getByRole("button", { name: "停用要求", exact: true }).click();
  await page.getByText("要求历史（2）", { exact: true }).click();
  await expect(page.getByText("已停用", { exact: true })).toBeVisible();
  await expect(page.getByText("已被替代", { exact: true })).toBeVisible();
});

test("owner clears company data and publishes a new workflow from a PDF", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "继续本地工作区", exact: true }).click();
  await expect(page).toHaveURL('/');

  await page.getByRole("button", { name: "用户菜单", exact: true }).click();
  await page.getByRole("button", { name: "清空工作区数据", exact: true }).click();
  const reset = page.getByRole("dialog", { name: "清空工作区数据？", exact: true });
  await expect(reset.getByRole("button", { name: "永久删除" })).toBeDisabled();
  await reset.getByRole("textbox").fill("清空工作区数据");
  const clearing = page.waitForResponse(response => response.url().endsWith("/workspace/reset"));
  await reset.getByRole("button", { name: "永久删除" }).click();
  expectBackend(await clearing);
  await expect(page).toHaveURL(/\/knowledge$/);
  const setup = page.getByRole("form", { name: "公司设置" });
  await expect(setup.getByRole("heading", { name: "上传公司资料" })).toBeVisible();

  const pdf = await readFile(path.resolve("../backend/tests/fixtures/demo-reference.pdf"));
  const uploading = page.waitForResponse(response => response.url().endsWith("/workspace/onboarding/documents"));
  await setup.locator('input[type="file"]').setInputFiles({
    name: "company-evidence.pdf", mimeType: "application/pdf", buffer: pdf,
  });
  expectBackend(await uploading);
  await expect(setup.getByText("company-evidence.pdf · 待核对")).toBeVisible();
  await setup.getByLabel("公司名称", { exact: true }).fill("Rehearsal Equipment Co. Ltd.");
  await setup.getByLabel("注册地（两位国家代码）").fill("CN");
  await setup.getByRole("button", { name: "添加产品" }).click();
  await setup.getByLabel("型号", { exact: true }).fill("RX-320");
  await setup.getByLabel("产品名称", { exact: true }).fill("Metering unit");
  await setup.getByRole("checkbox", { name: "company-evidence.pdf" }).check();
  await setup.getByText("业务流程（可多选）").click();
  await setup.getByRole("checkbox", { name: /完整设备出口/ }).check();
  await setup.getByRole("checkbox", { name: /买方验收交付/ }).check();
  await setup.getByRole("combobox", { name: "飞书询盘默认流程" }).click();
  await setup.getByRole("option", { name: "买方验收交付", exact: true }).click();
  const publishing = page.waitForResponse(response =>
    response.url().endsWith("/workspace/onboarding") && response.request().method() === "POST"
  );
  await setup.getByRole("button", { name: "启用公司资料" }).click();
  expectBackend(await publishing);
  await expect(page.locator("main")).toContainText("RX-320");
  const profile = await page.request.get("/api/v1/knowledge");
  expectBackend(profile);
  expect(await profile.json()).toMatchObject({
    manufacturer: { legal_name: "Rehearsal Equipment Co. Ltd." }, document_count: 1,
  });
});
