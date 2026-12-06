"use client";

import Image from "next/image";
import { useEffect, useState, type ReactNode } from "react";

import { Dropdown } from "@/components/dropdown";
import { RegionLabel } from "@/components/region-label";
import { regionCode, regionLabel } from "@/lib/display-format";
import { Button, Icon, StatusPill, formatDate, fieldClass } from "@/components/ui";
import { actionSection, displayActionText, displayBusinessText } from "@/lib/deal-presentation";
import type { components } from "@/lib/generated/api";
import { peekApiRead, productApi } from "@/lib/product-api/client";
import type { Action, Capability, DealDetail, Evidence, Finding, ProductSummary, Requirement, RequirementReview } from "@/lib/product-api/types";

import { getFindingTitle } from "@/lib/twin-panel-presentation";
import { assessmentArea, complianceTitle, conciseText, evidenceAreas, findingEvidenceIds, getAssessmentCounts, getAssessmentGroups, requirementObservation, requirementVerdict } from "@/lib/twin-overview-assessment";

import { BuyerClearanceEmail } from "@/components/buyer-clearance-email";
import { TwinDocumentReview } from "@/components/twin-document-review";

import styles from "./twin-detail-sections.module.css";

function OverviewRiskNewsSummary({ search, onEvidence }: {
  search: components["schemas"]["NewsSearch"]; onEvidence: (id: string) => void;
}) {
  const scope = [
    search.subject && `检索对象 · ${search.subject}`,
    search.completed_queries != null && search.total_queries != null &&
      `完成 ${search.completed_queries}/${search.total_queries} 项检索`,
  ].filter(Boolean).join("　");
  if (!scope && !search.leads.length) return null;
  return <section className={styles.newsSummary} aria-label="知乎检索摘要">
    {scope && <p className={styles.newsScope}>{scope}</p>}
    {search.leads.length > 0 && <>
      <ul className={styles.newsLeads}>
        {search.leads.map(lead => <li key={lead.evidence_id} className={styles.newsLead}>
          {lead.publisher && <span className={styles.newsPublisher}>{lead.publisher}</span>}
          <button type="button" className={styles.newsLink}
            onClick={() => onEvidence(lead.evidence_id)}>{lead.title_zh ?? lead.title}</button>
          {(lead.excerpt_zh ?? lead.excerpt) &&
            <p className={styles.newsExcerpt}>{lead.excerpt_zh ?? lead.excerpt}</p>}
        </li>)}
      </ul>
      <p className={styles.newsNote}>以上为来源摘录及译文。点击标题查看原文。</p>
    </>}
  </section>;
}

type ReviewInput = Omit<RequirementReview, "base_revision">;
type ReviewRequirement = (requirement: Requirement, review: ReviewInput) => Promise<boolean>;

type TwinSectionName = "requirements" | "risks" | "compliance" | "evidence" | "actions";
type ActionContext = "requirements" | "risks" | "compliance" | "evidence" | "commercial";
type QuotePacket = components["schemas"]["QuotePacket"];

export type TwinSectionProps = {
  section: TwinSectionName;
  initialFinding?: string;
  deal: DealDetail;
  packet?: QuotePacket | null;
  busyAction: string | null;
  capabilities: Capability[];
  onEvidence: (id: string) => void;
  onDocument: (versionId: string) => void;
  onUpload: (actionId?: string) => void;
  nativeEvidence: boolean;
  reviewDocumentId: string | null;
  onSelectDocumentReview: (id: string | null) => void;
  onReviewDocument: (id: string, decision: "accept" | "reject", referenceId?: string, units?: number, reason?: string) => void;
  onResolve: (action: Action, command: "acknowledge" | "dismiss") => void;
  onReviewRequirement: ReviewRequirement;
  onEvaluateRequirement: (id: string) => void;
  onShowReviews: () => void;
  evidenceReview?: ReactNode;
};

const sectionCopy: Record<TwinSectionName, { title: string }> = {
  requirements: { title: "产品适配" },
  risks: { title: "风险" },
  compliance: { title: "合规" },
  evidence: { title: "证据档案" },
  actions: { title: "下一步行动" },
};

const findingKindLabels: Record<string, string> = {
  requirement: "要求核验",
  screening: "交易方筛查",
  identity: "身份核实",
  fit: "商业匹配",
  commercial: "商业条款",
  adverse_news: "知乎负面新闻 · 买方企业",
  people_adverse_news: "知乎负面新闻 · 买方联系人",
  export: "出口合规",
  import: "进口合规",
};

const screeningKey = "counterparty_screening";
const personScreeningKey = "counterparty_person_screening";
const screeningKeys = new Set([screeningKey, personScreeningKey]);
const newsKeys = new Set(["adverse_news", "people_adverse_news"]);
const euMarkets = new Set(["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE", "EU"]);
const screeningDateFormatter = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "medium",
});

function applicabilityLabel(value: Requirement["applicability"]) {
  if (value === "applicable") return "适用";
  if (value === "unresolved") return "适用性待确认";
  return "不适用";
}

function reviewLabel(value: Requirement["review_status"]) {
  if (value === "accepted") return "已接受";
  if (value === "proposed") return "待审核";
  if (value === "legacy") return "沿用历史要求";
  if (value === "retired") return "已停用";
  if (value === "rejected") return "已拒绝";
  return "已被替代";
}

const sourceSystemLabels: Record<string, string> = {
  eu_trade: "欧盟贸易资料",
  china_customs: "中国海关",
  zhihu_global_search: "知乎全球检索",
  zhihu_global: "知乎全球检索",
  feishu: "飞书记录",
  opensanctions: "OpenSanctions",
  product_document: "产品文档",
  product_catalog: "产品目录",
  synthetic_fixture: "演练资料",
  synthetic_demo: "演练资料",
  zhihu: "知乎记录",
};

function sourceSystemLabel(sourceSystem: string) {
  return sourceSystemLabels[sourceSystem] ?? sourceSystem.replace(/[_-]+/g, " ");
}

function documentSourceLabel(deal: DealDetail, evidenceId: string) {
  const document = documentForEvidence(deal, evidenceId);
  const title = document?.title.trim();
  return title ? `${title}摘录` : undefined;
}

function documentForEvidence(deal: DealDetail, evidenceId: string) {
  return deal.documents.find((item) => [
    item.id,
    item.latest_version.id,
    item.latest_version.source_snapshot_id,
  ].includes(evidenceId));
}

function findingSourceLabel(finding: Finding, requirement?: Requirement) {
  if (requirement?.rule_type === "documented_minimum_performance") return "性能测试依据";
  if (requirement?.rule_type === "minimum_flow") return "产品规格摘录";
  if (requirement?.rule_type === "document_language") return "安装手册摘录";
  if (requirement?.rule_type === "model_test_coverage") return "型号测试报告";
  if (finding.kind === "screening") return "筛查记录";
  if (finding.kind === "adverse_news" || finding.kind === "people_adverse_news") return "知乎检索记录";
  if (finding.kind === "supplier_compliance_evidence") return "合规资料摘录";
  if (finding.kind === "fit") return "匹配判断依据";
  return "核验依据";
}

function evidenceReferenceLabel(deal: DealDetail, evidenceId: string) {
  const requirement = deal.requirements.find((item) => item.clause_evidence_id === evidenceId);
  if (requirement) return "买方要求原文";

  const documentLabel = documentSourceLabel(deal, evidenceId);
  if (documentLabel) return documentLabel;

  const finding = deal.findings.find((item) =>
    item.evidence_ids?.includes(evidenceId) ||
    item.provider_response_evidence_id === evidenceId ||
    item.zhihu_discovery_evidence_id === evidenceId ||
    item.zhihu_search_evidence_id === evidenceId,
  );
  if (finding) {
    if (finding.provider_response_evidence_id === evidenceId) return "查看核验记录";
    if (finding.zhihu_discovery_evidence_id === evidenceId) return "知乎来源";
    if (finding.zhihu_search_evidence_id === evidenceId) return "知乎检索记录";
    return findingSourceLabel(finding, finding.requirement_id
      ? deal.requirements.find((item) => item.id === finding.requirement_id)
      : undefined);
  }

  const provenance = deal.provenance.find((item) => item.source_snapshot_id === evidenceId);
  if (provenance) {
    const label = sourceSystemLabel(provenance.source_system);
    return provenance.provenance === "synthetic" ? `${label}（示例）` : `${label}记录`;
  }
  return "相关证据摘录";
}

function findingForRequirement(deal: DealDetail, requirementId: string) {
  return deal.findings.find((finding) => finding.is_current && finding.requirement_id === requirementId);
}

function findingPanel(deal: DealDetail, finding: Finding) {
  return assessmentArea(deal, finding);
}

function currentFinding(deal: DealDetail, target: string | undefined) {
  return deal.findings.find(item => item.is_current && (item.id === target || item.check_key === target));
}

export function sectionForFinding(deal: DealDetail, target: string | undefined) {
  const finding = currentFinding(deal, target);
  if (finding) return findingPanel(deal, finding);
  if (deal.requirements.some(item => item.id === target)) return "requirements";
  if (target === "market_import" || target === "market_export") return "compliance";
  if (target === "counterparty_identity" || target === "counterparty_screening" ||
      target === "counterparty_person_screening") return "risks";
}

function isRequirementHistory(requirement: Requirement) {
  return ["rejected", "retired", "superseded"].includes(requirement.review_status);
}

export function citedEvidenceIds(deal: DealDetail) {
  return Array.from(new Set([
    ...deal.findings.flatMap((finding) => [...(finding.evidence_ids ?? []), ...[finding.provider_response_evidence_id, finding.zhihu_discovery_evidence_id, finding.zhihu_search_evidence_id].filter((id): id is string => Boolean(id))]),
    ...deal.requirements.flatMap((requirement) => requirement.clause_evidence_id ? [requirement.clause_evidence_id] : []),
  ]));
}

export type EvidenceSource = {
  key: string;
  title: string;
  kind: string;
  icon: "file" | "link";
  ids: string[];
  document?: DealDetail["documents"][number];
};

export type EvidenceMetadata = Pick<Evidence, "id" | "provenance" | "document_version_id">;

export function documentReviewContext(deal: DealDetail, evidenceIds: string[]) {
  const linked = deal.findings.filter(finding => finding.is_current && finding.evidence_ids?.some(id => evidenceIds.includes(id)));
  return {
    hasQuantityRule: deal.requirements.some(requirement => requirement.rule_type === "minimum_quantity"),
    packing: linked.some(finding => finding.kind === "supplier_compliance_evidence"),
    measurement: linked.some(finding => deal.requirements.some(requirement => requirement.id === finding.requirement_id && requirement.rule_type === "documented_minimum_performance")),
  };
}


function sourceUrlKey(value: string | null | undefined) {
  return value?.replace(/#.*$/, "") || undefined;
}

export function evidenceSources(deal: DealDetail, resolved: Map<string, EvidenceMetadata>): EvidenceSource[] {
  const sources = new Map<string, EvidenceSource>();
  const documentsByUrl = new Map(deal.documents.flatMap(document => {
    const url = sourceUrlKey(document.latest_version.provenance.source_url);
    return url ? [[url, document] as const] : [];
  }));
  for (const document of deal.documents) {
    sources.set("document:" + document.id, {
      key: "document:" + document.id, title: document.title, kind: "PDF", icon: "file", ids: [], document,
    });
  }
  for (const id of citedEvidenceIds(deal)) {
    const evidence = resolved.get(id);
    const provenance = evidence?.provenance ?? deal.provenance.find(item => item.source_snapshot_id === id);
    const url = sourceUrlKey(provenance?.source_url);
    const document = documentForEvidence(deal, id) ??
      deal.documents.find(item => item.latest_version.id === evidence?.document_version_id ||
        item.latest_version.source_snapshot_id === provenance?.source_snapshot_id) ??
      (url ? documentsByUrl.get(url) : undefined);
    const key = document ? "document:" + document.id
      : url ? "url:" + url : provenance?.external_id
        ? "source:" + provenance.source_system + ":" + provenance.external_id : "evidence:" + id;
    const finding = deal.findings.find(item => item.is_current && (
      item.evidence_ids?.includes(id) || item.provider_response_evidence_id === id ||
      item.zhihu_discovery_evidence_id === id || item.zhihu_search_evidence_id === id
    ));
    const clauses = deal.requirements.filter(item => item.clause_evidence_id === id);
    const title = finding && !finding.requirement_id
      ? findingTitle(deal, finding).replace(/记录$/, "") + "记录" : clauses.length === 1
        ? "买方要求 · " + clauses[0].label : clauses.length > 1
          ? "买方要求记录" : evidenceReferenceLabel(deal, id).replace(/^查看/, "");
    const source = sources.get(key) ?? {
      key, title: document?.title ?? title,
      kind: document ? "PDF" : provenance?.source_system === "compliance_reference" ? "合规参考"
        : provenance ? sourceSystemLabel(provenance.source_system) : "核验来源",
      icon: url ? "link" as const : "file" as const, ids: [], document,
    };
    if (!source.ids.includes(id)) source.ids.push(id);
    sources.set(key, source);
  }
  for (const source of sources.values()) {
    if (!source.ids.length && source.document) source.ids.push(source.document.id);
  }
  return Array.from(sources.values());
}

export function getTwinOverviewCounts(deal: DealDetail, packet?: QuotePacket | null, screeningTasks?: Record<string, string>) {
  const { pendingRequirements, pendingCompliance } = getAssessmentCounts(deal, packet);
  const riskGroups = getAssessmentGroups(deal, packet, "risks");
  const pendingRiskRows = riskGroups.all.filter(({ display }) => !display.clean &&
    display.state !== "not_applicable" && display.state !== "reference").length;
  const hasCompanyScreening = deal.findings.some((finding) => finding.is_current && finding.check_key === screeningKey);
  const hasPersonScreening = deal.findings.some((finding) => finding.is_current && finding.check_key === personScreeningKey);
  const missingScreens = screeningTasks ? Object.values(screeningTasks).filter(check => !deal.findings.some(finding => finding.is_current && finding.check_key === check)).length : (hasCompanyScreening && !hasPersonScreening ? 1 : 0);
  const pendingRisks = pendingRiskRows + missingScreens;
  const metadata = new Map<string, EvidenceMetadata>(deal.evidence_sources?.map(item => [item.id, item]) ?? []);
  return {
    pendingRequirements,
    pendingRisks,
    pendingCompliance,
    sources: evidenceSources(deal, metadata).length,
  };
}

export type TwinOverviewCounts = ReturnType<typeof getTwinOverviewCounts>;

function SourceButton({ id, label = "查看证据摘录", icon = "quote", onClick }: { id: string; label?: string; icon?: string; onClick: (id: string) => void }) {
  return <button type="button" className={styles.sourceButton} onClick={() => onClick(id)}><Icon name={icon} size={13} />{label}</button>;
}

function PanelMark({ icon, state, light, children }: { icon: string | null; state?: string; light?: boolean; children?: ReactNode }) {
  return <span className={styles.panelMark} data-state={state} data-panel-icon={icon ?? "none"} data-light={light || undefined} aria-hidden="true">
    {children ?? (icon === "flag" ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 21V4m0 0c5-5 9 5 14 0v10c-5 5-9-5-14 0" />
    </svg> : icon === "clipboard" ? <svg width="22" height="24" viewBox="0 0 24 26" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M8 4H5a2 2 0 0 0-2 2v17a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-3"/><rect x="8" y="2" width="8" height="5" rx="1.5"/><path d="M7 12h10M7 16h10M7 20h7"/></svg> : icon ? <Icon name={icon} size={18} stroke={1.5} /> : null)}
  </span>;
}

function PanelToggle({ id, title, description, icon, mark, light, state, status, expanded, onToggle, children }: {
  id: string; title: string; description?: string | null; icon: string | null; state?: string;
  mark?: ReactNode; light?: boolean; status?: ReactNode; expanded: boolean; onToggle: () => void; children?: ReactNode;
}) {
  return <div className={styles.panelRow}>
    <button type="button" className={styles.panelToggle} data-panel-toggle aria-expanded={expanded}
      aria-controls={id} onClick={onToggle}>
      <PanelMark icon={mark ? null : icon} light={light} state={state}>{mark}</PanelMark>
      <span className={styles.panelLabel}><strong>{title}</strong>{description ? <small>{description}</small> : null}</span>
      {status ? <span className={styles.panelState} data-state={state}>{status}</span> : null}
      <span className={styles.panelChevron}><Icon name="chevron" size={16} stroke={1.5} /></span>
    </button>
    {children ? <div className={styles.panelActions}>{children}</div> : null}
  </div>;
}

function EmptySection({ icon, children }: { icon: string; children: string }) {
  return <div className={styles.panelEmpty}><Icon name={icon} size={19} /><p>{children}</p></div>;
}

function isOpenContextAction(deal: DealDetail, action: Action, context: ActionContext, nativeEvidence: boolean) {
  if (action.state !== "open" || actionSection(deal, action) !== context) return false;
  const finding = deal.findings.find(item => item.id === action.finding_id && item.is_current);
  const requirement = deal.requirements.find(item => item.id === finding?.requirement_id);
  if (context === "requirements" && requirement && (action.allowed_commands.includes("supply_evidence")
    || canEvaluateRequirement(requirement, nativeEvidence))) return false;
  return action.allowed_commands.length > 0;
}

function canEvaluateRequirement(requirement: Requirement, nativeEvidence: boolean) {
  return nativeEvidence && requirement.applicability !== "not_applicable" &&
    requirement.review_status !== "proposed" && !isRequirementHistory(requirement) &&
    ["buyer_document", "documented_minimum_performance"].includes(requirement.rule_type ?? "");
}

export type ContextualActionsProps = Pick<TwinSectionProps, "deal" | "busyAction" | "capabilities" | "nativeEvidence" | "onUpload" | "onResolve"> & {
  context: ActionContext;
};

export function ContextualActions({ deal, busyAction, capabilities, nativeEvidence, onUpload, onResolve, context }: ContextualActionsProps) {
  const hasOpenActions = deal.actions.some(action => isOpenContextAction(deal, action, context, nativeEvidence));
  if (!hasOpenActions) return null;

  const headingId = `${context}-contextual-actions-heading`;
  return <div className={styles.contextualActions} aria-labelledby={headingId}>
    <div className={styles.subheading}><h3 id={headingId}>待处理事项</h3></div>
    <ActionsSection
      deal={deal}
      busyAction={busyAction}
      capabilities={capabilities}
      nativeEvidence={nativeEvidence}
      onUpload={onUpload}
      onResolve={onResolve}
      context={context}
      showCompleted={false}
    />
  </div>;
}

function PurchaseSchedule({ deal, onEvidence }: Pick<TwinSectionProps, "deal" | "onEvidence">) {
  const [products, setProducts] = useState<ProductSummary[]>(() => peekApiRead("getKnowledge")?.products ?? []);
  useEffect(() => {
    let active = true;
    void productApi.getKnowledge().then(result => { if (active) setProducts(result.products); }).catch(() => {});
    return () => { active = false; };
  }, []);
  const skuKey = (sku: string) => sku.trim().replace(/[‐‑–—]/g, "-").toUpperCase();
  const names = new Map(products.filter(product => product.manufacturer_company_id === deal.manufacturer.id)
    .map(product => [skuKey(product.sku), product.name]));
  if (deal.product && !names.has(skuKey(deal.product.sku))) names.set(skuKey(deal.product.sku), deal.product.name);
  return <section className={styles.purchaseSummary} aria-label="采购明细">
    <h3>采购明细</h3>
    <ul>
      {deal.purchase_schedule?.map((item, index) => <li key={`${item.evidence_id}:${index}`} className={styles.purchaseItem}>
        <span className={styles.purchaseModel}>
          <span>{item.model} × {item.quantity} {/^units?$/i.test(item.unit) ? "件" : item.unit}</span>
          {names.get(skuKey(item.model)) ? <small>{names.get(skuKey(item.model))}</small> : null}
        </span>
        <button type="button" className={styles.purchaseLink} onClick={() => void onEvidence(item.evidence_id)}>采购原文 <Icon name="arrow" size={16} /></button>
      </li>)}
    </ul>
  </section>;
}

export function TwinSection({
  section, deal, busyAction, capabilities, onEvidence, onDocument, onUpload, onResolve,
  onReviewRequirement, onEvaluateRequirement, onShowReviews, nativeEvidence, reviewDocumentId, evidenceReview,
  onSelectDocumentReview, onReviewDocument, initialFinding, packet,
}: TwinSectionProps) {
  const copy = sectionCopy[section];
  const [sourceCount, setSourceCount] = useState<number | null>(null);
  const claimsReady = !nativeEvidence && deal.active_jobs.some((job) => job.status === "needs_review");
  const canUpload = deal.status === "active" && capabilities.includes("evidence_upload") && deal.allowed_commands.includes("upload_evidence");
  const canReview = deal.status === "active" && capabilities.includes("fact_review") && deal.allowed_commands.includes("review");

  return <section className={`${styles.section} ${section !== "actions" ? styles.assessment : ""}`} data-assessment={section} aria-labelledby={`${section}-heading`}>
    <div className={styles.heading}>
      <div className={styles.headingText}>
        <h2 id={`${section}-heading`} className={styles.title}>
          <span className={styles.headingIcon}><Icon name={{ requirements: "cube", risks: "warning", compliance: "shield", evidence: "layers", actions: "arrow" }[section]} size={36} /></span>
          {copy.title}
          {section === "evidence" && sourceCount !== null ? <span className={styles.headerMeta}>{sourceCount} 个来源</span> : null}
        </h2>
      </div>
      {section === "evidence" && nativeEvidence && canUpload ? <button type="button" className={styles.panelAction} disabled={busyAction !== null} onClick={() => onUpload()}><Icon name="upload" size={14} />上传 PDF</button> : null}
      {section === "evidence" && claimsReady && canReview ? <button type="button" className={styles.panelAction} onClick={onShowReviews}><Icon name="shield" size={14} />打开事实复核</button> : null}
    </div>
    <div className={styles.content} data-assessment-scroll={section !== "actions" ? "" : undefined}>
      {section === "requirements" && Boolean(deal.purchase_schedule?.length) &&
        <PurchaseSchedule deal={deal} onEvidence={onEvidence} />}
      {section === "requirements" ? <RequirementsSection key={"requirements:" + (initialFinding ?? "")} deal={deal} busyAction={busyAction} capabilities={capabilities} onEvidence={onEvidence} onReview={onReviewRequirement} onUpload={onUpload} onEvaluate={onEvaluateRequirement} nativeEvidence={nativeEvidence} canUpload={canUpload} initialFinding={initialFinding} /> : null}
      {section === "requirements" || section === "risks" || section === "compliance" ? (
        <FindingCards key={"findings:" + (initialFinding ?? "")} deal={deal} packet={packet} onEvidence={onEvidence} initialFinding={initialFinding} section={section} busyAction={busyAction} capabilities={capabilities} onUpload={onUpload} onResolve={onResolve} />
      ) : null}
      {section === "evidence" ? (
        <EvidenceSection
          onSourceCount={setSourceCount}
          deal={deal}
          nativeEvidence={nativeEvidence}
          canReview={canReview}
          busyAction={busyAction}
          reviewDocumentId={reviewDocumentId}
          onEvidence={onEvidence}
          onDocument={onDocument}
          onSelectDocumentReview={onSelectDocumentReview}
          onReviewDocument={onReviewDocument}
        />
      ) : null}
      {section === "actions" ? <ActionsSection deal={deal} busyAction={busyAction} capabilities={capabilities} nativeEvidence={nativeEvidence} onUpload={onUpload} onResolve={onResolve} /> : null}
      {section === "requirements" || section === "evidence" ? (
        <ContextualActions
          deal={deal}
          busyAction={busyAction}
          capabilities={capabilities}
          nativeEvidence={nativeEvidence}
          onUpload={onUpload}
          onResolve={onResolve}
          context={section}
        />
      ) : null}
      {section === "evidence" ? evidenceReview : null}
    </div>
  </section>;
}

function RequirementsSection({
  deal, busyAction, capabilities, canUpload, nativeEvidence, onEvidence, onReview, onUpload, onEvaluate, initialFinding,
}: {
  deal: DealDetail; busyAction: string | null; capabilities: Capability[]; canUpload: boolean;
  nativeEvidence: boolean; initialFinding?: string; onEvidence: (id: string) => void;
  onReview: ReviewRequirement; onEvaluate: (id: string) => void; onUpload: (id: string) => void;
}) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => {
    const id = currentFinding(deal, initialFinding)?.requirement_id;
    return new Set(id ? [id] : []);
  });
  const canReview = deal.status === "active" && capabilities.includes("fact_review") && deal.allowed_commands.includes("review");
  if (!deal.requirements.length) return <EmptySection icon="file">还没有结构化要求，识别到要求后会出现在这里。</EmptySection>;
  const history = deal.requirements.filter(isRequirementHistory);
  const rows = deal.requirements.filter(item => !isRequirementHistory(item) && item.applicability !== "not_applicable").map(requirement => {
    const finding = findingForRequirement(deal, requirement.id);
    const supported = requirementVerdict(requirement, finding) === "met";
    const needsAttention = !supported && requirement.applicability !== "not_applicable";
    return { requirement, finding, supported, needsAttention };
  }).sort((a, b) => Number(b.needsAttention) - Number(a.needsAttention));

  return <>
    {rows.length ? <div className={styles.requirementTable}>
      <div className={styles.requirementTableHead} aria-hidden="true"><span>我方可提供</span><span>买方要求</span><span /></div>
      <ol className={styles.panelList} data-panel-list="requirements">
      {rows.map(({ requirement, finding, supported, needsAttention }) => {
        const expanded = expandedIds.has(requirement.id);
        const isProposed = requirement.review_status === "proposed";
        const uploadAction = canUpload && finding ? deal.actions.find(action =>
          action.finding_id === finding.id && action.state === "open" && action.allowed_commands.includes("supply_evidence")
        ) : undefined;
        const canEvaluate = canUpload && needsAttention && Boolean(finding) && canEvaluateRequirement(requirement, nativeEvidence);
        const sources = Array.from(new Set([...(requirement.clause_evidence_id ? [requirement.clause_evidence_id] : []), ...(finding?.evidence_ids ?? [])]));
        const state = supported ? "supported" : finding?.status === "not_met" ? "flagged"
          : requirement.applicability === "not_applicable" ? "not_applicable" : "needs_info";
        const status = supported ? undefined : requirement.applicability === "not_applicable" ? "不适用"
          : isProposed ? "待审核" : requirement.applicability === "unresolved" ? "确认适用性"
            : finding && finding.freshness !== "current" ? "需重新核验"
              : finding?.status === "not_met" ? "未满足" : canEvaluate || uploadAction ? "需补资料" : "未确认";
        const comparison = finding?.comparison;
        const explanation = displayActionText(finding?.explanation);
        const label = requirement.label.replace(deal.product?.sku ? deal.product.sku + " · " : "\u0000", "").replace(/water flow/ig, "流量");
        return <li key={requirement.id} className={`${styles.panelItem} ${styles.requirementMatch}`} data-panel-item
          data-requirement-id={requirement.id} data-supported={supported} data-state={state}>
          <button type="button" className={styles.requirementMatchToggle} data-panel-toggle aria-expanded={expanded}
            aria-controls={"requirement-" + requirement.id} aria-label={label + " · " + (supported ? "已有证据支持" : status ?? "未确认")}
            onClick={() => setExpandedIds(current => {
              const next = new Set(current);
              if (expanded) next.delete(requirement.id); else next.add(requirement.id);
              return next;
            })}>
            <span className={styles.requirementSupply}>
              {supported ? <span className={styles.requirementStatus}><Icon name="check" size={24} stroke={1.8} />已有证据支持</span> :
                <span className={styles.requirementStatus} data-state={state}>{status ?? requirementObservation(finding)}</span>}
            </span>
            <span className={styles.requirementRequested}><strong>{label}</strong></span>
            <span className={styles.panelChevron}><Icon name="chevron" size={16} stroke={1.5} /></span>
          </button>
          <div id={"requirement-" + requirement.id} className={styles.panelBody} hidden={!expanded}>
            {canEvaluate || uploadAction ? <div className={styles.panelActions}><button type="button" className={styles.panelAction} disabled={busyAction !== null}
              onClick={() => canEvaluate ? onEvaluate(requirement.id) : uploadAction && onUpload(uploadAction.id)}>{canEvaluate ? "上传资料核验" : "补充报告"}</button></div> : null}
            <dl className={styles.panelFacts}>
              {!supported ? <><dt>买方要求</dt><dd>{comparison ? (comparison.operator === "gte" ? "≥" : comparison.operator === "lte" ? "≤" : "=") + " " + comparison.required + (comparison.unit ? " " + comparison.unit : "") : requirement.label}</dd></> : null}
              {comparison ? <><dt>{supported ? "现有报告实测" : "已有结果"}</dt><dd>{comparison.observed ?? "未提供"}{comparison.unit ? " " + comparison.unit : ""}</dd></> : null}
              {explanation ? <><dt>核验说明</dt><dd>{explanation}</dd></> : null}
              {requirement.test_conditions?.length ? <><dt>测试条件</dt><dd>{requirement.test_conditions.join("、")}</dd></> : null}
              {requirement.jurisdiction ? <><dt>适用地区</dt><dd><RegionLabel value={requirement.jurisdiction} /></dd></> : null}
              {requirement.applicability !== "applicable" ? <><dt>适用性</dt><dd>{applicabilityLabel(requirement.applicability)}</dd></> : null}
              {isProposed && requirement.proposed_replacement_for ? <><dt>拟修订</dt><dd>{deal.requirements.find(item => item.id === requirement.proposed_replacement_for)?.label ?? "现有要求"}</dd></> : null}
            </dl>
            <div className={styles.panelSources}>
              <span className={styles.panelMeta}>来源</span>
              {sources.length ? sources.map((id, index) => <SourceButton key={id} id={id}
                label={evidenceReferenceLabel(deal, id) + (sources.length > 2 && id !== requirement.clause_evidence_id ? " " + (index + 1) : "")}
                onClick={onEvidence} />) : <span className={styles.panelMeta}>尚未绑定来源</span>}
            </div>
            {canReview ? <div className={styles.panelReview}>
              <RequirementReviewForm requirement={requirement} busy={busyAction !== null} onReview={onReview} />
            </div> : null}
          </div>
        </li>;
      })}
    </ol></div> : null}
    {history.length ? <details className={styles.panelGroup}>
      <summary className={styles.panelGroupSummary}><span>要求历史</span><span>{history.length} 项</span><span className={styles.panelChevron}><Icon name="chevron" size={16} /></span></summary>
      <ul className={styles.panelGroupBody}>{history.map(item => <li key={item.id} className={styles.panelBody}>
        <strong>{item.label}</strong><span className={styles.panelMeta}> · {reviewLabel(item.review_status)}</span>
        {item.test_conditions?.length ? <p className={styles.panelMeta}>测试条件 · {item.test_conditions.join("、")}</p> : null}
        {item.clause_evidence_id ? <div className={styles.panelSources}><SourceButton id={item.clause_evidence_id} label="买方原文" onClick={onEvidence} /></div> : null}
      </li>)}</ul>
    </details> : null}
  </>;
}

export function RequirementReviewForm({ requirement, busy, onReview, acceptFromSource = false, controlsClassName }: {
  requirement: Requirement; busy: boolean; onReview: ReviewRequirement; acceptFromSource?: boolean; controlsClassName?: string;
}) {
  const [decision, setDecision] = useState<ReviewInput["decision"] | null>(null);
  const [reason, setReason] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const proposed = requirement.review_status === "proposed";
  const captions = { accept: "接受要求", reject: "拒绝提议", correct: "修改并接受", retire: "停用要求" };
  const names: Record<string, string> = {
    model: "型号", metric: "指标", value: "最低数值", unit: "单位", conditions: "测试条件（每行一项）",
    kind: "文件类型", language: "语言", label: "要求名称",
  };
  const choices: ReviewInput["decision"][] = proposed ? ["accept", "correct", "reject"] : ["correct", "retire"];
  const reviewFields = requirement.review_fields;
  const editable = reviewFields && Object.keys(reviewFields).length ? reviewFields : { label: requirement.label };
  const ReviewButton = controlsClassName ? "button" : Button;
  if (!decision) return <div className={controlsClassName ?? styles.reviewControls}>
    {choices.map((choice) => <ReviewButton key={choice} type="button"
      {...(!controlsClassName && { tone: choice === "accept" ? "default" : "quiet", className: styles.reviewButton })}
      disabled={busy} onClick={() => {
        if (choice === "accept" && acceptFromSource) {
          void onReview(requirement, { decision: "accept" });
          return;
        }
        setFields({});
        setReason("");
        setDecision(choice);
      }}>{captions[choice]}</ReviewButton>)}
  </div>;
  return <form className={styles.requirementReviewForm} onSubmit={async (event) => {
    event.preventDefault();
    const correction = Object.fromEntries(Object.entries(fields).map(([key, value]) => [
      key, key === "value" ? Number(value) : key === "conditions" ? value.split("\n").map((line) => line.trim()).filter(Boolean) :
        (key === "model" || key === "language") && !value.trim() ? null : value,
    ]));
    if (await onReview(requirement, { decision, reason: reason.trim(), ...(decision === "correct" && { correction }) })) setDecision(null);
  }}>
    {decision === "correct" ? Object.entries(editable).map(([key, value]) => {
      const label = names[key] ?? key;
      const change = (value: string) => setFields((current) => ({ ...current, [key]: value }));
      return <label key={key}>{label}
        {key === "conditions" ? <textarea className={fieldClass()} defaultValue={(Array.isArray(value) ? value : []).join("\n")} onChange={(event) => change(event.target.value)} />
          : key === "kind" ? <Dropdown label={label} value={fields[key] ?? String(value ?? "")} onChange={change}
            options={[{ value: "manual", label: "手册" }, { value: "certificate", label: "证书" }]} />
          : <input className={fieldClass()} type={key === "value" ? "number" : "text"} step={key === "value" ? "any" : undefined} defaultValue={String(value ?? "")} onChange={(event) => change(event.target.value)} />}
      </label>;
    }) : null}
    <label>审核依据<input required maxLength={500} className={fieldClass()} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
    <div className={styles.reviewControls}>
      <Button type="submit" disabled={busy || !reason.trim() || (decision === "correct" && !Object.keys(fields).length)}>{captions[decision]}</Button>
      <Button type="button" tone="quiet" disabled={busy} onClick={() => setDecision(null)}>取消</Button>
    </div>
  </form>;
}

function findingTitle(deal: DealDetail, finding: Finding) {
  const fallback = deal.requirements.find(item => item.id === finding.requirement_id)?.label ??
    (finding.kind === "supplier_compliance_evidence" ? finding.explanation.split("｜")[0] : findingKindLabels[finding.kind]) ??
    "核验记录";
  return complianceTitle(finding, getFindingTitle(finding, fallback));
}

function findingAppearance(deal: DealDetail, finding: Finding, demoIdentity: boolean) {
  const origin = deal.manufacturer.jurisdiction;
  const destination = deal.opportunity?.market;
  if (finding.kind === "supplier_compliance_evidence") return {
    title: finding.explanation.split("｜")[0], icon: "file", asset: finding.zhihu_discovery_evidence_id ? "zhihu.png" : undefined,
  };
  switch (finding.check_key) {
    case screeningKey:
      return { title: "OpenSanctions 筛查 · 买方企业", asset: "opensanctions.png", icon: "shield", light: true };
    case personScreeningKey:
      return { title: "OpenSanctions 筛查 · 买方联系人", asset: "opensanctions.png", icon: "shield", light: true };
    case "market_product_compliance":
      return { title: "EUR-Lex 官方合规", asset: "eu.svg", icon: "shield" };
    case "counterparty_identity":
      return { title: demoIdentity ? "买方档案" : "买方身份核实", icon: "file" };
    case "adverse_news":
    case "people_adverse_news":
      return { title: findingKindLabels[finding.check_key] ?? "知乎负面新闻", icon: "shield", asset: "zhihu.png" };
    case "market_import_clearance":
      return {
        title: "进口申报主体及 EORI",
        asset: finding.zhihu_discovery_evidence_id ? "zhihu.png" : "trade.svg",
        icon: "external", light: !finding.zhihu_discovery_evidence_id,
      };
    case "market_import_research":
      return { title: "知乎 · 进口手续调研", icon: "search" };
    case "market_import":
      return destination && euMarkets.has(regionCode(destination) ?? destination.trim().toUpperCase())
        ? { title: "欧盟贸易资料", asset: "trade.svg", icon: "external", light: true }
        : { title: destination ? `${regionLabel(destination)}进口合规` : "进口合规", icon: "external" };
    case "p100_market_requirements":
      return { title: "市场合规调研", icon: "search" };
    case "p100_specification":
      return { title: "产品规格匹配", icon: "target" };
    case "market_export":
      return { title: origin ? `${regionCode(origin) === "CN" ? "中国" : regionLabel(origin)}出口合规` : "出口合规", icon: regionCode(origin) === "CN" ? "clipboard" : "external" };
    default:
      return { title: findingTitle(deal, finding), icon: "shield" };
  }
}

function ScreeningRecord({ dealId, evidenceIds }: { dealId: string; evidenceIds: string[] }) {
  const [sources, setSources] = useState<Evidence[] | null>(null);
  useEffect(() => {
    let active = true;
    void Promise.allSettled(evidenceIds.map((id) => productApi.getEvidence(dealId, id))).then((results) => {
      if (active) setSources(results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []));
    });
    return () => { active = false; };
  }, [dealId, evidenceIds]);

  if (!sources) return <p className={styles.mutedNote} role="status">正在读取筛查记录…</p>;
  const records = sources.filter((evidence) => evidence.provenance.source_system === "opensanctions");
  const screening = records.find((record) => record.provenance.external_id?.startsWith("no-match-")) ?? records[0];
  if (!screening) return null;

  const { provenance } = screening;
  const noCandidates = provenance.external_id?.startsWith("no-match-");
  return <div className={styles.screeningRecord}>
    <strong>筛查记录</strong>
    <span>{provenance.provenance === "live" ? "实时查询" : "历史来源"} · {screeningDateFormatter.format(new Date(provenance.retrieved_at))}（北京时间）</span>
    {noCandidates ? <span>返回 0 个候选匹配</span> : <ul>
      {records.filter((record) => record.provenance.source_url).map((record) => <li key={record.id}>
        <a href={record.provenance.source_url ?? undefined} target="_blank" rel="noreferrer" className={styles.sourceLink}>
          查看 OpenSanctions 候选记录 {record.provenance.external_id}
        </a>
        {record.summary ? <p className={styles.mutedNote}>{record.summary}</p> : null}
      </li>)}
    </ul>}
  </div>;
}

function RiskSources({ dealId, evidenceIds }: { dealId: string; evidenceIds: string[] }) {
  const [sources, setSources] = useState<Evidence[] | null>(null);
  useEffect(() => {
    let active = true;
    void Promise.allSettled(evidenceIds.map((id) => productApi.getEvidence(dealId, id))).then((results) => {
      if (active) setSources(results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []));
    });
    return () => { active = false; };
  }, [dealId, evidenceIds]);

  if (!sources) return <p className={styles.mutedNote} role="status">正在读取核验来源…</p>;
  if (!sources.length) return <p className={styles.mutedNote}>暂无可读取的核验来源，不能据此确认检查完成。</p>;
  return <dl className={styles.riskSourceFacts}>{sources.map((source) => <div key={source.id}>
    <dt>{sourceSystemLabel(source.provenance.source_system)}</dt>
    <dd>{source.provenance.provenance === "synthetic" ? "演练资料" : source.provenance.provenance === "live" ? "外部查询记录" : "提供的资料"} · {formatDate(source.provenance.retrieved_at, true)}</dd>
  </div>)}</dl>;
}

function riskScope(key: string) {
  if (key === "counterparty_identity") return "核对企业名称、注册地与可用的登记标识。";
  if (screeningKeys.has(key)) return "检索名单候选匹配；命中候选后仍需核对主体身份。";
  if (newsKeys.has(key)) return "检索同名新闻与公开记录，核对来源、主体及记录归属。";
  return "按当前来源及所列说明核对，不代表覆盖所有风险。";
}

function VerificationDisclosure({ dealId, finding, evidenceIds, onEvidence }: {
  dealId: string; finding: Finding; evidenceIds: string[]; onEvidence: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return <details className={styles.verificationDetails} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>查看核验记录</summary>
    {open ? <div className={styles.verificationBody}>
        <div className={styles.riskScope}>
          <strong>检查范围</strong>
          <p>{riskScope(finding.check_key)}</p>
          <span>{finding.status === "met" ? "本次检查已有结果；结论限于所列来源。" : finding.status === "not_applicable" ? "此项当前不适用。" : "待核实：可能存在候选记录、资料不足或查询未完成，请查看下方说明。"}</span>
        </div>
        {evidenceIds.length ? <RiskSources key={`sources-${evidenceIds.join(",")}`} dealId={dealId} evidenceIds={evidenceIds} /> : <p className={styles.mutedNote}>暂无来源记录，尚不能确认已完成外部核验。</p>}
        {screeningKeys.has(finding.check_key) && evidenceIds.length ? <ScreeningRecord key={`screening-${evidenceIds.join(",")}`} dealId={dealId} evidenceIds={evidenceIds} /> : null}
        {finding.provider_response_evidence_id ? <div className={styles.sourceList}>
          <SourceButton id={finding.provider_response_evidence_id} label="查看核验记录" icon="file" onClick={onEvidence} />
        </div> : null}
      </div> : null}
  </details>;
}

function FindingCards({ deal, packet, onEvidence, initialFinding, section, busyAction, capabilities, onUpload, onResolve }: Pick<TwinSectionProps,
  "deal" | "packet" | "onEvidence" | "initialFinding" | "busyAction" | "capabilities" | "onUpload" | "onResolve"> & {
  section: "requirements" | "risks" | "compliance";
}) {
  const focus = currentFinding(deal, initialFinding);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set(focus ? [focus.id] : []));
  const focusId = focus?.id;
  useEffect(() => {
    if (focusId) document.getElementById("finding-" + focusId)?.scrollIntoView({ block: "nearest" });
  }, [focusId]);
  const { all: findings, main } = getAssessmentGroups(deal, packet, section);
  const canUpload = deal.status === "active" && capabilities.includes("evidence_upload") && deal.allowed_commands.includes("upload_evidence");
  const canResolve = deal.status === "active" && capabilities.includes("deal_write") && deal.allowed_commands.includes("edit");
  const missingContactScreen = section === "risks" &&
    findings.some(({ finding }) => finding.check_key === "counterparty_screening") &&
    !findings.some(({ finding }) => finding.check_key === "counterparty_person_screening");
  const attention = findings.filter(({ display }) => !display.clean &&
    display.state !== "not_applicable" && display.state !== "reference");
  const clean = findings.filter(({ display }) => display.clean);

  function renderFinding({ finding, item, display }: typeof findings[number]) {
    const expanded = expandedIds.has(finding.id);
    const evidenceIds = findingEvidenceIds(finding);
    const explanation = displayBusinessText(item?.explanation ?? finding.explanation);
    const confirmation = section === "compliance" && ["needs_info", "not_checked"].includes(display.state) &&
      (finding.check_key === "compliance_scope_confirmation" || /^(?:进出口货物申报|机械产品符合性)[｜|]/u.test(finding.explanation));
    const statusLabel = confirmation ? "待确认" : display.label;
    const approved = item?.checklist_status === "approved_to_proceed";
    const actions = deal.actions.filter(action => action.state === "open" &&
      (action.finding_id === finding.id || (!action.finding_id && finding === main[0]?.finding && actionSection(deal, action) === section)));
    const { title, icon, asset, light } = findingAppearance(deal, finding,
      deal.findings.some((candidate) => candidate.is_current && candidate.check_key === "hualan_elbe_demo_profile"));
    const sourceMark = asset ? <Image src={`/artwork/sources/${asset}`} alt="" width={32} height={32} unoptimized /> : undefined;
    const status = display.clean ? null : display.state === "not_applicable"
      ? <span className={styles.panelNeutralState}>{statusLabel}</span>
      : <StatusPill tone="warn">待处理</StatusPill>;
    const sourceIds = evidenceIds.filter((id) => !(section === "risks" && id === finding.provider_response_evidence_id) &&
      !item?.news_search?.leads.some((lead) => lead.evidence_id === id));
    return <article key={finding.id} id={"finding-" + finding.id} className={styles.panelItem}
      data-panel-item data-finding-id={finding.id} data-state={display.state}>
      <PanelToggle id={"finding-detail-" + finding.id} title={title} icon={icon} mark={sourceMark} light={light}
        state={display.state} status={status} expanded={expanded}
        onToggle={() => setExpandedIds(current => {
          const next = new Set(current);
          if (expanded) next.delete(finding.id); else next.add(finding.id);
          return next;
        })} />
      <div id={"finding-detail-" + finding.id} className={styles.panelBody} hidden={!expanded}>
        {expanded ? <>
          {explanation ? <p>{explanation}</p> : null}
          {approved || finding.comparison || item?.assignee_name || finding.valid_until ? <dl className={styles.panelFacts}>
            {approved ? <><dt>复核决定</dt><dd>已批准继续{item?.exception ? " · " + item.exception : ""}。{display.state === "flagged" ? "该决定不代表已排除相关线索。" : ""}</dd></> : null}
            {finding.comparison ? <><dt>要求</dt><dd>{finding.comparison.required} {finding.comparison.unit}</dd>
              <dt>已有结果</dt><dd>{finding.comparison.observed ?? "未提供"} {finding.comparison.unit}</dd></> : null}
            {item?.assignee_name ? <><dt>负责人</dt><dd>{item.assignee_name}</dd></> : null}
            {finding.valid_until ? <><dt>有效至</dt><dd>{formatDate(finding.valid_until)}</dd></> : null}
          </dl> : null}
          {item?.news_search ? <>
            <OverviewRiskNewsSummary search={item.news_search} onEvidence={onEvidence} />
          </> : null}
          {section === "risks" ? <VerificationDisclosure dealId={deal.id} finding={finding} evidenceIds={evidenceIds} onEvidence={onEvidence} /> : null}
          <div className={styles.panelSources}>
            {sourceIds.map(id => <SourceButton key={id} id={id}
              label={id === finding.provider_response_evidence_id ? "查看核验记录" :
                id === finding.zhihu_search_evidence_id ? "查看检索记录" :
                  id === finding.zhihu_discovery_evidence_id ? "发现来源" : evidenceReferenceLabel(deal, id)}
              onClick={onEvidence} />)}
            {!sourceIds.length && section !== "risks" ? <span className={styles.panelMeta}>尚未绑定可读取来源</span> : null}
          </div>
          {actions.length ? <div className={styles.panelActions}>
            {actions.flatMap(action => [
              action.allowed_commands.includes("supply_evidence") && canUpload
                ? <button key={action.id + "-upload"} type="button" className={styles.panelAction} disabled={busyAction !== null}
                  onClick={() => onUpload(action.id)}>补充资料</button> : null,
              action.allowed_commands.includes("acknowledge") && canResolve
                ? <button key={action.id + "-ack"} type="button" className={styles.panelAction} disabled={busyAction !== null}
                  onClick={() => onResolve(action, "acknowledge")}>确认已处理</button> : null,
              action.allowed_commands.includes("dismiss") && canResolve
                ? <button key={action.id + "-dismiss"} type="button" className={styles.panelAction} disabled={busyAction !== null}
                  onClick={() => onResolve(action, "dismiss")}>关闭行动</button> : null,
            ])}
          </div> : null}
          {finding.check_key === "market_import_clearance" && finding.kind === "buyer_import_clearance" &&
            finding.status === "unresolved" && finding.freshness === "current" ? <BuyerClearanceEmail deal={deal} /> : null}
          {finding.evaluated_at ? <p className={styles.panelMeta}>核验于 {formatDate(finding.evaluated_at)}</p> : null}
        </> : null}
      </div>
    </article>;
  }

  if (section === "requirements") return findings.length ? <div className={styles.panelList} data-panel-list={section}>{findings.map(renderFinding)}</div> : null;

  const missingContactExpanded = expandedIds.has(personScreeningKey);
  const missingContactCard = missingContactScreen ? <article key={personScreeningKey} className={styles.panelItem}
    data-panel-item data-finding-id={personScreeningKey} data-state="needs_info">
    <PanelToggle id={`finding-detail-${personScreeningKey}`} title="OpenSanctions 筛查 · 买方联系人"
      icon="shield" mark={<Image src="/artwork/sources/opensanctions.png" alt="" width={32} height={32} unoptimized />}
      state="needs_info" light status={<StatusPill tone="warn">待处理</StatusPill>}
      expanded={missingContactExpanded} onToggle={() => setExpandedIds(current => {
        const next = new Set(current);
        if (missingContactExpanded) next.delete(personScreeningKey); else next.add(personScreeningKey);
        return next;
      })} />
    <div id={`finding-detail-${personScreeningKey}`} className={styles.panelBody} hidden={!missingContactExpanded}>
      <p>提供具名买方联系人后，可按人名核验。</p>
    </div>
  </article> : null;

  return <div className={styles.findingGroups}>
    <section className={styles.findingGroup} aria-labelledby={`${section}-attention-heading`}>
      <h3 id={`${section}-attention-heading`}>需关注</h3>
      {attention.length || missingContactCard ? <div className={styles.panelList} data-panel-list={`${section}-attention`}>
        {attention.map(renderFinding)}{missingContactCard}
      </div> : <p className={styles.groupEmpty}>当前没有需要处理的检查。</p>}
    </section>
    <section className={styles.findingGroup} aria-labelledby={`${section}-clean-heading`}>
      <h3 id={`${section}-clean-heading`}>未发现问题</h3>
      {clean.length ? <div className={styles.panelList} data-panel-list={`${section}-clean`}>
        {clean.map(renderFinding)}
      </div> : <p className={styles.groupEmpty}>暂无已完成且无异常的检查。</p>}
    </section>
    {section === "risks" ? <p className={styles.riskDisclaimer}>筛查结果仅代表所列来源与查询范围，不等于交易方安全保证。</p> : null}
  </div>;
}

function SourceExcerpt({ deal, source, onEvidence }: {
  deal: DealDetail; source: EvidenceSource; onEvidence: (id: string) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const idsKey = source.ids.join(",");
  const resultKey = deal.id + ":" + deal.revision + ":" + idsKey;
  const [result, setResult] = useState(() => ({
    key: resultKey,
    sources: source.ids.flatMap(id => {
      const cached = peekApiRead("getEvidence", deal.id, id);
      return cached ? [cached] : [];
    }),
    failed: 0,
    pending: source.ids.length,
  }));
  useEffect(() => {
    let active = true;
    const ids = idsKey.split(",").filter(Boolean);
    for (const id of ids) {
      void productApi.getEvidence(deal.id, id).then(evidence => {
        if (!active) return;
        setResult(current => ({ ...current, key: resultKey,
          sources: [...current.sources.filter(item => item.id !== evidence.id), evidence],
          pending: current.pending - 1 }));
      }, () => {
        if (active) setResult(current => ({ ...current, failed: current.failed + 1, pending: current.pending - 1 }));
      });
    }
    return () => { active = false; };
  }, [deal.id, idsKey, resultKey, attempt]);
  const readable = result.key === resultKey ? result.sources.filter(item => item.locator !== "provider_api_response") : [];
  const summaries = Array.from(new Set(readable.map(item => displayBusinessText(item.translation_zh || item.quote || item.summary)).filter(Boolean)));
  const first = readable.find(item => item.page_index != null) ?? result.sources[0];
  const loading = result.pending > 0 && !readable.length;
  return <>
    {loading ? <p className={styles.panelMeta} role="status">正在读取来源…</p> :
      <p className={styles.evidenceSummary}>{summaries.length ? conciseText(summaries.join("；"), 240) : "此来源未提供文本摘要，可打开原文查看。"}</p>}
    {first ? <button type="button" className={styles.panelAction} onClick={() => onEvidence(first.id)}>查看原文{first.page_index != null ? " · 第 " + (first.page_index + 1) + " 页" : ""} <Icon name="arrow" size={15} /></button> : null}
    {result.failed ? <div className={styles.panelError} role="alert"><span>{result.sources.length ? "部分来源暂时无法读取。" : "来源暂时无法读取。"}</span><button type="button" className={styles.panelAction} onClick={() => { setResult(current => ({ ...current, failed: 0, pending: source.ids.length })); setAttempt(value => value + 1); }}>重试</button></div> : null}
  </>;
}

function EvidenceSection({
  deal, nativeEvidence, canReview, busyAction, reviewDocumentId, onEvidence, onDocument, onSelectDocumentReview, onReviewDocument, onSourceCount,
}: Pick<TwinSectionProps, "deal" | "nativeEvidence" | "busyAction" | "reviewDocumentId" | "onEvidence" | "onDocument" | "onSelectDocumentReview" | "onReviewDocument"> & { canReview: boolean; onSourceCount: (count: number) => void }) {
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const idsKey = citedEvidenceIds(deal).join(",");
  const metadataKey = deal.id + ":" + deal.revision + ":" + idsKey;
  const [metadata, setMetadata] = useState<{ key: string; resolved: Map<string, EvidenceMetadata> } | null>(null);
  const sourceIndex = deal.evidence_sources;
  const indexedIds = new Set(sourceIndex?.map(item => item.id));
  const fallbackIdsKey = idsKey.split(",").filter(id => id && !indexedIds.has(id) && !documentForEvidence(deal, id)).join(",");
  useEffect(() => {
    if (!fallbackIdsKey) return;
    let active = true;
    const ids = fallbackIdsKey.split(",");
    // Older responses can still enrich their rows without blocking the document list.
    void Promise.allSettled(ids.map(id => productApi.getEvidence(deal.id, id))).then(results => {
      if (!active) return;
      const resolved = new Map<string, EvidenceMetadata>();
      results.forEach((result, index) => { if (result.status === "fulfilled") resolved.set(ids[index], result.value); });
      setMetadata({ key: metadataKey, resolved });
    });
    return () => { active = false; };
  }, [deal.id, fallbackIdsKey, metadataKey]);
  const resolved = new Map<string, EvidenceMetadata>(sourceIndex?.map(item => [item.id, item]) ?? []);
  if (metadata?.key === metadataKey) for (const [id, item] of metadata.resolved) resolved.set(id, item);
  for (const id of idsKey.split(",").filter(Boolean)) {
    if (resolved.has(id)) continue;
    const cached = peekApiRead("getEvidence", deal.id, id);
    if (cached) resolved.set(id, cached);
  }
  const sources = evidenceSources(deal, resolved);
  useEffect(() => { onSourceCount(sources.length); }, [sources.length, onSourceCount]);
  const hasQuantityRule = deal.requirements.some(requirement => requirement.rule_type === "minimum_quantity");
  const packingIds = new Set(deal.findings.filter(finding => finding.is_current && finding.kind === "supplier_compliance_evidence")
    .flatMap(finding => finding.evidence_ids ?? []));
  const measurementRequirements = new Set(deal.requirements.filter(requirement => requirement.rule_type === "documented_minimum_performance").map(item => item.id));
  const measurementIds = new Set(deal.findings.filter(finding => finding.is_current && finding.requirement_id && measurementRequirements.has(finding.requirement_id))
    .flatMap(finding => finding.evidence_ids ?? []));
  if (!sources.length) return <EmptySection icon="file">还没有来源，上传相关 PDF 后可在这里查看文档与证据。</EmptySection>;

  return <><div className={styles.evidenceHead} aria-hidden="true"><span>来源</span><span>类型或来源方</span><span>关联领域</span><span /></div><div className={styles.evidenceScroll}><div className={styles.panelList} data-panel-list="evidence" aria-label="证据来源">
    {sources.map(source => {
      const document = source.document;
      const sourceAsset = !document ? ({ OpenSanctions: "opensanctions.png", 欧盟贸易资料: "eu.svg", 知乎全球检索: "zhihu.png", 知乎记录: "zhihu.png" } as Record<string, string>)[source.kind] : undefined;
      const reviewState = nativeEvidence ? document?.review_state : undefined;
      const pending = reviewState === "pending";
      const reviewOpen = Boolean(document && pending && canReview && reviewDocumentId === document.id);
      const expanded = expandedKeys.has(source.key) || reviewOpen;
      const parse = document?.latest_version.parse_state;
      const status = pending ? "待复核" : parse === "failed" ? "解析失败"
        : parse === "processing" ? "解析中" : parse === "pending" ? "未解析"
          : parse === "needs_review" ? "待复核" : source.kind;
      const detailId = "source-" + encodeURIComponent(source.key);
      return <article key={source.key} className={styles.panelItem} data-panel-item data-source-key={source.key}
        data-state={pending ? "needs_review" : parse === "failed" ? "failed" : "source"}>
        <button type="button" className={styles.evidenceToggle} data-panel-toggle aria-expanded={expanded} aria-controls={detailId} onClick={() => {
            if (reviewOpen) onSelectDocumentReview(null);
            setExpandedKeys(current => {
              const next = new Set(current);
              if (expanded) next.delete(source.key); else next.add(source.key);
              return next;
            });
          }}>
          <span className={styles.evidenceTitle}><PanelMark icon={sourceAsset ? null : source.kind === "中国海关" ? "clipboard" : source.icon} light={source.kind === "OpenSanctions"}>
            {sourceAsset ? <Image src={`/artwork/sources/${sourceAsset}`} alt="" width={32} height={32} unoptimized /> : undefined}
          </PanelMark><span>{source.title}</span></span>
          <span className={styles.evidenceKind}>{status}</span>
          <span className={styles.evidenceAreas}>{evidenceAreas(deal, source.ids).filter(area => area !== "evidence").map(area => sectionCopy[area].title).join(" · ") || "未关联"}</span>
          <span className={styles.evidenceChevron}><Icon name="chevron" size={16} /></span>
        </button>
        <div id={detailId} className={styles.panelBody} hidden={!expanded}>
          {expanded ? <>
            <SourceExcerpt key={deal.id + ":" + source.key + ":" + source.ids.join(",") + ":" + deal.revision}
              deal={deal} source={source} onEvidence={onEvidence} />
            {document && document.latest_version.version_no > 1 ? <p className={styles.panelMeta}>版本 {document.latest_version.version_no}</p> : null}
            {document?.reference_id && document.units != null ? <p className={styles.panelMeta}>业绩编号 {document.reference_id} · 数量 {document.units.toLocaleString("zh-CN")}</p> : null}
            {document ? <div className={styles.panelSources}>
              <button type="button" className={styles.panelAction} onClick={() => onDocument(document.latest_version.id)}>{nativeEvidence ? "下载原文件" : "查看原文件"}</button>
              {pending && canReview && !reviewOpen ? <button type="button" className={styles.panelAction} disabled={busyAction !== null} onClick={() => onSelectDocumentReview(document.id)}>复核文件</button> : null}
              {reviewState === "rejected" ? <span className={styles.panelMeta}>已拒绝</span> : null}
            </div> : null}
              {document && reviewOpen ? <TwinDocumentReview title={document.title} busy={busyAction === document.id} disabled={busyAction !== null}
                hasQuantityRule={hasQuantityRule && !packingIds.has(document.id) && !measurementIds.has(document.id)}
                packing={packingIds.has(document.id)} measurement={measurementIds.has(document.id)}
                onSubmit={(decision, referenceId, units, reason) => onReviewDocument(document.id, decision, referenceId, units, reason)}
                onCancel={() => onSelectDocumentReview(null)} /> : null}
          </> : null}
        </div>
      </article>;
    })}
  </div></div></>;
}

function ActionsSection({ deal, busyAction, capabilities, nativeEvidence, onUpload, onResolve, context, showCompleted = true }: {
  deal: DealDetail;
  busyAction: string | null;
  capabilities: Capability[];
  nativeEvidence: boolean;
  onUpload: (id: string) => void;
  onResolve: (action: Action, command: "acknowledge" | "dismiss") => void;
  context?: ActionContext;
  showCompleted?: boolean;
}) {
  const canUpload = deal.status === "active" && capabilities.includes("evidence_upload") && deal.allowed_commands.includes("upload_evidence");
  const canResolve = deal.status === "active" && capabilities.includes("deal_write") && deal.allowed_commands.includes("edit");
  const openActions = deal.actions.filter((action) => context ? isOpenContextAction(deal, action, context, nativeEvidence) : action.state === "open");
  const completedActions = deal.actions.filter((action) => action.state !== "open");

  return <div className={styles.actionContent}>
    {openActions.length ? <div className={styles.list}>{openActions.map((action) => {
      const busy = busyAction === action.id;
      const hasUpload = action.allowed_commands.includes("supply_evidence");
      const hasAcknowledge = action.allowed_commands.includes("acknowledge");
      const hasDismiss = action.allowed_commands.includes("dismiss");
      return <article key={action.id} className={styles.actionRow}>
        <div className={`${styles.actionSignal} ${action.resolution_mode === "evidence" ? styles.actionSignalTeal : styles.actionSignalAmber}`}><Icon name={action.resolution_mode === "evidence" ? "upload" : "shield"} size={17} /></div>
        <div className={styles.rowBody}>
          <div className={styles.rowHeader}><div className={styles.rowTitleGroup}><span className={styles.typeLabel}>{action.resolution_mode === "evidence" ? "需要证据" : "需要确认"}</span><h3 className={styles.rowTitle}>{displayActionText(action.title)}</h3></div><span className={styles.actionState}>待处理</span></div>
          {action.assignee_name ? <p className={styles.metaLine}>负责人 · {action.assignee_name}</p> : null}
          <p className={styles.explanation}>{action.resolution_mode === "evidence" ? (nativeEvidence ? "上传后可以在证据页核对原件和摘录。" : "上传后会生成一条待复核事实。") : "确认行动不会改变仍待确认的风险。"}</p>
          <div className={styles.actionControls}>
            {hasUpload && canUpload ? <button type="button" className={`${styles.actionButton} ${styles.primaryButton}`} disabled={busyAction !== null} onClick={() => onUpload(action.id)}><Icon name="upload" size={14} />上传 PDF 证据</button> : null}
            {hasAcknowledge && canResolve ? <button type="button" className={styles.actionButton} disabled={busy} onClick={() => onResolve(action, "acknowledge")}><Icon name="check" size={14} />确认已处理</button> : null}
            {hasDismiss && canResolve ? <button type="button" className={styles.actionButton} disabled={busy} onClick={() => onResolve(action, "dismiss")}>关闭行动</button> : null}
            {hasUpload && !canUpload ? <span className={styles.permissionNote}>当前工作区没有上传权限</span> : null}
            {!hasUpload && !hasAcknowledge && !hasDismiss ? <span className={styles.permissionNote}>当前没有可执行命令</span> : null}
          </div>
        </div>
      </article>;
    })}</div> : <EmptySection icon="check">当前没有需要人工推进的开放行动。</EmptySection>}
    {showCompleted && completedActions.length ? <details className={styles.completedDetails}><summary><span>已处理行动</span><span className={styles.summaryCount}>{completedActions.length}</span></summary><div className={styles.completedList}>{completedActions.map((action) => <div key={action.id} className={styles.completedRow}><span>{displayActionText(action.title)}</span><StatusPill tone={action.state === "completed" ? "good" : "muted"}>{action.state === "completed" ? "已完成" : "已关闭"}</StatusPill></div>)}</div></details> : null}
  </div>;
}
