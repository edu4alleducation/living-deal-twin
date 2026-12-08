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

function nativeDeal(deal: DealDetail) {
  return { ...deal, manufacturer: { ...deal.manufacturer, legal_name: deal.manufacturer.legal_name },
    documents: deal.documents.map(document => ({ id:document.id, filename:document.title,
      review_state:document.review_state,reference_id:document.reference_id,units:document.units,
      provenance:document.latest_version.provenance,size_bytes:document.latest_version.size_bytes,created_at:document.updated_at })) };
}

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
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}`, route => route.fulfill({ json: nativeDeal(deal) }));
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
  await page.setViewportSize({ width: 1463, height: 931 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Exercise the real API-facing controls using isolated, deterministic browser fixtures.
  await page.route("**/api/v1/**", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "x-data-source": "backend" } });
  });
});


test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "wait" });
});

function actual(outcome: Schemas["ActualMilestone"]["outcome"], time = "12:00"): Schemas["ActualMilestone"] {
  return { actual_at: at(3, time), outcome, receipt: receipt(3, time, "人工确认"), receipt_confirmed: outcome === "received" };
}
async function readyForArrival(page: Page) {
  const data = await scenario(page, "delivery", true);
  data.delivery.record.actual = { inspection: actual("passed", "10:00"), dispatch: actual("dispatched", "11:00") };
  return data;
}
async function openArrival(page: Page) {
  await page.getByRole("tab", { name: /^到货，/ }).click();
  await page.getByRole("button", { name: "记录到货结果", exact: true }).click();
  return page.getByRole("dialog", { name: "记录到货结果", exact: true });
}

test("verification keeps product fields aligned and future stages locked", async ({ page }) => {
  await scenario(page, "quotation");
  await page.goto(`/twins/${dealId}?view=requirements`);
  const nav = page.getByRole("navigation", { name: "商机阶段" });
  await expect(nav.getByRole("button")).toHaveCount(4);
  await expect(nav.getByRole("button", { name: "我方报价", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: /确认核验，进入报价|核验已确认 · 查看报价/ })).toHaveCount(0);
  const row = page.getByRole("button", { name: /我方可提供：.*买方要求：.*250 gpm/ });
  await row.click();
  await expect(page.getByText("100 psi net pressure", { exact: true })).toBeVisible();
  await expect(page.getByText("现有报告实测 258 gpm，满足流量要求。", { exact: true })).toBeVisible();
  await expect(page.getByText("我方可提供", { exact: true })).toHaveCount(1);
  await expect(page.getByText("要求历史", { exact: true })).toBeVisible();
});

test("risk and compliance use inline rows and pending pills without duplicate group headings", async ({ page }) => {
  await scenario(page, "quotation");
  await page.goto(`/twins/${dealId}?panel=risks`);
  const risks = page.getByLabel("风险核验记录", { exact: true });
  await expect(risks.getByText("待处理", { exact: true }).first()).toBeVisible();
  await expect(risks.getByRole("heading", { name: "需关注", exact: true })).toHaveCount(0);
  await risks.getByRole("button", { name: /买方企业/ }).first().click();
  await expect(risks.getByText("潜在匹配待复核，需确认是否为同一主体。", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "核验详情" })).toHaveCount(0);
  await page.getByRole("button", { name: "查看合规", exact: true }).click();
  await expect(page.getByLabel("合规核验记录", { exact: true })).toBeVisible();
});

test("evidence opens inline with Chinese first and the same original citation", async ({ page }) => {
  const { deal } = await scenario(page, "quotation");
  const id = deal.requirements[0].clause_evidence_id!;
  deal.evidence_sources = undefined;
  const response = await page.request.get(`/api/v1/deals/${dealId}/evidence/${id}`);
  const evidence = { ...await response.json(), id, quote: "Original sourced passage.", translation_zh: "有来源的中文摘录。", language: "en" };
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/evidence/${id}`, route => route.fulfill({ json: evidence }));
  await page.route("**/api/v1/source-translations", route => route.fulfill({ json: { translation_zh: "有来源的中文摘录。" } }));
  await page.goto(`/twins/${dealId}?panel=evidence`);
  const list = page.getByLabel("证据来源记录", { exact: true });
  await list.getByRole("button", { name: /^买方要求记录/ }).click();
  await expect(list.locator("blockquote").first()).toContainText("有来源的中文摘录。");
  await list.getByRole("button", { name: "查看原文", exact: true }).first().click();
  await expect(list.locator("blockquote").first()).toContainText("Original sourced passage.");
});

test("identity deep links keep upload and required review fields inline", async ({ page }) => {
  const { delivery } = await scenario(page, "quotation");
  let current = delivery;
  let decision: Record<string, unknown> | null = null;
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery`, route => route.fulfill({ json: current }));
  await page.route(`**/delivery/trade/counterparty_identity/evidence`, route => {
    current = { ...current, revision: 9, trade_reviews: [{ key: "counterparty_identity", status: "unresolved", document_id: "buyer-register", filename: "buyer-register.pdf" }] };
    return route.fulfill({ json: current });
  });
  await page.route(`**/delivery/trade/counterparty_identity/decision`, route => {
    decision = route.request().postDataJSON();
    current = { ...current, revision: 10, trade_reviews: [{ ...current.trade_reviews![0], status: "met" }] };
    return route.fulfill({ json: current });
  });
  await page.goto(`/twins/${dealId}?finding=identity`);
  await page.getByLabel("上传买方身份资料 PDF", { exact: true }).setInputFiles({ name: "buyer-register.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF") });
  const accept = page.getByRole("button", { name: "复核通过", exact: true });
  await expect(accept).toBeDisabled();
  await page.getByLabel("资料中的登记编号或 LEI", { exact: true }).fill("HRB-1234");
  await page.getByLabel("核对依据与结论", { exact: true }).fill("登记编号与名称一致。");
  await accept.click();
  await expect.poll(() => decision).toMatchObject({ base_revision: 9, document_id: "buyer-register", registration_number: "HRB-1234", decision: "accept" });
});

test("delivery timeline keeps three compact milestones and a disabled completion handover", async ({ page }) => {
  await scenario(page, "delivery", true);
  await page.goto(`/twins/${dealId}?view=delivery`);
  await expect(page.getByRole("tab")).toHaveCount(3);
  await expect(page.getByRole("group", { name: "交付批次", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "完成交付", exact: true })).toBeDisabled();
  const current = page.getByRole("tab", { name: /^验收，/ });
  await expect(current).toHaveAttribute("data-state", "current");
  await expect(current.locator("span").first()).not.toHaveCSS("box-shadow", "none");
  await expect(page.getByText("进行中", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "当天安排", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "当天验收安排", exact: true })).toBeVisible();
});

test("an inspection exception retains the existing recovery controls", async ({ page }) => {
  await scenario(page, "delivery");
  await page.goto(`/twins/${dealId}?view=delivery`);
  await page.getByRole("button", { name: "处理验收安排", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "验收排程", exact: true }).locator("#shared-bench-calendar")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "验收排程", exact: true })).toBeHidden();
});

test("stage edits preserve the selected freight option and keep other options", async ({ page }) => {
  const { delivery, order } = await scenario(page, "delivery", true);
  delivery.record.inputs!.freight.push({ ...freight, label: "备用运输", cost: 200, departure: at(3, "16:00"), arrival: at(5, "15:00") });
  let previewBody: Schemas["DeliveryPlanEdit"] | null = null;
  await page.route(`**/delivery/preview`, route => { previewBody = route.request().postDataJSON(); return route.fulfill({ json: { slots: [original], orders: [order] } }); });
  await page.goto(`/twins/${dealId}?view=delivery`);
  await page.getByRole("tab", { name: /^发运，/ }).click();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  const modal = page.getByRole("dialog", { name: /编辑发运安排/ });
  await modal.getByLabel("固定发运", { exact: true }).fill("2026-12-03T17:00");
  await modal.getByRole("button", { name: "预览修订安排", exact: true }).click();
  await expect.poll(() => previewBody).toMatchObject({ inputs: { freight: [{ label: "常规运输", departure: "2026-12-03T09:00:00.000Z" }, { label: "备用运输", departure: at(3, "16:00") }] } });
  await expect(modal).not.toContainText("实际时间");
});

test("new orders explain a scheduling conflict before the arrangement is confirmed", async ({ page }) => {
  const { delivery, order } = await scenario(page, "delivery", true);
  delivery.record.inputs = null; delivery.record.disruption = null; order.assignment = null;
  let writes = 0;
  let previews = 0;
  let onlyOne = true;
  let savedStart: string | undefined;
  const alternate = { label: "共享验收台", start: at(3, "11:30"), end: at(3, "13:30") };
  const assignment = {
    slot: alternate, test_end: alternate.end, freight: { ...freight, cutoff: at(3, "14:00") },
    mode: "onsite" as const, lateness_seconds: 0,
  };
  await page.route("**/delivery/preview", route => {
    previews += 1;
    const body = route.request().postDataJSON() as Schemas["DeliveryPlanEdit"];
    const day = body.inspection_day ?? "2026-12-03";
    const selected = body.inspection_start ? {
      ...assignment,
      slot: { ...alternate, start: body.inspection_start, end: at(3, "14:00") },
      test_end: at(3, "14:00"),
    } : assignment;
    return route.fulfill({ json: {
      slots: [original],
      orders: [{ ...order, assignment: selected }],
      working_hours: { gap_minutes: 30 },
      initial_inspection_conflict: {
        requested: original, occupied: onlyOne ? original : { ...original, end: at(3, "10:30") }, occupied_by: "Le Havre",
      },
      inspection_day: day,
      inspection_days: [
        { day: "2026-12-02", unavailable_reason: "not_ready", ranges: day === "2026-12-02"
          ? [{ first: at(2, "00:00"), last: at(2, "23:59"), reasons: ["not_ready"] }] : [] },
        { day: "2026-12-03", ranges: [
          { first: at(3, "09:00"), last: at(3, "10:59"), reasons: ["occupied"] },
          { first: at(3, "11:00"), last: at(3, "11:29"), reasons: ["bench_gap"] },
          { first: at(3, "11:30"), last: at(3, onlyOne ? "11:30" : "12:00") },
          { first: at(3, "12:01"), last: at(3, "13:59"), reasons: ["buyer_window", "freight_cutoff"] },
        ] },
        { day: "2026-12-04", unavailable_reason: "buyer_window", ranges: [] },
      ],
    } });
  });
  await page.route(url => url.pathname === `/api/v1/deals/${dealId}/delivery`, route => {
    if (route.request().method() === "PUT") {
      writes += 1;
      const body = route.request().postDataJSON();
      savedStart = body.inspection_start;
      delivery.record.inputs = body.inputs;
      delivery.revision += 1;
      order.assignment = assignment;
    }
    return route.fulfill({ json: delivery });
  });
  await page.goto(`/twins/${dealId}?view=delivery`);
  const timeline = page.getByRole("group", { name: "交付里程碑" });
  await expect(timeline).toContainText(/验收.*发运.*到货/);
  for (const [label,value] of [["买方到货期限","2026-12-06T17:00"],["预计运输时长","48"],["我方最早可验收","2026-12-03T09:00"],["验收时长","120"],["买方可验收开始","2026-12-03T09:00"],["买方可验收结束","2026-12-03T14:00"]]) await page.getByLabel(label).fill(value);
  await page.getByRole("button", { name: "预览安排", exact: true }).click();
  const proposal = page.getByRole("region", { name: "安排预览" });
  await expect(proposal).toContainText("间隔 30 分钟");
  const calendar = proposal.getByRole("region", { name: "验收日历" });
  const conflict = calendar.getByRole("group", { name: "原拟验收冲突" });
  await expect(conflict).toContainText(/原拟验收时段.*09:00–11:00.*验收台已订给 Le Havre/);
  await expect(calendar).toContainText("验收台间隔不足");
  await expect(calendar).toContainText("无法赶上截货");
  await expect(calendar.getByRole("button", { name: /12\/04.*超出买方可验收时段/ })).toBeVisible();
  await expect(calendar.getByRole("button", { name: /12\/03.*有可选时段/ })).toHaveAttribute("aria-pressed", "true");
  await expect(calendar.getByRole("combobox")).toHaveCount(0);
  await expect(calendar.getByRole("group", { name: "验收时段" })).toContainText(/建议验收时段.*11:30–13:30/);
  await expect(calendar).not.toContainText("当前选择");
  await expect.poll(() => calendar.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await expect(timeline).toContainText("11:30");
  await expect(page.getByRole("button", { name: "确认安排", exact: true })).toBeEnabled();
  expect(previews).toBe(1);
  await calendar.getByRole("button", { name: /12\/02.*备货未就绪/ }).click();
  await expect(calendar.getByRole("group", { name: "验收时段" })).toContainText("00:00–23:30");
  await expect(conflict).toContainText("12/03 09:00–11:00");
  onlyOne = false;
  await calendar.getByRole("button", { name: /12\/03.*有可选时段/ }).click();
  await expect(conflict).toContainText(/09:00–11:00.*Le Havre（09:00–10:30）/);
  const times = calendar.getByRole("combobox", { name: "建议验收时段" });
  await expect(times.locator("option")).toHaveText(["11:30–13:30", "12:00–14:00"]);
  await times.selectOption({ label: "12:00–14:00" });
  await expect(timeline).toContainText("12:00");
  expect(writes).toBe(0);
  await page.getByRole("button", { name: "确认安排", exact: true }).click();
  await expect.poll(() => writes).toBe(1);
  expect(savedStart).toBe(new Date(at(3, "12:00")).toISOString());
});

test("failed attempts stay in history and receipt confirmation gates optional-document completion", async ({ page }) => {
  const { deal, delivery } = await scenario(page, "delivery", true);
  delivery.record.actual = {}; delivery.record.actual_history = {};
  const submissions: Schemas["ActualDeliveryUpdate"][] = [];
  await page.route(`**/delivery/actual`, route => {
    const body = route.request().postDataJSON() as Schemas["ActualDeliveryUpdate"];
    submissions.push(body);
    const entry = { ...actual(body.outcome), actual_at: body.actual_at, receipt_confirmed: body.receipt_confirmed };
    delivery.record.actual![body.stage] = entry;
    (delivery.record.actual_history![body.stage] ??= []).push(entry);
    delivery.revision += 1;
    return route.fulfill({ json: delivery });
  });
  await page.route(`**/delivery/complete`, route => {
    expect(route.request().postDataJSON().document_id).toBeUndefined();
    delivery.phase = "completed"; delivery.record.completion = receipt(3,"13:00","完成交付"); deal.delivery_completed = true;
    return route.fulfill({ json: delivery });
  });
  await page.goto(`/twins/${dealId}?view=delivery`);
  async function record(stage:string,outcome:string) {
    await page.getByRole("tab", { name: new RegExp(`^${stage}，`) }).click();
    await page.getByRole("button", { name: `记录${stage}结果`, exact:true }).click();
    const modal=page.getByRole("dialog",{name:`记录${stage}结果`,exact:true});
    await modal.getByLabel("实际时间",{exact:true}).fill("2026-12-03T12:00");
    await modal.getByLabel(`${stage}结果`,{exact:true}).selectOption(outcome);
    if(stage==="到货"&&outcome==="received") { const count=submissions.length; await modal.getByRole("button",{name:"保存到货结果",exact:true}).click(); expect(submissions.length).toBe(count); await expect(modal.getByRole("alert")).toBeVisible(); await modal.getByRole("checkbox").check(); }
    await modal.getByRole("button",{name:`保存${stage}结果`,exact:true}).click();
    await expect(modal).toBeHidden();
  }
  await record("验收","failed"); await record("验收","passed");
  await record("发运","failed"); await record("发运","dispatched");
  await record("到货","issue"); await record("到货","received");
  await page.getByRole("button",{name:"交付记录",exact:true}).click();
  const history=page.getByRole("dialog",{name:"交付记录",exact:true});
  await expect(history.locator("li")).toHaveCount(6); await expect(history).not.toContainText("第 1 次");
  await history.getByRole("button",{name:"关闭",exact:true}).click();
  await page.getByRole("button",{name:"完成交付",exact:true}).click();
  await expect(page.getByRole("button",{name:"交付已完成",exact:true})).toBeVisible();
});

test("actual-time validation errors stay in the milestone form", async ({ page }) => {
  await scenario(page,"delivery",true);
  await page.route(`**/delivery/actual`,route=>route.fulfill({status:422,json:{error:{code:"invalid_delivery_actual_time",message:"实际时间不能晚于当前时间。",details:{}}}}));
  await page.goto(`/twins/${dealId}?view=delivery`); await page.getByRole("button",{name:"记录验收结果",exact:true}).click();
  const modal=page.getByRole("dialog",{name:"记录验收结果",exact:true});
  await modal.getByLabel("实际时间",{exact:true}).fill("2099-12-03T12:00");
  await modal.getByRole("button",{name:"保存验收结果",exact:true}).click();
  await expect(modal.getByRole("alert")).toContainText("实际时间不能晚于当前时间。");
});

test("receipt uploads accept real workspace files and desktop files", async ({ page }) => {
  const {delivery}=await readyForArrival(page); let uploads=0; let downloads=0;
  await page.route(url=>url.pathname==="/api/v1/files",route=>route.fulfill({json:{folders:[],files:[{id:"stored",filename:"receipt.pdf",folder_id:null,links:[],assessment:null,created_at:at(3,"12:00")} ]}}));
  await page.route("**/api/v1/files/stored/download",route=>{downloads+=1;return route.fulfill({contentType:"application/pdf",body:"%PDF-1.4\n%%EOF"});});
  await page.route(`**/deals/${dealId}/documents`,route=>{uploads+=1;expect(route.request().postDataBuffer()?.toString()).toContain('filename="receipt.pdf"');return route.fulfill({json:{job_id:"upload-receipt",result_revision:9}});});
  await page.route("**/api/v1/jobs/upload-receipt",route=>route.fulfill({headers:{"x-data-source":"backend"},json:{id:"upload-receipt",deal_id:dealId,document_id:"receipt-doc",status:"needs_review",kind:"evidence_upload",attempts:1,created_at:at(3,"12:00"),updated_at:at(3,"12:00")}}));
  await page.goto(`/twins/${dealId}?view=delivery`); const modal=await openArrival(page);
  await modal.getByRole("button",{name:"从工作区选择",exact:true}).click();
  await page.getByRole("option",{name:/^receipt.pdf/}).click();
  await expect.poll(()=>uploads).toBe(1); expect(downloads).toBe(1);
  await modal.locator('input[type="file"]').setInputFiles({name:"receipt.pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF-1.4\n%%EOF")});
  await expect.poll(()=>uploads).toBe(2);
  await expect(modal.getByRole("checkbox")).not.toBeChecked();
  expect(delivery.record.actual?.arrival).toBeUndefined();
});

test("archived orders retain facts and expose restore without editable stages", async ({ page }) => {
  const {deal,delivery,order}=await readyForArrival(page);
  deal.status="archived";deal.delivery_completed=true;delivery.phase="completed";
  delivery.record.actual!.arrival=actual("received");delivery.record.last_assignment=order.assignment;order.assignment=null;
  await page.goto(`/twins/${dealId}?view=delivery`);
  await expect(page.getByRole("button",{name:"恢复商机",exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"编辑",exact:true})).toBeDisabled();
  await expect(page.getByRole("heading",{name:"交付条件",exact:true})).toHaveCount(0);
  await expect(page.getByRole("tab",{name:/^到货，/})).toContainText("12/3 12:00");
});

test("activity history remains accessible from the compact header", async ({ page }) => {
  await scenario(page,"delivery",true);await page.goto(`/twins/${dealId}?view=delivery`);
  await page.getByRole("button",{name:"活动记录",exact:true}).click();
  await expect(page.getByText("买方确认订单",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"活动记录",exact:true}).click();
  await expect(page.getByRole("heading",{name:"交付进度",exact:true})).toBeVisible();
});


test("split-only batch controls remain available before either batch has a plan", async ({page}) => {
  const {delivery,order}=await scenario(page,"delivery",true);
  delivery.record.inputs=null;delivery.record.disruption=null;
  delivery.record.releases=[{number:1,items:{"HL-F160":1}},{number:2,items:{"HL-F160":1}}];
  await page.route("**/api/v1/delivery/schedule",route=>route.fulfill({json:{slots:[],orders:delivery.record.releases!.map(release=>({...order,release_number:release.number,release_items:release.items,record:{...order.record,inputs:null},assignment:null}))}}));
  await page.goto(`/twins/${dealId}?view=delivery`);
  const batches=page.getByRole("group",{name:"交付批次",exact:true});
  await expect(batches.getByRole("button")).toHaveCount(2);
  await page.getByLabel("买方到货期限").fill("2026-12-06T17:00");
  await batches.getByRole("button",{name:/第 2 批/}).click();
  await expect(page.getByLabel("买方到货期限")).toHaveValue("");
  await batches.getByRole("button",{name:/第 1 批/}).click();
  await expect(page.getByLabel("买方到货期限")).toHaveValue("2026-12-06T17:00");
});

test("quote language dropdown stays aligned inside the zoomed deal workspace", async ({ page }) => {
  const { delivery } = await scenario(page, "delivery", true);
  const terms = {
    market: "FR", currency: "EUR", lines: [{ sku: "HL-F160D", quantity: 1, unit_price: "14800", description: "" }],
    languages: ["fr", "en"], delivery_term: "CPT", delivery_place: "Le Havre",
    deposit_percent: 30, balance_due: "shipment_documents", notes: {}, validity_days: 14,
  } satisfies Schemas["SalesTerms-Output"];
  delivery.record.sales_offers = [{
    number: 1, reference: "HPS-Q-LP-26-063", issued_at: at(1, "09:00"), valid_to: null, terms,
    documents: { fr: "quote-fr", en: "quote-en" },
  }];
  await page.route("**/seller-quote/preview-layout/**", route => route.fulfill({ json: {
    pdf: "/quote.pdf", pages: [{ src: "/artwork/navbar-dog-front-144.webp", width: 144, height: 144 }],
  } }));
  await page.goto(`/twins/${dealId}?view=quote`);
  const language = page.getByRole("combobox", { name: "预览语言" });
  const menu = page.getByRole("listbox", { name: "预览语言" });
  await language.click();
  await expect(menu).toBeVisible();
  const anchor = await language.boundingBox();
  const popup = await menu.boundingBox();
  expect(anchor && popup).toBeTruthy();
  expect(Math.abs(popup!.x - anchor!.x)).toBeLessThan(2);
  expect(Math.abs(popup!.y - (anchor!.y + anchor!.height + 6))).toBeLessThan(2);
  expect(popup!.x + popup!.width).toBeLessThan(page.viewportSize()!.width);
  await menu.getByRole("option", { name: "English" }).click();
  await expect(page.getByRole("link", { name: "下载 PDF" })).toHaveAttribute("href", /quote-en/);
  await page.setViewportSize({ width: 800, height: 900 });
  const quote = page.getByRole("complementary", { name: "报价预览" });
  await expect(quote.locator("..")).toHaveCSS("overflow-x", "auto");
  const panel = (await quote.boundingBox())!;
  const scroller = (await quote.locator("..").boundingBox())!;
  expect(panel.x - scroller.x).toBeGreaterThanOrEqual(5);
  expect(scroller.x + scroller.width - (panel.x + panel.width)).toBeGreaterThanOrEqual(5);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

for (const remedy of ["complete", "remove"] as const) {
  test(`quote preview blocks incomplete freight before rendering, then works after we ${remedy} it`, async ({ page }) => {
    const { delivery } = await scenario(page, "quotation");
    delivery.record.quotation_verified = receipt(1, "09:00", "已确认核验结果");
    delivery.blockers = [];
    delivery.screening_hold = false;
    const terms: Schemas["SalesTerms-Output"] = {
      market: "DE", currency: "EUR", lines: [{ sku: "HL-F160", quantity: 2, unit_price: "8200", description: "" }],
      languages: ["de"], notes: {}, validity_days: 14, delivery_term: "DAP", delivery_place: "Meschede, Germany",
      deposit_percent: 30, balance_due: "factory_inspection", freight: { charge: "10" },
    };
    const offer: Schemas["SalesOffer"] = {
      base_revision: 8, reference: "HPS-Q-PCE", buyer: "PCE Deutschland GmbH", seller: "Hualan Pump Systems Ltd.",
      next_number: 1, defaults: terms, offers: [], supported_languages: ["de"],
      catalogue: {}, default_languages_by_market: {},
      draft: { terms, catalogue_revision: "current" },
    };
    let previewRequests = 0;
    let saveRequests = 0;
    await page.addInitScript(id => window.sessionStorage.setItem(`seller-quote-preview:${id}`, "8:de"), dealId);
    await page.route(`**/deals/${dealId}/seller-quote`, route => {
      if (route.request().method() !== "PUT") return route.fulfill({ json: offer });
      saveRequests++;
      offer.draft = { terms: route.request().postDataJSON().terms, catalogue_revision: "current" };
      offer.base_revision++;
      delivery.revision = offer.base_revision;
      return route.fulfill({ json: offer });
    });
    await page.route("**/seller-quote/preview-layout/de", route => {
      previewRequests++;
      return route.fulfill({ json: {
        pdf: "/quote.pdf", pages: [{ src: "/artwork/navbar-dog-front-144.webp", width: 144, height: 144 }],
      } });
    });
    await page.goto(`/twins/${dealId}?view=quote`);
    const panel = page.getByRole("complementary", { name: "报价预览" });
    const generate = page.getByRole("button", { name: "生成预览", exact: true });
    await generate.click();
    await expect(panel.getByRole("alert")).toContainText("请选定承运报价并填写运费，或移除报价运费后再生成。");
    await expect(panel.getByRole("link", { name: "下载 PDF" })).toHaveCount(0);
    expect(previewRequests).toBe(0);
    expect(saveRequests).toBe(0);

    if (remedy === "remove") {
      await page.getByRole("button", { name: "移除报价运费" }).click();
      await page.reload();
      await expect(page.getByRole("button", { name: "添加报价运费", exact: true })).toBeVisible();
      await expect(page.getByLabel("向买方收取的运费（EUR）")).toHaveCount(0);
      expect(saveRequests).toBe(0);
    } else {
      await page.getByRole("button", { name: "添加承运报价" }).click();
      await page.getByLabel("承运方／服务").fill("Example Air");
      await page.getByLabel("运费成本（EUR）").fill("8");
      await page.getByLabel("预计运输天数").fill("3");
      await page.getByLabel("承运报价有效至").fill("2099-01-01");
      await page.getByRole("button", { name: "选择此方案" }).click();
      const carrier = page.locator("summary").filter({ hasText: "Example Air" });
      await expect(carrier).toContainText("已选");
      await expect(carrier).toContainText("成本 EUR 8.00");
      await expect(page.getByLabel("承运方／服务")).toBeHidden();
      await expect(page.getByRole("button", { name: "移除此方案" })).toBeHidden();
      await expect(carrier).not.toContainText("成本最低");
      await carrier.click();
      await expect(page.getByLabel("承运方／服务")).toHaveValue("Example Air");
      await expect(page.getByRole("button", { name: "移除此方案" })).toBeVisible();
      await carrier.click();
      await page.getByLabel("向买方收取的运费（EUR）").fill("12");
      offer.base_revision++;
      delivery.revision = offer.base_revision;
      await page.reload();
      await expect(page.getByLabel("向买方收取的运费（EUR）")).toHaveValue("12");
      await expect(carrier).toContainText("已选");
      await expect(carrier).toContainText("成本 EUR 8.00");
      expect(saveRequests).toBe(0);
      expect(previewRequests).toBe(0);
    }
    await generate.click();
    await expect(panel.getByRole("img", { name: "报价第 1 页" })).toBeVisible();
    await expect(panel.getByRole("link", { name: "下载 PDF" })).toBeVisible();
    await expect(panel.getByRole("alert")).toHaveCount(0);
    expect(saveRequests).toBe(1);
    expect(previewRequests).toBe(1);
    expect(offer.draft?.terms.freight ?? null).toEqual(remedy === "remove" ? null : expect.objectContaining({ selected: 0, charge: "12" }));
  });
}

test("accepted buyer confirmation previews the signed quote and falls back to the purchase confirmation", async ({ page }) => {
  const { deal, delivery } = await scenario(page, "delivery");
  const source = deal.documents[0];
  const purchase = { ...source, id: "purchase-confirmation", title: "purchase-confirmation.pdf" };
  const signed = { ...source, id: "buyer-signed-quote", title: "buyer-signed-quote.pdf" };
  deal.documents = [purchase, signed];
  delivery.record.order = {
    ...receipt(2, "09:10", "买方确认订单。"),
    confirmation_document_id: purchase.id,
    signed_quotation_document_id: signed.id,
    accepted_on: "2026-12-02",
  };
  const filePath = (id: string) => `/api/v1/deals/${dealId}/documents/${id}/file`;
  await page.goto(`/?deal=${dealId}`);
  const buyerTab = page.getByRole("button", { name: "买方确认", exact: true });
  await buyerTab.click();
  await expect(page.getByRole("link", { name: signed.title })).toHaveAttribute("href", filePath(signed.id));
  await expect(page.getByRole("link", { name: "下载 PDF" })).toHaveAttribute("href", filePath(signed.id));

  delivery.record.order.signed_quotation_document_id = null;
  await page.reload();
  await buyerTab.click();
  await expect(page.getByRole("link", { name: purchase.title })).toHaveAttribute("href", filePath(purchase.id));
  await expect(page.getByRole("link", { name: "下载 PDF" })).toHaveAttribute("href", filePath(purchase.id));
});

test("buyer confirmation stays uploading until it can autofill the signed date", async ({ page }) => {
  const { deal, delivery } = await scenario(page, "quotation");
  delivery.phase = "awaiting_buyer";
  delivery.blockers = [];
  delivery.screening_hold = false;
  delivery.record.quote = receipt(1, "09:00", "已批准报价");
  const documentId = "10000000-0000-4000-8000-000000000010";
  await page.route(`**/deals/${dealId}/documents`, route => route.fulfill({
    headers: { "x-data-source": "backend" },
    json: { job_id: "upload-buyer-confirmation", deal: nativeDeal(deal) },
  }));
  await page.route("**/api/v1/jobs/upload-buyer-confirmation", route => route.fulfill({
    headers: { "x-data-source": "backend" },
    json: { id: "upload-buyer-confirmation", deal_id: dealId, document_id: documentId, status: "needs_review",
      kind: "evidence_upload", attempts: 1, created_at: at(3, "12:00"), updated_at: at(3, "12:00") },
  }));
  let finishReading = () => {};
  const reading = new Promise<void>(resolve => { finishReading = resolve; });
  await page.route(`**/documents/${documentId}/buyer-acceptance-date`, async route => {
    await reading;
    await route.fulfill({ json: { accepted_on: "2026-12-03" } });
  });
  await page.goto(`/twins/${dealId}?view=buyer`);
  const confirm = page.getByRole("button", { name: "确认接受，进入交付" });
  await expect(confirm).toBeDisabled();
  await expect(page.getByRole("checkbox", { name: /已收到买方/ })).toHaveCount(0);
  const dateRequest = page.waitForRequest(req => req.url().endsWith("/buyer-acceptance-date"));
  await page.getByLabel("上传接受确认文件", { exact: true }).setInputFiles({
    name: "10-Buyer-order-acceptance.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF"),
  });
  await dateRequest;
  try {
    await expect(page.getByRole("button", { name: "上传中…" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "从工作区选择" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "确认接受，进入交付" })).toBeDisabled();
  } finally {
    finishReading();
  }
  const dateField = page.getByLabel("买方确认日期");
  await expect(dateField).toHaveValue("2026-12-03");
  await expect(dateField).toBeEditable();
  await expect(confirm).toBeEnabled();
  await expect(page.getByRole("button", { name: "上传本地文件" })).toBeEnabled();
  await expect(page.getByText("已上传 · 待复核")).toBeVisible();
});

for (const freightCharge of [null, "1850", "0"] as const) {
  test(`buyer confirmation shows the issued net total with freight ${freightCharge ?? "omitted"}`, async ({ page }) => {
    const { delivery } = await scenario(page, "quotation");
    delivery.phase = "awaiting_buyer";
    delivery.blockers = [];
    delivery.screening_hold = false;
    delivery.record.quote = receipt(1, "09:00", "已批准报价");
    const terms = {
      market: "DE", currency: "EUR", lines: [{ sku: "HL-F160", quantity: 2, unit_price: "8200", description: "" }],
      languages: ["de"], delivery_term: "DAP", delivery_place: "Meschede",
      deposit_percent: 30, balance_due: "factory_inspection", validity_days: 14,
      freight: freightCharge === null ? null : { charge: freightCharge, selected: 0,
        options: [{ carrier: "Example Air", cost: "1600", transit_days: 5, valid_to: "2099-01-01" }] },
    } satisfies Schemas["SalesTerms-Output"];
    delivery.record.sales_offers = [{
      number: 3, reference: "Q-PCE-R03", issued_at: at(1, "09:00"), valid_to: null, terms,
      documents: { de: "quote-de" },
    }];
    await page.goto(`/twins/${dealId}?view=buyer`);
    const table = page.getByRole("table", { name: "报价明细" });
    const subtotal = table.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "货品小计", exact: true }) });
    const freight = table.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "运费", exact: true }) });
    if (freightCharge === null) {
      await expect(subtotal).toHaveCount(0);
      await expect(freight).toHaveCount(0);
    } else {
      await expect(subtotal).toContainText("EUR 16,400.00");
      await expect(freight).toContainText(freightCharge === "1850" ? "EUR 1,850.00" : "EUR 0.00");
    }
    await expect(table.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "未税合计" }) }))
      .toContainText(freightCharge === "1850" ? "EUR 18,250.00" : "EUR 16,400.00");
    await expect(table).not.toContainText("EUR 1,600.00");
  });
}

test("reuploading selects the existing acceptance PDF and refreshes the date for the selected file", async ({ page }) => {
  const { delivery } = await scenario(page, "quotation");
  delivery.phase = "awaiting_buyer";
  delivery.blockers = [];
  delivery.screening_hold = false;
  delivery.record.quote = receipt(1, "09:00", "已批准报价");
  const original = "10000000-0000-4000-8000-000000000010";
  const replacement = "10000000-0000-4000-8000-000000000011";
  await page.route(`**/deals/${dealId}/documents`, route => {
    const revised = route.request().postDataBuffer()?.includes('filename="revised.pdf"');
    return route.fulfill({
      status: 409,
      headers: { "x-data-source": "backend" },
      json: { error: { code: "duplicate_document", message: "This PDF is already attached to the case",
        details: { document_id: revised ? replacement : original, review_state: revised ? "accepted" : "pending" } } },
    });
  });
  await page.route("**/documents/*/buyer-acceptance-date", route => route.fulfill({
    json: { accepted_on: route.request().url().includes(replacement) ? "2026-12-05" : "2026-12-03" },
  }));
  await page.goto(`/twins/${dealId}?view=buyer`);
  const filePicker = page.getByLabel("上传接受确认文件", { exact: true });
  const dateField = page.getByLabel("买方确认日期");
  const upload = (name: string) => filePicker.setInputFiles({
    name, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF"),
  });
  await upload("original.pdf");
  await expect(dateField).toHaveValue("2026-12-03");
  await expect(page.getByText("已上传 · 待复核")).toBeVisible();
  await upload("revised.pdf");
  await expect(dateField).toHaveValue("2026-12-05");
  await expect(page.getByText("本商机文件 · 已审核")).toBeVisible();
  await expect(page.getByText("original.pdf")).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("revised.pdf")).toBeVisible();
  await expect(dateField).toHaveValue("2026-12-05");
});

test("a long deal chat keeps the page and composer fixed while history scrolls", async ({ page }) => {
  const { delivery } = await scenario(page, "quotation");
  delivery.phase = "awaiting_buyer";
  delivery.record.quote = receipt(1, "09:00", "已批准报价");
  const conversationId = "10000000-0000-4000-8000-000000000125";
  const feed = {
    id: conversationId, deal_id: dealId, next_cursor: null, mascot_slot: 0,
    items: Array.from({ length: 50 }, (_, index) => ({
      position: index + 1, role: "assistant", channel: "web", pending: false,
      content: `第 ${index + 1} 条核验记录`, details: {}, created_at: at(1, "12:00"),
    })),
  };
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed }));
  await page.route(`**/api/v1/chat/conversations/${conversationId}`, route => route.fulfill({ json: feed }));
  await page.goto(`/?deal=${dealId}`);

  const heading = page.getByRole("heading", { name: "请上传买方签署的文件" });
  const toolbar = page.locator('[aria-label="首页对话工具栏"]');
  const composer = page.getByRole("group", { name: "消息编辑器" });
  const history = page.locator('[aria-label="聊天记录"]');
  await expect(heading).toBeInViewport();
  const regular = history.getByRole("article").filter({ hasText: "第 50 条核验记录" });
  const guided = history.getByRole("article", { name: "请上传买方签署的文件" });
  expect(await guided.locator("svg path").first().getAttribute("fill")).toBe(
    await regular.locator("svg path").first().getAttribute("fill"),
  );
  const authorGap = (reply: Element) =>
    reply.children[1].getBoundingClientRect().top - reply.children[0].getBoundingClientRect().bottom;
  expect(await guided.evaluate(authorGap)).toBe(await regular.evaluate(authorGap));
  await expect(toolbar).toBeInViewport({ ratio: 1 });
  await expect(composer).toBeInViewport({ ratio: 1 });
  await expect.poll(() => page.evaluate(() => {
    const root = document.scrollingElement!;
    return { scrollTop: root.scrollTop, overflow: root.scrollHeight - root.clientHeight };
  })).toEqual({ scrollTop: 0, overflow: 0 });
  await history.evaluate(element => { element.scrollTop = 0; });
  await expect(page.getByText("第 1 条核验记录", { exact: true })).toBeInViewport();
  const composerBefore = await composer.boundingBox();
  await history.hover();
  await page.mouse.wheel(0, 2500);
  await expect.poll(() => history.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect.poll(() => composer.boundingBox()).toEqual(composerBefore);
  await expect(toolbar).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  await page.setViewportSize({ width: 390, height: 700 });
  await expect(composer).toBeInViewport({ ratio: 1 });
  await expect(toolbar).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(700);
});

for (const withFreight of [false, true]) {
test(`deal chat hands off delivery to the drawer ${withFreight ? "with freight" : "without freight"}`, async ({ page }) => {
  const { deal, delivery } = await scenario(page, "quotation");
  await page.clock.setFixedTime(new Date(at(1, "12:00")));
  delivery.blockers = [];
  delivery.screening_hold = false;
  const terms: Schemas["SalesTerms-Output"] = {
    market: "DE", currency: "EUR", lines: [{ sku: "HL-F160", quantity: 2, unit_price: "8200", description: "" }],
    languages: ["en"], validity_days: 14, delivery_term: "DAP", delivery_place: "Meschede",
    deposit_percent: 30, balance_due: "factory_inspection",
  };
  const conversationId = "10000000-0000-4000-8000-000000000123";
  const proofId = "10000000-0000-4000-8000-000000000124";
  const items: Schemas["ChatMessage"][] = [];
  const offer: Schemas["SalesOffer"] = {
    base_revision: 8, reference: "Q-PCE-R01", buyer: "PCE", seller: "Hualan", next_number: 1,
    defaults: terms, draft: null, offers: [], supported_languages: ["en"], catalogue: {}, default_languages_by_market: {},
  };
  const feed = () => ({ id: conversationId, deal_id: dealId, items, next_cursor: null, mascot_slot: 0 });
  await page.route(url => url.pathname === "/api/v1/deals", route => route.fulfill({
    headers: { "x-data-source": "backend" }, json: { items: [], next_cursor: null, total: 0 },
  }));
  await page.route("**/api/v1/chat/conversations", route => route.fulfill({ json: feed() }));
  await page.route(`**/api/v1/chat/conversations/${conversationId}`, route => route.fulfill({ json: feed() }));
  await page.route(`**/api/v1/deals/${dealId}/revision`, route => route.fulfill({ json: { revision: delivery.revision } }));
  const advance = () => {
    delivery.revision++;
    deal.revision = delivery.revision;
    offer.base_revision = delivery.revision;
  };
  await page.route(`**/deals/${dealId}/seller-quote/verify`, route => {
    advance();
    delivery.record.quotation_verified = receipt(1, "09:00", "已确认核验结果");
    return route.fulfill({ json: delivery });
  });
  await page.route(`**/deals/${dealId}/seller-quote`, route => {
    if (route.request().method() === "PUT") {
      advance();
      const updated = route.request().postDataJSON().terms;
      if (withFreight) expect(updated.freight).toMatchObject({ selected: 0, charge: "1850" });
      else expect(updated.freight).toBeNull();
      offer.draft = { terms: updated, catalogue_revision: "current" };
    }
    return route.fulfill({ json: offer });
  });
  const preview = { pdf: "/quote.pdf", pages: [{ src: "/artwork/navbar-dog-front-144.webp", width: 144, height: 144 }] };
  let generations = 0;
  await page.route("**/seller-quote/preview-layout/**", route => {
    if (route.request().method() === "POST") {
      generations++;
      items.push({ position: generations, role: "assistant", channel: "web",
        content: generations === 1 ? "已生成报价 PDF" : "已重新生成报价 PDF", pending: false,
        created_at: at(1, "12:00"), details: { quote_preview: true, quote_language: "en", revision: delivery.revision } });
    }
    return route.fulfill({ json: preview });
  });
  let allowApproval!: () => void;
  const approval = new Promise<void>(resolve => { allowApproval = resolve; });
  await page.route(`**/deals/${dealId}/seller-quote/issue`, async route => {
    await approval;
    advance();
    delivery.phase = "awaiting_buyer";
    delivery.record.quote = receipt(1, "12:10", "已批准报价");
    delivery.record.sales_offers = [{
      number: 1, reference: "Q-PCE-R01", issued_at: at(1, "12:10"), valid_to: null, terms: offer.draft?.terms ?? terms,
      documents: { en: "issued-quote-en", de: "issued-quote-de" },
    }];
    if (withFreight) items.push({ position: items.length + 1, role: "assistant", channel: "web",
      content: "报价已批准。", pending: false, created_at: at(1, "12:10"),
      details: { delivery_event: "quote_issued", quote_reference: "Q-PCE-R01" } });
    offer.draft = null;
    offer.offers = delivery.record.sales_offers;
    return route.fulfill({ json: delivery });
  });
  await page.route(`**/deals/${dealId}/documents`, route => {
    advance();
    return route.fulfill({ headers: { "x-data-source": "backend" }, json: { job_id: "chat-proof", deal: nativeDeal(deal) } });
  });
  await page.route("**/api/v1/jobs/chat-proof", route => route.fulfill({ headers: { "x-data-source": "backend" }, json: {
    id: "chat-proof", deal_id: dealId, document_id: proofId, status: "succeeded", kind: "evidence_upload",
    attempts: 1, created_at: at(1, "12:30"), updated_at: at(1, "12:30"),
  } }));
  await page.route(`**/documents/${proofId}/buyer-acceptance-date`, route => route.fulfill({ json: { accepted_on: "2026-12-01" } }));
  await page.route(`**/deals/${dealId}/delivery/decision`, route => {
    expect(route.request().postDataJSON()).toMatchObject({ confirmation_document_id: proofId, accepted_on: "2026-12-01" });
    advance();
    delivery.phase = "ongoing";
    delivery.plan_defaults = {
      test_minutes: withFreight ? 90 : 60,
      due_at: at(6, "17:00"),
      buyer_available_from: at(3, "09:00"),
      buyer_available_until: at(3, "11:00"),
    };
    delivery.record.order = { ...receipt(1, "13:00", "已接受"), confirmation_document_id: proofId,
      accepted_on: "2026-12-01", quotation_document_id: "issued-quote-en" };
    if (withFreight) items.push({ position: items.length + 1, role: "assistant", channel: "web",
      content: "已登记买方接受。", pending: false, created_at: at(1, "13:00"),
      details: { delivery_event: "buyer_confirmed" } });
    return route.fulfill({ json: delivery });
  });
  const assignment = { slot: original, test_end: original.end, freight, mode: "onsite" as const, lateness_seconds: 0 };
  const order = () => ({ deal_id: dealId, title: deal.title, revision: delivery.revision, record: delivery.record, assignment });
  await page.route("**/api/v1/delivery/schedule", route => route.fulfill({ json: {
    slots: [original], orders: delivery.record.inputs ? [order()] : [],
  } }));
  await page.route(`**/deals/${dealId}/delivery/preview`, route => route.fulfill({ json: { slots: [original], orders: [order()] } }));
  await page.route(`**/deals/${dealId}/delivery/preparation`, route => route.fulfill({ json: {
    revision: delivery.revision, inspection: { items: [{ instruction: "核对铭牌", result: "pending" }] }, dispatch: { buyer_address: "Meschede", lines: [], packages: [] },
    locked_prices: true, locked_freight: withFreight, quotation_reference: "Q-PCE-R01", issues: [],
  } }));
  await page.route(`**/deals/${dealId}/delivery/preparation/packing-sheet`, route => route.fulfill({ json: [{
    mark: "PCE-SK01", kind: "Plywood crate", length_cm: "220", width_cm: "120", height_cm: "125",
    net_kg: "910", gross_kg: "970", checked: false, items: [{ sku: "HL-F160", quantity: 2, serials: "PCE-160-01 / PCE-160-02" }],
  }] }));
  await page.route(`**/deals/${dealId}/delivery`, route => {
    if (route.request().method() === "PUT") {
      advance();
      delivery.record.inputs = route.request().postDataJSON().inputs;
    }
    return route.fulfill({ json: delivery });
  });
  await page.route(`**/deals/${dealId}/delivery/actual`, route => {
    const body: Schemas["ActualDeliveryUpdate"] = route.request().postDataJSON();
    advance();
    delivery.record.actual = { ...delivery.record.actual, [body.stage]: { ...actual(body.outcome), actual_at: body.actual_at } };
    return route.fulfill({ json: delivery });
  });
  await page.route(`**/deals/${dealId}/delivery/complete`, route => {
    expect(delivery.record.actual?.arrival?.outcome).toBe("received");
    advance();
    delivery.phase = "completed";
    deal.delivery_completed = true;
    return route.fulfill({ json: delivery });
  });
  await page.goto(`/?deal=${dealId}`);
  const workflow = page.getByRole("region", { name: "对话中的商机流程" });
  const navigation = page.locator('[aria-label="商机对话导航"]');
  await expect(workflow.getByRole("navigation", { name: "对话商机阶段" })).toHaveCount(0);
  await workflow.getByRole("button", { name: "确认核验，进入报价" }).click();
  await expect(workflow.getByRole("heading", { name: "一起核对报价信息" })).toBeVisible();
  if (withFreight) {
    await workflow.getByText("报价运费 · 选填", { exact: true }).click();
    await workflow.getByRole("button", { name: "添加报价运费", exact: true }).click();
    await workflow.getByRole("button", { name: "保存并生成报价" }).click();
    await expect(workflow.getByText("请先核对报价运费", { exact: true })).toBeVisible();
    expect(generations).toBe(0);
    await workflow.getByRole("button", { name: "添加承运报价" }).click();
    await workflow.getByLabel("承运方／服务").fill("Sea freight");
    await workflow.getByLabel("运费成本（EUR）").fill("1600");
    await workflow.getByLabel("预计运输天数").fill("2");
    await workflow.getByLabel("承运报价有效至").fill("2099-12-20");
    await workflow.getByRole("button", { name: "选择此方案" }).click();
    await workflow.getByLabel("向买方收取的运费（EUR）").fill("1850");
  }
  await workflow.getByRole("button", { name: "保存并生成报价", exact: true }).click();
  await expect(workflow.getByRole("heading", { name: "报价已生成，请核对" })).toBeVisible();
  await expect(workflow.getByRole("img", { name: "报价第 1 页" })).toBeVisible();
  await expect(page.getByText("已生成报价 PDF", { exact: true })).toBeVisible();
  await workflow.getByRole("button", { name: "重新生成", exact: true }).click();
  await expect(page.getByText("已重新生成报价 PDF", { exact: true })).toBeVisible();
  expect(generations).toBe(2);
  await page.reload();
  await expect(workflow.getByRole("img", { name: "报价第 1 页" })).toBeVisible();
  await expect(page.getByText("已重新生成报价 PDF", { exact: true })).toBeVisible();
  expect(generations).toBe(2);
  await workflow.getByRole("button", { name: "批准报价，进入买方确认" }).click();
  try {
    const approving = workflow.getByRole("button", { name: "正在批准…" });
    await expect(approving).toBeVisible();
    const fontSize = await approving.evaluate(button => getComputedStyle(button).fontSize);
    for (const name of ["编辑报价", "重新生成"]) {
      await expect(workflow.getByRole("button", { name, exact: true })).toHaveCSS("font-size", fontSize);
    }
  } finally {
    allowApproval();
  }
  await expect(workflow.getByRole("button", { name: "确认接受，进入交付" })).toBeDisabled();
  await workflow.getByLabel("上传接受确认文件", { exact: true }).setInputFiles({
    name: "chat-signed.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF"),
  });
  await expect(workflow.getByLabel("买方确认日期")).toHaveValue("2026-12-01");
  await expect(workflow.getByRole("heading", { name: "我读到了签署日期" })).toBeVisible();
  await expect(navigation.getByRole("button", { name: "查看待处理" })).toBeVisible();
  await navigation.getByRole("button", { name: "返回查看报价" }).click();
  await expect(workflow.getByRole("link", { name: "下载 PDF" })).toBeVisible();
  await navigation.getByRole("button", { name: "回到当前步骤" }).click();
  await expect(workflow.getByText("chat-signed.pdf")).toBeVisible();
  await workflow.getByRole("button", { name: "确认接受，进入交付" }).click();
  const handoff = workflow.getByRole("button", { name: "打开交付", exact: true });
  await expect(handoff).toBeVisible();
  await expect(workflow.getByRole("tablist", { name: "交付视图" })).toHaveCount(0);
  await expect(workflow.getByRole("button", { name: "确认交付安排" })).toHaveCount(0);
  expect(delivery.record.inputs).toBeFalsy();
  await handoff.click();
  const drawer = page.getByRole("dialog", { name: "商机详情" });
  const readyToConfirm = drawer.getByRole("button", { name: "确认交付安排" });
  await expect(readyToConfirm).toBeEnabled();
  await expect(drawer.getByRole("heading", { name: "交付条件" })).toBeHidden();
  expect(delivery.record.inputs).toBeFalsy();
  await drawer.getByRole("button", { name: "调整条件" }).click();
  await expect(drawer.getByRole("heading", { name: "交付条件" })).toBeVisible();
  await expect(drawer.getByLabel("验收时长")).toHaveValue(withFreight ? "90" : "60");
  await expect(drawer.getByLabel("买方到货期限")).toHaveValue("2026-12-06T17:00");
  await expect(drawer.getByLabel("买方可验收开始")).toHaveValue("2026-12-03T09:00");
  await expect(drawer.getByLabel("买方可验收结束")).toHaveValue("2026-12-03T11:00");
  await expect(drawer.getByLabel("预计运输时长")).toHaveValue(withFreight ? "48" : "24");
  await expect(drawer.getByLabel("我方最早可验收")).toHaveValue("2026-12-03T09:00");
  await expect(drawer.getByLabel("验收后准备")).toHaveValue("30");
  await expect(drawer.getByLabel("截货时间")).toHaveValue("2026-12-03T12:00");
  await expect(drawer.getByLabel("固定发运时间")).toHaveValue("2026-12-03T13:00");
  await drawer.getByLabel("验收后准备").fill("0");
  let chatPosts = 0;
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname.includes("/api/v1/chat/")) chatPosts++;
  });
  const deliveryCard = drawer.getByRole("region", { name: "交付工作区" });
  const deliveryTabs = deliveryCard.getByRole("tablist", { name: "交付视图" });
  await deliveryTabs.getByRole("tab", { name: "验收清单" }).click();
  const checklist = deliveryCard.getByRole("tabpanel", { name: "验收清单" });
  await expect(checklist.getByText("核对铭牌")).toBeVisible();
  await expect(checklist.getByRole("checkbox", { name: "核对铭牌" })).toBeDisabled();
  await expect(checklist.getByRole("button", { name: "确认验收清单" })).toHaveCount(0);
  await deliveryTabs.getByRole("tab", { name: "验收清单" }).press("ArrowRight");
  const dispatch = deliveryCard.getByRole("tabpanel", { name: "发运单据" });
  await dispatch.getByLabel("买方地址").fill("Meschede, Deutschland");
  await dispatch.getByLabel("导入包装表 PDF", { exact: true }).setInputFiles({
    name: "packing.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF"),
  });
  await expect(dispatch.getByLabel("包装标记")).toHaveValue("PCE-SK01");
  await expect(dispatch.getByLabel("已核对包装")).not.toBeChecked();
  await deliveryTabs.getByRole("tab", { name: "发运单据" }).press("Home");
  await expect(deliveryCard.getByRole("tabpanel", { name: "交付安排" }).getByLabel("验收后准备")).toHaveValue("0");
  await deliveryTabs.getByRole("tab", { name: "验收清单" }).click();
  await expect(checklist.getByText("核对铭牌")).toBeVisible();
  await deliveryTabs.getByRole("tab", { name: "发运单据" }).click();
  await expect(dispatch.getByLabel("买方地址")).toHaveValue("Meschede, Deutschland");
  await expect(page.getByRole("button", { name: "准备验收清单" })).toHaveCount(0);
  expect(chatPosts).toBe(0);
  await deliveryTabs.getByRole("tab", { name: "交付安排" }).click();
  await drawer.getByRole("button", { name: "更新交付预览" }).click();
  await expect(readyToConfirm).toBeEnabled();
  expect(delivery.record.inputs).toBeFalsy();
  await readyToConfirm.click();
  await expect.poll(() => delivery.record.inputs?.release_minutes).toBe(0);
  await expect(drawer.getByRole("link", { name: "报告验收员无法到场" })).toHaveAttribute("href", /inspection_report=1$/);
  const milestoneActions = [["验收", "记录验收结果"], ["发运", "记录发运"], ["到货", "确认到货"]];
  for (const [milestone, action] of milestoneActions) {
    for (const [, other] of milestoneActions.filter(([, name]) => name !== action)) {
      await expect(drawer.getByRole("button", { name: other, exact: true })).toHaveCount(0);
    }
    await drawer.getByRole("button", { name: action, exact: true }).click();
    await expect(drawer.getByRole("heading", { name: `记录${milestone}结果`, exact: true })).toBeVisible();
    if (milestone === "到货") await drawer.getByRole("checkbox").check();
    await drawer.getByRole("button", { name: `保存${milestone}结果` }).click();
  }
  await drawer.getByRole("button", { name: "完成交付" }).click();
  await expect(drawer.getByRole("heading", { name: "交付已完成", exact: true })).toBeVisible();
  await drawer.getByRole("button", { name: "关闭商机概览" }).click();
  await expect(workflow.getByRole("article", { name: "交付已完成", exact: true })).toBeVisible();
  await page.reload();
  await expect(workflow.getByRole("article", { name: "交付已完成", exact: true })).toBeVisible();
  const chatHistory = page.getByLabel("聊天记录", { exact: true });
  await expect(chatHistory.getByText("已重新生成报价 PDF", { exact: true })).toBeVisible();
  await expect(chatHistory.getByText("买方接受日期 · 2026-12-01", { exact: true })).toBeVisible();
  await expect(chatHistory.getByRole("link", { name: "打开采购确认" })).toHaveAttribute("href", new RegExp(`/${proofId}/file$`));
  await chatHistory.getByText("查看已批准报价 · Q-PCE-R01", { exact: true }).click();
  await expect(chatHistory.getByRole("img", { name: "报价第 1 页" })).toBeVisible();
  await expect(chatHistory.getByRole("link", { name: "下载 PDF" })).toHaveAttribute("href", /\/issued-quote-en\/file$/);
  await chatHistory.getByRole("combobox", { name: "预览语言" }).click();
  await chatHistory.getByRole("option", { name: "Deutsch" }).click();
  await expect(chatHistory.getByRole("link", { name: "下载 PDF" })).toHaveAttribute("href", /\/issued-quote-de\/file$/);
  await expect(page).toHaveURL(new RegExp(`\\?deal=${dealId}$`));
});
}
