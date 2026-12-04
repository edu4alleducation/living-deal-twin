"use client";

import { useId, useMemo, useState, type ReactNode, type SyntheticEvent } from "react";

import { useSession } from "@/components/app-shell";
import { ActionHint } from "@/components/action-hint";
import { useDeliveryCase } from "@/components/delivery-workspace";
import { ApprovedSellerQuote } from "@/components/seller-quote-builder";
import { QuotationDocumentReview } from "@/components/quotation-document-review";
import { RequirementReviewForm } from "@/components/twin-detail-sections";
import { ErrorState, Icon, LoadingBlock, fieldClass, findingLabel } from "@/components/ui";
import { displayBusinessText } from "@/lib/deal-presentation";
import { assessmentArea } from "@/lib/twin-overview-assessment";
import type { components } from "@/lib/generated/api";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { DealDetail, Finding, Job, Requirement, RequirementReview } from "@/lib/product-api/types";

import styles from "./quotation-workspace.module.css";
import frameStyles from "./twin-card-frame.module.css";

type Schemas = components["schemas"];
type DeliveryCase = Schemas["DeliveryCase"];
type QuotePacket = Schemas["QuotePacket"];
type QuotePacketItem = Schemas["QuotePacketItem"];
type TradeReviewItem = Schemas["TradeReviewItem"];
type ScreeningCheck = Schemas["ScreeningApproval"]["check"];
type ActiveJob = Pick<Job, "id" | "kind" | "status">;

type TaskGroup = "pending" | "processing" | "completed";
type TaskKind = "requirement" | "finding" | "trade" | "screening" | "risk" | "packet" | "job";

type QuotationTask = {
  id: string;
  group: TaskGroup;
  kind: TaskKind;
  title: string;
  status: string;
  flag?: "需决策" | "风险保留";
  requirement?: Requirement;
  finding?: Finding;
  packetItem?: QuotePacketItem;
  trade?: TradeReviewItem;
  screeningLabel?: string;
  screeningCheck?: ScreeningCheck;
  riskFindingId?: string;
  job?: ActiveJob;
};

export type QuotationWorkspaceProps = {
  deal: DealDetail;
  state: ReturnType<typeof useDeliveryCase>;
  onTransition: (phase: DeliveryCase["phase"]) => void;
  onEvidence: (id: string) => void;
  onReviewRequirement: (requirement: Requirement, review: Omit<RequirementReview, "base_revision">) => Promise<boolean>;
  onUploadRequirement?: (id: string) => void;
  busyAction: string | null;
  job?: Job | null;
  readOnly?: boolean;
  mode?: "verification" | "buyer";
  onQuoteReady?: () => void;
  onUploadAcceptance?: () => void;
};

const pendingFindingStates = new Set(["unresolved", "not_met", "stale"]);
const requirementHistory = new Set(["rejected", "retired", "superseded"]);
const activeJobStates = new Set<Job["status"]>(["queued", "running", "needs_review"]);
const runningJobStates = new Set<Job["status"]>(["queued", "running"]);
const screeningLabels: Record<ScreeningCheck, string> = {
  counterparty_screening: "买方企业筛查",
  counterparty_person_screening: "买方联系人筛查",
};
const tradeLabels: Record<TradeReviewItem["key"], string> = {
  market_export: "出口贸易资料",
  market_import: "进口贸易资料",
  counterparty_identity: "买方身份资料",
};
const findingTitles: Record<string, string> = {
  counterparty_screening: "买方企业筛查",
  counterparty_person_screening: "买方联系人筛查",
  counterparty_identity: "买方身份资料",
  adverse_news: "买方企业负面新闻",
  people_adverse_news: "买方联系人负面新闻",
  market_product_compliance: "市场产品合规",
  market_import_clearance: "进口清关要求",
  market_import_research: "进口要求核查",
  market_import: "进口贸易要求",
  market_export: "出口贸易要求",
  fit: "产品匹配",
};

function errorText(error: unknown) {
  return error instanceof ApiError ? error.message : "暂时无法更新，请重试。";
}

function dateText(value?: string | null) {
  if (!value) return "未记录";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(date);
}

function uniqueIds(...groups: Array<Array<string | null | undefined> | undefined>) {
  return Array.from(new Set(groups.flatMap(group => group ?? []).filter((id): id is string => Boolean(id))));
}

function currentRequirementFinding(deal: DealDetail, requirementId: string) {
  return deal.findings.find(finding => finding.is_current && finding.requirement_id === requirementId);
}

function packetByFinding(packet: QuotePacket | null | undefined) {
  return new Map((packet?.items ?? []).filter(item => item.finding_id).map(item => [item.finding_id!, item]));
}

function findingComplete(finding: Finding | undefined, packetItem?: QuotePacketItem) {
  if (!finding) return false;
  if (packetItem?.checklist_status === "approved_to_proceed") return true;
  return finding.status === "not_applicable" || (finding.status === "met" && finding.freshness === "current");
}

function requirementComplete(requirement: Requirement, finding: Finding | undefined, packetItem?: QuotePacketItem) {
  if (requirement.applicability === "not_applicable") return true;
  return findingComplete(finding, packetItem);
}

function canEvaluateRequirement(requirement: Requirement, nativeEvidence: boolean) {
  return nativeEvidence && requirement.applicability !== "not_applicable" && requirement.review_status !== "proposed" &&
    !requirementHistory.has(requirement.review_status) && ["buyer_document", "documented_minimum_performance"].includes(requirement.rule_type ?? "");
}

function requirementStatus(requirement: Requirement, finding: Finding | undefined, packetItem?: QuotePacketItem) {
  if (requirement.review_status === "proposed") return "待审核";
  if (finding?.status === "not_applicable" || packetItem?.checklist_status === "approved_to_proceed") return "已处理";
  if (finding && findingComplete(finding, packetItem)) return "已核对";
  if (finding) return findingLabel(finding.status);
  return "待确认";
}

function findingStatus(finding: Finding, packetItem?: QuotePacketItem) {
  if (packetItem?.checklist_status === "approved_to_proceed") return "已批准继续";
  if (finding.status === "met" && finding.freshness === "current") return "已核对";
  if (finding.status === "not_applicable") return "不适用";
  return findingLabel(finding.status);
}

function tradeStatus(item: TradeReviewItem) {
  if (item.status === "met") return "已核对";
  if (item.status === "not_met") return "未通过";
  return item.document_id ? "待复核" : "待补充";
}

function findingTitle(finding: Finding, packetItem?: QuotePacketItem) {
  return packetItem?.label ?? findingTitles[finding.check_key] ?? "核验事项";
}

function buildTasks(deal: DealDetail, data: DeliveryCase, job?: Job | null): QuotationTask[] {
  const tasks: QuotationTask[] = [];
  const packet = data.packet;
  const packetItems = packet?.items ?? [];
  const packetItemsByFinding = packetByFinding(packet);
  const tradeReviews = data.trade_reviews ?? [];
  const tradeKeys = new Set<string>(tradeReviews.map(item => item.key));
  const screeningEntries = Object.entries(data.screening_tasks ?? {}) as Array<[string, ScreeningCheck]>;
  const screeningChecks = new Set<string>(screeningEntries.map(([, check]) => check));
  const riskFindingIds = new Set(Object.keys(data.waivable_risks ?? {}));
  const acceptedRiskIds = new Set((data.record.accepted_risks ?? []).map(risk => risk.finding_id));
  const jobIsActive = job && activeJobStates.has(job.status) ? job : null;
  const summaryJob = deal.active_jobs.find(item => activeJobStates.has(item.status));
  const effectiveJob: ActiveJob | null = jobIsActive ?? summaryJob ?? null;
  const reviewRequirementIds = new Set(jobIsActive?.review_requirement_ids ?? []);

  for (const requirement of deal.requirements) {
    const finding = currentRequirementFinding(deal, requirement.id);
    if (requirementHistory.has(requirement.review_status) || requirement.applicability === "not_applicable" || finding?.status === "not_applicable") continue;
    const packetItem = finding ? packetItemsByFinding.get(finding.id) : packetItems.find(item => item.label === requirement.label || item.label.includes(requirement.label));
    const associatedJob = jobIsActive && reviewRequirementIds.has(requirement.id) ? jobIsActive : null;
    const processing = associatedJob && runningJobStates.has(associatedJob.status);
    const pendingReview = associatedJob?.status === "needs_review";
    const needsAttention = requirement.review_status === "proposed" || requirement.applicability === "unresolved" || pendingReview || !requirementComplete(requirement, finding, packetItem);
    tasks.push({ id: `requirement:${requirement.id}`, group: processing ? "processing" : needsAttention ? "pending" : "completed", kind: "requirement", title: packetItem?.label ?? requirement.label, status: processing ? "处理中" : pendingReview ? "待复核" : requirementStatus(requirement, finding, packetItem), requirement, finding, packetItem, job: associatedJob ?? undefined });
  }

  for (const item of tradeReviews) tasks.push({ packetItem: packetItems.find(packetItem => packetItem.finding_id === deal.findings.find(finding => finding.is_current && finding.check_key === item.key)?.id), id: `trade:${item.key}`, group: item.status === "met" ? "completed" : "pending", kind: "trade", title: tradeLabels[item.key], status: tradeStatus(item), trade: item });

  const reviewedScreening = data.screening_reviewed ?? {};
  for (const [label, check] of screeningEntries) {
    const review = reviewedScreening[label] ?? reviewedScreening[check];
    const finding = deal.findings.find(item => item.is_current && item.check_key === check);
    if (finding?.status === "not_applicable") continue;
    tasks.push({ id: `screening:${check}:${label}`, group: review ? "completed" : "pending", kind: "screening", title: label || screeningLabels[check], status: review ? "已批准继续" : "待复核", flag: review ? "风险保留" : "需决策", screeningLabel: label || screeningLabels[check], screeningCheck: check, finding, packetItem: finding ? packetItemsByFinding.get(finding.id) : undefined });
  }

  for (const [findingId] of Object.entries(data.waivable_risks ?? {})) {
    const finding = deal.findings.find(item => item.is_current && item.id === findingId);
    if (!finding) continue;
    const accepted = acceptedRiskIds.has(findingId);
    if (finding.status === "not_applicable") continue;
    tasks.push({ id: `risk:${findingId}`, group: accepted ? "completed" : "pending", kind: "risk", title: packetItemsByFinding.get(findingId)?.label ?? finding.explanation.split("。", 1)[0] ?? "不利信息风险", status: accepted ? "已批准继续" : "待接受风险", flag: accepted ? "风险保留" : "需决策", riskFindingId: findingId, finding, packetItem: packetItemsByFinding.get(findingId) });
  }

  for (const finding of deal.findings.filter(item => item.is_current)) {
    if (finding.status === "not_applicable" || assessmentArea(deal, finding) === "evidence") continue;
    if (finding.requirement_id || tradeKeys.has(finding.check_key) || screeningChecks.has(finding.check_key) || riskFindingIds.has(finding.id)) continue;
    const packetItem = packetItemsByFinding.get(finding.id);
    if (packetItem?.checklist_status === "reference") continue;
    const retainedRisk = acceptedRiskIds.has(finding.id) || packetItem?.checklist_status === "approved_to_proceed" && (pendingFindingStates.has(finding.status) || Boolean(packetItem.exception));
    const processing = effectiveJob && runningJobStates.has(effectiveJob.status) && effectiveJob.kind === "reassessment" && finding.freshness === "reassessment_pending";
    tasks.push({ id: `finding:${finding.id}`, group: processing ? "processing" : findingComplete(finding, packetItem) ? "completed" : "pending", kind: "finding", title: findingTitle(finding, packetItem), status: processing ? "正在核验" : findingStatus(finding, packetItem), flag: retainedRisk ? "风险保留" : undefined, finding, packetItem, job: processing ? effectiveJob : undefined });
  }

  const representedPacketItems = new Set(tasks.map(task => task.packetItem?.finding_id).filter((id): id is string => Boolean(id)));
  for (const item of packetItems) {
    if (item.status === "not_applicable" || item.checklist_status === "reference") continue;
    if (item.finding_id && representedPacketItems.has(item.finding_id)) continue;
    if (item.finding_id && deal.findings.some(finding => finding.id === item.finding_id)) continue;
    if (item.label.startsWith("买方要求待审核") && deal.requirements.some(requirement => requirement.review_status === "proposed" && item.label.includes(requirement.label))) continue;
    const complete = item.checklist_status === "verified" || item.checklist_status === "approved_to_proceed";
    tasks.push({ id: `packet:${item.label}:${item.finding_id ?? "unlinked"}`, group: complete ? "completed" : "pending", kind: "packet", title: item.label, status: complete ? "已处理" : item.checklist_status === "pending" ? "待核验" : "待确认", packetItem: item });
  }

  if (effectiveJob && !tasks.some(task => task.job?.id === effectiveJob.id)) tasks.push({ id: `job:${effectiveJob.id}`, group: runningJobStates.has(effectiveJob.status) ? "processing" : "pending", kind: "job", title: effectiveJob.kind === "evidence_ingestion" ? "证据资料处理中" : "商机评估更新", status: effectiveJob.status === "needs_review" ? "待复核" : effectiveJob.status === "queued" ? "排队中" : "处理中", job: effectiveJob });
  return tasks.sort((left, right) => (left.packetItem ? packetItems.indexOf(left.packetItem) : packetItems.length) - (right.packetItem ? packetItems.indexOf(right.packetItem) : packetItems.length));
}

function taskDefault(tasks: QuotationTask[]) {
  return tasks.find(task => task.group === "pending" && task.kind === "requirement")?.id ?? tasks.find(task => task.group === "pending")?.id ?? tasks.find(task => task.group === "processing")?.id ?? null;
}

function taskIconName(task: QuotationTask) {
  if (task.kind === "requirement") return "target";
  if (task.kind === "trade" || task.kind === "packet") return "file";
  if (task.kind === "screening" || task.kind === "risk") return "shield";
  const checkKey = task.finding?.check_key ?? task.screeningCheck ?? "";
  if (checkKey === "counterparty_identity") return "file";
  if (/screening|adverse_news/.test(checkKey)) return "shield";
  if (/market.*research|research.*market/.test(checkKey)) return "search";
  if (task.kind === "job") return "activity";
  return "activity";
}

function taskRowStatus(status: string) {
  return status === "待确认" || status === "已核对" ? null : status;
}

function SourceLinks({ ids, onEvidence, labels = {} }: { ids: string[]; onEvidence: (id: string) => void; labels?: Record<string, string> }) {
  if (!ids.length) return <span className={styles.muted}>暂未绑定来源</span>;
  return <div className={styles.sources}>{ids.map((id, index) => <button key={id} type="button" className={styles.source} onClick={() => onEvidence(id)}>{labels[id] ?? `来源 ${index + 1}`}</button>)}</div>;
}

function FindingEvidence({ finding, packetItem, onEvidence }: { finding?: Finding; packetItem?: QuotePacketItem; onEvidence: (id: string) => void }) {
  const ids = uniqueIds(finding?.evidence_ids, [finding?.provider_response_evidence_id, finding?.zhihu_discovery_evidence_id, finding?.zhihu_search_evidence_id], packetItem?.evidence_ids);
  return <div className={styles.evidenceBlock}><span className={styles.detailLabel}>证据来源</span><SourceLinks ids={ids} onEvidence={onEvidence} /></div>;
}

function Comparison({ finding }: { finding?: Finding }) {
  if (!finding?.comparison) return null;
  const comparison = finding.comparison;
  return <div className={styles.comparison}><span>观测 {comparison.observed ?? "未提供"}{comparison.unit ? ` ${comparison.unit}` : ""}</span><span aria-hidden="true">/</span><span>要求 {comparison.required}{comparison.unit ? ` ${comparison.unit}` : ""}</span></div>;
}

function RequirementTaskDetail({ task, canReview, canUpload, busyAction, onEvidence, onReviewRequirement, onUploadRequirement }: { task: QuotationTask; canReview: boolean; canUpload: boolean; busyAction: string | null; onEvidence: (id: string) => void; onReviewRequirement: QuotationWorkspaceProps["onReviewRequirement"]; onUploadRequirement?: (id: string) => void }) {
  const requirement = task.requirement!;
  const { source } = useSession();
  const canEvaluate = canEvaluateRequirement(requirement, source === "backend");
  const finding = task.finding;
  const packetItem = task.packetItem;
  const explanation = displayBusinessText(packetItem?.explanation) ?? displayBusinessText(finding?.explanation);
  const ids = uniqueIds([requirement.clause_evidence_id], finding?.evidence_ids, packetItem?.evidence_ids);
  return <>
    <div className={`${styles.detailFacts} ${styles.requirementFacts}`}>
      <div><span className={styles.detailLabel}>要求</span><strong>{requirement.label}</strong>
        {requirement.test_conditions?.length ? <p className={styles.meta}>测试条件：{requirement.test_conditions.join("、")}</p> : null}
      </div>
      <div><span className={styles.detailLabel}>观测</span><p>{explanation ?? "暂未形成核验结果。"}</p><Comparison finding={finding} /></div>
    </div>
    <div className={styles.evidenceBlock}><span className={styles.detailLabel}>证据来源</span><SourceLinks ids={ids} onEvidence={onEvidence} labels={requirement.clause_evidence_id ? { [requirement.clause_evidence_id]: "买方要求原文" } : {}} /></div>
    {canReview ? <div className={styles.controlBlock}><span className={styles.detailLabel}>人工复核</span><div className={styles.reviewWrap}><RequirementReviewForm requirement={requirement} busy={busyAction !== null} onReview={onReviewRequirement} controlsClassName={styles.reviewControls} /></div></div> : null}
    {canUpload && canEvaluate && onUploadRequirement && finding && !findingComplete(finding, packetItem) ? <div className={styles.controlBlock}><span className={styles.detailLabel}>补充资料</span><button type="button" className={styles.button} disabled={busyAction !== null} onClick={() => onUploadRequirement(requirement.id)}>上传资料核验</button></div> : null}
    {!canReview && !canUpload ? <p className={styles.muted}>当前账号没有更新此项的权限。</p> : null}
    {task.job?.status === "needs_review" ? <p className={styles.notice}>资料处理完成，等待人工复核。</p> : null}
  </>;
}

function FindingTaskDetail({ task, onEvidence }: { task: QuotationTask; onEvidence: (id: string) => void }) {
  const finding = task.finding!;
  const explanation = displayBusinessText(task.packetItem?.explanation) ?? displayBusinessText(finding.explanation);
  return <><div className={styles.detailFacts}><div><p>{explanation ?? "暂未形成核验结果。"}</p></div><Comparison finding={finding} />{task.packetItem?.exception ? <div><span className={styles.detailLabel}>风险记录</span><p>{displayBusinessText(task.packetItem.exception)}</p></div> : null}</div><FindingEvidence finding={finding} packetItem={task.packetItem} onEvidence={onEvidence} /></>;
}

function TradeTaskDetail({ task, deal, data, canUpload, canReview, state, onEvidence, onTransition }: { task: QuotationTask; deal: DealDetail; data: DeliveryCase; canUpload: boolean; canReview: boolean; state: QuotationWorkspaceProps["state"]; onEvidence: (id: string) => void; onTransition: (phase: DeliveryCase["phase"]) => void }) {
  const item = task.trade!;
  return <QuotationDocumentReview item={item} dealId={deal.id} revision={data.revision} canUpload={canUpload} canReview={canReview} onEvidence={onEvidence} onChange={result => { state.setData(result); onTransition(result.phase); }} />;
}

function ScreeningTaskDetail({ task, data, canApprove, canReject, busy, onEvidence, onApprove, onReject }: { task: QuotationTask; data: DeliveryCase; canApprove: boolean; canReject: boolean; busy: boolean; onEvidence: (id: string) => void; onApprove: (check: ScreeningCheck) => void; onReject: (reason: string) => void }) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const review = data.screening_reviewed?.[task.screeningLabel ?? ""] ?? data.screening_reviewed?.[task.screeningCheck ?? "counterparty_screening"];
  const explanation = displayBusinessText(review?.explanation) ?? displayBusinessText(task.packetItem?.explanation) ?? displayBusinessText(task.finding?.explanation);
  const ids = uniqueIds(task.finding?.evidence_ids, task.packetItem?.evidence_ids);
  return <><div className={styles.detailFacts}><div><p>{explanation ?? "暂无已保存的筛查结果。"}</p></div>{review?.receipt ? <div><span className={styles.detailLabel}>决定时间</span><p>{dateText(review.receipt.at)}</p></div> : null}</div><div className={styles.evidenceBlock}><span className={styles.detailLabel}>证据来源</span><SourceLinks ids={ids} onEvidence={onEvidence} /></div>{!review && (canApprove || canReject) ? <div className={styles.controlBlock}><span className={styles.detailLabel}>人工决定</span><div className={styles.actions}>{canApprove ? <button type="button" className={styles.button} disabled={busy} onClick={() => task.screeningCheck && onApprove(task.screeningCheck)}>批准继续</button> : null}{canReject && !rejecting ? <button type="button" className={styles.button} disabled={busy} onClick={() => setRejecting(true)}>拒绝商机</button> : null}</div>{rejecting ? <form className={styles.form} onSubmit={event => { event.preventDefault(); onReject(reason.trim()); }}><label>拒绝原因<textarea className={fieldClass()} rows={2} required maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /></label><div className={styles.actions}><button type="submit" className={styles.button} disabled={busy || !reason.trim()}>确认拒绝</button><button type="button" className={styles.button} disabled={busy} onClick={() => setRejecting(false)}>取消</button></div></form> : null}</div> : null}{!canApprove && !canReject && !review ? <p className={styles.muted}>等待有权限的成员作出筛查决定。</p> : null}</>;
}

function RiskTaskDetail({ task, canAccept, busy, onEvidence, onAccept }: { task: QuotationTask; canAccept: boolean; busy: boolean; onEvidence: (id: string) => void; onAccept: (findingId: string, reason: string) => void }) {
  const [reason, setReason] = useState("");
  const finding = task.finding!;
  const explanation = displayBusinessText(task.packetItem?.explanation) ?? displayBusinessText(finding.explanation);
  return <><div className={styles.detailFacts}><div><p>{explanation ?? "暂无风险说明。"}</p></div></div><FindingEvidence finding={finding} packetItem={task.packetItem} onEvidence={onEvidence} />{canAccept ? <form className={styles.form} onSubmit={event => { event.preventDefault(); onAccept(task.riskFindingId!, reason.trim()); }}><label>批准继续的依据<textarea className={fieldClass()} rows={3} required maxLength={500} value={reason} onChange={event => setReason(event.target.value)} placeholder="记录风险范围、来源和接受理由" /></label><div className={styles.actions}><button type="submit" className={styles.button} disabled={busy || !reason.trim()}>接受风险并继续</button></div></form> : <p className={styles.muted}>等待工作区所有者记录风险决定。</p>}</>;
}

function PacketTaskDetail({ task, onEvidence }: { task: QuotationTask; onEvidence: (id: string) => void }) {
  const item = task.packetItem!;
  return <><div className={styles.detailFacts}><div><p>{displayBusinessText(item.explanation) ?? "暂无说明。"}</p></div>{item.assignee_name ? <div><span className={styles.detailLabel}>负责人</span><p>{item.assignee_name}</p></div> : null}</div><FindingEvidence packetItem={item} onEvidence={onEvidence} /></>;
}

function JobTaskDetail({ job }: { job: ActiveJob }) {
  return <div className={styles.detailFacts}>
    <div><p>{job.status === "needs_review" ? "处理结果已返回，等待人工复核。" : "正在更新相关评估，完成后将显示核验结果。"}</p></div>
  </div>;
}

function TaskDetail({ task, deal, data, state, canReview, canUpload, canTradeReview, canApprove, canReject, canAcceptRisk, busyAction, localBusy, onEvidence, onReviewRequirement, onUploadRequirement, onTransition, onScreeningApprove, onRiskAccept, onRejectDeal }: { task: QuotationTask; deal: DealDetail; data: DeliveryCase; state: QuotationWorkspaceProps["state"]; canReview: boolean; canUpload: boolean; canTradeReview: boolean; canApprove: boolean; canReject: boolean; canAcceptRisk: boolean; busyAction: string | null; localBusy: string | null; onEvidence: (id: string) => void; onReviewRequirement: QuotationWorkspaceProps["onReviewRequirement"]; onUploadRequirement?: (id: string) => void; onTransition: (phase: DeliveryCase["phase"]) => void; onScreeningApprove: (check: ScreeningCheck) => void; onRiskAccept: (findingId: string, reason: string) => void; onRejectDeal: (reason: string) => void }) {
  const body: ReactNode = task.kind === "requirement" ? <RequirementTaskDetail task={task} canReview={canReview} canUpload={canUpload} busyAction={busyAction} onEvidence={onEvidence} onReviewRequirement={onReviewRequirement} onUploadRequirement={onUploadRequirement} /> : task.kind === "finding" ? <FindingTaskDetail task={task} onEvidence={onEvidence} /> : task.kind === "trade" ? <TradeTaskDetail task={task} deal={deal} data={data} canUpload={canUpload} canReview={canTradeReview} state={state} onEvidence={onEvidence} onTransition={onTransition} /> : task.kind === "screening" ? <ScreeningTaskDetail task={task} data={data} canApprove={canApprove} canReject={canReject} busy={localBusy !== null} onEvidence={onEvidence} onApprove={onScreeningApprove} onReject={onRejectDeal} /> : task.kind === "risk" ? <RiskTaskDetail task={task} canAccept={canAcceptRisk} busy={localBusy !== null} onEvidence={onEvidence} onAccept={onRiskAccept} /> : task.kind === "packet" ? <PacketTaskDetail task={task} onEvidence={onEvidence} /> : task.job ? <JobTaskDetail job={task.job} /> : null;
  return <div className={styles.detailInner}><div className={styles.detailHeading}><h3>{task.title}</h3><span className={styles.detailStatus}>{task.status}</span></div><div className={styles.detailDivider} />{body}</div>;
}

function approverText(id: string | null | undefined, sessionId: string | undefined, displayName: string | undefined) {
  if (!id) return "已记录";
  if (sessionId && id === sessionId) return displayName ?? "当前用户";
  return /^[0-9a-f-]{36}$/i.test(id) ? "工作区成员" : id;
}

function ApprovalRow({ dealId, data, documents, sessionId, displayName, canApprove, canConfirm, busy, onApprove, onConfirm, error, generatedQuote, onUploadAcceptance }: { dealId: string; data: DeliveryCase; documents: DealDetail["documents"]; sessionId?: string; displayName?: string; canApprove: boolean; canConfirm: boolean; busy: boolean; onApprove: () => void; onConfirm: (reply: string, acceptedOn: string, confirmationDocumentId?: string, quotationDocumentId?: string) => void; error: string; generatedQuote?: string; onUploadAcceptance?: () => void }) {
  const [buyerReply, setBuyerReply] = useState("");
  const [acceptedOn, setAcceptedOn] = useState("");
  const [confirmationDocumentId, setConfirmationDocumentId] = useState("");
  const quote = data.packet?.approved_at ? data.packet : null;
  const approvedAt = quote?.approved_at ?? data.record.quote?.at;
  const approvedBy = quote?.approved_by ?? data.record.quote?.actor;
  const approvalMeta = approvedAt ? <span className={styles.approvalMeta}>批准人 {approverText(approvedBy, sessionId, displayName)} · {dateText(approvedAt)}</span> : null;
  const quoteIds = new Set((data.record.sales_offers ?? []).flatMap(offer => Object.values(offer.documents)));
  if (data.record.external_quote_document_id) quoteIds.add(data.record.external_quote_document_id);
  const reviewedDocuments = (documents ?? []).filter(document => document.review_state === "accepted" && !quoteIds.has(document.id));
  const approvalDisabledReason = !canApprove ? "无审批权限" : data.blockers.length ? `仍有 ${data.blockers.length} 项阻碍` : null;
  if (data.phase === "review") return <div className={`${styles.approvalBar} ${styles.reviewApprovalBar}`}><ActionHint label="确认核验结果" reason={approvalDisabledReason}><button type="button" className={styles.button} disabled={!canApprove || busy || data.blockers.length > 0} onClick={onApprove}>{busy ? "正在签核…" : "确认核验结果"}</button></ActionHint>{error ? <p className={styles.error} role="alert">{error}</p> : null}</div>;
  if (data.phase === "awaiting_buyer") return <section className={`${styles.approvalBar} ${styles.buyerConfirmation}`} aria-label="等待买方确认">
    <div><strong>报价已批准</strong>{approvalMeta}</div>
    {canConfirm ? <form className={styles.confirmForm} onSubmit={event => { event.preventDefault(); onConfirm(buyerReply.trim(), acceptedOn, confirmationDocumentId || undefined, generatedQuote); }}>
      <label>买方回复或沟通记录（选填）<input className={styles.compactInput} maxLength={500} value={buyerReply} onChange={event => setBuyerReply(event.target.value)} /></label>
      <label>买方接受日期（选填）<input className={styles.compactInput} type="date" value={acceptedOn} onChange={event => setAcceptedOn(event.target.value)} /></label>
      {reviewedDocuments.length ? <label>已审核的买方确认单（选填）<select className={styles.compactInput} value={confirmationDocumentId} onChange={event => setConfirmationDocumentId(event.target.value)}><option value="">不关联确认 PDF</option>{reviewedDocuments.map(document => <option key={document.id} value={document.id}>{document.title}</option>)}</select></label> : null}
      {onUploadAcceptance && <button type="button" className={styles.button} disabled={busy} onClick={onUploadAcceptance}>上传买方确认 PDF</button>}
      <button type="submit" className={styles.button} disabled={busy || data.blockers.length > 0}>确认买方已接受</button>
    </form> : <span className={styles.muted}>等待有权限的成员记录买方回复。</span>}
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
  </section>;
  if (data.phase === "ongoing" || data.phase === "completed") {
    const order = data.record.order;
    const documentId = order?.signed_quotation_document_id ?? order?.confirmation_document_id;
    const document = documents.find(item => item.id === documentId);
    return <section className={styles.approvalBar} aria-label="买方已接受">
      <div>
        <strong>{order ? "买方已接受" : "履约中"}</strong>
        {order?.accepted_on && <span className={styles.approvalMeta}>买方接受日期 · <time dateTime={order.accepted_on}>{order.accepted_on}</time></span>}
      </div>
      {documentId && <a className={styles.button} href={`/api/v1/deals/${dealId}/documents/${documentId}/file`} target="_blank" rel="noreferrer">
        {order?.signed_quotation_document_id ? "查看买方已签署报价 PDF" : document?.title ?? "查看买方确认 PDF"}
      </a>}
    </section>;
  }
  if (data.phase === "rejected") return <div className={styles.approvalBar}><div><strong>商机已拒绝</strong><span>{data.record.rejected?.text ?? "已记录拒绝决定"}</span></div></div>;
  return null;
}

export function QuotationWorkspace({ deal, state, onTransition, onEvidence, onReviewRequirement, onUploadRequirement, busyAction, job, readOnly = false, mode = "verification", onQuoteReady, onUploadAcceptance }: QuotationWorkspaceProps) {
  const sessionState = useSession();
  const groupId = useId();
  const deliveryData = state.data;
  const tasks = useMemo(() => deliveryData ? buildTasks(deal, deliveryData, job) : [], [deliveryData, deal, job]);
  const defaultTaskId = useMemo(() => taskDefault(tasks), [tasks]);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [selectionDismissed, setSelectionDismissed] = useState(false);
  const [openGroups, setOpenGroups] = useState<Record<TaskGroup, boolean>>({ pending: true, processing: true, completed: false });
  const [localBusy, setLocalBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  if (!deliveryData) return state.error ? <ErrorState message={state.error} onRetry={state.retry} /> : <LoadingBlock lines={8} />;

  const data = deliveryData;

  const selectedTask = tasks.find(task => task.id === selectedTaskId) ?? (!selectionDismissed ? tasks.find(task => task.id === defaultTaskId) ?? null : null);
  const session = sessionState.session;
  const canWrite = !readOnly && data.phase !== "rejected" && data.phase !== "completed" && session?.role !== "viewer" && Boolean(session?.capabilities.includes("deal_write"));
  const canReview = canWrite && deal.allowed_commands.includes("review");
  const canUpload = canWrite && Boolean(session?.capabilities.includes("evidence_upload")) && deal.allowed_commands.includes("upload_evidence");
  const canApprove = canWrite;
  const canScreeningApprove = canWrite && session?.role === "owner";
  const canConfirm = canWrite;
  const canAcceptRisk = canScreeningApprove;
  const canTradeReview = canWrite && Boolean(session && (session.role === "owner" || session.user.id === data.trade_reviewer_id));

  async function mutate(key: string, request: () => Promise<DeliveryCase>) {
    if (localBusy) return;
    setLocalBusy(key); setError("");
    try { const result = await request(); state.setData(result); onTransition(result.phase); }
    catch (reason) { setError(errorText(reason)); state.retry(); }
    finally { setLocalBusy(null); }
  }
  function approveQuote() {
    if (!canApprove || data.blockers.length || data.phase !== "review") return;
    void mutate("verify-checks", async () => {
      const result = sessionState.source === "backend"
        ? await productApi.verifySellerQuoteChecks(deal.id, data.revision)
        : await productApi.decideDelivery(deal.id, { base_revision: data.revision, decision: "approve_quote" });
      onQuoteReady?.();
      return result;
    });
  }
  function confirmBuyer(reply: string, acceptedOn: string, confirmationDocumentId?: string, quotationDocumentId?: string) { if (canConfirm && !data.blockers.length && data.phase === "awaiting_buyer") void mutate("confirm-buyer", () => productApi.decideDelivery(deal.id, { base_revision: data.revision, decision: "confirm_buyer", reason: reply || undefined, accepted_on: acceptedOn || undefined, confirmation_document_id: confirmationDocumentId, quotation_document_id: quotationDocumentId })); }
  function approveScreening(check: ScreeningCheck) { if (canScreeningApprove && !localBusy) void mutate(`screening:${check}`, () => productApi.approveScreening(deal.id, { base_revision: data.revision, check })); }
  function acceptRisk(findingId: string, reason: string) { if (canAcceptRisk && reason.trim() && !localBusy) void mutate(`risk:${findingId}`, () => productApi.acceptDeliveryRisk(deal.id, { base_revision: data.revision, finding_id: findingId, reason: reason.trim() })); }
  function rejectDeal(reason: string) { if (canApprove && reason.trim() && !localBusy) void mutate("reject-deal", () => productApi.decideDelivery(deal.id, { base_revision: data.revision, decision: "reject_deal", reason: reason.trim() })); }
  function toggleGroup(group: TaskGroup, event: SyntheticEvent<HTMLDetailsElement>) {
    const open = event.currentTarget.open;
    setOpenGroups(previous => ({ ...previous, [group]: open }));
    const visibleSelectionId = selectedTaskId ?? (!selectionDismissed ? defaultTaskId : null);
    if (!open && visibleSelectionId && tasks.some(task => task.id === visibleSelectionId && task.group === group)) {
      setSelectedTaskId(null);
      setSelectionDismissed(true);
    }
  }

  const activeQuote = data.record.sales_offers?.at(-1);
  const generatedQuote = data.record.external_quote_document_id ?? (activeQuote
    ? activeQuote.documents[activeQuote.terms.languages[0]] : undefined);
  const approval = <ApprovalRow dealId={deal.id} data={data} documents={deal.documents} sessionId={session?.user.id}
    displayName={session?.user.display_name} canApprove={canApprove} canConfirm={canConfirm}
    busy={localBusy !== null} onApprove={approveQuote} onConfirm={confirmBuyer} error={error}
    generatedQuote={generatedQuote} onUploadAcceptance={canUpload ? onUploadAcceptance : undefined} />;

  if (mode === "buyer") return <section className="grid gap-4" aria-label="买方确认">
    {!data.record.order?.signed_quotation_document_id && <ApprovedSellerQuote deal={deal} data={data} />}
    {approval}
    {data.record.order?.text && <p className={styles.muted}>{data.record.order.text}</p>}
  </section>;

  return <>
    <section className={styles.workspace} aria-label="核验处理">
      {data.phase === "review" && (!data.record.quotation_verified || data.blockers.length > 0) ? approval : null}
      <details className={styles.verificationDetails} open={data.blockers.length > 0 ? true : undefined}>
        <summary>{data.blockers.length ? `${data.blockers.length} 项待核验` : "查看核验详情"}</summary>
      <div className={frameStyles.frame}><div className={styles.masterDetail}>
        <section className={styles.taskPane} aria-label="报价核验任务">
          {(["pending", "processing", "completed"] as TaskGroup[]).map(group => {
            const groupTasks = tasks.filter(task => task.group === group);
            if (!groupTasks.length) return null;
            const label = group === "pending" ? "待处理" : group === "processing" ? "处理中" : "已处理";
            return <details key={group} data-task-group={group} className={styles.taskGroup} open={openGroups[group]} onToggle={event => toggleGroup(group, event)}>
              <summary className={styles.groupSummary} aria-controls={`${groupId}-${group}-rows`}>
                <span id={`${groupId}-${group}`} className={styles.groupHeading} role="heading" aria-level={3}>{label}</span>
                <span className={styles.groupCount}>{groupTasks.length}</span>
              </summary>
              <div id={`${groupId}-${group}-rows`} className={styles.taskRows}>{groupTasks.map(task => <button key={task.id} type="button" className={styles.taskRow} data-selected={selectedTask?.id === task.id} aria-pressed={selectedTask?.id === task.id} data-task-id={task.id} onClick={() => { setSelectedTaskId(task.id); setSelectionDismissed(false); }}><span className={styles.taskTitle}><span className={styles.taskIcon}><Icon name={taskIconName(task)} size={15} stroke={1.6} /></span><span className={styles.taskName}>{task.title}</span>{task.flag ? <span className={styles.flag}>{task.flag}</span> : null}</span>{taskRowStatus(task.status) ? <span className={styles.taskMeta}>{taskRowStatus(task.status)}</span> : null}</button>)}</div>
            </details>;
          })}
        </section>
        <section className={styles.detailPane} aria-label="核验详情" aria-live="polite">{selectedTask ? <TaskDetail key={selectedTask.id} task={selectedTask} deal={deal} data={data} state={state} canReview={canReview} canUpload={canUpload} canTradeReview={canTradeReview} canApprove={canScreeningApprove} canReject={canApprove} canAcceptRisk={canAcceptRisk} busyAction={busyAction} localBusy={localBusy} onEvidence={onEvidence} onReviewRequirement={onReviewRequirement} onUploadRequirement={onUploadRequirement} onTransition={onTransition} onScreeningApprove={approveScreening} onRiskAccept={acceptRisk} onRejectDeal={rejectDeal} /> : <div className={styles.emptyDetail}><p className={styles.muted}>{tasks.length ? "选择一项查看详情。" : "当前没有报价事项。"}</p></div>}</section>
      </div></div>
      </details>
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
    </section>
  </>;
}
