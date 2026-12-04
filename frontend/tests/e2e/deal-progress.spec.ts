import { expect, test } from "@playwright/test";
import { getTimelinePreviewFixture } from "../../src/lib/timeline-preview-fixtures";

const dealId = "10000000-0000-4000-8000-000000000001";

test("activity is a separate action and keeps recorded events in one timeline", async ({ page }) => {
  const origin = "2026-11-18T08:00:00Z";
  const evidenceId = "00000000-0000-4000-8000-000000000021";
  const event = (id: string, revision: number, sequence: number, kind: string, hour: string, payload: Record<string, string> = {}) => ({
    id, revision, sequence, kind, occurred_at: hour, payload, actor_id: null,
    actor_kind: "system", actor_display_name: null, summary: kind, changed_action_ids: [], changed_finding_ids: [],
  });
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/activity`, route => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    return route.fulfill({
      json: cursor
        ? { items: [
          event("opened", 1, 1, "deal.opened", origin),
          event("purchase", 1, 2, "enquiry.purchase_schedule", "2026-11-18T08:00:15Z", { items: "2" }),
        ], next_cursor: null }
        : { items: [
          event("rejected", 3, 4, "evidence.rejected", "2026-11-20T08:00:00Z", { evidence_id: evidenceId, summary: "报告缺少测试条件" }),
          event("trade", 2, 3, "trade.accepted", "2026-11-19T08:00:00Z"),
          event("uploaded", 2, 2, "evidence.uploaded", "2026-11-19T08:00:00Z"),
        ], next_cursor: "older" },
    });
  });

  await page.goto(`/twins/${dealId}`);
  const tabs = page.getByRole("navigation", { name: "商机流程" });
  await expect(tabs.getByRole("button")).toHaveText(["核验与证据", "我方报价", "买方确认", "交付"]);
  await expect(tabs.getByRole("button", { name: "核验与证据", exact: true })).toHaveAttribute("aria-current", "step");
  await page.getByRole("button", { name: "活动记录", exact: true }).click();
  const timeline = page.getByRole("list", { name: "时间日志", exact: true });
  await expect(timeline.locator("[data-activity-id]")).toHaveCount(3);
  const rejected = timeline.locator('[data-activity-id="rejected"]');
  await expect(rejected).toHaveAttribute("data-tone", "issue");
  await expect(rejected).toContainText("报告缺少测试条件");
  await expect(rejected.getByText("拒绝证据", { exact: true })).toBeVisible();
  await expect(rejected.getByRole("button", { name: "查看原文", exact: true })).toBeVisible();
  await expect(timeline.locator('[data-activity-id="opened"]')).toHaveCount(0);
  await expect(page.getByRole("region", { name: "下一步", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /前往交付安排|去查看报价资料|打开相关页面/ })).toHaveCount(0);
  await expect(page.locator('path[data-progress-edge]:not([data-recorded="true"])').first()).toHaveCSS("stroke-dasharray", "4px, 4px");

  await page.getByRole("button", { name: "加载更早记录", exact: true }).click();
  await expect(timeline.locator("[data-activity-id]")).toHaveCount(5);
  expect(await timeline.locator("[data-activity-id]").evaluateAll(elements => elements.map(element => element.getAttribute("data-activity-id")))).toEqual([
    "opened", "purchase", "uploaded", "trade", "rejected",
  ]);
  const openingGroup = timeline.locator('[data-timeline-group]').filter({ has: page.locator('[data-activity-id="opened"]') });
  await expect(openingGroup).toHaveCount(1);
  await expect(openingGroup.locator('[data-activity-id="purchase"]')).toBeVisible();
  await expect(openingGroup.locator("time")).toHaveCount(1);
  await expect(timeline.locator("time")).toHaveCount(3);
  await expect(page.getByText("完整时间日志", { exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("same-minute events share one timestamp without dropping actual records", async ({ page }) => {
  const response = await page.request.get(`/api/v1/deals/${dealId}`);
  const deal = await response.json() as import("../../src/lib/product-api/types").DealDetail;
  const [firstRequirement, secondRequirement] = deal.requirements;
  const event = (id: string, revision: number, sequence: number, kind: string, payload: Record<string, string>) => ({
    id, revision, sequence, kind, occurred_at: "2026-11-20T08:01:15Z", payload, actor_id: null,
    actor_kind: "system", actor_display_name: null, summary: kind, changed_action_ids: [], changed_finding_ids: [],
  });
  const items = [
    event("requirement-accept", 10, 1, "requirement.accept", { requirement_id: firstRequirement.id, summary: "接受买方要求" }),
    event("requirement-correct", 11, 2, "requirement.correct", { requirement_id: secondRequirement.id, summary: "修订并接受买方要求" }),
    event("trade-export", 12, 3, "trade.accepted", { check_key: "market_export" }),
    event("trade-import", 13, 4, "trade.accepted", { check_key: "market_import" }),
    event("trade-legacy-1", 14, 5, "trade.accepted", { summary: "相同核验依据" }),
    event("trade-legacy-2", 15, 6, "trade.accepted", { summary: "相同核验依据" }),
  ];
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}`, route => route.fulfill({
    json: { ...deal, actions: [], active_jobs: [], requirements: deal.requirements.map(item => ({ ...item, review_status: "accepted" })) },
  }));
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/activity`, route => route.fulfill({
    json: { items, next_cursor: null },
  }));

  await page.goto(`/twins/${dealId}`);
  await page.getByRole("button", { name: "活动记录", exact: true }).click();
  const timeline = page.getByRole("list", { name: "时间日志", exact: true });
  const grouped = timeline.locator('[data-timeline-group]').filter({ hasText: firstRequirement.label });
  await expect(grouped).toHaveCount(1);
  await expect(timeline.getByText(`确认要求 · ${firstRequirement.label}`, { exact: true })).toBeVisible();
  await expect(timeline.getByText(`修订要求 · ${secondRequirement.label}`, { exact: true })).toBeVisible();
  await expect(timeline.getByText("采纳出口凭证", { exact: true })).toBeVisible();
  await expect(timeline.getByText("采纳进口凭证", { exact: true })).toBeVisible();
  await expect(grouped.locator("time")).toHaveCount(1);
  await expect(timeline.locator("[data-activity-id]")).toHaveCount(items.length);
  await expect(timeline.locator("time")).toHaveCount(1);
  await expect(timeline.locator('[data-activity-id="requirement-correct"]')).toBeVisible();
  await expect(timeline.locator('[data-activity-id="trade-legacy-1"]')).toContainText("相同核验依据");
  await expect(timeline.locator('[data-activity-id="trade-legacy-2"]')).toContainText("相同核验依据");
  await timeline.getByRole("button", { name: `确认要求 · ${firstRequirement.label}`, exact: true }).click();
  const detail = page.getByRole("region", { name: "节点详情", exact: true });
  await expect(detail).toContainText(`接受买方要求 · ${firstRequirement.label}`);
  await detail.getByRole("button", { name: "关闭节点详情", exact: true }).click();
  await expect(page.getByText("完整时间日志", { exact: true })).toHaveCount(0);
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
    try {
      const response = await route.fetch();
      if (!page.isClosed() && !route.request().failure()) {
        await route.fulfill({ response, headers: { ...response.headers(), "x-data-source": "backend" } });
      }
    } catch (error) {
      // Cache invalidation/navigation may cancel an in-flight fixture read.
      if (page.isClosed() || route.request().failure() || (error instanceof Error && /Route is already handled|Target page, context or browser has been closed/.test(error.message))) return;
      throw error;
    }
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
  await row.locator("[data-panel-toggle]").click();
  const upload = row.getByRole("button", { name: "上传资料核验", exact: true });
  await expect(upload).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  const evaluated = page.waitForResponse(url => url.url().endsWith(endpoint) && url.ok());
  await upload.click();
  await (await chooser).setFiles({ name: "P100.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
  await evaluated;
  await expect(row).toHaveAttribute("data-supported", "true");
  await page.unrouteAll({ behavior: "ignoreErrors" });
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
    await page.getByRole("button", { name: "活动记录", exact: true }).click();
    const timeline = page.getByRole("list", { name: "时间日志", exact: true });
    await expect(timeline.locator('[data-activity-id="terminal"]')).toHaveAttribute("data-tone", outcome.tone);
    await expect(timeline.getByText(outcome.label, { exact: true })).toBeVisible();
    await expect(timeline.locator('[data-activity-id]')).toHaveCount(1);
    await expect(page.getByRole("button", { name: "补齐合规文件", exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "下一步", exact: true })).toHaveCount(0);
    await page.unrouteAll({ behavior: "wait" });
  }
});


test("progress shows recorded delivery events without predicting inspection alternatives", async ({ page }) => {
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}`, async route => {
    const response = await route.fetch();
    const deal = await response.json();
    return route.fulfill({ json: { ...deal, commercial_stage: "won" } });
  });
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery`, route =>
    route.fulfill({ json: { phase: "ongoing", blockers: [], record: {} } }));

  const events = [
    { id: "quote", kind: "delivery.quote_approved", summary: "报价已批准。" },
    { id: "issue", kind: "delivery.inspector_unavailable", summary: "买方验收员无法到场。" },
  ].map((event, index) => ({
    ...event, revision: 8, sequence: index + 1, occurred_at: `2026-11-${String(20 + index).padStart(2, "0")}T08:00:00Z`,
    actor_id: null, actor_kind: "system", actor_display_name: null, payload: { reason: event.summary },
    changed_action_ids: [], changed_finding_ids: [],
  }));
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/activity`, route =>
    route.fulfill({ json: { items: events, next_cursor: null } }));
  await page.route("**/api/v1/delivery/schedule", route => route.fulfill({ json: { orders: [] } }));

  await page.goto(`/twins/${dealId}`);
  await page.getByRole("button", { name: "活动记录", exact: true }).click();
  const timeline = page.getByRole("list", { name: "时间日志", exact: true });
  await expect(timeline.locator('[data-activity-id="quote"]')).toContainText("报价已批准");
  await expect(timeline.locator('[data-activity-id="issue"]')).toHaveAttribute("data-tone", "issue");
  await expect(timeline.locator('[data-activity-id="issue"]')).toContainText("买方验收员无法到场");
  await expect(timeline.getByText("视频验收", { exact: true })).toHaveCount(0);
  await expect(timeline.getByText("改期现场验收", { exact: true })).toHaveCount(0);
  await expect(timeline.getByText("委托现场代表", { exact: true })).toHaveCount(0);
  await expect(page.locator("path[data-progress-edge]").first()).toBeAttached();
  await expect(page.getByRole("region", { name: "下一步", exact: true })).toBeVisible();
});

for (const resolved of [false, true]) {
  test(`inspection recovery ${resolved ? "records its resolution" : "shows available branches"} in the main timeline`, async ({ page }) => {
    const fixture = getTimelinePreviewFixture("branches");
    const record = fixture.delivery.record;
    const disruption = record.disruption!;
    if (resolved) {
      disruption.buyer = { ...disruption.reported, at: "2026-12-02T09:00:00+08:00", text: "买方同意视频验收" };
      disruption.qa = { ...disruption.reported, at: "2026-12-02T09:05:00+08:00", text: "质检确认视频与档期" };
      fixture.order!.assignment!.mode = "remote";
    }
    await page.route(url => url.pathname === `/api/v1/deals/${dealId}`, route =>
      route.fulfill({ json: { ...fixture.deal, id: dealId } }));
    await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery`, route =>
      route.fulfill({ json: fixture.delivery }));
    await page.route(url => url.pathname === `/api/v1/deals/${dealId}/activity`, route =>
      route.fulfill({ json: { items: fixture.items, next_cursor: null } }));
    await page.route("**/api/v1/delivery/schedule", route =>
      route.fulfill({ json: { orders: [{ ...fixture.order, deal_id: dealId }], slots: [] } }));

    await page.goto(`/twins/${dealId}`);
    await page.getByRole("button", { name: "活动记录", exact: true }).click();
    const timeline = page.getByRole("list", { name: "时间日志", exact: true });
    const issue = timeline.locator('[data-activity-id="preview-branches-inspector"]');
    await expect(issue).toHaveAttribute("data-tone", resolved ? "recorded" : "issue");
    const branches = timeline.getByRole("list", { name: "备选行动", exact: true });
    await expect(branches).toHaveCount(resolved ? 0 : 1);
    if (resolved) {
      await expect(timeline.getByText("买方同意视频验收", { exact: true })).toBeVisible();
      await expect(timeline.getByText("质检确认视频与档期", { exact: true })).toBeVisible();
      await expect(timeline.getByRole("region", { name: "下一步", exact: true })).toContainText("视频验收");
    } else {
      await expect(branches.getByRole("button")).toHaveCount(3);
      const video = branches.getByRole("button", { name: "视频验收", exact: true });
      await video.click();
      const detail = page.getByRole("region", { name: "节点详情", exact: true });
      await expect(detail).toContainText("当前状态");
      await expect(detail.getByRole("button", { name: "打开相关页面", exact: true })).toHaveCount(0);
      await detail.getByRole("button", { name: "关闭节点详情", exact: true }).click();
      await expect(video).toBeFocused();
      await expect(timeline.getByRole("region", { name: "下一步", exact: true })).toHaveCount(0);
    }
  });
}
