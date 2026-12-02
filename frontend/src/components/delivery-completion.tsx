"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";

import { useSession } from "@/components/app-shell";
import { Button, fieldClass, Icon } from "@/components/ui";
import type { components } from "@/lib/generated/api";
import { ApiError, invalidateApiRead, productApi } from "@/lib/product-api/client";
import type { DocumentSummary } from "@/lib/product-api/types";
import type { useDeliveryCase } from "@/components/delivery-workspace";

import styles from "./delivery-completion.module.css";

type Schemas = components["schemas"];
type Order = Schemas["ScheduledOrder"];
type DeliveryState = ReturnType<typeof useDeliveryCase>;
type ReviewDecision = "accept" | "reject";

type CompletionSlots = {
  arrivalContent: ReactNode;
  footer: ReactNode;
};

export type DeliveryCompletionProps = {
  dealId: string;
  state: DeliveryState;
  documents: DocumentSummary[];
  orders?: Order[];
  readOnly?: boolean;
  canReview?: boolean;
  canUpload?: boolean;
  reviewDocumentId?: string | null;
  onTransition: () => void;
  onUpload?: () => void;
  onDocument?: (versionId: string) => void;
  onReviewDocument?: (
    documentId: string,
    decision: ReviewDecision,
    referenceId?: string,
    units?: number,
    reason?: string,
  ) => Promise<void>;
  busyAction?: string | null;
  children: (slots: CompletionSlots) => ReactNode;
};

function errorText(error: unknown) {
  return error instanceof ApiError ? error.message : "暂时无法更新，请重试。";
}

function documentStateLabel(state: DocumentSummary["review_state"]) {
  if (state === "accepted") return "已审核";
  if (state === "rejected") return "已拒绝";
  return "待复核";
}

function orderMilestones(order: Order) {
  const assignment = order.assignment;
  if (!assignment) return [];
  return [assignment.test_end, assignment.freight.departure, assignment.freight.arrival];
}

export function DeliveryCompletion({
  dealId,
  state,
  documents,
  orders,
  readOnly = false,
  canReview = false,
  canUpload = false,
  reviewDocumentId = null,
  onTransition,
  onUpload,
  onDocument,
  onReviewDocument,
  busyAction = null,
  children,
}: DeliveryCompletionProps) {
  const { session } = useSession();
  const [receiptId, setReceiptId] = useState("");
  const [dismissedReviewDocumentId, setDismissedReviewDocumentId] = useState<string | null>(null);
  const [confirmationId, setConfirmationId] = useState("");
  const [receiptReason, setReceiptReason] = useState("");
  const [reviewReason, setReviewReason] = useState("");
  const [busy, setBusy] = useState<"complete" | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [completionError, setCompletionError] = useState("");

  const data = state.data;
  const canWrite = !readOnly && Boolean(session?.capabilities.includes("deal_write"));
  const uploadAllowed = canWrite && canUpload;
  const reviewAllowed = !readOnly && canReview && Boolean(onReviewDocument);
  const dealOrders = useMemo(
    () => (orders ?? []).filter(order => order.deal_id === dealId),
    [dealId, orders],
  );
  const acceptedDocuments = useMemo(
    () => documents.filter(document => document.review_state === "accepted"),
    [documents],
  );
  const selectedReceiptId = reviewDocumentId
    && reviewDocumentId !== dismissedReviewDocumentId
    && documents.some(document => document.id === reviewDocumentId)
    ? reviewDocumentId
    : receiptId;
  const selectedReceipt = documents.find(document => document.id === selectedReceiptId);
  const selectedConfirmation = acceptedDocuments.find(document => document.id === confirmationId);
  const linkedConfirmationId = data?.record.order?.confirmation_document_id ?? null;
  const needsConfirmation = Boolean(data && !linkedConfirmationId);
  const configuredReleases = data?.record.releases ?? [];
  const effectiveBusy = busy !== null || reviewBusy || busyAction !== null;

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const scheduleState = useMemo(() => {
    if (!data) return { missingInputs: true, missingSchedule: true, unresolved: false, future: false };
    if (!dealOrders.length) return { missingInputs: !data.record.inputs, missingSchedule: true, unresolved: false, future: false };

    const missingInputs = dealOrders.some(order => !order.record.inputs);
    const missingSchedule = (configuredReleases.length > 0 && dealOrders.length !== configuredReleases.length)
      || dealOrders.some(order => !order.assignment && !order.infeasible_slot);
    const unresolved = dealOrders.some(order => Boolean(
      order.infeasible_slot
      || order.assignment?.mode === "remote_pending"
      || order.assignment?.mode === "remote_declined",
    ));
    const future = orderMilestones(dealOrders[0]).concat(
      dealOrders.slice(1).flatMap(order => orderMilestones(order)),
    ).some(value => {
      const timestamp = Date.parse(value);
      return Number.isFinite(timestamp) && timestamp > now;
    });
    return { missingInputs, missingSchedule, unresolved, future };
  }, [data, dealOrders, configuredReleases.length, now]);

  const disabledReason = useMemo(() => {
    if (!data) return state.error ? "交付信息读取失败" : "正在读取交付信息";
    if (data.phase === "completed" || data.record.completion) return "交付已完成";
    if (data.phase !== "ongoing") return "当前不在交付阶段";
    if (readOnly) return "当前为只读模式";
    if (!session) return "正在确认交付权限";
    if (!session.capabilities.includes("deal_write")) return "缺少交付编辑权限";
    if (effectiveBusy) return "正在处理，请稍候";
    if (!data.record.order) return "缺少买方确认";
    if (scheduleState.missingInputs) return "交付条件尚未填写";
    if (scheduleState.missingSchedule) return "交付安排尚未完成";
    if (scheduleState.unresolved) return "验收安排待确认";
    if (scheduleState.future) return "尚未到达预计到货时间";
    if (!selectedReceipt) return "请选择签收单";
    if (selectedReceipt.review_state !== "accepted") {
      return selectedReceipt.review_state === "rejected" ? "签收单已拒绝" : "签收单待复核";
    }
    if (linkedConfirmationId && selectedReceiptId === linkedConfirmationId) return "签收单不能与买方确认单相同";
    if (needsConfirmation && (!selectedConfirmation || confirmationId === selectedReceiptId)) return "请选择已审核的买方确认单";
    if (!receiptReason.trim()) return "请填写交付确认依据";
    return "";
  }, [
    confirmationId,
    data,
    effectiveBusy,
    linkedConfirmationId,
    needsConfirmation,
    readOnly,
    selectedReceiptId,
    receiptReason,
    scheduleState,
    selectedConfirmation,
    selectedReceipt,
    session,
    state.error,
  ]);
  const canComplete = !disabledReason;

  async function complete() {
    if (!data || !canComplete || !selectedReceipt) return;
    setBusy("complete");
    setCompletionError("");
    try {
      const result = await productApi.completeDelivery(dealId, {
        base_revision: data.revision,
        document_id: selectedReceipt.id,
        reason: receiptReason.trim(),
        ...(needsConfirmation ? { confirmation_document_id: confirmationId } : {}),
      });
      state.setData(result);
      invalidateApiRead("getSchedule");
      invalidateApiRead("getDeal", dealId);
      invalidateApiRead("getActivity", dealId);
      invalidateApiRead("listDeals");
      onTransition();
    } catch (reason) {
      setCompletionError(errorText(reason));
      if (reason instanceof ApiError && reason.code === "stale_revision") state.retry();
    } finally {
      setBusy(null);
    }
  }

  async function reviewSelectedDocument(decision: ReviewDecision) {
    if (!selectedReceipt || selectedReceipt.review_state !== "pending" || !reviewAllowed || effectiveBusy) return;
    setReviewBusy(true);
    try {
      await onReviewDocument?.(
        selectedReceipt.id,
        decision,
        undefined,
        undefined,
        reviewReason.trim() || undefined,
      );
    } finally {
      setReviewBusy(false);
    }
  }

  const arrivalContent = <section className={styles.arrivalContent} aria-labelledby="delivery-arrival-heading">
    <div className={styles.contentHeading}>
      <div>
        <h3 id="delivery-arrival-heading" className={styles.title}>到货签收</h3>
        <p className={styles.description}>签收单须覆盖本单全部型号及实收数量。</p>
      </div>
      {onUpload ? <button
        type="button"
        className={styles.uploadButton}
        disabled={!uploadAllowed || effectiveBusy}
        onClick={onUpload}
      >＋ 上传 PDF</button> : null}
    </div>

    <div className={styles.fieldGroup}>
      <label htmlFor="delivery-receipt">签收文件</label>
      <select
        id="delivery-receipt"
        className={fieldClass()}
        value={selectedReceiptId}
        disabled={effectiveBusy || readOnly || !canWrite}
        onChange={event => {
          setReceiptId(event.target.value);
          setDismissedReviewDocumentId(reviewDocumentId);
          setCompletionError("");
        }}
      >
        <option value="">选择签收 PDF</option>
        {documents.filter(document => document.id !== linkedConfirmationId && document.id !== selectedConfirmation?.id).map(document => <option key={document.id} value={document.id}>
          {document.title} · {documentStateLabel(document.review_state)}
        </option>)}
      </select>
    </div>

    {selectedReceipt ? <div className={styles.documentMeta}>
      <span>{documentStateLabel(selectedReceipt.review_state)}</span>
      {onDocument ? <button
        type="button"
        className={styles.documentLink}
        onClick={() => onDocument(selectedReceipt.latest_version.id)}
      >下载原文件</button> : null}
    </div> : null}

    {selectedReceipt?.review_state === "pending" ? reviewAllowed ? <div className={styles.reviewTools} aria-label={`复核 ${selectedReceipt.title}`}>
      <label htmlFor="delivery-review-reason">复核备注（可选）</label>
      <textarea
        id="delivery-review-reason"
        className={fieldClass()}
        rows={2}
        maxLength={1000}
        value={reviewReason}
        disabled={effectiveBusy || readOnly || !canReview}
        onChange={event => setReviewReason(event.target.value)}
      />
      <div className={styles.reviewActions}>
        <Button
          type="button"
          className="min-h-8 px-3 py-1.5 text-xs"
          disabled={effectiveBusy}
          onClick={() => void reviewSelectedDocument("accept")}
        ><Icon name="check" size={14} />采纳文件</Button>
        <Button
          type="button"
          tone="danger"
          className="min-h-8 px-3 py-1.5 text-xs"
          disabled={effectiveBusy}
          onClick={() => void reviewSelectedDocument("reject")}
        >拒绝文件</Button>
      </div>
    </div> : <p className={styles.muted}>该文件待有权限的成员复核。</p> : null}
    {selectedReceipt?.review_state === "rejected" ? <p className={styles.muted}>此文件已拒绝，请选择其他签收 PDF。</p> : null}

    {needsConfirmation ? <div className={styles.fieldGroup}>
      <label htmlFor="delivery-confirmation">已审核的买方确认单</label>
      <select
        id="delivery-confirmation"
        className={fieldClass()}
        value={confirmationId}
        disabled={effectiveBusy || readOnly || !canWrite}
        onChange={event => setConfirmationId(event.target.value)}
      >
        <option value="">选择买方确认 PDF</option>
        {acceptedDocuments.filter(document => document.id !== selectedReceiptId).map(document => <option key={document.id} value={document.id}>
          {document.title}
        </option>)}
      </select>
    </div> : null}

    <div className={styles.fieldGroup}>
      <label htmlFor="delivery-reason">交付确认依据</label>
      <textarea
        id="delivery-reason"
        className={fieldClass()}
        rows={2}
        maxLength={500}
        value={receiptReason}
        placeholder="说明已核对的订单、签收数量和日期"
        disabled={effectiveBusy || readOnly || !canWrite}
        onChange={event => setReceiptReason(event.target.value)}
      />
    </div>
  </section>;

  const footer = <footer className={styles.footer} aria-label="交付完成">
    <Button
      type="button"
      className={styles.confirmButton}
      disabled={!canComplete}
      onClick={() => void complete()}
    >确认交付完成</Button>
    {disabledReason ? <span className={styles.disabledReason}>{disabledReason}</span> : null}
    {completionError ? <p className={styles.error} role="alert">{completionError}</p> : null}
    {!completionError && state.error ? <p className={styles.error} role="alert">{state.error}</p> : null}
  </footer>;

  return children({ arrivalContent, footer });
}
