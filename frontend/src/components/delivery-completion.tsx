"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";

import { useSession } from "@/components/app-shell";
import { ActionHint } from "@/components/action-hint";
import { Button, fieldClass, Icon } from "@/components/ui";
import type { components } from "@/lib/generated/api";
import { ApiError, invalidateApiRead, productApi } from "@/lib/product-api/client";
import type { DocumentSummary } from "@/lib/product-api/types";
import type { WorkspaceFile } from "@/lib/product-api/workspace-files";
import type { useDeliveryCase } from "@/components/delivery-workspace";

import { DeliveryReceiptPicker } from "./delivery-receipt-picker";

import styles from "./delivery-completion.module.css";

type Schemas = components["schemas"];
type Order = Schemas["ScheduledOrder"];
type DeliveryState = ReturnType<typeof useDeliveryCase>;
type ReviewDecision = "accept" | "reject";

type CompletionSlots = {
  footer: ReactNode;
};

export type DeliveryCompletionProps = {
  dealId: string;
  state: DeliveryState;
  documents: DocumentSummary[];
  orders?: Order[];
  readOnly?: boolean;
  openInitially?: boolean;
  canReview?: boolean;
  canUpload?: boolean;
  reviewDocumentId?: string | null;
  onTransition: () => void;
  onUpload?: () => void;
  onStoredFile?: (file: WorkspaceFile) => Promise<void>;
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

type ArrivalControlsProps = {
  documents: DocumentSummary[];
  selectedReceiptId: string;
  selectedReceipt?: DocumentSummary;
  linkedConfirmationId: string | null;
  confirmationId: string;
  selectedConfirmationId?: string;
  needsConfirmation: boolean;
  receiptReason: string;
  reviewReason: string;
  canWrite: boolean;
  reviewAllowed: boolean;
  uploadAllowed: boolean;
  readOnly: boolean;
  effectiveBusy: boolean;
  reviewBusy: boolean;
  onSelectReceipt: (documentId: string) => void;
  onConfirmationChange: (documentId: string) => void;
  onReceiptReasonChange: (value: string) => void;
  onReviewReasonChange: (value: string) => void;
  onReview: (decision: ReviewDecision) => void;
  onUpload?: () => void;
  onStoredFile?: (file: WorkspaceFile) => Promise<void>;
  onDocument?: (versionId: string) => void;
};

function ArrivalControls({
  documents,
  selectedReceiptId,
  selectedReceipt,
  linkedConfirmationId,
  confirmationId,
  selectedConfirmationId,
  needsConfirmation,
  receiptReason,
  reviewReason,
  canWrite,
  reviewAllowed,
  uploadAllowed,
  readOnly,
  effectiveBusy,
  reviewBusy,
  onSelectReceipt,
  onConfirmationChange,
  onReceiptReasonChange,
  onReviewReasonChange,
  onReview,
  onUpload,
  onStoredFile,
  onDocument,
}: ArrivalControlsProps) {
  const receiptFileName = selectedReceipt?.title || selectedReceipt?.latest_version.file_name || "未选择签收文件";

  return <section className={styles.arrivalContent} aria-labelledby="delivery-arrival-heading">
    <div className={styles.contentHeading}>
      <div className={styles.titleLine}>
        <h3 id="delivery-arrival-heading" className={styles.title}>到货签收</h3>
        <p className={styles.description}>签收单须覆盖本单全部型号及实收数量。</p>
      </div>
    </div>

    <div className={styles.documentMeta} aria-label="当前签收文件">
      <Icon name="file" size={15} />
      <span className={styles.documentName}>{receiptFileName}</span>
      {selectedReceipt ? <span>{documentStateLabel(selectedReceipt.review_state)}</span> : null}
      {selectedReceipt && onDocument ? <button
        type="button"
        className={styles.documentLink}
        disabled={effectiveBusy}
        onClick={() => onDocument(selectedReceipt.latest_version.id)}
      >下载原文件</button> : null}
    </div>

    <div className={styles.editPanel}>
      <DeliveryReceiptPicker
        documents={documents}
        selectedReceiptId={selectedReceiptId}
        confirmationDocumentId={linkedConfirmationId}
        selectedConfirmationId={selectedConfirmationId}
        canSelectExisting={canWrite}
        uploadAllowed={uploadAllowed}
        disabled={effectiveBusy || readOnly}
        onSelectExisting={onSelectReceipt}
        onUpload={onUpload}
        onStoredFile={onStoredFile}
      />

      {selectedReceipt?.review_state === "pending" ? reviewAllowed ? <div className={styles.reviewTools} aria-label={`复核 ${selectedReceipt.title}`}>
        <label htmlFor="delivery-review-reason">复核备注（可选）</label>
        <textarea
          id="delivery-review-reason"
          className={fieldClass()}
          rows={2}
          maxLength={1000}
          value={reviewReason}
          disabled={effectiveBusy || readOnly || !reviewAllowed}
          onChange={event => onReviewReasonChange(event.target.value)}
        />
        <div className={styles.reviewActions}>
          <Button
            type="button"
            className="min-h-8 px-3 py-1.5 text-xs"
            disabled={effectiveBusy || reviewBusy}
            onClick={() => onReview("accept")}
          ><Icon name="check" size={14} />采纳文件</Button>
          <Button
            type="button"
            tone="danger"
            className="min-h-8 px-3 py-1.5 text-xs"
            disabled={effectiveBusy || reviewBusy}
            onClick={() => onReview("reject")}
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
          onChange={event => onConfirmationChange(event.target.value)}
        >
          <option value="">选择买方确认 PDF</option>
          {documents.filter(document => document.review_state === "accepted" && document.id !== selectedReceiptId).map(document => <option key={document.id} value={document.id}>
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
          onChange={event => onReceiptReasonChange(event.target.value)}
        />
      </div>

    </div>
  </section>;
}

export function DeliveryCompletion({
  dealId,
  state,
  documents,
  orders,
  readOnly = false,
  openInitially = false,
  canReview = false,
  canUpload = false,
  reviewDocumentId = null,
  onTransition,
  onUpload,
  onStoredFile,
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
  const [reviewOpen, setReviewOpen] = useState(openInitially);

  const data = state.data;
  const canWrite = !readOnly && Boolean(session?.capabilities.includes("deal_write"));
  const uploadAllowed = canWrite && canUpload;
  const reviewAllowed = !readOnly && canReview && Boolean(onReviewDocument);
  const dealOrders = useMemo(
    () => (orders ?? []).filter(order => order.deal_id === dealId),
    [dealId, orders],
  );
  const receiptDocuments = useMemo(() => {
    const quoteIds = new Set((data?.record.sales_offers ?? []).flatMap(offer => Object.values(offer.documents)));
    if (data?.record.external_quote_document_id) quoteIds.add(data.record.external_quote_document_id);
    if (data?.record.order?.quotation_document_id) quoteIds.add(data.record.order.quotation_document_id);
    if (data?.record.order?.signed_quotation_document_id) quoteIds.add(data.record.order.signed_quotation_document_id);
    return documents.filter(document => !quoteIds.has(document.id));
  }, [data, documents]);
  const acceptedDocuments = receiptDocuments.filter(document => document.review_state === "accepted");
  const selectedReceiptId = reviewDocumentId
    && reviewDocumentId !== dismissedReviewDocumentId
    && receiptDocuments.some(document => document.id === reviewDocumentId)
    ? reviewDocumentId
    : receiptId;
  const selectedReceipt = receiptDocuments.find(document => document.id === selectedReceiptId);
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
    if ([data.record, ...(data.record.releases ?? [])].some(plan => plan.actual?.inspection?.outcome === "failed"))
      return "请先处理未通过的验收";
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

  const arrivalContent = <ArrivalControls
    documents={receiptDocuments}
    selectedReceiptId={selectedReceiptId}
    selectedReceipt={selectedReceipt}
    linkedConfirmationId={linkedConfirmationId}
    confirmationId={confirmationId}
    selectedConfirmationId={selectedConfirmation?.id}
    needsConfirmation={needsConfirmation}
    receiptReason={receiptReason}
    reviewReason={reviewReason}
    canWrite={canWrite}
    reviewAllowed={reviewAllowed}
    uploadAllowed={uploadAllowed}
    readOnly={readOnly}
    effectiveBusy={effectiveBusy}
    reviewBusy={reviewBusy}
    onSelectReceipt={documentId => {
      setReceiptId(documentId);
      setDismissedReviewDocumentId(reviewDocumentId);
      setCompletionError("");
    }}
    onConfirmationChange={value => {
      setConfirmationId(value);
      setCompletionError("");
    }}
    onReceiptReasonChange={value => {
      setReceiptReason(value);
      setCompletionError("");
    }}
    onReviewReasonChange={setReviewReason}
    onReview={decision => { void reviewSelectedDocument(decision); }}
    onUpload={onUpload}
    onStoredFile={onStoredFile}
    onDocument={onDocument}
  />;

  const footer = <footer className={styles.footer} aria-label="交付完成">
    {reviewOpen ? <>
      {arrivalContent}
      {disabledReason && <p role="status">{disabledReason}</p>}
      <ActionHint label="确认交付完成" reason={disabledReason}>
        <Button type="button" className={styles.confirmButton} disabled={!canComplete}
          onClick={() => void complete()}>确认交付完成</Button>
      </ActionHint>
      <Button type="button" tone="quiet" disabled={effectiveBusy} onClick={() => setReviewOpen(false)}>取消</Button>
      {completionError && <p className={styles.error} role="alert">{completionError}</p>}
    </> : <Button type="button" disabled={readOnly} onClick={() => setReviewOpen(true)}>核对并完成交付</Button>}
    {!completionError && state.error && <p className={styles.error} role="alert">{state.error}</p>}
  </footer>;

  return children({ footer });
}
