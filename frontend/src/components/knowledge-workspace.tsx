"use client";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type RefObject } from "react";

import { Dropdown } from "@/components/dropdown";
import { useSession, WorkspaceShell } from "@/components/app-shell";
import { RecordIntakeButton, RecordSources } from "@/components/workspace-record-intake";
import { WorkspaceOnboarding } from "@/components/workspace-onboarding";
import { PageEntrance } from "@/components/page-entrance";
import { ApiError, invalidateApiRead, peekApiRead, productApi } from "@/lib/product-api/client";
import type { Claim, ClaimValue, CompanyDetail, DocumentSummary, Evidence, Job, Knowledge, ProductSummary, VersionedSubject } from "@/lib/product-api/types";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import { Button, EmptyState, ErrorState, fieldClass, formatDate, Icon, LoadingBlock, StatusPill } from "@/components/ui";
import { OwnCompanyProfile } from "@/components/own-company-profile";
import { FilesWorkspace } from "@/app/files/workspace";

import styles from "./knowledge-workspace.module.css";
import companyStyles from "./own-company.module.css";
import drawerStyles from "./companies-workspace.module.css";

const MAX_UPLOAD_BYTES = 6_000_000;
type ProductTab = "overview" | "specifications" | "documents" | "pending";
const companyTabs = { products: "产品目录", files: "公司文件" } as const;
type CompanyTab = keyof typeof companyTabs;

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function claimLabel(claim: Claim) {
  return ({
    legal_identifier: "法律标识",
    product_spec: "产品规格",
    test_result: "测试结果",
    certification: "认证证书",
    delivery_reference: "交付记录",
  } as Record<Claim["kind"], string>)[claim.kind];
}

function claimSummary(claim: Claim) {
  switch (claim.kind) {
    case "legal_identifier":
      return `${claim.value.scheme} · ${claim.value.identifier}${claim.value.jurisdiction ? ` · ${claim.value.jurisdiction}` : ""}`;
    case "product_spec":
      return `${attributeLabel(claim.value.attribute)}：${claim.value.value}${claim.value.unit ? ` ${attributeUnit(claim.value.unit)}` : ""}`;
    case "test_result":
      return `${claim.value.product_model} · ${attributeLabel(claim.value.attribute)} ${claim.value.value}${claim.value.unit ? ` ${attributeUnit(claim.value.unit)}` : ""} · ${claim.value.conditions}`;
    case "certification":
      return `${claim.value.scheme} · ${claim.value.certificate_reference} · ${claim.value.issuer}`;
    case "delivery_reference":
      return `${claim.value.reference_id} · ${claim.value.quantity} ${claim.value.unit}`;
  }
}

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
  capability: "已记录能力",
  certificate: "已记录证书资料",
};

function attributeLabel(value: string) {
  return attributeLabels[value.toLowerCase()] ?? value;
}

function attributeUnit(value: string) {
  return value.trim().toLowerCase() === "m3/h" ? "m³/h" : value;
}

function attributeValue(value: string, unit: string | null | undefined) {
  return `${value}${unit ? ` ${attributeUnit(unit)}` : ""}`;
}

function fileSizeLabel(value: number | null | undefined) {
  if (value === null || value === undefined) return null;
  if (value < 1024) return `${value} B`;
  const kilobytes = value / 1024;
  if (kilobytes < 1024) return `${Math.round(kilobytes)} KB`;
  return `${(kilobytes / 1024).toFixed(1)} MB`;
}

function productModelLabel(product: ProductSummary) {
  const sku = product.sku.trim();
  if (!sku || product.name.toLocaleLowerCase().includes(sku.toLocaleLowerCase())) return null;
  return sku;
}

function productDetailsHref(productId: string) {
  return `/knowledge/products/${encodeURIComponent(productId)}`;
}

function normalizedDocumentLabel(value: string) {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

function sourceSystemLabel(value: string) {
  return ({
    product_document: "产品资料",
    feishu: "飞书",
    feishu_document: "飞书文档",
  } as Record<string, string>)[value] ?? value;
}

function jobStatusLabel(status: Job["status"]) {
  return ({ queued: "排队中", running: "处理中", needs_review: "等待复核", succeeded: "已完成", failed: "处理失败" } as Record<Job["status"], string>)[status];
}



function reviewLabel(status: Claim["status"]) {
  return ({ proposed: "待复核", accepted: "已接受", rejected: "已拒绝", superseded: "已被替代" } as Record<Claim["status"], string>)[status];
}

function parseLabel(state: DocumentSummary["latest_version"]["parse_state"]) {
  return ({ pending: "等待解析", processing: "解析中", ready: "可引用", needs_review: "待复核", failed: "解析失败" } as Record<typeof state, string>)[state];
}

function parseTone(state: DocumentSummary["latest_version"]["parse_state"]) {
  if (state === "ready") return "good" as const;
  if (state === "needs_review" || state === "processing") return "warn" as const;
  if (state === "failed") return "bad" as const;
  return "muted" as const;
}

function productSubject(product: ProductSummary): VersionedSubject {
  return { type: "product", id: product.id, base_knowledge_revision: product.knowledge_revision };
}

function sharedEvidenceSubject(claim: Claim) {
  return claim.subject.type === "company" || claim.subject.type === "product"
    ? { type: claim.subject.type, id: claim.subject.id }
    : null;
}

function evidenceLabel(evidence: Evidence | undefined, index: number) {
  if (!evidence) return `来源 ${index + 1}`;
  const detail = evidence.summary?.trim() || evidence.quote?.trim().replace(/\s+/g, " ").slice(0, 64);
  return detail ? `来源 ${index + 1} · ${detail}` : `来源 ${index + 1} · ${evidence.provenance.source_system}`;
}

export function KnowledgeWorkspace() {
  return <WorkspaceShell active="/knowledge">
    <div className={companyStyles.companyWorkspace}>
      <header className={companyStyles.pageHeader}>
        <h1>我们公司</h1>
        <p>管理公司资料与产品目录</p>
      </header>
      <CompanyOverview />
    </div>
  </WorkspaceShell>;
}

export function ProductKnowledgeWorkspace({ productId }: { productId: string }) {
  return <WorkspaceShell active="/knowledge"><ProductContextHeader /><KnowledgeContent productId={productId} /></WorkspaceShell>;
}

function ProductContextHeader() {
  return <div className={styles.productContextHeader}>
    <Link href="/knowledge" className={styles.productContextBack}><span aria-hidden="true"><Icon name="chevron" size={17} /></span>返回公司总览</Link>
    <span className={styles.productContextDivider} aria-hidden="true">|</span>
    <span className={styles.productContextLabel}>产品知识库</span>
  </div>;
}

function CompanyOverview() {
  const sessionState = useSession();
  const initialKnowledge = peekApiRead("getKnowledge");
  const tabId = useId();
  const [tab, setTab] = useState<CompanyTab>("products");
  const [filesOpened, setFilesOpened] = useState(false);
  const [query, setQuery] = useState("");
  const [openedProduct, setOpenedProduct] = useState<ProductSummary | null>(null);
  const productTrigger = useRef<HTMLAnchorElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [knowledge, setKnowledge] = useState<Knowledge | null>(() => initialKnowledge ?? null);
  const [company, setCompany] = useState<CompanyDetail | null>(null);
  const [loading, setLoading] = useState(() => initialKnowledge === undefined);
  const [error, setError] = useState<string | null>(null);
  const [companyError, setCompanyError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const knowledgeReadVersion = useApiReadVersion("getKnowledge", []);

  const loadKnowledge = useCallback(async () => {
    const cached = peekApiRead("getKnowledge");
    setLoading(cached === undefined);
    setError(null);
    setCompanyError(null);
    try {
      const result = await productApi.getKnowledge();
      setKnowledge(result);
    } catch (reason) {
      setError(apiMessage(reason, "公司知识暂时无法读取，请重试。"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadKnowledge(); }, 0);
    return () => window.clearTimeout(timer);
  }, [knowledgeReadVersion, loadKnowledge, reloadToken]);

  const retryKnowledge = useCallback(() => {
    invalidateApiRead("getKnowledge");
    setLoading(true);
    setReloadToken((value) => value + 1);
  }, []);
  const manufacturerId = knowledge?.manufacturer?.id;
  const companyReadVersion = useApiReadVersion("getCompany", [manufacturerId ?? ""]);
  const retryCompany = useCallback(() => {
    if (manufacturerId) invalidateApiRead("getCompany", manufacturerId);
    setReloadToken((value) => value + 1);
  }, [manufacturerId]);
  useEffect(() => {
    if (!manufacturerId) return;
    let cancelled = false;
    productApi.getCompany(manufacturerId).then((result) => {
      if (!cancelled) {
        setCompany(result);
      }
    }).catch((reason: unknown) => {
      if (!cancelled) setCompanyError(apiMessage(reason, "公司详情暂时无法读取，先显示已缓存的概要。"));
    });
    return () => { cancelled = true; };
  }, [companyReadVersion, manufacturerId, reloadToken]);

  if (loading && !knowledge) return <div className={`${styles.panel} signal-panel p-7`}><LoadingBlock lines={8} /></div>;
  if (error && !knowledge) return <ErrorState message={error} onRetry={retryKnowledge} />;
  if (!knowledge) return <EmptyState icon="building" title="还没有公司知识" description="先在业务服务中配置制造商与产品，资料和事实才能在这里共享。" />;
  if (sessionState.source === "backend" && sessionState.session?.role === "owner" && !knowledge.manufacturer) {
    return <div className={styles.page}>
      <RecordIntakeButton kind="company" label="新增本公司档案" ourCompany onSaved={() => { void loadKnowledge(); }} />
      <WorkspaceOnboarding onPublished={() => { void loadKnowledge(); }} />
    </div>;
  }
  if (!knowledge.manufacturer) return <EmptyState icon="building" title="公司知识尚未完成设置" description="工作区还没有可用的制造商。完成初始化后，这里会显示公司资料和产品列表。" />;

  const manufacturer = knowledge.manufacturer;
  const companyDetails = company?.id !== manufacturer.id ? null : company;
  const canEditCompany = sessionState.source === "backend" && sessionState.session?.role === "owner";
  const canEditProducts = canEditCompany || (sessionState.source === "backend" && sessionState.session?.role === "editor");

  function selectTab(next: CompanyTab) {
    setTab(next);
    if (next === "files") setFilesOpened(true);
  }

  function openProduct(product: ProductSummary, trigger: HTMLAnchorElement) {
    productTrigger.current = trigger;
    setOpenedProduct(product);
  }

  function closeProduct() {
    setOpenedProduct(null);
    const trigger = productTrigger.current;
    (trigger?.isConnected ? trigger : searchRef.current)?.focus({ preventScroll: true });
    productTrigger.current = null;
  }

  return <PageEntrance ready={!loading}>
    <div className={`${styles.page} ${styles.overviewPage}`}>
      {error || companyError ? <div className={styles.alertStack}>
        {companyError ? <div className={styles.errorNotice}><span className={styles.noticeMessage}><Icon name="warning" size={15} />{companyError}</span><Button tone="quiet" className="signal-button min-h-8 px-2.5 py-1.5 text-[11px]" onClick={retryCompany}><Icon name="refresh" size={13} />刷新</Button></div> : null}
        {error ? <div className={styles.errorNotice}><span className={styles.noticeMessage}><Icon name="warning" size={15} />{error}</span><Button tone="quiet" className="signal-button min-h-8 px-2.5 py-1.5 text-[11px]" onClick={retryKnowledge}><Icon name="refresh" size={13} />刷新</Button></div> : null}
      </div> : null}

      <div className={companyStyles.companyFrame}>
        <OwnCompanyProfile key={manufacturer.id} manufacturer={manufacturer} company={companyDetails}
          canEdit={canEditCompany} onSaved={loadKnowledge} />
        <section className={companyStyles.catalogue} aria-label="公司产品与文件">
          <div className={companyStyles.tabs} role="tablist" aria-label="公司资料">
            {(Object.entries(companyTabs) as [CompanyTab, string][]).map(([value, label]) => (
              <button key={value} type="button" role="tab" id={`${tabId}-${value}`}
                aria-label={value === "products" ? "产品目录" : label}
                aria-selected={tab === value} aria-controls={`${tabId}-${value}-panel`} tabIndex={tab === value ? 0 : -1}
                onClick={() => selectTab(value)} onKeyDown={event => {
                  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                  event.preventDefault();
                  const next = event.key === "Home" ? "products" : event.key === "End" ? "files"
                    : value === "products" ? "files" : "products";
                  selectTab(next);
                  document.getElementById(`${tabId}-${next}`)?.focus();
                }}><span>{label}</span>{value === "products" ? <span className={companyStyles.tabCount} aria-hidden="true">{knowledge.products.length}</span> : null}</button>
            ))}
          </div>
          <div className={companyStyles.tabPanel} role="tabpanel" id={`${tabId}-products-panel`} aria-labelledby={`${tabId}-products`} tabIndex={0}
            hidden={tab !== "products"}>
            {tab === "products" && <>
              <div className={companyStyles.productToolbar}>
                <label className={companyStyles.search}>
                  <Icon name="search" size={16} />
                  <input ref={searchRef} type="search" aria-label="搜索产品" placeholder="搜索产品名称或型号" value={query} onChange={event => setQuery(event.target.value)} />
                </label>
                {canEditProducts ? <RecordIntakeButton kind="product" manufacturerId={manufacturer.id} label="添加产品"
                  primary triggerClassName={companyStyles.primaryButton} onSaved={() => { void loadKnowledge(); }} /> : null}
              </div>
              <ProductCatalogue products={knowledge.products} query={query} canEdit={canEditProducts} onOpen={openProduct} onSaved={loadKnowledge} />
            </>}
          </div>
          <div className={companyStyles.tabPanel} role="tabpanel" id={`${tabId}-files-panel`} aria-labelledby={`${tabId}-files`} tabIndex={0}
            hidden={tab !== "files"}>
            {filesOpened && <FilesWorkspace key={manufacturer.id} companyId={manufacturer.id} embedded />}
          </div>
        </section>
      </div>
      {openedProduct ? <ProductDrawer product={knowledge.products.find(product => product.id === openedProduct.id) ?? openedProduct}
        onClose={closeProduct} /> : null}
    </div>
  </PageEntrance>;
}

function ProductDrawer({ product, onClose }: { product: ProductSummary; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const model = productModelLabel(product);

  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) {
      node.showModal();
      closeButton.current?.focus({ preventScroll: true });
    }
  }, []);

  return <dialog ref={dialog} className={`${drawerStyles.drawer} ${styles.productDrawer}`}
    aria-label={model ? `${model} ${product.name}` : product.name}
    onClose={event => { if (event.target === event.currentTarget) onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
    <header className={drawerStyles.drawerHeader}>
      <Link className={styles.fullProductLink} href={productDetailsHref(product.id)}>
        打开完整详情 <Icon name="arrow" size={14} />
      </Link>
      <button ref={closeButton} type="button" className={drawerStyles.drawerClose} aria-label="关闭产品详情"
        onClick={() => dialog.current?.close()}><Icon name="close" size={19} /></button>
    </header>
    <div className={drawerStyles.drawerBody}>
      <KnowledgeContent key={product.id} productId={product.id} inDrawer />
    </div>
  </dialog>;
}

const productPhotos: Record<string, string> = {
  P100: "p100",
  "HL-F160": "hl-f160",
  "HL-F160D": "hl-f160d",
  "HL-C90": "hl-c90",
  "DT-96": "dt-96",
  "HL-J25": "hl-j25",
};

function filteredProducts(products: ProductSummary[], query: string) {
  const search = query.trim().toLocaleLowerCase();
  return products.filter(product => `${product.sku} ${product.name}`.toLocaleLowerCase().includes(search));
}

function ProductCatalogue({ products, query, canEdit, onOpen, onSaved }: {
  products: ProductSummary[];
  query: string;
  canEdit: boolean;
  onOpen: (product: ProductSummary, trigger: HTMLAnchorElement) => void;
  onSaved: () => Promise<void>;
}) {
  const visible = filteredProducts(products, query);

  if (!products.length) return <EmptyState icon="cube" title="还没有产品" description={canEdit ? "点击「添加产品」，可手工填写或从 PDF 核对字段。" : "产品资料将在完成复核后显示。"} />;
  if (!visible.length) return <p className={companyStyles.noProducts}>没有匹配的产品。</p>;

  return <ul className={companyStyles.productGrid}>
    {visible.map(product => <ProductCard key={product.id} product={product} canEdit={canEdit} onOpen={onOpen} onSaved={onSaved} />)}
  </ul>;
}

function ProductCard({ product, canEdit, onOpen, onSaved }: {
  product: ProductSummary;
  canEdit: boolean;
  onOpen: (product: ProductSummary, trigger: HTMLAnchorElement) => void;
  onSaved: () => Promise<void>;
}) {
  const [failedPhoto, setFailedPhoto] = useState<string>();
  const photo = productPhotos[product.sku.toUpperCase()];
  const name = product.name.startsWith(product.sku + " ") ? product.name.slice(product.sku.length).trim() : product.name;
  return <li className={companyStyles.productCard}>
    <Link href={productDetailsHref(product.id)} aria-haspopup="dialog"
      className={companyStyles.productLink} aria-label={`打开 ${product.sku} ${name} 产品详情`}
      onClick={event => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onOpen(product, event.currentTarget);
      }}>
      <div className={companyStyles.productPhoto} data-photo={photo} aria-hidden="true">
        {photo && failedPhoto !== photo ? <Image src={`/images/company-products/${photo}.webp`} alt="" fill unoptimized onError={() => setFailedPhoto(photo)} />
          : <Icon name="cube" size={40} stroke={1.2} />}
      </div>
      <div className={companyStyles.productFooter}>
        <div className={companyStyles.productCopy}>
          <h3>{name}</h3>
          <span>{product.sku}</span>
          {!photo && product.attributes.length ? <p>{product.attributes.map(attribute => attributeValue(attribute.value, attribute.unit)).join(" · ")}</p> : null}
        </div>
        <div className={companyStyles.productActions} aria-hidden="true">
          <Icon name="chevron" size={18} />
        </div>
      </div>
    </Link>
    {canEdit ? <RecordIntakeButton kind="product" recordId={product.id} label={`编辑 ${product.sku}`}
      iconOnly triggerClassName={companyStyles.editProduct} onSaved={() => { void onSaved(); }} /> : null}
  </li>;
}

function KnowledgeContent({ productId, inDrawer = false }: { productId: string; inDrawer?: boolean }) {
  const sessionState = useSession();
  const initialKnowledge = peekApiRead("getKnowledge");
  const subject = useMemo(() => ({ type: "product" as const, id: productId }), [productId]);
  const initialDocuments = peekApiRead("getDocuments", subject);
  const initialClaims = peekApiRead("getClaims", subject);
  const [knowledge, setKnowledge] = useState<Knowledge | null>(() => initialKnowledge ?? null);
  const [documents, setDocuments] = useState<DocumentSummary[]>(() => initialDocuments?.items ?? []);
  const [claims, setClaims] = useState<Claim[]>(() => initialClaims?.items ?? []);
  const [documentsLoadedFor, setDocumentsLoadedFor] = useState<string | null>(() => initialDocuments ? productId : null);
  const [claimsLoadedFor, setClaimsLoadedFor] = useState<string | null>(() => initialClaims ? productId : null);
  const [loading, setLoading] = useState(() => initialKnowledge === undefined);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [detailsReloadToken, setDetailsReloadToken] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [jobMessage, setJobMessage] = useState<string | null>(null);
  const [reviewClaimId, setReviewClaimId] = useState<string | null>(null);
  const [reviewReason, setReviewReason] = useState("已核对来源文件，按当前版本完成事实复核。");
  const [correctionClaimId, setCorrectionClaimId] = useState<string | null>(null);
  const [correctionDraft, setCorrectionDraft] = useState({ attribute: "", value: "", unit: "", evidenceId: "", reason: "修正产品规格，并保留当前来源证据。" });
  const [evidenceById, setEvidenceById] = useState<Record<string, Evidence>>({});
  const [selectedEvidenceId, setSelectedEvidenceId] = useState<string | null>(null);
  const [evidenceLoadingId, setEvidenceLoadingId] = useState<string | null>(null);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ProductTab>("overview");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const capabilities = sessionState.session?.capabilities ?? [];
  const liveBackend = sessionState.source === "backend";
  const canReview = !liveBackend && capabilities.includes("fact_review");
  const canUpload = capabilities.includes("evidence_upload");
  const selectedProduct = knowledge?.products.find((product) => product.id === productId);
  const knowledgeReadVersion = useApiReadVersion("getKnowledge", []);

  const loadKnowledge = useCallback(async () => {
    const cached = peekApiRead("getKnowledge");
    setLoading(cached === undefined);
    setError(null);
    try {
      const result = await productApi.getKnowledge();
      setKnowledge(result);
    } catch (reason) {
      setError(apiMessage(reason, "公司知识暂时无法读取，请重试。"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadKnowledge(); }, 0);
    return () => window.clearTimeout(timer);
  }, [knowledgeReadVersion, loadKnowledge, reloadToken]);

  const retryKnowledge = useCallback(() => {
    invalidateApiRead("getKnowledge");
    setLoading(true);
    setReloadToken((value) => value + 1);
  }, []);

  const hasSelectedProduct = Boolean(selectedProduct);
  const documentsReadVersion = useApiReadVersion("getDocuments", [subject]);
  const claimsReadVersion = useApiReadVersion("getClaims", [subject]);
  useEffect(() => {
    if (!hasSelectedProduct) return;
    const needsDocuments = activeTab === "documents" || activeTab === "overview";
    const needsClaims = (activeTab === "overview" && !inDrawer) || activeTab === "specifications" || activeTab === "pending";
    if (!needsDocuments && !needsClaims) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const documentsCached = needsDocuments ? peekApiRead("getDocuments", subject) : undefined;
      const claimsCached = needsClaims ? peekApiRead("getClaims", subject) : undefined;
      if (documentsCached) {
        setDocuments(documentsCached.items);
        setDocumentsLoadedFor(productId);
      }
      if (claimsCached) {
        setClaims(claimsCached.items);
        setClaimsLoadedFor(productId);
      }
      setDetailsLoading((needsDocuments && !documentsCached) || (needsClaims && !claimsCached));
      setDetailsError(null);
      Promise.all([
        needsDocuments ? productApi.getDocuments(subject) : Promise.resolve(null),
        needsClaims ? productApi.getClaims(subject) : Promise.resolve(null),
      ]).then(([documentResult, claimResult]) => {
        if (cancelled) return;
        if (documentResult) {
          setDocuments(documentResult.items);
          setDocumentsLoadedFor(productId);
        }
        if (claimResult) {
          setClaims(claimResult.items);
          setClaimsLoadedFor(productId);
        }
      }).catch((reason: unknown) => {
        if (!cancelled) setDetailsError(apiMessage(reason, "产品资料暂时无法读取，请重试。"));
      }).finally(() => {
        if (!cancelled) {
          setDetailsLoading(false);
        }
      });
    }, 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [activeTab, claimsReadVersion, detailsReloadToken, documentsReadVersion, hasSelectedProduct, inDrawer, productId, subject]);

  const refreshDetails = useCallback(() => setDetailsReloadToken((value) => value + 1), []);
  const retryDetails = useCallback(() => {
    invalidateApiRead("getDocuments", subject);
    invalidateApiRead("getClaims", subject);
    refreshDetails();
  }, [refreshDetails, subject]);

  const pollJob = useCallback(async (jobId: string) => {
    setJobMessage("资料已提交，正在等待业务服务处理…");
    for (let attempt = 0; attempt < 22; attempt += 1) {
      try {
        const next = await productApi.getJob(jobId);
        setJob(next);
        if (next.status === "needs_review") {
          setJobMessage("解析完成，有一条候选事实等待复核。");
          refreshDetails();
          return;
        }
        if (next.status === "succeeded") {
          setJobMessage("后台任务已完成，当前知识已刷新。");
          setReloadToken((value) => value + 1);
          return;
        }
        if (next.status === "failed") {
          setJobMessage(next.error ?? "后台任务未能完成，请稍后重试。");
          return;
        }
      } catch (reason) {
        setJobMessage(apiMessage(reason, "暂时无法读取后台任务状态。"));
        return;
      }
      await new Promise<void>((resolve) => window.setTimeout(resolve, 700));
    }
    setJobMessage("任务仍在后台处理；你可以稍后刷新这里查看结果。");
  }, [refreshDetails]);

  async function onFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !selectedProduct) return;
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      setToast("目前只支持 PDF 文件。");
      return;
    }
    const uploadLimit = liveBackend ? 3 * 1024 * 1024 : MAX_UPLOAD_BYTES;
    if (file.size <= 0 || file.size > uploadLimit) {
      setToast(liveBackend ? "PDF 文件需大于 0 且不超过 3 MiB。" : "PDF 文件需大于 0 且不超过 6 MB。");
      return;
    }
    setBusyAction("upload");
    setError(null);
    setJobMessage("正在上传 PDF，并创建资料版本…");
    try {
      if (liveBackend) {
        const document = await productApi.saveProductDocument(selectedProduct.id, file);
        setJobMessage(`已保存第 ${document.version} 版，后续商机会引用最新资料。`);
        refreshDetails();
        setReloadToken(value => value + 1);
      } else {
        const accepted = await productApi.uploadDocument({ subject: productSubject(selectedProduct), file });
        await pollJob(accepted.job_id);
      }
    } catch (reason) {
      setError(apiMessage(reason, "文件上传未能完成，请重试。"));
      setJobMessage(null);
    } finally {
      setBusyAction(null);
    }
  }

  async function openDocument(document: DocumentSummary) {
    if (liveBackend) {
      const productId = encodeURIComponent(document.subject.id);
      const versionId = encodeURIComponent(document.latest_version.id);
      window.open(`/api/v1/knowledge/products/${productId}/documents/${versionId}/file`, "_blank", "noopener,noreferrer");
      return;
    }
    setBusyAction(`file:${document.latest_version.id}`);
    try {
      const access = await productApi.getFile(document.latest_version.id);
      window.open(access.url, "_blank", "noopener,noreferrer");
    } catch (reason) {
      setToast(apiMessage(reason, "文件链接暂时无法生成。"));
    } finally {
      setBusyAction(null);
    }
  }

  async function reviewClaim(claim: Claim, decision: "accept" | "reject") {
    if (!selectedProduct || !canReview) return;
    setBusyAction(claim.id);
    setError(null);
    try {
      const accepted = await productApi.reviewClaim(claim.id, productSubject(selectedProduct), decision, reviewReason.trim() || "完成事实复核。");
      setReviewClaimId(null);
      await pollJob(accepted.job_id);
    } catch (reason) {
      setError(apiMessage(reason, "事实复核未能提交，请刷新后重试。"));
    } finally {
      setBusyAction(null);
    }
  }

  const loadEvidenceOptions = useCallback(async (claim: Claim) => {
    const subject = sharedEvidenceSubject(claim);
    if (!subject) return;
    const missing = claim.evidence_ids.filter((evidenceId) => !evidenceById[evidenceId]);
    if (!missing.length) return;
    const loaded = await Promise.all(missing.map(async (evidenceId) => {
      try {
        return [evidenceId, await productApi.getSharedEvidence(subject, evidenceId)] as const;
      } catch {
        return null;
      }
    }));
    setEvidenceById((current) => {
      const next = { ...current };
      loaded.forEach((item) => { if (item) next[item[0]] = item[1]; });
      return next;
    });
  }, [evidenceById]);

  const openEvidence = useCallback(async (claim: Claim, evidenceId: string) => {
    setSelectedEvidenceId(evidenceId);
    setEvidenceError(null);
    if (evidenceById[evidenceId]) return;
    const subject = sharedEvidenceSubject(claim);
    if (!subject) {
      setEvidenceError("当前事实没有可读取的共享来源。");
      return;
    }
    const cached = peekApiRead("getSharedEvidence", subject, evidenceId);
    if (cached) {
      setEvidenceById((current) => ({ ...current, [evidenceId]: cached }));
      return;
    }
    setEvidenceLoadingId(evidenceId);
    try {
      const evidence = await productApi.getSharedEvidence(subject, evidenceId);
      setEvidenceById((current) => ({ ...current, [evidenceId]: evidence }));
    } catch (reason) {
      setEvidenceError(apiMessage(reason, "来源证据暂时无法读取，请稍后重试。"));
    } finally {
      setEvidenceLoadingId(null);
    }
  }, [evidenceById]);

  function startCorrection(claim: Claim) {
    if (claim.kind !== "product_spec") {
      setToast("当前仅开放产品规格的结构化更正；其他事实请先回到来源文件复核。");
      return;
    }
    setCorrectionClaimId(claim.id);
    setCorrectionDraft({ attribute: claim.value.attribute, value: claim.value.value, unit: claim.value.unit ?? "", evidenceId: claim.evidence_ids[0] ?? "", reason: "修正产品规格，并保留当前来源证据。" });
    void loadEvidenceOptions(claim);
  }

  async function submitCorrection(claim: Claim) {
    if (!selectedProduct || !canReview || claim.kind !== "product_spec") return;
    const evidenceId = correctionDraft.evidenceId.trim();
    if (!correctionDraft.attribute.trim() || !correctionDraft.value.trim() || !evidenceId) {
      setToast("请填写规格名称、数值并选择一条来源证据。");
      return;
    }
    const replacement: ClaimValue = { kind: "product_spec", value: { attribute: correctionDraft.attribute.trim(), value: correctionDraft.value.trim(), unit: correctionDraft.unit.trim() || null } };
    setBusyAction(`correct:${claim.id}`);
    setError(null);
    try {
      const next = await productApi.correctClaim(claim.id, productSubject(selectedProduct), replacement, [evidenceId], correctionDraft.reason.trim() || "完成规格更正。");
      setClaims((current) => [...current, next]);
      setCorrectionClaimId(null);
      setToast("更正候选已创建，仍需单独复核后才会替代当前事实。");
    } catch (reason) {
      setError(apiMessage(reason, "更正未能提交，请刷新后重试。"));
    } finally {
      setBusyAction(null);
    }
  }

  const selectedEvidence = selectedEvidenceId ? evidenceById[selectedEvidenceId] : undefined;

  if (loading && !knowledge) return <div className={`${styles.panel} signal-panel p-7`}><LoadingBlock lines={8} /></div>;
  if (error && !knowledge) return <ErrorState message={error} onRetry={retryKnowledge} />;
  if (!knowledge) return <EmptyState icon="building" title="还没有公司知识" description="先在业务服务中配置制造商与产品，资料和事实才能在这里共享。" />;
  if (liveBackend && sessionState.session?.role === "owner" && (!knowledge.manufacturer || !knowledge.products.length)) {
    return <WorkspaceOnboarding onPublished={() => { void loadKnowledge(); }} />;
  }
  if (!knowledge.manufacturer || !knowledge.products.length) return <EmptyState icon="building" title="公司知识尚未完成设置" description="工作区还没有可用的制造商或产品。完成初始化后，这里会显示共享资料。" />;
  if (!selectedProduct) return <InvalidProduct productId={productId} />;

  const manufacturer = knowledge.manufacturer;
  const selectedDocuments = documentsLoadedFor === selectedProduct.id ? documents : [];
  const selectedClaims = claimsLoadedFor === selectedProduct.id ? claims : [];
  const documentCount = knowledge.products.length === 1 && typeof knowledge.document_count === "number"
    ? knowledge.document_count
    : documentsLoadedFor === selectedProduct.id ? selectedDocuments.length : null;
  const acceptedFactCount = claimsLoadedFor === selectedProduct.id
    ? selectedClaims.filter((claim) => claim.status === "accepted").length
    : null;
  const proposedClaimCount = knowledge.proposed_claim_count === 0
    ? 0
    : claimsLoadedFor === selectedProduct.id
      ? selectedClaims.filter((claim) => claim.status === "proposed").length
      : null;

  return (
    <PageEntrance ready={!loading}>
      <div className={styles.page}>
      {toast || error ? <div className={styles.alertStack}>
        {toast ? <div className={styles.notice}><span className={styles.noticeMessage}><Icon name="check" size={15} />{toast}</span><button type="button" onClick={() => setToast(null)} className={styles.noticeClose}>关闭</button></div> : null}
        {error ? <div className={styles.errorNotice}><span className={styles.noticeMessage}><Icon name="warning" size={15} />{error}</span><Button tone="quiet" className="signal-button min-h-8 px-2.5 py-1.5 text-[11px]" onClick={retryKnowledge}><Icon name="refresh" size={13} />刷新</Button></div> : null}
      </div> : null}

      <section className={styles.productHero} aria-labelledby="product-hero-title">
        <div className={styles.productHeroIcon} aria-hidden="true"><Icon name="cube" size={24} /></div>
        <div className={styles.productHeroCopy}><h1 id="product-hero-title" className={styles.productHeroName} title={selectedProduct.name}>{productModelLabel(selectedProduct) ? <><span className={styles.productHeroModel}>{productModelLabel(selectedProduct)}</span> {selectedProduct.name}</> : selectedProduct.name}</h1><p className={styles.productHeroDescription}>制造商：{manufacturer.legal_name} · 知识版本 {selectedProduct.knowledge_revision}</p></div>
        {liveBackend && (sessionState.session?.role === "owner" || sessionState.session?.role === "editor") ? <RecordIntakeButton kind="product" recordId={selectedProduct.id} label="复核并更新产品" onSaved={() => { void loadKnowledge(); }} /> : null}
      </section>

      <nav className={styles.productTabs} role="tablist" aria-label="产品详情页签">
        {([ ["overview", "概览"], ["specifications", "规格"], ["documents", "资料"], ["pending", "待复核"] ] as const).map(([tab, label]) => <button key={tab} type="button" role="tab" id={`product-tab-${tab}`} aria-controls="product-tab-panel" tabIndex={activeTab === tab ? 0 : -1} aria-selected={activeTab === tab} data-tab={tab} onKeyDown={event => {
          const tabs: ProductTab[] = ["overview", "specifications", "documents", "pending"];
          const index = tabs.indexOf(tab);
          const next = event.key === "ArrowRight" ? tabs[(index + 1) % tabs.length] : event.key === "ArrowLeft" ? tabs[(index + tabs.length - 1) % tabs.length] : event.key === "Home" ? tabs[0] : event.key === "End" ? tabs[tabs.length - 1] : undefined;
          if (next) { event.preventDefault(); setActiveTab(next); document.getElementById(`product-tab-${next}`)?.focus(); }
        }} className={styles.productTab} onClick={() => setActiveTab(tab)}>{label}{tab === "pending" && proposedClaimCount !== null && proposedClaimCount > 0 ? <span className={styles.tabCount}>{proposedClaimCount}</span> : null}</button>)}
      </nav>

      {liveBackend && !inDrawer ? <RecordSources key={selectedProduct.id} kind="product" recordId={selectedProduct.id} /> : null}
      {selectedEvidenceId ? <EvidenceInspector evidence={selectedEvidence} loading={evidenceLoadingId === selectedEvidenceId} error={evidenceError} onClose={() => { setSelectedEvidenceId(null); setEvidenceError(null); }} /> : null}

      <div className={styles.productTabPanel} role="tabpanel" id="product-tab-panel" aria-labelledby={`product-tab-${activeTab}`}>
        {activeTab === "overview" && detailsError ? <ErrorState message={detailsError} onRetry={retryDetails} /> : null}
        {activeTab === "overview" ? inDrawer
          ? <DrawerProductOverview product={selectedProduct} documents={selectedDocuments}
            loadingDocuments={documentsLoadedFor !== selectedProduct.id && !detailsError}
            busyAction={busyAction} onOpen={openDocument} unavailable={Boolean(detailsError)} />
          : <ProductOverviewPanel product={selectedProduct} documentCount={documentCount} acceptedFactCount={acceptedFactCount} proposedClaimCount={proposedClaimCount} onSpecifications={() => setActiveTab("specifications")} onDocuments={() => setActiveTab("documents")} />
          : null}
        {activeTab === "specifications" ? <AcceptedFactsPanel product={selectedProduct} claims={selectedClaims.filter((claim) => claim.status === "accepted")} compact={inDrawer} detailsLoading={detailsLoading} detailsError={detailsError} canReview={canReview} busyAction={busyAction} correctionClaimId={correctionClaimId} correctionDraft={correctionDraft} evidenceById={evidenceById} evidenceLoadingId={evidenceLoadingId} onEvidence={(claim, evidenceId) => { void openEvidence(claim, evidenceId); }} onCorrectionStart={(claim) => { setReviewClaimId(null); startCorrection(claim); }} onCorrectionDraft={setCorrectionDraft} onSubmitCorrection={(claim) => { void submitCorrection(claim); }} onCloseCorrection={() => setCorrectionClaimId(null)} onRetry={retryDetails} /> : null}
        {activeTab === "documents" ? <DocumentsPanel documents={selectedDocuments} detailsLoading={detailsLoading} detailsError={detailsError} canUpload={canUpload} busyAction={busyAction} fileInputRef={fileInputRef} onFileSelected={onFileSelected} onOpen={openDocument} onRetry={retryDetails} /> : null}
        {activeTab === "pending" ? <PendingClaimsPanel claims={selectedClaims.filter((claim) => claim.status === "proposed")} compact={inDrawer} detailsLoading={detailsLoading} detailsError={detailsError} canReview={canReview} busyAction={busyAction} reviewClaimId={reviewClaimId} reviewReason={reviewReason} evidenceById={evidenceById} evidenceLoadingId={evidenceLoadingId} onEvidence={(claim, evidenceId) => { void openEvidence(claim, evidenceId); }} onReviewStart={(claim) => { setReviewClaimId(claim.id); setCorrectionClaimId(null); }} onReviewReason={setReviewReason} onReview={(claim, decision) => { void reviewClaim(claim, decision); }} onClose={() => setReviewClaimId(null)} onRetry={retryDetails} /> : null}
      </div>

      {jobMessage ? <div className={`${styles.notice} ${styles.jobNotice}`}><span className={styles.noticeMessage}><Icon name={job?.status === "failed" ? "warning" : job?.status === "succeeded" ? "check" : "clock"} size={15} />{jobMessage}</span>{job ? <span>{jobStatusLabel(job.status)}</span> : null}</div> : null}

      </div>
    </PageEntrance>
  );
}

function InvalidProduct({ productId }: { productId: string }) {
  return <section className={styles.invalidProduct} role="alert" aria-labelledby="invalid-product-title"><div className={styles.invalidProductIcon}><Icon name="warning" size={22} /></div><h2 id="invalid-product-title">找不到这个产品</h2><p>产品编号「{productId}」不存在，或者已经不属于当前工作区。</p><Link href="/knowledge" className="signal-button">返回公司总览</Link></section>;
}

function ProductAttributes({ product }: { product: ProductSummary }) {
  return product.attributes.map((attribute) => <div key={`${attribute.name}:${attribute.value}`} className={styles.attribute}>
    <span className={styles.attributeLabel}>{attributeLabel(attribute.name)}</span>
    <span className={styles.attributeValue}>{attributeValue(attribute.value, attribute.unit)}</span>
  </div>);
}

function DrawerProductOverview({ product, documents, loadingDocuments, busyAction, onOpen, unavailable }: {
  product: ProductSummary;
  documents: DocumentSummary[];
  loadingDocuments: boolean;
  busyAction: string | null;
  onOpen: (document: DocumentSummary) => void;
  unavailable: boolean;
}) {
  const hasDocuments = documents.length > 0;
  if (!product.attributes.length && !hasDocuments && !loadingDocuments) {
    return unavailable ? null : <p className={styles.attributeEmpty}>暂无规格或产品资料。</p>;
  }

  return <div className={styles.drawerOverview}>
    {product.attributes.length > 0 && <section className={styles.specificationSummary} aria-labelledby="drawer-product-specifications">
      <h2 id="drawer-product-specifications" className={styles.panelTitle}>产品规格</h2>
      <div className={styles.overviewAttributes}><ProductAttributes product={product} /></div>
    </section>}
    {(loadingDocuments || hasDocuments) && <section className={styles.knowledgeSourceSummary} aria-labelledby="drawer-product-documents">
      <h2 id="drawer-product-documents" className={styles.panelTitle}>产品资料</h2>
      {loadingDocuments && !hasDocuments ? <LoadingBlock lines={2} /> : <div className={styles.documentsList}>
        {documents.map(document => <DocumentCard key={document.id} document={document}
          busy={busyAction === `file:${document.latest_version.id}`} onOpen={() => onOpen(document)} />)}
      </div>}
    </section>}
  </div>;
}

function ProductOverviewPanel({ product, documentCount, acceptedFactCount, proposedClaimCount, onSpecifications, onDocuments }: { product: ProductSummary; documentCount: number | null; acceptedFactCount: number | null; proposedClaimCount: number | null; onSpecifications: () => void; onDocuments: () => void }) {
  return <section className={styles.summaryPanel} aria-labelledby="product-overview-title"><div className={styles.knowledgeOverviewGrid}>
    <div className={styles.specificationSummary}>
      <div className={styles.sectionLead}><h2 id="product-overview-title" className={styles.panelTitle}>产品规格</h2></div>
      <div className={styles.overviewAttributes}>
        {product.attributes.length ? <ProductAttributes product={product} /> : <p className={styles.attributeEmpty}>当前产品还没有结构化规格。</p>}
      </div>
      <div className={styles.overviewActions}><Button tone="quiet" className="signal-button" onClick={onSpecifications}><Icon name="layers" size={14} />查看规格与事实</Button></div>
    </div>
    <aside className={styles.knowledgeSourceSummary} aria-labelledby="knowledge-source-title">
      <div className={styles.sectionLead}><h2 id="knowledge-source-title" className={styles.panelTitle}>知识与来源</h2>{proposedClaimCount === null ? null : <StatusPill tone={proposedClaimCount ? "warn" : "good"} dot>{proposedClaimCount ? `${proposedClaimCount} 条待复核` : "当前无待复核"}</StatusPill>}</div>
      <dl className={styles.knowledgeCounts}>
        <div><dt>结构化规格</dt><dd>{product.attributes.length}</dd></div>
        <div><dt>已接受事实</dt><dd>{acceptedFactCount ?? "—"}</dd></div>
        <div><dt>来源资料</dt><dd>{documentCount ?? "—"}</dd></div>
        <div><dt>待复核</dt><dd>{proposedClaimCount ?? "—"}</dd></div>
      </dl>
      {acceptedFactCount === 0 ? <div className={styles.knowledgeEmptyState}>
        <Icon name="file" size={24} />
        <div><h3>还没有已接受事实</h3><p>资料解析并完成复核后，事实会带着来源出现在这里。</p></div>
      </div> : null}
      <Button tone="quiet" className="signal-button" onClick={onDocuments}><Icon name="file" size={14} />查看产品资料</Button>
    </aside>
  </div></section>;
}

function AcceptedFactsPanel({ product, claims, compact, detailsLoading, detailsError, canReview, busyAction, correctionClaimId, correctionDraft, evidenceById, evidenceLoadingId, onEvidence, onCorrectionStart, onCorrectionDraft, onSubmitCorrection, onCloseCorrection, onRetry }: { product: ProductSummary; claims: Claim[]; compact: boolean; detailsLoading: boolean; detailsError: string | null; canReview: boolean; busyAction: string | null; correctionClaimId: string | null; correctionDraft: CorrectionDraft; evidenceById: Record<string, Evidence>; evidenceLoadingId: string | null; onEvidence: (claim: Claim, evidenceId: string) => void; onCorrectionStart: (claim: Claim) => void; onCorrectionDraft: (draft: CorrectionDraft) => void; onSubmitCorrection: (claim: Claim) => void; onCloseCorrection: () => void; onRetry: () => void }) {
  return <section className={styles.specificationPanel} aria-labelledby="product-specifications-title"><div className={styles.sectionLead}><div><h2 id="product-specifications-title" className={styles.panelTitle}>规格与已接受事实</h2><p className={styles.panelDescription}>每一行事实都可以展开查看来源和历史；更正会作为独立候选进入待复核。</p></div></div><div className={styles.attributePanel}>{product.attributes.length ? <ProductAttributes product={product} /> : !compact ? <p className={styles.attributeEmpty}>当前产品还没有结构化规格。</p> : null}</div>{detailsLoading ? <div className={styles.panelEmpty}><LoadingBlock lines={5} /></div> : detailsError ? <div className={styles.panelEmpty}><ErrorState message={detailsError} onRetry={onRetry} /></div> : claims.length ? <AcceptedFactTable claims={claims} canReview={canReview} busyAction={busyAction} correctionClaimId={correctionClaimId} correctionDraft={correctionDraft} evidenceById={evidenceById} evidenceLoadingId={evidenceLoadingId} onEvidence={onEvidence} onCorrectionStart={onCorrectionStart} onCorrectionDraft={onCorrectionDraft} onSubmitCorrection={onSubmitCorrection} onCloseCorrection={onCloseCorrection} /> : compact && product.attributes.length ? null : <div className={styles.panelEmpty}><div className={styles.compactEmptyState}><div className={styles.compactEmptyHeader}><StatusPill tone="muted">还没有已接受事实</StatusPill></div><p>资料解析并完成复核后，事实会带着来源出现在这里。</p></div></div>}</section>;
}

function AcceptedFactTable({ claims, canReview, busyAction, correctionClaimId, correctionDraft, evidenceById, evidenceLoadingId, onEvidence, onCorrectionStart, onCorrectionDraft, onSubmitCorrection, onCloseCorrection }: { claims: Claim[]; canReview: boolean; busyAction: string | null; correctionClaimId: string | null; correctionDraft: CorrectionDraft; evidenceById: Record<string, Evidence>; evidenceLoadingId: string | null; onEvidence: (claim: Claim, evidenceId: string) => void; onCorrectionStart: (claim: Claim) => void; onCorrectionDraft: (draft: CorrectionDraft) => void; onSubmitCorrection: (claim: Claim) => void; onCloseCorrection: () => void }) {
  return <div className={styles.factTable} role="table" aria-label="已接受事实"><div className={styles.factTableHeader} role="row"><span>状态</span><span>事实类型</span><span>当前值</span><span>来源</span></div>{claims.map((claim) => <AcceptedFactRow key={claim.id} claim={claim} canReview={canReview} busy={busyAction === `correct:${claim.id}`} correctionOpen={correctionClaimId === claim.id} correctionDraft={correctionDraft} evidenceById={evidenceById} evidenceLoadingId={evidenceLoadingId} onEvidence={(evidenceId) => onEvidence(claim, evidenceId)} onCorrectionStart={() => onCorrectionStart(claim)} onCorrectionDraft={onCorrectionDraft} onSubmitCorrection={() => onSubmitCorrection(claim)} onCloseCorrection={onCloseCorrection} />)}</div>;
}

function AcceptedFactRow({ claim, canReview, busy, correctionOpen, correctionDraft, evidenceById, evidenceLoadingId, onEvidence, onCorrectionStart, onCorrectionDraft, onSubmitCorrection, onCloseCorrection }: { claim: Claim; canReview: boolean; busy: boolean; correctionOpen: boolean; correctionDraft: CorrectionDraft; evidenceById: Record<string, Evidence>; evidenceLoadingId: string | null; onEvidence: (evidenceId: string) => void; onCorrectionStart: () => void; onCorrectionDraft: (draft: CorrectionDraft) => void; onSubmitCorrection: () => void; onCloseCorrection: () => void }) {
  return <details className={styles.acceptedFactRow}><summary className={styles.acceptedFactSummary}><span><StatusPill tone="good">已接受</StatusPill></span><span className={styles.factKind}>{claimLabel(claim)}</span><span className={styles.factValue}>{claimSummary(claim)}</span><span className={styles.factSources}>{claim.evidence_ids.length ? `${claim.evidence_ids.length} 条来源` : "暂无来源"}</span></summary><div className={styles.acceptedFactDetails}><div className={styles.factHistory}><span>创建于 {formatDate(claim.created_at, true)}</span><span>最近复核 {formatDate(claim.reviewed_at, true)}</span>{claim.supersedes_id ? <span>替代事实 {claim.supersedes_id.slice(0, 8)}…</span> : <span>暂无替代记录</span>}</div>{claim.evidence_ids.length ? <div className={styles.evidenceButtons}>{claim.evidence_ids.map((evidenceId, index) => <button key={evidenceId} type="button" onClick={() => onEvidence(evidenceId)} disabled={evidenceLoadingId === evidenceId} className={`${styles.evidenceButton} signal-button`}><Icon name="quote" size={12} />{evidenceLoadingId === evidenceId ? "读取中…" : evidenceLabel(evidenceById[evidenceId], index)}</button>)}</div> : null}{canReview ? <div className={styles.claimControls}>{correctionOpen ? <CorrectionForm claim={claim} busy={busy} draft={correctionDraft} evidenceById={evidenceById} onDraft={onCorrectionDraft} onSubmit={onSubmitCorrection} onClose={onCloseCorrection} /> : <Button tone="quiet" className="signal-button min-h-8 px-3 py-1.5 text-[11px]" onClick={onCorrectionStart}><Icon name="edit" size={13} />提交更正</Button>}</div> : <p className={styles.claimPermission}>当前角色没有事实复核权限。</p>}</div></details>;
}

function CorrectionForm({ claim, busy, draft, evidenceById, onDraft, onSubmit, onClose }: { claim: Claim; busy: boolean; draft: CorrectionDraft; evidenceById: Record<string, Evidence>; onDraft: (draft: CorrectionDraft) => void; onSubmit: () => void; onClose: () => void }) {
  return <><div className={styles.formGrid}><label className={styles.formLabel}>规格名称<input value={draft.attribute} onChange={(event) => onDraft({ ...draft, attribute: event.target.value })} className={`${fieldClass()} mt-2`} /></label><label className={styles.formLabel}>新数值<input value={draft.value} onChange={(event) => onDraft({ ...draft, value: event.target.value })} className={`${fieldClass()} mt-2`} /></label><label className={styles.formLabel}>单位<input value={draft.unit} onChange={(event) => onDraft({ ...draft, unit: event.target.value })} className={`${fieldClass()} mt-2`} /></label></div><label className={styles.formLabel}>依据来源<Dropdown label="更正依据来源" value={draft.evidenceId} onChange={value => onDraft({ ...draft, evidenceId: value })} className="mt-2"
      options={claim.evidence_ids.length
        ? claim.evidence_ids.map((evidenceId, index) => ({ value: evidenceId, label: evidenceLabel(evidenceById[evidenceId], index) }))
        : [{ value: "", label: "没有可选来源" }]} /></label><label className={styles.formLabel}>更正理由<textarea value={draft.reason} onChange={(event) => onDraft({ ...draft, reason: event.target.value })} className={`${fieldClass()} mt-2 min-h-16 resize-y`} /></label><Button className="signal-button" disabled={busy || !claim.evidence_ids.length} onClick={onSubmit}><Icon name="check" size={13} />提交更正候选</Button><Button tone="quiet" className="signal-button" disabled={busy} onClick={onClose}>取消</Button></>;
}

function DocumentsPanel({ documents, detailsLoading, detailsError, canUpload, busyAction, fileInputRef, onFileSelected, onOpen, onRetry }: { documents: DocumentSummary[]; detailsLoading: boolean; detailsError: string | null; canUpload: boolean; busyAction: string | null; fileInputRef: RefObject<HTMLInputElement | null>; onFileSelected: (event: ChangeEvent<HTMLInputElement>) => void; onOpen: (document: DocumentSummary) => void; onRetry: () => void }) {
  const hasDocumentSize = documents.some((document) => document.latest_version.size_bytes !== null && document.latest_version.size_bytes !== undefined);
  return <section className={styles.documentsPanel} aria-labelledby="product-documents-title"><div className={styles.panelHeading}><div><h2 id="product-documents-title" className={styles.panelTitle}>产品资料</h2><p className={styles.panelDescription}>保留版本、解析状态和来源说明，上传后的候选事实仍需人工复核。</p></div><div className={styles.panelAction}><input ref={fileInputRef} type="file" accept="application/pdf,.pdf" className="sr-only" onChange={onFileSelected} /><Button className="signal-button" onClick={() => fileInputRef.current?.click()} disabled={!canUpload || busyAction === "upload"}><Icon name="upload" size={14} />{busyAction === "upload" ? "上传中…" : "上传 PDF"}</Button></div></div>{!canUpload ? <p className={styles.companyError}>当前角色没有上传权限。</p> : null}{documents.length ? <div className={styles.documentHeader} aria-hidden="true"><span>资料名称</span><span>{hasDocumentSize ? "版本与大小" : "版本"}</span><span>解析状态</span><span>来源说明</span><span>原文件</span></div> : null}<div className={styles.panelEmpty}>{detailsLoading ? <LoadingBlock lines={4} /> : detailsError ? <ErrorState message={detailsError} onRetry={onRetry} /> : documents.length ? <div className={styles.documentsList}>{documents.map((document) => <DocumentCard key={document.id} document={document} busy={busyAction === `file:${document.latest_version.id}`} onOpen={() => onOpen(document)} />)}</div> : <EmptyState icon="file" title="还没有产品文档" description="上传 PDF 后，这里会显示可追溯的文档版本。" />}</div></section>;
}

function PendingClaimsPanel({ claims, compact, detailsLoading, detailsError, canReview, busyAction, reviewClaimId, reviewReason, evidenceById, evidenceLoadingId, onEvidence, onReviewStart, onReviewReason, onReview, onClose, onRetry }: { claims: Claim[]; compact: boolean; detailsLoading: boolean; detailsError: string | null; canReview: boolean; busyAction: string | null; reviewClaimId: string | null; reviewReason: string; evidenceById: Record<string, Evidence>; evidenceLoadingId: string | null; onEvidence: (claim: Claim, evidenceId: string) => void; onReviewStart: (claim: Claim) => void; onReviewReason: (value: string) => void; onReview: (claim: Claim, decision: "accept" | "reject") => void; onClose: () => void; onRetry: () => void }) {
  return <section className={styles.pendingPanel} aria-labelledby="product-pending-title"><div className={styles.sectionLead}><div><h2 id="product-pending-title" className={styles.panelTitle}>待复核候选</h2><p className={styles.panelDescription}>新解析事实与已提交的规格更正分开保留，接受前不会替代当前事实。</p></div><StatusPill tone={claims.length ? "warn" : "good"} dot>{claims.length ? `${claims.length} 条候选` : "当前无待复核"}</StatusPill></div><div className={styles.panelEmpty}>{detailsLoading ? <LoadingBlock lines={5} /> : detailsError ? <ErrorState message={detailsError} onRetry={onRetry} /> : claims.length ? <div className={styles.claimsList}>{claims.map((claim) => <ClaimCard key={claim.id} claim={claim} canReview={canReview} busy={busyAction === claim.id} reviewOpen={reviewClaimId === claim.id} correctionOpen={false} reviewReason={reviewReason} correctionDraft={{ attribute: "", value: "", unit: "", evidenceId: "", reason: "" }} evidenceById={evidenceById} evidenceLoadingId={evidenceLoadingId} onEvidence={(evidenceId) => onEvidence(claim, evidenceId)} onReviewStart={() => onReviewStart(claim)} onCorrectionStart={() => undefined} onReviewReason={onReviewReason} onCorrectionDraft={() => undefined} onReview={(decision) => onReview(claim, decision)} onSubmitCorrection={() => undefined} onClose={onClose} />)}</div> : compact ? null : <div className={styles.compactEmptyState}><div className={styles.compactEmptyHeader}><StatusPill tone="good" dot>没有待复核候选</StatusPill></div><p>上传产品资料或提交规格更正后，候选事实会出现在这里。</p></div>}</div></section>;
}

function DocumentCard({ document, busy, onOpen }: { document: DocumentSummary; busy: boolean; onOpen: () => void }) {
  const version = document.latest_version;
  const sizeLabel = fileSizeLabel(version.size_bytes);
  const showFileName = normalizedDocumentLabel(document.title) !== normalizedDocumentLabel(version.file_name);
  return <article className={styles.documentCard}>
    <div className={styles.documentBody}>
      <div className={styles.documentPrimary}><h3 className={styles.documentTitle}>{document.title}</h3>{showFileName ? <p className={styles.documentMeta}>{version.file_name}</p> : null}</div>
      <span className={styles.documentVersion}>v{version.version_no}{sizeLabel ? ` · ${sizeLabel}` : ""}</span>
      <span className={styles.documentStatus}><StatusPill tone={parseTone(version.parse_state)}>{parseLabel(version.parse_state)}</StatusPill></span>
      <span className={styles.documentSource}>{version.provenance.provenance === "synthetic" ? "预设解析结果" : sourceSystemLabel(version.provenance.source_system)}</span>
      <button type="button" onClick={onOpen} disabled={busy} className={`${styles.documentOpen} signal-button`}><Icon name="external" size={12} />{busy ? "打开中…" : "打开原文件"}</button>
    </div>
  </article>;
}

function EvidenceInspector({ evidence, loading, error, onClose }: { evidence: Evidence | undefined; loading: boolean; error: string | null; onClose: () => void }) {
  return <div className={styles.evidenceInspector}>
    <div className={styles.inspectorHeader}><div><h3 className={styles.inspectorTitle}>来源证据</h3><p className={styles.inspectorDescription}>查看原文摘录与中文解释</p></div><button type="button" onClick={onClose} className={styles.inspectorClose} aria-label="关闭来源证据"><Icon name="close" size={16} /></button></div>
    {loading ? <div className={styles.inspectorSection}><LoadingBlock lines={4} /></div> : error ? <p className={styles.inspectorSection}>{error}</p> : evidence ? <div>
      <div className={styles.inspectorSection}><div className={styles.claimHeading}><span className={styles.inspectorLabel}>原文摘录</span><StatusPill tone={evidence.highlight_verified ? "good" : "warn"}>{evidence.highlight_verified ? "定位已验证" : "定位待验证"}</StatusPill></div><blockquote className={styles.inspectorQuote}>{evidence.quote ?? "原文摘录未提供。"}</blockquote>{evidence.page_index !== null && evidence.page_index !== undefined ? <p className={styles.inspectorMeta}>第 {evidence.page_index + 1} 页 · {evidence.locator ?? "位置未提供"}</p> : null}</div>
      <div className={styles.inspectorSection}><p className={styles.inspectorLabel}>中文解释</p><p className={styles.inspectorTranslation}>{evidence.translation_zh ?? evidence.summary ?? "暂无中文解释，保留原文供复核。"}</p></div>
      <div className={styles.inspectorSourceMeta}><span>{evidence.provenance.source_system}</span><span>{formatDate(evidence.provenance.retrieved_at, true)}</span>{evidence.source_url ? <a href={evidence.source_url} target="_blank" rel="noreferrer" className={styles.inspectorLink}>打开来源</a> : null}</div>
    </div> : null}
  </div>;
}

type CorrectionDraft = { attribute: string; value: string; unit: string; evidenceId: string; reason: string };

function ClaimCard({ claim, canReview, busy, reviewOpen, correctionOpen, reviewReason, correctionDraft, evidenceById, evidenceLoadingId, onEvidence, onReviewStart, onCorrectionStart, onReviewReason, onCorrectionDraft, onReview, onSubmitCorrection, onClose }: { claim: Claim; canReview: boolean; busy: boolean; reviewOpen: boolean; correctionOpen: boolean; reviewReason: string; correctionDraft: CorrectionDraft; evidenceById: Record<string, Evidence>; evidenceLoadingId: string | null; onEvidence: (evidenceId: string) => void; onReviewStart: () => void; onCorrectionStart: () => void; onReviewReason: (value: string) => void; onCorrectionDraft: (value: CorrectionDraft) => void; onReview: (decision: "accept" | "reject") => void; onSubmitCorrection: () => void; onClose: () => void }) {
  const proposed = claim.status === "proposed";
  return <article className={`${styles.claimCard} ${proposed ? styles.claimCardProposed : ""}`}>
    <div className={styles.claimHeader}><div className={styles.claimBody}><div className={styles.claimHeading}><StatusPill tone={proposed ? "warn" : claim.status === "accepted" ? "good" : "muted"}>{reviewLabel(claim.status)}</StatusPill><span className={styles.claimKind}>{claimLabel(claim)}</span></div><p className={styles.claimSummary}>{claimSummary(claim)}</p></div><span className={styles.claimEvidenceCount}>{claim.evidence_ids.length ? `${claim.evidence_ids.length} 条来源` : "暂无来源"}</span></div>
    {claim.evidence_ids.length ? <div className={styles.evidenceButtons}>{claim.evidence_ids.map((evidenceId, index) => <button key={evidenceId} type="button" onClick={() => onEvidence(evidenceId)} disabled={evidenceLoadingId === evidenceId} className={`${styles.evidenceButton} signal-button`}><Icon name="quote" size={12} />{evidenceLoadingId === evidenceId ? "读取中…" : evidenceLabel(evidenceById[evidenceId], index)}</button>)}</div> : null}
    {claim.reviewed_at ? <p className={styles.claimReviewed}>最近处理：{formatDate(claim.reviewed_at, true)}</p> : null}
    {proposed && canReview ? <div className={styles.claimControls}>{reviewOpen ? <><label className={styles.formLabel}>复核理由<textarea value={reviewReason} onChange={(event) => onReviewReason(event.target.value)} className={`${fieldClass()} mt-2 min-h-20 resize-y`} /></label><Button className="signal-button" disabled={busy} onClick={() => onReview("accept")}><Icon name="check" size={13} />接受</Button><Button tone="danger" className="signal-button" disabled={busy} onClick={() => onReview("reject")}>拒绝</Button><Button tone="quiet" className="signal-button" disabled={busy} onClick={onClose}>取消</Button></> : <Button tone="quiet" className="signal-button min-h-8 px-3 py-1.5 text-[11px]" onClick={onReviewStart}><Icon name="shield" size={13} />打开复核</Button>}</div> : null}
    {!proposed && claim.status === "accepted" && canReview ? <div className={styles.claimControls}>{correctionOpen ? <><div className={styles.formGrid}><label className={styles.formLabel}>规格名称<input value={correctionDraft.attribute} onChange={(event) => onCorrectionDraft({ ...correctionDraft, attribute: event.target.value })} className={`${fieldClass()} mt-2`} /></label><label className={styles.formLabel}>新数值<input value={correctionDraft.value} onChange={(event) => onCorrectionDraft({ ...correctionDraft, value: event.target.value })} className={`${fieldClass()} mt-2`} /></label><label className={styles.formLabel}>单位<input value={correctionDraft.unit} onChange={(event) => onCorrectionDraft({ ...correctionDraft, unit: event.target.value })} className={`${fieldClass()} mt-2`} /></label></div><label className={styles.formLabel}>依据来源<Dropdown label="更正依据来源" value={correctionDraft.evidenceId} onChange={value => onCorrectionDraft({ ...correctionDraft, evidenceId: value })} className="mt-2"
      options={claim.evidence_ids.length
        ? claim.evidence_ids.map((evidenceId, index) => ({ value: evidenceId, label: evidenceLabel(evidenceById[evidenceId], index) }))
        : [{ value: "", label: "没有可选来源" }]} /></label><label className={styles.formLabel}>更正理由<textarea value={correctionDraft.reason} onChange={(event) => onCorrectionDraft({ ...correctionDraft, reason: event.target.value })} className={`${fieldClass()} mt-2 min-h-16 resize-y`} /></label><Button className="signal-button" disabled={busy || !claim.evidence_ids.length} onClick={onSubmitCorrection}><Icon name="check" size={13} />提交更正候选</Button><Button tone="quiet" className="signal-button" disabled={busy} onClick={onClose}>取消</Button></> : <Button tone="quiet" className="signal-button min-h-8 px-3 py-1.5 text-[11px]" onClick={onCorrectionStart}><Icon name="edit" size={13} />提交更正</Button>}</div> : null}
    {!canReview ? <p className={styles.claimPermission}>当前角色没有事实复核权限。</p> : null}
  </article>;
}
