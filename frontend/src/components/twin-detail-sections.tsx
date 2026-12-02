"use client";

import Image from "next/image";
import { useEffect, useState } from "react";

import { Dropdown } from "@/components/dropdown";
import { RiskNewsSummary } from "@/components/risk-news-summary";
import { RegionLabel } from "@/components/region-label";
import { Button, Icon, StatusPill, findingLabel, findingTone, formatDate, fieldClass } from "@/components/ui";
import { actionSection, checklistBadges, displayActionText, displayBusinessText } from "@/lib/deal-presentation";
import type { components } from "@/lib/generated/api";
import { peekApiRead, productApi } from "@/lib/product-api/client";
import type { Action, Capability, DealDetail, Evidence, Finding, ProductSummary, Requirement, RequirementReview } from "@/lib/product-api/types";

import { BuyerClearanceEmail } from "@/components/buyer-clearance-email";
import { TwinDocumentReview } from "@/components/twin-document-review";

import styles from "./twin-detail-sections.module.css";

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

const parseStateLabels: Record<string, string> = {
  pending: "等待解析",
  processing: "解析中",
  ready: "可引用",
  needs_review: "待复核",
  failed: "解析失败",
};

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

function freshnessLabel(value: Finding["freshness"]) {
  if (value === "current") return "当前";
  if (value === "reassessment_pending") return "待重新评估";
  return "已过期";
}

function FindingPill({ finding, confirmedLabel }: { finding: Finding; confirmedLabel?: string }) {
  const pending = finding.freshness !== "current" && finding.status !== "not_applicable";
  const screened = finding.status === "met" && screeningKeys.has(finding.check_key);
  const researched = finding.status === "met" && newsKeys.has(finding.check_key);
  const label = screened ? "未发现匹配" : finding.status === "met" && confirmedLabel ? confirmedLabel :
    researched ? "所查来源未发现记录" : finding.status === "unresolved" ? "待处理" : findingLabel(finding.status);
  return <StatusPill tone={pending ? "warn" : findingTone(finding.status)}>{pending ? freshnessLabel(finding.freshness) : label}</StatusPill>;
}

const sourceSystemLabels: Record<string, string> = {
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

function isRequirementFinding(deal: DealDetail, finding: Finding) {
  return deal.requirements.some((requirement) => requirement.id === finding.requirement_id);
}

const backgroundResearchKey = "market_research_context";

function findingPanel(deal: DealDetail, finding: Finding) {
  if (finding.check_key === "hualan_elbe_demo_profile" || finding.check_key === backgroundResearchKey) return "evidence";
  if (finding.kind === "fit" || isRequirementFinding(deal, finding)) return "requirements";
  if (finding.check_key.startsWith("market_") || finding.check_key === "p100_market_requirements"
    || finding.kind === "import" || finding.kind === "export") return "compliance";
  return "risks";
}

function currentFinding(deal: DealDetail, target: string | undefined) {
  return deal.findings.find(item => item.is_current && (item.id === target || item.check_key === target));
}

export function sectionForFinding(deal: DealDetail, target: string | undefined) {
  const finding = currentFinding(deal, target);
  if (finding) return findingPanel(deal, finding);
}

function isRequirementHistory(requirement: Requirement) {
  return ["rejected", "retired", "superseded"].includes(requirement.review_status);
}

function requirementSupported(requirement: Requirement, finding: Finding | undefined) {
  return requirement.applicability === "applicable" && ["accepted", "legacy"].includes(requirement.review_status) &&
    finding?.status === "met" && finding.freshness === "current";
}

function citedEvidenceIds(deal: DealDetail) {
  return Array.from(new Set([
    ...deal.findings.flatMap((finding) => finding.evidence_ids ?? []),
    ...deal.requirements.flatMap((requirement) => requirement.clause_evidence_id ? [requirement.clause_evidence_id] : []),
  ]));
}

type EvidenceArchiveEntry = {
  id: string;
  label: string;
  isDocument: boolean;
};

type EvidenceArchiveGroup = {
  key: string;
  title: string;
  kind: string;
  items: EvidenceArchiveEntry[];
};

function evidenceArchiveGroups(
  deal: DealDetail,
  evidenceIds: string[],
  buyerFileEvidence: string | undefined,
  marketResearchIds: Set<string>,
) {
  const groups = new Map<string, EvidenceArchiveGroup>();
  evidenceIds.forEach((id) => {
    const document = documentForEvidence(deal, id);
    const provenance = deal.provenance.find((item) => item.source_snapshot_id === id);
    const requirement = deal.requirements.find(item => item.clause_evidence_id === id);
    const finding = deal.findings.find(item => item.evidence_ids?.includes(id) ||
      item.provider_response_evidence_id === id || item.zhihu_discovery_evidence_id === id || item.zhihu_search_evidence_id === id);
    const citationLabel = requirement?.label ?? (finding ? findingAppearance(deal, finding, false).title : undefined);
    const label = id === buyerFileEvidence ? "买方档案" : marketResearchIds.has(id)
      ? "市场调研记录" : evidenceReferenceLabel(deal, id);
    const key = document ? `document:${document.id}` : provenance ? `source:${provenance.source_system}` : `label:${label}`;
    const group = groups.get(key) ?? {
      key,
      title: document?.title ?? (provenance ? sourceSystemLabel(provenance.source_system) : label),
      kind: document ? `已连接文档 · ${document.latest_version.content_type === "application/pdf" ? "PDF" : document.latest_version.content_type}` : provenance ? "来源系统" : "引用来源",
      items: [],
    };
    group.items.push({
      id,
      label: document
        ? id === document.latest_version.id ? `版本 ${document.latest_version.version_no}`
          : id === document.latest_version.source_snapshot_id ? "来源快照" : "文档记录"
        : displayBusinessText(citationLabel) ?? label,
      isDocument: Boolean(document),
    });
    groups.set(key, group);
  });
  return Array.from(groups.values());
}

export function getTwinOverviewCounts(deal: DealDetail, packet?: QuotePacket | null) {
  const pendingRequirements = deal.requirements.filter((requirement) =>
    requirement.applicability !== "not_applicable" &&
    !isRequirementHistory(requirement) &&
    !requirementSupported(requirement, findingForRequirement(deal, requirement.id))
  ).length;
  const checklist = new Map(packet?.items.map(item => [item.finding_id, item.checklist_status]));
  const pending = deal.findings.filter((finding) => {
    if (!finding.is_current) return false;
    const status = checklist.get(finding.id);
    return status ? status === "pending" :
      finding.status !== "not_applicable" && (finding.status !== "met" || finding.freshness !== "current");
  });
  const count = (panel: TwinSectionName) => pending.filter((finding) => findingPanel(deal, finding) === panel).length;
  return {
    pendingRequirements: pendingRequirements + pending.filter((finding) =>
      findingPanel(deal, finding) === "requirements" && !isRequirementFinding(deal, finding)).length,
    pendingRisks: count("risks"),
    pendingCompliance: count("compliance"),
    sources: citedEvidenceIds(deal).length,
  };
}

export type TwinOverviewCounts = ReturnType<typeof getTwinOverviewCounts>;

function SourceButton({ id, label = "查看证据摘录", icon = "quote", onClick }: { id: string; label?: string; icon?: string; onClick: (id: string) => void }) {
  return <button type="button" className={styles.sourceButton} onClick={() => onClick(id)}><Icon name={icon} size={13} />{label}</button>;
}

function EmptySection({ icon, children }: { icon: string; children: string }) {
  return <div className={styles.empty}><Icon name={icon} size={19} /><p>{children}</p></div>;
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
    let current = true;
    void productApi.getKnowledge().then(result => { if (current) setProducts(result.products); }).catch(() => {});
    return () => { current = false; };
  }, []);
  const skuKey = (sku: string) => sku.trim().replace(/[‐‑–—]/g, "-").toUpperCase();
  const names = new Map(products.filter(product => product.manufacturer_company_id === deal.manufacturer.id)
    .map(product => [skuKey(product.sku), product.name]));
  if (deal.product && !names.has(skuKey(deal.product.sku))) names.set(skuKey(deal.product.sku), deal.product.name);
  return <section className={styles.activityBody} aria-label="采购明细">
    <h3 className="font-semibold">采购明细</h3>
    <ul className="my-2 space-y-1">
      {deal.purchase_schedule?.map((item, index) => <li key={`${item.evidence_id}:${index}`} className="flex flex-wrap items-center gap-x-3">
        <span>{item.model} × {item.quantity} {/^units?$/i.test(item.unit) ? "件" : item.unit}</span>
        {names.get(skuKey(item.model)) && <span className="text-sm opacity-75">{names.get(skuKey(item.model))}</span>}
        <button className="text-sm underline" onClick={() => void onEvidence(item.evidence_id)}>查看来源</button>
      </li>)}
    </ul>
  </section>;
}

export function TwinSection({
  section, deal, busyAction, capabilities, onEvidence, onDocument, onUpload, onResolve,
  onReviewRequirement, onEvaluateRequirement, onShowReviews, nativeEvidence, reviewDocumentId,
  onSelectDocumentReview, onReviewDocument, initialFinding, packet,
}: TwinSectionProps) {
  const copy = sectionCopy[section];
  const claimsReady = !nativeEvidence && deal.active_jobs.some((job) => job.status === "needs_review");
  const canUpload = deal.status === "active" && capabilities.includes("evidence_upload") && deal.allowed_commands.includes("upload_evidence");
  const canReview = deal.status === "active" && capabilities.includes("fact_review") && deal.allowed_commands.includes("review");

  return <section className={styles.section} aria-labelledby={`${section}-heading`}>
    <div className={styles.heading}>
      <div className={styles.headingText}>
        <h2 id={`${section}-heading`} className={styles.title}>
          <span className={styles.headingIcon}><Icon name={{ requirements: "target", risks: "shield", compliance: "file", evidence: "layers", actions: "arrow" }[section]} size={18} /></span>
          {copy.title}
        </h2>
      </div>
      {section === "evidence" && nativeEvidence && canUpload ? <button type="button" className={styles.headingAction} disabled={busyAction !== null} onClick={() => onUpload()}><Icon name="upload" size={14} />上传 PDF 证据</button> : null}
      {section === "evidence" && claimsReady && canReview ? <button type="button" className={styles.headingAction} onClick={onShowReviews}><Icon name="shield" size={14} />打开事实复核</button> : null}
    </div>
    <div className={styles.content}>
      {section === "requirements" && Boolean(deal.purchase_schedule?.length) &&
        <PurchaseSchedule deal={deal} onEvidence={onEvidence} />}
      {section === "requirements" ? <RequirementsSection key={`requirements:${initialFinding ?? ""}`} deal={deal} busyAction={busyAction} capabilities={capabilities} onEvidence={onEvidence} onReview={onReviewRequirement} onUpload={onUpload} onEvaluate={onEvaluateRequirement} nativeEvidence={nativeEvidence} canUpload={canUpload} initialFinding={initialFinding} /> : null}
      {section === "requirements" || section === "risks" || section === "compliance" ? (
        <FindingCards key={`findings:${initialFinding ?? ""}`} deal={deal} packet={packet} onEvidence={onEvidence} initialFinding={initialFinding} section={section} />
      ) : null}
      {section === "evidence" ? (
        <EvidenceSection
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
      {section === "requirements" || section === "risks" || section === "compliance" || section === "evidence" ? (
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
    </div>
  </section>;
}

function RequirementsSection({
  deal, busyAction, capabilities, canUpload, nativeEvidence, onEvidence, onReview, onUpload, onEvaluate, initialFinding,
}: {
  deal: DealDetail;
  busyAction: string | null;
  capabilities: Capability[];
  canUpload: boolean;
  nativeEvidence: boolean;
  initialFinding?: string;
  onEvidence: (id: string) => void;
  onReview: ReviewRequirement;
  onEvaluate: (id: string) => void;
  onUpload: (id: string) => void;
}) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => {
    const initialRequirementId = currentFinding(deal, initialFinding)?.requirement_id;
    const firstPendingRequirementId = deal.requirements.find((requirement) =>
      !isRequirementHistory(requirement) && requirement.applicability !== "not_applicable" &&
      !requirementSupported(requirement, findingForRequirement(deal, requirement.id)),
    )?.id;
    const firstExpandedId = initialRequirementId ?? firstPendingRequirementId;
    return firstExpandedId ? new Set([firstExpandedId]) : new Set();
  });
  const canReview = deal.status === "active" && capabilities.includes("fact_review") && deal.allowed_commands.includes("review");

  if (!deal.requirements.length) return <EmptySection icon="file">还没有结构化要求，识别到要求后会出现在这里。</EmptySection>;

  const history = deal.requirements.filter(isRequirementHistory);
  const rows = deal.requirements.filter((item) => !isRequirementHistory(item)).map((requirement) => {
    const finding = findingForRequirement(deal, requirement.id);
    const supported = requirementSupported(requirement, finding);
    const needsAttention = !supported && requirement.applicability !== "not_applicable" &&
      !isRequirementHistory(requirement);
    return { requirement, finding, supported, needsAttention };
  }).sort((left, right) => Number(right.needsAttention) - Number(left.needsAttention));

  return <>
    <div className={styles.requirementColumns}><span>我方可提供</span><span>买方要求</span></div>
    <ol className={styles.requirements}>
    {rows.map(({ requirement, finding, supported, needsAttention }) => {
      const comparison = finding?.comparison;
      const isProposed = requirement.review_status === "proposed";
      const expanded = expandedIds.has(requirement.id);
      const uploadAction = canUpload && finding ? deal.actions.find((action) =>
        action.finding_id === finding.id && action.state === "open" && action.allowed_commands.includes("supply_evidence")
      ) : undefined;
      const canEvaluate = canUpload && needsAttention && Boolean(finding) && canEvaluateRequirement(requirement, nativeEvidence);
      const sources = new Set([...(requirement.clause_evidence_id ? [requirement.clause_evidence_id] : []), ...(finding?.evidence_ids ?? [])]);
      const explanation = displayActionText(finding?.explanation);
      return (
        <li key={requirement.id} className={styles.requirement} data-pending={needsAttention}>
          <div className={styles.requirementHead}>
            <button
              type="button"
              className={styles.requirementToggle}
              aria-expanded={expanded}
              aria-controls={`requirement-${requirement.id}`}
              onClick={() => setExpandedIds((current) => {
                const next = new Set(current);
                if (expanded) next.delete(requirement.id);
                else next.add(requirement.id);
                return next;
              })}
            >
              <span className={styles.requirementSupply}>
              {supported ? <StatusPill tone="good"><Icon name="check" size={16} />已有证据支持</StatusPill> : requirement.applicability === "not_applicable" ? (
                <StatusPill tone="muted">不适用</StatusPill>
              ) : isProposed ? (
                <StatusPill tone="warn">{reviewLabel(requirement.review_status)}</StatusPill>
              ) : requirement.applicability === "unresolved" ? (
                <StatusPill tone="warn">适用性待确认</StatusPill>
              ) : uploadAction || canEvaluate ? <StatusPill tone="warn">待补充</StatusPill> : finding ? <FindingPill finding={finding} /> : <StatusPill tone="warn">待确认</StatusPill>}
              </span>
              <span className={styles.requirementRequested}>
                <strong>{requirement.label}</strong>
                {requirement.test_conditions?.length ? (
                  <small>测试条件 · {requirement.test_conditions.join("、")}</small>
                ) : null}
              </span>
            </button>
            {canEvaluate || uploadAction ? (
              <button type="button" className={styles.uploadReport} disabled={busyAction !== null}
                onClick={() => canEvaluate ? onEvaluate(requirement.id) : uploadAction && onUpload(uploadAction.id)}>
                {canEvaluate ? "上传资料核验" : "补充报告"}
              </button>
            ) : null}
          </div>
          <div id={`requirement-${requirement.id}`} hidden={!expanded} className={styles.requirementDetail}>
            {requirement.review_status === "legacy" || isProposed || requirement.jurisdiction || requirement.applicability !== "applicable" ? (
              <div className={styles.requirementMeta}>
                {requirement.review_status === "legacy" ? <span>沿用历史要求</span> : null}
                {isProposed && requirement.proposed_replacement_for ? <span>拟修订：{deal.requirements.find((row) => row.id === requirement.proposed_replacement_for)?.label}</span> : null}
                {requirement.jurisdiction ? <span>辖区 <RegionLabel value={requirement.jurisdiction} /></span> : null}
                {requirement.applicability !== "applicable" ? <span>{applicabilityLabel(requirement.applicability)}</span> : null}
              </div>
            ) : null}
            {comparison ? (
              <div className={styles.measurement}>
                <span>观测 {comparison.observed ?? "未提供"}{comparison.unit ? ` ${comparison.unit}` : ""}</span>
                <span className={styles.measurementDivider}>/</span>
                <span>要求 {comparison.required}{comparison.unit ? ` ${comparison.unit}` : ""}</span>
              </div>
            ) : null}
            {explanation ? <div className={styles.requirementExplanation}>
              <span className={styles.detailLabel}>核验说明</span>
              <p className={styles.explanation}>{explanation}</p>
            </div> : null}
            <div className={styles.requirementSources}>
              <span className={styles.detailLabel}>证据来源</span>
              {sources.size ? (
                <div className={styles.sourceList}>{Array.from(sources, (id, index) => <SourceButton key={id} id={id} label={`${evidenceReferenceLabel(deal, id)}${id !== requirement.clause_evidence_id && sources.size > 2 ? ` ${index}` : ""}`} onClick={onEvidence} />)}</div>
              ) : <span className={styles.mutedNote}>暂未绑定来源</span>}
            </div>
            {canReview ? <div className={styles.requirementReview}>
              <span className={styles.detailLabel}>人工复核</span>
              <RequirementReviewForm requirement={requirement} busy={busyAction !== null} onReview={onReview} />
            </div> : null}
          </div>
        </li>
      );
    })}
    </ol>
    {history.length ? (
      <details className={styles.requirementHistory}>
        <summary>要求历史（{history.length}）</summary>
        <ul className={styles.requirements}>
          {history.map((item) => <li key={item.id} className={styles.requirementDetail}>
            <StatusPill tone="muted">{reviewLabel(item.review_status)}</StatusPill>{" "}{item.label}
            {item.test_conditions?.length ? <p>测试条件 · {item.test_conditions.join("、")}</p> : null}
            {item.clause_evidence_id ? <SourceButton id={item.clause_evidence_id} label="买方原文" onClick={onEvidence} /> : null}
          </li>)}
        </ul>
      </details>
    ) : null}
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

const screeningKey = "counterparty_screening";
const personScreeningKey = "counterparty_person_screening";
const screeningKeys = new Set([screeningKey, personScreeningKey]);
const newsKeys = new Set(["adverse_news", "people_adverse_news"]);
const primaryFindings: Partial<Record<TwinSectionName, string[]>> = {
  risks: [screeningKey, personScreeningKey, "counterparty_identity", "adverse_news", "people_adverse_news"],
  compliance: ["market_product_compliance", "market_import_clearance", "market_import_research", "market_import"],
};
const complianceOwners = [
  { id: "supplier", title: "我方合规" },
  { id: "buyer", title: "买方合规" },
] as const;

function complianceOwner(finding: Finding): (typeof complianceOwners)[number]["id"] | undefined {
  if (finding.check_key === "market_import_clearance") {
    if (finding.kind === "buyer_import_clearance") return "buyer";
    if (finding.kind === "seller_import_clearance") return "supplier";
  }
  if (finding.check_key === "market_product_compliance" || finding.kind === "export" ||
    finding.kind === "supplier_compliance_evidence" ||
    finding.check_key === "market_export") return "supplier";
}

const euMarkets = new Set(["DE", "EU", "GERMANY", "DEUTSCHLAND", "EUROPEAN UNION", "德国", "欧盟"]);
const screeningDateFormatter = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "medium",
});

function findingAppearance(deal: DealDetail, finding: Finding, demoIdentity: boolean) {
  const origin = deal.manufacturer.jurisdiction;
  const destination = deal.opportunity?.market;
  if (finding.kind === "supplier_compliance_evidence") return {
    title: finding.explanation.split("｜")[0], icon: "file", asset: finding.zhihu_discovery_evidence_id ? "zhihu.png" : undefined,
  };
  switch (finding.check_key) {
    case screeningKey:
      return {
        title: "OpenSanctions 筛查 · 买方企业",
        asset: "opensanctions.png", icon: "shield", light: true,
      };
    case personScreeningKey:
      return { title: "OpenSanctions 筛查 · 买方联系人", asset: "opensanctions.png", icon: "shield", light: true };
    case "market_product_compliance":
      return { title: "EUR-Lex 官方合规", asset: "eu.svg", icon: "shield" };
    case "counterparty_identity":
      return { title: demoIdentity ? "买方档案" : "买方身份核实", icon: "file" };
    case "adverse_news":
    case "people_adverse_news":
      return { title: findingKindLabels[finding.check_key], icon: "shield", asset: "zhihu.png" };
    case "market_import_clearance":
      return {
        title: "进口申报主体及 EORI",
        asset: finding.zhihu_discovery_evidence_id ? "zhihu.png" : "trade.svg",
        icon: "external", light: !finding.zhihu_discovery_evidence_id,
      };
    case "market_import_research":
      return { title: "知乎 · 进口手续调研", icon: "search" };
    case "market_import":
      return destination && euMarkets.has(destination.trim().toUpperCase())
        ? { title: "欧盟贸易资料", asset: "trade.svg", icon: "external", light: true }
        : { title: destination ? `${destination}进口合规` : "进口合规", icon: "external" };
    case "p100_market_requirements":
      return { title: "市场合规调研", icon: "search" };
    case "p100_specification":
      return { title: "产品规格匹配", icon: "target" };
    case "market_export":
      return { title: origin ? `${origin === "CN" ? "中国" : origin}出口合规` : "出口合规", icon: "external" };
    default:
      return {
        title: deal.requirements.find((requirement) => requirement.id === finding.requirement_id)?.label ??
          findingKindLabels[finding.kind] ?? "当前判断",
        icon: "shield",
      };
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
    <span>
      {provenance.provenance === "live" ? "实时查询" : "历史来源"} · {screeningDateFormatter.format(new Date(provenance.retrieved_at))}（北京时间）
    </span>
    {noCandidates ? <span>返回 0 个候选匹配</span> : <ul className="space-y-2">
      {records.filter((record) => record.provenance.source_url).map((record) => <li key={record.id}>
        <a href={record.provenance.source_url ?? undefined} target="_blank" rel="noreferrer"
          className="text-teal-200 underline">查看 OpenSanctions 候选记录 {record.provenance.external_id}</a>
        {record.summary ? <p className={styles.mutedNote}>{record.summary}</p> : null}
      </li>)}
    </ul>}
  </div>;
}

function RiskSources({ dealId, evidenceIds }: { dealId: string; evidenceIds: string[] }) {
  const [sources, setSources] = useState<Evidence[] | null>(null);
  useEffect(() => {
    let active = true;
    Promise.allSettled(evidenceIds.map(id => productApi.getEvidence(dealId, id))).then(results => {
      if (active) setSources(results.flatMap(result => result.status === "fulfilled" ? [result.value] : []));
    });
    return () => { active = false; };
  }, [dealId, evidenceIds]);
  if (!sources) return <p className={styles.mutedNote} role="status">正在读取核验来源…</p>;
  if (!sources.length) return <p className={styles.mutedNote}>暂无可读取的核验来源，不能据此确认检查完成。</p>;
  return <dl className={styles.riskSourceFacts}>{sources.map(source => <div key={source.id}>
    <dt>{sourceSystemLabel(source.provenance.source_system)}</dt>
    <dd>{source.provenance.provenance === "synthetic" ? "示例数据" : source.provenance.provenance === "live" ? "外部查询记录" : "提供的资料"} · {formatDate(source.provenance.retrieved_at, true)}</dd>
  </div>)}</dl>;
}

function riskScope(key: string) {
  if (key === "counterparty_identity") return "核对企业名称、注册地与可用的登记标识。";
  if (key === "counterparty_screening" || key === "counterparty_person_screening") return "检索名单候选匹配；命中候选后仍需核对主体身份。";
  if (key === "adverse_news" || key === "people_adverse_news") return "检索同名新闻与公开记录，核对来源、主体及记录归属。";
  return "按当前来源及所列说明核对，不代表覆盖所有风险。";
}

function VerificationDisclosure({ dealId, section, finding, evidenceIds, onEvidence }: { dealId: string; section: "requirements" | "risks" | "compliance"; finding: Finding; evidenceIds: string[]; onEvidence: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  return <details className={styles.verificationDetails} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>查看核验记录</summary>
    {open ? <div className={styles.verificationBody}>
      {section === "risks" ? <div className={styles.riskScope}><strong>检查范围</strong><p>{riskScope(finding.check_key)}</p><span>{finding.status === "met" ? "本次检查已有结果；结论限于所列来源。" : finding.status === "not_applicable" ? "此项当前不适用。" : "待核实：可能存在候选记录、资料不足或查询未完成，请查看下方说明。"}</span></div> : null}
      {section === "risks" ? evidenceIds.length ? <RiskSources key={`sources-${evidenceIds.join(",")}`} dealId={dealId} evidenceIds={evidenceIds} /> : <p className={styles.mutedNote}>暂无来源记录，尚不能确认已完成外部核验。</p> : null}
      {screeningKeys.has(finding.check_key) && evidenceIds.length > 0 ? (
        <ScreeningRecord key={evidenceIds.join(",")} dealId={dealId} evidenceIds={evidenceIds} />
      ) : null}
      {finding.provider_response_evidence_id ? <div className={styles.sourceList}>
        <SourceButton id={finding.provider_response_evidence_id} label="查看核验记录" icon="file" onClick={onEvidence} />
      </div> : null}
    </div> : null}
  </details>;
}

function FindingCards({ deal, packet, onEvidence, initialFinding, section }: Pick<TwinSectionProps, "deal" | "packet" | "onEvidence" | "initialFinding"> & {
  section: "requirements" | "risks" | "compliance";
}) {
  const focusFinding = currentFinding(deal, initialFinding);
  const focusId = focusFinding?.id;
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => focusFinding ? new Set([focusFinding.check_key]) : new Set());
  useEffect(() => {
    if (focusId) document.getElementById(`finding-${focusId}`)?.scrollIntoView({ block: "nearest" });
  }, [focusId]);
  const findings = deal.findings.filter((finding) =>
    finding.is_current && !isRequirementFinding(deal, finding) && findingPanel(deal, finding) === section
      && !(finding.check_key === "market_import" && finding.status === "not_applicable"
        && deal.findings.some((item) => item.is_current
          && ["market_import_clearance", "market_import_research"].includes(item.check_key))),
  );
  if (!findings.length) {
    if (section === "requirements") return null;
    return <EmptySection icon={section === "compliance" ? "file" : "shield"}>{"暂无" + sectionCopy[section].title + "记录。"}</EmptySection>;
  }

  const primaryKeys = primaryFindings[section] ?? [];
  const primary = primaryKeys.flatMap((key) => findings.filter((finding) => finding.check_key === key));
  const other = findings.filter((finding) => !primaryKeys.includes(finding.check_key));
  const attention = other.filter((finding) =>
    finding.status !== "not_applicable" && (finding.status !== "met" || finding.freshness !== "current"),
  );
  const secondary = section === "requirements" ? [] : other.filter((finding) => !attention.includes(finding));
  const demoIdentity = deal.findings.some((finding) => finding.is_current && finding.check_key === "hualan_elbe_demo_profile");
  const missingContactScreen = section === "risks" &&
    primary.some(finding => finding.check_key === screeningKey) &&
    !primary.some(finding => finding.check_key === personScreeningKey);

  const packetByFinding = new Map(packet?.items.map(item => [item.finding_id, item]));
  function findingCard(finding: Finding) {
    const { title, icon, asset, light } = findingAppearance(deal, finding, demoIdentity);
    const item = packetByFinding.get(finding.id);
    const badge = item?.checklist_status ? checklistBadges[item.checklist_status] : null;
    const checklistTitle = item && item.label !== "其他核验记录" ? item.label : title;
    const noNewsLeads = newsKeys.has(finding.check_key) &&
      finding.status === "met" && Boolean(finding.zhihu_search_evidence_id);
    const showFindingBadge = !badge || noNewsLeads ||
      (badge === checklistBadges.verified && screeningKeys.has(finding.check_key));
    const open = expandedIds.has(finding.check_key);
    const detailId = `risk-${finding.id}`;
    const evidenceIds = finding.evidence_ids ?? [];
    const newsLeadIds = new Set(item?.news_search?.leads.map(lead => lead.evidence_id));
    const explanation = displayBusinessText(item?.explanation ?? finding.explanation);
    const zhihuSummary = newsKeys.has(finding.check_key) && finding.zhihu_search_evidence_id &&
      explanation && !explanation.includes("知乎");
    return <article key={finding.check_key} id={`finding-${finding.id}`} className={styles.riskCard} data-open={open}>
      <button type="button" className={styles.riskToggle} aria-expanded={open} aria-controls={detailId}
        onClick={() => setExpandedIds((current) => {
          const next = new Set(current);
          if (open) next.delete(finding.check_key);
          else next.add(finding.check_key);
          return next;
        })}>
        <span className={styles.riskMark} data-light={light}>
          {asset ? <Image src={`/artwork/sources/${asset}`} alt="" width={32} height={32} unoptimized /> : <Icon name={icon} size={21} />}
        </span>
        <span className={styles.riskLabel}>
          <strong>{checklistTitle}</strong>
          {finding.zhihu_discovery_evidence_id ? (
            <span className={styles.riskDiscovery}>知乎发现 · 报价前必核</span>
          ) : null}
          <span className={styles.riskBadges}>
            {badge && <StatusPill tone={badge.tone}>{badge.label}</StatusPill>}
            {showFindingBadge &&
              (finding.check_key === "market_import_clearance" && finding.status === "unresolved" && finding.freshness === "current"
              ? <StatusPill tone="warn">{complianceOwner(finding) === "buyer" ? "待买方提供" : complianceOwner(finding) === "supplier" ? "待我方提供" : "待处理"}</StatusPill>
              : <FindingPill finding={finding} confirmedLabel={
                finding.check_key === "counterparty_identity" && demoIdentity ? "资料已核对" :
                newsKeys.has(finding.check_key) ? (finding.zhihu_search_evidence_id ? "未发现同名线索" : undefined) : "已确认"
              } />)}
          </span>
        </span>
        <span className={styles.riskChevron}><Icon name="chevron" size={15} /></span>
      </button>
      <div id={detailId} className={styles.riskDetail} hidden={!open}>
        {open ? <>
          {explanation ? <p className={styles.explanation}>{zhihuSummary ? "知乎检索 · " : ""}{explanation}</p> : null}
          {item?.news_search && <RiskNewsSummary search={item.news_search} onEvidence={onEvidence} />}
          {finding.comparison ? <div className={styles.measurement}>
            <span>观测 {finding.comparison.observed ?? "未提供"}{finding.comparison.unit ? ` ${finding.comparison.unit}` : ""}</span>
            <span className={styles.measurementDivider}>/</span>
            <span>要求 {finding.comparison.required}{finding.comparison.unit ? ` ${finding.comparison.unit}` : ""}</span>
          </div> : null}
          {section === "risks" ? <VerificationDisclosure dealId={deal.id} section={section} finding={finding} evidenceIds={evidenceIds} onEvidence={onEvidence} /> : null}
          <div className={styles.rowFooter}>
            <span className={styles.mutedNote}>{finding.valid_until ? `有效至 ${formatDate(finding.valid_until)}` : `评估于 ${formatDate(finding.evaluated_at)}`}</span>
            <div className={styles.sourceList}>
              {section !== "risks" && finding.provider_response_evidence_id ? <SourceButton id={finding.provider_response_evidence_id}
                label="查看核验记录" icon="file" onClick={onEvidence} /> : null}
              {evidenceIds.filter((id) => id !== finding.provider_response_evidence_id && !newsLeadIds.has(id)).map((id) =>
              <SourceButton key={id} id={id}
                label={id === finding.zhihu_search_evidence_id ? "知乎检索记录" :
                  id === finding.zhihu_discovery_evidence_id ? "知乎来源" : evidenceReferenceLabel(deal, id)}
                onClick={onEvidence} />
            )}</div>
          </div>
          {finding.check_key === "market_import_clearance" && finding.kind === "buyer_import_clearance"
            && finding.status === "unresolved" && finding.freshness === "current" ? <BuyerClearanceEmail deal={deal} /> : null}
        </> : null}
      </div>
    </article>;
  }

  if (section === "compliance") {
    const ordered = [...primary, ...attention, ...secondary];
    const unassigned = ordered.filter((finding) => !complianceOwner(finding));

    return <>
      <div className={styles.complianceParties}>
        {complianceOwners.map(({ id, title }) => {
          const items = ordered.filter((finding) => complianceOwner(finding) === id);
          if (!items.length) return null;
          return <section key={id} aria-labelledby={`compliance-${id}-heading`}>
            <div className={styles.subheading}><h3 id={`compliance-${id}-heading`}>{title}</h3></div>
            <div className={styles.riskGrid}>{items.map(findingCard)}</div>
          </section>;
        })}
      </div>
      {unassigned.length ? <details className={styles.riskBackground} open={unassigned.some((finding) =>
        finding.id === focusFinding?.id || attention.includes(finding) ||
        (primary.includes(finding) && finding.status !== "not_applicable" &&
          (finding.status !== "met" || finding.freshness !== "current"))
      ) || undefined}>
        <summary>其他合规记录（{unassigned.length}）</summary>
        <div className={styles.riskGrid}>{unassigned.map(findingCard)}</div>
      </details> : null}
    </>;
  }

  return <>
    {section === "risks" ? <p className={styles.riskDisclaimer}>筛查结果仅代表所列来源与查询范围，不等于交易方安全保证。</p> : null}
    <div className={styles.riskGrid}>
      {(section === "requirements" ? findings : [...primary, ...attention]).flatMap(finding =>
        finding.check_key === screeningKey && missingContactScreen ? [
          findingCard(finding),
          <article key={personScreeningKey} className={styles.riskCard}>
            <div className={styles.riskToggle}>
              <span className={styles.riskMark} data-light="true">
                <Image src="/artwork/sources/opensanctions.png" alt="" width={32} height={32} unoptimized />
              </span>
              <span className={styles.riskLabel}>
                <strong>OpenSanctions 筛查 · 买方联系人</strong>
                <span className={styles.riskBadges}><StatusPill>未筛查</StatusPill></span>
                <span className={styles.mutedNote}>提供具名买方联系人后，可按人名核验。</span>
              </span>
            </div>
          </article>,
        ] : [findingCard(finding)],
      )}
    </div>
    {secondary.length ? <details className={styles.riskBackground}
      open={secondary.some((finding) => finding.id === focusFinding?.id) || undefined}>
      <summary>其他{sectionCopy[section].title}记录（{secondary.length}）</summary>
      <div className={styles.riskGrid}>{secondary.map(findingCard)}</div>
    </details> : null}
  </>;
}

function EvidenceSection({
  deal, nativeEvidence, canReview, busyAction, reviewDocumentId, onEvidence, onDocument, onSelectDocumentReview, onReviewDocument,
}: Pick<TwinSectionProps, "deal" | "nativeEvidence" | "busyAction" | "reviewDocumentId" | "onEvidence" | "onDocument" | "onSelectDocumentReview" | "onReviewDocument"> & { canReview: boolean }) {
  const evidenceIds = citedEvidenceIds(deal);
  const buyerFileEvidence = deal.findings.find((finding) =>
    finding.is_current && finding.check_key === "hualan_elbe_demo_profile",
  )?.evidence_ids?.[0];
  const marketResearchIds = new Set(deal.findings.filter((finding) => finding.check_key === backgroundResearchKey)
    .flatMap((finding) => finding.evidence_ids ?? []));
  const hasQuantityRule = deal.requirements.some((requirement) => requirement.rule_type === "minimum_quantity");
  const packingEvidenceIds = new Set(deal.findings.filter((finding) =>
    finding.is_current && finding.kind === "supplier_compliance_evidence",
  ).flatMap((finding) => finding.evidence_ids ?? []));
  const measurementRequirements = new Set(deal.requirements.filter((requirement) =>
    requirement.rule_type === "documented_minimum_performance").map((requirement) => requirement.id));
  const measurementEvidenceIds = new Set(deal.findings.filter((finding) =>
    finding.is_current && finding.requirement_id && measurementRequirements.has(finding.requirement_id)
  ).flatMap((finding) => finding.evidence_ids ?? []));

  return <div className={styles.evidenceContent}>
    <div>
      <div className={styles.subheading}><h3>已连接文档</h3><span>{deal.documents.length}</span></div>
      {deal.documents.length ? <div className={styles.list}>{deal.documents.map((document) => {
        const version = document.latest_version;
        const reviewState = nativeEvidence ? document.review_state : undefined;
        const pending = reviewState === "pending";
        const packing = packingEvidenceIds.has(document.id);
        const measurement = measurementEvidenceIds.has(document.id);
        const reviewOpen = pending && canReview && reviewDocumentId === document.id;
        const documentMeta = [
          version.file_name !== document.title ? version.file_name : null,
          version.version_no > 1 ? `版本 ${version.version_no}` : null,
          reviewState ? null : parseStateLabels[version.parse_state] ?? version.parse_state,
        ].filter(Boolean).join(" · ");
        return <article key={document.id} className={styles.documentRow}>
          <div className={styles.documentIcon}><Icon name="file" size={17} /></div>
          <div className={styles.rowBody}>
            <div className={styles.rowHeader}>
              <div className={styles.rowTitleGroup}>
                <h4 className={styles.rowTitle}>{document.title}</h4>
                {documentMeta ? <p className={styles.fileMeta}>{documentMeta}</p> : null}
              </div>
              {reviewState ? <StatusPill tone={pending ? "warn" : reviewState === "accepted" ? "good" : "muted"}>
                {pending ? "待人工复核" : reviewState === "accepted" ? "已采纳" : "已拒绝"}
              </StatusPill> : null}
              {nativeEvidence ? null : <button type="button" className={styles.openButton} onClick={() => onDocument(version.id)}><Icon name="external" size={13} />打开原文件</button>}
            </div>
            {nativeEvidence ? (
              <>
                {document.reference_id && document.units != null ? <p className={styles.fileMeta}>业绩编号 {document.reference_id} · 数量 {document.units.toLocaleString("zh-CN")}</p> : null}
                <div className={styles.sourceList}>
                  {reviewState ? <SourceButton id={document.id} label="查看摘录" onClick={onEvidence} /> : null}
                  <button type="button" className={styles.openButton} onClick={() => onDocument(version.id)}><Icon name="external" size={13} />下载原文件</button>
                  {pending && canReview && !reviewOpen ? <button type="button" className={styles.openButton} disabled={busyAction !== null} onClick={() => onSelectDocumentReview(document.id)}><Icon name="shield" size={13} />复核文件</button> : null}
                </div>
                {reviewOpen ? <TwinDocumentReview title={document.title} busy={busyAction === document.id} disabled={busyAction !== null} hasQuantityRule={hasQuantityRule && !packing && !measurement} packing={packing} measurement={measurement}
                  onSubmit={(decision, referenceId, units, reason) => onReviewDocument(document.id, decision, referenceId, units, reason)}
                  onCancel={() => onSelectDocumentReview(null)} /> : null}
              </>
            ) : null}
          </div>
        </article>;
      })}</div> : <EmptySection icon="file">还没有文档，上传相关 PDF 后解析出的证据会进入这里。</EmptySection>}
    </div>
    <div>
      <div className={styles.subheading}><h3>当前被引用的来源</h3><span>{evidenceIds.length}</span></div>
      {evidenceIds.length ? <div className={styles.sourceArchive} aria-label="引用来源分组">
        {evidenceArchiveGroups(deal, evidenceIds, buyerFileEvidence, marketResearchIds).map((group) => <details key={group.key} className={styles.sourceDisclosure}>
          <summary className={styles.sourceSummary}>
            <span className={styles.sourceSummaryTitle}><strong>{group.title}</strong>{group.kind.startsWith("已连接文档") ? <small>PDF</small> : null}</span>
            <span className={styles.sourceSummaryCount}>{group.items.length} 条引用</span>
          </summary>
          <div className={styles.sourceArchiveItems}>
            {group.items.map((entry) => <div key={entry.id} className={styles.sourceArchiveItem}>
              <span className={styles.sourceArchiveItemLabel}>{entry.label}</span>
              <SourceButton id={entry.id} label={entry.isDocument ? "查看摘录" : "查看证据"} onClick={onEvidence} />
            </div>)}
          </div>
        </details>)}
      </div> : <p className={styles.emptyInline}>当前判断没有绑定可见来源。</p>}
    </div>
  </div>;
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
