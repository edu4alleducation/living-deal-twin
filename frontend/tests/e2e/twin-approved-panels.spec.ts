import { expect, test, type Locator, type Page } from "@playwright/test";

import type { DealDetail, Evidence, Finding } from "../../src/lib/product-api/types";

const dealId = "10000000-0000-4000-8000-000000000001";
const detailRoute = (url: URL) => url.pathname === `/api/v1/deals/${dealId}`;
const evidenceRoute = (url: URL) => url.pathname.startsWith(`/api/v1/deals/${dealId}/evidence/`);

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

async function snapshot(page: Page): Promise<DealDetail> {
  const response = await page.request.get(`/api/v1/deals/${dealId}`);
  expect(response.ok()).toBeTruthy();
  return response.json() as Promise<DealDetail>;
}

async function warmTwin(page: Page) {
  await page.goto(`/twins/${dealId}`);
  await expect(page.getByRole("heading", { name: "P100 工业泵 · 德国供货合作", exact: true })).toBeVisible();
}

function panel(page: Page, name: string) {
  return page.getByRole("region", { name, exact: true });
}

function panelList(region: Locator, key: string) {
  return region.locator(`[data-panel-list="${key}"]`);
}

function assessmentScroller(region: Locator) {
  return region.locator("[data-assessment-scroll]");
}

async function openOverviewPanel(page: Page, label: string) {
  const graph = page.getByRole("group", { name: "商机分身关联图", exact: true });
  const node = graph.getByRole("button", { name: label, exact: true });
  await node.focus();
  await expect(node).toBeFocused();
  await node.press("Enter");
}

function fixtureFinding(
  base: Finding,
  id: string,
  checkKey: string,
  kind: string,
  status: Finding["status"],
  explanation: string,
  evidenceIds: string[] = [],
  extra: Partial<Finding> = {},
): Finding {
  return {
    ...clone(base),
    id,
    check_key: checkKey,
    kind,
    status,
    explanation,
    evidence_ids: evidenceIds,
    requirement_id: null,
    provider_response_evidence_id: null,
    zhihu_discovery_evidence_id: null,
    zhihu_search_evidence_id: null,
    is_current: true,
    freshness: "current",
    valid_until: null,
    comparison: null,
    ...extra,
  };
}

async function installDeal(page: Page, transform: (deal: DealDetail) => DealDetail): Promise<DealDetail> {
  const baseline = await snapshot(page);
  const fixture = transform(clone(baseline));
  await page.route(detailRoute, route => route.fulfill({ json: fixture }));
  await page.reload();
  await expect(page.getByRole("heading", { name: "P100 工业泵 · 德国供货合作", exact: true })).toBeVisible();
  return fixture;
}

async function richDeal(page: Page) {
  return installDeal(page, deal => {
    const baseFinding = deal.findings[0];
    const firstRequirement = deal.requirements[0];
    if (!baseFinding || !firstRequirement) throw new Error("fixture needs a requirement finding");

    const firstRequirementFinding = deal.findings.find(item => item.requirement_id === firstRequirement.id);
    const requirementFindings = deal.findings.filter(item => item.requirement_id);
    const evidence = "00000000-0000-4000-8000-000000000200";
    const requirementId = firstRequirementFinding?.requirement_id ?? firstRequirement.id;
    const currentRequirementFindings = requirementFindings.map(item => item.requirement_id === requirementId
      ? { ...item, status: "met" as const, freshness: "current" as const, is_current: true }
      : item);

    deal.requirements = [
      ...deal.requirements,
      {
        ...clone(firstRequirement),
        id: "00000000-0000-4000-8000-000000000990",
        label: "仅适用于海运危险品的额外资料",
        applicability: "not_applicable" as const,
        review_status: "accepted" as const,
      },
    ];
    deal.findings = [
      ...currentRequirementFindings,
      fixtureFinding(baseFinding, "00000000-0000-4000-8000-000000000901", "counterparty_screening", "screening", "met", "筛查已完成，未发现候选匹配。", [evidence]),
      fixtureFinding(baseFinding, "00000000-0000-4000-8000-000000000902", "counterparty_person_screening", "screening", "met", "联系人名单筛查完成，未发现候选匹配。", [evidence]),
      fixtureFinding(baseFinding, "00000000-0000-4000-8000-000000000903", "counterparty_identity", "identity", "unresolved", "买方主体待核实，请补充注册编号或 LEI。"),
      fixtureFinding(baseFinding, "00000000-0000-4000-8000-000000000904", "adverse_news", "adverse_news", "unresolved", "发现候选匹配：Example Holdings。请核对归属。", [evidence]),
      fixtureFinding(baseFinding, "00000000-0000-4000-8000-000000000905", "people_adverse_news", "people_adverse_news", "not_applicable", "联系人负面新闻当前不适用。"),
      fixtureFinding(baseFinding, "00000000-0000-4000-8000-000000000906", "market_export", "export", "unresolved", "出口合规仍未检查。"),
      fixtureFinding(baseFinding, "00000000-0000-0000-0000-000000000907", "market_import_research", "import", "unresolved", "目的市场适用要求尚未检查。"),
      fixtureFinding(baseFinding, "00000000-0000-0000-0000-000000000908", "market_product_compliance", "supplier_compliance_evidence", "met", "来源已确认。", [evidence]),
      fixtureFinding(baseFinding, "00000000-0000-0000-0000-000000000909", "market_import_clearance", "buyer_import_clearance", "unresolved", "待买方确认进口申报主体及 EORI。"),
    ];
    deal.revision += 1;
    return deal;
  });
}

async function longEvidenceDeal(page: Page) {
  return installDeal(page, deal => {
    const template = deal.documents[0];
    if (!template) throw new Error("fixture needs a document");
    const extras = Array.from({ length: 18 }, (_, index) => {
      const document = clone(template);
      const suffix = String(index + 20).padStart(12, "0");
      document.id = `00000000-0000-4000-8000-${suffix}`;
      document.title = `P100 补充资料 ${index + 1}`;
      document.latest_version = {
        ...document.latest_version,
        id: `00000000-0000-4000-8000-${String(index + 120).padStart(12, "0")}`,
        file_name: `P100 补充资料 ${index + 1}.pdf`,
        source_snapshot_id: `00000000-0000-4000-8000-${String(index + 220).padStart(12, "0")}`,
      };
      return document;
    });
    deal.documents = [...deal.documents, ...extras];
    return deal;
  });
}

test.describe("approved Twin inspector panels", () => {
  test("keeps named regions keyboard-operable and consistent with the orbit", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1466, height: 826 });
    await warmTwin(page);
    await richDeal(page);

    await expect(page.locator(".product-theme")).toHaveCount(1);
    await expect(page.getByRole("navigation", { name: "主导航" })).toBeVisible();
    await expect(page.locator("[data-orbit-stage]")).toBeVisible();
    await expect(page.locator("[data-twin-dog]")).toBeVisible();

    const sections = [
      ["requirements", "产品适配", "查看产品适配判断"],
      ["risks", "风险", "查看风险"],
      ["compliance", "合规", "查看合规"],
      ["evidence", "证据档案", "查看证据"],
    ] as const;

    for (const [key, title, buttonLabel] of sections) {
      await openOverviewPanel(page, buttonLabel);
      const region = panel(page, title);
      const heading = region.getByRole("heading", { name: title, exact: true });
      const list = panelList(region, key);
      const node = page.locator(`[data-node="${key}"]`);

      await expect(region).toHaveAttribute("data-assessment", key);
      const headingId = await heading.getAttribute("id");
      expect(headingId).toBeTruthy();
      await expect(region).toHaveAttribute("aria-labelledby", headingId!);
      await expect(heading).toContainText(title);
      await expect(node).toHaveAttribute("aria-controls", "twin-inspector");
      await expect(node).toHaveAttribute("aria-pressed", "true");
      await expect(assessmentScroller(region)).toHaveCount(1);
      await expect(list).toHaveCount(1);

      const rows = list.locator(key === "requirements" ? "[data-requirement-id]" : key === "evidence" ? "[data-source-key]" : "[data-finding-id]");
      await expect(rows.first()).toBeVisible();
      const toggle = rows.first().locator("button[aria-expanded][aria-controls]");
      await expect(toggle).toHaveCount(1);
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      const controls = await toggle.getAttribute("aria-controls");
      expect(controls).toBeTruthy();
      const body = region.locator(`[id="${controls}"]`);
      await expect(body).toBeHidden();

      await toggle.focus();
      await toggle.press("Enter");
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(body).toBeVisible();
      await page.keyboard.press("Space");
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(body).toBeHidden();
    }

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBeTruthy();
  });

  test("uses the named region as the frame and scrolls its assessment content internally", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1466, height: 826 });
    await warmTwin(page);
    await longEvidenceDeal(page);
    await openOverviewPanel(page, "查看证据");

    const region = panel(page, "证据档案");
    const scroller = assessmentScroller(region);
    await expect(region).toHaveAttribute("data-assessment", "evidence");
    await expect(region.locator('[data-assessment="evidence"]')).toHaveCount(0);
    await expect(scroller).toHaveCSS("overflow-y", "auto");
    await expect.poll(() => scroller.evaluate(element => element.scrollHeight > element.clientHeight)).toBeTruthy();

    await scroller.hover();
    await page.mouse.wheel(0, 2000);
    await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await expect(page.getByRole("navigation", { name: "商机阶段" })).toBeInViewport();
  });

  test("keeps requirement counts unique and hides not-applicable assessment rows", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await warmTwin(page);
    const deal = await richDeal(page);

    await openOverviewPanel(page, "查看产品适配判断");
    const requirements = panel(page, "产品适配");
    const requirementRows = requirements.locator('[data-panel-list="requirements"] [data-requirement-id]');
    const visibleRequirements = deal.requirements.filter(item =>
      item.applicability !== "not_applicable" && !["rejected", "retired", "superseded"].includes(item.review_status),
    );
    await expect(requirementRows).toHaveCount(visibleRequirements.length);
    const requirementIds = await requirementRows.evaluateAll(rows => rows.map(row => row.getAttribute("data-requirement-id")));
    expect(new Set(requirementIds).size).toBe(requirementIds.length);
    await expect(requirementRows.getByText("仅适用于海运危险品的额外资料", { exact: true })).toHaveCount(0);
    await expect(requirements.getByText("仅适用于海运危险品的额外资料", { exact: true })).toBeHidden();
    await expect(requirementRows.locator('[data-state="not_applicable"]')).toHaveCount(0);

    const firstRequirement = requirementRows.first();
    await firstRequirement.locator("button[aria-expanded][aria-controls]").click();
    await expect(firstRequirement.locator("button[aria-expanded][aria-controls]")).toHaveAttribute("aria-expanded", "true");
    await expect(firstRequirement.getByRole("button", { name: "修改并接受", exact: true })).toBeVisible();
    await expect(firstRequirement.getByRole("button", { name: "停用要求", exact: true })).toBeVisible();

    await openOverviewPanel(page, "查看风险");
    const risks = panel(page, "风险");
    const riskRows = risks.locator("[data-finding-id]");
    await expect(riskRows).toHaveCount(4);
    await expect(riskRows.locator('[data-state="not_applicable"]')).toHaveCount(0);
    await expect(risks.getByText("联系人负面新闻", { exact: true })).toHaveCount(0);
    const candidate = risks.locator('[data-finding-id="00000000-0000-4000-8000-000000000904"]');
    await expect(candidate).toHaveAttribute("data-state", "flagged");
    await expect(candidate).toContainText("待处理");
    await expect(riskRows.first()).toHaveAttribute("data-state", "flagged");
    await expect(riskRows.filter({ hasText: "未见异常" })).toHaveCount(2);

    await openOverviewPanel(page, "查看合规");
    const compliance = panel(page, "合规");
    const complianceRows = compliance.locator("[data-finding-id]");
    await expect(complianceRows).toHaveCount(4);
    await expect(complianceRows.locator('[data-state="not_applicable"]')).toHaveCount(0);
    await expect(complianceRows.filter({ hasText: "已核对" })).toHaveCount(1);
  });

  test("all four panels keep their final row reachable below the frozen tabs", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await warmTwin(page);
    await longEvidenceDeal(page);
    for (const viewport of [{ width: 1466, height: 826 }, { width: 1280, height: 720 }]) {
      await page.setViewportSize(viewport);
      for (const [key, title, button] of [
        ["requirements", "产品适配", "查看产品适配判断"], ["risks", "风险", "查看风险"],
        ["compliance", "合规", "查看合规"], ["evidence", "证据档案", "查看证据"],
      ] as const) {
        await openOverviewPanel(page, button);
        const region = panel(page, title);
        const group = panelList(region, key);
        const lastRow = group.locator("button[aria-expanded][aria-controls]").last();
        await lastRow.scrollIntoViewIfNeeded();
        await expect(lastRow).toBeInViewport({ ratio: .99 });
        const bounds = await region.boundingBox();
        expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height - 12);
        await expect(page.getByRole("navigation", { name: "商机阶段" })).toBeInViewport();
        expect(await page.evaluate(() => window.scrollY)).toBe(0);
      }
    }
  });

  test("uses indexed source metadata before lazy excerpt loads and retries failures", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await warmTwin(page);
    const baseline = await snapshot(page);
    const sourceId = baseline.findings.flatMap(item => item.evidence_ids ?? [])[0];
    expect(sourceId).toBeTruthy();
    if (!sourceId) throw new Error("fixture needs cited evidence");
    const sourceResponse = await page.request.get(`/api/v1/deals/${dealId}/evidence/${sourceId}`);
    expect(sourceResponse.ok()).toBeTruthy();
    const source = await sourceResponse.json() as Evidence;
    const sourceExcerpt = source.translation_zh ?? source.quote ?? source.summary ?? "来源摘录";
    const document = baseline.documents[0];
    if (!document) throw new Error("fixture needs a document");

    const deal = await installDeal(page, value => ({
      ...value,
      requirements: value.requirements.map(requirement => ({ ...requirement, clause_evidence_id: null })),
      findings: value.findings.map(finding => ({
        ...finding,
        evidence_ids: finding.evidence_ids?.includes(sourceId) ? [sourceId] : [],
        provider_response_evidence_id: null,
        zhihu_discovery_evidence_id: null,
        zhihu_search_evidence_id: null,
      })),
      evidence_sources: [{ id: sourceId, document_version_id: document.latest_version.id, provenance: source.provenance }],
    }));

    let excerptCalls = 0;
    let failedCalls = 0;
    let unavailable = true;
    await page.route(evidenceRoute, async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/" + sourceId)) {
        if (unavailable) {
          failedCalls += 1;
          await route.fulfill({ status: 503, json: { error: { code: "provider_unavailable", message: "来源暂时不可用，请重试。" } } });
        } else {
          excerptCalls += 1;
          await route.fulfill({ json: source });
        }
        return;
      }
      excerptCalls += 1;
      await route.continue();
    });

    await openOverviewPanel(page, "查看证据");
    const evidence = panel(page, "证据档案");
    const sourceRows = evidence.locator('[data-panel-list="evidence"] [data-source-key]');
    await expect(sourceRows.first()).toBeVisible();
    await expect.poll(() => sourceRows.count()).toBeGreaterThan(0);
    const sourceKeys = await sourceRows.evaluateAll(rows => rows.map(row => row.getAttribute("data-source-key")));
    expect(new Set(sourceKeys).size).toBe(sourceKeys.length);

    const evidenceNode = page.locator('[data-node="evidence"]');
    const indexedCount = Number(await evidenceNode.locator("[data-node-count]").textContent());
    expect(await sourceRows.count()).toBe(indexedCount);
    await expect(evidence).toContainText(`${indexedCount} 个来源`);
    expect(excerptCalls).toBe(0);

    const documentRow = sourceRows.filter({ hasText: document.title }).first();
    await expect(documentRow).toHaveCount(1);
    const rowToggle = documentRow.locator("button[aria-expanded][aria-controls]");
    await expect(rowToggle).toHaveAttribute("aria-expanded", "false");
    await rowToggle.click();
    await expect.poll(() => failedCalls).toBeGreaterThan(0);
    await expect(documentRow.getByRole("alert")).toContainText("来源暂时不可用");
    await expect(documentRow.getByRole("button", { name: "重试", exact: true })).toBeVisible();
    await expect(documentRow).not.toContainText("暂无来源");

    unavailable = false;
    await documentRow.getByRole("button", { name: "重试", exact: true }).click();
    await expect.poll(() => failedCalls).toBeGreaterThan(0);
    await expect(documentRow).toContainText(sourceExcerpt);
    expect(excerptCalls).toBeGreaterThan(0);
    await expect(documentRow.getByRole("button", { name: /^打开证据详情(?: · 第 \d+ 页)?$/ })).toBeVisible();
    await expect(documentRow.getByRole("button", { name: "打开原文件", exact: true })).toBeVisible();
    expect(deal.evidence_sources?.map(item => item.id)).toContain(sourceId);
  });

  test("shows native document review only to members with review permission", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await warmTwin(page);
    const baseline = await snapshot(page);
    const firstDocument = baseline.documents[0]!;
    const evidenceIds = ["00000000-0000-4000-8000-000000000991", "00000000-0000-4000-8000-000000000992"];
    const details = evidenceIds.map(id => ({
      id, document_version_id: firstDocument.id, provenance: firstDocument.latest_version.provenance,
    }));
    const nativeDeal = {
      ...clone(baseline),
      findings: baseline.findings.map((finding, index) => index === 0
        ? { ...finding, evidence_ids: [...(finding.evidence_ids ?? []), ...evidenceIds] } : finding),
      evidence_sources: [...(baseline.evidence_sources ?? []), ...details],
      documents: baseline.documents.map(document => ({
        ...document,
        filename: document.latest_version.file_name,
        size_bytes: document.latest_version.size_bytes,
        provenance: document.latest_version.provenance,
        created_at: document.updated_at,
        review_state: "pending" as const,
        reference_id: null,
        units: null,
      })),
    };
    let reviewer = true;

    const session = await (await page.request.get("/api/v1/session")).json() as { capabilities: string[] };
    await page.route("**/api/v1/session", route => route.fulfill({
      json: { ...session, capabilities: reviewer
        ? [...new Set([...session.capabilities, "fact_review"])]
        : session.capabilities.filter(capability => capability !== "fact_review") },
      headers: { "x-data-source": "backend" },
    }));
    await page.route(detailRoute, route => route.fulfill({ json: nativeDeal, headers: { "x-data-source": "backend" } }));
    await page.route(url => evidenceIds.includes(url.pathname.split("/").at(-1) ?? ""), route => {
      const id = new URL(route.request().url()).pathname.split("/").at(-1);
      return route.fulfill({ json: { id, quote: `证据摘录 ${evidenceIds.indexOf(id!) + 1}`, provenance: firstDocument.latest_version.provenance } });
    });

    await page.reload();
    await openOverviewPanel(page, "查看证据");
    const evidence = panel(page, "证据档案");
    const document = evidence.locator('[data-source-key^="document:"]').first();
    await document.locator("button[aria-expanded][aria-controls]").click();
    await expect(document.getByText("证据摘录 1", { exact: true })).toBeVisible();
    await expect(document.getByText("证据摘录 2", { exact: true })).toBeVisible();
    await expect(document.getByRole("button", { name: "复核文件", exact: true })).toHaveCount(1);
    await expect(document.getByRole("button", { name: "复核文件", exact: true })).toBeVisible();

    reviewer = false;
    await page.reload();
    await openOverviewPanel(page, "查看证据");
    const viewerDocument = panel(page, "证据档案").locator('[data-source-key^="document:"]').first();
    await viewerDocument.locator("button[aria-expanded][aria-controls]").click();
    await expect(viewerDocument.getByRole("button", { name: "复核文件", exact: true })).toHaveCount(0);
  });
});
