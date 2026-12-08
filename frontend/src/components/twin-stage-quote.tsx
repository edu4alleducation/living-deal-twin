"use client";

import { guestPreviewActive, workspaceApiPath } from "@/lib/guest-preview";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { GuidedDealReply } from "./guided-deal-reply";

import { Dropdown } from "./dropdown";
import { Button, Icon } from "./ui";
import { QuoteFreightEditor } from "./quote-freight-editor";
import handoverStyles from "./twin-stage-handover.module.css";
import styles from "./twin-stage-quote-preview.module.css";
import type { components } from "@/lib/generated/api";
import { regionLabel } from "@/lib/display-format";
import { ApiError, getApiSource, invalidateApiRead, productApi } from "@/lib/product-api/client";
import type { DealDetail } from "@/lib/product-api/types";
import { useSession } from "./app-shell";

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
  guided?: boolean;
  split?: boolean;
  onWorkflowPending?: (pending: boolean) => void;
  onShowReply?: () => void;
  chatPreview?: { revision: number; language: string };
  onPreviewGenerated?: () => void;
};

type PreviewState = "idle" | "loading" | "ready" | "stale" | "error";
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

function quoteEditBase(offer: Offer, externalDocumentId?: string | null) {
  const defaults = { ...inputTerms(cloneTerms(offer.defaults)), freight: null };
  return JSON.stringify([
    offer.reference, externalDocumentId, offer.offers.at(-1)?.issued_at,
    offer.draft ? [offer.draft.catalogue_revision, termsKey(cloneTerms(offer.draft.terms))] : defaults,
  ]);
}

type QuoteEdits = { base: string; terms: Terms; newVersion: boolean };

function recoverQuoteEdits(key: string, base: string): QuoteEdits | null {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const saved = JSON.parse(raw) as QuoteEdits | null;
    if (saved?.base === base && Array.isArray(saved.terms?.lines) && Array.isArray(saved.terms?.languages)) {
      return saved;
    }
    window.sessionStorage.removeItem(key);
  } catch { /* Storage may be unavailable in this browser. */ }
  return null;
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

function freightPreviewWarning(freight: Terms["freight"]) {
  if (!freight) return "";
  const option = freight.selected == null ? undefined : freight.options?.[freight.selected];
  if (!option?.carrier.trim() || !option.valid_to || !option.transit_days
    || String(option.cost).trim() === "" || freight.charge == null || String(freight.charge).trim() === "") {
    return "请选定承运报价并填写运费，或移除报价运费后再生成。";
  }
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
  return option.valid_to < today ? "所选承运报价已过期，请更新或移除报价运费。" : "";
}

function dateLabel(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "numeric", day: "numeric",
  }).format(date) : "—";
}

function documentHref(dealId: string, documentId: string) {
  return workspaceApiPath(`/deals/${encodeURIComponent(dealId)}/documents/${encodeURIComponent(documentId)}/file`);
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

async function fetchQuoteLayout(dealId: string, language: string, documentId?: string, signal?: AbortSignal) {
  const query = documentId ? `?document_id=${encodeURIComponent(documentId)}` : "";
  const response = await fetch(workspaceApiPath(`/deals/${encodeURIComponent(dealId)}/seller-quote/preview-layout/${encodeURIComponent(language)}${query}`), {
    credentials: guestPreviewActive() ? "omit" : "same-origin",
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal,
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
  return parseLayout(await response.json(), "");
}

export function IssuedQuotePreview({ dealId, documents, documentName }: { dealId: string; documents: Record<string, string>; documentName?: string }) {
  const languages = Object.keys(documents);
  const [language, selectLanguage] = useState(languages[0] ?? "");
  const documentId = documents[language];
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ documentId: string; attempt: number; layout: QuoteLayout | null }>();
  useEffect(() => {
    if (!documentId) return;
    const controller = new AbortController();
    void fetchQuoteLayout(dealId, language, documentId, controller.signal).then(layout => {
      if (!controller.signal.aborted) setResult({ documentId, attempt, layout });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ documentId, attempt, layout: null });
    });
    return () => controller.abort();
  }, [dealId, language, documentId, attempt]);

  if (!documentId) return null;
  const current = result?.documentId === documentId && result.attempt === attempt ? result : undefined;
  return <PreviewPanel
    title={documentName ? "买方确认原件" : undefined}
    languages={languages} selectedLanguage={language} preview={current?.layout ?? null}
    previewState={current ? current.layout ? "ready" : "error" : "loading"} previewError=""
    previewIsCurrent downloadUrl={documentHref(dealId, documentId)} downloadName={documentName ?? `quotation-${language}.pdf`}
    onSelectLanguage={selectLanguage} onRetry={() => retry(value => value + 1)} />;
}

function PartySummary({ buyer, seller, onEdit, busy }: { buyer: string; seller: string; onEdit?: () => void; busy: boolean }) {
  return <section className={styles.partySummary} data-review={Boolean(onEdit) || undefined} aria-label="报价参与方">
    <div><span>买方</span><strong>{buyer}</strong></div>
    <div><span>卖方</span><strong>{seller}</strong></div>
    {onEdit && <Button type="button" tone="quiet" className={styles.secondaryAction} disabled={busy} onClick={onEdit}>编辑</Button>}
  </section>;
}

function PreviewPanel({
  languages, selectedLanguage, preview, previewState, previewError, previewIsCurrent,
  downloadUrl, downloadName, onSelectLanguage, onRetry, freightWarning, title = "报价预览",
}: {
  title?: string;
  languages: string[];
  selectedLanguage: string;
  preview: QuoteLayout | null;
  previewState: PreviewState;
  previewError: string;
  previewIsCurrent: boolean;
  freightWarning?: string;
  downloadUrl?: string;
  downloadName?: string;
  onSelectLanguage: (language: string) => void;
  onRetry: () => void;
}) {
  return <aside className={styles.previewPanel} aria-label={title}>
    <header className={styles.panelHeader}>
      <h3>{title}</h3>
      <div className={styles.previewLanguages}>
        {!freightWarning && languages.length > 1 && (preview || downloadUrl) ? <Dropdown
          className={styles.previewLanguage} label="预览语言" value={selectedLanguage}
          disabled={previewState === "loading"} onChange={onSelectLanguage}
          options={languages.map(language => ({ value: language, label: languageLabel(language), lang: language }))} /> : null}
        {downloadUrl && <a className={styles.fileButton} href={downloadUrl} download={downloadName}>下载 PDF</a>}
      </div>
    </header>
    <div className={styles.previewBody} aria-busy={previewState === "loading"}>
      {freightWarning ? <div className={styles.previewError} role="alert">
        <Icon name="warning" size={20} /><strong>请先核对报价运费</strong><p>{freightWarning}</p>
      </div> : previewState === "error" ? <div className={styles.previewError} role="alert"><Icon name="warning" size={20} /><strong>无法显示{title}</strong><p>{previewError || "暂时无法读取 PDF。"}</p><Button type="button" tone="quiet" onClick={onRetry}><Icon name="refresh" size={14} />重试</Button></div>
        : previewState === "loading" ? <div className={styles.previewEmpty} role="status"><strong>正在读取{title}…</strong></div>
        : preview && previewIsCurrent ? <div className={styles.paperViewport}>
          {preview.pages.map((page, index) => <figure key={page.src} className={styles.paper}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={page.src} alt={`${title === "报价预览" ? "报价" : title}第 ${index + 1} 页`} width={page.width} height={page.height} />
            <figcaption>{index + 1} / {preview.pages.length}</figcaption>
          </figure>)}
        </div> : <div className={styles.previewEmpty}><Icon name="file" size={22} /><strong>{preview ? "报价内容已修改" : "还没有报价预览"}</strong><span>{preview ? "请重新生成预览。" : "核对左侧内容后，点击「生成预览」。"}</span></div>}
    </div>
  </aside>;
}

function ApprovedSummary({ records, external, approvedAt, buyerConfirmed, onCreateVersion }: {
  records: Issue[];
  external: { fileName: string } | null;
  approvedAt: string | null | undefined;
  buyerConfirmed: boolean;
  onCreateVersion?: () => void;
}) {
  const latest = external ? undefined : records.at(-1);
  const history = external ? records : records.slice(0, -1);
  const issueTerms = latest ? cloneTerms(latest.terms) : null;
  return <section className={styles.approvedSummary} aria-label={buyerConfirmed ? "已批准的我方报价" : "我方报价记录"}>
    <header className={styles.approvedHeader} data-confirmed={buyerConfirmed || undefined}>
      {(latest || external || approvedAt) && <span className={handoverStyles.approvedPill}><Icon name="check" size={13} />已批准</span>}
      <h3>{external?.fileName ?? latest?.reference ?? "报价记录"}</h3>
      {!buyerConfirmed && (onCreateVersion
        ? <Button type="button" tone="quiet" className={styles.secondaryAction} onClick={onCreateVersion}><Icon name="plus" size={14} />创建新版本</Button>
        : <span className={styles.pendingMark}>待买方确认</span>)}
    </header>
    <dl className={styles.approvedFacts}>
      <div><dt>{latest ? "报价日期" : "记录日期"}</dt><dd>{dateLabel(latest?.issued_at ?? approvedAt)}</dd></div>
      {issueTerms ? <div><dt>未税合计</dt><dd>{formatMoney(totalAmount(issueTerms), issueTerms.currency)}</dd></div> : null}
    </dl>
    {history.length ? <details className={styles.versionHistory}>
      <summary>版本记录 <span>{history.length}</span></summary>
      <div className={styles.versionList}>
        {[...history].reverse().map(record => <div key={record.number} className={styles.versionRow}>
          <strong>R{String(record.number).padStart(2, "0")} · {record.reference}</strong>
          <span>{dateLabel(record.issued_at)} · {formatMoney(totalAmount(cloneTerms(record.terms)), record.terms.currency)}</span>
        </div>)}
      </div>
    </details> : null}
  </section>;
}

export function TwinQuoteStage({ deal, data, canEdit, onChanged, onProceed, guided, onShowReply, chatPreview, onPreviewGenerated, split, onWorkflowPending }: TwinQuoteStageProps) {
  const inputId = useId();
  const { session } = useSession();
  const [localData, setLocalData] = useState<Delivery | null>(null);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [terms, setTerms] = useState<Terms | null>(null);
  const [selectedLanguage, setSelectedLanguage] = useState("");
  const [preview, setPreview] = useState<QuoteLayout | null>(null);
  const [previewKeyValue, setPreviewKeyValue] = useState("");
  const [previewState, setPreviewState] = useState<PreviewState>("idle");
  const [previewError, setPreviewError] = useState("");
  const [showFreightWarning, setShowFreightWarning] = useState(false);
  const [baselineFingerprint, setBaselineFingerprint] = useState("");
  const [editing, setEditing] = useState(false);
  const [termsEditable, setTermsEditable] = useState(true);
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
  const quoteEditBaseRef = useRef("");
  const editStorageKey = session ? `seller-quote-edits:${session.workspace.id}:${session.user.id}:${deal.id}` : "";

  const liveData = localData && localData.revision >= data.revision ? localData : data;
  const buyerConfirmed = Boolean(liveData.record.order) || liveData.phase === "ongoing" || liveData.phase === "completed";
  const canReviseQuote = canEdit && !buyerConfirmed;

  const previewStorageKey = `seller-quote-preview:${deal.id}`;

  const requestPreview = useCallback(async (language: string, documentId?: string, generatedRevision?: number) => {
    if (!language) throw new Error("请选择报价语言。");
    if (generatedRevision !== undefined && getApiSource() === "backend") {
      return parseLayout(await productApi.generateSellerQuotePreview(deal.id, language, generatedRevision), "");
    }
    return fetchQuoteLayout(deal.id, language, documentId);
  }, [deal.id]);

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
      const nextEditBase = quoteEditBase(result, liveData.record.external_quote_document_id);
      const isNewDeal = loadedDealIdRef.current !== deal.id;
      const currentTerms = currentTermsRef.current;
      const currentFingerprint = currentTerms ? termsKey(currentTerms) : "";
      const hasLocalEdits = Boolean(currentTerms && currentFingerprint !== baselineFingerprintRef.current);
      const backendAdvanced = loadedRevisionRef.current !== null && result.base_revision > loadedRevisionRef.current;
      const initialLoad = isNewDeal || !currentTerms;
      const backendTermsChanged = currentFingerprint !== nextFingerprint;
      const recovered = initialLoad && canReviseQuote && editStorageKey
        ? recoverQuoteEdits(editStorageKey, nextEditBase)
        : null;

      setOffer(result);
      setError("");
      if (initialLoad || !hasLocalEdits) {
        const startingTerms = recovered?.terms ?? nextTerms;
        const startingFingerprint = recovered?.newVersion ? "" : nextFingerprint;
        setTerms(startingTerms);
        setBaselineFingerprint(startingFingerprint);
        baselineFingerprintRef.current = startingFingerprint;
        quoteEditBaseRef.current = nextEditBase;
        loadedRevisionRef.current = result.base_revision;
        setLoadedRevision(result.base_revision);
        loadedDealIdRef.current = deal.id;
        setSelectedLanguage(currentTerms && startingTerms.languages.includes(selectedLanguage)
          ? selectedLanguage
          : startingTerms.languages[0] ?? result.supported_languages[0] ?? "");
        setEditing(canReviseQuote && (Boolean(recovered || result.draft) || (!result.offers.length && !liveData.record.external_quote_document_id)));
        if (initialLoad) {
          setPreview(null);
          setPreviewKeyValue("");
          setPreviewState("idle");
          setTermsEditable(true);
          setShowFreightWarning(Boolean(!recovered && result.draft && freightPreviewWarning(nextTerms.freight)));
          if (recovered) setDraftStatus("已恢复未保存的修改");
          let savedLanguage: string | undefined;
          if (!recovered && canReviseQuote && result.draft && !freightPreviewWarning(nextTerms.freight)) {
            try {
              const [revision, language] = (window.sessionStorage.getItem(previewStorageKey) ?? "").split(":");
              if (revision === String(result.base_revision) && nextTerms.languages.includes(language)) savedLanguage = language;
            } catch { /* a preview can still be generated without browser storage */ }
          }
          if (savedLanguage) {
            const language = savedLanguage;
            setTermsEditable(false);
            setSelectedLanguage(language);
            setPreviewState("loading");
            void requestPreview(language).then(layout => {
              if (!active) return;
              setPreview(layout);
              setPreviewKeyValue(JSON.stringify({ terms: inputTerms(nextTerms), language }));
              setPreviewState("ready");
            }).catch(() => {
              if (!active) return;
              setTermsEditable(true);
              setPreviewState("idle");
            });
          }
        } else if (backendTermsChanged) {
          setTermsEditable(true);
          setPreview(null);
          setPreviewKeyValue("");
          setPreviewState("stale");
        }
        setSyncConflict("");
      } else if (backendAdvanced) {
        if (canReviseQuote && nextEditBase === quoteEditBaseRef.current) {
          loadedRevisionRef.current = result.base_revision;
          setLoadedRevision(result.base_revision);
        } else {
          setSyncConflict("后台报价已更新；当前未保存修改基于旧版本，请刷新商机后再继续。");
        }
      }
      setLoading(false);
    }).catch(reason => {
      if (!active) return;
      setLoading(false);
      setError(apiMessage(reason, "无法读取我方报价。"));
    });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deal.id, liveData.revision, editStorageKey]);

  useEffect(() => {
    if (!draftStatus) return;
    const timer = window.setTimeout(() => setDraftStatus(""), 2800);
    return () => window.clearTimeout(timer);
  }, [draftStatus]);

  // A preview created in another open view uses the same saved draft.
  useEffect(() => {
    if (!chatPreview || !offer?.draft || offer.base_revision !== chatPreview.revision || !terms
      || termsKey(terms) !== baselineFingerprint || !["idle", "stale"].includes(previewState)) return;
    let active = true;
    void requestPreview(chatPreview.language).then(layout => {
      if (!active || (currentTermsRef.current && termsKey(currentTermsRef.current) !== baselineFingerprint)) return;
      setSelectedLanguage(chatPreview.language);
      setPreview(layout);
      setPreviewKeyValue(JSON.stringify({ terms: inputTerms(terms), language: chatPreview.language }));
      setPreviewState("ready");
      setTermsEditable(false);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [chatPreview, offer, terms, baselineFingerprint, previewState, requestPreview]);

  const currentTerms = terms;
  const freightWarning = freightPreviewWarning(currentTerms?.freight);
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
  const refreshDelivery = useCallback(async () => {
    invalidateApiRead("getDelivery", deal.id);
    const updated = await productApi.getDelivery(deal.id);
    setLocalData(updated);
    onChanged(updated);
    return updated;
  }, [deal.id, onChanged]);

  function rememberEdits(value: Terms | null, newVersion = baselineFingerprintRef.current === "") {
    if (!editStorageKey) return;
    try {
      if (value && (newVersion || termsKey(value) !== baselineFingerprintRef.current)) {
        window.sessionStorage.setItem(editStorageKey, JSON.stringify({ base: quoteEditBaseRef.current, terms: value, newVersion }));
      } else {
        window.sessionStorage.removeItem(editStorageKey);
      }
    } catch { /* The form remains editable when storage is unavailable. */ }
  }

  function patchTerms(changes: Partial<Terms>) {
    if (!currentTermsRef.current) return;
    const nextTerms = { ...currentTermsRef.current, ...changes };
    currentTermsRef.current = nextTerms;
    setTerms(nextTerms);
    rememberEdits(nextTerms);
    setPreviewState("stale");
    setPreviewKeyValue("");
    setPreviewError("");
  }

  function updateLine(index: number, change: Partial<Line>) {
    if (!currentTerms) return;
    patchTerms({ lines: currentTerms.lines.map((line, row) => row === index ? { ...line, ...change } : line) });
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

  async function persistDraft() {
    if (!currentTerms || !canReviseQuote) throw new Error("当前成员没有编辑报价的权限。");
    const result = await productApi.saveSellerQuote(deal.id, { base_revision: latestRevision, terms: inputTerms(currentTerms) });
    const nextTerms = cloneTerms(result.draft?.terms ?? currentTerms);
    rememberEdits(null);
    quoteEditBaseRef.current = quoteEditBase(result, liveData.record.external_quote_document_id);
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
    if (busy || !currentTerms || !canReviseQuote) return;
    setBusy(true);
    setError("");
    try {
      await persistDraft();
      setDraftStatus("草稿已保存");
      onShowReply?.();
    } catch (reason) {
      setError(apiMessage(reason, "暂时无法保存报价草稿，请重试。"));
    } finally {
      setBusy(false);
    }
  }

  async function generatePreview(language = currentLanguage, deliberate = true) {
    if (busy || !currentTerms || !canReviseQuote) return;
    if (freightWarning) {
      setShowFreightWarning(true);
      setTermsEditable(true);
      onShowReply?.();
      return;
    }
    setShowFreightWarning(false);
    setSelectedLanguage(language);
    setBusy(true);
    if (deliberate) onWorkflowPending?.(true);
    setPreviewState("loading");
    setPreviewError("");
    setError("");
    try {
      const saved = dirty || !offer?.draft ? await persistDraft() : offer;
      const next = await requestPreview(language, undefined, deliberate ? saved.base_revision : undefined);
      setPreview(next);
      setPreviewKeyValue(JSON.stringify({ terms: inputTerms(saved.draft ? cloneTerms(saved.draft.terms) : currentTerms), language }));
      setPreviewState("ready");
      setTermsEditable(false);
      if (deliberate) { onPreviewGenerated?.(); onShowReply?.(); }
      try {
        window.sessionStorage.setItem(previewStorageKey, `${saved.base_revision}:${language}`);
      } catch { /* the current preview remains available */ }
    } catch (reason) {
      setPreviewState("error");
      setPreviewError(reason instanceof Error ? reason.message : "暂时无法生成报价 PDF。");
    } finally {
      setBusy(false);
      if (deliberate) onWorkflowPending?.(false);
    }
  }

  function editTerms() {
    setTermsEditable(true);
    onShowReply?.();
    try { window.sessionStorage.removeItem(previewStorageKey); } catch { /* only the current view needs to unlock */ }
  }

  function createNewVersion() {
    const source = records.at(-1)?.terms ?? offer?.defaults;
    if (!canReviseQuote || !source) return;
    const nextTerms = cloneTerms(source);
    editTerms();
    setTerms(nextTerms);
    setBaselineFingerprint("");
    baselineFingerprintRef.current = "";
    rememberEdits(nextTerms, true);
    if (loadedRevisionRef.current === null) {
      loadedRevisionRef.current = liveData.revision;
      setLoadedRevision(liveData.revision);
    }
    setSyncConflict("");
    setSelectedLanguage(nextTerms.languages[0] ?? offer?.supported_languages[0] ?? "");
    setPreview(null);
    setPreviewKeyValue("");
    setPreviewState("idle");
    setPreviewError("");
    setEditing(true);
    setError("");
  }

  async function approve() {
    if (busy || !canReviseQuote) return;
    setBusy(true);
    onWorkflowPending?.(true);
    setError("");
    try {
      if (!currentTerms || dirty || !offer?.draft) throw new Error("请先保存报价草稿。");
      if (!approvalReady) throw new Error("请先生成当前报价预览。");
      const result = await productApi.issueSellerQuote(deal.id, latestRevision);
      setLocalData(result);
      onChanged(result);
      setEditing(false);
      setDraftStatus("");
      if (result.phase === "awaiting_buyer") onProceed();
    } catch (reason) {
      setError(apiMessage(reason, "暂时无法批准报价，请重试。"));
    } finally {
      setBusy(false);
      onWorkflowPending?.(false);
    }
  }

  const approvedIssue = externalDocumentId ? undefined : records.at(-1);
  const approvedLanguages = approvedIssue?.terms.languages.filter(language => approvedIssue.documents[language]) ?? [];
  const approvedLanguage = approvedLanguages.includes(currentLanguage) ? currentLanguage : approvedLanguages[0] ?? "en";
  const approvedDocumentId = externalDocumentId ?? approvedIssue?.documents[approvedLanguage];
  const external = externalDocumentId ? { fileName: externalDocument?.title || externalDocument?.latest_version.file_name || "报价 PDF" } : null;
  const [approvedPreview, setApprovedPreview] = useState<{ id: string; layout?: QuoteLayout; error?: string } | null>(null);
  const [approvedAttempt, setApprovedAttempt] = useState(0);
  useEffect(() => {
    if ((editing && canReviseQuote) || !approvedDocumentId) return;
    let active = true;
    void requestPreview(approvedLanguage, approvedDocumentId).then(layout => {
      if (active) setApprovedPreview({ id: approvedDocumentId, layout });
    }).catch(reason => {
      if (active) setApprovedPreview({ id: approvedDocumentId, error: apiMessage(reason, "暂时无法读取报价 PDF。") });
    });
    return () => { active = false; };
  }, [approvedDocumentId, approvedLanguage, editing, canReviseQuote, requestPreview, approvedAttempt]);

  const currentApprovedPreview = approvedPreview?.id === approvedDocumentId ? approvedPreview : null;
  const approvalReady = Boolean(!freightWarning && !termsEditable && currentTerms && !dirty
    && previewState === "ready" && previewKeyValue === currentPreviewKey && preview);

  const showDraftPreview = split ? Boolean(preview && !termsEditable) : !guided || Boolean(guided && !termsEditable) || showFreightWarning || previewState === "error" || previewState === "loading";
  const actions = <footer className={styles.sharedFooter}>
    <span className={styles.footerStatus} role={error || syncConflict || previewError ? "alert" : "status"} aria-live="polite">{error || syncConflict || draftStatus || (split && !showDraftPreview ? previewError || (showFreightWarning ? freightWarning : "") : "")}</span>
    <div className={styles.actionRow}>
      {termsEditable && <Button type="button" tone="quiet" className={styles.secondaryAction} disabled={!currentTerms || busy || (!dirty && Boolean(offer?.draft))} onClick={() => void saveDraft()}>保存草稿</Button>}
      {guided && !termsEditable && <Button type="button" tone="quiet" disabled={busy || previewState === "loading"} onClick={editTerms}>编辑报价</Button>}
      {guided && approvalReady && <Button type="button" tone="quiet" disabled={busy} onClick={() => void generatePreview()}>重新生成</Button>}
      {approvalReady
        ? <Button type="button" data-workflow-target className={handoverStyles.handover} disabled={busy} onClick={() => void approve()}>{busy ? "正在批准…" : "批准报价，进入买方确认"}</Button>
        : <Button type="button" data-workflow-target className={handoverStyles.handover} disabled={!currentTerms || busy || previewState === "loading"} onClick={() => void generatePreview()}>{previewState === "loading" ? "正在生成…" : guided ? "保存并生成报价" : "生成预览"}</Button>}
    </div>
  </footer>;

  const draftPreview = <PreviewPanel languages={termsEditable ? [] : currentTerms?.languages ?? []} selectedLanguage={currentLanguage}
    preview={preview} previewState={previewState} previewError={previewError}
    previewIsCurrent={Boolean(preview) && previewKeyValue === currentPreviewKey} freightWarning={showFreightWarning ? freightWarning : undefined}
    downloadUrl={approvalReady ? preview?.pdf : undefined}
    onSelectLanguage={language => { void generatePreview(language, false); }}
    onRetry={() => void generatePreview()} />;
  const reviewing = Boolean(guided && !termsEditable);
  const Section = guided ? "details" : "section";
  const Heading = guided ? "summary" : "header";
  const screen = <section className={styles.preview} data-chat={Boolean(guided) || undefined} aria-label="我方报价">
    {editing && canReviseQuote ? <>
      <div className={styles.layout} data-full-editor={!showDraftPreview || undefined}>
        {!reviewing && <section className={styles.editorPanel} aria-label="报价编辑器">
          <div className={styles.editorScroll}>
            <PartySummary buyer={offer?.buyer ?? ""} seller={offer?.seller ?? deal.manufacturer.legal_name}
              onEdit={termsEditable || guided ? undefined : editTerms} busy={busy || previewState === "loading"} />

            {loading && !currentTerms ? <div className={styles.previewEmpty}><strong>正在读取报价设置…</strong></div> : null}
            {currentTerms ? <fieldset className={styles.editorFields} disabled={busy || !termsEditable} aria-label="报价设置">
              <section className={styles.editorSection} aria-labelledby={`${inputId}-market`}>
                <header className={styles.sectionHeader}><div><h3 id={`${inputId}-market`}>市场与币种</h3></div></header>
                <div className={styles.compactGrid}>
                  <label className={styles.field}><span>报价市场</span><select value={currentTerms.market} onChange={event => updateMarket(event.target.value)}><option value="">选择报价市场</option>{Object.keys(offer?.catalogue ?? {}).map(market => <option key={market} value={market}>{regionLabel(market)} · {market}</option>)}</select></label>
                  <label className={styles.field}><span>币种</span><input value={currentTerms.currency} maxLength={3} onChange={event => patchTerms({ currency: event.target.value.toUpperCase(), freight: null })} /></label>
                </div>
              </section>

              <section className={styles.editorSection} aria-labelledby={`${inputId}-products`}>
                <header className={styles.sectionHeader}>
                  <div className={styles.productHeading}><h3 id={`${inputId}-products`}>报价明细</h3><span className={styles.sectionCount}>{currentTerms.lines.length} 项</span></div>
                  {termsEditable && <Button type="button" tone="quiet" className={styles.smallButton} disabled={currentTerms.lines.length >= 12} onClick={addLine}><Icon name="plus" size={13} />添加产品</Button>}
                </header>
                <div className={styles.productRows}>
                  {currentTerms.lines.map((line, index) => (
                    <article key={index} className={styles.productRow}>
                      <div className={styles.productInputs} data-review={!termsEditable || undefined}>
                        <label className={styles.field}><span>型号</span><input value={line.sku} aria-label={`第 ${index + 1} 项型号`} onChange={event => updateLine(index, { sku: event.target.value.toUpperCase() })} /></label>
                        <label className={styles.field}><span>数量</span><input type="number" min={1} max={9999999} value={line.quantity || ""} aria-label={`${line.sku || `第 ${index + 1} 项`}数量`} onChange={event => updateLine(index, { quantity: Math.max(1, Number(event.target.value) || 1) })} /></label>
                        <label className={`${styles.field} ${styles.priceField}`}><span>未税单价</span><input type="number" min={0} step="0.001" value={line.unit_price ?? ""} aria-label={`${line.sku || `第 ${index + 1} 项`}未税单价`} onChange={event => updateLine(index, { unit_price: event.target.value || null })} /></label>
                        <div className={styles.amountCell}><span>金额</span><strong>{formatMoney(lineAmount(line), currentTerms.currency)}</strong></div>
                        {termsEditable && <Button type="button" tone="quiet" className={styles.removeProduct} aria-label={`移除第 ${index + 1} 项产品`} title="移除产品" disabled={currentTerms.lines.length <= 1} onClick={() => removeLine(index)}><Icon name="trash" size={15} /></Button>}
                        <details className={styles.lineDetails}>
                          <summary>产品说明 <span>{line.description ? "已填写" : "选填"}</span></summary>
                          <textarea rows={2} maxLength={240} value={line.description} aria-label={`${line.sku || `第 ${index + 1} 项`}产品说明`} onChange={event => updateLine(index, { description: event.target.value })} />
                        </details>
                      </div>
                    </article>
                  ))}
                </div>
                <div className={styles.productFooter}><strong className={styles.totalInline}>未税合计 {formatMoney(totalAmount(currentTerms), currentTerms.currency)}</strong></div>
              </section>

              <Section className={styles.editorSection} aria-labelledby={`${inputId}-business`}>
                <Heading className={styles.sectionHeader}><span id={`${inputId}-business`}>交付与付款</span></Heading>
                <div className={styles.termGrid}>
                  <label className={styles.field}><span>贸易术语</span><select value={currentTerms.delivery_term} onChange={event => patchTerms({ delivery_term: event.target.value as Terms["delivery_term"] })}>{DELIVERY_TERMS.map(term => <option key={term}>{term}</option>)}</select></label>
                  <label className={styles.field}><span>交货地点</span><input value={currentTerms.delivery_place} onChange={event => patchTerms({ delivery_place: event.target.value })} /></label>
                  <label className={styles.field}><span>有效期（天）</span><input type="number" min={1} max={365} value={currentTerms.validity_days || ""} onChange={event => patchTerms({ validity_days: Math.max(1, Number(event.target.value) || 1) })} /></label>
                  <label className={styles.field}><span>预付比例（%）</span><input type="number" min={0} max={100} value={currentTerms.deposit_percent} onChange={event => patchTerms({ deposit_percent: Math.min(100, Math.max(0, Number(event.target.value) || 0)) })} /></label>
                  <label className={styles.field}><span>余款支付条件</span><select value={currentTerms.balance_due} onChange={event => patchTerms({ balance_due: event.target.value as Terms["balance_due"] })}><option value="factory_inspection">出厂验收后、发运前</option><option value="shipment_documents">凭约定装运单证</option></select></label>
                </div>
              </Section>

              <Section className={styles.editorSection} aria-label="报价运费" open={guided && Boolean(currentTerms.freight) ? true : undefined}>
                {guided && <summary className={styles.sectionHeader}>报价运费{!currentTerms.freight && " · 选填"}</summary>}
                <QuoteFreightEditor freight={currentTerms.freight} currency={currentTerms.currency}
                  onChange={freight => patchTerms({ freight })} />
              </Section>

              <Section className={styles.editorSection} aria-labelledby={`${inputId}-language`}>
                <Heading className={styles.sectionHeader}><span id={`${inputId}-language`}>报价语言{guided && "与备注"}</span></Heading>
                <div className={styles.languageRow}>
                  {currentTerms.languages.map(language => <span key={language} className={styles.languageChip}>
                    <span>{languageLabel(language)}</span>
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
              </Section>
            </fieldset> : null}
          </div>
        </section>}
        {showDraftPreview && draftPreview}
      </div>

      {actions}
    </> : hasApprovedQuote ? <>
      <div className={styles.layout} data-approved={approvedDocumentId ? true : undefined}>
        <ApprovedSummary records={records} external={external} approvedAt={liveData.record.quote?.at}
          buyerConfirmed={buyerConfirmed} onCreateVersion={canReviseQuote && offer ? createNewVersion : undefined} />
        {approvedDocumentId ? <PreviewPanel languages={approvedLanguages} selectedLanguage={approvedLanguage}
          preview={currentApprovedPreview?.layout ?? null}
          previewState={currentApprovedPreview?.error ? "error" : currentApprovedPreview?.layout ? "ready" : "loading"}
          previewError={currentApprovedPreview?.error ?? ""} previewIsCurrent={Boolean(currentApprovedPreview?.layout)}
          downloadUrl={documentHref(deal.id, approvedDocumentId)}
          downloadName={external?.fileName ?? `${approvedIssue?.reference}-${approvedLanguage}.pdf`}
          onSelectLanguage={setSelectedLanguage}
          onRetry={() => { setApprovedPreview(null); setApprovedAttempt(value => value + 1); }} /> : null}
      </div>
    </> : <p className={styles.footerStatus} role={error ? "alert" : undefined}>{error || (loading ? "正在读取报价设置…" : "报价尚未准备好。")}</p>}
  </section>;
  if (!guided) return screen;

  return <GuidedDealReply
    title={editing && canReviseQuote ? reviewing ? "报价已生成，请核对" : "一起核对报价信息" : "这是已批准的报价"}
    guidance={editing && canReviseQuote ? reviewing
      ? "可切换语言核对 PDF，编辑或重新生成。确认金额和条款后再批准。"
      : "我带入了商机和产品目录中可用的资料。请核对产品、数量、单价、交付和付款。需要单列运费时，可展开报价运费。"
      : "可以切换语言查看原文并下载 PDF。"}>
    {screen}
  </GuidedDealReply>;
}
