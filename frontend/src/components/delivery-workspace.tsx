"use client";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";

import workspaceStyles from "@/app/compliance/workspace.module.css";
import { Dropdown } from "@/components/dropdown";
import { RiskNewsSummary } from "@/components/risk-news-summary";
import { useSession } from "@/components/app-shell";
import { Button, ErrorState, fieldClass, Icon, LoadingBlock, StatusPill } from "@/components/ui";
import { checklistBadges, displayBusinessText } from "@/lib/deal-presentation";
import type { components } from "@/lib/generated/api";
import { ApiError, invalidateApiRead, peekApiRead, productApi, setApiRead } from "@/lib/product-api/client";
import type { DocumentSummary } from "@/lib/product-api/types";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import styles from "./delivery-workspace.module.css";
import { InfeasibleInputs, ScheduleImpact, useDeliveryPlanSave } from "./delivery-plan-save";

type Schemas = components["schemas"];
type Slot = Schemas["TestSlot"];
type Order = Schemas["ScheduledOrder"];
type Plan = Schemas["DeliveryInputs"];
type Schedule = Schemas["SharedSchedule"];
type WorkingHours = Schemas["WorkingHours"];
type Case = Schemas["DeliveryCase"];

const dates = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});
const localDates = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});
const shortDate = (value?: string | null) => value ? dates.format(new Date(value)) : "待安排";
const localDate = (value?: string) => value ? localDates.format(new Date(value)).replace(" ", "T") : "";
const fromLocal = (value: FormDataEntryValue | null) => `${value}:00+08:00`;
const errorText = (error: unknown) => error instanceof ApiError ? error.message : "暂时无法更新，请重试。";
const hourMs = 60 * 60 * 1000;

function transitArrival(departure: FormDataEntryValue | null, transit: FormDataEntryValue | null) {
  const hours = Number(transit);
  if (hours <= 0) return undefined;
  const arrival = new Date(Date.parse(fromLocal(departure)) + hours * hourMs);
  return Number.isFinite(arrival.getTime()) ? arrival.toISOString() : undefined;
}

export function useSchedule(enabled = true) {
  const [schedule, setScheduleState] = useState<Schedule | null>(() => peekApiRead("getSchedule") ?? null);
  const cacheVersion = useApiReadVersion("getSchedule", []);
  const setSchedule = useCallback((value: Schedule | null) => {
    if (value) setApiRead("getSchedule", [], value);
    setScheduleState(value);
  }, []);
  const [error, setError] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let busy = false;
    async function read() {
      if (busy) return;
      busy = true;
      try {
        const value = await productApi.getSchedule();
        if (active) {
          setScheduleState(value);
          setError("");
        }
      } catch (reason) {
        if (active) setError(errorText(reason));
      } finally {
        busy = false;
      }
    }
    void read();
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void read();
    }, 30000);
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [enabled, reloadToken, cacheVersion]);
  return { schedule, setSchedule, error, retry: () => { invalidateApiRead("getSchedule"); setReloadToken(value => value + 1); } };
}

export function useDeliveryCase(dealId: string, revision: number | undefined, enabled: boolean) {
  const [data, setDataState] = useState<Case | null>(() => peekApiRead("getDelivery", dealId) ?? null);
  const cacheVersion = useApiReadVersion("getDelivery", [dealId]);
  const setData = useCallback((value: Case) => {
    setApiRead("getDelivery", [dealId], value);
    setDataState(value);
  }, [dealId]);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!enabled || revision === undefined) return;
    const cached = peekApiRead("getDelivery", dealId);
    if (cached && cached.revision < revision) invalidateApiRead("getDelivery", dealId);
  }, [dealId, enabled, revision]);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    productApi.getDelivery(dealId).then(result => {
      if (!current) return;
      setDataState(previous => previous && previous.revision > result.revision ? previous : result);
      setError("");
    }).catch(reason => {
      if (current) setError(errorText(reason));
    });
    return () => { current = false; };
  }, [dealId, enabled, revision, retry, cacheVersion]);
  return { data, setData, error, retry: () => { invalidateApiRead("getDelivery", dealId); setRetry(value => value + 1); } };
}

export function DeliveryWorkflow({ dealId, state, onTransition, onEvidence, documents, onReceiptEvidence, readOnly = false }: {
  dealId: string; state: ReturnType<typeof useDeliveryCase>; onTransition: (phase: Case["phase"]) => void;
  onEvidence: (id: string) => void; readOnly?: boolean;
  documents: DocumentSummary[]; onReceiptEvidence: () => void;
}) {
  const { session, source } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [rejectionReason, setRejectionReason] = useState("");
  const [buyerReply, setBuyerReply] = useState("");
  const [buyerAcceptedOn, setBuyerAcceptedOn] = useState("");
  const [confirmationId, setConfirmationId] = useState("");
  const [receiptId, setReceiptId] = useState("");
  const [receiptReason, setReceiptReason] = useState("");
  const [receiptError, setReceiptError] = useState("");
  const [releaseError, setReleaseError] = useState("");
  const tradeSection = useRef<HTMLElement>(null);
  const hasTradeReviews = Boolean(state.data?.trade_reviews?.length);
  useEffect(() => {
    if (hasTradeReviews && new URLSearchParams(window.location.search).get("view") === "trade") {
      tradeSection.current?.scrollIntoView({ block: "start" });
    }
  }, [hasTradeReviews]);
  const { data, setData, retry } = state;
  if (!data) return state.error ? <p role="alert">{state.error}</p> : null;
  const canWrite = !readOnly && Boolean(session?.capabilities.includes("deal_write"));
  const reviewedDocuments = documents.filter(document => document.review_state === "accepted");
  const selectedReceipt = reviewedDocuments.find(document => document.id === receiptId);
  const needsConfirmation = data.phase === "ongoing" && !data.record.order?.confirmation_document_id;
  const selectedConfirmation = reviewedDocuments.find(document => document.id === confirmationId);
  const canComplete = Boolean(selectedReceipt && receiptReason.trim()
    && (!needsConfirmation || (selectedConfirmation && confirmationId !== receiptId)));

  async function complete(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || !canWrite || busy || !selectedReceipt || !canComplete) return;
    setBusy(true);
    setReceiptError("");
    try {
      const result = await productApi.completeDelivery(dealId, {
        base_revision: data.revision, document_id: selectedReceipt.id, reason: receiptReason.trim(),
        ...(needsConfirmation ? { confirmation_document_id: confirmationId } : {}),
      });
      setData(result);
      invalidateApiRead("getSchedule");
      invalidateApiRead("getDeal", dealId);
      invalidateApiRead("getActivity", dealId);
      invalidateApiRead("listDeals");
      onTransition(result.phase);
    } catch (reason) {
      setReceiptError(errorText(reason));
      if (reason instanceof ApiError && reason.code === "stale_revision") retry();
    } finally {
      setBusy(false);
    }
  }

  async function configureReleases(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || !canWrite || busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setReleaseError("");
    try {
      const result = await productApi.configureDeliveryReleases(dealId, {
        base_revision: data.revision,
        confirmation_document_id: String(form.get("confirmation") || "") || undefined,
        replace_draft: form.has("replace-draft"),
      });
      setData(result);
      invalidateApiRead("getSchedule");
      onTransition(result.phase);
    } catch (failure) {
      setReleaseError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function advance(decision: Schemas["QuoteDecision"]["decision"]) {
    if (!data || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await productApi.decideDelivery(dealId, {
        base_revision: data.revision,
        decision,
        reason: decision === "reject_deal" ? rejectionReason.trim() :
          decision === "confirm_buyer" ? buyerReply.trim() || undefined : undefined,
        accepted_on: decision === "confirm_buyer" && buyerAcceptedOn ? buyerAcceptedOn : undefined,
        confirmation_document_id: decision === "confirm_buyer" ? selectedConfirmation?.id : undefined,
      });
      setData(result);
      onTransition(result.phase);
    } catch (reason) {
      setError(errorText(reason));
      retry();
    } finally {
      setBusy(false);
    }
  }

  async function acceptRisk(findingId: string, reason: string) {
    if (!data || busy || !reason.trim()) return;
    setBusy(true);
    setError("");
    try {
      const updated = await productApi.acceptDeliveryRisk(dealId, {
        base_revision: data.revision, finding_id: findingId, reason: reason.trim(),
      });
      setData(updated);
      onTransition(updated.phase);
    } catch (reason) {
      setError(errorText(reason));
      retry();
    } finally {
      setBusy(false);
    }
  }

  async function approveScreening(check: Schemas["ScreeningApproval"]["check"]) {
    if (!data || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await productApi.approveScreening(dealId, { base_revision: data.revision, check });
      setData(result);
      onTransition(result.phase);
    } catch (reason) {
      setError(errorText(reason));
      retry();
    } finally {
      setBusy(false);
    }
  }

  if (data.phase === "completed" && data.record.completion) {
    const receipt = data.record.completion;
    return <section ref={tradeSection} className={`${styles.workspace} ${styles.quoteWorkflow} glass-panel my-5 rounded-2xl p-4 sm:p-5`} aria-label="交付记录">
      <header className={styles.quoteHeader}>
        <h2 className="text-base font-semibold text-white">交付记录</h2>
        <StatusPill tone="good">已交付</StatusPill>
      </header>
      <p className={styles.stageText}>{shortDate(receipt.at)}（北京时间） · {receipt.text}</p>
      <a href={`/api/v1/deals/${dealId}/documents/${receipt.document_id}/file`} className="text-sm text-sky-300 hover:underline">下载签收单</a>
    </section>;
  }

  const rejectionText = displayBusinessText(data.record.rejected?.text);
  const orderText = displayBusinessText(data.record.order?.text);
  const tradeReviews = data.trade_reviews ?? [];
  const historicalPackets = data.record.quote_history ?? [];
  const ongoing = data.phase === "ongoing";
  const readinessLabel = data.phase === "rejected" ? "已拒绝" : data.screening_hold ? "暂停报价" :
    ongoing ? data.exceptions?.length ? "需重新核对" : "履约中" :
    data.phase === "awaiting_buyer" ? "待买方确认" : data.blockers.length ? "待核验" : "文件已齐 · 待审批";
  const approvalVisible = Boolean(data.packet || data.phase === "review" || data.screening_hold);

  return <section ref={tradeSection} className={`${styles.workspace} ${styles.quoteWorkflow} glass-panel my-5 scroll-mt-24 rounded-2xl p-4 sm:p-5`} aria-label="报价与交付">
    <header className={styles.quoteHeader}>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-base font-semibold text-white">{ongoing ? "报价记录" : "报价与交付"}</h2>
        <StatusPill tone={data.blockers.length || data.exceptions?.length || data.phase === "rejected" ? "warn" : "good"}>
          {readinessLabel}
        </StatusPill>
      </div>
    </header>

    {ongoing ? <>
      <div className={styles.quoteSummary}>

        {orderText ? <p className={styles.stageText}>{orderText}</p> : null}
        {data.qa_owner && !data.record.inputs ? <p className={styles.stageText}>验收交接 · {data.qa_owner} 请确认可用时段，再填写交付条件。</p> : null}
        {data.exceptions?.length ? <ul className="list-disc space-y-1 pl-5 text-sm text-amber-200/90">
          {data.exceptions.map(item => <li key={item}>{item}</li>)}
        </ul> : null}
      </div>
      {source === "backend" && canWrite && reviewedDocuments.length > 0 && !data.record.releases?.length ? <details className={styles.quoteHistory}>
        <summary className={styles.quoteHistorySummary}>设置分批交付</summary>
        <form className={`${styles.quoteHistoryBody} grid gap-3`} onSubmit={configureReleases}>
          {needsConfirmation ? <label>已审核的买方确认单
            <select className={fieldClass()} name="confirmation" required>
              <option value="">选择买方确认 PDF</option>
              {reviewedDocuments.map(document => <option key={document.id} value={document.id}>{document.title}</option>)}
            </select>
          </label> : null}
          {data.record.inputs ? <label className="flex items-center gap-2">
            <input type="checkbox" name="replace-draft" required />按批次重新填写现有交付条件
          </label> : null}
          <div><Button type="submit" disabled={busy}>按确认单设置批次</Button></div>
          {releaseError ? <p className="text-sm text-rose-200" role="alert">{releaseError}</p> : null}
        </form>
      </details> : null}
      {canWrite ? <form onSubmit={complete} className={`${styles.quoteStage} grid gap-3`}>
        <div className={styles.stageHeader}>
          <h3 className={styles.stageTitle}>交付签收</h3>
          <Button type="button" tone="quiet" onClick={onReceiptEvidence}>查看与复核签收资料</Button>
        </div>
        <p className={styles.stageText}>提交包含买方、订单号、各型号的全部实收数量、签收人及日期的签收单。分批交付请使用汇总签收单。</p>
        {needsConfirmation ? <label>已审核的买方确认单
          <select className={fieldClass()} value={confirmationId} onChange={event => setConfirmationId(event.target.value)} required>
            <option value="">选择买方确认 PDF</option>
            {reviewedDocuments.filter(document => document.id !== receiptId).map(document =>
              <option key={document.id} value={document.id}>{document.title}</option>)}
          </select>
        </label> : null}
        <label>签收文件（已审核 PDF）
          <select className={fieldClass()} value={receiptId} onChange={event => setReceiptId(event.target.value)} required>
            <option value="">选择签收 PDF</option>
            {reviewedDocuments.filter(document => document.id !== (data.record.order?.confirmation_document_id ?? confirmationId))
              .map(document => <option key={document.id} value={document.id}>{document.title}</option>)}
          </select>
        </label>
        {selectedReceipt ? <a className="text-sm text-sky-300 hover:underline"
          href={`/api/v1/deals/${dealId}/documents/${selectedReceipt.id}/file`}>打开签收单</a> : null}
        <label>交付确认依据
          <textarea className={fieldClass()} value={receiptReason} onChange={event => setReceiptReason(event.target.value)}
            rows={2} maxLength={500} placeholder="核对订单号、已签收数量和剩余交付" required />
        </label>
        <div><Button type="submit" disabled={busy || !canComplete}>确认交付完成</Button></div>
        {receiptError ? <p className="text-sm text-rose-200" role="alert">{receiptError}</p> : null}
      </form> : null}
      {(data.packet || historicalPackets.length) ? <details className={styles.quoteHistory}>
        <summary className={styles.quoteHistorySummary}>
          <span>查看报价核对记录</span>
          {historicalPackets.length > 0 ? <span className={styles.quoteHistoryCount}>{historicalPackets.length + (data.packet ? 1 : 0)} 份记录</span> : null}
        </summary>
        <div className={styles.quoteHistoryBody}>
          {data.packet ? <QuotePacket packet={data.packet} historical onEvidence={onEvidence} /> : null}
          {historicalPackets.map(packet => <QuotePacket key={packet.revision} packet={packet} historical onEvidence={onEvidence} />)}
        </div>
      </details> : null}
    </> : <>
      {data.phase !== "awaiting_buyer" || data.blockers.length > 0 || data.screening_hold || data.exceptions?.length ? <section className={styles.quoteStage} aria-labelledby="delivery-readiness-heading">
        <div className={styles.stageHeader}>
          <div>
            <h3 id="delivery-readiness-heading" className={styles.stageTitle}>报价条件</h3>
          </div>
          <StatusPill tone={data.blockers.length || data.screening_hold ? "warn" : "good"}>
            {data.blockers.length ? `${data.blockers.length} 项待核验` : data.screening_hold ? "风险待处理" : data.phase === "awaiting_buyer" ? "报价核验已通过" : "可以进入报价审批"}
          </StatusPill>
        </div>
        {data.blockers.length ? <ul className="list-disc space-y-1 pl-5 text-sm text-amber-200/90">
          {data.blockers.map(item => <li key={item}>{item}</li>)}
        </ul> : <p className={styles.stageText}>{data.phase === "awaiting_buyer" ? "报价已批准，等待买方确认。" : "当前要求已具备可供审批的依据。"}</p>}
        {data.exceptions?.length ? <ul className="list-disc space-y-1 pl-5 text-sm text-amber-200/90">
          {data.exceptions.map(item => <li key={item}>{item}</li>)}
        </ul> : null}
      </section> : null}

      {tradeReviews.length ? <section className={styles.quoteStage} aria-labelledby="delivery-documents-heading">
        <div className={styles.stageHeader}>
          <div>
            <h3 id="delivery-documents-heading" className={styles.stageTitle}>买方与贸易资料核对</h3>
          </div>
        </div>
        <div className={styles.tradeReviewList}>
          {tradeReviews.map(item => <TradeEvidenceForm key={item.key} item={item} dealId={dealId} revision={data.revision}
            canUpload={Boolean(canWrite)}
            canReview={Boolean(canWrite && (session?.role === "owner" || session?.user.id === data.trade_reviewer_id))}
            onEvidence={onEvidence} onChange={result => { setData(result); onTransition(result.phase); }} />)}
        </div>
      </section> : null}

      {approvalVisible ? <section className={styles.quoteStage} aria-labelledby="delivery-approval-heading">
        <div className={styles.stageHeader}>
          <div>
            <h3 id="delivery-approval-heading" className={styles.stageTitle}>报价审批</h3>
          </div>
        </div>
        {data.packet ? <QuotePacket packet={data.packet} onEvidence={onEvidence} /> : <p className={styles.stageText}>报价核对记录正在准备。</p>}
        {canWrite && data.phase === "review" ? <div className={styles.stageActions}>
          <Button disabled={busy || data.blockers.length > 0} onClick={() => void advance("approve_quote")}>批准报价</Button>
          {data.screening_hold && !rejecting ? <Button tone="quiet" disabled={busy} onClick={() => setRejecting(true)}>拒绝商机</Button> : null}
        </div> : null}
        {rejecting && canWrite && data.phase !== "rejected" ? <form className="space-y-3" onSubmit={event => { event.preventDefault(); void advance("reject_deal"); }}>
          <label className="block space-y-1 text-sm">
            <span>拒绝原因</span>
            <textarea className={fieldClass()} rows={2} required maxLength={500}
              value={rejectionReason} onChange={event => setRejectionReason(event.target.value)} />
          </label>
          <div className={styles.stageActions}>
            <Button type="submit" disabled={busy || !rejectionReason.trim()}>确认拒绝</Button>
            <Button tone="quiet" type="button" disabled={busy} onClick={() => setRejecting(false)}>取消</Button>
          </div>
        </form> : null}
      </section> : null}

      {data.phase === "awaiting_buyer" ? <section className={styles.quoteStage} aria-labelledby="delivery-confirmation-heading">
        <div className={styles.stageHeader}>
          <div>
            <h3 id="delivery-confirmation-heading" className={styles.stageTitle}>等待买方确认</h3>
          </div>
        </div>
        {canWrite ? <div className="space-y-3"><label className="block text-sm">
          买方回复或沟通记录（选填）
          <input className={fieldClass()} maxLength={500} value={buyerReply}
            onChange={event => setBuyerReply(event.target.value)} />
        </label><label className="block text-sm">
          买方接受日期（选填）
          <input type="date" className={fieldClass()} value={buyerAcceptedOn}
            onChange={event => setBuyerAcceptedOn(event.target.value)} />
        </label>{reviewedDocuments.length ? <label className="block text-sm">
          已审核的买方确认单（分批交付时请关联）
          <select className={fieldClass()} value={confirmationId} onChange={event => setConfirmationId(event.target.value)}>
            <option value="">选择买方确认 PDF</option>
            {reviewedDocuments.map(document => <option key={document.id} value={document.id}>{document.title}</option>)}
          </select>
        </label> : null}</div> : <p className={styles.stageText}>等待有权限的成员记录买方回复。</p>}
        {canWrite ? <div className={styles.stageActions}>
          <Button disabled={busy || data.blockers.length > 0} onClick={() => void advance("confirm_buyer")}>确认买方已接受</Button>
          {data.screening_hold && !rejecting ? <Button tone="quiet" disabled={busy} onClick={() => setRejecting(true)}>拒绝商机</Button> : null}
        </div> : null}
        {rejecting && canWrite ? <form className="space-y-3" onSubmit={event => { event.preventDefault(); void advance("reject_deal"); }}>
          <label className="block space-y-1 text-sm"><span>拒绝原因</span><textarea className={fieldClass()} rows={2} required maxLength={500}
            value={rejectionReason} onChange={event => setRejectionReason(event.target.value)} /></label>
          <div className={styles.stageActions}><Button type="submit" disabled={busy || !rejectionReason.trim()}>确认拒绝</Button>
            <Button tone="quiet" type="button" disabled={busy} onClick={() => setRejecting(false)}>取消</Button></div>
        </form> : null}
      </section> : null}
    </>}

    {Object.keys(data.screening_tasks ?? {}).length || Object.keys(data.screening_reviewed ?? {}).length ? <section className={styles.quoteStage}>
      <h3 className={styles.stageTitle}>OpenSanctions 筛查决定</h3>
      {Object.entries(data.screening_tasks ?? {}).map(([label, check]) => {
        const item = data.packet?.items.find(row => row.label === label);
        return <div key={label} className="space-y-2">
          <strong>{label}</strong>
          <p className={styles.stageText}>{displayBusinessText(item?.explanation) || "暂无已保存的筛查结果。"}</p>
          {item?.evidence_ids.map((id, index) => <Button key={id} type="button" tone="quiet" onClick={() => onEvidence(id)}>来源 {index + 1}</Button>)}
          {canWrite && session?.role === "owner" && <Button type="button" tone="quiet" disabled={busy} onClick={() => void approveScreening(check)}>批准继续</Button>}
        </div>;
      })}
      {Object.entries(data.screening_reviewed ?? {}).map(([label, review]) => <div key={label}>
        <strong>已批准继续 · {label}</strong>
        <p className={styles.stageText}>{displayBusinessText(review.explanation)}</p>
      </div>)}
    </section> : null}
    {rejectionText ? <p className={styles.businessReceipt}>{rejectionText}</p> : null}
    {canWrite && session?.role === "owner" && data.packet?.items.map(item =>
      item.finding_id && data.waivable_risks?.[item.finding_id] ? <details key={item.finding_id} className={styles.riskDetails}>
        <summary>记录复核决定 · {item.label}</summary>
        <p className={styles.stageText}>{displayBusinessText(item.explanation)}</p>
        {item.news_search && <RiskNewsSummary search={item.news_search} onEvidence={onEvidence} />}
        <form className="mt-2 grid gap-2" onSubmit={event => {
          event.preventDefault();
          void acceptRisk(item.finding_id!, String(new FormData(event.currentTarget).get("reason") ?? ""));
        }}>
          <label>说明批准继续的原因
            <textarea name="reason" className={fieldClass()} maxLength={500} rows={2} required />
          </label>
          <div><Button type="submit" tone="quiet" disabled={busy}>批准继续</Button></div>
        </form>
      </details> : null
    )}
    {error ? <p className="text-sm text-rose-200" role="alert">{error}</p> : null}
  </section>;
}

export function EvidenceRejection({ busy, onReject }: { busy: boolean; onReject: (reason: string) => void }) {
  return <details className="mt-2">
    <summary className="cursor-pointer text-slate-300">复核未通过</summary>
    <form className="mt-2 grid gap-2" onSubmit={event => {
      event.preventDefault();
      const reason = String(new FormData(event.currentTarget).get("reason") ?? "").trim();
      if (reason) onReject(reason);
    }}>
      <label className="grid gap-1">未通过原因
        <textarea className={fieldClass()} name="reason" rows={2} maxLength={500} required disabled={busy} />
      </label>
      <div><Button type="submit" tone="quiet" disabled={busy}>确认复核未通过</Button></div>
    </form>
  </details>;
}

export function ShipmentTradeReview({ dealId, check, documentId, filename, busy, onApprove, onReject }: {
  dealId: string;
  check: "market_import" | "market_export";
  documentId: string;
  filename?: string | null;
  busy: boolean;
  onApprove?: () => void;
  onReject?: (reason: string) => void;
}) {
  const [preview, setPreview] = useState<Schemas["ShipmentTradePreview"] | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void productApi.getShipmentTradePreview(dealId, check, documentId).then(result => {
      if (current) setPreview(result);
    }).catch(() => {
      if (current) setPreview(null);
    });
    return () => { current = false; };
  }, [dealId, check, documentId, attempt]);
  if (preview === undefined) return <p role="status">正在读取贸易资料…</p>;

  const fileUrl = `/api/v1/deals/${dealId}/documents/${documentId}/file`;
  const pages = preview?.page_indexes.length ? preview.page_indexes : [null];
  return <div className="mt-2 space-y-1 text-sm">
    {preview?.commodity_code && <p>商品编码：{preview.commodity_code}</p>}
    {preview?.responsible_party && <p>{check === "market_export" ? "出口方" : "进口申报方"}：{preview.responsible_party}</p>}
    {preview?.shipment && <p>本批货物：{preview.shipment}</p>}
    {preview?.review_basis && <p>文件中的复核依据：{preview.review_basis}</p>}
    {preview?.valid_until && <p>资料有效期：{preview.valid_until.slice(0, 10)}</p>}
    <div className="flex flex-wrap gap-x-3">
      {pages.map(index => <a key={index ?? "document"}
        className="text-sky-200 underline underline-offset-2" href={index === null ? fileUrl : `${fileUrl}#page=${index + 1}`}
        target="_blank" rel="noreferrer">
        {index === null ? filename || "查看贸易资料" : `贸易资料 · 第 ${index + 1} 页`}
      </a>)}
    </div>
    {preview?.warning && <p role="status">{preview.warning}</p>}
    {preview === null && <div className="flex flex-wrap items-center gap-2">
      <p role="status">暂时无法读取贸易资料。</p>
      <Button type="button" tone="quiet" disabled={busy} onClick={() => {
        setPreview(undefined);
        setAttempt(value => value + 1);
      }}>重试</Button>
    </div>}
    {preview?.can_accept && onApprove && <div className="pt-1">
      <Button type="button" tone="quiet" disabled={busy} onClick={onApprove}>复核通过</Button>
    </div>}
    {onReject && <EvidenceRejection busy={busy} onReject={onReject} />}
  </div>;
}

export function TradeEvidenceForm({ item, dealId, revision, canUpload, canReview, onEvidence, onChange, inline = false }: {
  item: Schemas["TradeReviewItem"];
  dealId: string;
  revision: number;
  canUpload: boolean;
  canReview: boolean;
  onEvidence: (id: string) => void;
  onChange: (result: Case) => void;
  inline?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const [reason, setReason] = useState("");
  const [expires, setExpires] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const buyerIdentity = item.key === "counterparty_identity";
  const label = buyerIdentity ? "买方身份资料" : item.key === "market_export" ? "出口贸易资料" : "进口贸易资料";
  const documentId = item.document_id;
  const statusLabel = item.status === "met" ? "已核对" : item.status === "not_met" ? "未通过，需重新提交" :
    documentId ? item.filename || "已提交文件，待复核" : "尚未提交文件";

  async function run(action: () => Promise<Case>) {
    setError("");
    setBusy(true);
    try {
      onChange(await action());
      setReason("");
      setCode("");
      setExpires("");
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  function decide(decision: "accept" | "reject") {
    if (!documentId || busy || !reason.trim()) return;
    void run(() => productApi.decideTradeEvidence(dealId, item.key, {
      base_revision: revision, document_id: documentId, decision, reason: reason.trim(),
      registration_number: decision === "accept" ? code.trim() : undefined,
      valid_until: decision === "accept" && expires ? `${expires}T23:59:59+08:00` : undefined,
    }));
  }

  return <details open={inline || undefined} className={`${styles.tradeReviewRow} rounded-xl border border-white/15 p-3 text-sm`}>
    <summary className="cursor-pointer font-medium">{label} · {item.status === "met" ? "已核对" :
      item.status === "not_met" ? "未通过" : documentId ? "待复核" : "待补充"}</summary>
    <div className={styles.evidenceUploadRow}>
      {canUpload ? <Button type="button" tone="quiet" disabled={busy} onClick={() => fileInput.current?.click()}>
        {documentId ? "替换 PDF" : "上传 PDF"}
      </Button> : null}
      <span className={styles.evidenceStatus}>{statusLabel}</span>
      <input ref={fileInput} className={styles.fileInput} type="file" accept=".pdf,application/pdf" disabled={busy || !canUpload}
        aria-label={`上传${label} PDF`}
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void run(() => productApi.submitTradeEvidence(dealId, item.key, revision, file));
        }} />
    </div>
    {documentId && item.key !== "counterparty_identity" && <ShipmentTradeReview key={documentId} dealId={dealId} check={item.key}
      documentId={documentId} filename={item.filename} busy={busy} onApprove={canReview ? () => {
        void run(() => productApi.decideTradeEvidence(dealId, item.key, {
          base_revision: revision, document_id: documentId, decision: "accept",
        }));
      } : undefined} onReject={canReview ? reason => {
        void run(() => productApi.decideTradeEvidence(dealId, item.key, {
          base_revision: revision, document_id: documentId, decision: "reject", reason,
        }));
      } : undefined} />}
    {documentId && buyerIdentity ? <button type="button" className={styles.documentButton}
      onClick={() => onEvidence(documentId)}>{item.filename || "查看已提交资料"}</button> : null}
    {documentId && buyerIdentity && canReview ? <form className="mt-2 grid gap-2"
      onSubmit={event => { event.preventDefault(); decide("accept"); }}>
      <label>资料中的登记编号或 LEI
        <input className={fieldClass()} maxLength={80} value={code} onChange={event => setCode(event.target.value)} />
      </label>
      <label>核对依据与结论
        <textarea className={fieldClass()} rows={2} maxLength={500} value={reason}
          placeholder="记录登记机关、法定名称、登记地及核对依据"
          onChange={event => setReason(event.target.value)} />
      </label>
      <label>有效期（选填，北京时间）
        <input className={fieldClass()} type="date" value={expires} onChange={event => setExpires(event.target.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || !reason.trim() || !code.trim()}>复核通过</Button>
        <Button type="button" tone="quiet" disabled={busy || !reason.trim()} onClick={() => decide("reject")}>复核未通过</Button>
      </div>
    </form> : null}
    {busy ? <p role="status">正在提交…</p> : null}
    {error ? <p role="alert" className="mt-2 text-rose-200">{error}</p> : null}
  </details>;
}

function quoteItemStatus(status: string) {
  if (status === "met") return { label: "已满足", tone: "good" as const, icon: "check" };
  if (status === "not_applicable") return { label: "不适用", tone: "muted" as const, icon: "file" };
  if (status === "not_met") return { label: "未满足", tone: "bad" as const, icon: "warning" };
  return { label: "待核验", tone: "warn" as const, icon: "clock" };
}

function QuotePacket({ packet, historical = false, onEvidence }: {
  packet: Schemas["QuotePacket"]; historical?: boolean; onEvidence: (id: string) => void;
}) {
  const [copied, setCopied] = useState("");
  async function copy(text: string, language: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(`已复制${language}草稿。`);
    } catch {
      setCopied("无法自动复制，请选中草稿复制。");
    }
  }
  return <details className={`${styles.quotePacket} rounded-xl border border-white/15 p-3`}>
    <summary className="cursor-pointer font-medium">{historical ? "已批准的核对记录" : "报价前核对"}{packet.revision > 1 ? ` · 第 ${packet.revision} 版` : ""}</summary>
    <ul className={styles.quoteItems}>
      {packet.items.map((item, index) => {
        const status = item.checklist_status ? checklistBadges[item.checklist_status] : quoteItemStatus(item.status);
        const explanation = displayBusinessText(item.explanation);
        const exception = displayBusinessText(item.exception);
        const hasDetails = Boolean(explanation || exception || item.evidence_ids.length);
        return <li key={index} className={styles.quoteItem}>
          <div className={styles.quoteItemHeader}>
            <span className={styles.quoteItemIcon} aria-hidden="true"><Icon name={status.icon} size={15} /></span>
            <span className={styles.quoteItemLabel}>{item.label}</span>
            <StatusPill tone={status.tone}>{status.label}</StatusPill>
          </div>
          {item.assignee_name ? <p className={styles.quoteItemAssignee}>负责人 · {item.assignee_name}</p> : null}
          {hasDetails ? <details className={styles.quoteItemDetails}>
            <summary>查看核对说明{item.evidence_ids.length ? ` · ${item.evidence_ids.length} 个来源` : ""}</summary>
            {explanation ? <p>{explanation}</p> : null}
            {exception ? <p className={styles.quoteItemException}>已接受的风险 · {exception}</p> : null}
            {item.evidence_ids.length ? <div className={styles.quoteItemSources}>
              {item.evidence_ids.map((id, evidenceIndex) => <button type="button" key={id} onClick={() => onEvidence(id)}>
                来源 {evidenceIndex + 1}
              </button>)}
            </div> : null}
          </details> : null}
        </li>;
      })}
    </ul>
    {[["中文", packet.questions_zh], ["英文", packet.questions_en], ["德文", packet.questions_de]].map(([language, text]) => text ?
      <details key={language} className={styles.questionDraft}>
        <summary>{language}沟通草稿</summary>
        <div className="mt-2 whitespace-pre-wrap rounded-lg bg-white/5 p-3 text-sm">
          <p>{displayBusinessText(text)}</p>
          {displayBusinessText(text) ? <Button type="button" tone="quiet" onClick={() => void copy(displayBusinessText(text)!, language || "")}>复制{language}草稿</Button> : null}
        </div>
      </details> : null)}
    {copied ? <p role="status" className="mt-2 text-sm">{copied}</p> : null}
  </details>;
}

function TimelineEntry({ children, completed = false, current = false }: {
  children: ReactNode; completed?: boolean; current?: boolean;
}) {
  return <li className={`${styles.timelineEntry} ${current ? styles.currentEntry : ""}`}>
    <span aria-hidden="true" className={`${styles.timelineMarker} ${completed ? styles.completedMarker : ""}`} />
    {children}
  </li>;
}

function durationLabel(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return [hours ? `${hours} 小时` : "", remainder ? `${remainder} 分钟` : ""].filter(Boolean).join(" ");
}

function buyerTime(value: string, zone?: string | null) {
  if (!zone) return null;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: zone, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
    timeZoneName: "short", hourCycle: "h23",
  }).format(new Date(value));
}

function latenessLabel(seconds: number) {
  return `预计晚到 ${durationLabel(Math.ceil(seconds / 60))}`;
}

function ZhihuRecoverySources({ leads }: { leads?: Schemas["RecoveryLead"][] }) {
  if (!leads?.length) return null;
  return <details className="text-sm">
    <summary className="cursor-pointer font-semibold text-teal-100">知乎调研建议</summary>
    <ul className="mt-2 space-y-2">{leads.map(lead => <li key={lead.action}>
      <p>{lead.action}</p>
      <a href={lead.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 text-teal-200 underline">
        {new URL(lead.url).hostname.endsWith(".zhihu.com") && <Image src="/artwork/sources/zhihu.png"
          width={16} height={16} alt="知乎" unoptimized />}
        {lead.title}
      </a>
    </li>)}</ul>
  </details>;
}

export function DeliveryTimeline({ order, error, refresh, onShowCalendar, onInspectionReport, readOnly = false }: {
  order?: Order;
  error: string;
  refresh: () => Promise<void>;
  onShowCalendar?: () => void;
  onInspectionReport?: () => void;
  readOnly?: boolean;
}) {
  const { session } = useSession();
  const [editing, setEditing] = useState<boolean | null>(null);
  if (!order) return <div className="p-6">{error ? <ErrorState message={error} /> : <LoadingBlock lines={4} />}</div>;
  const { assignment, record } = order;
  const awaitingReplacement = assignment?.mode === "remote_pending" || assignment?.mode === "remote_declined";
  const currentSlot = assignment?.slot ?? order.infeasible_slot;
  const currentHeld = awaitingReplacement || Boolean(order.infeasible_slot);
  const currentLabel = currentHeld ? "原时段暂留" : assignment?.mode === "remote" ? "视频验收" : assignment ? "工厂验收" : "待安排";
  const currentStatus = awaitingReplacement ? "待重新确认" : order.infeasible_slot ? "待改期" : assignment ? "已确认" : "待安排";
  const canWrite = !readOnly && Boolean(session?.capabilities.includes("deal_write"));
  const canReportInspection = canWrite && assignment?.mode === "onsite" && !record.disruption && !record.completion && !order.release_number;
  const editPlan = canWrite && (editing ?? !record.inputs);
  const nextAction = !record.inputs ? canWrite ? "填写验收、到货期限与运输时间" : "等待负责人填写交付条件" :
    awaitingReplacement ? "确认新的验收方案" : order.infeasible_slot ? "在共享验收排程中选择符合条件的时段" :
    !assignment ? "在共享验收排程中确认验收时段" : assignment.lateness_seconds ? "核对预计晚到，并确认是否改期" :
    "按当前验收时段准备发运";
  const changes = record.reschedules ?? [];
  const activity = changes.map(change => ({
    at: change.receipt.at,
    body: <div className={styles.historyChange}>
      <div className={styles.historyChangeHeader}>
        <time dateTime={change.receipt.at} className={styles.historyTime}>{shortDate(change.receipt.at)}</time>
        <span className={styles.historyChangeType}>验收改期</span>
        <StatusPill tone="good">已确认</StatusPill>
      </div>
      <div className={styles.historyRoute} aria-label="原时段与新时段">
        <span><span className={styles.historyRouteLabel}>原</span><del>{shortDate(change.previous.start)}</del></span>
        <span aria-hidden="true" className={styles.historyArrow}>→</span>
        <span><span className={styles.historyRouteLabel}>新</span><time dateTime={change.confirmed.start}>{shortDate(change.confirmed.start)}</time></span>
      </div>
      {displayBusinessText(change.disruption?.reported.text) ? <p className={styles.historyNote}>改期原因 · {displayBusinessText(change.disruption?.reported.text)}</p> : null}
      {displayBusinessText(change.receipt.text) ? <p className={styles.historyNote}>{change.receipt.message_id ? "飞书" : "网页"}确认 · {displayBusinessText(change.receipt.text)}</p> : null}
      <ZhihuRecoverySources leads={change.disruption?.leads} />
    </div>,
  }));
  const disruption = record.disruption;
  for (const restoration of record.onsite_restorations ?? []) activity.push({
    at: restoration.receipt.at,
    body: <div className={styles.historyChange}>
      <div className={styles.historyChangeHeader}>
        <time dateTime={restoration.receipt.at} className={styles.historyTime}>{shortDate(restoration.receipt.at)}</time>
        <span className={styles.historyChangeType}>现场验收已恢复</span>
      </div>
      {displayBusinessText(`按原时段 ${shortDate(restoration.disruption.slot.start)} 现场验收。`) ?
        <p className={styles.historyNote}>{displayBusinessText(`按原时段 ${shortDate(restoration.disruption.slot.start)} 现场验收。`)}</p> : null}
      {restoration.receipt.message_id && restoration.receipt.text ? <details className={styles.historySource}>
        <summary>飞书原文</summary>
        <p>{restoration.receipt.text}</p>
      </details> : null}
    </div>,
  });
  if (disruption) activity.push({
    at: disruption.reported.at,
    body: <div className={styles.historyChange}>
      <div className={styles.historyChangeHeader}>
        <time dateTime={disruption.reported.at} className={styles.historyTime}>{shortDate(disruption.reported.at)}</time>
        <span className={styles.historyChangeType}>买方验收员无法到场</span>
      </div>
      {disruption.reported.text ? <details className="text-xs text-slate-300">
        <summary className="cursor-pointer text-teal-200">飞书原文</summary>
        <p className="mt-1">{disruption.reported.text}</p>
      </details> : null}
    </div>,
  });
  activity.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return <section className={styles.workspace} aria-labelledby="delivery-timeline-heading">
    <header className={styles.timelineHeader}>
      <div className={styles.timelineHeading}>
        <div className="flex flex-wrap items-center gap-3">
          <Icon name="activity" size={21} />
          <h2 id="delivery-timeline-heading" className="text-xl font-semibold text-white">交付时间线</h2>
          {!record.inputs ? <StatusPill tone="warn">待填写交付条件</StatusPill> : null}
          {!awaitingReplacement && assignment?.lateness_seconds ? <StatusPill tone="warn">{latenessLabel(assignment.lateness_seconds)}</StatusPill> : null}
          {order.infeasible_slot ? <StatusPill tone="warn">原时段已不满足交付条件</StatusPill> : null}
        </div>
      </div>
    </header>
    <div className={styles.timelineBody}>
      <ol className={styles.timeline}>
        {record.inputs ? <>
          <TimelineEntry completed current>
            <div className={styles.currentBlock}>
              <div className={styles.currentHeader}>
                <span className={styles.currentLabel}>验收安排</span>
                <StatusPill tone={currentStatus === "已确认" ? "good" : "warn"}>{currentStatus}</StatusPill>
              </div>
              <p className={styles.currentValue}>{currentLabel} · {shortDate(currentSlot?.start)}</p>
              {currentHeld ? <p className={styles.currentMeta}>到货期限 · {shortDate(record.inputs.due_at)}</p> : null}
              {!currentHeld && assignment ? <div className={styles.currentMeta}>
                <span>截货 {shortDate(assignment.freight.cutoff)}</span>
                <span>计划发运 {shortDate(assignment.freight.departure)}</span>
                {record.inputs.buyer_timezone ? <span>买方当地时间 {buyerTime(assignment.slot.start, record.inputs.buyer_timezone)}</span> : null}
              </div> : null}
              <div className={styles.nextAction}><span>下一步</span><strong>{nextAction}</strong></div>
            </div>
          </TimelineEntry>
          {!awaitingReplacement ? <TimelineEntry>
            <div className={styles.timelineLine}><span className={styles.timelineLabel}>预计到货</span><span className={styles.timelineValue}>{shortDate(assignment?.freight.arrival)}</span></div>
            <p className={styles.timelineMeta}>买方期限 · {shortDate(record.inputs.due_at)}</p>
          </TimelineEntry> : null}
        </> : null}
        {!record.inputs ? <TimelineEntry current>
          <div className={styles.currentBlock}>
            <p className={styles.currentValue}>尚未安排验收</p>
            <div className={styles.nextAction}><span>下一步</span><strong>{nextAction}</strong></div>
          </div>
        </TimelineEntry> : null}
        <TimelineEntry completed><div className={styles.timelineLine}><span className={styles.timelineLabel}>订单</span><span className={styles.timelineValue}>{shortDate(record.order?.at)} · 已确认</span></div></TimelineEntry>
        {activity.length ? <TimelineEntry>
          <details className={styles.historyDetails}>
            <summary className={styles.historySummary}>
              <span>历史变更</span><span className={styles.historyCount}>{activity.length} 条记录</span>
            </summary>
            <div className={styles.historyList}>
              {[...activity].reverse().map((item, index) => <div key={`${item.at}-${index}`} className={styles.historyItem}>{item.body}</div>)}
            </div>
          </details>
        </TimelineEntry> : null}
      </ol>
      {record.inputs && !assignment && <InfeasibleInputs inputs={record.inputs} />}
      {!record.inputs ? <p className="mb-3 text-sm text-slate-300">填写验收、到货期限和运输时间后，即可计算本单排程。</p> : null}
      {editPlan ? <PlanEditor order={order} close={() => setEditing(false)} refresh={refresh} /> : null}
      <div className={styles.timelineActions}>
        {canWrite && !editPlan ? <Button tone="quiet" onClick={() => setEditing(true)}>
          {record.inputs ? "编辑交付条件" : "填写交付条件"}
        </Button> : null}
        {record.inputs ? <Button type="button" tone="quiet" className={styles.calendarButton} disabled={!onShowCalendar}
          onClick={() => onShowCalendar?.()}>{awaitingReplacement ? "比较验收方案" : "查看共享验收排程"}</Button> : null}
      </div>
      {canReportInspection ? <Link prefetch={false} className="mt-3 inline-block text-sm text-sky-300 underline underline-offset-4"
        href={`/?deal=${order.deal_id}&inspection_report=1`} onClick={onInspectionReport}>报告验收员无法到场</Link> : null}
      {record.inputs && !assignment ? <p className="mt-3 text-sm text-slate-300">
        {order.infeasible_slot ? <>原时段 {shortDate(order.infeasible_slot.start)} 暂留。请在下方确认一个符合新条件的时段。</>
          : <>暂无匹配时段。请核对验收工作时间和交付条件。</>}
      </p> : null}
    </div>
  </section>;
}

const benchDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
});
const benchTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const dayName = new Intl.DateTimeFormat("zh-CN", { timeZone: "UTC", weekday: "short", month: "2-digit", day: "2-digit" });

function weekOf(date: string) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  return day.toISOString().slice(0, 10);
}

function datesForWeek(monday: string) {
  return Array.from({ length: 7 }, (_, offset) => new Date(`${shiftDay(monday, offset)}T00:00:00Z`));
}

function ArrivalImpact({ plan, dueAt, compact = false }: { plan: Schemas["Assignment"]; dueAt?: string; compact?: boolean }) {
  const earlyMs = dueAt ? Date.parse(dueAt) - Date.parse(plan.freight.arrival) : 0;
  const earlyMinutes = Math.floor(earlyMs / (hourMs / 60));
  const impact = plan.lateness_seconds ? latenessLabel(plan.lateness_seconds) :
    earlyMs > 0 ? `预计提前${earlyMinutes ? ` ${durationLabel(earlyMinutes)}` : "不到 1 分钟"}` : "预计按时";
  return <span className={plan.lateness_seconds ? styles.arrivalLate : styles.arrivalOnTime}>
    {shortDate(plan.freight.arrival)}{compact ? "" : " 到货"} · {impact}
    {plan.freight.cost ? ` · 额外运费 €${plan.freight.cost}` : ""}
  </span>;
}

type RecoveryView = "current" | "video" | "local" | "onsite";

function compareRecoveryPlans(a: Schemas["Assignment"], b: Schemas["Assignment"]) {
  return Date.parse(a.freight.arrival) - Date.parse(b.freight.arrival) ||
    Date.parse(a.test_end) - Date.parse(b.test_end) || a.freight.cost - b.freight.cost;
}

function recoveryReason(reason: Schemas["RecoveryWindow"]["unavailable_reason"]) {
  switch (reason) {
    case "not_ready": return "早于备货就绪时间";
    case "buyer_window": return "超出买方可验收时段";
    case "short_slot": return "时段短于所需验收时长";
    case "factory_hours": return "超出工厂验收时间";
    case "freight_cutoff": return "验收后赶不上承运班次";
    case "missing_inputs": return "缺少交付条件";
    default: return "未满足本单交付条件";
  }
}

export function SharedBenchCalendar({ schedule, dealId, releaseNumber, onSelectCurrent, onUpdate, readOnly = false, compact = false, allowReschedule = false, restoreInParent = false }: {
  schedule: Schedule; dealId: string; releaseNumber?: number | null; onSelectCurrent: () => void; onUpdate: (value: Schedule) => void; readOnly?: boolean; compact?: boolean; allowReschedule?: boolean; restoreInParent?: boolean;
}) {
  const { session } = useSession();
  const [view, setView] = useState<RecoveryView | null>(null);
  const [calendarPage, setCalendarPage] = useState<{ anchor: string; week: string; highlightedDay?: string }>();
  const [showVideoConfirmations, setShowVideoConfirmations] = useState(false);
  const calendarScroll = useRef<HTMLDivElement>(null);
  const videoChecks = useRef<HTMLDivElement>(null);
  const [targetStarts, setTargetStarts] = useState({ onsite: "", local: "" });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const focus = schedule.orders.find(order => order.deal_id === dealId && (order.release_number ?? null) === (releaseNumber ?? null));
  const assignment = focus?.assignment;
  const currentSlot = assignment?.slot ?? focus?.infeasible_slot;
  const disruption = focus?.record.disruption;
  const restoration = focus?.record.onsite_restorations?.at(-1);
  const videoDeclined = Boolean(disruption?.buyer_video_declined);
  const qaBlocked = Boolean(disruption?.qa_blocked?.time || disruption?.qa_blocked?.video);
  const awaitingReplacement = assignment?.mode === "remote_pending" || assignment?.mode === "remote_declined";
  const windows = focus?.recovery_windows ?? [];
  const videoSource = disruption?.leads?.find(lead => lead.technique === "video");
  const localSource = disruption?.leads?.find(lead => lead.technique === "local_representative");
  const otherSources = disruption?.leads?.filter(lead => !lead.technique);
  const preferredView = view ?? (videoDeclined ? "onsite" : compact ? focus?.recommended_recovery ?? "video" : "current");
  const activeView = disruption && assignment && (preferredView !== "local" || localSource)
    ? videoDeclined && preferredView === "video" ? "onsite" : preferredView
    : "current";
  const moving = activeView === "onsite" || activeView === "local";
  const defaultWindow = windows.flatMap(window => window.assignment ? [{ ...window, assignment: window.assignment }] : [])
    .sort((a, b) => compareRecoveryPlans(a.assignment, b.assignment))[0];
  const selectedOnsite = windows.find(window => window.slot.start === targetStarts.onsite);
  const recommended = !videoDeclined && !qaBlocked && assignment && selectedOnsite
    ? selectedOnsite.assignment && compareRecoveryPlans(selectedOnsite.assignment, assignment) < 0 ? "onsite" : "video"
    : focus?.recommended_recovery;
  const originalWindow = assignment ? { slot: assignment.slot, assignment, occupied_by: null } : undefined;
  const selectableWindows = windows.filter(window => window.assignment || (!compact && window.occupied_by));
  const options = activeView === "local" && originalWindow
    ? [originalWindow, ...selectableWindows.filter(window => Date.parse(window.slot.start) !== Date.parse(originalWindow.slot.start))]
    : selectableWindows;
  const showWindowPicker = moving && options.length > 1 && (!compact || activeView === "local");
  const target = moving ? options.find(window => window.slot.start === targetStarts[activeView]) ??
    (activeView === "local" ? originalWindow : defaultWindow ?? options[0]) : undefined;
  const preview = moving ? target?.assignment : activeView === "video" ? assignment : undefined;
  const occupied = reservedOrdersByStart(schedule);
  const canWrite = !readOnly && Boolean(session?.capabilities.includes("deal_write"));
  const canMoveRelease = Boolean((releaseNumber || allowReschedule) && assignment && !disruption);

  async function recordDecision(decision: Schemas["RecoveryDecision"]["decision"]) {
    if (!focus || !currentSlot || busy) return;
    const replacement = focus.infeasible_slot || canMoveRelease ? selectedOnsite ?? defaultWindow : target;
    if (decision === "reschedule" && (!replacement?.assignment || (!focus.infeasible_slot && !canMoveRelease && activeView !== "onsite"))) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const updated = await productApi.decideRecovery(dealId, {
        base_revision: focus.revision, decision, current_start: currentSlot.start,
        new_start: decision === "reschedule" ? replacement?.slot.start : null,
        release_number: releaseNumber ?? undefined,
      });
      onUpdate(updated);
      if (decision === "reschedule" || decision === "restore_onsite") {
        setTargetStarts({ onsite: "", local: "" });
        setView("current");
        setNotice(decision === "restore_onsite" ? "现场验收已恢复。" : "验收改期已确认。");
      } else if (decision === "decline_video") {
        setView("onsite");
        setNotice("已记录买方拒绝视频验收。");
      } else {
        if (decision === "reopen_video") setView("video");
        const mode = updated.orders.find(order => order.deal_id === dealId && (order.release_number ?? null) === (releaseNumber ?? null))?.assignment?.mode;
        setNotice(mode === "remote" ? "视频验收已确认。" : "已记录本方确认。");
      }
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  const changes = focus?.record.reschedules ?? [];
  const lastChange = changes.at(-1);
  const previous = lastChange?.previous.start;
  const today = benchDay.format(new Date());
  const visibleSlots = calendarWindows(schedule, windows.map(window => window.slot));
  const slotDays = [...new Set(visibleSlots.map(slot => benchDay.format(new Date(slot.start))))].sort();
  const days = new Set(slotDays);
  if (previous) days.add(benchDay.format(new Date(previous)));
  const weeks = [...new Set([...days].map(weekOf))].sort();
  const anchorStart = preview?.slot.start ?? currentSlot?.start;
  const anchorDay = anchorStart ? benchDay.format(new Date(anchorStart)) : slotDays[0] ?? today;
  const page = calendarPage?.anchor === anchorDay ? calendarPage : undefined;
  const displayedWeek = page?.week ?? weekOf(anchorDay);
  const endOfWeek = shiftDay(displayedWeek, 6);
  const nextScheduledDay = slotDays.find(day => day > endOfWeek);
  const videoStarted = Boolean(disruption?.buyer || disruption?.qa || disruption?.qa_time
    || disruption?.qa_video || disruption?.qa_blocked?.time || disruption?.qa_blocked?.video);
  const videoConfirmationsOpen = !compact || showVideoConfirmations || videoStarted;

  useEffect(() => {
    const scroller = calendarScroll.current;
    if (!scroller) return;
    const highlighted = scroller.querySelector<HTMLElement>('[data-highlighted="true"]');
    if (!highlighted) {
      scroller.scrollLeft = 0;
      return;
    }
    const bounds = scroller.getBoundingClientRect();
    const day = highlighted.getBoundingClientRect();
    if (day.left < bounds.left) scroller.scrollLeft += day.left - bounds.left;
    if (day.right > bounds.right) scroller.scrollLeft += day.right - bounds.right;
  }, [displayedWeek, page?.highlightedDay]);

  useEffect(() => {
    if (showVideoConfirmations) videoChecks.current?.focus();
  }, [showVideoConfirmations]);

  function showWeek(week: string, highlightedDay?: string) {
    setCalendarPage({ anchor: anchorDay, week, highlightedDay });
  }

  function renderCalendarDay(date: Date) {
    const day = date.toISOString().slice(0, 10);
    const slots = visibleSlots.filter(slot => benchDay.format(new Date(slot.start)) === day);
    const oldDay = previous && benchDay.format(new Date(previous)) === day;
    const oldSlotRepresented = previous && slots.some(slot => Date.parse(slot.start) === Date.parse(previous));
    return <section key={day} className={`${compact ? styles.recoveryDay : "border-r border-teal-200/15 last:border-r-0"} ${styles.sharedCalendarDay} ${day === today ? styles.sharedCalendarToday : ""} min-w-0`} aria-label={dayName.format(date)}
      data-highlighted={compact && page?.highlightedDay === day || undefined}>
      <h3 className="border-b border-teal-200/20 bg-teal-200/[.04] px-1 py-2 text-center text-xs font-semibold text-white sm:text-sm">{dayName.format(date)}</h3>
      <div className="space-y-2 break-words p-1 sm:p-2">
        {slots.map(slot => {
          const order = occupied.get(Date.parse(slot.start));
          const current = order?.deal_id === dealId && (order?.release_number ?? null) === (releaseNumber ?? null);
          const proposed = preview && Date.parse(preview.slot.start) === Date.parse(slot.start) &&
            (awaitingReplacement || moving);
          const collision = moving && target?.occupied_by && target.slot.start === slot.start;
          const released = previous && Date.parse(previous) === Date.parse(slot.start);
          const time = benchTime.format(new Date(slot.start));
          const proposalLabel = activeView === "video" ? "拟视频验收 · 待确认" :
            activeView === "local" ? compact ? "拟验收 · 待确认" : "拟委托现场代表 · 待核实" : "拟改期";
          const marker = proposed ? <p className={`rounded-lg border px-2 py-1.5 text-xs font-semibold ${preview.lateness_seconds
            ? "border-amber-200/55 bg-amber-300/15 text-amber-100" : "border-emerald-200/55 bg-emerald-300/15 text-emerald-100"}`}>
            {time} · {proposalLabel}
          </p> : null;
          if (current && awaitingReplacement && compact) return <div key={slot.start}>
            {marker ?? <p className="rounded-lg border border-dashed border-sky-300/40 px-2 py-2 text-xs">{time} · 原时段暂留</p>}
          </div>;
          if (current && awaitingReplacement) return <div key={slot.start} className="space-y-1.5">
            <p className="rounded-lg border border-dashed border-rose-300/50 bg-rose-400/[.08] px-2 py-1.5 text-xs text-rose-100">
              {time} · <del>原现场验收</del> · 原时段暂留
            </p>
            {marker}
          </div>;
          if (collision) return <div key={slot.start} className="rounded-lg border border-rose-300/65 bg-rose-400/15 px-2.5 py-2 text-xs text-rose-100">
            <p className="font-semibold">{time} · 时段冲突</p>
            <p className="mt-1 break-words">{target.occupied_by} 已占用</p>
          </div>;
          if (marker) return <div key={slot.start}>{marker}</div>;
          const window = awaitingReplacement || (compact && moving) ? windows.find(item => Date.parse(item.slot.start) === Date.parse(slot.start)) : undefined;
          if (!order && compact && moving && window?.assignment) return <button key={slot.start}
            type="button" className={styles.recoveryAvailable} disabled={!canWrite || busy}
            onClick={() => {
              setTargetStarts({ ...targetStarts, [activeView]: window.slot.start });
              setError("");
            }}>
            {time} · {window.assignment.lateness_seconds ? latenessLabel(window.assignment.lateness_seconds) : "可选 · 预计按时"}
          </button>;
          if (!order) return <p key={slot.start} className={window && !window.assignment ? "px-2 py-1.5 text-xs text-amber-200" : "px-2 py-1.5 text-xs text-slate-300"}>
            {time} · {released ? "原时段已释放" : window?.occupied_by ? `${window.occupied_by} 已占用` :
              window && !window.assignment ? recoveryReason(window.unavailable_reason) : window?.assignment ? "可选" : "空闲"}
          </p>;
          const restored = restoration && focus?.record.latest_update?.at === restoration.receipt.at;
          const label = order.infeasible_slot ? "原时段暂留" : current ? (assignment?.mode === "remote" ? "视频验收已确认" :
            restored ? "现场验收已恢复" : "当前安排") : "已占用";
          return <Link prefetch={false} key={slot.start} href={current ? "#delivery-timeline-heading" : deliveryLink(order)}
            onClick={current ? onSelectCurrent : undefined}
            aria-current={current ? "true" : undefined}
            className={`block rounded-lg border px-2.5 py-2 hover:brightness-125 ${current && !order.infeasible_slot ?
              "border-teal-200/60 bg-teal-400/15 text-teal-100" : "border-amber-300/35 bg-amber-400/[.08] text-amber-100"}`}>
            <span className="block text-xs font-semibold tabular-nums">{time} · {label}</span>
            {!current ? <span className="mt-1 block break-words text-xs text-slate-200">{order.title}</span> : null}
          </Link>;
        })}
        {oldDay && !oldSlotRepresented ? <p className="px-2 text-xs text-slate-300">原时段已释放</p> : null}
        {!slots.length && !oldDay ? <p className="text-center text-xs text-slate-400" aria-label="无排程">—</p> : null}
      </div>
    </section>;
  }

  return <section id="shared-bench-calendar" aria-labelledby="shared-bench-heading" className={compact ? styles.recoveryPanel : `${styles.workspace} glass-panel mt-6 scroll-mt-6 rounded-2xl p-4 sm:p-6`}>
    <header className="mb-4 flex flex-wrap items-center gap-3">
      {!compact && <Icon name="activity" size={21} />}
      <h2 id="shared-bench-heading" className="text-lg font-semibold text-white">{compact ? "比较方案" : "共享验收排程"}</h2>
      <span className="text-xs text-slate-300">北京时间</span>
      <Link prefetch={false} href="/schedule" className="ml-auto text-sm text-teal-200 hover:underline">查看完整排程 →</Link>
    </header>
    {focus && (focus.infeasible_slot || canMoveRelease) ? <div className="mb-5 grid gap-3 rounded-xl border border-amber-200/25 p-4">
      <h3 className="font-semibold text-amber-100">{focus.infeasible_slot
        ? `原验收时段已不可行 · ${shortDate(focus.infeasible_slot.start)}` : releaseNumber ? `第 ${releaseNumber} 批改期` : "选择新的现场验收时段"}</h3>
      {defaultWindow ? <label>选择新的现场验收时段
        <Dropdown label="选择新的现场验收时段" disabled={!canWrite} value={selectedOnsite?.slot.start ?? defaultWindow.slot.start}
          onChange={value => setTargetStarts({ ...targetStarts, onsite: value })}
          options={windows.filter(window => window.assignment).map(window => ({
            value: window.slot.start,
            label: `${shortDate(window.slot.start)}${focus.record.inputs?.buyer_timezone ? ` · 买方当地 ${buyerTime(window.slot.start, focus.record.inputs.buyer_timezone)}` : ""} · 预计到货 ${shortDate(window.assignment?.freight.arrival)}`,
          }))} />
      </label> : <p>当前没有符合交付条件的时段。请检查共享排程或运输条件。</p>}
      {canWrite && defaultWindow ? <Button disabled={busy} onClick={() => void recordDecision("reschedule")}>买方及质检已同意，确认改期</Button> : null}
    </div> : null}
    {disruption && assignment ? <div className="mb-5 space-y-4">
      {awaitingReplacement && !compact ? <div className="space-y-1 border-l-2 border-amber-300 pl-3">
        <h3 className="text-base font-semibold text-amber-100">{videoDeclined ? "买方已拒绝视频验收" : "现场验收无法进行，待确认新方案"}</h3>
        <p className="text-sm text-slate-300">{videoDeclined
          ? "原时段暂保留，待双方确认新的验收方案。"
          : "买方验收员无法到场，原时段先保留以便改用视频。"}
          {focus?.record.inputs ? ` 到货期限 ${shortDate(focus.record.inputs.due_at)}。` : ""}
        </p>
      </div> : null}
      {awaitingReplacement && compact && focus?.record.inputs && <p className="text-sm text-slate-300">
        到货期限 {shortDate(focus.record.inputs.due_at)}
      </p>}
      <div className={compact ? styles.recoveryTabs : "flex flex-wrap gap-2"} role="group" aria-label="排程方案">
        {([
          ["current", "原排程"],
          ...(!videoDeclined ? [["video", "视频验收"]] as const : []),
          ...(localSource ? [["local", "委托现场代表"]] as const : []),
          ["onsite", "改期现场验收"],
        ] as const).map(([key, label]) => {
          const source = key === "video" ? videoSource : key === "local" ? localSource : undefined;
          if (compact) return <button key={key} type="button" aria-pressed={activeView === key}
            onClick={() => { setView(key); setError(""); setNotice(""); }}>
            {source?.url.includes(".zhihu.com/") && <Image src="/artwork/sources/zhihu.png" width={16} height={16} alt="" unoptimized />}
            {label}{awaitingReplacement && recommended === key && <small>推荐</small>}
          </button>;
          return <span key={key} className={`inline-flex items-stretch ${source ? "rounded-xl border border-sky-200/20" : ""}`}>
            <Button tone={activeView === key ? "default" : "quiet"} className={source ? "rounded-r-none border-0" : ""}
              aria-pressed={activeView === key} onClick={() => { setView(key); setError(""); setNotice(""); }}>
              {label}
              {key === "video" && assignment.mode === "remote" ? <StatusPill tone="good">已确认</StatusPill> :
                awaitingReplacement && recommended === key ? <StatusPill tone="good">推荐</StatusPill> : null}
            </Button>
            {source ? <a href={source.url} target="_blank" rel="noreferrer" title={source.title}
              aria-label={`${label} · 知乎调研`}
              className="inline-flex min-w-9 items-center justify-center rounded-r-xl border-l border-sky-200/20 bg-sky-300/[.06] px-2 hover:bg-sky-300/15">
              <Image src="/artwork/sources/zhihu.png" width={20} height={20} alt="" className="rounded" unoptimized />
            </a> : null}
          </span>;
        })}
      </div>
      {canWrite && activeView === "current" && !restoreInParent ? <Button tone="quiet" disabled={busy}
        onClick={() => void recordDecision("restore_onsite")}>
        {awaitingReplacement ? "验收员可到场，恢复现场验收" : "双方已同意改回现场验收"}
      </Button> : null}
      {canWrite && videoDeclined ? <Button tone="quiet" disabled={busy} onClick={() => void recordDecision("reopen_video")}>
        记录买方改为接受视频验收
      </Button> : null}
      {disruption.research_status === "pending" || disruption.research_status === "unavailable" ||
        (disruption.research_status === "ready" && !disruption.leads?.length) ?
        <p role="status" className="text-xs text-slate-300">
          {disruption.research_status === "pending" ? "知乎调研中 · 结果会自动显示" :
            disruption.research_status === "unavailable" ? "知乎调研暂不可用" : "知乎暂未找到相关建议"}
        </p> : null}
      <ZhihuRecoverySources leads={otherSources} />
      {activeView !== "current" ? <div className="space-y-3 rounded-xl border border-white/10 bg-white/[.025] p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          {preview ? <>
            {compact ? <dl className={styles.recoveryTiming}>
              <div><dt>验收</dt><dd>{shortDate(preview.slot.start)}–{benchTime.format(new Date(preview.test_end))}</dd></div>
              <div><dt>发运</dt><dd>{shortDate(preview.freight.departure)}</dd></div>
              <div><dt>预计到货</dt><dd><ArrivalImpact compact plan={preview} dueAt={focus?.record.inputs?.due_at} /></dd></div>
            </dl> : <>
              <span className="font-semibold text-white">验收结束 {shortDate(preview.test_end)}</span>
              <ArrivalImpact plan={preview} dueAt={focus?.record.inputs?.due_at} />
            </>}
          </> : target?.occupied_by ? <span className="font-semibold text-rose-200">时段冲突 · {target.occupied_by}</span> :
            <span className="text-slate-300">{videoDeclined && activeView === "onsite" ? "暂无可用现场验收时段" : "暂无匹配时段"}</span>}
          {!compact && awaitingReplacement && recommended === activeView && preview ?
            <span className="text-xs text-emerald-200">预计最早到货</span> : null}
        </div>
        {showWindowPicker || (activeView === "onsite" && canWrite && options.length > 0) ? <div className="flex flex-wrap items-end gap-3">
          {showWindowPicker && <label className="grid gap-1 text-xs text-slate-300">
            预览验收时段
            <Dropdown label="预览验收时段" disabled={!canWrite} value={target?.slot.start ?? ""}
              onChange={value => { setTargetStarts({ ...targetStarts, [activeView]: value }); setError(""); }}
              options={options.map(window => ({
                value: window.slot.start,
                label: shortDate(window.slot.start) + (window.occupied_by ? " · 已占用" : window.slot.start === assignment.slot.start ? " · 原时段" : ""),
              }))} />
          </label>}
          {activeView === "onsite" && canWrite ? <Button disabled={busy || !preview} onClick={() => void recordDecision("reschedule")}>
            {compact ? "确认改期方案" : "双方已同意，确认改期"}
          </Button> : null}
        </div> : null}
        {activeView === "onsite" && compact && preview && <p className="text-xs text-slate-300">买方与我方质检同意新时段后，再确认改期。</p>}
        {activeView === "local" && <p className="text-xs text-amber-200">仅供比较 · 待买方授权及代表确认档期</p>}
        {compact && (activeView === "video" ? videoSource : activeView === "local" ? localSource : undefined) &&
          <ZhihuRecoverySources leads={activeView === "video" ? (videoSource ? [videoSource] : []) : (localSource ? [localSource] : [])} />}
        {activeView === "video" && awaitingReplacement && !videoConfirmationsOpen && canWrite &&
          <Button type="button" onClick={() => setShowVideoConfirmations(true)}>选择视频验收</Button>}
        {activeView === "video" && awaitingReplacement && videoConfirmationsOpen ? <div ref={videoChecks} tabIndex={compact ? -1 : undefined}
          className={compact ? styles.recoveryChecks : "flex flex-wrap items-center gap-2 text-sm"}>
            {([
              ["buyer", disruption.buyer, "买方已同意", "记录买方同意", "待买方同意", null, null],
              ["qa_time", disruption.qa_time ?? disruption.qa, "质检档期已确认", "确认时间", "质检档期待确认", "time", "时间无法配合"],
              ["qa_video", disruption.qa_video ?? disruption.qa, "视频见证能力已确认", "确认视频", "视频见证能力待确认", "video", "视频无法配合"],
            ] as const).map(([key, receipt, confirmed, action, pending, check, decline]) => {
              if (receipt) return compact ? <p key={key} className="text-emerald-200">✓ {confirmed}</p>
                : <StatusPill key={key} tone="good">{confirmed}</StatusPill>;
              const blocked = check && disruption.qa_blocked?.[check];
              if (compact) return <div key={key} className={styles.recoveryCheck}>
                <span className={blocked ? "text-amber-200" : undefined}>{blocked ? decline : pending}</span>
                {canWrite && <Button disabled={busy} onClick={() => void recordDecision(key)}>{action}</Button>}
              </div>;
              return <div key={key} className="flex flex-wrap items-center gap-2">
                <StatusPill tone="warn">{blocked ? decline : pending}</StatusPill>
                {canWrite ? <Button disabled={busy} onClick={() => void recordDecision(key)}>{action}</Button> : null}
                {canWrite && check && !blocked ? <Button tone="quiet" disabled={busy}
                  onClick={() => void recordDecision(check === "time" ? "decline_qa_time" : "decline_qa_video")}>{decline}</Button> : null}
              </div>;
            })}
        </div> : null}
        {activeView === "video" && canWrite && videoConfirmationsOpen && (compact ? <details className={styles.recoveryExceptions}>
          <summary>无法按此方案验收</summary>
          <Button tone="quiet" disabled={busy} onClick={() => void recordDecision("decline_video")}>记录买方拒绝视频验收</Button>
          {!(disruption.qa_time ?? disruption.qa ?? disruption.qa_blocked?.time) &&
            <Button tone="quiet" disabled={busy} onClick={() => void recordDecision("decline_qa_time")}>时间无法配合</Button>}
          {!(disruption.qa_video ?? disruption.qa ?? disruption.qa_blocked?.video) &&
            <Button tone="quiet" disabled={busy} onClick={() => void recordDecision("decline_qa_video")}>视频无法配合</Button>}
        </details> : <Button tone="quiet" disabled={busy} onClick={() => void recordDecision("decline_video")}>
          记录买方拒绝视频验收
        </Button>)}
      </div> : null}
    </div> : null}
    {notice ? <p className="mb-3 text-sm text-emerald-200" role="status">{notice}</p> : null}
    {error ? <p className="mb-3 text-sm text-rose-200" role="alert">{error}</p> : null}
    {compact ? <section className={styles.recoveryCalendar} aria-label="验收日历">
      <div className={styles.recoveryCalendarHeader}>
        <h3>验收日历</h3>
        <div className={styles.recoveryCalendarControls} aria-label="按周查看" role="group">
          <button type="button" aria-label="上一周" onClick={() => showWeek(shiftDay(displayedWeek, -7))}><Icon name="chevron" size={16} /></button>
          <span className={styles.weekRange} aria-live="polite">{displayedWeek} 至 {endOfWeek.slice(5)}</span>
          <button type="button" aria-label="下一周" onClick={() => showWeek(shiftDay(displayedWeek, 7))}><Icon name="chevron" size={16} /></button>
        </div>
        <Button type="button" tone="quiet" disabled={!nextScheduledDay}
          onClick={() => { if (nextScheduledDay) showWeek(weekOf(nextScheduledDay), nextScheduledDay); }}>跳到下个有排程的日期</Button>
      </div>
      <div ref={calendarScroll} className={styles.recoveryCalendarScroll} tabIndex={0} role="group" aria-label="验收时段">
        <div className={styles.recoveryCalendarGrid}>{datesForWeek(displayedWeek).map(renderCalendarDay)}</div>
      </div>
    </section> : weeks.map(week => {
      const weekDates = datesForWeek(week);
      const columns = weekDates.filter((date, index) => index < 5 || days.has(date.toISOString().slice(0, 10)));
      return <div key={week} className="mb-3 overflow-x-auto rounded-xl border border-teal-200/20 last:mb-0">
        <div className={`${styles.sharedCalendarGrid} grid`}
          style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(3rem, 1fr))` }}>
          {columns.map(renderCalendarDay)}
        </div>
      </div>;
    })}
  </section>;
}

function Input({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid gap-1.5 text-xs text-slate-300">{label}{children}</label>;
}

function Editor({ title, onSave, onClose, children, impact }: {
  title: string; onSave: (data: FormData) => Promise<boolean>; onClose: () => void; children: ReactNode;
  impact?: ReturnType<typeof useDeliveryPlanSave>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function perform(operation: () => Promise<boolean>) {
    setBusy(true);
    setError("");
    try {
      if (await operation()) onClose();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }
  return <form onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void perform(() => onSave(data));
  }} className={`${styles.editor} signal-inset space-y-3 p-4`}>
    <h3 className="text-sm font-semibold">{title}<span className="ml-2 text-xs font-normal text-slate-400">北京时间</span></h3>
    <fieldset disabled={busy || Boolean(impact?.pending)} className={`${styles.editorFieldset} space-y-3`}>
      {children}
      <div className={styles.editorActions}>
        <Button type="submit">保存</Button>
        <Button type="button" tone="quiet" onClick={onClose}>取消</Button>
      </div>
    </fieldset>
    {impact?.pending && <ScheduleImpact preview={impact.pending.preview} busy={busy}
      onCancel={impact.cancel} onConfirm={() => void perform(async () => Boolean(await impact.confirm()))} />}
    {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : null}
  </form>;
}

function FreightTiming({ rowKey, option }: { rowKey: string; option?: Schemas["Freight"] }) {
  const arrivalLabel = useId();
  const [departure, setDeparture] = useState(() => localDate(option?.departure));
  const [transit, setTransit] = useState(() => option
    ? String((Date.parse(option.arrival) - Date.parse(option.departure)) / hourMs) : "");
  const arrival = transitArrival(departure, transit);
  return <>
    <Input label="计划发运"><input name={`departure-${rowKey}`} type="datetime-local" required className={fieldClass()}
      value={departure} onChange={event => setDeparture(event.target.value)} /></Input>
    <Input label="预计运输时长（小时）"><input name={`transit-${rowKey}`} type="number" min={0} step="any" required className={fieldClass()}
      value={transit} onChange={event => setTransit(event.target.value)} /></Input>
    <div className="grid gap-1.5 text-xs text-slate-300">
      <span id={arrivalLabel}>预计到货</span>
      <output aria-labelledby={arrivalLabel} className="rounded-lg border border-white/10 bg-white/[.03] px-3 py-2.5 text-sm text-teal-100">
        {arrival ? shortDate(arrival) : "填写发运时间和运输时长后自动计算"}
      </output>
    </div>
  </>;
}

export function PlanEditor({ order, close, refresh }: { order: Pick<Order, "deal_id" | "release_number" | "revision" | "record">; close: () => void; refresh: () => Promise<void> }) {
  const saved = order.record.inputs;
  const impact = useDeliveryPlanSave(order.deal_id);
  const [rows, setRows] = useState(() => saved?.freight.map((option, index) => ({ key: String(index), option })) ?? [{ key: "first" }]);
  async function save(data: FormData) {
    const inputs: Plan = {
      ready_at: fromLocal(data.get("ready")), due_at: fromLocal(data.get("due")),
      buyer_timezone: String(data.get("buyer-zone") ?? "").trim() || undefined,
      test_minutes: Number(data.get("test")), release_minutes: Number(data.get("release")),
      freight: rows.map(({ key }) => {
        const departure = data.get(`departure-${key}`);
        const arrival = transitArrival(departure, data.get(`transit-${key}`));
        if (!arrival) throw new ApiError(422, "invalid_transit", "请输入有效且大于 0 的预计运输时长。");
        return {
          label: String(data.get(`freight-${key}`)), cutoff: fromLocal(data.get(`cutoff-${key}`)),
          departure: fromLocal(departure), arrival, cost: Number(data.get(`cost-${key}`)),
        };
      }),
    };
    const updated = await impact.submit({
      base_revision: order.revision, inputs, release_number: order.release_number ?? undefined,
    });
    if (updated) await refresh();
    return Boolean(updated);
  }
  return <Editor title="交付条件" onClose={close} onSave={save} impact={{
    ...impact, confirm: async () => {
      const updated = await impact.confirm();
      if (updated) await refresh();
      return updated;
    },
  }}>
    <div className={`${styles.editorGrid} grid gap-2`}>
      <Input label="可开始验收"><input name="ready" type="datetime-local" required className={fieldClass()} defaultValue={localDate(saved?.ready_at)} /></Input>
      <Input label="买方到货期限"><input name="due" type="datetime-local" required className={fieldClass()} defaultValue={localDate(saved?.due_at)} /></Input>
      <Input label="验收时长（分钟）"><input name="test" type="number" min={1} max={1440} required className={fieldClass()} defaultValue={saved?.test_minutes} /></Input>
      <Input label="验收后到可交运（分钟）"><input name="release" type="number" min={0} max={10080} required className={fieldClass()} defaultValue={saved?.release_minutes} /></Input>
    </div>
    <Input label="买方当地时区（可选）"><input name="buyer-zone" placeholder="Europe/Berlin"
      maxLength={100} className={fieldClass()} defaultValue={saved?.buyer_timezone ?? ""} /></Input>
    {rows.map(row => {
      const { key } = row;
      const option = "option" in row ? row.option : undefined;
      return <div key={key} className={`${styles.freightRow} grid gap-2 border-t border-white/10 pt-3`}>
        <Input label="运输方式"><input name={`freight-${key}`} required maxLength={100} className={fieldClass()} defaultValue={option?.label} /></Input>
        <Input label="截货"><input name={`cutoff-${key}`} type="datetime-local" required className={fieldClass()} defaultValue={localDate(option?.cutoff)} /></Input>
        <FreightTiming rowKey={key} option={option} />
        <Input label="额外运费（EUR）"><input name={`cost-${key}`} type="number" min={0} className={fieldClass()} defaultValue={option?.cost ?? 0} /></Input>
        {rows.length > 1 ? <Button type="button" tone="quiet" onClick={() => setRows(values => values.filter(value => value.key !== key))}>移除</Button> : null}
      </div>;
    })}
    {rows.length < 4 ? <Button type="button" tone="quiet" onClick={() => setRows(values => [...values, { key: crypto.randomUUID() }])}>添加运输选项</Button> : null}
  </Editor>;
}

const workweekLabels = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const monthName = new Intl.DateTimeFormat("zh-CN", { timeZone: "UTC", year: "numeric", month: "long" });

function shiftMonth(firstDay: string, step: number) {
  const date = new Date(`${firstDay}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + step);
  return date.toISOString().slice(0, 10);
}

function shiftDay(day: string, step: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + step);
  return date.toISOString().slice(0, 10);
}

function scheduleStatus(order: Order) {
  if (order.infeasible_slot) return { label: "原时段暂留 · 待改期", tone: "warn" } as const;
  if (order.assignment?.mode === "remote_declined") return { label: "视频已拒绝 · 待改期", tone: "warn" } as const;
  if (order.assignment?.mode === "remote_pending") return { label: "验收待确认", tone: "warn" } as const;
  if (order.assignment?.lateness_seconds) return { label: latenessLabel(order.assignment.lateness_seconds), tone: "warn" } as const;
  if (order.assignment?.mode === "remote") return { label: "视频验收", tone: "good" } as const;
  return { label: "现场验收", tone: "teal" } as const;
}

function buyerLabel(title: string) {
  const separator = title.indexOf(" · ");
  return separator >= 0 ? title.slice(separator + 3).trim() || title : title;
}

function scheduleRowKey(order: Order) {
  return `${order.deal_id}:${order.release_number ?? ""}`;
}

function deliveryLink(order: Order) {
  return `/twins/${order.deal_id}?view=delivery${order.release_number ? `&release=${order.release_number}` : ""}`;
}

function reservedOrdersByStart(schedule: Schedule) {
  return new Map(schedule.orders.flatMap(order => {
    const slot = order.assignment?.slot ?? order.infeasible_slot;
    return slot ? [[Date.parse(slot.start), order] as const] : [];
  }));
}

function calendarWindows(schedule: Schedule, recoverySlots: Slot[] = []): Slot[] {
  const visible = new Map<number, Slot>();
  for (const slot of [...(schedule.available_slots ?? schedule.slots), ...recoverySlots]) {
    visible.set(Date.parse(slot.start), slot);
  }
  for (const order of schedule.orders) {
    const slot = order.assignment?.slot ?? order.infeasible_slot;
    if (slot) visible.set(Date.parse(slot.start), slot);
  }
  return [...visible.entries()].sort(([left], [right]) => left - right).map(([, slot]) => slot);
}

function DeliveryCalendar({ schedule, canWrite, refresh, onUpdate }: {
  schedule: Schedule; canWrite: boolean; refresh: () => Promise<void>; onUpdate: (value: Schedule) => void;
}) {
  const hours = schedule.working_hours;
  const timeZone = hours?.timezone ?? "Asia/Shanghai";
  const factory = useMemo(() => ({
    day: new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }),
    time: new Intl.DateTimeFormat("zh-CN", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    dateTime: new Intl.DateTimeFormat("zh-CN", { timeZone, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }),
  }), [timeZone]);
  const now = new Date();
  const today = factory.day.format(now);
  const currentTime = factory.time.format(now);
  const [monthStart, setMonthStart] = useState(() => `${today.slice(0, 7)}-01`);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [editingOrder, setEditingOrder] = useState<string | null>(null);
  const [savingAvailability, setSavingAvailability] = useState(false);
  const [availabilityError, setAvailabilityError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const rangeId = useId();
  const nextMonth = shiftMonth(monthStart, 1);
  const gridStart = weekOf(monthStart);
  const lastDay = shiftDay(nextMonth, -1);
  const gridEnd = shiftDay(weekOf(lastDay), 6);
  const dayCount = (Date.parse(gridEnd) - Date.parse(gridStart)) / (24 * hourMs) + 1;
  const days = Array.from({ length: dayCount }, (_, index) => shiftDay(gridStart, index));
  const unavailableDays = new Set(schedule.unavailable_days);
  const bookingsByDay = new Map<string, { slot: Slot; order: Order }[]>();
  for (const order of schedule.orders) {
    const slot = order.assignment?.slot ?? order.infeasible_slot;
    if (!slot) continue;
    const day = factory.day.format(new Date(slot.start));
    const bookings = bookingsByDay.get(day) ?? [];
    bookings.push({ slot, order });
    bookingsByDay.set(day, bookings);
  }
  for (const bookings of bookingsByDay.values()) {
    bookings.sort((left, right) => Date.parse(left.slot.start) - Date.parse(right.slot.start));
  }

  function availability(day: string) {
    if (unavailableDays.has(day)) return "当天不可用";
    if (!hours || day < today) return null;
    const weekday = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
    if (!hours.weekdays.includes(weekday)) return "休息日";
    let cursor = day === today && currentTime > hours.starts_at ? currentTime : hours.starts_at;
    if (cursor >= hours.ends_at) return "工作时间已结束";
    for (const { slot } of bookingsByDay.get(day) ?? []) {
      if (factory.time.format(new Date(slot.start)) > cursor) return "可排程";
      const end = new Date(slot.end);
      if (factory.day.format(end) !== day) return "已排满";
      const releaseTime = factory.time.format(end);
      if (releaseTime > cursor) cursor = releaseTime;
      if (cursor >= hours.ends_at) return "已排满";
    }
    return "可排程";
  }

  const selectedBookings = selectedDay ? bookingsByDay.get(selectedDay) ?? [] : [];
  const selectedAvailability = selectedDay ? availability(selectedDay) : null;
  const selectedUnavailable = selectedAvailability === "当天不可用";

  useEffect(() => {
    if (!selectedDay || !dialog.current || dialog.current.open) return;
    dialog.current.showModal();
    title.current?.focus({ preventScroll: true });
  }, [selectedDay]);

  function openDay(day: string) {
    setSelectedDay(day);
    setAvailabilityError("");
  }

  async function toggleAvailability() {
    if (!selectedDay || savingAvailability) return;
    setSavingAvailability(true);
    setAvailabilityError("");
    try {
      onUpdate(await productApi.updateAvailabilityDay({ day: selectedDay, unavailable: !selectedUnavailable }));
    } catch (reason) {
      setAvailabilityError(errorText(reason));
    } finally {
      setSavingAvailability(false);
    }
  }

  return <div className={styles.calendar}>
    <div className={styles.rangeHeader}>
      <Button type="button" tone="quiet" aria-label="上个月" onClick={() => setMonthStart(day => shiftMonth(day, -1))}>←</Button>
      <p id={rangeId} className={styles.monthTitle} role="status">{monthName.format(new Date(monthStart))}</p>
      <Button type="button" tone="quiet" aria-label="下个月" onClick={() => setMonthStart(day => shiftMonth(day, 1))}>→</Button>
      {timeZone !== "Asia/Shanghai" && <span className="text-xs text-slate-300">{timeZone}</span>}
    </div>
    <div className={styles.calendarGrid}>
      <div className={styles.dayGrid} role="group" aria-label="月度验收日历" aria-describedby={rangeId}
        style={{ "--calendar-weeks": dayCount / 7 } as CSSProperties}>
        {workweekLabels.map(label => <div key={label} className={styles.weekdayHeading}>
          {label}
        </div>)}
        {days.map(day => {
          const date = Number(day.slice(-2));
          if (day < monthStart || day >= nextMonth) return <div key={day} aria-hidden="true" className={`${styles.dayCell} ${styles.outsideMonth}`}>
            <span className={styles.dayDate}>{date}</span>
          </div>;
          const bookings = bookingsByDay.get(day) ?? [];
          const held = bookings.filter(({ order }) => order.infeasible_slot).length;
          const confirmed = bookings.length - held;
          const status = availability(day);
          const dateLabel = dayName.format(new Date(`${day}T00:00:00Z`));
          const summary = [confirmed ? `${confirmed} 项验收` : "", held ? `${held} 个暂留时段` : "", status].filter(Boolean).join("，");
          return <button key={day} type="button" aria-current={day === today ? "date" : undefined}
            aria-haspopup="dialog" aria-label={summary ? `${dateLabel}，${summary}` : `${dateLabel}，无排程`} onClick={() => openDay(day)}
            className={styles.dayCell}>
            <time dateTime={day} className={styles.dayDate}>{date}</time>
            {bookings.slice(0, 2).map(({ slot, order }) => {
              const status = scheduleStatus(order);
              const buyer = buyerLabel(order.title);
              return <span key={slot.start} title={order.title} aria-label={`${order.title} · ${status.label}`}
                className={`${styles.appointmentChip} ${status.tone === "warn" ? styles.appointmentWarn : styles.appointmentGood}`}>
                <span className={styles.appointmentTime}>{factory.time.format(new Date(slot.start))}</span>
                <span className={styles.appointmentBuyer}>{order.release_number ? buyer : `买方 · ${buyer}`}</span>
              </span>;
            })}
            {bookings.length > 2 ? <span className={styles.cellNote}>+{bookings.length - 2} 项</span> : null}
            {status === "当天不可用" ? <span className={styles.cellNote}>不可用</span> : null}
          </button>;
        })}
      </div>
    </div>
    <dialog ref={dialog} aria-labelledby={titleId} onCancel={event => { if (savingAvailability) event.preventDefault(); }}
      onClose={() => { setSelectedDay(null); setEditingOrder(null); }} className={styles.dayDialog}>
      <div className={styles.dayDialogFrame}>
        <header className={styles.dayDialogHeader}>
          <h3 id={titleId} ref={title} tabIndex={-1} className="text-lg font-semibold text-white">
            {selectedDay ? dayName.format(new Date(`${selectedDay}T00:00:00Z`)) : "时段详情"}
          </h3>
        </header>
        <div className={styles.dayDialogBody}>
          {selectedAvailability && <p role="status" className={styles.dayAvailability}>
            {selectedAvailability}
            {hours && selectedAvailability !== "休息日" && !selectedUnavailable &&
              <span>工作时间 {hours.starts_at}–{hours.ends_at}</span>}
          </p>}
          {availabilityError && <p role="alert" className="mb-2 text-sm text-rose-200">{availabilityError}</p>}
          {!selectedBookings.length ? (!selectedAvailability && <p className="text-sm text-slate-300">当天没有验收时段。</p>) : <ul className="space-y-2">
            {selectedBookings.map(({ slot, order }) => {
              const assignment = order.assignment;
              const status = scheduleStatus(order);
              return <li key={slot.start} className="signal-inset grid gap-2 rounded-xl p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold tabular-nums text-white">{factory.time.format(new Date(slot.start))}–{factory.time.format(new Date(assignment?.test_end ?? slot.end))}</span>
                  <StatusPill tone={status.tone}>{status.label}</StatusPill>
                </div>
                <Link prefetch={false} href={deliveryLink(order)} className="font-medium text-teal-100 hover:underline">{order.title} →</Link>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-300">
                  {assignment && Date.parse(slot.end) > Date.parse(assignment.test_end) &&
                    <span>验收台占用至 {factory.time.format(new Date(slot.end))}</span>}
                  {assignment && assignment.mode !== "remote_declined" ? <>
                    <span>截货 {factory.dateTime.format(new Date(assignment.freight.cutoff))}</span>
                    <span>{assignment.mode === "remote_pending" ? "按原时段预计到货" : "预计到货"} {factory.dateTime.format(new Date(assignment.freight.arrival))}</span>
                  </> : null}
                  {order.record.inputs ? <span>到货期限 {factory.dateTime.format(new Date(order.record.inputs.due_at))}</span> : null}
                </div>
                {canWrite && editingOrder !== scheduleRowKey(order) ? <Button tone="quiet" className="justify-self-start"
                  onClick={() => setEditingOrder(scheduleRowKey(order))}>编辑交付条件</Button> : null}
                {editingOrder === scheduleRowKey(order) ? <PlanEditor order={order} close={() => setEditingOrder(null)} refresh={refresh} /> : null}
              </li>;
            })}
          </ul>}
        </div>
        <footer className={styles.dayDialogFooter}>
          {canWrite && selectedDay && schedule.unavailable_days && <Button type="button" tone="quiet"
            className="mr-auto" disabled={savingAvailability} onClick={() => void toggleAvailability()}>
            {selectedUnavailable ? "恢复可用" : "设为不可用"}
          </Button>}
          <Button type="button" tone="quiet" disabled={savingAvailability} onClick={() => dialog.current?.close()}>关闭</Button>
        </footer>
      </div>
    </dialog>
  </div>;
}

function WorkingHoursSettings({ current, save }: {
  current: WorkingHours;
  save: (hours: WorkingHours, previous: WorkingHours) => Promise<void>;
}) {
  const [editing, setEditing] = useState<{ previous: WorkingHours } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!editing || !dialog.current || dialog.current.open) return;
    dialog.current.showModal();
    title.current?.focus({ preventScroll: true });
  }, [editing]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || saving) return;
    const data = new FormData(event.currentTarget);
    const weekdays = data.getAll("weekday").map(Number);
    if (!weekdays.length || String(data.get("starts_at")) >= String(data.get("ends_at"))) {
      setError("请选择工作日，并将结束时间设在开始时间之后。");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await save({
        timezone: String(data.get("timezone")).trim(), weekdays,
        starts_at: String(data.get("starts_at")), ends_at: String(data.get("ends_at")), gap_minutes: Number(data.get("gap")),
      }, editing.previous);
      dialog.current?.close();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setSaving(false);
    }
  }

  return <>
    <Button type="button" tone="quiet" className="shrink-0" aria-haspopup="dialog"
      onClick={() => { setEditing({ previous: current }); setError(""); }}>验收工作时间</Button>
    <dialog ref={dialog} className={styles.dayDialog} aria-labelledby={titleId}
      onCancel={event => { if (saving) event.preventDefault(); }}
      onClose={() => setEditing(null)}>
      {editing && <div className={styles.dayDialogFrame}>
        <div className={styles.dayDialogHeader}>
          <h2 id={titleId} ref={title} tabIndex={-1} className="text-lg font-semibold text-white">验收工作时间</h2>
        </div>
        <form className="contents" onSubmit={submit}>
          <div className={`${styles.dayDialogBody} grid gap-3`}>
            <fieldset>
              <legend className="mb-2 text-sm">工作日</legend>
              <div className="flex flex-wrap gap-2">
                {workweekLabels.map((day, index) => <label key={day} className={styles.workdayOption}>
                  <input type="checkbox" name="weekday" value={index} defaultChecked={editing.previous.weekdays.includes(index)} />
                  <span><span aria-hidden="true">✓</span>{day}</span>
                </label>)}
              </div>
            </fieldset>
            <div className="grid gap-3 sm:grid-cols-3">
              <Input label="验收时区"><input name="timezone" required maxLength={100} defaultValue={editing.previous.timezone} className={fieldClass()} /></Input>
              <Input label="开始时间"><input type="time" name="starts_at" required defaultValue={editing.previous.starts_at} className={fieldClass()} /></Input>
              <Input label="结束时间"><input type="time" name="ends_at" required defaultValue={editing.previous.ends_at} className={fieldClass()} /></Input>
              <Input label="验收间隔（分钟）"><input type="number" name="gap" required min={0} max={1440} defaultValue={editing.previous.gap_minutes ?? 30} className={fieldClass()} /></Input>
            </div>
            {error && <p role="alert" className="text-sm text-rose-200">{error}</p>}
          </div>
          <div className={`${styles.dayDialogFooter} flex-wrap`}>
            <Button type="button" tone="quiet" disabled={saving} onClick={() => dialog.current?.close()}>取消</Button>
            <Button type="submit" disabled={saving}>保存工作时间</Button>
          </div>
        </form>
      </div>}
    </dialog>
  </>;
}

export function DeliverySchedule() {
  const { session } = useSession();
  const { schedule, setSchedule, error } = useSchedule(Boolean(session));
  const [draftOrder, setDraftOrder] = useState<string | null>(null);
  const canWrite = Boolean(session?.capabilities.includes("deal_write"));
  const unscheduled = schedule?.orders.filter(order => !order.assignment) ?? [];
  const refresh = async () => setSchedule(await productApi.getSchedule());
  return <div className={styles.workspace}>
    <div className={workspaceStyles.workspace}>
      <header className={workspaceStyles.heading}>
        <div>
          <h1>交付排程</h1>
          <p>查看验收安排与可用时段。</p>
        </div>
        {canWrite && schedule?.working_hours && <WorkingHoursSettings current={schedule.working_hours}
          save={async (workingHours, previous) => {
            const result = await productApi.updateWorkingHours({
              working_hours: workingHours, previous_working_hours: previous,
            });
            setSchedule(result);
          }} />}
      </header>
      {schedule ? <div className={styles.scheduleWorkspace}>
        <section className={workspaceStyles.panel} aria-label="共享验收台">
          <DeliveryCalendar schedule={schedule} canWrite={canWrite} refresh={refresh} onUpdate={setSchedule} />
        </section>
        {unscheduled.length ? <section className={`${workspaceStyles.panel} ${styles.unscheduledPanel}`}>
          <h2 className="text-lg font-semibold text-white">待安排</h2>
          {unscheduled.map(order => <div key={scheduleRowKey(order)} className={`${styles.unscheduledRow} space-y-2`}>
            <div className="flex flex-wrap items-center gap-2">
              <Link prefetch={false} href={deliveryLink(order)} className="flex-1 text-sm font-semibold text-teal-100 hover:underline">{order.title}</Link>
              <StatusPill tone="warn">{order.record.inputs ? "暂无可用时段" : "待填写交付条件"}</StatusPill>
              {canWrite && draftOrder !== scheduleRowKey(order) ? <Button onClick={() => setDraftOrder(scheduleRowKey(order))}>
                {order.record.inputs ? "编辑交付条件" : "填写交付条件"}
              </Button> : null}
            </div>
            {order.record.inputs && <InfeasibleInputs inputs={order.record.inputs} />}
            {draftOrder === scheduleRowKey(order) ? <PlanEditor order={order} close={() => setDraftOrder(null)} refresh={refresh} /> : null}
          </div>)}
        </section> : null}
        {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : null}
      </div> : error ? <ErrorState message={error} /> : <LoadingBlock lines={4} />}
    </div>
  </div>;
}
