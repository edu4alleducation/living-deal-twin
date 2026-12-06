"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { useSession } from "@/components/app-shell";
import { Icon } from "@/components/ui";
import { ApiError, apiReadKey, invalidateApiRead, productApi } from "@/lib/product-api/client";
import type { ComplianceLibraryItem, ComplianceOption, ComplianceSearchResult, ComplianceSource } from "@/lib/product-api/compliance-types";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import { displayBusinessText } from "@/lib/deal-presentation";
import type { Entry, Industry } from "./catalog";
import { IndustrySelector, type LibraryIndustry } from "./filter-selector";
import { TwinLinkDialog } from "./twin-selector";
import { ComplianceReferencePicker } from "./reference-picker";
import { PdfIntake } from "./pdf-intake";
import styles from "./library.module.css";
import workspaceStyles from "./workspace.module.css";

const PAGE_SIZE = 10;
const scopes = { official: "官方资料", workspace: "工作区资料" };
type Scope = keyof typeof scopes;

function safeSourceUrl(url: string | null | undefined) {
  return typeof url === "string" && (/^https:\/\//i.test(url)
    || /^\/api\/v1\/files\/[a-f0-9-]{36}\/download\?inline=true$/i.test(url)) ? url : null;
}

function documentFile(source: ComplianceSource) {
  return source.document_id && source.twin_id
    ? `/api/v1/deals/${encodeURIComponent(source.twin_id)}/documents/${encodeURIComponent(source.document_id)}/file`
    : undefined;
}

export function ComplianceLibrary({ visible, country, clearMarket, marketSelector, globe }: {
  visible: boolean;
  country?: string;
  clearMarket: () => void;
  marketSelector: ReactNode;
  globe: ReactNode;
}) {
  const { session, source } = useSession();
  const canEdit = session?.role === "owner" || session?.role === "editor";
  const [scope, setScope] = useState<Scope>("official");
  const [officialIndustry, setOfficialIndustry] = useState<Industry | "">("machinery");
  const [workspaceIndustry, setWorkspaceIndustry] = useState<LibraryIndustry>("");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [pageState, setPageState] = useState({ key: "", index: 1 });
  const [result, setResult] = useState<{ key: string; value?: ComplianceSearchResult; error?: string }>();
  const [addMenu, setAddMenu] = useState(false);
  const [addMode, setAddMode] = useState<"pdf" | "reference">();
  const [linkItem, setLinkItem] = useState<ComplianceLibraryItem>();
  const [lastAdded, setLastAdded] = useState<string>();
  const menuButton = useRef<HTMLButtonElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const tabId = useId();
  const official = scope === "official";
  const method = official ? "searchComplianceReferences" : "searchCompliance";
  const pageKey = JSON.stringify([scope, country, official ? officialIndustry : workspaceIndustry, search]);
  const page = pageState.key === pageKey ? pageState.index : 1;
  const args = useMemo(() => ({
    q: search || undefined, country, page, page_size: PAGE_SIZE,
    ...(official ? { official: true, industry: officialIndustry || undefined } : {}),
  }), [country, officialIndustry, official, page, search]);
  const workspaceArgs = useMemo(() => ({ ...args, industry: workspaceIndustry || undefined }), [args, workspaceIndustry]);
  const readArgs = official ? args : workspaceArgs;
  const version = useApiReadVersion(method, [readArgs]);
  const key = `${apiReadKey(method, [readArgs])}:${version}`;
  const current = result?.key === key && query.trim() === search ? result : undefined;
  const data = current?.value;

  useEffect(() => {
    if (!visible || window.location.hash !== "#workspace") return;
    const title = new URLSearchParams(window.location.search).get("q")?.slice(0, 200) ?? "";
    const frame = window.requestAnimationFrame(() => {
      clearMarket();
      setScope("workspace");
      setWorkspaceIndustry("");
      setQuery(title);
      setSearch(title.trim());
      setPageState({ key: "", index: 1 });
      setLastAdded(undefined);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [clearMarket, visible]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(query.trim()), 220);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    const request = official ? productApi.searchComplianceReferences(args) : productApi.searchCompliance(workspaceArgs);
    request.then(value => {
      if (!active) return;
      const lastPage = Math.max(1, Math.ceil(value.total / PAGE_SIZE));
      if (page > lastPage) setPageState({ key: pageKey, index: lastPage });
      else setResult({ key, value });
    }).catch((error: unknown) => {
      if (active) setResult({ key, error: error instanceof ApiError ? error.message : "暂时无法读取资料。" });
    });
    return () => { active = false; };
  }, [args, key, official, page, pageKey, visible, workspaceArgs]);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  useEffect(() => {
    resultsRef.current?.scrollTo({ top: 0 });
  }, [pageKey, page]);

  function onAdded(item: ComplianceLibraryItem) {
    setScope("workspace");
    setQuery("");
    setSearch("");
    setPageState({ key: "", index: 1 });
    setLastAdded(item.title);
  }

  function closeAdd() {
    setAddMode(undefined);
    requestAnimationFrame(() => menuButton.current?.focus());
  }

  return <>
    <header className={workspaceStyles.heading}>
      <div>
        <h1>全球合规</h1>
        <p>按市场查看官方合规资料、工作区凭证及关联商机。</p>
      </div>
      {canEdit ? <div className={styles.addMenu} onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setAddMenu(false);
      }} onKeyDown={event => {
        if (event.key === "Escape" && addMenu) { setAddMenu(false); menuButton.current?.focus(); }
      }}>
        <button ref={menuButton} type="button" className={styles.addReference} aria-expanded={addMenu}
          onClick={() => setAddMenu(open => !open)}><Icon name="plus" size={16} />添加资料</button>
        {addMenu ? <div className={styles.addOptions}>
          {source === "backend" ? <button type="button" onClick={() => {
            setAddMenu(false); setAddMode("pdf");
          }}><Icon name="upload" size={15} />上传 PDF</button> : null}
          <button type="button" onClick={() => { setAddMenu(false); setAddMode("reference"); }}>
            <Icon name="external" size={15} />添加参考资料
          </button>
        </div> : null}
      </div> : null}
    </header>
    <div className={workspaceStyles.layout}>
      {globe}
      <section className={styles.library} aria-label="合规资料库">
        <div className={styles.toolbar}>
          {marketSelector}
          <IndustrySelector workspace={!official} value={official ? officialIndustry : workspaceIndustry}
            onChange={next => {
              if (official && next !== "unclassified") setOfficialIndustry(next);
              if (!official) setWorkspaceIndustry(next);
            }} />
          <label className={styles.search}>
            <Icon name="search" size={16} />
            <input type="search" aria-label="搜索合规资料" placeholder="搜索资料" value={query} maxLength={200}
              onChange={event => setQuery(event.target.value)} />
          </label>
        </div>
        <div className={styles.tabs} role="tablist" aria-label="资料来源">
          {(Object.entries(scopes) as [Scope, string][]).map(([value, label]) =>
            <button key={value} type="button" role="tab" id={`${tabId}-${value}`} aria-selected={scope === value}
              aria-controls={`${tabId}-panel`} tabIndex={scope === value ? 0 : -1}
              onClick={() => { setScope(value); setLastAdded(undefined); }}
              onKeyDown={event => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const next = event.key === "Home" ? "official" : event.key === "End" ? "workspace"
                  : value === "official" ? "workspace" : "official";
                setScope(next);
                setLastAdded(undefined);
                document.getElementById(`${tabId}-${next}`)?.focus();
              }}>{label}</button>)}
        </div>
        <div className={styles.tabPanel} role="tabpanel" id={`${tabId}-panel`} aria-labelledby={`${tabId}-${scope}`}>
          {lastAdded ? <p className={styles.notice} role="status">
            已添加 · {lastAdded}<button type="button" aria-label="关闭添加提示" onClick={() => setLastAdded(undefined)}><Icon name="close" size={14} /></button>
          </p> : null}
          <div ref={resultsRef} className={styles.results} role="region" aria-label="合规资料结果" aria-busy={!current} tabIndex={0}>
            {!current ? <p className={styles.state} role="status">正在读取资料…</p>
              : current.error ? <p className={styles.state} role="alert">{current.error} <button type="button" onClick={() => invalidateApiRead(method, readArgs)}>重试</button></p>
              : data?.items.length ? <ul className={styles.list}>
                {data.items.map(item => <DocumentRow key={item.id} item={item} canEdit={canEdit} onManage={setLinkItem} />)}
              </ul> : <p className={styles.state}>没有匹配的{scopes[scope]}。</p>}
          </div>
          {data && totalPages > 1 ? <nav aria-label="合规资料分页" className={styles.pagination}>
            <button type="button" aria-label="上一页" disabled={page <= 1}
              onClick={() => setPageState({ key: pageKey, index: page - 1 })}>‹</button>
            <span>{page} / {totalPages}</span>
            <button type="button" aria-label="下一页" disabled={page >= totalPages}
              onClick={() => setPageState({ key: pageKey, index: page + 1 })}>›</button>
          </nav> : null}
        </div>
      </section>
    </div>
    {visible && addMode === "reference" ? <ComplianceReferencePicker country={country} onClose={closeAdd} onAdded={onAdded} /> : null}
    {visible && addMode === "pdf" ? <PdfIntake country={country} close={closeAdd} onAdded={item => { onAdded(item); closeAdd(); }} /> : null}
    {visible && linkItem ? <TwinLinkDialog item={linkItem} onClose={() => setLinkItem(undefined)} /> : null}
  </>;
}

function DocumentRow({ item, canEdit, onManage }: {
  item: ComplianceLibraryItem;
  canEdit: boolean;
  onManage: (item: ComplianceLibraryItem) => void;
}) {
  const reference = item.reference;
  const description = displayBusinessText(item.description)?.trim();
  const pdf = reference?.kind === "pdf" || item.document_type === "uploaded_pdf";
  const localPdf = item.document_type === "uploaded_pdf" && item.sources.map(documentFile).find(Boolean);
  const primary = safeSourceUrl(reference?.source?.[1])
    ?? (localPdf || item.sources.map(source => safeSourceUrl(source.url)).find(Boolean));
  const publisher = reference?.source?.[0]?.replace(/\s*[·—–-]+\s*Access2Markets\s*$/i, "");
  const twins = Array.from(new Map(item.twins.map(twin => [twin.id, twin])).values());
  const publisherPage = safeSourceUrl(reference?.alternate?.[1]);
  const management = canEdit && item.in_workspace;
  const sourceDetails = !reference && item.sources.length > 0;
  const expandedDetails = Boolean(reference?.detail || reference?.scope || publisherPage || description
    || management || sourceDetails || item.products.length || item.companies.length);
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  return <li className={styles.row}>
    <div className={styles.rowMain}>
      <div className={styles.rowText}>
        {expandedDetails ? <button type="button" className={styles.rowTitle} aria-expanded={expanded}
          aria-controls={detailsId} onClick={() => setExpanded(open => !open)}>{item.title}</button>
          : <span className={styles.rowTitle}>{item.title}</span>}
        {publisher ? <small>{publisher}</small> : null}
      </div>
      {twins.length ? <LinkedDeals title={item.title} twins={twins} /> : null}
      {primary ? <a className={styles.openFile} href={primary} target="_blank" rel="noreferrer"
        aria-label={`${pdf ? "查看 PDF" : "打开网页"} · ${item.title}`}
        title={pdf ? "查看 PDF" : "打开网页"}><Icon name={pdf ? "file" : "external"} size={16} /></a> : null}
    </div>
    {expanded ? <div id={detailsId} className={styles.rowDetails}>
      {description && description !== reference?.detail && description !== reference?.scope ? <p>{description}</p> : null}
      {reference ? <ReferenceContent entry={reference} /> : null}
      {publisherPage ? <a href={publisherPage} target="_blank" rel="noreferrer">发布页面 <Icon name="external" size={13} /></a> : null}
      {management ? <button type="button" className={styles.manageButton} onClick={() => onManage(item)}>管理关联Twin</button> : null}
      {sourceDetails ? <div className={styles.sourceList}>{item.sources.map(source => <SourceDetails key={source.id} source={source} />)}</div> : null}
      {item.products.length || item.companies.length ? <div className={styles.relatedLinks}>
        {item.products.map(product => <Link href={`/knowledge/products/${encodeURIComponent(product.id)}`} prefetch={false} key={product.id}>{product.label}</Link>)}
        {item.companies.map(company => <Link href={`/companies/${encodeURIComponent(company.id)}`} prefetch={false} key={company.id}>{company.label}</Link>)}
      </div> : null}
    </div> : null}
  </li>;
}

function LinkedDeals({ title, twins }: { title: string; twins: ComplianceOption[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const tooltipId = useId();
  const titleId = useId();
  return <div className={styles.usage}>
    <button type="button" className={styles.count} aria-haspopup="dialog" aria-describedby={tooltipId}
      aria-label={`${twins.length} 笔关联商机 · ${title}`} onClick={() => dialog.current?.showModal()}>{twins.length}</button>
    <div id={tooltipId} className={styles.preview} role="tooltip">
      <ul>{twins.slice(0, 5).map(twin => <li key={twin.id}>{twin.label}</li>)}</ul>
      {twins.length > 5 ? <small>另有 {twins.length - 5} 笔</small> : null}
    </div>
    <dialog ref={dialog} className={styles.dealsDialog} aria-labelledby={titleId}
      onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
      <div className={styles.dealsContent}>
        <header><h2 id={titleId}>关联商机</h2><button type="button" autoFocus aria-label="关闭关联商机"
          onClick={() => dialog.current?.close()}><Icon name="close" size={16} /></button></header>
        <p>{title}</p>
        <ul>{twins.map(twin => <li key={twin.id}>
          <Link href={`/twins/${encodeURIComponent(twin.id)}`} prefetch={false} onClick={() => dialog.current?.close()}>{twin.label}<Icon name="chevron" size={15} /></Link>
        </li>)}</ul>
      </div>
    </dialog>
  </div>;
}

function SourceDetails({ source }: { source: ComplianceSource }) {
  const safeUrl = safeSourceUrl(source.url);
  const twinHref = source.twin_id ? `/twins/${encodeURIComponent(source.twin_id)}?view=evidence` : null;
  const sourceLabel = typeof source.label === "string" ? source.label : "来源";
  const quote = typeof source.quote === "string" ? source.quote.trim() : "";
  const pageIndex = typeof source.page_index === "number" && Number.isFinite(source.page_index) ? source.page_index : null;
  const sourceUrl = safeUrl?.startsWith("/api/v1/files/") && pageIndex !== null
    ? safeUrl + `#page=${pageIndex + 1}`
    : safeUrl;
  return <details className={styles.source}>
    <summary><Icon name="quote" size={14} /><span>{sourceLabel}</span></summary>
    <div className={styles.sourceBody}>
      {quote ? <blockquote>{quote}</blockquote> : null}
      {pageIndex !== null ? <p>第 {pageIndex + 1} 页</p> : null}
      {sourceUrl ? <a href={sourceUrl} target="_blank" rel="noreferrer">查看原始来源</a> : null}
      {source.document_id && twinHref ? <Link href={twinHref} prefetch={false}>在原始 Twin 中查看文档</Link> : null}
    </div>
  </details>;
}

function ReferenceContent({ entry }: { entry: Entry }) {
  const documents = Array.isArray(entry.documents)
    ? entry.documents.filter((document): document is string => typeof document === "string")
    : [];
  return <div className={styles.reference}>
    {entry.scope || entry.responsibility ? <dl>{entry.scope ? <><dt>适用范围</dt><dd>{entry.scope}</dd></> : null}{entry.responsibility ? <><dt>通常负责方</dt><dd>{entry.responsibility}</dd></> : null}</dl> : null}
    {entry.detail ? <p>{entry.detail}</p> : null}
    {documents.length ? <><h5>通常需核对的资料</h5><ul>{documents.map((document) => <li key={document}>{document}</li>)}</ul></> : null}
  </div>;
}
