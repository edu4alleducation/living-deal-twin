"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { useTwinDrawerReady } from "@/components/twin-drawer-motion";
import { Dropdown } from "@/components/dropdown";
import { RegionLabel } from "@/components/region-label";
import { Button, Icon, StatusPill, formatDate, fieldClass } from "@/components/ui";
import { actionSection, displayActionText, displayBusinessText } from "@/lib/deal-presentation";
import type { components } from "@/lib/generated/api";
import { peekApiRead, productApi } from "@/lib/product-api/client";
import type { Action, Capability, DealDetail, Evidence, Finding, Requirement, RequirementReview } from "@/lib/product-api/types";

import { getFindingTitle } from "@/lib/twin-panel-presentation";
import { assessmentArea, complianceSummary, complianceTitle, conciseText, evidenceAreas, findingEvidenceIds, getAssessmentCounts, getAssessmentGroups, requirementObservation, requirementVerdict } from "@/lib/twin-overview-assessment";

import { BuyerClearanceEmail } from "@/components/buyer-clearance-email";
import { TwinDocumentReview } from "@/components/twin-document-review";

import styles from "./twin-detail-sections.module.css";
import previewStyles from "./twin-section-preview.module.css";

type ReviewInput = Omit<RequirementReview, "base_revision">;
type ReviewRequirement = (requirement: Requirement, review: ReviewInput) => Promise<boolean>;

type TwinSectionName = "requirements" | "risks" | "compliance" | "evidence" | "actions";
type ActionContext = "requirements" | "risks" | "compliance" | "evidence" | "commercial";
type QuotePacket = components["schemas"]["QuotePacket"];

export type TwinPreviewSelection = { requirementId?: string; findingId?: string; sourceKey?: string; group?: "clean" | "incomplete" };

export type TwinSectionProps = {
  initialSelection?: TwinPreviewSelection;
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
}

function isRequirementHistory(requirement: Requirement) {
  return ["rejected", "retired", "superseded"].includes(requirement.review_status);
}

function citedEvidenceIds(deal: DealDetail) {
  return Array.from(new Set([
    ...deal.findings.flatMap((finding) => [...(finding.evidence_ids ?? []), ...[finding.provider_response_evidence_id, finding.zhihu_discovery_evidence_id, finding.zhihu_search_evidence_id].filter((id): id is string => Boolean(id))]),
    ...deal.requirements.flatMap((requirement) => requirement.clause_evidence_id ? [requirement.clause_evidence_id] : []),
  ]));
}

type EvidenceSource = {
  key: string;
  title: string;
  kind: string;
  icon: "file" | "link";
  ids: string[];
  document?: DealDetail["documents"][number];
};

type EvidenceMetadata = Pick<Evidence, "id" | "provenance" | "document_version_id">;

function sourceUrlKey(value: string | null | undefined) {
  return value?.replace(/#.*$/, "") || undefined;
}

function evidenceSources(deal: DealDetail, resolved: Map<string, EvidenceMetadata>): EvidenceSource[] {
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

function useEvidenceSourceMetadata(deal: DealDetail) {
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
  return { resolved };
}

export function getTwinOverviewCounts(deal: DealDetail, packet?: QuotePacket | null) {
  const { pendingRequirements, pendingRisks, pendingCompliance } = getAssessmentCounts(deal, packet);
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

function PanelMark({ icon, state }: { icon: string | null; state?: string }) {
  return <span className={styles.panelMark} data-state={state} data-panel-icon={icon ?? "none"} aria-hidden="true">
    {icon === "flag" ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 21V4m0 0c5-5 9 5 14 0v10c-5 5-9-5-14 0" />
    </svg> : icon === "clipboard" ? <svg width="22" height="24" viewBox="0 0 24 26" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M8 4H5a2 2 0 0 0-2 2v17a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-3"/><rect x="8" y="2" width="8" height="5" rx="1.5"/><path d="M7 12h10M7 16h10M7 20h7"/></svg> : icon ? <Icon name={icon} size={18} stroke={1.5} /> : null}
  </span>;
}

function PanelToggle({ id, title, description, icon, state, status, expanded, onToggle, children }: {
  id: string; title: string; description?: string | null; icon: string | null; state?: string;
  status?: ReactNode; expanded: boolean; onToggle: () => void; children?: ReactNode;
}) {
  const drawerReady = useTwinDrawerReady();
  return <div className={styles.panelRow}>
    <button type="button" className={styles.panelToggle} data-panel-toggle aria-expanded={expanded && drawerReady}
      aria-controls={id} onClick={onToggle}>
      <PanelMark icon={icon} state={state} />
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

function useAnimatedReveal(requestedExpanded: boolean, unmountOnClose = false) {
  const drawerReady = useTwinDrawerReady();
  const expanded = requestedExpanded && drawerReady;
  const bodyRef = useRef<HTMLDivElement>(null);
  const previousExpanded = useRef(false);
  const [hidden, setHidden] = useState(!expanded);
  const [open, setOpen] = useState(expanded);
  const [renderContent, setRenderContent] = useState(!unmountOnClose || expanded);

  useLayoutEffect(() => {
    const element = bodyRef.current;
    if (!element || expanded === previousExpanded.current) {
      if (element && expanded) element.style.height = "auto";
      return;
    }
    previousExpanded.current = expanded;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame: number | null = null;
    let frame2: number | null = null;
    let timeout: number | null = null;
    const finish = () => {
      element.style.height = expanded ? "auto" : "0px";
      if (expanded) {
        setHidden(false);
        setOpen(true);
        setRenderContent(true);
      } else {
        setHidden(true);
        setOpen(false);
        if (unmountOnClose) setRenderContent(false);
      }
    };
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target === element && event.propertyName === "height") finish();
    };

    if (expanded) {
      element.style.height = "0px";
      if (reduced) {
        timeout = window.setTimeout(() => {
          setHidden(false);
          setOpen(true);
          setRenderContent(true);
          element.style.height = "auto";
        }, 0);
      } else {
        element.addEventListener("transitionend", onTransitionEnd);
        frame = window.requestAnimationFrame(() => {
          setHidden(false);
          setOpen(true);
          setRenderContent(true);
          frame2 = window.requestAnimationFrame(() => { element.style.height = `${element.scrollHeight}px`; });
        });
        timeout = window.setTimeout(finish, 260);
      }
    } else {
      element.style.height = `${element.getBoundingClientRect().height}px`;
      if (reduced) {
        timeout = window.setTimeout(finish, 0);
      } else {
        element.addEventListener("transitionend", onTransitionEnd);
        frame = window.requestAnimationFrame(() => { element.style.height = "0px"; });
        timeout = window.setTimeout(finish, 260);
      }
    }

    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      if (frame2 !== null) window.cancelAnimationFrame(frame2);
      if (timeout !== null) window.clearTimeout(timeout);
      element.removeEventListener("transitionend", onTransitionEnd);
    };
  }, [expanded, unmountOnClose]);

  return { bodyRef, hidden, open, renderContent };
}

function AnimatedPanelBody({ id, expanded, children }: { id: string; expanded: boolean; children: ReactNode }) {
  const { bodyRef, hidden, renderContent } = useAnimatedReveal(expanded, true);
  return <div
    ref={bodyRef}
    id={id}
    className={styles.panelBodyReveal}
    hidden={hidden}
    aria-hidden={!expanded}
    inert={!expanded ? true : undefined}
  >
    {renderContent ? children : null}
  </div>;
}

function AnimatedDetails({ className, summaryClassName, requestedOpen = false, summary, children }: {
  className: string;
  summaryClassName?: string;
  requestedOpen?: boolean;
  summary: ReactNode;
  children: ReactNode;
}) {
  const drawerReady = useTwinDrawerReady();
  const previousRequestedOpen = useRef(requestedOpen);
  const [expanded, setExpanded] = useState(requestedOpen);

  useEffect(() => {
    if (requestedOpen === previousRequestedOpen.current) return;
    previousRequestedOpen.current = requestedOpen;
    const frame = window.requestAnimationFrame(() => setExpanded(requestedOpen));
    return () => window.cancelAnimationFrame(frame);
  }, [requestedOpen]);

  const { bodyRef, open } = useAnimatedReveal(expanded);

  return <details className={className} open={open}>
    <summary className={summaryClassName} aria-expanded={expanded && drawerReady} onClick={event => {
      event.preventDefault();
      setExpanded(current => !current);
    }}>{summary}</summary>
    <div ref={bodyRef} className={styles.detailsBodyReveal} aria-hidden={!expanded} inert={!expanded ? true : undefined}>
      {children}
    </div>
  </details>;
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
  return <section className={styles.purchaseSummary} aria-label="采购明细">
    <ul>
      {deal.purchase_schedule?.map((item, index) => <li key={`${item.evidence_id}:${index}`} className={styles.purchaseItem}>
        <span className={styles.purchaseModel}>{item.model} × {item.quantity} {/^units?$/i.test(item.unit) ? "件" : item.unit}</span>
        <button type="button" className={styles.purchaseLink} onClick={() => void onEvidence(item.evidence_id)}>采购原文 <Icon name="arrow" size={16} /></button>
      </li>)}
    </ul>
  </section>;
}

export function TwinSection({
  section, deal, busyAction, capabilities, onEvidence, onDocument, onUpload, onResolve,
  onReviewRequirement, onEvaluateRequirement, onShowReviews, nativeEvidence, reviewDocumentId,
  onSelectDocumentReview, onReviewDocument, initialFinding, initialSelection, packet,
}: TwinSectionProps) {
  const copy = sectionCopy[section];
  const [sourceCount, setSourceCount] = useState<number | null>(null);
  const claimsReady = !nativeEvidence && deal.active_jobs.some((job) => job.status === "needs_review");
  const canUpload = deal.status === "active" && capabilities.includes("evidence_upload") && deal.allowed_commands.includes("upload_evidence");
  const canReview = deal.status === "active" && capabilities.includes("fact_review") && deal.allowed_commands.includes("review");
  const counts = getAssessmentCounts(deal, packet);
  const count = section === "requirements" ? counts.requirementTotal : section === "risks" ? counts.pendingRisks : counts.pendingCompliance;

  return <section className={`${styles.section} ${section !== "actions" ? styles.assessment : ""}`} data-assessment={section} aria-labelledby={`${section}-heading`}>
    <div className={styles.heading}>
      <div className={styles.headingText}>
        <h2 id={`${section}-heading`} className={styles.title}>
          <span className={styles.headingIcon}><Icon name={{ requirements: "cube", risks: "warning", compliance: "shield", evidence: "layers", actions: "arrow" }[section]} size={18} /></span>
          {copy.title}
          {section === "evidence" && sourceCount !== null ? <span className={styles.headerMeta}>{sourceCount} 个来源</span> : null}
        </h2>
      </div>
      {section !== "evidence" && section !== "actions" ? <span className={styles.headerMeta}>{count} {section === "requirements" ? "项要求" : section === "risks" ? "项待核对" : "项待处理"}</span> : null}
      {section === "evidence" && nativeEvidence && canUpload ? <button type="button" className={styles.panelAction} disabled={busyAction !== null} onClick={() => onUpload()}><Icon name="upload" size={14} />上传 PDF</button> : null}
      {section === "evidence" && claimsReady && canReview ? <button type="button" className={styles.panelAction} onClick={onShowReviews}><Icon name="shield" size={14} />打开事实复核</button> : null}
    </div>
    <div className={styles.content} data-assessment-scroll={section !== "actions" ? "" : undefined}>
      {section === "requirements" && Boolean(deal.purchase_schedule?.length) &&
        <PurchaseSchedule deal={deal} onEvidence={onEvidence} />}
      {section === "requirements" ? <RequirementsSection key={"requirements:" + (initialFinding ?? "")} deal={deal} busyAction={busyAction} capabilities={capabilities} onEvidence={onEvidence} onReview={onReviewRequirement} onUpload={onUpload} onEvaluate={onEvaluateRequirement} nativeEvidence={nativeEvidence} canUpload={canUpload} initialFinding={initialFinding} initialSelection={initialSelection} /> : null}
      {section === "requirements" || section === "risks" || section === "compliance" ? (
        <FindingCards key={"findings:" + (initialFinding ?? "")} deal={deal} packet={packet} onEvidence={onEvidence} initialFinding={initialFinding} initialSelection={initialSelection} section={section} busyAction={busyAction} capabilities={capabilities} onUpload={onUpload} onResolve={onResolve} />
      ) : null}
      {section === "evidence" ? (
        <EvidenceSection
          initialSelection={initialSelection}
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
    </div>
  </section>;
}

export type TwinSectionPreviewProps = {
  section: "requirements" | "risks" | "compliance" | "evidence";
  deal: DealDetail;
  packet?: QuotePacket | null;
  onOpen: (selection?: TwinPreviewSelection) => void;
  onSourceCount?: (count: number) => void;
};

export function TwinSectionPreview({ section, deal, packet, onOpen, onSourceCount }: TwinSectionPreviewProps) {
  return <div className={previewStyles.preview} data-preview-section={section}>
    {section === "requirements" ? <RequirementsPreview deal={deal} onOpen={onOpen} /> : null}
    {section === "risks" || section === "compliance" ? <AssessmentPreview deal={deal} packet={packet} section={section} onOpen={onOpen} /> : null}
    {section === "evidence" ? <EvidencePreview deal={deal} onOpen={onOpen} onSourceCount={onSourceCount} /> : null}
  </div>;
}

function usePreviewCapacity(maximum: number, rowHeight: number, reservedHeight: number, contentVersion: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(1);
  const [measurement, setMeasurement] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const compact = window.matchMedia("(max-width: 960px)").matches;
      const available = element.clientHeight;
      const allFit = maximum * rowHeight <= available;
      setLimit(compact ? Math.min(maximum, 3) : allFit ? maximum : Math.max(1, Math.min(maximum, Math.floor((available - reservedHeight) / rowHeight))));
      setMeasurement(current => current + 1);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [maximum, rowHeight, reservedHeight]);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || limit <= 1) return;
    const check = () => {
      if (element.lastElementChild && element.lastElementChild.getBoundingClientRect().bottom > element.getBoundingClientRect().bottom + 1) {
        setLimit(current => current === limit ? Math.max(1, current - 1) : current);
      }
    };
    check();
    const observer = new ResizeObserver(check);
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  }, [limit, measurement, contentVersion]);
  return { ref, limit };
}

function PreviewEmpty({ children }: { children: string }) {
  return <p className={previewStyles.empty} role="status">{children}</p>;
}

function PreviewFlag() {
  return <span className={previewStyles.flag} aria-hidden="true">
    <svg width="22" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 21V4m0 0c5-5 9 5 14 0v10c-5-5-9-5-14 0" />
    </svg>
  </span>;
}

function PreviewPurchaseSchedule({ deal, onOpen }: Pick<TwinSectionPreviewProps, "deal" | "onOpen">) {
  const schedule = deal.purchase_schedule ?? [];
  if (!schedule.length) return null;
  return <section className={previewStyles.purchase} aria-label="采购明细">
    <ul>
      {schedule.slice(0, 1).map((item, index) => <li key={`${item.evidence_id}:${index}`} className={previewStyles.purchaseRow}>
        <span className={previewStyles.purchaseModel}>{item.model} × {item.quantity} {/^units?$/i.test(item.unit) ? "件" : item.unit}</span>
        <button type="button" className={previewStyles.openLink} onClick={() => onOpen()}>采购原文 <Icon name="arrow" size={14} /></button>
      </li>)}
    </ul>
    {schedule.length > 1 ? <button type="button" className={previewStyles.more} onClick={() => onOpen()}>+ {schedule.length - 1} 项采购明细 <Icon name="arrow" size={14} /></button> : null}
  </section>;
}

function RequirementsPreview({ deal, onOpen }: Pick<TwinSectionPreviewProps, "deal" | "onOpen">) {
  const rows = deal.requirements.filter(requirement => !isRequirementHistory(requirement) && requirement.applicability !== "not_applicable")
    .map(requirement => {
      const finding = findingForRequirement(deal, requirement.id);
      const verdict = requirementVerdict(requirement, finding);
      return { requirement, finding, verdict, needsAttention: verdict !== "met" };
    })
    .sort((a, b) => Number(b.needsAttention) - Number(a.needsAttention));
  const { ref, limit } = usePreviewCapacity(Math.max(1, rows.length), 54, 24, `${deal.revision}:${rows.length}`);
  const visibleRows = rows.slice(0, limit);
  const hiddenCount = Math.max(0, rows.length - visibleRows.length);

  return <div className={previewStyles.requirementsPreview}>
    <PreviewPurchaseSchedule deal={deal} onOpen={onOpen} />
    {visibleRows.length ? <div className={previewStyles.table}>
      <div className={previewStyles.tableHead} aria-hidden="true"><span>买方要求</span><span>我方依据</span><span>判断</span><span /></div>
      <div ref={ref} className={previewStyles.requirementRows}>
      <ol className={previewStyles.list} aria-label="产品适配要求">
        {visibleRows.map(({ requirement, finding, verdict }) => {
          const label = requirementLabel(deal, requirement);
          const status = requirementStatusLabel(requirement, finding, verdict);
          const state = verdict === "met" ? "supported" : finding?.status === "not_met" ? "flagged" : "needs_info";
          const sources = Array.from(new Set([...(requirement.clause_evidence_id ? [requirement.clause_evidence_id] : []), ...(finding?.evidence_ids ?? [])]));
          return <li key={requirement.id} className={previewStyles.row} data-state={state}>
            <button type="button" className={previewStyles.requirement} aria-label={`${label} · ${verdict === "met" ? "满足" : verdict === "unmet" ? "未满足" : status ?? "未确认"}`} onClick={() => onOpen({ requirementId: requirement.id })}>
              <span className={previewStyles.requirementBuyer}><strong>{label}</strong>{requirement.test_conditions?.length ? <small>条件：{requirement.test_conditions.join("、")}</small> : null}</span>
              <span className={previewStyles.requirementEvidence}><span>{requirementObservation(finding)}</span><small><Icon name="file" size={13} />依据 {sources.length}</small></span>
              <span className={previewStyles.verdict} data-verdict={verdict} aria-hidden="true">{verdict === "met" ? <Icon name="check" size={20} stroke={2} /> : verdict === "unmet" ? <Icon name="close" size={19} stroke={1.8} /> : <span>{status}</span>}</span>
              <span className={previewStyles.chevron}><Icon name="chevron" size={15} stroke={1.5} /></span>
            </button>
          </li>;
        })}
      </ol>
      {hiddenCount > 0 ? <button type="button" className={previewStyles.more} onClick={() => onOpen()}>+ {hiddenCount} 项要求 <Icon name="arrow" size={14} /></button> : null}
      </div>
    </div> : <PreviewEmpty>{deal.requirements.length ? "暂无适用的结构化要求。" : "还没有结构化要求。"}</PreviewEmpty>}
  </div>;
}

function findingPreviewSecondary(deal: DealDetail, finding: Finding, item: ReturnType<typeof getAssessmentGroups>["all"][number]["item"], section: "risks" | "compliance") {
  const explanation = displayBusinessText(item?.explanation ?? finding.explanation);
  if (section === "compliance") return compliancePreviewSummary(finding, explanation ?? "");
  const subject = item?.news_search?.subject?.trim() || [item?.explanation, finding.explanation]
    .map(value => (value?.match(/检索对象[：:]\s*([^。；\n]+)/u)?.[1] || value?.match(/发现候选匹配[：:]\s*([^（(。；\n]+)/u)?.[1])?.replace(/（[^）]*）$/u, "").trim())
    .find((value): value is string => Boolean(value));
  if (subject) return "检索对象：" + subject;
  if (finding.check_key === "adverse_news") return "检索对象：" + (deal.parties.find(party => party.role === "buyer")?.company_name ?? deal.opportunity?.buyer_label ?? "买方企业");
  return findingSummary(explanation);
}

function compliancePreviewSummary(finding: Finding, explanation: string) {
  return conciseText(complianceSummary(finding, explanation)
    .replace(/(^| · )请(?:补充|确认|提供)\s*/u, "$1")
    .replace(/\s*[，,]\s*以核对出口限制.*$/u, ""), 70);
}

function AssessmentPreview({ deal, packet, section, onOpen }: Pick<TwinSectionPreviewProps, "deal" | "packet" | "onOpen"> & { section: "risks" | "compliance" }) {
  const groups = getAssessmentGroups(deal, packet, section);
  const showingClean = groups.main.length === 0 && groups.clean.length > 0;
  const rows = groups.main.length ? groups.main : showingClean ? groups.clean : groups.incomplete;
  const cleanCount = groups.main.length > 0 && section === "risks" ? groups.clean.length : 0;
  const { ref, limit } = usePreviewCapacity(Math.max(1, rows.length), 54, 24, `${deal.revision}:${rows.length}`);
  useCircleFlow(ref, `${deal.id}:${section}:${limit}:${rows.length}:${cleanCount}`, section === "compliance" ? "right" : "left");
  const visibleRows = rows.slice(0, limit);
  const hiddenCount = rows.length - visibleRows.length;

  return <div ref={ref} className={previewStyles.fitted}>
    {visibleRows.length ? <div className={previewStyles.findingList}>
      {visibleRows.map(({ finding, item, display }) => {
        const secondary = showingClean ? null : findingPreviewSecondary(deal, finding, item, section);
        const status = findingStatusLabel(section, finding, display);
        return <button key={finding.id} type="button" className={previewStyles.finding} data-circle-flow data-state={display.state} aria-label={`${findingTitle(deal, finding)} · ${status}`} onClick={() => onOpen({ findingId: finding.id })}>
          {showingClean ? <span className={previewStyles.completedIcon}><Icon name="check" size={21} /></span> : <PreviewFlag />}
          <span className={previewStyles.findingCopy}><strong>{findingTitle(deal, finding)}</strong>{secondary ? <small>{secondary}</small> : null}</span>
          <span className={previewStyles.findingStatus}>{status}</span>
          <span className={previewStyles.chevron}><Icon name="chevron" size={15} stroke={1.5} /></span>
        </button>;
      })}
    </div> : <PreviewEmpty>{section === "risks" ? "暂无待核对风险。" : "暂无待处理合规项。"}</PreviewEmpty>}
    {hiddenCount > 0 ? <button type="button" className={previewStyles.more} data-circle-flow onClick={() => onOpen(showingClean ? { group: "clean" } : undefined)}>+ {hiddenCount} 项{showingClean ? "已完成检查" : section === "risks" ? "检查" : "合规检查"} <Icon name="arrow" size={14} /></button> : null}
    {cleanCount > 0 ? <button type="button" className={previewStyles.disclosure} data-circle-flow onClick={() => onOpen({ group: "clean" })}>未发现风险 · {cleanCount} 项检查 <Icon name="chevron" size={14} /></button> : null}
  </div>;
}

function useCircleFlow(ref: RefObject<HTMLDivElement | null>, version: string, side: "left" | "right" = "left") {
  useLayoutEffect(() => {
    const root = ref.current;
    const hub = root?.closest("[data-twin-overview-grid]")?.querySelector<HTMLElement>("[data-overview-dog]");
    if (!root || !hub) return;
    const rows = Array.from(root.querySelectorAll<HTMLElement>("[data-circle-flow]"));
    let frame = 0;
    const update = () => {
      const circle = hub.getBoundingClientRect();
      const centerX = circle.left + circle.width / 2;
      const centerY = circle.top + circle.height / 2;
      const rootBounds = root.getBoundingClientRect();
      const scale = rootBounds.width / Math.max(root.offsetWidth, 1);
      const radius = circle.width / 2 + 14 * scale;
      const desktop = window.matchMedia("(min-width: 961px)").matches;
      for (const row of rows) {
        const bounds = row.getBoundingClientRect();
        const distanceY = Math.max(bounds.top - centerY, centerY - bounds.bottom, 0);
        const extent = Math.sqrt(Math.max(0, radius * radius - distanceY * distanceY));
        const inset = desktop && distanceY < radius
          ? Math.max(0, Math.ceil((side === "left" ? centerX + extent + 10 * scale - rootBounds.left : rootBounds.right - (centerX - extent - 10 * scale)) / scale)) : 0;
        row.style.setProperty("--circle-inset", `${inset}px`);
      }
    };
    const observer = new ResizeObserver(() => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(update);
    });
    for (const element of [root, hub, ...rows]) observer.observe(element);
    update();
    return () => { observer.disconnect(); window.cancelAnimationFrame(frame); };
  }, [ref, version, side]);
}

function EvidencePreview({ deal, onOpen, onSourceCount }: Pick<TwinSectionPreviewProps, "deal" | "onOpen" | "onSourceCount">) {
  const { resolved } = useEvidenceSourceMetadata(deal);
  const sources = evidenceSources(deal, resolved);
  const { ref, limit } = usePreviewCapacity(Math.max(1, sources.length), 54, 24, `${deal.revision}:${sources.length}`);
  useCircleFlow(ref, `${deal.id}:${limit}:${sources.length}`);
  const visibleSources = sources.slice(0, limit);
  const hiddenCount = Math.max(0, sources.length - visibleSources.length);
  useEffect(() => { onSourceCount?.(sources.length); }, [onSourceCount, sources.length]);

  return sources.length ? <div ref={ref} className={previewStyles.fitted}>
    <div className={previewStyles.evidenceList} aria-label="证据来源">
      {visibleSources.map(source => {
        const areas = evidenceAreas(deal, source.ids).filter(area => area !== "evidence").map(area => sectionCopy[area].title).join(" · ") || "未关联";
        return <button key={source.key} type="button" className={previewStyles.evidence} data-circle-flow aria-label={`打开证据来源：${source.title}`} onClick={() => onOpen({ sourceKey: source.key })}>
          <span className={previewStyles.evidenceIcon}><Icon name={source.icon} size={17} stroke={1.5} /></span>
          <span className={previewStyles.evidenceCopy}><strong>{source.title}</strong><small>{source.kind} · {areas}</small></span>
          <span className={previewStyles.chevron}><Icon name="chevron" size={15} stroke={1.5} /></span>
        </button>;
      })}
    </div>
    {hiddenCount > 0 ? <button type="button" className={previewStyles.more} data-circle-flow onClick={() => onOpen()}>+ {hiddenCount} 个来源 <Icon name="arrow" size={14} /></button> : null}
  </div> : <div ref={ref} className={previewStyles.fitted}><PreviewEmpty>还没有来源。</PreviewEmpty></div>;
}

function RequirementsSection({
  deal, busyAction, capabilities, canUpload, nativeEvidence, onEvidence, onReview, onUpload, onEvaluate, initialFinding, initialSelection,
}: {
  deal: DealDetail; busyAction: string | null; capabilities: Capability[]; canUpload: boolean;
  nativeEvidence: boolean; initialFinding?: string; initialSelection?: TwinPreviewSelection; onEvidence: (id: string) => void;
  onReview: ReviewRequirement; onEvaluate: (id: string) => void; onUpload: (id: string) => void;
}) {
  const drawerReady = useTwinDrawerReady();
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => {
    const id = initialSelection?.requirementId ?? currentFinding(deal, initialFinding)?.requirement_id;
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
      <div className={styles.requirementTableHead} aria-hidden="true"><span>买方要求</span><span>我方依据</span><span>判断</span><span /></div>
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
        const status = requirementStatusLabel(requirement, finding, requirementVerdict(requirement, finding), canEvaluate, Boolean(uploadAction));
        const comparison = finding?.comparison;
        const explanation = displayActionText(finding?.explanation);
        const verdict = requirementVerdict(requirement, finding);
        const label = requirementLabel(deal, requirement);
        return <li key={requirement.id} className={`${styles.panelItem} ${styles.requirementMatch}`} data-panel-item
          data-requirement-id={requirement.id} data-supported={supported} data-state={state}>
          <button type="button" className={styles.requirementMatchToggle} data-panel-toggle aria-expanded={expanded && drawerReady}
            aria-controls={"requirement-" + requirement.id} aria-label={label + " · " + (verdict === "met" ? "满足" : verdict === "unmet" ? "未满足" : status ?? "未确认")}
            onClick={() => setExpandedIds(current => {
              const next = new Set(current);
              if (expanded) next.delete(requirement.id); else next.add(requirement.id);
              return next;
            })}>
            <span className={styles.requirementBuyer}><strong>{label}</strong>{requirement.test_conditions?.length ? <small>条件：{requirement.test_conditions.join("、")}</small> : null}</span>
            <span className={styles.requirementEvidence}><span>{requirementObservation(finding)}</span><small><Icon name="file" size={15} /> 依据 {sources.length}</small></span>
            <span className={styles.requirementVerdict} data-verdict={verdict} aria-hidden="true">{verdict === "met" ? <Icon name="check" size={25} stroke={2} /> : verdict === "unmet" ? <Icon name="close" size={23} stroke={1.8} /> : <span>{status}</span>}</span>
            <span className={styles.panelChevron}><Icon name="chevron" size={16} stroke={1.5} /></span>
          </button>
          <AnimatedPanelBody id={"requirement-" + requirement.id} expanded={expanded}>
            <div className={styles.panelBody}>
              {canEvaluate || uploadAction ? <div className={styles.panelActions}><button type="button" className={styles.panelAction} disabled={busyAction !== null}
                onClick={() => canEvaluate ? onEvaluate(requirement.id) : uploadAction && onUpload(uploadAction.id)}>{canEvaluate ? "上传资料核验" : "补充报告"}</button></div> : null}
              <dl className={styles.panelFacts}>
                <dt>买方要求</dt><dd>{comparison ? (comparison.operator === "gte" ? "≥" : comparison.operator === "lte" ? "≤" : "=") + " " + comparison.required + (comparison.unit ? " " + comparison.unit : "") : requirement.label}</dd>
                {comparison ? <><dt>已有结果</dt><dd>{comparison.observed ?? "未提供"}{comparison.unit ? " " + comparison.unit : ""}</dd></> : null}
                {explanation ? <><dt>核验说明</dt><dd>{explanation}</dd></> : null}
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
          </AnimatedPanelBody>
        </li>;
      })}
    </ol></div> : null}
    {history.length ? <AnimatedDetails
      className={styles.panelGroup}
      summaryClassName={styles.panelGroupSummary}
      summary={<>要求历史<span>{history.length} 项</span></>}
    >
      <ul className={styles.panelGroupBody}>{history.map(item => <li key={item.id} className={styles.panelBody}>
        <strong>{item.label}</strong><span className={styles.panelMeta}> · {reviewLabel(item.review_status)}</span>
        {item.test_conditions?.length ? <p className={styles.panelMeta}>测试条件 · {item.test_conditions.join("、")}</p> : null}
        {item.clause_evidence_id ? <div className={styles.panelSources}><SourceButton id={item.clause_evidence_id} label="买方原文" onClick={onEvidence} /></div> : null}
      </li>)}</ul>
    </AnimatedDetails> : null}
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

function findingSummary(explanation: string | null | undefined) {
  const sentence = explanation?.split(/[。\n]/)[0]?.trim();
  return sentence && sentence.length > 80 ? sentence.slice(0, 80) + "…" : sentence;
}

function requirementLabel(deal: DealDetail, requirement: Requirement) {
  return requirement.label.replace(deal.product?.sku ? deal.product.sku + " · " : "\u0000", "").replace(/water flow/ig, "流量");
}

function requirementStatusLabel(
  requirement: Requirement,
  finding: Finding | undefined,
  verdict: ReturnType<typeof requirementVerdict>,
  canEvaluate = false,
  hasUploadAction = false,
) {
  if (verdict === "met") return undefined;
  return requirement.applicability === "not_applicable" ? "不适用"
    : requirement.review_status === "proposed" ? "待审核"
      : requirement.applicability === "unresolved" ? "确认适用性"
        : finding && finding.freshness !== "current" ? "需重新核验"
          : finding?.status === "not_met" ? "未满足" : canEvaluate || hasUploadAction ? "需补资料" : "未确认";
}

function findingStatusLabel(section: "requirements" | "risks" | "compliance", finding: Finding, display: { state: string; label: string }) {
  const confirmation = section === "compliance" && ["needs_info", "not_checked"].includes(display.state) &&
    (finding.check_key === "compliance_scope_confirmation" || /^(?:进出口货物申报|机械产品符合性)[｜|]/u.test(finding.explanation));
  return confirmation ? "待确认" : display.label;
}

function FindingCards({ deal, packet, onEvidence, initialFinding, initialSelection, section, busyAction, capabilities, onUpload, onResolve }: Pick<TwinSectionProps,
  "deal" | "packet" | "onEvidence" | "initialFinding" | "initialSelection" | "busyAction" | "capabilities" | "onUpload" | "onResolve"> & {
  section: "requirements" | "risks" | "compliance";
}) {
  const focus = currentFinding(deal, initialSelection?.findingId ?? initialFinding);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set(focus ? [focus.id] : []));
  const focusId = focus?.id;
  useEffect(() => {
    if (focusId) document.getElementById("finding-" + focusId)?.scrollIntoView({ block: "nearest" });
  }, [focusId]);
  const { all: findings, main, clean, incomplete } = getAssessmentGroups(deal, packet, section);
  if (!findings.length) return section === "requirements" ? null
    : <EmptySection icon={section === "compliance" ? "file" : "shield"}>{"暂无" + sectionCopy[section].title + "记录。"}</EmptySection>;
  const canUpload = deal.status === "active" && capabilities.includes("evidence_upload") && deal.allowed_commands.includes("upload_evidence");
  const canResolve = deal.status === "active" && capabilities.includes("deal_write") && deal.allowed_commands.includes("edit");
  const missingContactScreen = section === "risks" &&
    findings.some(({ finding }) => finding.check_key === "counterparty_screening") &&
    !findings.some(({ finding }) => finding.check_key === "counterparty_person_screening");

  function renderFinding({ finding, item, display }: typeof findings[number]) {
    const expanded = expandedIds.has(finding.id);
    const evidenceIds = findingEvidenceIds(finding);
    const explanation = displayBusinessText(item?.explanation ?? finding.explanation);
    const status = findingStatusLabel(section, finding, display);
    const approved = item?.checklist_status === "approved_to_proceed";
    const actions = deal.actions.filter(action => action.state === "open" &&
      (action.finding_id === finding.id || (!action.finding_id && finding === main[0]?.finding && actionSection(deal, action) === section)));
    return <article key={finding.id} id={"finding-" + finding.id} className={styles.panelItem}
      data-panel-item data-finding-id={finding.id} data-state={display.state}>
      <PanelToggle id={"finding-detail-" + finding.id} title={findingTitle(deal, finding)} icon={section === "compliance" ? "clipboard" : display.icon}
        description={display.clean ? undefined : section === "compliance" ? complianceSummary(finding, explanation ?? "") :
          item?.news_search?.subject ? "检索对象：" + item.news_search.subject : finding.check_key === "adverse_news" ? "检索对象：" + (deal.parties.find(party => party.role === "buyer")?.company_name ?? deal.opportunity?.buyer_label ?? "买方企业") : findingSummary(explanation)}
        state={display.state} status={status} expanded={expanded}
        onToggle={() => setExpandedIds(current => {
          const next = new Set(current);
          if (expanded) next.delete(finding.id); else next.add(finding.id);
          return next;
        })} />
      <AnimatedPanelBody id={"finding-detail-" + finding.id} expanded={expanded}>
        {expanded ? <div className={styles.panelBody}>
          <dl className={styles.panelFacts}>
            {explanation ? <><dt>{section === "risks" ? "发现" : "当前结论"}</dt><dd>{explanation}</dd></> : null}
            {approved ? <><dt>复核决定</dt><dd>已批准继续{item?.exception ? " · " + item.exception : ""}。{display.state === "flagged" ? "该决定不代表已排除相关线索。" : ""}</dd></> : null}
            {finding.comparison ? <><dt>要求</dt><dd>{finding.comparison.required} {finding.comparison.unit}</dd>
              <dt>已有结果</dt><dd>{finding.comparison.observed ?? "未提供"} {finding.comparison.unit}</dd></> : null}
            {item?.assignee_name ? <><dt>负责人</dt><dd>{item.assignee_name}</dd></> : null}
            {finding.valid_until ? <><dt>有效至</dt><dd>{formatDate(finding.valid_until)}</dd></> : null}
          </dl>
          {item?.news_search ? <>
            {item.news_search.completed_queries != null && item.news_search.total_queries != null
              ? <p className={styles.panelMeta}>本次已完成 {item.news_search.completed_queries}/{item.news_search.total_queries} 项检索{item.news_search.subject ? " · " + item.news_search.subject : ""}</p> : null}
            {item.news_search.leads.length ? <div>
              {item.news_search.leads.map(lead => <div key={lead.evidence_id}>
                <div className={styles.panelSources}><SourceButton id={lead.evidence_id}
                  label={lead.title_zh ?? lead.title} onClick={onEvidence} /></div>
                {lead.excerpt_zh || lead.excerpt ? <p>{lead.excerpt_zh ?? lead.excerpt}</p> : null}
              </div>)}
            </div> : null}
          </> : null}
          <div className={styles.panelSources}>
            {evidenceIds.map(id => <SourceButton key={id} id={id}
              label={id === finding.provider_response_evidence_id ? "查看核验记录" :
                id === finding.zhihu_search_evidence_id ? "查看检索记录" :
                  id === finding.zhihu_discovery_evidence_id ? "发现来源" : evidenceReferenceLabel(deal, id)}
              onClick={onEvidence} />)}
            {!evidenceIds.length ? <span className={styles.panelMeta}>尚未绑定可读取来源</span> : null}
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
        </div> : null}
      </AnimatedPanelBody>
    </article>;
  }

  return <>
    {main.length ? <div className={styles.panelList} data-panel-list={section}>{main.map(renderFinding)}</div> : null}
    {clean.length ? <AnimatedDetails className={styles.panelGroup} summaryClassName={styles.panelGroupSummary}
      requestedOpen={!main.length || initialSelection?.group === "clean" || clean.some(row => row.finding.id === focusId)}
      summary={<>{section === "compliance" ? <Icon name="check" size={20} /> : null}<span>{section === "compliance" ? "已完成检查" : "未发现风险"}</span><span>{clean.length} {section === "compliance" ? "项" : "项检查"}</span><span className={styles.panelChevron}><Icon name="chevron" size={14} /></span></>}>
      <div className={styles.panelGroupBody} data-panel-list={section === "compliance" ? "completed-compliance" : "clean-risks"}>{clean.map(renderFinding)}</div>
    </AnimatedDetails> : null}
    {incomplete.length || missingContactScreen ? <AnimatedDetails className={styles.incompleteChecks}
      requestedOpen={!main.length || initialSelection?.group === "incomplete" || incomplete.some(row => row.finding.id === focusId)}
      summary={<><span>部分检查未完成{incomplete.some(row => row.display.label === "缺登记号") || missingContactScreen ? " · " + [incomplete.some(row => row.display.label === "缺登记号") ? "缺少买方登记号" : "", missingContactScreen ? "尚无联系人名单筛查记录" : ""].filter(Boolean).join("；") : ""}</span><span>查看原因 <Icon name="arrow" size={16} /></span></>}>
      <div className={styles.panelGroupBody}>{incomplete.map(renderFinding)}
        {missingContactScreen ? <div className={styles.panelBody}><strong>联系人名单筛查</strong><p className={styles.panelMeta}>提供具名买方联系人后，可按人名核验。</p></div> : null}
      </div>
    </AnimatedDetails> : null}
  </>;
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
  deal, nativeEvidence, canReview, busyAction, reviewDocumentId, onEvidence, onDocument, onSelectDocumentReview, onReviewDocument, onSourceCount, initialSelection,
}: Pick<TwinSectionProps, "deal" | "nativeEvidence" | "busyAction" | "reviewDocumentId" | "onEvidence" | "onDocument" | "onSelectDocumentReview" | "onReviewDocument" | "initialSelection"> & { canReview: boolean; onSourceCount: (count: number) => void }) {
  const drawerReady = useTwinDrawerReady();
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set(initialSelection?.sourceKey ? [initialSelection.sourceKey] : []));
  const { resolved } = useEvidenceSourceMetadata(deal);
  const sources = evidenceSources(deal, resolved);
  useEffect(() => { onSourceCount(sources.length); }, [sources.length, onSourceCount]);
  useEffect(() => {
    if (initialSelection?.sourceKey) document.querySelector(`[data-twin-overview-drawer] [data-source-key="${CSS.escape(initialSelection.sourceKey)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [initialSelection?.sourceKey, sources.length]);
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
        <button type="button" className={styles.evidenceToggle} data-panel-toggle aria-expanded={expanded && drawerReady} aria-controls={detailId} onClick={() => {
            if (reviewOpen) onSelectDocumentReview(null);
            setExpandedKeys(current => {
              const next = new Set(current);
              if (expanded) next.delete(source.key); else next.add(source.key);
              return next;
            });
          }}>
          <span className={styles.evidenceTitle}><PanelMark icon={source.icon} /><span>{source.title}</span></span>
          <span className={styles.evidenceKind}>{status}</span>
          <span className={styles.evidenceAreas}>{evidenceAreas(deal, source.ids).filter(area => area !== "evidence").map(area => sectionCopy[area].title).join(" · ") || "未关联"}</span>
          <span className={styles.evidenceChevron}><Icon name="chevron" size={16} /></span>
        </button>
        <AnimatedPanelBody id={detailId} expanded={expanded}>
          {expanded ? <div className={styles.panelBody}>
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
          </div> : null}
        </AnimatedPanelBody>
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
