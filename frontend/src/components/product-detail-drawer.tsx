"use client";

import { SourceExcerpt } from "./source-excerpt";

import Image from "next/image";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent } from "react";

import { useSession } from "@/components/app-shell";
import { RecordIntakeButton } from "@/components/workspace-record-intake";
import { ApiError, getApiSource, invalidateApiRead, productApi, workspaceRecordApi } from "@/lib/product-api/client";
import type { Claim, DocumentSummary, Evidence, ProductSummary } from "@/lib/product-api/types";
import type { RecordCitation, RecordFile, WorkspaceRecord } from "@/lib/product-api/workspace-records";
import { Button, Icon, formatDate } from "@/components/ui";

import styles from "./product-detail-drawer.module.css";

type ProductDetailDrawerProps = {
  product: ProductSummary;
  photo?: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
};

type DrawerTab = "details" | "sources";

type AttributeSource = {
  citations: Array<{ citation: RecordCitation; file: RecordFile | null }>;
  claims: Claim[];
};

const attributeLabels: Record<string, string> = {
  rated_flow: "额定流量",
  flow: "流量",
  rated_head: "额定扬程",
  head: "扬程",
  power: "功率",
  rated_power: "额定功率",
  voltage: "电压",
  temperature: "温度",
  pressure: "压力",
  efficiency: "效率",
  material: "材质",
  capability: "产品能力",
  certificate: "证书资料",
  drive: "驱动方式",
  use: "用途",
  frequency: "频率",
};

function errorMessage(reason: unknown, fallback: string) {
  return reason instanceof ApiError ? reason.message : fallback;
}

function attributeLabel(value: string) {
  const key = value.trim().toLocaleLowerCase();
  return attributeLabels[key] ?? value.trim();
}

function canonicalAttribute(value: string) {
  return attributeLabel(value).toLocaleLowerCase();
}

function normalizedValue(value: string) {
  return value
    .trim()
    .replaceAll("m3/h", "m³/h")
    .replaceAll("m3 / h", "m³/h")
    .replace(/\s+/g, "");
}

function valuesMatch(left: string, leftUnit: string | null | undefined, right: string, rightUnit: string | null | undefined) {
  const leftValue = normalizedValue(`${left}${leftUnit ?? ""}`);
  const rightValue = normalizedValue(`${right}${rightUnit ?? ""}`);
  return Boolean(leftValue && rightValue && leftValue === rightValue);
}

function citationMatches(attribute: ProductSummary["attributes"][number], citation: RecordCitation) {
  return canonicalAttribute(attribute.name) === canonicalAttribute(citation.field)
    && valuesMatch(attribute.value, attribute.unit, citation.value, null);
}

function claimMatches(attribute: ProductSummary["attributes"][number], claim: Claim) {
  return claim.kind === "product_spec"
    && claim.status === "accepted"
    && canonicalAttribute(attribute.name) === canonicalAttribute(claim.value.attribute)
    && valuesMatch(attribute.value, attribute.unit, claim.value.value, claim.value.unit);
}

function displayName(product: ProductSummary) {
  const name = product.name.trim();
  const sku = product.sku.trim();
  if (!sku) return name;
  const prefix = `${sku} `;
  return name.toLocaleLowerCase().startsWith(prefix.toLocaleLowerCase())
    ? name.slice(prefix.length).trim()
    : name;
}

function validPhoto(value: string | undefined) {
  return Boolean(value && /^[a-z0-9_-]+$/i.test(value));
}

function displayUnit(value: string) {
  return value.trim().toLocaleLowerCase() === "m3/h" ? "m³/h" : value.trim();
}

function displayValue(value: string, unit: string | null) {
  const trimmedValue = value.trim();
  const trimmedUnit = unit?.trim() ?? "";
  if (!trimmedUnit || normalizedValue(trimmedValue).includes(normalizedValue(trimmedUnit))) return trimmedValue;
  return `${trimmedValue} ${displayUnit(trimmedUnit)}`;
}

function claimSummary(claim: Claim) {
  switch (claim.kind) {
    case "product_spec":
      return `${attributeLabel(claim.value.attribute)} · ${displayValue(claim.value.value, claim.value.unit)}`;
    case "test_result":
      return `${claim.value.product_model} · ${attributeLabel(claim.value.attribute)} · ${displayValue(claim.value.value, claim.value.unit)}`;
    case "certification":
      return `${claim.value.scheme} · ${claim.value.certificate_reference}`;
    case "delivery_reference":
      return `${claim.value.reference_id} · ${claim.value.quantity} ${claim.value.unit}`;
    case "legal_identifier":
      return `${claim.value.scheme} · ${claim.value.identifier}`;
  }
}

function parseStateLabel(value: DocumentSummary["latest_version"]["parse_state"]) {
  return ({
    pending: "等待解析",
    processing: "解析中",
    needs_review: "待复核",
    failed: "解析失败",
  } as Partial<Record<typeof value, string>>)[value] ?? null;
}

function filePageHref(file: RecordFile, page: number) {
  return `${file.url}#page=${page}`;
}

export function ProductDetailDrawer({ product, photo, onClose, onSaved }: ProductDetailDrawerProps) {
  const drawerRef = useRef<HTMLDialogElement>(null);
  const tabId = useId();
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const sourceRequestRef = useRef(0);
  const { session, source } = useSession();
  const [activeTab, setActiveTab] = useState<DrawerTab>("details");
  const [failedPhoto, setFailedPhoto] = useState(false);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [documentsLoading, setDocumentsLoading] = useState(true);
  const [documentsError, setDocumentsError] = useState<string | null>(null);
  const [record, setRecord] = useState<WorkspaceRecord | null>(null);
  const [recordLoading, setRecordLoading] = useState(false);
  const [recordError, setRecordError] = useState<string | null>(null);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [claimsError, setClaimsError] = useState<string | null>(null);
  const [expandedAttribute, setExpandedAttribute] = useState<string | null>(null);
  const [evidenceById, setEvidenceById] = useState<Record<string, Evidence>>({});
  const [evidenceLoading, setEvidenceLoading] = useState<string | null>(null);
  const [evidenceErrors, setEvidenceErrors] = useState<Record<string, string>>({});
  const [openingDocument, setOpeningDocument] = useState<string | null>(null);
  const [documentOpenError, setDocumentOpenError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadMessage, setUploadMessage] = useState<string | null>(null);

  const backend = source === "backend" || getApiSource() === "backend";
  const canUpload = Boolean(session?.capabilities.includes("evidence_upload"));
  const canEdit = backend && Boolean(session && (session.role === "owner" || session.role === "editor"));
  const imageName = validPhoto(photo) && !failedPhoto ? photo : undefined;

  useEffect(() => {
    const drawer = drawerRef.current;
    if (drawer && !drawer.open) drawer.showModal();
  }, [product.id]);

  const loadSources = useCallback(async (refresh = false) => {
    const requestId = sourceRequestRef.current + 1;
    sourceRequestRef.current = requestId;
    const subject = { type: "product" as const, id: product.id };
    if (refresh) {
      invalidateApiRead("getDocuments", subject);
      invalidateApiRead("getClaims", subject);
    }
    setDocumentsLoading(true);
    setDocumentsError(null);
    setClaimsError(null);
    setRecordError(null);
    setRecordLoading(backend);
    setDocumentOpenError(null);

    const updateIfCurrent = (update: () => void) => {
      if (sourceRequestRef.current === requestId) update();
    };

    await Promise.all([
      productApi.getDocuments(subject).then((result) => {
        updateIfCurrent(() => setDocuments(result.items));
      }).catch((reason) => {
        updateIfCurrent(() => {
          setDocuments([]);
          setDocumentsError(errorMessage(reason, "产品资料暂时无法读取，请重试。"));
        });
      }).finally(() => {
        updateIfCurrent(() => setDocumentsLoading(false));
      }),
      productApi.getClaims(subject).then((result) => {
        updateIfCurrent(() => setClaims(result.items));
      }).catch((reason) => {
        updateIfCurrent(() => {
          setClaims([]);
          setClaimsError(errorMessage(reason, "已记录规格来源暂时无法读取，请重试。"));
        });
      }),
      backend
        ? workspaceRecordApi.record("product", product.id).then((result) => {
          updateIfCurrent(() => setRecord(result));
        }).catch((reason) => {
          updateIfCurrent(() => {
            setRecord(null);
            setRecordError(errorMessage(reason, "核对资料暂时无法读取，请重试。"));
          });
        }).finally(() => {
          updateIfCurrent(() => setRecordLoading(false));
        })
        : Promise.resolve(),
    ]);
  }, [backend, product.id]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadSources(); }, 0);
    return () => {
      window.clearTimeout(timer);
      sourceRequestRef.current += 1;
    };
  }, [loadSources, product.id]);

  const attributeSources = useMemo(() => {
    const byKey = new Map<string, AttributeSource>();
    for (const attribute of product.attributes) {
      const key = `${attribute.name}:${attribute.value}:${attribute.unit ?? ""}`;
      byKey.set(key, {
        citations: record?.sources
          .filter((citation) => citationMatches(attribute, citation))
          .map((citation) => ({ citation, file: record.files.find((file) => file.id === citation.file_id) ?? null })) ?? [],
        claims: claims.filter((claim) => claimMatches(attribute, claim)),
      });
    }
    return byKey;
  }, [claims, record, product.attributes]);

  const loadEvidence = useCallback(async (attributeKey: string, sourceData: AttributeSource) => {
    const evidenceIds = [...new Set(sourceData.claims.flatMap((claim) => claim.evidence_ids))];
    const missing = evidenceIds.filter((evidenceId) => !evidenceById[evidenceId]);
    if (!missing.length) return;
    setEvidenceLoading(attributeKey);
    setEvidenceErrors((current) => {
      const next = { ...current };
      delete next[attributeKey];
      return next;
    });
    const results = await Promise.allSettled(missing.map((evidenceId) => productApi.getSharedEvidence({ type: "product", id: product.id }, evidenceId)));
    const loaded: Record<string, Evidence> = {};
    let failed = false;
    results.forEach((result, index) => {
      if (result.status === "fulfilled") loaded[missing[index]] = result.value;
      else failed = true;
    });
    if (Object.keys(loaded).length) setEvidenceById((current) => ({ ...current, ...loaded }));
    if (failed) setEvidenceErrors((current) => ({ ...current, [attributeKey]: "来源证据暂时无法读取，请重试。" }));
    setEvidenceLoading(null);
  }, [evidenceById, product.id]);

  function toggleAttribute(attributeKey: string, sourceData: AttributeSource) {
    if (expandedAttribute === attributeKey) {
      setExpandedAttribute(null);
      return;
    }
    setExpandedAttribute(attributeKey);
    void loadEvidence(attributeKey, sourceData);
  }

  async function openDocument(document: DocumentSummary) {
    setOpeningDocument(document.latest_version.id);
    setDocumentOpenError(null);
    try {
      if (backend) {
        window.open(`/api/v1/knowledge/products/${encodeURIComponent(product.id)}/documents/${encodeURIComponent(document.latest_version.id)}/file`, "_blank", "noopener,noreferrer");
      } else {
        const access = await productApi.getFile(document.latest_version.id);
        window.open(access.url, "_blank", "noopener,noreferrer");
      }
    } catch (reason) {
      setDocumentOpenError(errorMessage(reason, "文件链接暂时无法生成，请重试。"));
    } finally {
      setOpeningDocument(null);
    }
  }

  async function pollUploadJob(jobId: string) {
    for (let attempt = 0; attempt < 22; attempt += 1) {
      const job = await productApi.getJob(jobId);
      if (job.status === "needs_review" || job.status === "succeeded") return;
      if (job.status === "failed") throw new ApiError(422, job.error_code ?? "upload_failed", job.error ?? "文件处理未能完成，请重试。");
      await new Promise<void>((resolve) => window.setTimeout(resolve, 700));
    }
    throw new ApiError(408, "upload_pending", "文件仍在后台处理，请稍后刷新资料来源。");
  }

  async function uploadFile(file: File) {
    const isPdf = file.type === "application/pdf" || file.name.toLocaleLowerCase().endsWith(".pdf");
    const limit = backend ? 3 * 1024 * 1024 : 6_000_000;
    if (!isPdf) {
      setUploadError("目前只支持 PDF 文件。");
      return;
    }
    if (file.size <= 0 || file.size > limit) {
      setUploadError(backend ? "PDF 文件需大于 0 且不超过 3 MiB。" : "PDF 文件需大于 0 且不超过 6 MB。");
      return;
    }
    setUploading(true);
    setUploadError(null);
    setUploadMessage("正在上传 PDF…");
    try {
      if (backend) {
        const saved = await productApi.saveProductDocument(product.id, file);
        setUploadMessage(`已保存第 ${saved.version} 版资料。`);
      } else {
        const accepted = await productApi.uploadDocument({
          subject: { type: "product", id: product.id, base_knowledge_revision: product.knowledge_revision },
          file,
        });
        setUploadMessage("资料已提交，正在等待处理…");
        await pollUploadJob(accepted.job_id);
        setUploadMessage("资料已上传，等待后续复核。");
      }
      await loadSources(true);
      await onSaved();
    } catch (reason) {
      setUploadError(errorMessage(reason, "文件上传未能完成，请重试。"));
      setUploadMessage(null);
    } finally {
      setUploading(false);
    }
  }

  function handleUploadChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void uploadFile(file);
  }

  const heading = displayName(product);

  return (
    <dialog
      ref={drawerRef}
      className={styles.drawer}
      aria-label={`${product.sku} ${heading} 产品详情`}
      onClose={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) drawerRef.current?.close();
      }}
    >
      <header className={styles.drawerHeader}>
        <h2>产品详情</h2>
        <button type="button" className={styles.drawerClose} aria-label="关闭产品详情" onClick={() => drawerRef.current?.close()}>
          <Icon name="close" size={19} />
        </button>
      </header>
      <div className={styles.drawerBody}>
        <div className={`${styles.productIdentity} ${imageName ? "" : styles.productIdentityWithoutPhoto}`}>
          {imageName ? <div className={styles.productPhoto}>
            <Image src={`/images/company-products/${imageName}.webp`} alt="" fill unoptimized onError={() => setFailedPhoto(true)} />
          </div> : null}
          <div className={styles.productCopy}>
            <h1>{heading}</h1>
            <p>{product.sku}</p>
          </div>
          {canEdit ? <RecordIntakeButton kind="product" recordId={product.id} label="编辑" triggerClassName={styles.editButton} onSaved={(saved) => {
            setRecord(saved);
            void onSaved();
            void loadSources(true);
          }} /> : null}
        </div>

        <div className={styles.tabs} role="tablist" aria-label="产品资料">
          {(["details", "sources"] as const).map((tab) => {
            const label = tab === "details" ? "详情" : "来源";
            return <button key={tab} type="button" role="tab" id={`${tabId}-${tab}`} aria-selected={activeTab === tab}
              aria-controls={`${tabId}-panel`} tabIndex={activeTab === tab ? 0 : -1} className={styles.tab}
              data-active={activeTab === tab || undefined} onClick={() => setActiveTab(tab)} onKeyDown={(event) => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const next = event.key === "Home" ? "details" : event.key === "End" ? "sources" : tab === "details" ? "sources" : "details";
                setActiveTab(next);
                document.getElementById(`${tabId}-${next}`)?.focus();
              }}>{label}</button>;
          })}
        </div>

        <div id={`${tabId}-panel`} role="tabpanel" aria-labelledby={`${tabId}-${activeTab}`} className={styles.tabPanel}>
          {activeTab === "details" ? <DetailsPanel product={product} attributeSources={attributeSources}
            expandedAttribute={expandedAttribute} evidenceById={evidenceById} evidenceLoading={evidenceLoading}
            evidenceErrors={evidenceErrors} onExpand={toggleAttribute} onRetryEvidence={loadEvidence} /> : <SourcesPanel backend={backend}
            documents={documents} documentsLoading={documentsLoading} documentsError={documentsError}
            record={record} recordLoading={recordLoading} recordError={recordError} claims={claims} claimsError={claimsError}
            openingDocument={openingDocument} documentOpenError={documentOpenError} canUpload={canUpload}
            uploading={uploading} uploadError={uploadError} uploadMessage={uploadMessage} uploadInputRef={uploadInputRef}
            onRetry={() => void loadSources(true)} onOpenDocument={openDocument} onUploadChange={handleUploadChange}
            onOpenUpload={() => uploadInputRef.current?.click()} />}
        </div>
      </div>
    </dialog>
  );
}

function DetailsPanel({ product, attributeSources, expandedAttribute, evidenceById, evidenceLoading, evidenceErrors,
  onExpand, onRetryEvidence }: {
  product: ProductSummary;
  attributeSources: Map<string, AttributeSource>;
  expandedAttribute: string | null;
  evidenceById: Record<string, Evidence>;
  evidenceLoading: string | null;
  evidenceErrors: Record<string, string>;
  onExpand: (key: string, sourceData: AttributeSource) => void;
  onRetryEvidence: (key: string, sourceData: AttributeSource) => Promise<void>;
}) {
  return <section className={styles.detailsSection} aria-labelledby="product-specifications-heading">
    <div className={styles.sectionHeading}>
      <h3 id="product-specifications-heading">产品规格</h3>
    </div>
    {product.attributes.length ? <div className={styles.specRows}>
      {product.attributes.map((attribute) => {
        const key = `${attribute.name}:${attribute.value}:${attribute.unit ?? ""}`;
        const sourceData = attributeSources.get(key) ?? { citations: [], claims: [] };
        const evidenceIds = new Set(sourceData.claims.flatMap((claim) => claim.evidence_ids));
        const hasSource = sourceData.citations.length > 0 || evidenceIds.size > 0;
        const expanded = expandedAttribute === key;
        return <div key={key} className={styles.specRowGroup}>
          <div className={styles.specRow}>
            <span className={styles.specLabel}>{attributeLabel(attribute.name)}</span>
            <span className={styles.specValue}>{displayValue(attribute.value, attribute.unit)}</span>
            {hasSource ? <button type="button" className={styles.sourceChevron} aria-label={`${attributeLabel(attribute.name)}的来源`} aria-expanded={expanded}
              onClick={() => onExpand(key, sourceData)}><Icon name="chevron" size={17} /></button> : null}
          </div>
          {expanded ? <AttributeSourceDetails sourceData={sourceData} evidenceById={evidenceById} loading={evidenceLoading === key}
            error={evidenceErrors[key]} onRetry={() => onRetryEvidence(key, sourceData)} /> : null}
        </div>;
      })}
    </div> : <p className={styles.empty}>暂无已记录的产品规格。</p>}
  </section>;
}

function AttributeSourceDetails({ sourceData, evidenceById, loading, error, onRetry }: {
  sourceData: AttributeSource;
  evidenceById: Record<string, Evidence>;
  loading: boolean;
  error?: string;
  onRetry: () => void;
}) {
  return <div className={styles.attributeSources}>
    {sourceData.citations.map(({ citation, file }) => <CitationDetail key={`${citation.file_id}:${citation.page}:${citation.field}:${citation.value}`} citation={citation} file={file} />)}
    {loading ? <span className={styles.loadingHint} role="status">正在读取来源证据…</span> : null}
    {error ? <div className={styles.inlineError} role="alert"><span>{error}</span><Button type="button" tone="quiet" onClick={onRetry}>重试</Button></div> : null}
    {[...new Set(sourceData.claims.flatMap((claim) => claim.evidence_ids))].map((evidenceId) => {
      const evidence = evidenceById[evidenceId];
      if (!evidence) return null;
      return <EvidenceDetail key={evidenceId} evidence={evidence} />;
    })}
    {!loading && !error && !sourceData.citations.length && !sourceData.claims.some((claim) => claim.evidence_ids.length) ? <span className={styles.empty}>暂无可展开的来源细节。</span> : null}
  </div>;
}

function CitationDetail({ citation, file }: { citation: RecordCitation; file: RecordFile | null }) {
  return <div className={styles.citationDetail}>
    <strong>{citation.value}</strong>
    {citation.quote ? <SourceExcerpt quote={citation.quote} /> : null}
    {file ? <a href={filePageHref(file, citation.page)} target="_blank" rel="noreferrer">{file.filename} · 第 {citation.page} 页</a> : <span>第 {citation.page} 页</span>}
  </div>;
}

function EvidenceDetail({ evidence }: { evidence: Evidence }) {
  return <div className={styles.citationDetail}>
    {evidence.summary ? <strong>{evidence.summary}</strong> : null}
    {evidence.quote ? <SourceExcerpt quote={evidence.quote} translation={evidence.translation_zh} language={evidence.language} /> : null}
    <div className={styles.evidenceMeta}>
      {evidence.page_index !== null && evidence.page_index !== undefined ? <span>第 {evidence.page_index + 1} 页</span> : null}
      {evidence.source_url ? <a href={evidence.source_url} target="_blank" rel="noreferrer">打开来源</a> : null}
    </div>
  </div>;
}

function SourcesPanel({ backend, documents, documentsLoading, documentsError, record, recordLoading, recordError, claims,
  claimsError, openingDocument, documentOpenError, canUpload, uploading, uploadError, uploadMessage, uploadInputRef,
  onRetry, onOpenDocument, onUploadChange, onOpenUpload }: {
  backend: boolean;
  documents: DocumentSummary[];
  documentsLoading: boolean;
  documentsError: string | null;
  record: WorkspaceRecord | null;
  recordLoading: boolean;
  recordError: string | null;
  claims: Claim[];
  claimsError: string | null;
  openingDocument: string | null;
  documentOpenError: string | null;
  canUpload: boolean;
  uploading: boolean;
  uploadError: string | null;
  uploadMessage: string | null;
  uploadInputRef: React.RefObject<HTMLInputElement | null>;
  onRetry: () => void;
  onOpenDocument: (document: DocumentSummary) => Promise<void>;
  onUploadChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onOpenUpload: () => void;
}) {
  const documentIds = new Set(documents.flatMap(document => [document.id, document.latest_version.id]));
  const recordFiles = record?.files.filter(file => !documentIds.has(file.id)) ?? [];
  const hasRecord = Boolean(recordFiles.length || record?.sources.length);
  const proposedClaims = claims.filter((claim) => claim.status === "proposed");
  return <div className={styles.sourcesPanel}>
    <section className={styles.sourceSection} aria-labelledby="product-documents-heading">
      <div className={styles.sectionHeading}>
        <h3 id="product-documents-heading">产品资料</h3>
        {canUpload ? <>
          <input ref={uploadInputRef} className={styles.uploadInput} type="file" accept=".pdf,application/pdf" disabled={uploading} onChange={onUploadChange} />
          <Button type="button" tone="quiet" className={styles.uploadButton} disabled={uploading} onClick={onOpenUpload}><Icon name="upload" size={14} />{uploading ? "上传中…" : "上传 PDF"}</Button>
        </> : null}
      </div>
      {uploadMessage ? <p className={styles.success} role="status">{uploadMessage}</p> : null}
      {uploadError ? <p className={styles.inlineError} role="alert">{uploadError}</p> : null}
      {documentsLoading ? <p className={styles.loadingHint} role="status">正在读取产品资料…</p> : null}
      {documentsError ? <div className={styles.errorBlock} role="alert"><span>{documentsError}</span><Button type="button" tone="quiet" onClick={onRetry}>重试</Button></div> : null}
      {documentOpenError ? <p className={styles.inlineError} role="alert">{documentOpenError}</p> : null}
      {!documentsLoading && !documentsError && !documents.length ? <p className={styles.empty}>暂无已记录的产品资料。</p> : null}
      {documents.length ? <ul className={styles.sourceList}>
        {documents.map((document) => {
          const state = parseStateLabel(document.latest_version.parse_state);
          return <li key={document.id} className={styles.sourceItem}>
            <div className={styles.sourceTitle}>
              <span className={styles.documentTitle}>{document.title}</span>
              <button type="button" className={styles.sourceLink} disabled={openingDocument === document.latest_version.id} onClick={() => void onOpenDocument(document)}>
                <Icon name="file" size={16} /><span>打开原文件</span>
              </button>
            </div>
            <div className={styles.sourceMeta}><span>第 {document.latest_version.version_no} 版</span><span>{formatDate(document.updated_at)}</span>{state ? <span className={styles.actionableStatus}>{state}</span> : null}</div>
          </li>;
        })}
      </ul> : null}
    </section>

    {backend && (recordLoading || recordError || hasRecord) ? <section className={styles.sourceSection} aria-label="已核对资料">
      {recordFiles.length ? <div className={styles.sectionHeading}><h3>其他来源</h3></div> : null}
      {recordLoading ? <p className={styles.loadingHint} role="status">正在读取核对资料…</p> : null}
      {recordError ? <div className={styles.errorBlock} role="alert"><span>{recordError}</span><Button type="button" tone="quiet" onClick={onRetry}>重试</Button></div> : null}
      {!recordLoading && !recordError && !hasRecord ? <p className={styles.empty}>暂无已核对的文件或引用。</p> : null}
      {recordFiles.length ? <ul className={styles.sourceList}>
        {recordFiles.map((file) => <li key={file.id} className={styles.sourceItem}><a className={styles.fileLink} href={file.url} target="_blank" rel="noreferrer"><Icon name="file" size={16} />{file.filename}</a></li>)}
      </ul> : null}
      {record?.sources.length ? <details className={styles.citationDisclosure}>
        <summary>规格引用 · {record.sources.length}<Icon name="chevron" size={17} /></summary>
        <ul className={styles.sourceList}>
        {record.sources.map((citation) => <li key={`${citation.file_id}:${citation.page}:${citation.field}:${citation.value}`} className={styles.citationItem}>
          <strong>{attributeLabel(citation.field)} · {citation.value}</strong>
          {citation.quote ? <SourceExcerpt quote={citation.quote} /> : null}
          {record.files.find((file) => file.id === citation.file_id) ? <a className={styles.fileLink} href={filePageHref(record.files.find((file) => file.id === citation.file_id)!, citation.page)} target="_blank" rel="noreferrer">{record.files.find((file) => file.id === citation.file_id)!.filename} · 第 {citation.page} 页</a> : <span className={styles.sourceMeta}>第 {citation.page} 页</span>}
        </li>)}
        </ul>
      </details> : null}
    </section> : null}

    {proposedClaims.length ? <details className={styles.pendingDisclosure}>
      <summary>待复核 · {proposedClaims.length}</summary>
      <ul>
        {proposedClaims.map((claim) => <li key={claim.id}>{claimSummary(claim)}</li>)}
      </ul>
    </details> : null}

    {claimsError ? <div className={styles.errorBlock} role="alert"><span>{claimsError}</span><Button type="button" tone="quiet" onClick={onRetry}>重试</Button></div> : null}
  </div>;
}
