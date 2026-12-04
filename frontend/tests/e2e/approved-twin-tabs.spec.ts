import { expect, test, type Page } from "@playwright/test";
import type { components } from "../../src/lib/generated/api";
import type { DealDetail, Finding } from "../../src/lib/product-api/types";

type Schemas = components["schemas"];
const dealId = "10000000-0000-4000-8000-000000000001";
const actor = "00000000-0000-4000-8000-000000000002";
const at = (day: number, time: string) => `2026-12-${String(day).padStart(2, "0")}T${time}:00+08:00`;
const receipt = (day: number, time: string, text: string) => ({ actor, at: at(day, time), text, message_id: null });
const original = { label: "原时段", start: at(3, "09:00"), end: at(3, "11:00") };
const replacement = { label: "新时段", start: at(4, "09:00"), end: at(4, "11:00") };
const freight = { label: "常规运输", cutoff: at(3, "13:00"), departure: at(3, "15:00"), arrival: at(5, "14:00"), cost: 0 };

// Deliberately isolated API fixtures exercise the four approved visual states.
// They are test-only and never replace application data or production providers.
async function scenario(page: Page, stage: "quotation" | "delivery", resolved = false) {
  const response = await page.request.get(`/api/v1/deals/${dealId}`);
  const base = await response.json() as DealDetail;
  const requirement = {
    ...base.requirements[0], label: "HL–F160 · 流量 ≥ 250 gpm", review_status: "proposed" as const,
    test_conditions: ["100 psi net pressure"],
    review_fields: { model: "HL-F160", metric: "water flow", value: 250, unit: "gpm", conditions: ["100 psi net pressure"] },
  };
  const makeFinding = (id: string, key: string, status: Finding["status"], explanation: string): Finding => ({
    ...base.findings[0], id, requirement_id: null, check_key: key, status, explanation, is_current: true,
    evidence_ids: [], comparison: null, freshness: "current",
  });
  const findings: Finding[] = [
    { ...makeFinding("flow", "flow", "met", "现有报告实测 258 gpm，满足流量要求。"), requirement_id: requirement.id },
    makeFinding("company", "counterparty_screening", "unresolved", "潜在匹配待复核，需确认是否为同一主体。"),
    makeFinding("identity", "counterparty_identity", "unresolved", "需补充买方身份资料。"),
    { ...makeFinding("export", "market_export", "unresolved", "正在核验出口合规。"), freshness: "reassessment_pending" },
    makeFinding("contact", "counterparty_person_screening", "met", "未发现名单匹配。"),
    makeFinding("import", "market_import", "met", "进口资料已核对。"),
    makeFinding("news", "adverse_news", "unresolved", "保留原始负面新闻记录。"),
    makeFinding("not-applicable", "unused_market", "not_applicable", "不适用的核验项"),
    makeFinding("background", "market_research_context", "unresolved", "背景调研线索，仅作参考。"),
  ];
  const items: Schemas["QuotePacketItem"][] = [
    ["company", "买方企业名单筛查", "pending"],
    ["flow", "买方要求：流量 ≥ 250 gpm", "pending"],
    ["identity", "买方身份资料", "pending"],
    ["export", "出口合规核验", "pending"],
    ["contact", "买方联系人名单筛查", "verified"],
    ["import", "进口贸易资料", "verified"],
    ["news", "买方企业负面新闻", "approved_to_proceed"],
  ].map(([id, label, status]) => ({
    finding_id: id, label, checklist_status: status as Schemas["QuotePacketItem"]["checklist_status"],
    status: findings.find(finding => finding.id === id)!.status,
    explanation: findings.find(finding => finding.id === id)!.explanation,
    evidence_ids: [], pending_evidence_review: false,
    exception: id === "news" ? "已批准继续，原始风险保留。" : null,
  }));
  const disruption: Schemas["Disruption"] = {
    slot: original, reported: receipt(2, "16:20", "买方验收员无法到场，需确认替代安排。"),
    buyer: resolved ? receipt(2, "17:05", "买方同意视频验收，保留原验收时段。") : null,
    qa: resolved ? receipt(2, "17:30", "质检确认视频条件与人员档期。") : null,
    qa_blocked: {}, leads: [{ technique: "local_representative", title: "委托现场代表", action: "代表人选与档期待确认。", url: "https://local-fixture.invalid/representative" }],
  };
  const record: Schemas["DeliveryRecord"] = {
    quote: stage === "delivery" ? receipt(1, "15:30", "报价已批准。") : null,
    order: stage === "delivery" ? receipt(2, "09:10", "买方确认订单。") : null,
    inputs: stage === "delivery" ? { ready_at: at(2, "09:00"), test_minutes: 120, release_minutes: 120, due_at: at(6, "17:00"), freight: [freight] } : null,
    disruption: stage === "delivery" ? disruption : null, reschedules: [], onsite_restorations: [],
    accepted_risks: [], approved_findings: ["news"], quote_history: [],
  };
  const deal: DealDetail = {
    ...base, title: "HL–F160 · Elbe Wassertechnik GmbH", revision: 8, updated_at: at(2, "16:20"),
    commercial_stage: stage === "delivery" ? "won" : "evaluating", requirements: [requirement, { ...requirement, id: "unused-requirement", label: "不适用要求", applicability: "not_applicable", review_status: "accepted" }], findings,
    actions: [], activity: [], active_jobs: stage === "quotation" ? [{ id: "export-job", kind: "reassessment", status: "running" }] : [],
  };
  const delivery: Schemas["DeliveryCase"] = {
    revision: 8, phase: stage === "delivery" ? "ongoing" : "review", record, screening_hold: stage === "quotation",
    blockers: stage === "quotation" ? ["买方要求待审核", "买方身份资料待补充", "名单筛查待复核", "出口合规核验中"] : [],
    packet: { revision: 8, items, blockers: [], approved_at: stage === "delivery" ? at(1, "15:30") : null, approved_by: stage === "delivery" ? "林岚" : null,
      questions_zh: "请提供本批货物的商品编码与书面依据。", questions_en: "Please provide the commodity code and supporting documents." },
    trade_reviews: [{ key: "counterparty_identity", status: "unresolved" }, { key: "market_import", status: "met" }],
    screening_tasks: { "买方企业名单筛查": "counterparty_screening" },
    screening_reviewed: {}, waivable_risks: {},
  };
  const order: Schemas["ScheduledOrder"] = {
    deal_id: dealId, title: deal.title, revision: 8, record,
    assignment: { slot: original, test_end: original.end, freight, mode: resolved ? "remote" : "remote_pending", lateness_seconds: 0 },
    recovery_windows: [{ slot: replacement, occupied_by: null, assignment: {
      slot: replacement, test_end: replacement.end, mode: "onsite", lateness_seconds: 0,
      freight: { ...freight, cutoff: at(4, "13:00"), departure: at(4, "15:00"), arrival: at(6, "14:00") },
    } }],
  };
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}`, route => route.fulfill({ json: deal }));
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery`, route => route.fulfill({ json: delivery }));
  const events = stage === "delivery" ? [
    ["quote", "delivery.quote_approved", record.quote!], ["order", "delivery.buyer_confirmed", record.order!],
    ["issue", "delivery.inspector_unavailable", disruption.reported],
    ...(resolved ? [["buyer", "delivery.remote_buyer_confirmed", disruption.buyer!], ["qa", "delivery.remote_qa_confirmed", disruption.qa!]] : []),
  ].map(([id, kind, entry], index) => {
    const source = entry as Schemas["Receipt"];
    return { id, kind, revision: 8, sequence: index, occurred_at: source.at, actor_id: actor,
      actor_kind: "human", actor_display_name: "林岚", summary: source.text, payload: { reason: source.text }, changed_action_ids: [], changed_finding_ids: [] };
  }) : [];
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/activity`, route => route.fulfill({ json: { items: events, next_cursor: null } }));
  await page.route("**/api/v1/delivery/schedule", route => route.fulfill({ json: { slots: [original, replacement], orders: [order] } }));
  return { deal, delivery, order };
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1463, height: 831 });
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function chooseReceipt(page: Page, filename: string) {
  const open = page.getByRole("button", { name: "核对并完成交付", exact: true });
  if (await open.isVisible()) await open.click();
  const receipt = page.getByRole("region", { name: /到货签收/ });
  const add = receipt.getByRole("button", { name: "添加签收文件", exact: true });
  const replace = receipt.getByRole("button", { name: "更换", exact: true });
  await (await replace.isVisible() ? replace : add).click();
  const picker = page.getByRole("dialog", { name: "选择签收文件", exact: true });
  await expect(picker.getByRole("button", { name: /买方确认\.pdf/ })).toHaveCount(0);
  await picker.getByRole("button", { name: filename, exact: true }).click();
  await expect(picker).toBeHidden();
}

async function checkActionHint(page: Page, label: string, reason: string) {
  const action = page.getByRole("group", { name: label, exact: true });
  const hint = action.getByText(reason, { exact: true });
  await expect(hint).toBeHidden();
  await action.hover();
  await expect(hint).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(hint).toBeHidden();
  await action.focus();
  await expect(hint).toBeVisible();
  await action.press("Escape");
  await expect(hint).toBeHidden();
}

test("quotation selects task details, preserves risk decisions and uses clear controls", async ({ page }, testInfo) => {
  const { deal } = await scenario(page, "quotation");
  await page.goto(`/twins/${dealId}?view=delivery`);
  await expect(page.getByText("4 项待核验", { exact: true })).toBeVisible();
  const toggle = page.getByRole("button", { name: "查看核验详情", exact: true });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("region", { name: "报价核验任务", exact: true })).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath("00-quotation-summary.png") });
  await toggle.click();
  for (const name of ["待处理", "处理中", "已处理"]) await expect(page.getByRole("heading", { name: new RegExp(name) })).toBeVisible();
  const tasks = page.getByRole("region", { name: "报价核验任务", exact: true });
  const pending = tasks.locator('[data-task-group="pending"]');
  const completed = tasks.locator('[data-task-group="completed"]');
  await expect(pending).toHaveAttribute("open", "");
  await expect(pending.locator("summary")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(pending.getByRole("heading")).toHaveCSS("font-weight", "600");
  await expect(completed).not.toHaveAttribute("open", "");
  await expect(tasks.getByText("不适用要求", { exact: true })).toHaveCount(0);
  await expect(tasks.getByText("不适用的核验项", { exact: true })).toHaveCount(0);
  await expect(tasks.locator('[data-task-id="finding:background"]')).toHaveCount(0);
  const card = tasks.locator("..");
  const expandedBounds = (await card.boundingBox())!;
  await pending.locator("summary").click();
  await tasks.locator('[data-task-group="processing"] summary').click();
  await expect.poll(async () => (await card.boundingBox())!.height).toBeCloseTo(expandedBounds.height, 0);
  await expect(page.getByRole("region", { name: "核验详情", exact: true })).toHaveText("选择一项查看详情。");
  await page.screenshot({ path: testInfo.outputPath("00-quotation-collapsed.png") });
  await tasks.locator('[data-task-group="processing"] summary').click();
  await pending.locator("summary").click();
  await pending.locator("summary").click();
  await expect(pending).not.toHaveAttribute("open", "");
  await pending.locator("summary").click();
  await completed.locator("summary").click();
  await expect(tasks.getByText("待确认", { exact: true })).toHaveCount(0);
  await expect(tasks.getByText("已核对", { exact: true })).toHaveCount(0);
  await tasks.getByRole("button", { name: /流量.*250/ }).click();
  const detail = page.getByRole("region", { name: "核验详情", exact: true });
  await expect(detail.getByRole("heading", { name: /流量.*250/ })).toBeVisible();
  await expect(detail).toContainText("258");
  const selected = tasks.locator('[data-selected="true"]');
  await expect(selected).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(selected.locator('span').first()).toHaveCSS("font-weight", "400");
  await expect(detail.getByRole("button", { name: "接受要求", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "确认核验结果", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "确认核验结果", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "确认核验结果", exact: true })).toBeInViewport({ ratio: 1 });
  await checkActionHint(page, "确认核验结果", "仍有 4 项阻碍");
  await expect(page.getByText("完成必要核验后可批准", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/沟通草稿/)).toHaveCount(0);
  await expect(tasks).toContainText("风险保留");
  await expect(tasks.getByRole("button", { name: /买方企业负面新闻/ })).toContainText("已批准继续");
  const controls = detail.getByRole("button", { name: /接受要求|修改并接受|拒绝提议/ });
  for (const control of await controls.all()) {
    expect(await control.evaluate(element => getComputedStyle(element).backgroundImage)).toBe("none");
    expect(await control.evaluate(element => getComputedStyle(element).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
  }
  await page.screenshot({ path: testInfo.outputPath("01-quotation.png"), fullPage: false });
  let review: Record<string, unknown> | null = null;
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/requirements/${deal.requirements[0].id}/review`, route => {
    review = route.request().postDataJSON();
    return route.fulfill({ json: { ...deal, revision: 9, requirements: deal.requirements.map(item => ({ ...item, review_status: "accepted" })) } });
  });
  await detail.getByRole("button", { name: "接受要求", exact: true }).click();
  await detail.getByRole("textbox", { name: "审核依据", exact: true }).fill("已核对买方要求和测试条件。");
  await detail.getByRole("button", { name: "接受要求", exact: true }).click();
  await expect.poll(() => review).toMatchObject({ decision: "accept", base_revision: 8, reason: "已核对买方要求和测试条件。" });
  await tasks.getByRole("button", { name: /买方身份资料/ }).click();
  const upload = detail.getByRole("button", { name: /上传\s*PDF/ });
  await expect(upload).toBeVisible();
  await expect(upload).toHaveCSS("border-top-style", "dashed");
  await expect(detail.getByText("待补充", { exact: true })).toHaveCount(1);
  await expect(detail.locator("details")).toHaveCount(0);
  await expect(detail.getByText(/核验结果|资料状态|尚未提交资料|尚未提交文件/)).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("01b-identity-detail.png") });
  await expect(detail.getByRole("button", { name: "接受要求", exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("button", { name: "收起核验详情", exact: true }).click();
  await expect(tasks).toBeHidden();
  await expect(page.getByText("4 项待核验", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("01-quotation-summary-mobile.png") });
  const preview = page.getByRole("list", { name: "待核验事项" }).getByRole("button").first();
  const previewTitle = await preview.innerText();
  await preview.click();
  const previewTask = tasks.getByRole("button", { name: previewTitle });
  await expect(previewTask).toHaveAttribute("aria-pressed", "true");
  await expect(previewTask).toBeFocused();
});

test("delivery keeps only its active issue amber and opens recovery in a drawer", async ({ page }, testInfo) => {
  await scenario(page, "delivery");
  await page.goto(`/twins/${dealId}?view=delivery`);
  const panel = page.getByRole("region", { name: "验收与交付安排", exact: true });
  const milestones = panel.getByRole("list", { name: "验收与交付里程碑", exact: true });
  await expect(milestones.getByRole("listitem")).toHaveCount(3);
  await expect(milestones).not.toContainText("到货期限");
  await expect(panel.getByText("到货期限", { exact: true })).toBeVisible();
  await expect(panel.getByText("下一步", { exact: true })).toHaveCount(0);
  const current = milestones.locator('[aria-current="step"]');
  await expect(current).toHaveCount(1);
  await expect(current).toHaveAttribute("data-current-stage", "issue");
  await expect(current.locator("[data-progress-dot]")).not.toHaveCSS("box-shadow", "none");
  for (const dot of await milestones.locator('[data-state="future"] [data-progress-dot]').all()) await expect(dot).toHaveCSS("box-shadow", "none");
  await expect(panel.getByText(/原验收时段暂留|替代验收安排|验收安排待确认/)).toBeVisible();
  await panel.getByRole("button", { name: "查看验收详情", exact: true }).click();
  await panel.getByRole("button", { name: "编辑验收详情", exact: true }).click();
  await panel.getByRole("button", { name: "处理验收安排", exact: true }).press("Enter");
  const drawer = page.getByRole("dialog", { name: "验收排程", exact: true });
  await expect(drawer.locator("#shared-bench-calendar")).toBeVisible();
  await expect(page.getByRole("button", { name: "收起共享验收排程", exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("02-delivery-recovery-drawer.png") });
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(panel.getByRole("button", { name: "处理验收安排", exact: true })).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("healthy delivery shows a separate deadline and a compact day schedule", async ({ page }, testInfo) => {
  const { order } = await scenario(page, "delivery", true);
  await page.route("**/api/v1/delivery/schedule", route => route.fulfill({ json: {
    slots: [original, replacement], orders: [order, { ...order, deal_id: "other-order", title: "另一笔现场验收", release_number: null,
      assignment: { ...order.assignment!, mode: "onsite", slot: { ...original, start: at(3, "14:00"), end: at(3, "15:00") } } }],
  } }));
  await page.goto(`/twins/${dealId}?view=delivery`);
  const panel = page.getByRole("region", { name: "验收与交付安排", exact: true });
  const current = panel.locator('[aria-current="step"]');
  await expect(current).toHaveAttribute("data-current-stage", "healthy");
  await expect(panel.getByText("下一步", { exact: true })).toHaveCount(0);
  await expect(panel.getByRole("list")).toContainText("预计 12月5日 14:00");
  await expect(panel.getByText("12月6日 17:00", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("03-delivery-healthy.png") });
  await panel.getByRole("button", { name: "当天安排", exact: true }).press("Enter");
  const day = page.getByRole("dialog", { name: "当天验收安排", exact: true });
  await expect(day).toContainText("另一笔现场验收");
  await expect(day.getByLabel("查看日期", { exact: true })).toHaveValue("2026-12-03");
  await expect(day.getByRole("button", { name: /管理验收安排/ })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("04-day-schedule.png") });
  await page.keyboard.press("Escape");
  await expect(day).toBeHidden();
  await expect(panel.getByRole("button", { name: "当天安排", exact: true })).toBeFocused();
});

test("approval history opens from its timeline entry with explicitly recorded approval times", async ({ page }, testInfo) => {
  const { deal, delivery } = await scenario(page, "delivery", true);
  const evidenceId = deal.requirements[0].clause_evidence_id!;
  const currentPacket = { ...delivery.packet!, items: delivery.packet!.items.map((item, index) => ({ ...item, evidence_ids: index === 0 ? [evidenceId] : [] })) };
  const historical = { ...currentPacket, revision: 7, approved_at: at(1, "14:30") };
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery`, route => route.fulfill({ json: {
    ...delivery, packet: currentPacket, record: { ...delivery.record, quote_history: [historical] },
  } }));
  // The selected release must retain the same approval history as the case.
  await page.route("**/api/v1/delivery/schedule", route => route.fulfill({ json: { slots: [], orders: [{
    deal_id: dealId, title: deal.title, revision: 8, record: { ...delivery.record, quote_history: [historical] },
    assignment: { slot: original, test_end: original.end, freight, mode: "remote", lateness_seconds: 0 },
  }] } }));
  await page.goto(`/twins/${dealId}?view=delivery`);
  await expect(page.getByRole("button", { name: /报价审批记录/ })).toHaveCount(0);
  await expect(page.getByText("交付阶段", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "报价与交付", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "商机进展", exact: true }).click();
  await expect(page.getByRole("heading", { name: "商机进展", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "报价已批准", exact: true }).click();
  const trigger = page.getByRole("button", { name: /报价审批记录/ });
  await expect(trigger).toBeVisible();
  expect((await trigger.boundingBox())!.height).toBeLessThanOrEqual(36);
  await trigger.click();
  const modal = page.getByRole("dialog", { name: "报价审批记录", exact: true });
  await expect(modal).toBeVisible();
  await expect(modal.locator("dt").filter({ hasText: "批准记录时间" })).toHaveCount(2);
  await expect(modal).toContainText("2026/12/01 14:30");
  await page.screenshot({ path: testInfo.outputPath("05-approval-history.png") });
  const versions = modal.getByRole("region", { name: /^报价第/ });
  await versions.last().scrollIntoViewIfNeeded();
  await expect(versions.last()).toBeInViewport();
  await expect(modal.getByRole("heading", { name: "报价审批记录", exact: true })).toBeInViewport();
  await versions.first().getByRole("button", { name: "来源 1", exact: true }).click();
  await expect(modal).toBeHidden();
  await expect(page.getByRole("dialog", { name: /来源原文|核验记录/ })).toBeVisible();
});

for (const resolved of [false, true]) test(`history ${resolved ? "resolved" : "unresolved"} distinguishes recorded stages and available branches`, async ({ page }) => {
  await scenario(page, "delivery", resolved);
  await page.goto(`/twins/${dealId}?view=delivery`);
  await page.getByRole("button", { name: "商机进展", exact: true }).click();
  const timeline = page.getByRole("list", { name: "时间日志", exact: true });
  await expect(timeline.locator('[data-activity-id="quote"]')).toContainText("报价已批准");
  await expect(timeline.locator('[data-activity-id="order"]')).toContainText("买方确认订单");
  await expect(timeline.locator('[data-activity-id="issue"]')).toHaveAttribute("data-tone", resolved ? "recorded" : "issue");
  if (resolved) {
    await expect(timeline.locator('[data-activity-id="buyer"]')).toContainText("买方同意视频验收");
    await expect(timeline.locator('[data-activity-id="qa"]')).toContainText("质检确认");
  } else {
    await expect(timeline.locator('[data-activity-id="buyer"]')).toHaveCount(0);
    await expect(timeline.locator('[data-activity-id="qa"]')).toHaveCount(0);
  }
  if (resolved) {
    await expect(timeline.getByRole("list", { name: "备选行动", exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "下一步", exact: true })).toBeVisible();
  } else {
    const branches = timeline.getByRole("list", { name: "备选行动", exact: true });
    await expect(branches.getByText("视频验收", { exact: true })).toBeVisible();
    await expect(branches.getByText("改期现场验收", { exact: true })).toBeVisible();
    await expect(branches.getByText("委托现场代表", { exact: true })).toBeVisible();
    await expect(page.locator('path[data-branch="true"]:not([data-recorded="true"])')).toHaveCount(3);
    await expect(page.getByRole("region", { name: "下一步", exact: true })).toHaveCount(0);
  }
  await expect(page.getByText("完整时间日志", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "去查看报价资料", exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("source drawer defaults to Chinese and can reveal the original with the same citation", async ({ page }, testInfo) => {
  const { deal } = await scenario(page, "quotation");
  const evidenceId = deal.requirements[0].clause_evidence_id!;
  const sourceResponse = await page.request.get(`/api/v1/deals/${dealId}/evidence/${evidenceId}`);
  const evidence = await sourceResponse.json();
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/evidence/${evidenceId}`, route => route.fulfill({ json: {
    ...evidence, quote: "Line 1 | HL-F160D | Quantity: 1 units | Diesel vertical turbine fire pump",
    summary: "询盘采购明细", translation_zh: "旧中文译文", highlight_verified: false, page_index: 0, locator: "采购文件.pdf",
  } }));
  await page.goto(`/twins/${dealId}?view=delivery`);
  await page.getByRole("button", { name: "查看核验详情", exact: true }).click();
  const detail = page.getByRole("region", { name: "核验详情", exact: true });
  await detail.getByRole("button", { name: "买方要求原文", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "来源原文", exact: true });
  await expect(drawer.locator("blockquote")).toContainText("旧中文译文");
  await drawer.getByRole("button", { name: "查看原文", exact: true }).click();
  await expect(drawer.locator("blockquote")).toContainText("Diesel vertical turbine fire pump");
  await expect(drawer).toContainText("第 1 页");
  await expect(drawer.getByText(/中文解释|中文释义|旧中文译文|定位待验证|定位已验证|询盘采购明细/)).toHaveCount(0);
  await expect(drawer.locator(".signal-inset")).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath("06-source-only.png") });
});

test("delivery stage details stay inline and completion waits for human receipt confirmation", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-12-10T12:00:00+08:00"));
  const { deal, delivery, order } = await scenario(page, "delivery", true);
  const baseDocument = deal.documents[0];
  const docs = [
    { ...baseDocument, id: "buyer-confirmation", title: "买方确认.pdf", review_state: "accepted" as const },
    { ...baseDocument, id: "partial-receipt", title: "部分签收.pdf", review_state: "accepted" as const },
    { ...baseDocument, id: "final-receipt", title: "全量签收.pdf", review_state: "accepted" as const },
    { ...baseDocument, id: "pending-receipt", title: "待复核签收.pdf", review_state: "pending" as const },
  ].map(document => ({ ...document, latest_version: { ...document.latest_version, id: `${document.id}-version` } }));
  let completed = false;
  let completeAttempts = 0;
  const currentDelivery = () => ({ ...delivery, phase: completed ? "completed" : "ongoing", record: {
    ...delivery.record, order: { ...delivery.record.order!, confirmation_document_id: "buyer-confirmation" },
    completion: completed ? { document_id: "final-receipt", actor, at: at(10, "12:00"), text: "核对全部实收数量及日期。" } : null,
  } });
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}`, route => route.fulfill({ json: {
    ...deal, documents: docs, delivery_completed: completed,
  } }));
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery`, route => route.fulfill({ json: currentDelivery() }));
  await page.route("**/api/v1/delivery/schedule", route => route.fulfill({ json: { slots: [], orders: [{
    ...order, record: currentDelivery().record,
  }] } }));
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery/complete`, route => {
    completeAttempts += 1;
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ base_revision: 8, reason: "核对全部实收数量及日期。" });
    if (body.document_id === "partial-receipt") return route.fulfill({ status: 422, json: { error: {
      code: "delivery_receipt_scope_mismatch", message: "签收数量未覆盖全部订单。",
    } } });
    expect(body.document_id).toBe("final-receipt");
    completed = true;
    return route.fulfill({ json: currentDelivery() });
  });
  await page.goto(`/twins/${dealId}?view=delivery`);
  const panel = page.getByRole("region", { name: "验收与交付安排", exact: true });
  const footer = page.locator('footer[aria-label="交付完成"]');
  const confirm = footer.getByRole("button", { name: "确认交付完成", exact: true });
  await expect(confirm).toHaveCount(0);
  expect(completeAttempts).toBe(0);
  await expect(panel.getByText("交付操作", { exact: true })).toHaveCount(0);
  await expect(panel.getByText("设置分批交付", { exact: true })).toHaveCount(0);
  await panel.getByRole("button", { name: "查看验收详情", exact: true }).click();
  await expect(panel.getByRole("region", { name: "验收详情", exact: true })).toContainText("视频验收");
  await panel.getByRole("button", { name: "查看发运详情", exact: true }).click();
  const dispatch = panel.getByRole("region", { name: "发运详情", exact: true });
  await expect(dispatch).toContainText("常规运输");
  await expect(dispatch).toContainText("12月3日 13:00");
  await expect(panel.getByRole("region", { name: "验收详情", exact: true })).toHaveCount(0);
  await panel.getByRole("button", { name: "查看到货详情", exact: true }).click();
  const arrival = panel.getByRole("region", { name: "到货详情", exact: true });
  await expect(arrival).toContainText("12月5日 14:00");
  await expect(panel.getByRole("region", { name: "发运详情", exact: true })).toHaveCount(0);
  await expect(arrival.getByRole("button", { name: "确认交付完成", exact: true })).toHaveCount(0);
  await expect(arrival.getByLabel("签收文件", { exact: true })).toHaveCount(0);
  await chooseReceipt(page, "待复核签收.pdf");
  await expect(confirm).toBeDisabled();
  await expect(footer.getByText("该文件待有权限的成员复核。", { exact: true })).toBeVisible();
  await chooseReceipt(page, "部分签收.pdf");
  await footer.getByLabel("交付确认依据", { exact: true }).fill("核对全部实收数量及日期。");
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(footer.getByRole("alert")).toContainText("签收数量未覆盖全部订单。");
  expect(completeAttempts).toBe(1);
  await chooseReceipt(page, "全量签收.pdf");
  await page.screenshot({ path: testInfo.outputPath("07-arrival-receipt.png") });
  await confirm.click();
  await expect(page.getByRole("link", { name: "下载签收单", exact: true })).toBeVisible();
  expect(completeAttempts).toBe(2);
});

test("newly accepted delivery opens blank conditions and saves its first plan", async ({ page }) => {
  const { delivery, order } = await scenario(page, "delivery", true);
  let inputs: Schemas["DeliveryRecord"]["inputs"] = null;
  let saves = 0;
  const currentRecord = () => ({ ...delivery.record, inputs, disruption: null });
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery`, async route => {
    if (route.request().method() === "PUT") {
      const edit = route.request().postDataJSON() as Schemas["DeliveryPlanEdit"];
      expect(edit.base_revision).toBe(8);
      inputs = edit.inputs;
      saves += 1;
    }
    return route.fulfill({ json: { ...delivery, revision: inputs ? 9 : 8, record: currentRecord() } });
  });
  await page.route("**/api/v1/delivery/schedule", route => route.fulfill({ json: {
    slots: [original], orders: [{ ...order, revision: inputs ? 9 : 8, record: currentRecord(), assignment: inputs ? order.assignment : null }],
  } }));
  await page.goto(`/twins/${dealId}?view=delivery`);
  for (const label of ["可开始验收", "买方到货期限", "验收时长（分钟）", "验收后到可交运（分钟）", "预计运输时长（小时）"]) {
    await expect(page.getByLabel(label, { exact: true })).toHaveValue("");
  }
  await page.getByRole("button", { name: "查看验收详情", exact: true }).click();
  await expect(page.getByRole("button", { name: "编辑验收详情", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "填写交付条件", exact: true }).click();
  await page.getByLabel("可开始验收", { exact: true }).fill("2026-12-03T09:00");
  await page.getByLabel("买方到货期限", { exact: true }).fill("2026-12-06T17:00");
  await page.getByLabel("验收时长（分钟）", { exact: true }).fill("120");
  await page.getByLabel("验收后到可交运（分钟）", { exact: true }).fill("120");
  await page.getByLabel("运输方式", { exact: true }).fill("常规运输");
  await page.getByLabel("截货", { exact: true }).fill("2026-12-03T13:00");
  await page.getByLabel("计划发运", { exact: true }).fill("2026-12-03T15:00");
  await page.getByLabel("预计运输时长（小时）", { exact: true }).fill("47");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => saves).toBe(1);
  expect(inputs).toMatchObject({ freight: [{ label: "常规运输" }] });
  await expect(page.getByLabel("可开始验收", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "验收与交付里程碑", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "编辑验收详情", exact: true })).toBeVisible();
});

test("archived delivery without a plan never offers the initial condition form", async ({ page }) => {
  const { deal, delivery, order } = await scenario(page, "delivery", true);
  const record = { ...delivery.record, inputs: null, disruption: null };
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}`, route => route.fulfill({ json: { ...deal, status: "archived" } }));
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery`, route => route.fulfill({ json: { ...delivery, record } }));
  await page.route("**/api/v1/delivery/schedule", route => route.fulfill({ json: { slots: [], orders: [{ ...order, record, assignment: null }] } }));
  await page.goto(`/twins/${dealId}?view=delivery`);
  await expect(page.getByRole("list", { name: "验收与交付里程碑", exact: true })).toBeVisible();
  await expect(page.getByLabel("可开始验收", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "填写交付条件", exact: true })).toHaveCount(0);
});

test("future delivery milestones cannot be manually completed", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-02T12:00:00+08:00"));
  const { deal, delivery } = await scenario(page, "delivery", true);
  const document = { ...deal.documents[0], id: "accepted-receipt", title: "签收单.pdf", review_state: "accepted" };
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}`, route => route.fulfill({ json: { ...deal, documents: [document] } }));
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery`, route => route.fulfill({ json: {
    ...delivery, record: { ...delivery.record, order: { ...delivery.record.order!, confirmation_document_id: "accepted-confirmation" } },
  } }));
  let writes = 0;
  await page.route("**/delivery/complete", route => { writes += 1; return route.abort(); });
  await page.goto(`/twins/${dealId}?view=delivery`);
  await page.getByRole("button", { name: "查看到货详情", exact: true }).click();
  await chooseReceipt(page, "签收单.pdf");
  await page.getByLabel("交付确认依据", { exact: true }).fill("已核对签收单。");
  await expect(page.getByRole("button", { name: "确认交付完成", exact: true })).toBeDisabled();
  await checkActionHint(page, "确认交付完成", "尚未到达预计到货时间");
  expect(writes).toBe(0);
});

test("stage pencils keep edits scoped and stage changes discard the editor", async ({ page }, testInfo) => {
  const { delivery, order } = await scenario(page, "delivery", true);
  let edited: Schemas["DeliveryPlanEdit"] | undefined;
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery`, route => {
    if (route.request().method() === "PUT") edited = route.request().postDataJSON();
    return route.fulfill({ json: delivery });
  });
  await page.goto(`/twins/${dealId}?view=delivery`);
  const panel = page.getByRole("region", { name: "验收与交付安排", exact: true });
  await expect(panel.getByRole("button", { name: "编辑期限", exact: true })).toHaveCount(0);
  for (const title of ["验收", "发运", "到货"]) {
    await panel.getByRole("button", { name: `查看${title}详情`, exact: true }).dblclick();
    await expect(panel.locator("form")).toHaveCount(0);
  }
  await panel.getByRole("button", { name: "查看发运详情", exact: true }).click();
  const dispatch = panel.getByRole("region", { name: "发运详情", exact: true });
  await dispatch.getByRole("button", { name: "编辑发运详情", exact: true }).click();
  await expect(dispatch.getByLabel("可开始验收", { exact: true })).toHaveCount(0);
  await expect(dispatch.getByLabel("买方到货期限", { exact: true })).toHaveCount(0);
  await dispatch.getByLabel("运输方式", { exact: true }).fill("专车运输");
  await dispatch.getByLabel("预计运输时长（小时）", { exact: true }).fill("24");
  await page.screenshot({ path: testInfo.outputPath("09-scoped-transport-editor.png") });
  await dispatch.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => edited).toMatchObject({ base_revision: 8, inputs: {
    ready_at: order.record.inputs!.ready_at, due_at: order.record.inputs!.due_at,
    test_minutes: 120, release_minutes: 120, freight: [{ label: "专车运输" }],
  } });
  expect(Date.parse(edited!.inputs.freight[0].arrival) - Date.parse(edited!.inputs.freight[0].departure)).toBe(24 * 3600_000);
  await dispatch.getByRole("button", { name: "编辑发运详情", exact: true }).click();
  await panel.getByRole("button", { name: "查看验收详情", exact: true }).click();
  await expect(panel.locator("form")).toHaveCount(0);
  await panel.getByRole("button", { name: "查看发运详情", exact: true }).click();
  await expect(panel.locator("form")).toHaveCount(0);
  await panel.getByRole("button", { name: "查看到货详情", exact: true }).click();
  await panel.getByRole("button", { name: "编辑到货期限", exact: true }).click();
  await expect(panel.getByLabel("买方到货期限", { exact: true })).toBeVisible();
  await expect(panel.getByLabel("运输方式", { exact: true })).toHaveCount(0);
  await panel.getByRole("button", { name: "查看验收详情", exact: true }).click();
  await panel.getByRole("button", { name: "查看到货详情", exact: true }).click();
  await expect(panel.getByLabel("买方到货期限", { exact: true })).toHaveCount(0);
});

test("receipt picker uses real library files and desktop uploads without bypassing review", async ({ page, browserName }, testInfo) => {
  // All endpoints in this journey are local test doubles; no shared database writes.
  await page.route("**/api/v1/**", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "x-data-source": "backend" } });
  });
  const { deal, delivery, order } = await scenario(page, "delivery", true);
  let uploaded = false;
  let uploadCount = 0;
  let fileReads = 0;
  let libraryAttempts = 0;
  const storedId = "stored-receipt";
  const docId = "uploaded-receipt";
  const nativeDeal = () => ({ ...deal, documents: uploaded ? [{
    id: docId, filename: "receipt.pdf", review_state: "pending", reference_id: null, units: null,
    provenance: { source_snapshot_id: docId, source_system: "upload", retrieved_at: at(2, "12:00"), provenance: "provided" },
    size_bytes: 60, created_at: at(2, "12:00"),
  }] : [] });
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}`, route => route.fulfill({ json: nativeDeal(), headers: { "x-data-source": "backend" } }));
  const currentDelivery = { ...delivery, record: { ...delivery.record, order: { ...delivery.record.order!, confirmation_document_id: "buyer-confirmation" } } };
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery`, route => route.fulfill({ json: currentDelivery }));
  await page.route("**/api/v1/delivery/schedule", route => route.fulfill({ json: { slots: [], orders: [{ ...order, record: currentDelivery.record }] } }));
  await page.route(url => url.pathname === "/api/v1/files", route => {
    libraryAttempts += 1;
    if (libraryAttempts === 1) return route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "文件库暂时不可用" } } });
    return route.fulfill({ json: { folders: [], files: [{ id: storedId, filename: "receipt.pdf", folder_id: null, links: [], assessment: null, created_at: at(2, "12:00") }] } });
  });
  const pdf = "%PDF-1.4\n% isolated receipt fixture\n%%EOF";
  await page.route(`**/api/v1/files/${storedId}/download`, route => {
    fileReads += 1;
    return route.fulfill({ contentType: "application/pdf", body: pdf });
  });
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/documents`, route => {
    uploadCount += 1;
    const payload = route.request().postDataBuffer()?.toString();
    expect(payload).toContain('filename="receipt.pdf"');
    if (browserName !== "webkit") expect(payload).toContain(pdf);
    uploaded = true;
    return route.fulfill({ json: { job_id: "receipt-upload", deal: nativeDeal(), result_revision: 9 } });
  });
  await page.route("**/api/v1/jobs/receipt-upload", route => route.fulfill({ json: { id: "receipt-upload", deal_id: dealId, document_id: docId, status: "needs_review" }, headers: { "x-data-source": "backend" } }));
  await page.goto(`/twins/${dealId}?view=delivery`);
  await page.getByRole("button", { name: "查看到货详情", exact: true }).click();
  await page.getByRole("button", { name: "核对并完成交付", exact: true }).click();
  const add = page.getByRole("button", { name: "添加签收文件", exact: true });
  expect((await add.boundingBox())!.width).toBeLessThan(240);
  await add.click();
  const picker = page.getByRole("dialog", { name: "选择签收文件", exact: true });
  await picker.getByRole("button", { name: "从知球文件库选择", exact: true }).click();
  await expect(picker.getByRole("alert")).toContainText("文件库暂时不可用");
  await picker.getByRole("button", { name: "重试", exact: true }).click();
  const pickerBox = (await picker.boundingBox())!;
  expect(Math.abs(pickerBox.x + pickerBox.width / 2 - 1463 / 2)).toBeLessThan(2);
  await page.screenshot({ path: testInfo.outputPath("10a-receipt-file-picker.png") });
  await picker.getByRole("button", { name: "receipt.pdf", exact: true }).click();
  await expect(picker).toBeHidden();
  const arrival = page.getByRole("region", { name: /到货签收/ });
  await expect(arrival.getByText("receipt.pdf", { exact: true })).toBeVisible();
  await expect(arrival.getByRole("button", { name: "采纳文件", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "确认交付完成", exact: true })).toBeDisabled();
  expect(fileReads).toBe(1);
  expect(uploadCount).toBe(1);
  await arrival.getByRole("button", { name: "更换", exact: true }).click();
  const chooserPromise = page.waitForEvent("filechooser");
  await picker.getByRole("button", { name: "从电脑上传", exact: true }).click();
  await (await chooserPromise).setFiles({ name: "receipt.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf) });
  await expect.poll(() => uploadCount).toBe(2);
  await expect(arrival.getByRole("button", { name: "采纳文件", exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("10-receipt-review.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await arrival.getByRole("button", { name: "更换", exact: true }).click();
  const mobileBox = (await picker.boundingBox())!;
  expect(mobileBox.x).toBeGreaterThanOrEqual(0);
  expect(mobileBox.x + mobileBox.width).toBeLessThanOrEqual(390);
  await picker.getByRole("button", { name: "关闭", exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("archived delivery retains facts without exposing stage editing", async ({ page }) => {
  const { deal } = await scenario(page, "delivery", true);
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}`, route => route.fulfill({ json: { ...deal, status: "archived" } }));
  await page.goto(`/twins/${dealId}?view=delivery`);
  const panel = page.getByRole("region", { name: "验收与交付安排", exact: true });
  await panel.getByRole("button", { name: "查看发运详情", exact: true }).click();
  await expect(panel.getByRole("region", { name: "发运详情", exact: true })).toContainText("常规运输");
  await expect(panel.getByRole("button", { name: "编辑发运详情", exact: true })).toHaveCount(0);
  await panel.getByRole("button", { name: "查看到货详情", exact: true }).click();
  await expect(panel.getByRole("button", { name: "编辑到货期限", exact: true })).toHaveCount(0);
  await expect(panel.locator("form")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "核对并完成交付", exact: true })).toBeDisabled();
});

test("identity PDF upload keeps the required review fields and submits the recorded decision", async ({ page }) => {
  const { delivery } = await scenario(page, "quotation");
  let decision: Record<string, unknown> | null = null;
  let current = delivery;
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery`, route => route.fulfill({ json: current }));
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery/trade/counterparty_identity/evidence`, route => {
    expect(route.request().method()).toBe("POST");
    current = { ...delivery, revision: 9, trade_reviews: [{ key: "counterparty_identity", status: "unresolved", document_id: "buyer-register", filename: "buyer-register.pdf" }] };
    return route.fulfill({ json: current });
  });
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery/trade/counterparty_identity/decision`, route => {
    decision = route.request().postDataJSON();
    current = { ...current, revision: 10, trade_reviews: [{ ...current.trade_reviews![0], status: "met" }] };
    return route.fulfill({ json: current });
  });
  await page.goto(`/twins/${dealId}?view=delivery`);
  await page.getByRole("button", { name: "查看核验详情", exact: true }).click();
  await page.getByRole("region", { name: "报价核验任务", exact: true }).getByRole("button", { name: /买方身份资料/ }).click();
  const detail = page.getByRole("region", { name: "核验详情", exact: true });
  await detail.getByLabel("上传买方身份资料 PDF", { exact: true }).setInputFiles({ name: "buyer-register.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% local review fixture\n%%EOF") });
  await expect(detail.getByRole("button", { name: "buyer-register.pdf", exact: true })).toBeVisible();
  const accept = detail.getByRole("button", { name: "复核通过", exact: true });
  await expect(accept).toBeDisabled();
  await detail.getByLabel("资料中的登记编号或 LEI", { exact: true }).fill("HRB-1234");
  await detail.getByLabel("核对依据与结论", { exact: true }).fill("核对了登记机关、法定名称和注册地。");
  await expect(accept).toBeEnabled();
  await accept.click();
  await expect.poll(() => decision).toMatchObject({ base_revision: 9, document_id: "buyer-register", decision: "accept", registration_number: "HRB-1234", reason: "核对了登记机关、法定名称和注册地。" });
  await expect(detail.getByText("已核对", { exact: true })).toHaveCount(1);
  await expect(accept).toHaveCount(0);
});
