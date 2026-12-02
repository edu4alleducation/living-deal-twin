import { expect, test } from "@playwright/test";
import {
  assessmentArea,
  conciseText,
  evidenceAreas,
  getAssessmentCounts,
  getAssessmentGroups,
  requirementObservation,
  requirementVerdict,
} from "../../src/lib/twin-overview-assessment";
import type { components } from "../../src/lib/generated/api";
import type { DealDetail, Finding, Requirement } from "../../src/lib/product-api/types";
import { getFindingPresentation } from "../../src/lib/twin-panel-presentation";

type QuotePacket = components["schemas"]["QuotePacket"];
type QuotePacketItem = components["schemas"]["QuotePacketItem"];

const requirement = (overrides: Partial<Requirement> = {}) => ({
  id: "requirement-1",
  applicability: "applicable",
  review_status: "accepted",
  ...overrides,
} as Requirement);

const finding = (overrides: Partial<Finding> = {}) => ({
  id: "finding-1",
  check_key: "product_fit",
  kind: "fit",
  status: "met",
  is_current: true,
  freshness: "current",
  explanation: "已核验",
  ...overrides,
} as Finding);

const deal = (requirements: Requirement[], findings: Finding[]) => ({
  requirements,
  findings,
} as Pick<DealDetail, "requirements" | "findings">);

const quotePacket = (...items: Array<Partial<QuotePacketItem>>) => ({
  items,
} as unknown as QuotePacket);

test.describe("twin overview assessment", () => {
  test("uses accepted applicable current findings for success and unmet verdict semantics", () => {
    const acceptedRequirement = requirement();

    expect(requirementVerdict(acceptedRequirement, finding())).toBe("met");
    expect(requirementVerdict(acceptedRequirement, finding({ status: "not_met" }))).toBe("unmet");
  });

  test("does not promote unresolved, stale, proposed, or not-applicable states", () => {
    const cases: Array<[string, Requirement, Finding]> = [
      ["unresolved finding", requirement(), finding({ status: "unresolved" })],
      ["stale finding", requirement(), finding({ freshness: "stale" })],
      ["proposed requirement", requirement({ review_status: "proposed" }), finding()],
      ["not-applicable requirement", requirement({ applicability: "not_applicable" }), finding({ status: "not_met" })],
    ];

    for (const [label, candidateRequirement, candidateFinding] of cases) {
      expect(requirementVerdict(candidateRequirement, candidateFinding), label).toBe("unknown");
    }
  });

  test("classifies requirement, counterparty risk, catalogue, import, and research findings", () => {
    const requirements = [requirement()];
    const cases: Array<[string, Finding, ReturnType<typeof assessmentArea>]> = [
      ["actual requirement", finding({ kind: "requirement", requirement_id: "requirement-1" }), "requirements"],
      ["counterparty adverse news", finding({ kind: "adverse_news", check_key: "adverse_news", requirement_id: null }), "risks"],
      ["catalogue compliance follow-up", finding({ kind: "compliance_discovery_followup", check_key: "compliance_catalogue_x" }), "compliance"],
      ["scope confirmation", finding({ kind: "compliance_discovery_followup", check_key: "compliance_scope_confirmation" }), "compliance"],
      ["import clearance", finding({ kind: "buyer_import_clearance", check_key: "market_import_clearance" }), "compliance"],
      ["market research context", finding({ kind: "context", check_key: "market_research_context" }), "evidence"],
      ["research coverage is not a completed regulatory obligation", finding({ kind: "compliance_research_coverage", check_key: "compliance_research_coverage" }), "evidence"],
    ];

    for (const [label, candidate, expected] of cases) {
      expect(assessmentArea({ requirements }, candidate), label).toBe(expected);
    }
  });

  test("keeps same-name news candidates distinct from a negative result and identity gaps", () => {
    const candidate = finding({ kind: "adverse_news", check_key: "adverse_news", status: "unresolved", explanation: "同名报道 · 2 条待核对。" });
    expect(getFindingPresentation(candidate).state).toBe("flagged");
    expect(getFindingPresentation({ ...candidate, status: "met", explanation: "未发现同名报道，返回 0 条记录。" }).clean).toBe(true);
    expect(getFindingPresentation(finding({ kind: "identity", check_key: "counterparty_identity", status: "unresolved", explanation: "请提供注册编号或 LEI。" })).state).toBe("needs_info");
  });

  test("groups risk rows without hiding flagged findings behind an accepted packet exception", () => {
    const news = finding({
      id: "flagged-news",
      kind: "adverse_news",
      check_key: "adverse_news",
      status: "unresolved",
      explanation: "发现候选匹配，需要确认是否为同一主体。",
    });
    const identity = finding({
      id: "identity-gap",
      kind: "identity",
      check_key: "counterparty_identity",
      status: "unresolved",
      explanation: "请提供注册编号或 LEI。",
    });
    const groups = getAssessmentGroups(
      deal([], [news, identity]),
      quotePacket({ finding_id: news.id, checklist_status: "approved_to_proceed", exception: "同名主体，继续推进" }),
      "risks",
    );

    expect(groups.all.map(row => row.finding.id)).toEqual(["flagged-news", "identity-gap"]);
    expect(groups.main.map(row => row.finding.id)).toEqual(["flagged-news"]);
    expect(groups.incomplete.map(row => row.finding.id)).toEqual(["identity-gap"]);
    expect(groups.clean).toEqual([]);
  });

  test("keeps six regulatory follow-ups pending while completed EORI and coverage stay out of the main list", () => {
    const regulatory = Array.from({ length: 6 }, (_, index) => finding({
      id: `regulatory-${index}`,
      kind: "compliance_discovery_followup",
      check_key: `compliance_catalogue_${index}`,
      status: "unresolved",
      explanation: "待确认产品法规适用范围及补充资料。",
    }));
    const eori = finding({
      id: "completed-eori",
      kind: "buyer_import_clearance",
      check_key: "market_import_clearance",
      status: "met",
      explanation: "EORI 已确认。",
    });
    const duplicateImport = finding({
      id: "legacy-import",
      kind: "import",
      check_key: "market_import",
      status: "not_applicable",
    });
    const coverage = finding({
      id: "research-coverage",
      kind: "context",
      check_key: "compliance_research_coverage",
      status: "met",
    });
    const groups = getAssessmentGroups(deal([], [...regulatory, eori, duplicateImport, coverage]), null, "compliance");

    expect(groups.main.map(row => row.finding.id)).toEqual(regulatory.map(row => row.id));
    expect(groups.clean.map(row => row.finding.id)).toEqual([eori.id]);
    expect(groups.all.map(row => row.finding.id)).toEqual([...regulatory.map(row => row.id), eori.id]);
  });

  test("counts product, risk, and compliance attention without double-counting linked requirements", () => {
    const productMet = requirement({ id: "product-met" });
    const productNotMet = requirement({ id: "product-not-met" });
    const proposed = requirement({ id: "product-proposed", review_status: "proposed" });
    const stale = requirement({ id: "product-stale" });
    const retired = requirement({ id: "product-retired", review_status: "retired" });
    const notApplicable = requirement({ id: "product-na", applicability: "not_applicable" });
    const productFindings = [
      finding({ id: "finding-met", requirement_id: productMet.id }),
      finding({ id: "finding-not-met", requirement_id: productNotMet.id, status: "not_met" }),
      finding({ id: "finding-stale", requirement_id: stale.id, freshness: "stale" }),
      finding({ id: "unlinked-product-gap", kind: "fit", status: "not_met" }),
    ];
    const riskFindings = [
      finding({ id: "flagged-news", kind: "adverse_news", check_key: "adverse_news", status: "unresolved", explanation: "发现候选匹配。" }),
      finding({ id: "identity-gap", kind: "identity", check_key: "counterparty_identity", status: "unresolved", explanation: "请提供注册编号。" }),
    ];
    const complianceFindings = Array.from({ length: 6 }, (_, index) => finding({
      id: `compliance-${index}`,
      kind: "compliance_discovery_followup",
      check_key: `compliance_catalogue_${index}`,
      status: "unresolved",
      explanation: "待确认产品法规适用范围及补充资料。",
    }));
    const eori = finding({ id: "eori", kind: "buyer_import_clearance", check_key: "market_import_clearance", status: "met" });
    const coverage = finding({ id: "coverage", kind: "context", check_key: "compliance_research_coverage", status: "met" });
    const duplicateImport = finding({ id: "legacy-import", kind: "import", check_key: "market_import", status: "not_applicable" });
    const mixedDeal = deal(
      [productMet, productNotMet, proposed, stale, retired, notApplicable],
      [...productFindings, ...riskFindings, ...complianceFindings, eori, coverage, duplicateImport],
    );

    expect(getAssessmentCounts(deal([productMet], [productFindings[0]]), null)).toEqual({
      pendingRequirements: 0,
      pendingRisks: 0,
      pendingCompliance: 0,
      requirementTotal: 1,
    });
    expect(getAssessmentCounts(mixedDeal, quotePacket({ finding_id: riskFindings[0].id, checklist_status: "approved_to_proceed" }))).toEqual({
      pendingRequirements: 4,
      pendingRisks: 1,
      pendingCompliance: 6,
      requirementTotal: 4,
    });
  });

  test("maps shared evidence only to actual current sections", () => {
    const sharedEvidence = "evidence-shared";
    const requirements = [requirement({ clause_evidence_id: sharedEvidence })];
    const currentFindings = [
      finding({ id: "requirement-finding", requirement_id: "requirement-1" }),
      finding({ id: "risk-finding", kind: "adverse_news", check_key: "adverse_news", evidence_ids: [sharedEvidence] }),
      finding({ id: "compliance-finding", kind: "buyer_import_clearance", check_key: "market_import_clearance", evidence_ids: [sharedEvidence] }),
      finding({ id: "context-finding", kind: "context", check_key: "market_research_context", evidence_ids: [sharedEvidence] }),
      finding({ id: "historic-finding", kind: "adverse_news", check_key: "adverse_news", evidence_ids: [sharedEvidence], is_current: false }),
      finding({ id: "unlinked-finding", kind: "adverse_news", check_key: "adverse_news", evidence_ids: ["evidence-unlinked"] }),
    ];

    expect(evidenceAreas(deal(requirements, currentFindings), [sharedEvidence])).toEqual([
      "requirements",
      "risks",
      "compliance",
    ]);
    expect(evidenceAreas(deal([], [currentFindings[4]]), [sharedEvidence])).toEqual([]);
    expect(evidenceAreas(deal([], [currentFindings[5]]), [sharedEvidence])).toEqual([]);
  });

  test("uses structured observations and never manufactures a measurement", () => {
    expect(requirementObservation(finding({
      comparison: { operator: "gte", observed: "258", required: "250", unit: "mm" },
    }))).toBe("实测 258 mm");

    const missingObservation = finding({
      comparison: { operator: "gte", observed: null, required: "250", unit: "mm" },
      explanation: "已满足要求",
    });
    expect(requirementObservation(missingObservation)).toBe("已满足要求");
    expect(requirementObservation(missingObservation)).not.toContain("258");
    expect(requirementObservation(finding({ comparison: null, explanation: "已满足要求" }))).toBe("已满足要求");
  });

  test("normalizes and bounds concise text", () => {
    expect(conciseText("  alpha\n beta\tgamma  ", 10)).toBe("alpha beta…");
    expect(conciseText("short", 100)).toBe("short");
    expect(conciseText(null, 10)).toBe("");
  });
});
