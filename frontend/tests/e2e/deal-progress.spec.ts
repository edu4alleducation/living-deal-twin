import { expect, test } from "@playwright/test";

const dealId = "10000000-0000-4000-8000-000000000001";

test("deal progress is the third tab and opens node evidence on demand", async ({ page }, testInfo) => {
  const origin = "2026-11-18T08:00:00Z";
  const evidenceId = "00000000-0000-4000-8000-000000000021";
  const event = (id: string, revision: number, kind: string, hour: string, payload: Record<string, string> = {}) => ({
    id, revision, sequence: 1, kind, occurred_at: hour, payload, actor_id: null,
    actor_kind: "system", actor_display_name: null, summary: kind, changed_action_ids: [], changed_finding_ids: [],
  });
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/activity`, route => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    return route.fulfill({
      json: cursor
        ? { items: [event("opened", 1, "deal.opened", origin)], next_cursor: null }
        : { items: [
          event("rejected", 3, "evidence.rejected", "2026-11-20T08:00:00Z", { evidence_id: evidenceId, summary: "报告缺少测试条件" }),
          event("trade", 2, "trade.accepted", "2026-11-19T09:00:00Z"),
          event("uploaded", 2, "evidence.uploaded", "2026-11-19T08:00:00Z"),
        ], next_cursor: "older" },
    });
  });

  await page.goto(`/twins/${dealId}`);
  const tabs = page.getByRole("navigation", { name: "商机详情" });
  await expect(tabs.getByRole("button")).toHaveText(["概览", "报价与交付", "商机进展"]);
  await expect(tabs.getByRole("button", { name: "概览", exact: true })).toHaveAttribute("aria-current", "page");
  await tabs.getByRole("button", { name: "商机进展", exact: true }).click();
  const details = page.getByRole("region", { name: "节点详情", exact: true });
  await expect(details).toHaveCount(0);
  const path = page.getByRole("list", { name: "进展路径", exact: true });
  const issue = path.getByRole("button", { name: "拒绝证据", exact: true });
  await expect(issue).toBeVisible();
  await expect(issue).toHaveAttribute("data-tone", "issue");
  await expect(issue).toHaveAttribute("aria-expanded", "false");
  await expect(path.getByRole("button", { name: "批准报价", exact: true })).toHaveCount(0);
  await expect(path.getByRole("button", { name: /已有证据支持/ })).toHaveCount(0);
  for (const category of ["产品适配核验", "交易方与风险筛查", "进口、出口与市场合规"]) {
    await expect(path.getByRole("button", { name: category, exact: true })).toHaveCount(0);
  }
  await expect(path.getByRole("button", { name: "已添加资料", exact: true })).toBeVisible();
  await expect(path.getByRole("button", { name: "采纳贸易合规凭证", exact: true })).toBeVisible();
  await expect(path.getByRole("button", { name: /如何处理|是否批准/ })).toHaveCount(0);
  await expect(path.locator("..").locator("path[data-branch='true']")).toHaveCount(0);
  await issue.hover();
  await expect(issue.getByRole("tooltip")).toHaveText("报告缺少测试条件");
  await page.screenshot({ path: testInfo.outputPath("center-line-progress.png") });
  await issue.click();
  await expect(details).toContainText("报告缺少测试条件");
  await expect(details.locator("time")).toHaveAttribute("datetime", "2026-11-20T08:00:00Z");
  await expect(details.getByRole("button", { name: "查看证据 1" })).toBeVisible();
  await details.getByRole("button", { name: "关闭节点详情" }).click();
  await expect(details).toHaveCount(0);
  await expect(issue).toBeFocused();
  await expect(path.locator('[data-path="possible"]').first()).toBeVisible();
  await expect(path.locator('[data-path="actual"]').first()).toBeVisible();

  await page.getByText("完整时间日志", { exact: true }).click();
  await page.getByRole("button", { name: "加载更早记录" }).click();
  const log = page.getByRole("list", { name: "时间日志", exact: true });
  await expect(log.locator("time").first()).toHaveAttribute("datetime", origin);
  await expect(log.locator("time").last()).toHaveAttribute("datetime", "2026-11-20T08:00:00Z");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("a requirement row submits its own PDF for evaluation in the web workspace", async ({ page }) => {
  const response = await page.request.get(`/api/v1/deals/${dealId}`);
  const deal = await response.json() as import("../../src/lib/product-api/types").DealDetail;
  const finding = deal.findings.find(item => item.is_current && item.check_key === "p100_model_test_report")!;
  const requirement = deal.requirements.find(item => item.id === finding.requirement_id)!;
  requirement.rule_type = "documented_minimum_performance";
  deal.actions = deal.actions.map(action => action.finding_id === finding.id ? {
    ...action, action_type: "provide_performance_report", allowed_commands: [],
  } : action);
  let nativeDeal = {
    ...deal,
    documents: deal.documents.map(item => ({
      id: item.id, filename: item.latest_version.file_name, size_bytes: item.latest_version.size_bytes,
      provenance: item.latest_version.provenance, created_at: item.updated_at,
    })),
  };
  await page.route("**/api/v1/**", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "x-data-source": "backend" } });
  });
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}`, route =>
    route.fulfill({ json: nativeDeal, headers: { "x-data-source": "backend" } }));
  const endpoint = `/api/v1/deals/${dealId}/requirements/${requirement.id}/evaluate-document`;
  await page.route(url => url.pathname === endpoint, route => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postData()).toContain('name="base_revision"');
    expect(route.request().postData()).toContain('filename="P100.pdf"');
    nativeDeal = {
      ...nativeDeal, revision: deal.revision + 1,
      findings: deal.findings.map(item => item.id === finding.id
        ? { ...item, status: "met", explanation: "实测 108 m³/h，符合要求。" } : item),
    };
    return route.fulfill({ headers: { "x-data-source": "backend" }, json: nativeDeal });
  });

  await page.goto(`/twins/${dealId}?view=requirements`);
  const row = page.getByRole("region", { name: "产品适配", exact: true })
    .getByRole("listitem").filter({ hasText: requirement.label });
  const upload = row.getByRole("button", { name: "上传资料核验", exact: true });
  await expect(upload).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  const evaluated = page.waitForResponse(url => url.url().endsWith(endpoint) && url.ok());
  await upload.click();
  await (await chooser).setFiles({ name: "P100.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
  await evaluated;
  await expect(row).toContainText("已有证据支持");
});

test("closed deals show their actual outcome and remove future actions", async ({ page }) => {
  const dealResponse = await page.request.get(`/api/v1/deals/${dealId}`);
  const deal = await dealResponse.json() as import("../../src/lib/product-api/types").DealDetail;
  const exampleFinding = deal.findings[0];
  deal.findings.push({
    ...exampleFinding,
    id: "00000000-0000-4000-8000-000000000090",
    check_key: "market_import",
    kind: "market_compliance",
    status: "unresolved",
    is_current: true,
    requirement_id: null,
  });
  for (const outcome of [
    { stage: "won", complete: true, event: "delivery.completed", label: "已交付", tone: "success" },
    { stage: "lost", complete: false, event: "delivery.deal_rejected", label: "商机已结束", tone: "lost" },
  ]) {
    await page.route(url => url.pathname === `/api/v1/deals/${dealId}`, route =>
      route.fulfill({ json: { ...deal, commercial_stage: outcome.stage, delivery_completed: outcome.complete } }));
    await page.route(url => url.pathname === `/api/v1/deals/${dealId}/activity`, route => route.fulfill({
      json: { items: [{ id: "terminal", revision: 4, sequence: 1, kind: outcome.event, occurred_at: "2026-11-19T08:00:00Z",
        payload: {}, actor_id: null, actor_kind: "system", summary: outcome.label }], next_cursor: null },
    }));
    await page.goto(`/twins/${dealId}`);
    await page.getByRole("button", { name: "商机进展", exact: true }).click();
    const path = page.getByRole("list", { name: "进展路径", exact: true });
    await expect(path.getByRole("button", { name: outcome.label, exact: true })).toHaveAttribute("data-tone", outcome.tone);
    await expect(path.locator('[data-path="possible"]')).toHaveCount(0);
    await expect(path.getByRole("button", { name: "补齐合规文件", exact: true })).toHaveCount(0);
    await page.unrouteAll({ behavior: "wait" });
  }
});


test("inspection alternatives branch, expose a late slot, and keep the chosen reschedule", async ({ page }) => {
  const original = { label: "原时段", start: "2026-11-22T01:00:00Z", end: "2026-11-22T03:00:00Z" };
  const replacement = { label: "新时段", start: "2026-11-25T01:00:00Z", end: "2026-11-25T03:00:00Z" };
  const disruption = { slot: original, reported: { at: "2026-11-21T01:00:00Z", text: "买方验收员不能到场。" } };
  const choice = { previous: original, confirmed: replacement, receipt: { at: "2026-11-22T01:00:00Z" }, disruption };
  const response = await page.request.get(`/api/v1/deals/${dealId}`);
  const deal = await response.json();
  let decided = false;
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}`, route =>
    route.fulfill({ json: { ...deal, commercial_stage: "won" } }));
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery`, route =>
    route.fulfill({ json: { phase: "ongoing", blockers: [], record: {} } }));
  await page.route("**/api/v1/delivery/schedule", route => route.fulfill({ json: { orders: [{
    deal_id: dealId,
    record: decided ? { reschedules: [choice] } : { disruption },
    recovery_windows: [{ slot: replacement, assignment: { lateness_seconds: 7200 } }],
  }] } }));
  await page.goto(`/twins/${dealId}`);
  const openProgress = () => page.getByRole("button", { name: "商机进展", exact: true }).click();
  await openProgress();
  const path = page.getByRole("list", { name: "进展路径" });
  const onsite = path.getByRole("button", { name: "改期现场验收", exact: true });
  const slot = path.getByRole("button", { name: /11\/25.*09:00/ });
  await expect(onsite).toHaveAttribute("data-tone", "issue");
  await expect(slot).toHaveAttribute("data-tone", "issue");
  await slot.hover();
  await expect(slot.getByRole("tooltip")).toHaveText("预计晚到 2 小时。");
  await expect(path.getByRole("button", { name: "视频验收", exact: true })).toHaveAttribute("data-path", "possible");
  const checkConnections = () => path.locator("..").evaluate(graph => {
    const dots = new Map(Array.from(graph.querySelectorAll<HTMLElement>("[data-progress-id]"), node => [
      node.dataset.progressId, node.querySelector("[data-progress-dot]")!.getBoundingClientRect(),
    ]));
    const edges = Array.from(graph.querySelectorAll<SVGPathElement>("path[data-branch='true']"));
    return edges.length > 0 && edges.every(edge => {
      const from = dots.get(edge.dataset.from);
      const to = dots.get(edge.dataset.to);
      const coords = edge.getAttribute("d")?.match(/[+-]?[0-9.]+/g)?.map(Number);
      const layer = edge.ownerSVGElement!.getBoundingClientRect();
      if (!from || !to || !coords || coords.length !== 8) return false;
      const [x1, y1, , , , , x2, y2] = coords;
      return Math.abs(layer.x + x1 - from.x - from.width / 2) < 1 &&
        Math.abs(layer.y + y1 - from.y - from.height / 2) < 1 &&
        Math.abs(layer.x + x2 - to.x - to.width / 2) < 1 &&
        Math.abs(layer.y + y2 - to.y - to.height / 2) < 1;
    });
  });
  await expect.poll(checkConnections).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(checkConnections).toBe(true);
  decided = true;
  await page.reload();
  await openProgress();
  await expect(path.getByRole("button", { name: "已重新安排验收" })).toHaveAttribute("data-path", "observed");
  await expect(path.getByRole("button", { name: "视频验收", exact: true })).toHaveAttribute("data-path", "historical");
  await expect(path.locator("..").locator('path[data-from="prior-disruption:0"][data-to="reschedule:0"]')).toHaveAttribute("data-recorded", "true");
});
