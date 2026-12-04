"use client";

import { SourceExcerpt } from "./source-excerpt";
import { DeliveryArchiveAction } from "./chat-delivery-actions";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";

import { useSession, WorkspaceShell } from "@/components/app-shell";
import { DeliveryWorkflow, useDeliveryCase, useSchedule } from "@/components/delivery-workspace";
import { ApiError, invalidateApiRead, peekApiRead, productApi } from "@/lib/product-api/client";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import type { Action, Claim, DealDetail, Evidence, Job, Requirement, RequirementReview, VersionedSubject } from "@/lib/product-api/types";
import { Button, EmptyState, ErrorState, fieldClass, Icon, LoadingBlock, stageLabel, StatusPill } from "@/components/ui";

import { DeliveryStage } from "@/components/delivery-stage";
import { SellerQuoteBuilder } from "@/components/seller-quote-builder";
import { QuotationWorkspace } from "@/components/quotation-workspace";
import { InspectionScheduleDrawer } from "@/components/inspection-schedule-drawer";
import { DeliveryCompletion } from "@/components/delivery-completion";
import { RecordedDelivery } from "@/components/delivery-actual";

import { DealProgress } from "@/components/deal-progress";
import { TwinCounterparty, TwinOverview, type TwinPanel } from "@/components/twin-overview";
import { getTwinOverviewCounts, sectionForFinding, TwinSection } from "@/components/twin-detail-sections";
import { getDetailNextStep } from "@/lib/deal-presentation";
import { useWorkspaceChat } from "@/components/workspace-chat";
import styles from "./twin-detail-workspace.module.css";

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function reveal(element: HTMLElement | null) {
  element?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
}

function claimKindLabel(kind: Claim["kind"]) {
  return ({ legal_identifier: "法律标识", product_spec: "产品规格", test_result: "测试结果", certification: "认证证书", delivery_reference: "交付记录" } as Record<Claim["kind"], string>)[kind];
}

type TwinDetailProps = {
  dealId: string;
  returnCompanyId?: string;
  initialFinding?: string;
  initialEvidence?: boolean;
  initialRequirements?: boolean;
  initialPanel?: "requirements" | "risks" | "compliance" | "evidence";
  feishuUpload?: boolean;
  initialWorkflow?: boolean;
  initialDelivery?: boolean;
  initialRelease?: number;
};

type UploadRequest = { actionId?: string; requirementId?: string; feishu?: boolean; deliveryReceipt?: boolean };

export function TwinDetailWorkspace(props: TwinDetailProps) {
  return <WorkspaceShell active="/twins" variant="twin-detail"><TwinDetailContent key={props.dealId} {...props} /></WorkspaceShell>;
}

type WorkflowTab = "overview" | "verification" | "commercial" | "quote" | "buyer" | "delivery" | "activity";

export function TwinDetailContent({ dealId, returnCompanyId, initialFinding, initialEvidence, initialRequirements, initialPanel, feishuUpload, initialWorkflow, initialDelivery, initialRelease, embedded = false, onInspectionReport, onReturnToChat }: TwinDetailProps & { embedded?: boolean; onInspectionReport?: () => void; onReturnToChat?: () => void }) {
  const sessionState = useSession();
  const openChat = useWorkspaceChat();
  const nativeEvidence = sessionState.source === "backend";
  const dealCacheVersion = useApiReadVersion("getDeal", [dealId]);
  const historyCacheVersion = useApiReadVersion("getActivity", [dealId]);
  const [deal, setDeal] = useState<DealDetail | null>(() => peekApiRead("getDeal", dealId) ?? null);
  const [loading, setLoading] = useState(() => !peekApiRead("getDeal", dealId));
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [selectedPanel, setPanel] = useState<TwinPanel | null>(initialPanel ?? null);
  const [activeTab, setActiveTab] = useState<WorkflowTab>(initialWorkflow || initialDelivery ? "commercial" : "overview");
  const deliveryCase = useDeliveryCase(dealId, deal?.revision, true);
  const delivery = deliveryCase.data;
  const ongoing = !deal?.delivery_completed && (delivery?.phase === "ongoing" || deal?.commercial_stage === "won");
  const deliveryReached = ongoing || deal?.delivery_completed || delivery?.phase === "completed";
  const quoteReached = Boolean(delivery?.record.quotation_verified || delivery?.record.quote || deliveryReached);
  const buyerReached = delivery?.phase === "awaiting_buyer" || Boolean(deliveryReached);
  const currentTab = activeTab === "commercial"
    ? deliveryReached ? "delivery" : buyerReached ? "buyer" : quoteReached ? "quote" : "verification"
    : activeTab;
  const returnFromActivity = useRef<WorkflowTab>("overview");
  const [history, setHistory] = useState<{ items: DealDetail["activity"]; next_cursor: string | null } | null>(() => peekApiRead("getActivity", dealId) ?? null);
  const [historyLoading, setHistoryLoading] = useState(() => !peekApiRead("getActivity", dealId));
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const historyRequest = useRef(0);
  const { schedule, setSchedule, error: scheduleError, retry: retrySchedule } = useSchedule((currentTab === "delivery" || currentTab === "activity") && ongoing);
  const [selectedRelease, setSelectedRelease] = useState(initialRelease);
  const deliveryOrders = schedule?.orders.filter(order => order.deal_id === dealId) ?? [];
  const currentOrder = deliveryOrders.find(order => order.release_number === selectedRelease) ?? deliveryOrders[0];
  const panel = selectedPanel ?? "evidence";
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [claimsLoading, setClaimsLoading] = useState(false);
  const [reviewClaimId, setReviewClaimId] = useState<string | null>(null);
  const [reviewReason, setReviewReason] = useState("核对上传报告后，接受这条有来源的事实。");
  const [selectedEvidence, setSelectedEvidence] = useState<Evidence | null>(null);
  const [companyEvidence, setCompanyEvidence] = useState(false);
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const [reviewDocumentId, setReviewDocumentId] = useState<string | null>(null);
  const uploadIntent = useRef<UploadRequest | null>(null);
  const evidenceRequest = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const tabBodyRef = useRef<HTMLDivElement>(null);
  const [calendarRequest, setCalendarRequest] = useState<{ mode: "day" | "manage"; date?: string } | null>(null);
  const reviewRef = useRef<HTMLDivElement>(null);
  const selectSection = useCallback((section: TwinPanel, options?: { reveal?: boolean }) => {
    setPanel(section === "actions" ? "evidence" : section);
    setActiveTab(section === "activity" ? "activity" : section === "delivery" ? "commercial" : "overview");
    if (options?.reveal !== false && window.matchMedia("(max-width: 960px)").matches) {
      window.requestAnimationFrame(() => {
        panelRef.current?.focus({ preventScroll: true });
        reveal(panelRef.current);
      });
    }
  }, []);
  useEffect(() => {
    if (tabBodyRef.current) tabBodyRef.current.scrollTop = 0;
  }, [currentTab]);

  useEffect(() => {
    let cancelled = false;
    productApi.getDeal(dealId).then((result) => {
      if (cancelled) return;
      setDeal(current => current?.id === result.id && current.revision > result.revision ? current : result);
      const findingSection = initialEvidence ? "evidence" : initialRequirements ? "requirements" : sectionForFinding(result, initialFinding);
      if (findingSection) selectSection(findingSection);
      setError(null);
      setLoading(false);
    }).catch((reason: unknown) => {
      if (cancelled) return;
      setError(apiMessage(reason, "Twin 暂时无法读取，请重试。"));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [dealId, initialFinding, initialEvidence, initialRequirements, reloadToken, selectSection, dealCacheVersion]);

  useEffect(() => {
    if (!sessionState.session || busyAction !== null) return;
    let cancelled = false;
    let checking = false;
    async function checkRevision() {
      if (document.visibilityState !== "visible" || checking) return;
      checking = true;
      try {
        const latest = await productApi.getDealRevision(dealId);
        if (latest.revision > (deal?.revision ?? 0)) {
          const updated = await productApi.getDeal(dealId);
          if (!cancelled) setDeal(current => current?.id === updated.id && updated.revision > current.revision ? updated : current);
        }
      } catch {
        // A transient refresh failure leaves the last loaded Twin available.
      } finally {
        checking = false;
      }
    }
    const timer = window.setInterval(() => void checkRevision(), 30_000);
    window.addEventListener("focus", checkRevision);
    document.addEventListener("visibilitychange", checkRevision);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", checkRevision);
      document.removeEventListener("visibilitychange", checkRevision);
    };
  }, [dealId, deal?.revision, sessionState.session, busyAction]);

  const historyRevision = deal?.revision;
  useEffect(() => {
    if (activeTab !== "activity" || historyRevision === undefined) return;
    let cancelled = false;
    const sequence = ++historyRequest.current;
    const timer = window.setTimeout(() => {
      setHistoryLoading(!peekApiRead("getActivity", dealId));
      setHistoryError(null);
      productApi.getActivity(dealId).then(page => {
        if (!cancelled && historyRequest.current === sequence) setHistory(current => {
          if (!current || !page.next_cursor) return page;
          const boundary = current.items.findIndex(item => item.id === page.items.at(-1)?.id);
          if (boundary < 0 || boundary === current.items.length - 1) return page;
          return { items: [...page.items, ...current.items.slice(boundary + 1)], next_cursor: current.next_cursor };
        });
      }).catch(reason => {
        if (!cancelled && historyRequest.current === sequence) setHistoryError(apiMessage(reason, "时间日志暂时无法读取。"));
      }).finally(() => {
        if (!cancelled && historyRequest.current === sequence) setHistoryLoading(false);
      });
    }, 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [activeTab, dealId, historyRevision, historyAttempt, historyCacheVersion]);

  async function loadMoreHistory() {
    if (!history?.next_cursor || historyLoading) return;
    const sequence = ++historyRequest.current;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const page = await productApi.getActivity(dealId, history.next_cursor);
      if (historyRequest.current === sequence) setHistory(current => ({ items: [...(current?.items ?? []), ...page.items.filter(item => !current?.items.some(existing => existing.id === item.id))], next_cursor: page.next_cursor }));
    } catch (reason) {
      if (historyRequest.current === sequence) setHistoryError(apiMessage(reason, "更早的时间日志暂时无法读取。"));
    } finally {
      if (historyRequest.current === sequence) setHistoryLoading(false);
    }
  }

  const loadDeal = useCallback(async (showError = true) => {
    try {
      const result = await productApi.getDeal(dealId);
      setDeal(current => current?.id === result.id && current.revision > result.revision ? current : result);
      setError(null);
      return result;
    } catch (reason) {
      if (showError) setError(apiMessage(reason, "Twin 暂时无法读取，请重试。"));
      return null;
    } finally {
      setLoading(false);
    }
  }, [dealId]);

  const loadClaims = useCallback(async () => {
    setClaimsLoading(true);
    try {
      const result = await productApi.getClaims({ type: "deal", id: dealId }, "proposed");
      setClaims(result.items);
      if (result.items.length) window.requestAnimationFrame(() => reveal(reviewRef.current));
    } catch (reason) {
      setError(apiMessage(reason, "待复核事实暂时无法读取。"));
    } finally {
      setClaimsLoading(false);
    }
  }, [dealId]);

  const refreshAfterJob = useCallback(async () => {
    await loadDeal();
    setJob(null);
    setReviewClaimId(null);
    setClaims([]);
  }, [loadDeal]);

  const pollJob = useCallback(async (jobId: string, stayInDelivery = false, quiet = false) => {
    setJob(null);
    for (let attempt = 0; attempt < 24; attempt += 1) {
      if (document.hidden) { await new Promise<void>((resolve) => window.setTimeout(resolve, 2000)); attempt -= 1; continue; }
      try {
        const next = await productApi.getJob(jobId);
        if (!quiet) setJob(next);
        if (next.status === "needs_review") {
          if (next.document_id || nativeEvidence) {
            const result = await loadDeal();
            setJob(null);
            if (!result) return;
            setReviewDocumentId(next.document_id ?? null);
            if (stayInDelivery) setActiveTab("commercial");
            else selectSection("evidence");
            return;
          }
          selectSection("actions");
          await loadClaims();
          return;
        }
        if (next.status === "succeeded") {
          await refreshAfterJob();
          return;
        }
        if (next.status === "failed") {
          setJob(null);
          setError(next.error ?? "后台任务未能完成，请查看错误后重试。");
          return;
        }
      } catch (reason) {
        setJob(null);
        setError(apiMessage(reason, "暂时无法读取任务状态。"));
        return;
      }
      await new Promise<void>((resolve) => window.setTimeout(resolve, 2000));
    }
    if (quiet) setJob(null);
  }, [loadClaims, loadDeal, nativeEvidence, refreshAfterJob, selectSection]);

  async function requestRefresh() {
    if (!deal || deal.status !== "active" || busyAction || !deal.allowed_commands.includes("refresh") ||
        !sessionState.session?.capabilities.includes("refresh")) return;
    setBusyAction("refresh");
    setError(null);
    setJob(null);
    try {
      const accepted = await productApi.refreshDeal(deal.id, deal.revision);
      await pollJob(accepted.job_id, false, true);
    } catch (reason) {
      setError(apiMessage(reason, "刷新未能提交。"));
    } finally {
      setBusyAction(null);
    }
  }

  async function resolveAction(action: Action, command: "acknowledge" | "dismiss") {
    if (!deal) return;
    setBusyAction(action.id);
    setError(null);
    try {
      const updated = await productApi.resolveAction(deal.id, action.id, deal.revision, command, command === "acknowledge" ? "已在工作台确认此行动。" : "当前不再推进此行动。");
      setDeal(updated);
    } catch (reason) {
      setError(apiMessage(reason, "行动状态未能更新。"));
    } finally {
      setBusyAction(null);
    }
  }

  async function reviewClaim(claim: Claim, decision: "accept" | "reject") {
    if (!deal || !sessionState.session?.capabilities.includes("fact_review") || !deal.allowed_commands.includes("review")) return;
    setBusyAction(claim.id);
    setError(null);
    try {
      const subject: VersionedSubject = { type: "deal", id: deal.id, base_revision: deal.revision };
      const accepted = await productApi.reviewClaim(claim.id, subject, decision, reviewReason.trim() || "完成事实复核。");
      setReviewClaimId(null);
      await pollJob(accepted.job_id);
    } catch (reason) {
      setError(apiMessage(reason, "事实复核未能提交。"));
    } finally {
      setBusyAction(null);
    }
  }

  async function reviewRequirement(requirement: Requirement, review: Omit<RequirementReview, "base_revision">) {
    if (!deal) return false;
    setBusyAction(requirement.id);
    setError(null);
    try {
      const updated = await productApi.reviewRequirement(deal.id, requirement.id, {
        ...review, base_revision: deal.revision,
      });
      setDeal(updated);
      return true;
    } catch (reason) {
      setError(apiMessage(reason, "要求复核未能提交。"));
      return false;
    } finally {
      setBusyAction(null);
    }
  }

  function beginUpload(actionId?: string, feishu = false, requirementId?: string, deliveryReceipt = false) {
    if (!deal || busyAction || !sessionState.session?.capabilities.includes("evidence_upload") || !deal.allowed_commands.includes("upload_evidence")) return;
    uploadIntent.current = { actionId, feishu, requirementId, deliveryReceipt };
    fileInputRef.current?.click();
  }

  async function refreshDeliveryPlan() {
    const [nextSchedule, nextDelivery] = await Promise.all([productApi.getSchedule(), productApi.getDelivery(dealId)]);
    setSchedule(nextSchedule);
    deliveryCase.setData(nextDelivery);
    await loadDeal();
  }

  async function onFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    const intent = uploadIntent.current;
    event.target.value = "";
    uploadIntent.current = null;
    if (file && intent) await submitFile(() => Promise.resolve(file), intent);
  }

  async function submitFile(resolveFile: () => Promise<File>, intent: UploadRequest) {
    if (!deal || busyAction || !sessionState.session?.capabilities.includes("evidence_upload") || !deal.allowed_commands.includes("upload_evidence")) return false;

    setBusyAction(intent.requirementId ?? intent.actionId ?? "evidence-upload");
    setError(null);
    setJob(null);
    try {
      const file = await resolveFile();
      if (file.size === 0 || (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf"))) {
        throw new ApiError(422, "invalid_pdf", "请选择有效的 PDF 文件。");
      }
      if (nativeEvidence && file.size > 3 * 1024 * 1024) {
        throw new ApiError(422, "file_too_large", "请选择 3 MB 以内的 PDF 文件。");
      }
      if (intent.requirementId) {
        const updated = await productApi.evaluateRequirementDocument(deal.id, intent.requirementId, deal.revision, file);
        setDeal(updated);
        return true;
      }
      if (intent.feishu) {
        const { job_id: jobId } = await productApi.submitFeishuEvidence(deal.id, file);
        for (let attempt = 0; attempt < 24; attempt += 1) {
          const receipt = await productApi.getFeishuUploadReceipt(deal.id, jobId);
          if (receipt.status !== "queued") {
            invalidateApiRead("getDeal", deal.id);
            const updated = await loadDeal();
            if (updated && receipt.finding_status === "unresolved") selectSection("evidence");
            if (receipt.status !== "checked") setError(receipt.message || "文件未通过核验。");
            return true;
          }
          await new Promise<void>((resolve) => window.setTimeout(resolve, 2000));
        }
        return true;
      }
      const accepted = await productApi.uploadDocument({
        subject: { type: "deal", id: deal.id, base_revision: deal.revision },
        file,
        actionId: intent.actionId,
      });
      await pollJob(accepted.job_id, intent.deliveryReceipt);
      if (nativeEvidence && !intent.deliveryReceipt) selectSection("evidence");
      return true;
    } catch (reason) {
      setError(apiMessage(reason, "文件上传未能完成。"));
      return false;
    } finally {
      setBusyAction(null);
    }
  }

  async function reviewDocument(documentId: string, decision: "accept" | "reject", referenceId?: string, units?: number, reason?: string, stayInDelivery = false) {
    if (!deal || busyAction || !nativeEvidence ||
        !sessionState.session?.capabilities.includes("fact_review") || !deal.allowed_commands.includes("review")) return;
    setError(null);
    setBusyAction(documentId);
    try {
      const accepted = await productApi.reviewDealDocument(deal.id, documentId, deal.revision, decision, referenceId, units, reason);
      await pollJob(accepted.job_id, stayInDelivery);
    } catch (reason) {
      setError(apiMessage(reason, "文件复核未能提交。"));
    } finally {
      setBusyAction(null);
    }
  }

  const closeEvidence = useCallback(() => {
    evidenceRequest.current += 1;
    setSelectedEvidence(null);
    setEvidenceLoading(false);
    setEvidenceError(null);
  }, []);

  async function openEvidence(evidenceId: string, companyId?: string) {
    if (!deal) return;
    const request = ++evidenceRequest.current;
    setEvidenceLoading(true);
    setEvidenceError(null);
    setCompanyEvidence(Boolean(companyId));
    setSelectedEvidence(null);
    try {
      const evidence = companyId
        ? await productApi.getSharedEvidence({ type: "company", id: companyId }, evidenceId)
        : await productApi.getEvidence(deal.id, evidenceId);
      if (evidenceRequest.current === request) setSelectedEvidence(evidence);
    } catch (reason) {
      if (evidenceRequest.current === request) setEvidenceError(apiMessage(reason, "证据详情暂时无法打开。"));
    } finally {
      if (evidenceRequest.current === request) setEvidenceLoading(false);
    }
  }

  async function openDocument(versionId: string) {
    if (!deal) return;
    try {
        const file = await productApi.getFile(versionId, nativeEvidence ? deal.id : undefined);
      if (nativeEvidence) {
        const url = new URL(file.url, window.location.origin);
        if (url.origin !== window.location.origin) throw new Error("Invalid document location");
        const link = document.createElement("a");
        link.href = url.href;
        link.download = file.file_name;
        document.body.append(link);
        link.click();
        link.remove();
      } else {
        window.open(file.url, "_blank", "noopener,noreferrer");
      }
    } catch (reason) {
      setError(apiMessage(reason, "文件链接暂时无法生成。"));
    }
  }

  if (loading) return <div className="glass-panel rounded-3xl p-7"><LoadingBlock lines={8} /></div>;
  if (error && !deal) return <ErrorState message={error} onRetry={() => { invalidateApiRead("getDeal", dealId); setLoading(!deal); setReloadToken((value) => value + 1); }} />;
  if (!deal) return <EmptyState icon="grid" title="Twin 不存在或已移除" description="返回 Twins 列表，打开工作区中仍可访问的机会。" action={<Link href="/twins"><Button>返回 Twins</Button></Link>} />;

  const companyBack = returnCompanyId && deal.parties.some(party => party.company_id === returnCompanyId) ? `/companies/${returnCompanyId}` : null;
  const nextStep = getDetailNextStep(deal, delivery, currentOrder);
  const canWrite = deal.status === "active" && Boolean(sessionState.session?.capabilities.includes("deal_write"));
  const canUpload = canWrite && deal.allowed_commands.includes("upload_evidence") &&
    Boolean(sessionState.session?.capabilities.includes("evidence_upload"));
  const workflowSteps = [
    { id: "overview", title: "核验与证据", reached: true },
    { id: "quote", title: "我方报价", reached: quoteReached },
    { id: "buyer", title: "买方确认", reached: buyerReached },
    { id: "delivery", title: "交付", reached: deliveryReached },
  ] as const;
  const quoteWorkspace = (mode: "verification" | "buyer") => <QuotationWorkspace key={mode}
    deal={deal} state={deliveryCase} readOnly={deal.status === "archived"} mode={mode}
    onEvidence={id => { void openEvidence(id); }} onTransition={phase => {
      if (mode === "buyer" && phase === "ongoing") setActiveTab("delivery");
      void loadDeal();
    }}
    onQuoteReady={() => setActiveTab(nativeEvidence ? "quote" : "buyer")}
    onUploadAcceptance={() => beginUpload()}
    onReviewRequirement={reviewRequirement} onUploadRequirement={id => beginUpload(undefined, false, id)}
    busyAction={busyAction} job={job} />;


  return <div className={[styles.page, embedded ? styles.embedded : "", currentTab === "overview" ? styles.overviewPage : ""].filter(Boolean).join(" ")}>
    {!embedded &&
      <div className={styles.toolbar}>
        <Link href={companyBack ?? "/twins"} className={styles.back}><span className="rotate-180"><Icon name="arrow" size={15} /></span>{companyBack ? "返回公司资料" : "全部商机"}</Link>
        <div className={styles.tools}>
          <button type="button" className={styles.tool} onClick={openChat}>问这笔商机</button>
          <button type="button" className={styles.tool} disabled={deal.status !== "active" || busyAction !== null || !deal.allowed_commands.includes("refresh") || !sessionState.session?.capabilities.includes("refresh")} title="检查来源更新与证据有效期；不会重新运行全部风险调查" aria-label="刷新" onClick={() => void requestRefresh()}><Icon name="refresh" size={14} />刷新</button>
        </div>
      </div>}
    <header className={styles.heading}>
      <h1>{deal.title}</h1>
      <div className={styles.meta}><span className={styles.stage}>{ongoing ? "履约中" : (deal.delivery_completed ? "已交付" : stageLabel(deal.commercial_stage))}</span>{deal.status === "archived" ? <span>已归档</span> : null}</div>
      {(deal.delivery_completed || deal.status === "archived") && <DeliveryArchiveAction deal={deal} onUpdate={setDeal} />}
      <div className={styles.headingActions}>
        <button type="button" className={styles.tool} aria-pressed={currentTab === "activity"}
          onClick={() => {
            if (currentTab === "activity") setActiveTab(returnFromActivity.current);
            else { returnFromActivity.current = currentTab; setActiveTab("activity"); }
          }}><Icon name="activity" size={15} />活动记录</button>
      </div>
      <TwinCounterparty deal={deal} />
    </header>
    <div className={styles.workflowHeader}>
      <nav className={styles.detailNav} aria-label="商机流程">
        {workflowSteps.map(step => <button key={step.id} type="button" disabled={!step.reached}
          aria-current={currentTab === step.id || (currentTab === "verification" && step.id === "overview") ? "step" : undefined}
          onClick={() => setActiveTab(step.id)}>{step.title}</button>)}
      </nav>
      {(currentTab === "overview" || currentTab === "verification") && <button type="button" className={styles.tool}
        aria-pressed={currentTab === "verification"} onClick={() => setActiveTab(currentTab === "verification" ? "overview" : "verification")}>
        核验清单
      </button>}
    </div>
    <div ref={tabBodyRef} className={styles.tabContent} data-twin-tab-content data-current-tab={currentTab}>
    {feishuUpload ? <div className={styles.notice}>
      <span>上传 PDF 到此商机，核验结果会发到原飞书讨论。</span>
      <Button disabled={!nativeEvidence || busyAction !== null ||
        !sessionState.session?.capabilities.includes("evidence_upload") ||
        !deal.allowed_commands.includes("upload_evidence")}
      onClick={() => beginUpload(undefined, true)}>
        上传资料
      </Button>
    </div> : null}
    {error ? <div className={styles.notice} role="alert"><span>{error}</span><Button tone="quiet" onClick={() => { setLoading(true); setReloadToken(value => value + 1); }}>刷新 Twin</Button></div> : null}
    {currentTab === "overview" ? <TwinOverview
      deal={deal}
      selected={panel === "actions" || panel === "activity" ? "evidence" : panel}
      counts={getTwinOverviewCounts(deal, deliveryCase.data?.packet)}
      onSelect={selectSection}
      onOpenChat={onReturnToChat ?? openChat}
      panelRef={panelRef}
    >
        <TwinSection
          section={panel === "actions" || panel === "activity" || panel === "delivery" || panel === "counterparty" ? "requirements" : panel}
          initialFinding={initialFinding}
          deal={deal}
          packet={deliveryCase.data?.packet}
          busyAction={busyAction}
          capabilities={sessionState.session?.capabilities ?? []}
          nativeEvidence={nativeEvidence}
          reviewDocumentId={reviewDocumentId}
          onSelectDocumentReview={setReviewDocumentId}
          onReviewDocument={reviewDocument}
          onEvidence={openEvidence}
          onDocument={openDocument}
          onUpload={beginUpload}
          onEvaluateRequirement={id => beginUpload(undefined, false, id)}
          onResolve={resolveAction}
          onReviewRequirement={reviewRequirement}
          onShowReviews={() => { selectSection("evidence"); void loadClaims(); }}
          evidenceReview={panel === "evidence" && !nativeEvidence && (claims.length > 0 || claimsLoading) ? <div ref={reviewRef} className={styles.review}>
            <ReviewPanel canReview={Boolean(sessionState.session?.capabilities.includes("fact_review") && deal.allowed_commands.includes("review"))} claims={claims} loading={claimsLoading} reviewClaimId={reviewClaimId} reason={reviewReason} busyAction={busyAction} onReason={setReviewReason} onStart={setReviewClaimId} onReview={reviewClaim} onEvidence={openEvidence} onClose={() => setClaims([])} />
          </div> : null}
        />
    </TwinOverview> : null}
    {currentTab === "verification" ? (delivery ? quoteWorkspace("verification") : deliveryCase.error
      ? <ErrorState message={deliveryCase.error} onRetry={deliveryCase.retry} /> : <LoadingBlock lines={4} />) : null}
    {currentTab === "quote" && delivery ? <section className={styles.deliveryContent} aria-label="我方报价">
      <SellerQuoteBuilder deal={deal} data={delivery} canEdit={nativeEvidence && canWrite && !deliveryReached &&
        delivery.phase !== "rejected" && !delivery.blockers.length}
        onUpdate={result => { deliveryCase.setData(result); setActiveTab("buyer"); void loadDeal(); }}
        onDraftSaved={() => { void loadDeal(); }}
        onUpload={canUpload ? () => beginUpload() : undefined} />
      {delivery.blockers.length > 0 && <Button tone="quiet" onClick={() => setActiveTab("overview")}>返回核验与证据</Button>}
    </section> : null}
    {currentTab === "buyer" && delivery ? <section className={styles.deliveryContent}>{quoteWorkspace("buyer")}</section> : null}
    {currentTab === "delivery" ? <section className={styles.deliveryContent} aria-label="交付">
      {ongoing ? <>
        {deliveryOrders.length > 1 ? <div className="flex flex-wrap gap-2" role="group" aria-label="交付批次">
          {deliveryOrders.map(order => <Button key={order.release_number}
            tone={currentOrder === order ? "default" : "quiet"} aria-pressed={currentOrder === order}
            onClick={() => { setSelectedRelease(order.release_number ?? undefined); setCalendarRequest(null); }}>
            第 {order.release_number} 批{Object.entries(order.release_items ?? {}).map(([model, count]) => ` · ${model} × ${count}`)}
          </Button>)}
        </div> : null}
        <DeliveryCompletion dealId={deal.id} state={deliveryCase} documents={deal.documents}
          orders={schedule ? deliveryOrders : undefined} readOnly={deal.status === "archived"}
          canUpload={Boolean(nativeEvidence && sessionState.session?.capabilities.includes("evidence_upload") && deal.allowed_commands.includes("upload_evidence"))}
          canReview={Boolean(nativeEvidence && sessionState.session?.capabilities.includes("fact_review") && deal.allowed_commands.includes("review"))}
          busyAction={busyAction} reviewDocumentId={reviewDocumentId}
          onUpload={() => beginUpload(undefined, false, undefined, true)} onDocument={openDocument}
          onStoredFile={async file => {
            const submitted = await submitFile(() => productApi.readWorkspacePdf(file), { deliveryReceipt: true });
            if (!submitted) throw new ApiError(422, "receipt_file_not_added", "签收文件未能添加，请检查提示后重试。");
          }}
          onReviewDocument={(id, decision, referenceId, units, reason) => reviewDocument(id, decision, referenceId, units, reason, true)}
          onTransition={() => { void loadDeal(); }}>
          {({ footer }) => <>
            {scheduleError && !schedule ? <ErrorState message={scheduleError} onRetry={retrySchedule} />
              : schedule && !currentOrder ? <EmptyState icon="calendar" title="暂无交付安排" description="这里将显示此商机的验收与运输安排。" />
              : <DeliveryStage key={currentOrder?.release_number} order={currentOrder} delivery={deliveryCase.data} error={scheduleError}
                readOnly={deal.status === "archived"} onInspectionReport={onInspectionReport}
                onEvidence={id => { void openEvidence(id); }}
                actorNames={Object.fromEntries((history?.items ?? []).filter(item => item.actor_id && item.actor_display_name).map(item => [item.actor_id!, item.actor_display_name!]))}
                refresh={refreshDeliveryPlan}
                onShowCalendar={(mode = "day", date) => setCalendarRequest({ mode, date })} />}
            {footer}
          </>}
        </DeliveryCompletion>
        {calendarRequest && schedule ? <InspectionScheduleDrawer key={`${currentOrder?.release_number}:${calendarRequest.mode}:${calendarRequest.date ?? ""}`}
          schedule={schedule} dealId={deal.id} releaseNumber={currentOrder?.release_number}
          mode={calendarRequest.mode} date={calendarRequest.date} onUpdate={setSchedule}
          readOnly={deal.status === "archived"} onClose={() => setCalendarRequest(null)} /> : null}
      </> : null}
      {!ongoing ? <>
        {!deliveryCase.data && !deliveryCase.error ? <LoadingBlock lines={4} /> : null}
        {deliveryCase.error && !deliveryCase.data ? <ErrorState message={deliveryCase.error} onRetry={deliveryCase.retry} />
          : deliveryCase.data?.phase === "completed" ? <><DeliveryWorkflow key={deal.id} dealId={deal.id} documents={deal.documents}
            readOnly={deal.status === "archived"} onReceiptEvidence={() => selectSection("evidence")}
            onEvidence={id => { void openEvidence(id); }} state={deliveryCase} onTransition={() => { void loadDeal(); }} />
            <RecordedDelivery record={deliveryCase.data.record} onEvidence={id => { void openEvidence(id); }} />
          </>
          : null}
      </> : null}
    </section> : null}
    {currentTab === "activity" ? <DealProgress
      deal={deal}
      items={history?.items ?? []}
      loading={historyLoading && !historyError}
      error={historyError}
      hasMore={Boolean(history?.next_cursor)}
      nextStep={nextStep}
      delivery={deliveryCase.data}
      order={currentOrder}
      onRetry={() => { invalidateApiRead("getActivity", dealId); setHistoryAttempt(value => value + 1); }}
      onLoadMore={() => void loadMoreHistory()}
      onEvidence={openEvidence}
      onOpenContext={context => { if (context === "commercial") setActiveTab("commercial"); else selectSection(context); }}
    /> : null}

    </div>
    <input ref={fileInputRef} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(event) => void onFileSelected(event)} />
    {selectedEvidence || evidenceLoading || evidenceError ? <EvidenceDrawer evidence={selectedEvidence} loading={evidenceLoading} error={evidenceError} onClose={closeEvidence} onDocument={nativeEvidence && !companyEvidence ? openDocument : undefined} /> : null}
  </div>;
}

function ReviewPanel({ canReview, claims, loading, reviewClaimId, reason, busyAction, onReason, onStart, onReview, onEvidence, onClose }: { canReview: boolean; claims: Claim[]; loading: boolean; reviewClaimId: string | null; reason: string; busyAction: string | null; onReason: (value: string) => void; onStart: (id: string | null) => void; onReview: (claim: Claim, decision: "accept" | "reject") => void; onEvidence: (id: string) => void; onClose: () => void }) {
  return <div className="signal-panel p-5"><div className="flex flex-wrap items-start justify-between gap-4"><h2 className="text-lg font-semibold text-white">复核提取结果</h2><button onClick={onClose} className="text-xs text-slate-500 hover:text-slate-200">稍后处理</button></div>{loading ? <div className="mt-5"><LoadingBlock lines={3} /></div> : claims.length ? <div className="mt-5 space-y-3">{claims.map((claim) => <div key={claim.id} className="signal-card p-4"><div className="flex flex-wrap items-center justify-between gap-2"><StatusPill tone="warn">待复核</StatusPill><span className="text-[10px] text-slate-600">来源证据 {(claim.evidence_ids ?? []).length} 条</span></div><p className="mt-3 text-sm font-semibold text-slate-100">{claimKindLabel(claim.kind)}</p><p className="mt-2 text-xs leading-5 text-slate-400">{claimSummary(claim)}</p><div className="mt-3 flex flex-wrap gap-2">{claim.evidence_ids.map((id) => <button key={id} onClick={() => onEvidence(id)} className="text-xs text-teal-200 underline underline-offset-4">查看来源证据</button>)}</div>{!canReview ? <p className="mt-4 text-xs text-slate-400">等待有权限的成员复核。</p> : reviewClaimId === claim.id ? <div className="mt-4"><label className="text-[11px] text-slate-500">复核理由<textarea value={reason} onChange={(event) => onReason(event.target.value)} className={`${fieldClass()} mt-2 min-h-20 resize-y`} /></label><div className="mt-3 flex flex-wrap gap-2"><Button disabled={busyAction === claim.id} onClick={() => onReview(claim, "accept")}><Icon name="check" size={14} />接受并重新评估</Button><Button tone="danger" disabled={busyAction === claim.id} onClick={() => onReview(claim, "reject")}>拒绝提议</Button></div></div> : <Button tone="quiet" className="mt-4 min-h-8 px-3 py-1.5 text-[11px]" onClick={() => onStart(claim.id)}>打开复核</Button>}</div>)}</div> : <p className="mt-5 text-sm text-slate-500">当前没有待复核事实。</p>}</div>;
}

function claimSummary(claim: Claim) {
  if (claim.kind === "test_result") return `${claim.value.product_model} · ${claim.value.attribute} ${claim.value.value}${claim.value.unit} · ${claim.value.conditions}`;
  if (claim.kind === "product_spec") return `${claim.value.attribute}：${claim.value.value}${claim.value.unit ?? ""}`;
  if (claim.kind === "legal_identifier") return `${claim.value.scheme} · ${claim.value.identifier}`;
  if (claim.kind === "certification") return `${claim.value.scheme} · ${claim.value.certificate_reference}`;
  return `${claim.value.reference_id} · ${claim.value.quantity}${claim.value.unit}`;
}

function EvidenceDrawer({ evidence, loading, error, onClose, onDocument }: { evidence: Evidence | null; loading: boolean; error: string | null; onClose: () => void; onDocument?: (id: string) => void }) {
  const versionId = evidence?.document_version_id;
  useEffect(() => {
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [onClose]);
  const providerResponse = evidence?.locator === "provider_api_response";
  return <div className="motion-overlay fixed inset-0 z-40 bg-black/45 backdrop-blur-sm" onClick={onClose}><aside role="dialog" aria-modal="true" aria-label={providerResponse ? "核验记录" : "来源原文"} className="motion-drawer product-drawer scrollbar-thin absolute inset-y-0 right-0 w-full max-w-xl overflow-y-auto border-l border-white/10 bg-[#0b1b1d] p-6 shadow-2xl shadow-black/50 sm:p-8" onClick={(event) => event.stopPropagation()}><div className="flex items-start justify-between gap-4"><h2 className="text-xl font-semibold text-white">{providerResponse ? "核验记录" : "来源原文"}</h2><button onClick={onClose} className="text-slate-500 hover:text-slate-100" aria-label="关闭证据"><Icon name="close" size={19} /></button></div>{loading ? <div className="mt-10"><LoadingBlock lines={6} /></div> : error ? <div className="mt-8"><ErrorState message={error} /></div> : evidence && providerResponse ? <div className="mt-8 space-y-4">
      <p className="whitespace-pre-line text-sm leading-6 text-slate-200">{evidence.summary}</p>
      <pre className="signal-inset overflow-auto whitespace-pre-wrap break-words p-4 text-xs leading-6 text-teal-50">{evidence.quote}</pre>
    </div> : evidence ? <div className="mt-8 space-y-5"><div className="signal-inset p-5"><SourceExcerpt quote={evidence.quote} translation={evidence.translation_zh} language={evidence.language} className="mt-4 border-l-2 border-teal-300/50 pl-4 text-sm leading-7 text-slate-100" />{evidence.page_index !== null && evidence.page_index !== undefined ? <p className="mt-4 text-[11px] text-slate-600">第 {evidence.page_index + 1} 页 · {evidence.locator ?? "位置未提供"}</p> : null}</div>{evidence.source_url?.startsWith("https://") ? <a className="inline-flex items-center gap-2 text-sm text-teal-200 underline underline-offset-4" href={evidence.source_url} target="_blank" rel="noopener noreferrer"><Icon name="external" size={14} />查看原始来源</a> : null}{versionId && onDocument ? <Button type="button" tone="quiet" onClick={() => onDocument(versionId)}><Icon name="external" size={14} />下载原文件</Button> : null}</div> : null}</aside></div>;
}
