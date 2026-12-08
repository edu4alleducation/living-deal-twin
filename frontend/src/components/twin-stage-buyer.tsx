"use client";

import { workspaceApiPath } from "@/lib/guest-preview";

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ChangeEvent, type FormEvent } from "react";

import { IssuedQuotePreview } from "./twin-stage-quote";
import { GuidedDealReply } from "./guided-deal-reply";

import { Button, Icon } from "./ui";
import { useSession } from "./app-shell";
import handoverStyles from "./twin-stage-handover.module.css";
import styles from "./twin-stage-buyer-preview.module.css";
import type { components } from "@/lib/generated/api";
import { ApiError, invalidateApiRead, productApi } from "@/lib/product-api/client";
import type { DealDetail } from "@/lib/product-api/types";
import type { WorkspaceFile } from "@/lib/product-api/workspace-files";
import { quotationReferenceFromIssue, type QuotationReference } from "@/lib/twin-stage-quotation-reference";

type Schemas = components["schemas"];
type Delivery = Schemas["DeliveryCase"];
type Offer = Schemas["SalesOffer"];
type WorkspaceOption = { file: WorkspaceFile; path: string[] };

export type TwinBuyerStageProps = {
  deal: DealDetail;
  data: Delivery;
  canEdit: boolean;
  onChanged: (data: Delivery) => void;
  onProceed: () => void;
  quotation?: QuotationReference | null;
  guided?: boolean;
  split?: boolean;
  onWorkflowPending?: (pending: boolean) => void;
  onShowReply?: () => void;
  incomingProof?: { id: string; acceptedOn: string | null };
};

type WorkspaceDocument = {
  id: string;
  name: string;
  detail: string;
};

type SelectedDocument = {
  id: string;
  name: string;
  detail: string;
  source: "local" | "workspace";
  acceptedOn?: string | null;
};

type BuyerConfirmationRecord = {
  date: string;
  confirmationDocument: SelectedDocument | null;
  recordedAt: string;
};

type BuyerDraft = Pick<BuyerConfirmationRecord, "date" | "confirmationDocument">;

function draftEventName(key: string) {
  return `buyer-confirmation-draft-changed:${key}`;
}

function subscribeDraft(key: string, listener: () => void) {
  const eventName = draftEventName(key);
  const onStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) listener();
  };
  const onDraftChanged = () => listener();
  window.addEventListener("storage", onStorage);
  window.addEventListener(eventName, onDraftChanged);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(eventName, onDraftChanged);
  };
}

function draftSnapshot(key: string) {
  try { return window.sessionStorage.getItem(key) ?? ""; }
  catch { return ""; }
}

function emptyDraftSnapshot() { return ""; }

function readDraft(snapshot: string): BuyerDraft | null {
  if (!snapshot) return null;
  try {
    const draft = JSON.parse(snapshot) as Partial<BuyerDraft>;
    if (typeof draft.date !== "string") return null;
    const document = draft.confirmationDocument;
    return {
      date: draft.date,
      confirmationDocument: document && typeof document.id === "string" && typeof document.name === "string" ? document : null,
    };
  } catch { return null; }
}

function documentFileName(document: { title: string; latest_version: { file_name: string } }) {
  return document.title || document.latest_version.file_name;
}

function documentHref(dealId: string, documentId: string) {
  return workspaceApiPath(`/deals/${encodeURIComponent(dealId)}/documents/${encodeURIComponent(documentId)}/file`);
}

function formatRecordedAt(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(date);
}

function formatCompactDate(value: string | null | undefined) {
  return value || "未填写";
}

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function selectedDocumentFromDeal(deal: DealDetail, documentId: string | null | undefined): SelectedDocument | null {
  if (!documentId) return null;
  const document = deal.documents.find(item => item.id === documentId);
  if (!document) return { id: documentId, name: "已关联的确认文件", detail: "本商机文件", source: "workspace" };
  return { id: document.id, name: documentFileName(document), detail: "本商机文件 · 已审核", source: "workspace" };
}

async function waitForUpload(jobId: string) {
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const job = await productApi.getJob(jobId);
    if (job.status === "needs_review" || job.status === "succeeded") return job;
    if (job.status === "failed") throw new ApiError(422, job.error_code ?? "upload_failed", job.error ?? "文件处理未能完成，请重试。");
    await new Promise<void>(resolve => window.setTimeout(resolve, 700));
  }
  throw new ApiError(408, "upload_pending", "文件仍在后台处理，请稍后刷新商机文件。");
}

async function walkWorkspaceFiles(folderId: string | undefined, path: string[], seen: Set<string>, output: WorkspaceOption[]) {
  const listing = await productApi.listWorkspaceFiles(folderId);
  for (const file of listing.files) {
    if (/\.pdf$/i.test(file.filename) && !seen.has(file.id)) {
      seen.add(file.id);
      output.push({ file, path });
    }
  }
  await Promise.all(listing.folders.map(folder => walkWorkspaceFiles(folder.id, [...path, folder.name], seen, output)));
}

function QuoteCard({ quotation }: { quotation: QuotationReference | null }) {
  const [documentsOpen, setDocumentsOpen] = useState(false);
  const quotationControl = useRef<HTMLDivElement>(null);
  const quotationTrigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!documentsOpen) return;
    const firstOption = quotationControl.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
    firstOption?.focus();
    function handlePointerDown(event: PointerEvent) {
      if (!(event.target instanceof Node) || !quotationControl.current?.contains(event.target)) setDocumentsOpen(false);
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setDocumentsOpen(false);
      quotationTrigger.current?.focus();
    }
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [documentsOpen]);

  function openDocument(document?: QuotationReference["documents"][number]) {
    setDocumentsOpen(false);
    quotationTrigger.current?.focus();
    if (!document?.url) return;
    window.open(document.url, "_blank", "noopener,noreferrer");
  }

  return <aside className={styles.quoteCard} aria-labelledby="buyer-stage-quote-heading">
    <header className={styles.quoteHeader}>
      <div>
        <span className={styles.eyebrow}>报价编号</span>
        <h3 id="buyer-stage-quote-heading">{quotation?.reference ?? ""}</h3>
      </div>
      {quotation ? <div ref={quotationControl} className={styles.quotationControl}>
        <button
          ref={quotationTrigger}
          type="button"
          className={styles.quotationLink}
          aria-label="查看报价原文"
          aria-haspopup={quotation.documents.length > 1 ? "menu" : undefined}
          aria-expanded={quotation.documents.length > 1 ? documentsOpen : undefined}
          onClick={() => quotation.documents.length > 1 ? setDocumentsOpen(current => !current) : openDocument(quotation.documents[0])}
        >
          <span>查看报价原文</span>
          <Icon name={quotation.documents.length > 1 ? "chevron" : "external"} size={14} />
        </button>
        {quotation.documents.length > 1 && documentsOpen ? <div className={styles.quotationDocuments} role="menu" aria-label="选择报价原文语言" onKeyDown={event => {
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
          const index = options.findIndex(option => option === document.activeElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
          options[next]?.focus();
        }}>
          {quotation.documents.map(document => <button key={`${document.id}-${document.language}`} type="button" className={styles.quotationDocumentOption} role="menuitem" onClick={() => openDocument(document)}><strong>{document.language}</strong><span>{document.label}</span></button>)}
        </div> : null}
      </div> : null}
    </header>

    {quotation ? <div className={styles.cardBody}>
      <section className={styles.quoteSection} aria-labelledby="buyer-stage-quote-information-heading">
        <h4 id="buyer-stage-quote-information-heading">报价信息</h4>
        <dl className={styles.quoteMeta}>
          <div className={styles.quoteMetaBuyer}><dt>买方</dt><dd>{quotation.buyer}</dd></div>
          <div><dt>报价日期</dt><dd>{quotation.issuedOn}</dd></div>
          {quotation.validTo ? <div><dt>有效期至</dt><dd>{quotation.validTo}</dd></div> : null}
        </dl>
      </section>

      <section className={styles.quoteSection} aria-labelledby="buyer-stage-quote-details-heading">
        <h4 id="buyer-stage-quote-details-heading">报价明细</h4>
        <table className={styles.quoteTable} aria-labelledby="buyer-stage-quote-details-heading">
          <colgroup><col className={styles.quoteColumnItem} /><col className={styles.quoteColumnQuantity} /><col className={styles.quoteColumnPrice} /><col className={styles.quoteColumnAmount} /></colgroup>
          <thead><tr><th scope="col">型号与配置</th><th scope="col">数量</th><th scope="col">未税单价</th><th scope="col">未税金额</th></tr></thead>
          <tbody>{quotation.lines.map((line, index) => <tr key={`${line.sku}-${index}`}>
            <td className={styles.quoteCellItem}><strong>{line.sku}</strong>{line.description ? <span className={styles.quoteDescription}>{line.description}</span> : null}</td>
            <td className={styles.quoteCellQuantity}>{line.quantity}</td><td className={styles.quoteCellPrice}>{quotation.currency} {line.unitPrice}</td><td className={styles.quoteCellAmount}>{quotation.currency} {line.lineTotal}</td>
          </tr>)}</tbody>
          <tfoot>
            {quotation.freightCharge !== null && <>
              <tr><th scope="row" colSpan={2}>货品小计</th><td className={styles.quoteCellAmount} colSpan={2}>{quotation.currency} {quotation.equipmentSubtotal}</td></tr>
              <tr><th scope="row" colSpan={2}>运费</th><td className={styles.quoteCellAmount} colSpan={2}>{quotation.currency} {quotation.freightCharge}</td></tr>
            </>}
            <tr><th scope="row" colSpan={2}>未税合计</th><td className={styles.quoteCellAmount} colSpan={2}><strong>{quotation.currency} {quotation.total}</strong></td></tr>
          </tfoot>
        </table>
      </section>

      <section className={styles.quoteSection} aria-labelledby="buyer-stage-quote-terms-heading">
        <h4 id="buyer-stage-quote-terms-heading">商务条款</h4>
        <dl className={styles.quoteFacts}><div><dt>交货</dt><dd>{quotation.delivery}</dd></div><div><dt>付款</dt><dd>{quotation.payment}</dd></div></dl>
        {quotation.notes.length ? <details className={styles.quotationNotes}><summary>备注</summary><div>{quotation.notes.map((note, index) => <p key={`${index}-${note}`}>{note}</p>)}</div></details> : null}
      </section>
    </div> : <div className={styles.cardBody}><p className={styles.documentHint}>报价尚未签发。</p></div>}
  </aside>;
}

function DocumentPicker({
  title,
  hint,
  documents,
  workspaceOptions,
  workspaceLoading,
  workspaceError,
  selected,
  canEdit,
  uploadSource,
  onUploadSourceChange,
  onReadDate,
  onLoadWorkspace,
  onSelectWorkspace,
  onUploadFile,
  onChange,
}: {
  title: string;
  hint: string;
  documents: WorkspaceDocument[];
  workspaceOptions: WorkspaceOption[];
  workspaceLoading: boolean;
  workspaceError: string;
  selected: SelectedDocument | null;
  canEdit: boolean;
  uploadSource: SelectedDocument["source"] | null;
  onUploadSourceChange: (source: SelectedDocument["source"] | null) => void;
  onReadDate: (document: SelectedDocument) => Promise<SelectedDocument>;
  onLoadWorkspace: () => void;
  onSelectWorkspace: (file: WorkspaceFile) => Promise<SelectedDocument>;
  onUploadFile: (file: File) => Promise<SelectedDocument>;
  onChange: (document: SelectedDocument | null) => void;
}) {
  const pickerId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [listOpen, setListOpen] = useState(false);
  const [pickerError, setPickerError] = useState("");
  const busy = uploadSource !== null;
  const listId = `${pickerId}-workspace-list`;

  async function selectDocument(source: SelectedDocument["source"], load: () => Promise<SelectedDocument>) {
    if (!canEdit || busy) return;
    onUploadSourceChange(source);
    setPickerError("");
    setListOpen(false);
    try {
      onChange(await onReadDate(await load()));
    } catch (reason) {
      setPickerError(apiMessage(reason, source === "local" ? "文件上传未能完成，请重试。" : "工作区文件未能添加，请重试。"));
    } finally {
      onUploadSourceChange(null);
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void selectDocument("local", () => onUploadFile(file));
  }

  return <fieldset className={styles.documentPicker} aria-busy={busy}>
    <legend className={styles.documentLegend}><span>{title}</span><span className={styles.requiredMark} aria-label="必填">*</span></legend>
    <p className={styles.documentHint}>{hint}</p>
    <div className={styles.documentActions}>
      <button type="button" data-workflow-target={!selected ? "" : undefined} className={styles.documentAction} disabled={!canEdit || busy} onClick={() => fileInput.current?.click()}><Icon name="upload" size={15} />{uploadSource === "local" ? "上传中…" : "上传本地文件"}</button>
      <button type="button" className={styles.documentAction} disabled={!canEdit || busy} aria-expanded={listOpen} aria-controls={listId} onClick={() => { setListOpen(current => !current); onLoadWorkspace(); }}><Icon name="file" size={15} />{uploadSource === "workspace" ? "处理中…" : "从工作区选择"}</button>
    </div>
    {listOpen ? <div id={listId} className={styles.workspaceList} role="listbox" aria-label={`${title}可选工作区文档`}>
      <div className={styles.workspaceListHeading}>本商机文件</div>
      {documents.map(document => <button key={document.id} type="button" role="option" aria-selected={selected?.id === document.id} className={`${styles.workspaceOption} ${selected?.id === document.id ? styles.workspaceOptionSelected : ""}`} disabled={!canEdit || busy} onClick={() => void selectDocument("workspace", async () => ({ ...document, source: "workspace" }))}>
        <Icon name="file" size={15} /><span><strong>{document.name}</strong><small>{document.detail}</small></span>{selected?.id === document.id ? <Icon name="check" size={14} /> : null}
      </button>)}
      <div className={styles.workspaceListHeading}>知球文件库</div>
      {workspaceLoading ? <span className={styles.workspaceListHeading}>正在读取文件…</span> : null}
      {!workspaceLoading && workspaceOptions.map(option => <button key={option.file.id} type="button" role="option" aria-selected={false} className={styles.workspaceOption} disabled={!canEdit || busy} onClick={() => void selectDocument("workspace", () => onSelectWorkspace(option.file))}>
        <Icon name="file" size={15} /><span><strong>{option.file.filename}</strong><small>{option.path.length ? option.path.join(" / ") : "工作区文件"}</small></span>
      </button>)}
      {!workspaceLoading && !workspaceOptions.length ? <span className={styles.workspaceListHeading}>此位置没有可用的 PDF 文件。</span> : null}
    </div> : null}
    {workspaceError ? <p className={styles.documentError} role="alert">{workspaceError}</p> : null}
    {pickerError ? <p className={styles.documentError} role="alert">{pickerError}</p> : null}
    {selected ? <div className={styles.selectedDocument} role="status"><span className={styles.selectedDocumentIcon}><Icon name="file" size={15} /></span><span className={styles.selectedDocumentText}><strong>{selected.name}</strong><small>{selected.detail}</small></span><button type="button" className={styles.removeDocument} disabled={busy || !canEdit} aria-label={`移除${selected.name}`} onClick={() => onChange(null)}><Icon name="close" size={14} /></button></div> : null}
    <input ref={fileInput} className={styles.fileInput} type="file" accept="application/pdf,.pdf" aria-label={`上传${title}`} disabled={!canEdit || busy} onChange={handleFileChange} />
  </fieldset>;
}

function ConfirmationSummary({ dealId, record, quotation }: { dealId: string; record: BuyerConfirmationRecord; quotation: QuotationReference | null }) {
  return <section className={styles.formCard} aria-labelledby="buyer-stage-summary-heading">
    <header className={styles.summaryHeader}>
      <div><span className={handoverStyles.approvedPill}><Icon name="check" size={14} />已记录买方接受</span><h3 id="buyer-stage-summary-heading">接受摘要</h3></div>
    </header>
    <div className={styles.cardBody}><dl className={styles.summaryFacts}>
      <div><dt>买方确认日期</dt><dd>{formatCompactDate(record.date)}</dd></div>
      <div><dt>接受确认文件</dt><dd>{record.confirmationDocument
        ? <a className="underline underline-offset-2" href={documentHref(dealId, record.confirmationDocument.id)} target="_blank" rel="noreferrer">{record.confirmationDocument.name}</a>
        : "未附加"}</dd></div>
      <div><dt>报价引用</dt><dd>{quotation?.reference ?? ""}</dd></div>
      <div><dt>记录时间</dt><dd>{record.recordedAt}</dd></div>
    </dl></div>
  </section>;
}

export function TwinBuyerStage({ deal, data, canEdit, onChanged, onProceed, quotation, guided, onShowReply, incomingProof, split, onWorkflowPending }: TwinBuyerStageProps) {
  const formId = useId();
  const { session } = useSession();
  const revisionRef = useRef(data.revision);
  const [localData, setLocalData] = useState<Delivery | null>(null);
  const [draft, setDraft] = useState<BuyerDraft | null>(null);
  const [editing, setEditing] = useState(!Boolean(data.record.order));
  const [saveStatus, setSaveStatus] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploadSource, setUploadSource] = useState<SelectedDocument["source"] | null>(null);
  const [workspaceOptions, setWorkspaceOptions] = useState<WorkspaceOption[]>([]);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [workspaceError, setWorkspaceError] = useState("");
  const [quoteOffer, setQuoteOffer] = useState<Offer | null>(null);
  const draftStorageKey = `twin-stage-buyer-confirmation-draft:${deal.id}`;
  const storedDraft = useSyncExternalStore(
    useCallback(listener => subscribeDraft(draftStorageKey, listener), [draftStorageKey]),
    useCallback(() => draftSnapshot(draftStorageKey), [draftStorageKey]),
    emptyDraftSnapshot,
  );

  const liveData = localData && localData.revision >= data.revision ? localData : data;
  const latestIssue = liveData.record.sales_offers?.at(-1);
  const externalQuotationDocumentId = liveData.record.external_quote_document_id ?? null;
  const externalQuotationDocument = externalQuotationDocumentId
    ? deal.documents.find(document => document.id === externalQuotationDocumentId)
    : undefined;

  useEffect(() => {
    if (quotation || !latestIssue) return;
    let active = true;
    productApi.getSellerQuote(deal.id).then(result => { if (active) setQuoteOffer(result); }).catch(() => undefined);
    return () => { active = false; };
  }, [deal.id, latestIssue, quotation]);

  const resolvedQuotation = (() => {
    if (quotation) {
      return {
        ...quotation,
        documents: quotation.documents.map(document => ({ ...document, url: document.url ?? documentHref(deal.id, document.id) })),
      };
    }
    if (!latestIssue) return null;
    const urls = Object.fromEntries(Object.values(latestIssue.documents).map(id => [id, documentHref(deal.id, id)]));
    return quotationReferenceFromIssue(quoteOffer?.buyer ?? "", latestIssue, urls);
  })();

  const externalQuotation = externalQuotationDocument ? {
    reference: documentFileName(externalQuotationDocument),
    buyer: "",
    issuedOn: "见报价原文",
    validTo: null,
    currency: "",
    lines: [],
    equipmentSubtotal: "见报价原文",
    freightCharge: null,
    total: "见报价原文",
    payment: "见报价原文",
    delivery: "见报价原文",
    notes: [],
    documents: [{
      id: externalQuotationDocument.id,
      language: "",
      label: "PDF 原文",
      url: documentHref(deal.id, externalQuotationDocument.id),
    }],
  } satisfies QuotationReference : null;

  const displayedQuotation = externalQuotationDocumentId ? externalQuotation : resolvedQuotation;

  const confirmationDocuments: WorkspaceDocument[] = deal.documents
    .filter(document => document.review_state === "accepted")
    .map(document => ({ id: document.id, name: documentFileName(document), detail: "本商机文件 · 已审核" }));
  const order = liveData.record.order;
  const orderDocument = selectedDocumentFromDeal(deal, order?.confirmation_document_id);
  const acceptedDocument = selectedDocumentFromDeal(deal, order?.signed_quotation_document_id) ?? orderDocument;
  const incomingDocument = incomingProof && deal.documents.find(document =>
    document.id === incomingProof.id && document.review_state !== "rejected");
  const fromFeishu: SelectedDocument | null = incomingDocument && incomingProof
    ? { id: incomingDocument.id, name: documentFileName(incomingDocument), source: "workspace",
      detail: incomingDocument.review_state === "pending" ? "飞书上传 · 待复核" : "飞书上传 · 已审核",
      acceptedOn: incomingProof.acceptedOn } : null;
  const stored = readDraft(storedDraft);
  const fields = draft ?? stored ?? {
    date: order?.accepted_on ?? fromFeishu?.acceptedOn ?? "",
    confirmationDocument: orderDocument ?? fromFeishu,
  };
  const { date, confirmationDocument } = fields;
  const [returnReason, setReturnReason] = useState<string | null>(null);
  const [returnedProof, setReturnedProof] = useState(false);
  const selectedReview = deal.documents.find(document => document.id === confirmationDocument?.id)?.review_state;
  const needsReview = selectedReview ? selectedReview !== "accepted" : confirmationDocument?.detail.includes("待复核");
  const showSummary = Boolean(order);
  const canEditForm = canEdit && editing && !order && !busy;
  const formCanEdit = canEditForm && uploadSource === null;

  const refreshDelivery = useCallback(async () => {
    invalidateApiRead("getDelivery", deal.id);
    const updated = await productApi.getDelivery(deal.id);
    setLocalData(updated);
    revisionRef.current = updated.revision;
    onChanged(updated);
    return updated;
  }, [deal.id, onChanged]);

  async function uploadFile(file: File, source: "local" | "workspace") {
    if (!canEdit || !editing || order) throw new ApiError(403, "permission_denied", "当前成员没有上传文件的权限。");
    if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) throw new ApiError(422, "upload_invalid", "目前只支持 PDF 文件。");
    try {
      const accepted = await productApi.uploadDocument({ subject: { type: "deal", id: deal.id, base_revision: Math.max(revisionRef.current, liveData.revision) }, file });
      const job = await waitForUpload(accepted.job_id);
      if (!job.document_id) throw new ApiError(422, "file_document_missing", "文件已处理，但暂未生成商机文件，请稍后刷新。");
      await refreshDelivery();
      return { id: job.document_id, name: file.name, detail: job.status === "needs_review" && !split ? "已上传 · 待复核" : "已上传", source } satisfies SelectedDocument;
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "duplicate_document") throw error;
      const { document_id: id, review_state: reviewState } = error.details;
      if (reviewState === "rejected") throw new ApiError(422, "confirmation_document_rejected", "此文件已被拒绝，请上传更正后的确认文件。");
      if (typeof id !== "string" || (reviewState !== "accepted" && reviewState !== "pending")) throw error;
      await refreshDelivery();
      return { id, name: file.name, detail: reviewState === "pending" ? split ? "已上传" : "已上传 · 待复核" : "本商机文件 · 已审核", source } satisfies SelectedDocument;
    }
  }

  async function loadWorkspaceOptions() {
    if (workspaceLoading || workspaceOptions.length) return;
    setWorkspaceLoading(true);
    setWorkspaceError("");
    try {
      const output: WorkspaceOption[] = [];
      await walkWorkspaceFiles(undefined, [], new Set<string>(), output);
      setWorkspaceOptions(output);
    } catch (reason) {
      setWorkspaceError(apiMessage(reason, "暂时无法读取工作区文件。"));
    } finally {
      setWorkspaceLoading(false);
    }
  }

  async function selectWorkspaceFile(file: WorkspaceFile) {
    const storedFile = await productApi.readWorkspacePdf(file);
    return uploadFile(storedFile, "workspace");
  }

  async function readAcceptanceDate(document: SelectedDocument) {
    try {
      const result = await productApi.getBuyerAcceptanceDate(deal.id, document.id);
      return { ...document, acceptedOn: result.accepted_on };
    } catch {
      return { ...document, acceptedOn: null };
    }
  }

  function persistDraft(next: BuyerDraft) {
    try {
      window.sessionStorage.setItem(draftStorageKey, JSON.stringify(next));
      window.dispatchEvent(new Event(draftEventName(draftStorageKey)));
    } catch {
      // Browser session storage is best effort; backend confirmation remains authoritative.
    }
  }

  function handleSaveDraft() {
    if (!formCanEdit) return;
    const next: BuyerDraft = { date, confirmationDocument };
    persistDraft(next);
    setDraft(next);
    setSaveStatus("草稿已保存");
  }

  async function reviewProof(decision: "accept" | "reject") {
    if (!formCanEdit || !confirmationDocument || !session?.capabilities.includes("fact_review")) return;
    setBusy(true);
    setSubmitError("");
    try {
      const job = await productApi.reviewDealDocument(deal.id, confirmationDocument.id,
        Math.max(revisionRef.current, liveData.revision), decision, undefined, undefined,
        decision === "accept" ? "已核对买方确认文件" : returnReason?.trim());
      await waitForUpload(job.job_id);
      await refreshDelivery();
      if (decision === "reject") {
        handleDocumentChange(null);
        setReturnedProof(true);
      } else {
        const next = { date, confirmationDocument: { ...confirmationDocument, detail: "本商机文件 · 已审核" } };
        setDraft(next);
        persistDraft(next);
      }
      setReturnReason(null);
      onShowReply?.();
    } catch (reason) {
      setSubmitError(apiMessage(reason, "文件复核未能提交。"));
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!formCanEdit || !confirmationDocument || (guided && needsReview)) return;
    setBusy(true);
    onWorkflowPending?.(true);
    setSubmitError("");
    try {
      const result = await productApi.decideDelivery(deal.id, {
        base_revision: Math.max(revisionRef.current, liveData.revision),
        decision: "confirm_buyer",
        accepted_on: date || undefined,
        confirmation_document_id: confirmationDocument.id,
        quotation_document_id: displayedQuotation?.documents[0]?.id || undefined,
      });
      setLocalData(result);
      revisionRef.current = result.revision;
      onChanged(result);
      setEditing(false);
      setDraft(null);
      setSaveStatus("");
      try {
        window.sessionStorage.removeItem(draftStorageKey);
        window.dispatchEvent(new Event(draftEventName(draftStorageKey)));
      } catch { /* best effort */ }
      if (result.record.order || result.phase === "ongoing") onProceed();
    } catch (reason) {
      setSubmitError(apiMessage(reason, "暂时无法记录买方接受，请重试。"));
    } finally {
      setBusy(false);
      onWorkflowPending?.(false);
    }
  }

  function handleDateChange(value: string) {
    setDraft({ ...fields, date: value });
    setSaveStatus("");
  }

  function handleDocumentChange(document: SelectedDocument | null) {
    const useDocumentDate = !date || date === confirmationDocument?.acceptedOn;
    const next = { date: useDocumentDate ? document?.acceptedOn ?? "" : date, confirmationDocument: document };
    setDraft(next);
    persistDraft(next);
    setSaveStatus("");
    setSubmitError("");
    setReturnReason(null);
    if (document) {
      setReturnedProof(false);
      onShowReply?.();
    }
  }

  const actions = <footer className={styles.sharedFooter}>
        {submitError ? <span className={styles.saveStatus} role="alert" aria-live="polite">{submitError}</span> : saveStatus ? <span className={styles.saveStatus} role="status" aria-live="polite">{saveStatus}</span> : null}
        <div className={styles.actionRow}>
          <Button type="button" tone="quiet" className={styles.secondaryAction} disabled={!formCanEdit} onClick={handleSaveDraft}>保存草稿</Button>
          <Button type="submit" data-workflow-target={confirmationDocument ? "" : undefined} form={`${formId}-form`} className={handoverStyles.handover} disabled={!formCanEdit || !confirmationDocument || Boolean(guided && needsReview)}>{busy ? "正在处理…" : "确认接受，进入交付"}</Button>
        </div>
      </footer>;

  const documentPicker = <DocumentPicker
    title="接受确认文件"
    hint="上传已签署的报价或买方确认文件，也可从工作区选择。"
    documents={confirmationDocuments}
    workspaceOptions={workspaceOptions}
    workspaceLoading={workspaceLoading}
    workspaceError={workspaceError}
    selected={confirmationDocument}
    canEdit={canEditForm}
    uploadSource={uploadSource}
    onUploadSourceChange={setUploadSource}
    onReadDate={readAcceptanceDate}
    onLoadWorkspace={() => { void loadWorkspaceOptions(); }}
    onSelectWorkspace={selectWorkspaceFile}
    onUploadFile={file => uploadFile(file, "local")}
    onChange={handleDocumentChange}
  />;
  const dateField = <>
    <label htmlFor={`${formId}-date`} className={styles.fieldLabel}><span>买方确认日期 <em>选填</em></span><input id={`${formId}-date`} className={styles.field} type="date" value={date} disabled={!formCanEdit} onChange={event => handleDateChange(event.target.value)} /></label>
    {confirmationDocument?.acceptedOn === null && !date ? <p className={styles.documentHint} role="status">未能读取买方签署日期，可手动填写。</p> : null}
  </>;
  const summary = <ConfirmationSummary dealId={deal.id} record={{ date: order?.accepted_on ?? "", confirmationDocument: acceptedDocument, recordedAt: formatRecordedAt(order?.at ?? "") }} quotation={displayedQuotation} />;
  if (guided) return <section className={styles.preview} data-chat aria-label="买方确认">
    <form id={`${formId}-form`} className={styles.guidedForm} onSubmit={event => void handleSubmit(event)}>
      <GuidedDealReply title={showSummary ? "买方已确认" : returnedProof ? "文件已退回，请上传更正件" : "请上传买方签署的文件"}
        guidance={showSummary ? "这是已记录的接受日期与确认文件。" : "请上传已签署的报价或买方确认文件。我会尝试读取签署日期。"}>
        {showSummary ? summary : <>
          {documentPicker}
          {fromFeishu && confirmationDocument?.id !== fromFeishu.id && <Button type="button" tone="quiet"
            disabled={!formCanEdit} onClick={() => handleDocumentChange(fromFeishu)}>使用飞书上传的确认文件</Button>}
          {displayedQuotation && <details className={styles.guidedQuote}><summary>查看报价与商务条款</summary><QuoteCard quotation={displayedQuotation} /></details>}
          {!confirmationDocument && actions}
        </>}
      </GuidedDealReply>
      {!showSummary && confirmationDocument && <GuidedDealReply
        title={confirmationDocument.acceptedOn ? "我读到了签署日期" : "请核对买方确认文件"}
        guidance={needsReview ? "请打开原件，核对文件与当前报价以及签署日期。复核通过后可确认接受。" : "文件已可用于买方确认。请核对签署日期，必要时可手动修改。"}>
        {dateField}
        {needsReview && <div className={styles.documentActions}>
          <a href={documentHref(deal.id, confirmationDocument.id)} target="_blank" rel="noreferrer">查看确认文件 PDF</a>
          {selectedReview !== "rejected" && session?.capabilities.includes("fact_review") && <>
            <Button type="button" tone="quiet" disabled={!formCanEdit} onClick={() => setReturnReason("")}>退回确认文件</Button>
            <Button type="button" disabled={!formCanEdit} onClick={() => void reviewProof("accept")}>复核通过</Button>
          </>}
        </div>}
        {returnReason !== null && <div className={styles.guidedReturn}>
          <label>退回原因<textarea className={styles.field} maxLength={500} value={returnReason} onChange={event => setReturnReason(event.target.value)} /></label>
          <Button type="button" tone="quiet" onClick={() => setReturnReason(null)}>取消</Button>
          <Button type="button" disabled={!returnReason.trim() || !formCanEdit} onClick={() => void reviewProof("reject")}>确认退回</Button>
        </div>}
        {actions}
      </GuidedDealReply>}
    </form>
  </section>;
  const previewDocument = showSummary ? acceptedDocument : confirmationDocument;
  return <section className={styles.preview} aria-labelledby={`${formId}-title`}>
    <h2 id={`${formId}-title`} className="sr-only">买方确认</h2>
    <form id={`${formId}-form`} className={styles.confirmationForm} onSubmit={event => void handleSubmit(event)}>
      <div className={styles.layout} data-confirmed={showSummary || undefined} data-single={split && !previewDocument || undefined}>
        {showSummary ? summary : <section className={styles.formCard} aria-labelledby={`${formId}-form-heading`}>
          <header className={styles.sectionHeading}><div><h3 id={`${formId}-form-heading`}>接受信息</h3></div></header>
          <div className={styles.cardBody}>{documentPicker}{dateField}</div>
        </section>}
        {split ? previewDocument && <IssuedQuotePreview key={previewDocument.id} dealId={deal.id}
          documents={{ en: previewDocument.id }} documentName={previewDocument.name} /> : <QuoteCard quotation={displayedQuotation} />}
      </div>
      {!showSummary && actions}
    </form>
  </section>;
}
