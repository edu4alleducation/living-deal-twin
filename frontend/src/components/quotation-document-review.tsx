"use client";

import { useRef, useState } from "react";

import { ShipmentTradeReview } from "@/components/delivery-workspace";
import { Button, fieldClass } from "@/components/ui";
import type { components } from "@/lib/generated/api";
import { ApiError, productApi } from "@/lib/product-api/client";

import styles from "./quotation-document-review.module.css";

type Schemas = components["schemas"];
type DeliveryCase = Schemas["DeliveryCase"];

const labels: Record<Schemas["TradeReviewItem"]["key"], string> = {
  counterparty_identity: "买方身份资料",
  market_export: "出口贸易资料",
  market_import: "进口贸易资料",
};

const missingDocumentInstructions: Record<Schemas["TradeReviewItem"]["key"], string> = {
  counterparty_identity: "请上传包含买方法定名称、注册地及登记编号或 LEI 的登记资料。",
  market_export: "请上传注明本批货物、商品编码及出口申报责任方的书面资料。",
  market_import: "请上传注明本批货物、商品编码及进口申报责任方的书面资料。",
};

function errorText(error: unknown) {
  return error instanceof ApiError ? error.message : "暂时无法更新，请重试。";
}

export type QuotationDocumentReviewProps = {
  item: Schemas["TradeReviewItem"];
  dealId: string;
  revision: number;
  canUpload: boolean;
  canReview: boolean;
  onEvidence: (id: string) => void;
  onChange: (result: DeliveryCase) => void;
};

export function QuotationDocumentReview({ item, dealId, revision, canUpload, canReview, onEvidence, onChange }: QuotationDocumentReviewProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [registrationNumber, setRegistrationNumber] = useState("");
  const [reason, setReason] = useState("");
  const [expires, setExpires] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const buyerIdentity = item.key === "counterparty_identity";
  const label = labels[item.key];
  const documentId = item.document_id;

  async function run(action: () => Promise<DeliveryCase>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      onChange(await action());
      setRegistrationNumber("");
      setReason("");
      setExpires("");
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  function decide(decision: "accept" | "reject") {
    if (!canReview || !documentId || busy || !reason.trim()) return;
    void run(() => productApi.decideTradeEvidence(dealId, item.key, {
      base_revision: revision,
      document_id: documentId,
      decision,
      reason: reason.trim(),
      registration_number: decision === "accept" ? registrationNumber.trim() : undefined,
      valid_until: decision === "accept" && expires ? `${expires}T23:59:59+08:00` : undefined,
    }));
  }

  function upload(file: File) {
    if (!canUpload || busy) return;
    void run(() => productApi.submitTradeEvidence(dealId, item.key, revision, file));
  }

  return <div className={styles.documentReview}>
    {!documentId ? <div className={styles.missingDocument}>
      <p>{missingDocumentInstructions[item.key]}</p>
      {canUpload ? <button type="button" className={styles.uploadButton} disabled={busy} onClick={() => fileInput.current?.click()}>
        + 上传PDF
      </button> : <p className={styles.muted}>请联系有权限的成员上传。</p>}
    </div> : null}
    {documentId ? <>
      <div className={styles.documentMeta}>
        {buyerIdentity ? <button type="button" className={styles.documentLink} onClick={() => onEvidence(documentId)}>
          {item.filename || `查看${label}`}
        </button> : null}
        {canUpload ? <button type="button" className={styles.replaceButton} disabled={busy} onClick={() => fileInput.current?.click()}>
          替换PDF
        </button> : null}
      </div>
      {item.key !== "counterparty_identity" ? <div className={styles.preview}>
        <ShipmentTradeReview key={documentId} dealId={dealId} check={item.key} documentId={documentId} filename={item.filename} busy={busy}
          onApprove={canReview && item.status !== "met" ? () => {
            void run(() => productApi.decideTradeEvidence(dealId, item.key, {
              base_revision: revision,
              document_id: documentId,
              decision: "accept",
            }));
          } : undefined} onReject={canReview && item.status !== "met" ? reason => {
            void run(() => productApi.decideTradeEvidence(dealId, item.key, {
              base_revision: revision, document_id: documentId, decision: "reject", reason,
            }));
          } : undefined} />
      </div> : null}
    </> : null}
    {buyerIdentity && documentId && canReview && item.status !== "met" ? <form className={styles.reviewForm} onSubmit={event => { event.preventDefault(); decide("accept"); }}>
      <label>资料中的登记编号或 LEI
        <input className={fieldClass()} maxLength={80} value={registrationNumber} onChange={event => setRegistrationNumber(event.target.value)} />
      </label>
      <label>核对依据与结论
        <textarea className={fieldClass()} rows={2} maxLength={500} value={reason}
          placeholder="记录登记机关、法定名称、登记地及核对依据"
          onChange={event => setReason(event.target.value)} />
      </label>
      <label>有效期（选填，北京时间）
        <input className={fieldClass()} type="date" value={expires} onChange={event => setExpires(event.target.value)} />
      </label>
      <div className={styles.reviewActions}>
        <Button type="submit" disabled={busy || !reason.trim() || !registrationNumber.trim()}>复核通过</Button>
        <Button type="button" tone="quiet" disabled={busy || !reason.trim()} onClick={() => decide("reject")}>复核未通过</Button>
      </div>
    </form> : null}
    <input ref={fileInput} className={styles.fileInput} type="file" accept=".pdf,application/pdf" disabled={busy || !canUpload}
      aria-label={`上传${label} PDF`} onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) upload(file);
      }} />
    {busy ? <p className={styles.notice} role="status">正在提交…</p> : null}
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
  </div>;
}
