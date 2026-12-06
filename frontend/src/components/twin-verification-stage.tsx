"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";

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
  stacked?: boolean;
  findingFocus?: { id: string; sequence: number };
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

function activeJob(job: Job | null | undefined, deal: DealDetail) {
  const statuses = new Set<Job["status"]>(["queued", "running", "needs_review"]);
  return Boolean((job && statuses.has(job.status)) || deal.active_jobs.some(item => statuses.has(item.status)));
}

export function TwinVerificationStage({ deal, state, sectionProps, selected, onSelect, onAskAgent, onProceed, job = null, stacked, findingFocus }: TwinVerificationStageProps) {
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
  const focusedId = activePanel === "requirements" ? focusedFinding?.requirement_id : focusedFinding?.id;

  useEffect(() => {
    if (!focusedId) return;
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>(`[data-requirement-id="${CSS.escape(focusedId)}"], [data-finding-id="${CSS.escape(focusedId)}"]`);
    if (!list || !row) return;
    const frame = requestAnimationFrame(() => {
      list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - 8;
    });
    row.dataset.revealedFinding = "";
    return () => { cancelAnimationFrame(frame); delete row.dataset.revealedFinding; };
  }, [activePanel, focusedId, findingFocus?.sequence]);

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
    const risks = getAssessmentGroups(deal, data?.packet, "risks").all.filter(row => row.display.state !== "not_applicable" && row.display.state !== "reference").length;
    const compliance = getAssessmentGroups(deal, data?.packet, "compliance").all.filter(row => row.display.state !== "not_applicable" && row.display.state !== "reference").length;
    return requirements + risks + compliance;
  }, [deal, data?.packet]);
  const pending = counts.pendingRequirements + counts.pendingRisks + counts.pendingCompliance;
  const checked = Math.max(0, total - pending);
  const hasActiveJob = activeJob(job, deal);
  const hasPermission = deal.status === "active" && sectionProps.capabilities.includes("deal_write") && deal.allowed_commands.includes("edit");
  const blocked = !data || !hasPermission || hasActiveJob || Boolean(data.blockers.length || data.screening_hold);
  const totalForProgress = Math.max(total, checked + pending, 1);
  const pendingForPanel = activePanel === "requirements" ? counts.pendingRequirements : activePanel === "risks" ? counts.pendingRisks : activePanel === "compliance" ? counts.pendingCompliance : 0;
  const panelStatus = activePanel === "evidence" ? `${counts.sources} 个来源` : pendingForPanel > 0 ? `${pendingForPanel} 项待处理` : activePanel === "requirements" ? "已满足" : activePanel === "risks" ? "未见异常" : "已核对";

  async function verify() {
    if (signed && !data?.blockers.length && !hasActiveJob) { onProceed(); return; }
    if (blocked || busy || !data) return;
    setBusy(true);
    setError("");
    try {
      const updated = await productApi.verifySellerQuoteChecks(deal.id, data.revision);
      state.setData(updated);
      onProceed();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <div className={styles.orbitWorkspace}>
      <TwinOverview
        showTooltips={false}
        stacked={stacked}
        graphHeading={<><h2 className={styles.verificationTitle}>核验与证据</h2><p className={styles.verificationSubtitle}>核对要求与证据，确认后进入报价。</p></>}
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
          {activePanel === "requirements" ? <TwinProduct key={`product:${findingFocus?.sequence ?? sectionProps.initialFinding ?? ""}`} deal={deal} sectionProps={sectionProps} /> : <TwinReview key={`${activePanel}:${findingFocus?.sequence ?? sectionProps.initialFinding ?? ""}`} kind={activePanel} deal={deal} data={data} state={state} sectionProps={sectionProps} />}
        </div>
      </TwinOverview>
    </div>
    <footer className={styles.verificationFooter}>
      <button type="button" className={blocked ? styles.verificationButton : `product-button ${handoverStyles.handover} ${styles.verificationReady}`} data-confirmed={!blocked && data?.record.quotation_verified ? true : undefined}
        disabled={busy || (blocked && !(signed && !data?.blockers.length && !hasActiveJob))} title={blocked ? "完成服务器返回的待处理事项并等待后台任务结束，再确认本商机的要求与证据已核对。" : "确认要求与证据已核对，可以准备对外报价。"} onClick={() => void verify()}>
        {blocked ? <span className={styles.verificationProgress} role="progressbar" aria-label="核验进度" aria-valuemin={0} aria-valuemax={totalForProgress} aria-valuenow={checked} aria-valuetext={`${checked}/${totalForProgress} 已解决`}><svg viewBox="0 0 36 36" aria-hidden="true"><circle className={styles.verificationTrack} cx="18" cy="18" r="15" /><circle className={styles.verificationFill} cx="18" cy="18" r="15" pathLength="100" strokeDasharray={`${Math.min(100, checked / totalForProgress * 100)} 100`} /></svg><span aria-hidden="true">{checked}/{totalForProgress}</span></span> : null}
        <span className={styles.verificationLabel}>{busy ? "正在确认…" : signed && !data?.blockers.length && !hasActiveJob ? "核验已确认 · 查看报价" : blocked && hasActiveJob ? "等待评估完成" : blocked && !hasPermission ? "等待核验权限" : blocked ? "完成待处理事项后确认" : "确认核验，进入报价"}</span>
      </button>
      {error ? <p className={styles.muted} role="alert">{error}</p> : null}
    </footer>
  </>;
}
