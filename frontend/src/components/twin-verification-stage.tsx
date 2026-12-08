"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { getTwinOverviewCounts, type TwinSectionProps } from "./twin-detail-sections";
import { TwinOverview, type TwinPanel } from "./twin-overview";
import { TwinProduct } from "./twin-product";
import { TwinReview } from "./twin-review";
import handoverStyles from "./twin-stage-handover.module.css";
import styles from "./twin-stages-preview.module.css";
import { useDeliveryCase } from "./delivery-workspace";
import { Icon } from "./ui";
import type { DealDetail, Job } from "@/lib/product-api/types";
import { ApiError, productApi } from "@/lib/product-api/client";
import { getAssessmentGroups } from "@/lib/twin-overview-assessment";
import type { DealPaneRequest } from "./chat-details-dialog";

type VerificationPanel = Extract<TwinPanel, "requirements" | "risks" | "compliance" | "evidence">;

export type TwinVerificationStageProps = {
  deal: DealDetail;
  state: ReturnType<typeof useDeliveryCase>;
  sectionProps: Omit<TwinSectionProps, "section">;
  selected: TwinPanel;
  onSelect: (section: TwinPanel) => void;
  onAskAgent: () => void;
  onProceed: () => void;
  job?: Job | null;
  onWorkflowPending?: (pending: boolean) => void;
  stacked?: boolean;
  progressTarget?: HTMLSpanElement | null;
  findingFocus?: { id: string; sequence: number };
  task?: DealPaneRequest["task"];
};

const panelLabels: Record<VerificationPanel, string> = {
  requirements: "产品适配",
  risks: "风险",
  compliance: "合规",
  evidence: "证据档案",
};

function isVerificationPanel(value: TwinPanel): value is VerificationPanel {
  return value === "requirements" || value === "risks" || value === "compliance" || value === "evidence";
}

function errorText(error: unknown) {
  return error instanceof ApiError ? error.message : "确认核验未能完成，请重试。";
}

export function activeVerificationJob(job: Job | null | undefined, deal: DealDetail) {
  const statuses = new Set<Job["status"]>(["queued", "running", "needs_review"]);
  return Boolean((job && statuses.has(job.status)) || deal.active_jobs.some(item => statuses.has(item.status)));
}

function TaskEvidence({ task, explanation }: { task: NonNullable<DealPaneRequest["task"]>; explanation?: string }) {
  const [instructions, setInstructions] = useState("");
  useEffect(() => {
    const request = new AbortController();
    void productApi.getConversationTaskGuidance(task.threadId, task.label, request.signal).then(result => {
      if (!request.signal.aborted) setInstructions(result.text);
    }).catch(() => {
      if (!request.signal.aborted) setInstructions("暂时无法读取资料要求。");
    });
    return () => request.abort();
  }, [task]);
  const details = instructions.split("\n").filter(line => line.trim() && line.trim() !== explanation?.trim()).join("\n");
  return details ? <p role="status" className={styles.taskEvidence}>{details}</p> : null;
}

export function TwinVerificationStage({ deal, state, sectionProps, selected, onSelect, onAskAgent, onProceed, job = null, stacked, progressTarget, findingFocus, task, onWorkflowPending }: TwinVerificationStageProps) {
  const panelRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const panelHeadingId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const data = state.data;
  const signed = Boolean(data?.record.quotation_verified || data?.record.quote);
  const activePanel: VerificationPanel = isVerificationPanel(selected) ? selected : "requirements";
  const focusedFinding = findingFocus && deal.findings.find(item =>
    item.is_current && (item.id === findingFocus.id || item.check_key === findingFocus.id));
  const focusedId = (activePanel === "requirements" ? focusedFinding?.requirement_id : focusedFinding?.id) ?? findingFocus?.id;
  const explanation = focusedFinding && (data?.packet?.items.find(item => item.finding_id === focusedFinding.id)?.explanation
    ?? focusedFinding.explanation);
  const evidenceGuidance = task && focusedId ? {
    id: focusedId,
    content: <TaskEvidence key={findingFocus?.sequence} task={task} explanation={explanation} />,
  } : undefined;

  useEffect(() => {
    if (!focusedId) return;
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>(`[data-requirement-id="${CSS.escape(focusedId)}"], [data-finding-id="${CSS.escape(focusedId)}"]`);
    if (!list || !row) return;
    const frame = requestAnimationFrame(() => {
      list.scrollTo({ top: list.scrollTop + row.getBoundingClientRect().top - list.getBoundingClientRect().top - 8,
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    });
    row.dataset.revealedFinding = "";
    return () => { cancelAnimationFrame(frame); delete row.dataset.revealedFinding; };
  }, [activePanel, focusedId, findingFocus?.sequence, data?.revision]);

  const counts = useMemo(() => {
    const result = getTwinOverviewCounts(deal, data?.packet, data?.screening_tasks);
    for (const item of data?.trade_reviews ?? []) {
      const label = ({market_export:"出口合规",market_import:"进口合规",counterparty_identity:"买方身份核实"})[item.key];
      if (data?.blockers.includes(label) && !deal.findings.some(finding => finding.is_current && finding.check_key === item.key)) {
        if (item.key === "counterparty_identity") result.pendingRisks += 1; else result.pendingCompliance += 1;
      }
    }
    return result;
  }, [deal, data]);
  const total = useMemo(() => {
    const requirements = deal.requirements.filter(requirement => requirement.applicability !== "not_applicable" &&
      !["rejected", "retired", "superseded"].includes(requirement.review_status)).length;
    const assessments = (["risks", "compliance"] as const).flatMap(kind => getAssessmentGroups(deal, data?.packet, kind).all);
    return requirements + assessments.filter(row => !["not_applicable", "reference"].includes(row.display.state)).length;
  }, [deal, data?.packet]);
  const pending = counts.pendingRequirements + counts.pendingRisks + counts.pendingCompliance;
  const denominator = Math.max(total, pending);
  const checked = denominator - pending;
  const hasActiveJob = activeVerificationJob(job, deal);
  const hasPermission = deal.status === "active" && sectionProps.capabilities.includes("deal_write") && deal.allowed_commands.includes("edit");
  const blocked = !data || !hasPermission || hasActiveJob || Boolean(data.blockers.length || data.screening_hold);
  const canViewQuote = signed && Boolean(data && !data.blockers.length && !data.screening_hold) && !hasActiveJob;
  const pendingForPanel = activePanel === "requirements" ? counts.pendingRequirements : activePanel === "risks" ? counts.pendingRisks : activePanel === "compliance" ? counts.pendingCompliance : 0;
  const hasRiskReferences = activePanel === "risks" &&
    getAssessmentGroups(deal, data?.packet, "risks").all.some(row => row.display.state === "reference");
  const panelStatus = activePanel === "evidence" ? `${counts.sources} 个来源` : pendingForPanel > 0 ? `${pendingForPanel} 项待处理` : activePanel === "requirements" ? "已满足" : activePanel === "risks" ? (hasRiskReferences ? "无待处理项" : "未见异常") : "已核对";

  async function verify() {
    if (canViewQuote) { onProceed(); return; }
    if (blocked || busy || !data) return;
    setBusy(true);
    onWorkflowPending?.(true);
    setError("");
    try {
      const updated = await productApi.verifySellerQuoteChecks(deal.id, data.revision);
      state.setData(updated);
      onProceed();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
      onWorkflowPending?.(false);
    }
  }

  const readyAction = (!blocked || canViewQuote) && <div className={stacked ? styles.orbitAction : styles.verificationFooter}>
    <button type="button" data-workflow-target
      className={`product-button ${handoverStyles.handover}`}
      disabled={busy} onClick={() => void verify()}>
      {busy ? "正在确认…" : canViewQuote ? "核验已确认 · 查看报价" : "确认核验，进入报价"}
    </button>
    {error && <p className={styles.muted} role="alert">{error}</p>}
  </div>;

  const progressComplete = Boolean(data && checked === denominator && !data.blockers.length && !data.screening_hold && !hasActiveJob);
  return <>
    {progressTarget && denominator > 0 && createPortal(
      <span className={progressComplete ? handoverStyles.approvedPill : styles.stageProgress} role="progressbar" aria-label="核验进度"
        aria-valuemin={0} aria-valuemax={denominator} aria-valuenow={checked} aria-valuetext={`${checked}/${denominator} 已解决`}>
        {!progressComplete && <svg viewBox="0 0 40 40" aria-hidden="true">
          <circle cx="20" cy="20" r="17" />
          <circle cx="20" cy="20" r="17" pathLength="100" strokeDasharray={`${100 * checked / denominator} 100`} />
        </svg>}
        <span aria-hidden="true">{checked}/{denominator}</span>
      </span>, progressTarget)}
    <div className={styles.orbitWorkspace}>
      <TwinOverview
        showTooltips={false}
        stacked={stacked}
        graphFooter={stacked ? readyAction : undefined}
        deal={deal}
        selected={activePanel}
        counts={counts}
        onSelect={next => onSelect(next)}
        panelRef={panelRef}
        panelHeadingId={panelHeadingId}
        onOpenChat={onAskAgent}
      >
        <header className={styles.panelHead}><div><h3 id={panelHeadingId}>{panelLabels[activePanel]}</h3></div><span className={styles.inlineStatus} data-pending={pendingForPanel > 0 || undefined}><Icon name={activePanel === "evidence" ? "layers" : pendingForPanel > 0 ? "clock" : "check"} size={14} />{panelStatus}</span></header>
        <div ref={listRef} className={styles.panelScroll} data-assessment-scroll>
          {activePanel === "requirements" ? <TwinProduct key={`product:${findingFocus?.sequence ?? sectionProps.initialFinding ?? ""}`} deal={deal} sectionProps={sectionProps} evidenceGuidance={evidenceGuidance} /> : <TwinReview key={`${activePanel}:${findingFocus?.sequence ?? sectionProps.initialFinding ?? ""}`} kind={activePanel} deal={deal} data={data} state={state} sectionProps={sectionProps} evidenceGuidance={evidenceGuidance} />}
        </div>
      </TwinOverview>
    </div>
    {!stacked && readyAction}
  </>;
}
