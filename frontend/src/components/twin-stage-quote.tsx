"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent } from "react";

import { Button, Icon } from "./ui";
import { TwinDog } from "./twin-dog";
import { QuoteFreightEditor } from "./quote-freight-editor";
import handoverStyles from "./twin-stage-handover.module.css";
import styles from "./twin-stage-quote-preview.module.css";
import type { components } from "@/lib/generated/api";
import { regionLabel } from "@/lib/display-format";
import { ApiError, invalidateApiRead, productApi } from "@/lib/product-api/client";
import type { DealDetail } from "@/lib/product-api/types";
import type { WorkspaceFile } from "@/lib/product-api/workspace-files";

type Schemas = components["schemas"];
type Offer = Schemas["SalesOffer"];
type Issue = Schemas["SalesIssue"];
type SourceTerms = Schemas["SalesTerms-Output"];
type Line = Schemas["SalesLine-Output"];
type Terms = Omit<SourceTerms, "currency" | "market" | "lines" | "notes" | "validity_days"> & {
  currency: string;
  market: string;
  lines: Line[];
  notes: Record<string, string>;
  validity_days: number;
};
type Delivery = Schemas["DeliveryCase"];

export type TwinQuoteStageProps = {
  deal: DealDetail;
  data: Delivery;
  canEdit: boolean;
  onChanged: (data: Delivery) => void;
  onProceed: () => void;
  onAskAgent: () => void;
};

type QuoteMode = "generate" | "upload";
type PreviewState = "idle" | "loading" | "ready" | "stale" | "error";
type WorkspaceOption = { file: WorkspaceFile; path: string[] };
type UploadSelection = {
  documentId: string;
  fileName: string;
  pdfUrl: string;
  source: "workspace" | "deal";
  detail?: string;
};
type QuoteLayout = {
  pdf: string;
  pages: { src: string; width: number; height: number }[];
  reference: string;
};

const DELIVERY_TERMS: Terms["delivery_term"][] = ["EXW", "FCA", "CPT", "CIP", "DAP", "DPU", "DDP", "FAS", "FOB", "CFR", "CIF"];
const displayLanguages = new Intl.DisplayNames("zh-CN", { type: "language" });
const specialLanguage: Record<string, string> = { "zh-Hans": "简体中文", "zh-Hant": "繁體中文", en: "English", de: "Deutsch" };

function languageLabel(code: string) {
  return specialLanguage[code] ?? displayLanguages.of(code) ?? code;
}

function cloneTerms(value: SourceTerms): Terms {
  return {
    ...value,
    market: value.market ?? "",
    currency: value.currency ?? "",
    lines: (value.lines ?? []).map(line => ({ ...line, description: line.description ?? "" })),
    languages: [...(value.languages ?? [])],
    validity_days: value.validity_days ?? 14,
    notes: { ...(value.notes ?? {}) },
  };
}

function inputTerms(value: Terms): Schemas["SalesTerms-Input"] {
  return {
    market: value.market || null,
    currency: value.currency || null,
    lines: value.lines.map(line => ({ ...line, unit_price: line.unit_price ?? null })),
    languages: [...value.languages],
    validity_days: value.validity_days || null,
    delivery_term: value.delivery_term,
    delivery_place: value.delivery_place,
    deposit_percent: value.deposit_percent,
    balance_due: value.balance_due,
    freight: value.freight ?? null,
    notes: { ...value.notes },
  };
}

function termsKey(value: Terms) {
  return JSON.stringify(inputTerms(value));
}

function formatMoney(value: number | string | null | undefined, currency: string | null | undefined = "") {
  const number = Number(value);
  const amount = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 })
    .format(Number.isFinite(number) ? number : 0);
  return `${currency} ${amount}`.trim();
}

function lineAmount(line: Pick<Line, "unit_price" | "quantity">) {
  return (Number(line.unit_price) || 0) * (Number(line.quantity) || 0);
}

function totalAmount(terms: Pick<Terms, "lines" | "freight">) {
  return terms.lines.reduce((total, line) => total + lineAmount(line), Number(terms.freight?.charge) || 0);
}

function dateLabel(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "numeric", day: "numeric",
  }).format(date) : "—";
}

function documentHref(dealId: string, documentId: string) {
  return `/api/v1/deals/${encodeURIComponent(dealId)}/documents/${encodeURIComponent(documentId)}/file`;
}

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function parseLayout(value: unknown, fallbackReference: string): QuoteLayout {
  if (!value || typeof value !== "object") throw new Error("报价预览响应无效。");
  const payload = value as { pdf?: unknown; pages?: unknown; reference?: unknown };
  if (typeof payload.pdf !== "string" || !Array.isArray(payload.pages) || payload.pages.length === 0) {
    throw new Error("报价预览未返回可显示的 PDF 页面。");
  }
  const pages = payload.pages.map((page, index) => {
    if (!page || typeof page !== "object") throw new Error(`报价预览第 ${index + 1} 页无效。`);
    const item = page as { src?: unknown; width?: unknown; height?: unknown };
    if (typeof item.src !== "string" || typeof item.width !== "number" || typeof item.height !== "number") {
      throw new Error(`报价预览第 ${index + 1} 页无效。`);
    }
    return { src: item.src, width: item.width, height: item.height };
  });
  return { pdf: payload.pdf, pages, reference: typeof payload.reference === "string" && payload.reference ? payload.reference : fallbackReference };
}

function PartySummary({ buyer, seller }: { buyer: string; seller: string }) {
  return <section className={styles.partySummary} aria-label="报价参与方">
    <div><span>买方</span><strong>{buyer}</strong></div>
    <div><span>卖方</span><strong>{seller}</strong></div>
  </section>;
}

function PreviewPanel({
  mode,
  terms,
  reference,
  selectedLanguage,
  preview,
  previewState,
  previewError,
  previewIsCurrent,
  uploadSelection,
  onSelectLanguage,
  onRetry,
}: {
  mode: QuoteMode;
  terms: Terms;
  reference: string;
  selectedLanguage: string;
  preview: QuoteLayout | null;
  previewState: PreviewState;
  previewError: string;
  previewIsCurrent: boolean;
  uploadSelection: UploadSelection | null;
  onSelectLanguage: (language: string) => void;
  onRetry: () => void;
}) {
  const generatedStale = mode === "generate" && preview !== null && !previewIsCurrent;
  const generatedLoading = mode === "generate" && previewState === "loading";
  const previewUrl = mode === "upload" ? uploadSelection?.pdfUrl : previewIsCurrent ? preview?.pdf : undefined;

  return <aside className={styles.previewPanel} aria-label="报价预览">
    <header className={styles.panelHeader}>
      <div><span className={styles.eyebrow}>报价预览</span><h3>{reference}</h3></div>
      <div className={styles.previewLanguages} role="group" aria-label="预览语言">
        {mode === "generate" && terms.languages.map(language => <button key={language} type="button" className={styles.previewLanguage} data-selected={selectedLanguage === language || undefined} aria-pressed={selectedLanguage === language} onClick={() => onSelectLanguage(language)}>{languageLabel(language)}</button>)}
        {previewUrl && <a className={styles.previewOpen} href={previewUrl} target="_blank" rel="noreferrer" aria-label="查看当前报价 PDF 原文" title="查看 PDF 原文"><Icon name="external" size={14} /></a>}
      </div>
    </header>
    <div className={styles.previewBody}>
      {mode === "upload" ? uploadSelection ? <div className={styles.uploadPreview}>
        <div className={styles.uploadPreviewMeta}><Icon name="file" size={18} /><div><strong>{uploadSelection.fileName}</strong><span>{uploadSelection.source === "workspace" ? "工作区文件" : "本商机文件"} · 原始 PDF</span></div></div>
        <iframe className={styles.pdfFrame} title={`${uploadSelection.fileName} PDF 预览`} src={uploadSelection.pdfUrl} />
        <p className={styles.previewCaption}>原始报价 PDF · 需人工复核价格与条款。</p>
      </div> : <div className={styles.previewEmpty}><Icon name="file" size={22} /><strong>选择一个报价 PDF</strong><span>上传或从工作区选择后，在这里查看原始文件。</span></div>
        : previewState === "error" ? <div className={styles.previewError} role="alert"><Icon name="warning" size={20} /><strong>报价预览生成失败</strong><p>{previewError || "暂时无法生成报价 PDF。"}</p><Button type="button" tone="quiet" onClick={onRetry}><Icon name="refresh" size={14} />重试</Button></div>
        : preview ? <div className={styles.paperViewport} data-stale={generatedStale || undefined}>
          {generatedLoading || generatedStale ? <div className={styles.previewNotice} role="status">{generatedLoading ? "正在生成新预览…" : "内容已修改，请重新生成预览"}</div> : null}
          {preview.pages.map((page, index) => <figure key={`${preview.reference}-${index}`} className={styles.paper}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={page.src} alt={`${languageLabel(selectedLanguage)}报价第 ${index + 1} 页`} width={page.width} height={page.height} />
            <figcaption>{index + 1} / {preview.pages.length}</figcaption>
          </figure>)}
        </div> : <div className={styles.previewEmpty}><Icon name="spark" size={22} /><strong>等待生成报价预览</strong><span>生成后将在这里显示报价文件。</span></div>}
    </div>
  </aside>;
}

function ApprovedSummary({
  deal,
  records,
  external,
  approvedAt,
  onCreateVersion,
}: {
  deal: DealDetail;
  records: Issue[];
  external: { id: string; fileName: string } | null;
  approvedAt: string | null | undefined;
  onCreateVersion: () => void;
}) {
  const latest = records.at(-1);
  if (!latest && !external) return null;
  const issueTerms = latest ? cloneTerms(latest.terms) : null;
  const reference = external?.fileName ?? latest?.reference ?? "";
  const approvedDate = external ? dateLabel(approvedAt) : dateLabel(latest?.issued_at);
  const files = external
    ? [{ code: "source", label: "原始 PDF", fileName: external.fileName, url: documentHref(deal.id, external.id) }]
    : latest ? Object.entries(latest.documents).map(([code, id]) => ({
      code,
      label: `${languageLabel(code)} PDF`,
      fileName: `${latest.reference}-${code}.pdf`,
      url: documentHref(deal.id, id),
    })) : [];
  return <section className={styles.approvedSummary} aria-label="已批准的我方报价">
    <header className={styles.approvedHeader}>
      <div><span className={styles.eyebrow}>报价已批准</span><h3>{reference}</h3></div>
      <span className={styles.approvedMark}><Icon name="check" size={13} />已批准</span>
    </header>
    <dl className={styles.approvedFacts}>
      <div><dt>版本 / 日期</dt><dd>{external ? `已上传 · ${approvedDate}` : `R${String(latest?.number ?? 0).padStart(2, "0")} · ${approvedDate}`}</dd></div>
      <div><dt>未税合计</dt><dd>{external || !issueTerms ? "见报价原文" : formatMoney(totalAmount(issueTerms), issueTerms.currency)}</dd></div>
      <div><dt>报价语言</dt><dd>{external || !issueTerms ? "见报价原文" : issueTerms.languages.map(languageLabel).join(" · ")}</dd></div>
    </dl>
    <div className={styles.approvedFiles} aria-label="报价 PDF 文件">
      {files.map(file => <a key={file.code} className={styles.fileButton} href={file.url} download={file.fileName} target="_blank" rel="noreferrer"><Icon name="file" size={14} />{file.label}<Icon name="external" size={12} /></a>)}
    </div>
    {records.length ? <details className={styles.versionHistory}>
      <summary>版本记录 <span>{records.length}</span></summary>
      <div className={styles.versionList}>
        {[...records].reverse().map(record => <div key={`${record.reference}-${record.number}`} className={styles.versionRow}><strong>{record.reference}</strong><span>{dateLabel(record.issued_at)} · {formatMoney(totalAmount(cloneTerms(record.terms)), record.terms.currency)}</span></div>)}
      </div>
    </details> : null}
    <Button type="button" tone="quiet" className={styles.newVersionButton} onClick={onCreateVersion}><Icon name="plus" size={14} />创建新版本</Button>
  </section>;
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

export function TwinQuoteStage({ deal, data, canEdit, onChanged, onProceed, onAskAgent }: TwinQuoteStageProps) {
  const inputId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [localData, setLocalData] = useState<Delivery | null>(null);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [terms, setTerms] = useState<Terms | null>(null);
  const [mode, setMode] = useState<QuoteMode>("generate");
  const [selectedLanguage, setSelectedLanguage] = useState("");
  const [preview, setPreview] = useState<QuoteLayout | null>(null);
  const [previewKeyValue, setPreviewKeyValue] = useState("");
  const [previewState, setPreviewState] = useState<PreviewState>("idle");
  const [previewError, setPreviewError] = useState("");
  const [baselineFingerprint, setBaselineFingerprint] = useState("");
  const [uploadSelection, setUploadSelection] = useState<UploadSelection | null>(null);
  const [uploadReviewed, setUploadReviewed] = useState(false);
  const [workspaceOptions, setWorkspaceOptions] = useState<WorkspaceOption[]>([]);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [workspaceError, setWorkspaceError] = useState("");
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [draftStatus, setDraftStatus] = useState("");
  const [error, setError] = useState("");
  const [syncConflict, setSyncConflict] = useState("");
  const loadedDealIdRef = useRef("");
  const loadedRevisionRef = useRef<number | null>(null);
  const [loadedRevision, setLoadedRevision] = useState<number | null>(null);
  const baselineFingerprintRef = useRef("");
  const currentTermsRef = useRef<Terms | null>(null);

  const liveData = localData && localData.revision >= data.revision ? localData : data;

  useEffect(() => {
    currentTermsRef.current = terms;
  }, [terms]);

  useEffect(() => {
    baselineFingerprintRef.current = baselineFingerprint;
  }, [baselineFingerprint]);

  useEffect(() => {
    let active = true;
    productApi.getSellerQuote(deal.id).then(result => {
      if (!active) return;
      const nextTerms = cloneTerms(result.draft?.terms ?? result.offers.at(-1)?.terms ?? result.defaults);
      const nextFingerprint = termsKey(nextTerms);
      const isNewDeal = loadedDealIdRef.current !== deal.id;
      const currentTerms = currentTermsRef.current;
      const currentFingerprint = currentTerms ? termsKey(currentTerms) : "";
      const hasLocalEdits = Boolean(currentTerms && currentFingerprint !== baselineFingerprintRef.current);
      const backendAdvanced = loadedRevisionRef.current !== null && result.base_revision > loadedRevisionRef.current;
      const initialLoad = isNewDeal || !currentTerms;
      const backendTermsChanged = currentFingerprint !== nextFingerprint;

      setOffer(result);
      setError("");
      if (initialLoad || !hasLocalEdits) {
        setTerms(nextTerms);
        setBaselineFingerprint(nextFingerprint);
        baselineFingerprintRef.current = nextFingerprint;
        loadedRevisionRef.current = result.base_revision;
        setLoadedRevision(result.base_revision);
        loadedDealIdRef.current = deal.id;
        setSelectedLanguage(currentTerms && nextTerms.languages.includes(selectedLanguage)
          ? selectedLanguage
          : nextTerms.languages[0] ?? result.supported_languages[0] ?? "");
        setEditing(canEdit && (Boolean(result.draft) || (!result.offers.length && !liveData.record.external_quote_document_id)));
        if (initialLoad) {
          setMode("generate");
          setPreview(null);
          setPreviewKeyValue("");
          setPreviewState("idle");
          setUploadSelection(null);
          setUploadReviewed(false);
        } else if (mode === "generate" && backendTermsChanged) {
          setPreview(null);
          setPreviewKeyValue("");
          setPreviewState("stale");
        }
        setSyncConflict("");
      } else if (backendAdvanced) {
        setSyncConflict("后台报价已更新；当前未保存修改基于旧版本，请刷新商机后再继续。");
      }
      setLoading(false);
    }).catch(reason => {
      if (!active) return;
      setLoading(false);
      setError(apiMessage(reason, "无法读取我方报价。"));
    });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deal.id, liveData.revision]);

  useEffect(() => {
    if (!draftStatus) return;
    const timer = window.setTimeout(() => setDraftStatus(""), 2800);
    return () => window.clearTimeout(timer);
  }, [draftStatus]);

  const currentTerms = terms;
  const currentLanguage = selectedLanguage || currentTerms?.languages[0] || offer?.supported_languages[0] || "";
  const currentPreviewKey = useMemo(
    () => currentTerms ? JSON.stringify({ terms: inputTerms(currentTerms), language: currentLanguage }) : "",
    [currentTerms, currentLanguage],
  );
  const dirty = Boolean(currentTerms && (baselineFingerprint !== termsKey(currentTerms)));
  const staleEditor = Boolean(syncConflict) && loadedRevision !== null;
  const latestRevision = (dirty || staleEditor) && loadedRevision !== null
    ? loadedRevision
    : Math.max(liveData.revision, offer?.base_revision ?? 0);
  const records = liveData.record.sales_offers ?? [];
  const externalDocumentId = liveData.record.external_quote_document_id ?? null;
  const externalDocument = externalDocumentId ? deal.documents.find(document => document.id === externalDocumentId) : undefined;
  const hasApprovedQuote = Boolean(records.length || externalDocumentId || liveData.record.quote);
  const approvedDocumentIds = new Set(records.flatMap(record => Object.values(record.documents)));
  if (externalDocumentId) approvedDocumentIds.add(externalDocumentId);
  const availableDealDocuments = deal.documents.filter(document => document.review_state === "accepted" && !approvedDocumentIds.has(document.id));

  const refreshDelivery = useCallback(async () => {
    invalidateApiRead("getDelivery", deal.id);
    const updated = await productApi.getDelivery(deal.id);
    setLocalData(updated);
    onChanged(updated);
    return updated;
  }, [deal.id, onChanged]);

  function patchTerms(changes: Partial<Terms>) {
    setTerms(current => current ? { ...current, ...changes } : null);
    setPreviewState("stale");
    setPreviewKeyValue("");
    setPreviewError("");
  }

  function updateLine(index: number, change: Partial<Line>) {
    if (!currentTerms) return;
    patchTerms({ lines: currentTerms.lines.map((line, row) => row === index ? { ...line, ...change } : line) });
  }

  function defaultPriceFor(sku: string, market = currentTerms?.market ?? "") {
    const entry = offer?.catalogue[market]?.[sku.trim().toUpperCase()];
    return entry?.unit_price ? { currency: entry.currency, unit_price: entry.unit_price } : null;
  }

  function updateMarket(market: string) {
    if (!currentTerms || !offer) return;
    const prices = offer.catalogue[market] ?? {};
    const currencies = [...new Set(Object.values(prices).map(price => price.currency).filter(Boolean))];
    const currency = currencies.length === 1 ? currencies[0] : "";
    const oldDefaults = offer.default_languages_by_market[currentTerms.market] ?? offer.defaults.languages;
    const followsDefaults = JSON.stringify(currentTerms.languages) === JSON.stringify(oldDefaults) && !Object.keys(currentTerms.notes).length;
    patchTerms({
      market,
      currency,
      ...(currency !== currentTerms.currency ? { freight: null } : {}),
      lines: currentTerms.lines.map(line => {
        const price = prices[line.sku.toUpperCase()];
        return { ...line, unit_price: price?.currency === currency ? price.unit_price : null };
      }),
      ...(followsDefaults ? { languages: offer.default_languages_by_market[market] ?? currentTerms.languages } : {}),
    });
  }

  function addLine() {
    if (!currentTerms || currentTerms.lines.length >= 12) return;
    patchTerms({ lines: [...currentTerms.lines, { sku: "", quantity: 1, unit_price: null, description: "" }] });
  }

  function removeLine(index: number) {
    if (!currentTerms || currentTerms.lines.length <= 1) return;
    patchTerms({ lines: currentTerms.lines.filter((_, row) => row !== index) });
  }

  function removeLanguage(language: string) {
    if (!currentTerms || currentTerms.languages.length <= 1) return;
    const nextLanguages = currentTerms.languages.filter(value => value !== language);
    const nextNotes = Object.fromEntries(Object.entries(currentTerms.notes).filter(([code]) => nextLanguages.includes(code)));
    patchTerms({ languages: nextLanguages, notes: nextNotes });
    if (!nextLanguages.includes(currentLanguage)) setSelectedLanguage(nextLanguages[0] ?? "");
  }

  function addLanguage(language: string) {
    if (!currentTerms || !offer || !language || currentTerms.languages.includes(language) || currentTerms.languages.length >= 12) return;
    patchTerms({ languages: [...currentTerms.languages, language], notes: { ...currentTerms.notes, [language]: "" } });
  }

  const requestPreview = useCallback(async (language: string, documentId?: string) => {
    if (!language) throw new Error("请选择报价语言。");
    const fallback = offer?.reference ?? "";
    const query = documentId ? `?document_id=${encodeURIComponent(documentId)}` : "";
    const response = await fetch(`/api/v1/deals/${encodeURIComponent(deal.id)}/seller-quote/preview-layout/${encodeURIComponent(language)}${query}`, {
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      let message = `报价预览请求失败（${response.status}）。`;
      try {
        const payload = await response.json() as { error?: { message?: unknown }; message?: unknown };
        if (typeof payload.message === "string" && payload.message) message = payload.message;
        else if (typeof payload.error?.message === "string" && payload.error.message) message = payload.error.message;
      } catch { /* retain status message */ }
      throw new Error(message);
    }
    return parseLayout(await response.json(), fallback);
  }, [deal.id, offer?.reference]);

  async function persistDraft() {
    if (!currentTerms || !canEdit) throw new Error("当前成员没有编辑报价的权限。");
    const result = await productApi.saveSellerQuote(deal.id, { base_revision: latestRevision, terms: inputTerms(currentTerms) });
    const nextTerms = cloneTerms(result.draft?.terms ?? currentTerms);
    setOffer(result);
    setTerms(nextTerms);
    setBaselineFingerprint(termsKey(nextTerms));
    baselineFingerprintRef.current = termsKey(nextTerms);
    loadedRevisionRef.current = result.base_revision;
    setLoadedRevision(result.base_revision);
    setSyncConflict("");
    await refreshDelivery();
    return result;
  }

  async function saveDraft() {
    if (busy || !currentTerms || !canEdit) return;
    setBusy(true);
    setError("");
    try {
      await persistDraft();
      setDraftStatus("草稿已保存");
      setPreviewState("stale");
      setPreviewKeyValue("");
    } catch (reason) {
      setError(apiMessage(reason, "暂时无法保存报价草稿，请重试。"));
    } finally {
      setBusy(false);
    }
  }

  async function generatePreview() {
    if (busy || !currentTerms || !canEdit || mode !== "generate") return;
    setBusy(true);
    setPreviewState("loading");
    setPreviewError("");
    setError("");
    try {
      if (dirty || !offer?.draft) await persistDraft();
      const next = await requestPreview(currentLanguage);
      setPreview(next);
      setPreviewKeyValue(JSON.stringify({ terms: inputTerms(currentTerms), language: currentLanguage }));
      setPreviewState("ready");
    } catch (reason) {
      setPreviewState("error");
      setPreviewError(apiMessage(reason, "暂时无法生成报价 PDF。"));
    } finally {
      setBusy(false);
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

  async function uploadDealFile(file: File, source: "workspace" | "deal") {
    if (!canEdit || busy) return;
    if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) {
      setError("目前只支持 PDF 文件。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const accepted = await productApi.uploadDocument({ subject: { type: "deal", id: deal.id, base_revision: latestRevision }, file });
      const job = await waitForUpload(accepted.job_id);
      if (!job.document_id) throw new ApiError(422, "file_document_missing", "文件已处理，但暂未生成商机文件，请稍后刷新。");
      await refreshDelivery();
      setUploadSelection({ documentId: job.document_id, fileName: file.name, pdfUrl: documentHref(deal.id, job.document_id), source, detail: job.status === "needs_review" ? "已上传 · 待复核" : "已上传" });
      setUploadReviewed(false);
    } catch (reason) {
      setError(apiMessage(reason, "文件上传未能完成，请重试。"));
    } finally {
      setBusy(false);
    }
  }

  function selectLocalPdf(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void uploadDealFile(file, "deal");
  }

  function selectDealDocument(documentId: string) {
    if (!documentId) {
      setUploadSelection(null);
      setUploadReviewed(false);
      return;
    }
    const document = availableDealDocuments.find(item => item.id === documentId);
    if (!document) return;
    setUploadSelection({ documentId, fileName: document.title || document.latest_version.file_name, pdfUrl: documentHref(deal.id, documentId), source: "deal", detail: "本商机文件 · 已审核" });
    setUploadReviewed(false);
  }

  function selectDocumentOption(value: string) {
    if (value.startsWith("workspace:")) {
      const workspaceId = value.slice("workspace:".length);
      const option = workspaceOptions.find(item => item.file.id === workspaceId);
      if (option) selectWorkspaceFile(option.file);
      return;
    }
    selectDealDocument(value);
  }

  function selectWorkspaceFile(file: WorkspaceFile) {
    void productApi.readWorkspacePdf(file).then(value => uploadDealFile(value, "workspace")).catch(reason => setError(apiMessage(reason, "工作区文件读取失败，请重试。")));
  }

  function switchMode(nextMode: QuoteMode) {
    setMode(nextMode);
    setError("");
    setPreviewError("");
    if (nextMode === "upload") {
      setPreviewState(uploadSelection ? "ready" : "idle");
      setPreviewKeyValue("");
    } else {
      setPreviewState(preview && previewKeyValue === currentPreviewKey ? "ready" : "stale");
    }
  }

  function createNewVersion() {
    const source = records.at(-1)?.terms ?? offer?.defaults;
    if (!source) return;
    const nextTerms = cloneTerms(source);
    setTerms(nextTerms);
    setBaselineFingerprint("");
    baselineFingerprintRef.current = "";
    if (loadedRevisionRef.current === null) {
      loadedRevisionRef.current = liveData.revision;
      setLoadedRevision(liveData.revision);
    }
    setSyncConflict("");
    setSelectedLanguage(nextTerms.languages[0] ?? offer?.supported_languages[0] ?? "");
    setMode("generate");
    setUploadSelection(null);
    setUploadReviewed(false);
    setPreview(null);
    setPreviewKeyValue("");
    setPreviewState("stale");
    setPreviewError("");
    setEditing(true);
    setError("");
  }

  async function approve() {
    if (busy || !canEdit) return;
    setBusy(true);
    setError("");
    try {
      let result: Delivery;
      if (mode === "upload") {
        if (!uploadSelection || !uploadReviewed) throw new Error("请先复核报价 PDF。");
        result = await productApi.approveExternalQuote(deal.id, latestRevision, uploadSelection.documentId);
      } else {
        if (!currentTerms || dirty || !offer?.draft) throw new Error("请先保存报价草稿。");
        if (previewState !== "ready" || previewKeyValue !== currentPreviewKey || !preview) throw new Error("请先生成当前报价预览。");
        result = await productApi.issueSellerQuote(deal.id, latestRevision);
      }
      setLocalData(result);
      onChanged(result);
      setEditing(false);
      setDraftStatus("");
      if (result.phase === "awaiting_buyer") onProceed();
    } catch (reason) {
      setError(apiMessage(reason, "暂时无法批准报价，请重试。"));
    } finally {
      setBusy(false);
    }
  }

  const approvedIssue = records.at(-1);
  const approvedLanguage = approvedIssue?.terms.languages.includes(currentLanguage)
    ? currentLanguage
    : approvedIssue?.terms.languages[0] ?? currentLanguage;
  useEffect(() => {
    if (editing || (!approvedIssue && !externalDocumentId)) return;
    const language = approvedLanguage || offer?.supported_languages[0] || "";
    const documentId = externalDocumentId ?? approvedIssue?.documents[language];
    if (!language || !documentId) return;
    let active = true;
    void requestPreview(language, documentId).then(layout => {
      if (!active) return;
      setPreview(layout);
      setPreviewKeyValue(approvedIssue ? JSON.stringify({ terms: inputTerms(cloneTerms(approvedIssue.terms)), language }) : "");
      setPreviewState("ready");
    }).catch(reason => {
      if (!active) return;
      setPreviewState("error");
      setPreviewError(apiMessage(reason, "暂时无法读取报价 PDF。"));
    });
    return () => { active = false; };
  }, [approvedIssue, approvedIssue?.reference, approvedLanguage, editing, externalDocumentId, offer?.supported_languages, requestPreview]);

  const previewReference = preview?.reference ?? offer?.reference ?? "";
  const approvalReady = mode === "upload"
    ? Boolean(uploadSelection && uploadReviewed)
    : Boolean(currentTerms && !dirty && previewState === "ready" && previewKeyValue === currentPreviewKey && preview);

  return <section className={styles.preview} aria-label="我方报价">
    <header className={styles.header}>
      <div className={styles.headerCopy}><h2>我方报价</h2><p>核对价格与条款，生成并确认我方报价。</p></div>
      <div className={styles.assistCluster}>
        <span className={styles.assistDog}><TwinDog onOpenChat={onAskAgent} /></span>
        <button type="button" className={styles.chatBubble} onClick={onAskAgent}><Icon name="message" size={14} />让知球协助</button>
      </div>
    </header>

    {editing ? <>
      <div className={styles.layout}>
        <section className={styles.editorPanel} aria-label="报价编辑器">
          <div className={styles.modeRow} role="group" aria-label="报价来源">
            <button type="button" className={styles.modeButton} data-selected={mode === "generate" || undefined} aria-pressed={mode === "generate"} onClick={() => switchMode("generate")}>生成报价</button>
            <button type="button" className={styles.modeButton} data-selected={mode === "upload" || undefined} aria-pressed={mode === "upload"} onClick={() => switchMode("upload")}>使用已有报价</button>
          </div>
          <div className={styles.editorScroll}>
            <PartySummary buyer={offer?.buyer ?? ""} seller={offer?.seller ?? deal.manufacturer.legal_name} />

            {loading && !currentTerms ? <div className={styles.previewEmpty}><strong>正在读取报价设置…</strong></div> : null}
            {currentTerms && mode === "generate" ? <>
              <section className={styles.editorSection} aria-labelledby={`${inputId}-market`}>
                <header className={styles.sectionHeader}><div><h3 id={`${inputId}-market`}>市场与币种</h3></div></header>
                <div className={styles.compactGrid}>
                  <label className={styles.field}><span>报价市场</span><select value={currentTerms.market} onChange={event => updateMarket(event.target.value)}><option value="">选择报价市场</option>{Object.keys(offer?.catalogue ?? {}).map(market => <option key={market} value={market}>{regionLabel(market)} · {market}</option>)}</select></label>
                  <label className={styles.field}><span>币种</span><input value={currentTerms.currency} maxLength={3} onChange={event => patchTerms({ currency: event.target.value.toUpperCase(), freight: null })} /></label>
                </div>
              </section>

              <section className={styles.editorSection} aria-labelledby={`${inputId}-products`}>
                <header className={styles.sectionHeader}><div><h3 id={`${inputId}-products`}>报价明细</h3></div><span className={styles.sectionCount}>{currentTerms.lines.length} 项</span></header>
                <div className={styles.productRows}>
                  {currentTerms.lines.map((line, index) => {
                    const defaultPrice = defaultPriceFor(line.sku);
                    return <article key={index} className={styles.productRow}>
                      <div className={styles.productInputs}>
                        <label className={`${styles.field} ${styles.skuField}`}><span>型号</span><input value={line.sku} aria-label={`第 ${index + 1} 项型号`} onChange={event => updateLine(index, { sku: event.target.value.toUpperCase() })} /></label>
                        <label className={`${styles.field} ${styles.quantityField}`}><span>数量</span><input type="number" min={1} max={9999999} value={line.quantity || ""} aria-label={`${line.sku || `第 ${index + 1} 项`}数量`} onChange={event => updateLine(index, { quantity: Math.max(1, Number(event.target.value) || 1) })} /></label>
                        <label className={`${styles.field} ${styles.priceField}`}><span>未税单价</span><input type="number" min={0} step="0.001" value={line.unit_price ?? ""} aria-label={`${line.sku || `第 ${index + 1} 项`}未税单价`} onChange={event => updateLine(index, { unit_price: event.target.value || null })} /></label>
                        <div className={styles.amountCell}><span>金额</span><strong>{formatMoney(lineAmount(line), currentTerms.currency)}</strong></div>
                      </div>
                      <div className={styles.productActions}>
                        <span className={styles.defaultPrice}>{defaultPrice ? `默认价 ${formatMoney(defaultPrice.unit_price, defaultPrice.currency)}` : "无默认价"}</span>
                        <Button type="button" tone="quiet" className={styles.smallButton} disabled={!defaultPrice || defaultPrice.currency !== currentTerms.currency || line.unit_price === defaultPrice.unit_price} onClick={() => defaultPrice && updateLine(index, { unit_price: defaultPrice.unit_price })}>恢复默认价</Button>
                        <Button type="button" tone="quiet" className={styles.smallButton} disabled={currentTerms.lines.length <= 1} onClick={() => removeLine(index)}><Icon name="trash" size={13} />移除</Button>
                      </div>
                      <details className={styles.lineDetails}>
                        <summary>产品说明 <span>{line.description ? "已填写" : "选填"}</span></summary>
                        <textarea rows={2} maxLength={240} value={line.description} aria-label={`${line.sku || `第 ${index + 1} 项`}产品说明`} onChange={event => updateLine(index, { description: event.target.value })} />
                      </details>
                    </article>;
                  })}
                </div>
                <div className={styles.productFooter}><Button type="button" tone="quiet" className={styles.smallButton} disabled={currentTerms.lines.length >= 12} onClick={addLine}><Icon name="plus" size={13} />添加产品</Button><strong className={styles.totalInline}>未税合计 {formatMoney(totalAmount(currentTerms), currentTerms.currency)}</strong></div>
              </section>

              <section className={styles.editorSection} aria-labelledby={`${inputId}-business`}>
                <header className={styles.sectionHeader}><div><h3 id={`${inputId}-business`}>交付与付款</h3></div></header>
                <div className={styles.termGrid}>
                  <label className={styles.field}><span>贸易术语</span><select value={currentTerms.delivery_term} onChange={event => patchTerms({ delivery_term: event.target.value as Terms["delivery_term"] })}>{DELIVERY_TERMS.map(term => <option key={term}>{term}</option>)}</select></label>
                  <label className={styles.field}><span>交货地点</span><input value={currentTerms.delivery_place} onChange={event => patchTerms({ delivery_place: event.target.value })} /></label>
                  <label className={styles.field}><span>有效期（天）</span><input type="number" min={1} max={365} value={currentTerms.validity_days || ""} onChange={event => patchTerms({ validity_days: Math.max(1, Number(event.target.value) || 1) })} /></label>
                  <label className={styles.field}><span>预付比例（%）</span><input type="number" min={0} max={100} value={currentTerms.deposit_percent} onChange={event => patchTerms({ deposit_percent: Math.min(100, Math.max(0, Number(event.target.value) || 0)) })} /></label>
                  <label className={styles.field}><span>余款支付条件</span><select value={currentTerms.balance_due} onChange={event => patchTerms({ balance_due: event.target.value as Terms["balance_due"] })}><option value="factory_inspection">出厂验收后、发运前</option><option value="shipment_documents">凭约定装运单证</option></select></label>
                </div>
              </section>

              <section className={styles.editorSection} aria-label="报价运费">
                <QuoteFreightEditor freight={currentTerms.freight} currency={currentTerms.currency}
                  onChange={freight => patchTerms({ freight })} />
              </section>

              <section className={styles.editorSection} aria-labelledby={`${inputId}-language`}>
                <header className={styles.sectionHeader}><div><h3 id={`${inputId}-language`}>报价语言</h3></div></header>
                <div className={styles.languageRow}>
                  {currentTerms.languages.map(language => <span key={language} className={styles.languageChip} data-active={currentLanguage === language || undefined}>
                    <button type="button" aria-label={`预览 ${languageLabel(language)}`} onClick={() => setSelectedLanguage(language)}>{languageLabel(language)}</button>
                    <button type="button" aria-label={`移除 ${languageLabel(language)}`} disabled={currentTerms.languages.length <= 1} onClick={() => removeLanguage(language)}><Icon name="close" size={12} /></button>
                  </span>)}
                  <select className={styles.addLanguage} value="" disabled={currentTerms.languages.length >= 12} aria-label="添加报价语言" onChange={event => addLanguage(event.target.value)}>
                    <option value="">+ 添加语言</option>
                    {(offer?.supported_languages ?? []).filter(language => !currentTerms.languages.includes(language)).map(language => <option key={language} value={language}>{language} · {languageLabel(language)}</option>)}
                  </select>
                </div>
                <details className={styles.notesDetails}>
                  <summary>按语言添加备注</summary>
                  <div className={styles.notesGrid}>
                    {currentTerms.languages.map(language => <label key={language} className={styles.field}><span>{languageLabel(language)}备注</span><textarea rows={2} maxLength={700} value={currentTerms.notes[language] ?? ""} onChange={event => patchTerms({ notes: { ...currentTerms.notes, [language]: event.target.value } })} /></label>)}
                  </div>
                </details>
              </section>
            </> : null}

            {mode === "upload" ? <section className={styles.editorSection} aria-labelledby={`${inputId}-upload`}>
              <header className={styles.sectionHeader}><div><h3 id={`${inputId}-upload`}>选择报价 PDF</h3></div></header>
              <div className={styles.uploadControls}>
                <Button type="button" tone="quiet" className={styles.smallButton} disabled={!canEdit || busy} onClick={() => fileInput.current?.click()}><Icon name="upload" size={14} />上传报价 PDF</Button>
                <label className={styles.workspaceSelect}><span>工作区</span><select aria-label="工作区报价文件" value={uploadSelection?.documentId ?? ""} disabled={!canEdit || busy} onFocus={() => { void loadWorkspaceOptions(); }} onChange={event => selectDocumentOption(event.target.value)}>
                  <option value="">选择已审核的商机文件</option>
                  {availableDealDocuments.map(document => <option key={document.id} value={document.id}>{document.title || document.latest_version.file_name}</option>)}
                  {uploadSelection && !availableDealDocuments.some(document => document.id === uploadSelection.documentId) ? <option value={uploadSelection.documentId}>{uploadSelection.fileName}</option> : null}
                  {workspaceOptions.map(option => <option key={`workspace-${option.file.id}`} value={`workspace:${option.file.id}`}>{option.file.filename}{option.path.length ? ` · ${option.path.join(" / ")}` : ""}</option>)}
                </select></label>
              </div>
              {workspaceLoading ? <p className={styles.footerStatus} role="status">正在读取工作区文件…</p> : null}
              {workspaceError ? <p className={styles.footerStatus} role="alert">{workspaceError}</p> : null}
              {uploadSelection ? <div className={styles.selectedUpload}><Icon name="file" size={15} /><span>{uploadSelection.fileName}</span><button type="button" aria-label="移除报价 PDF" onClick={() => { setUploadSelection(null); setUploadReviewed(false); }}><Icon name="close" size={13} /></button></div> : null}
              {uploadSelection ? <label className={styles.reviewCheck}><input type="checkbox" checked={uploadReviewed} onChange={event => setUploadReviewed(event.target.checked)} />我已复核报价 PDF，可批准此文件</label> : null}
              <input id={inputId} ref={fileInput} className={styles.hiddenInput} type="file" accept="application/pdf,.pdf" aria-label="上传报价 PDF" onChange={selectLocalPdf} />
            </section> : null}
          </div>
        </section>

        <PreviewPanel mode={mode} terms={currentTerms ?? (offer ? cloneTerms(offer.defaults) : { market: "", currency: "", lines: [], languages: [], validity_days: 14, delivery_term: "DAP", delivery_place: "", deposit_percent: 30, balance_due: "factory_inspection", notes: {} })} reference={previewReference} selectedLanguage={currentLanguage} preview={preview} previewState={previewState} previewError={previewError || error} previewIsCurrent={previewKeyValue === currentPreviewKey} uploadSelection={uploadSelection} onSelectLanguage={language => { setSelectedLanguage(language); setPreviewState("stale"); setPreviewKeyValue(""); }} onRetry={() => void generatePreview()} />
      </div>

      <footer className={styles.sharedFooter}>
        <span className={styles.footerStatus} role={error || syncConflict ? "alert" : "status"} aria-live="polite">{error || syncConflict || draftStatus || (mode === "generate" && previewState === "stale" ? "需要重新生成预览" : mode === "upload" && uploadSelection && !uploadReviewed ? "待复核文件" : "")}</span>
        <div className={styles.actionRow}>
          <Button type="button" tone="quiet" className={styles.secondaryAction} disabled={!canEdit || busy} onClick={() => void saveDraft()}>保存草稿</Button>
          <Button type="button" tone="quiet" className={styles.secondaryAction} disabled={!canEdit || mode !== "generate" || busy} onClick={() => void generatePreview()}>{previewState === "loading" ? "正在生成…" : "生成预览"}</Button>
          <Button type="button" className={handoverStyles.handover} disabled={!canEdit || !approvalReady || busy} onClick={() => void approve()}>{busy ? "正在处理…" : "批准报价，进入买方确认"}</Button>
        </div>
      </footer>
    </> : hasApprovedQuote ? <>
      <div className={styles.layout}>
        <div className={styles.editorPanel}><div className={styles.editorScroll}><ApprovedSummary deal={deal} records={records} external={externalDocument ? { id: externalDocument.id, fileName: externalDocument.title || externalDocument.latest_version.file_name } : externalDocumentId ? { id: externalDocumentId, fileName: "报价 PDF" } : null} approvedAt={liveData.record.quote?.at} onCreateVersion={createNewVersion} /></div></div>
        {approvedIssue ? <PreviewPanel mode="generate" terms={cloneTerms(approvedIssue.terms)} reference={preview?.reference ?? approvedIssue.reference} selectedLanguage={approvedLanguage} preview={preview} previewState={previewState} previewError={previewError} previewIsCurrent={previewState === "ready"} uploadSelection={null} onSelectLanguage={language => setSelectedLanguage(language)} onRetry={() => {
          const documentId = approvedIssue.documents[approvedLanguage];
          if (!documentId) return;
          setPreviewState("loading");
          void requestPreview(approvedLanguage, documentId).then(layout => { setPreview(layout); setPreviewState("ready"); }).catch(reason => { setPreviewState("error"); setPreviewError(apiMessage(reason, "暂时无法读取报价 PDF。")); });
        }} /> : <PreviewPanel mode="upload" terms={currentTerms ?? (offer ? cloneTerms(offer.defaults) : { market: "", currency: "", lines: [], languages: [], validity_days: 14, delivery_term: "DAP", delivery_place: "", deposit_percent: 30, balance_due: "factory_inspection", notes: {} })} reference={externalDocument?.title ?? ""} selectedLanguage={currentLanguage} preview={null} previewState="idle" previewError="" previewIsCurrent={false} uploadSelection={externalDocumentId ? { documentId: externalDocumentId, fileName: externalDocument?.title ?? "报价 PDF", pdfUrl: documentHref(deal.id, externalDocumentId), source: "deal" } : null} onSelectLanguage={() => undefined} onRetry={() => undefined} />}
      </div>
      <footer className={styles.sharedFooter}><span className={styles.footerStatus}>此版本已批准；修改请创建新版本。</span><Button type="button" tone="quiet" className={styles.secondaryAction} onClick={createNewVersion}><Icon name="plus" size={14} />创建新版本</Button></footer>
    </> : <p className={styles.footerStatus} role={error ? "alert" : undefined}>{error || "报价尚未准备好。"}</p>}
  </section>;
}
