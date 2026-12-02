import type { components } from "@/lib/generated/api";
import type { DealDetail, Finding, Requirement } from "@/lib/product-api/types";
import { getFindingPresentation } from "@/lib/twin-panel-presentation";

export type AssessmentArea = "requirements" | "risks" | "compliance" | "evidence";
export type AssessmentSection = Exclude<AssessmentArea, "evidence">;

type QuotePacket = components["schemas"]["QuotePacket"];
type QuotePacketItem = components["schemas"]["QuotePacketItem"];
type FindingDisplay = ReturnType<typeof getFindingPresentation>;

export type AssessmentRow = {
  finding: Finding;
  item: QuotePacketItem | undefined;
  display: FindingDisplay;
};

export type AssessmentGroups = {
  all: AssessmentRow[];
  main: AssessmentRow[];
  clean: AssessmentRow[];
  incomplete: AssessmentRow[];
};

export type AssessmentCounts = {
  pendingRequirements: number;
  pendingRisks: number;
  pendingCompliance: number;
  requirementTotal: number;
};

export function assessmentArea(deal: Pick<DealDetail, "requirements">, finding: Finding): AssessmentArea {
  if (["hualan_elbe_demo_profile", "market_research_context", "compliance_research_coverage"].includes(finding.check_key)) return "evidence";
  if (deal.requirements.some(item => item.id === finding.requirement_id) || finding.kind === "fit") return "requirements";
  if (finding.check_key.startsWith("market_") || finding.check_key.startsWith("compliance_") ||
      finding.check_key === "p100_market_requirements" ||
      ["import", "export", "buyer_import_clearance", "seller_import_clearance", "supplier_compliance_evidence", "compliance_discovery_followup"].includes(finding.kind)) return "compliance";
  return "risks";
}

export function findingEvidenceIds(finding: Finding): string[] {
  return Array.from(new Set([...(finding.evidence_ids ?? []),
    ...[finding.provider_response_evidence_id, finding.zhihu_discovery_evidence_id, finding.zhihu_search_evidence_id]
      .filter((id): id is string => Boolean(id))]));
}

function isRequirementFinding(deal: Pick<DealDetail, "requirements">, finding: Finding) {
  return deal.requirements.some(requirement => requirement.id === finding.requirement_id);
}

function isLegacyMarketImportDuplicate(deal: Pick<DealDetail, "findings">, finding: Finding) {
  return finding.check_key === "market_import" && finding.status === "not_applicable" &&
    deal.findings.some(item => item.is_current && ["market_import_clearance", "market_import_research"].includes(item.check_key));
}

function isBackgroundRow(row: AssessmentRow) {
  return row.display.state === "not_applicable" || row.display.state === "reference";
}

function flaggedFirst(rows: AssessmentRow[]) {
  return [...rows].sort((a, b) => Number(b.display.state === "flagged") - Number(a.display.state === "flagged"));
}

export function getAssessmentGroups(
  deal: Pick<DealDetail, "requirements" | "findings">,
  packet: QuotePacket | null | undefined,
  section: AssessmentSection,
): AssessmentGroups {
  const packetByFinding = new Map(packet?.items.map(item => [item.finding_id, item]));
  const all = deal.findings
    .filter(finding => finding.is_current && !isRequirementFinding(deal, finding) &&
      assessmentArea(deal, finding) === section && !isLegacyMarketImportDuplicate(deal, finding))
    .map(finding => {
      const item = packetByFinding.get(finding.id);
      return { finding, item, display: getFindingPresentation(finding, item) };
    });
  const visible = all.filter(row => !isBackgroundRow(row));
  const clean = visible.filter(row => row.display.clean);
  const incomplete = section === "risks"
    ? visible.filter(row => !row.display.clean && row.display.state !== "flagged")
    : [];
  const main = section === "risks"
    ? visible.filter(row => row.display.state === "flagged")
    : visible.filter(row => !row.display.clean);

  return {
    all: flaggedFirst(all),
    main: flaggedFirst(main),
    clean: flaggedFirst(clean),
    incomplete: flaggedFirst(incomplete),
  };
}

function isRequirementHistory(requirement: Requirement) {
  return ["rejected", "retired", "superseded"].includes(requirement.review_status);
}

function isVisibleRequirement(requirement: Requirement) {
  return requirement.applicability !== "not_applicable" && !isRequirementHistory(requirement);
}

function currentFindingForRequirement(deal: Pick<DealDetail, "findings">, requirementId: string) {
  return deal.findings.find(finding => finding.is_current && finding.requirement_id === requirementId);
}

export function getAssessmentCounts(
  deal: Pick<DealDetail, "requirements" | "findings">,
  packet?: QuotePacket | null,
): AssessmentCounts {
  const visibleRequirements = deal.requirements.filter(isVisibleRequirement);
  const productPending = visibleRequirements.filter(requirement =>
    requirementVerdict(requirement, currentFindingForRequirement(deal, requirement.id)) !== "met");
  const requirementRows = getAssessmentGroups(deal, packet, "requirements").main;
  const nonRequirementPendingIds = new Set(requirementRows.map(row => row.finding.id));
  return {
    pendingRequirements: productPending.length + nonRequirementPendingIds.size,
    pendingRisks: getAssessmentGroups(deal, packet, "risks").main.length,
    pendingCompliance: getAssessmentGroups(deal, packet, "compliance").main.length,
    requirementTotal: visibleRequirements.length,
  };
}

export function evidenceAreas(deal: Pick<DealDetail, "requirements" | "findings">, ids: string[]): AssessmentArea[] {
  const clauses = new Set(deal.requirements.filter(item => item.clause_evidence_id && ids.includes(item.clause_evidence_id)).map(item => item.id));
  const areas = new Set<AssessmentArea>();
  if (clauses.size) areas.add("requirements");
  for (const finding of deal.findings) {
    if (finding.is_current && (findingEvidenceIds(finding).some(id => ids.includes(id)) ||
        Boolean(finding.requirement_id && clauses.has(finding.requirement_id)))) areas.add(assessmentArea(deal, finding));
  }
  return (["requirements", "risks", "compliance"] as const).filter(area => areas.has(area));
}

export function requirementVerdict(requirement: Requirement, finding?: Finding): "met" | "unmet" | "unknown" {
  if (requirement.applicability !== "applicable" || !["accepted", "legacy"].includes(requirement.review_status) ||
      !finding?.is_current || finding.freshness !== "current") return "unknown";
  return finding.status === "met" ? "met" : finding.status === "not_met" ? "unmet" : "unknown";
}

export function conciseText(value: string | null | undefined, limit = 150): string {
  const text = value?.replace(/\s+/g, " ").trim() ?? "";
  return text.length > limit ? text.slice(0, limit).trimEnd() + "…" : text;
}

export function requirementObservation(finding?: Finding): string {
  if (!finding) return "尚无核验依据";
  if (finding.comparison?.observed != null) return "实测 " + finding.comparison.observed + (finding.comparison.unit ? " " + finding.comparison.unit : "");
  // Retain the recorded observation; never manufacture a measurement from a verdict.
  return conciseText(finding.explanation.split(/[，。；\n]/)[0], 70) || "尚无核验结果";
}

export function complianceTitle(finding: Finding, fallback: string): string {
  if (finding.check_key === "market_import_clearance") return "进口申报主体及 EORI";
  if (finding.check_key === "market_export") return "出口限制核对";
  if (finding.check_key === "compliance_scope_confirmation") return "合规适用范围";
  if (finding.check_key.startsWith("compliance_catalogue_")) {
    const title = finding.explanation.split(/[｜|]/)[0].trim();
    return ({ "机械产品符合性": "机械产品法规适用性", "现行机械指令及声明": "符合性声明与技术文件" } as Record<string, string>)[title] ?? (title || fallback);
  }
  return fallback;
}

export function complianceSummary(finding: Finding, explanation: string): string {
  const detail = explanation.includes("｜") ? explanation.split("｜").slice(1).join("｜") : explanation;
  const category = finding.check_key === "market_export" ? "出口" :
    finding.check_key.startsWith("market_import") ? "进口" :
      finding.check_key.startsWith("compliance_") ? "产品法规" : "";
  // Shorten known check types; keep the full recorded scope in the disclosure.
  const title = explanation.split(/[｜|]/)[0];
  const requested = detail.match(/(?:请(?:补充|确认|提供)|待核对资料：|待补充|待确认)[^。]+/u)?.[0];
  const reason = title === "进出口货物申报" ? "待确认实际货物的申报安排" :
    title === "机械产品符合性" ? "待确认首次投放欧盟市场日期" :
    title === "现行机械指令及声明" ? "待补声明、使用说明及技术文件" : requested;
  const owner = detail.match(/责任方：[\s]*([^。]+)/)?.[1];
  return [category, owner, conciseText(reason ?? detail.split(/[。\n]/)[0], 62)].filter(Boolean).join(" · ");
}
