"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";

import { useSession } from "@/components/app-shell";
import { ComplianceReferencePicker } from "./reference-picker";
import { CollectionPagination } from "@/components/collection-pagination";
import { Icon } from "@/components/ui";
import {
  ApiError,
  apiReadKey,
  invalidateApiRead,
  peekApiRead,
  productApi,
} from "@/lib/product-api/client";
import type {
  ComplianceDocumentType,
  ComplianceFilters,
  ComplianceLibraryItem,
  ComplianceReviewStatus,
  ComplianceSearchParams,
  ComplianceSearchResult,
  ComplianceSource,
} from "@/lib/product-api/compliance-types";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import { shortRecordId } from "@/lib/display-format";
import { displayBusinessText } from "@/lib/deal-presentation";
import { industries, type Entry, type Industry } from "./catalog";

import styles from "./library.module.css";

const PAGE_SIZE = 10;

type Scope = NonNullable<ComplianceSearchParams["scope"]>;
type Kind = NonNullable<ComplianceSearchParams["kind"]>;
type LocalFilterKey =
  | "company_id"
  | "product_id"
  | "twin_id"
  | "document_type"
  | "review_status"
  | "industry";
type LocalFilters = Pick<ComplianceSearchParams, LocalFilterKey>;
type ResultState = { key: string; contextKey: string; data: ComplianceSearchResult };

const documentTypeLabels: Record<ComplianceDocumentType, string> = {
  uploaded_pdf: "上传 PDF",
  external_reference: "外部参考",
  source_excerpt: "来源摘录",
};

const reviewStatusLabels: Record<ComplianceReviewStatus, string> = {
  pending: "待复核",
  accepted: "已接受",
  rejected: "已拒绝",
};

const findingLabels: Record<string, string> = {
  met: "已满足",
  not_met: "未满足",
  unresolved: "待确认",
  stale: "待重新评估",
  not_applicable: "不适用",
};

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function safeSourceUrl(url: string | null | undefined) {
  return url && /^https:\/\//i.test(url) ? url : null;
}

function optionLabel(options: ComplianceFilters["companies"], value: string | undefined) {
  if (!value) return "";
  return options.find((option) => option.id === value)?.label ?? value;
}

function findingLabel(value: string | null) {
  if (!value) return null;
  return findingLabels[value] ?? value;
}

function reviewLabel(value: ComplianceReviewStatus | null) {
  if (!value) return null;
  return reviewStatusLabels[value] ?? value;
}

function twinHref(item: ComplianceLibraryItem) {
  if (!item.twin || (item.kind !== "requirement" && item.kind !== "document")) return null;
  const twinId = encodeURIComponent(item.twin.id);
  return item.kind === "requirement"
    ? item.finding_key ? `/twins/${twinId}?finding=${encodeURIComponent(item.finding_key)}` : `/twins/${twinId}`
    : `/twins/${twinId}?view=evidence`;
}

function productHref(item: ComplianceLibraryItem) {
  return item.product ? `/knowledge/products/${encodeURIComponent(item.product.id)}` : null;
}

function twinEvidenceHref(item: ComplianceLibraryItem) {
  return item.twin ? `/twins/${encodeURIComponent(item.twin.id)}?view=evidence` : null;
}

function withSelectedOption(options: ComplianceFilters["countries"], value: string | undefined) {
  if (!value || options.some((option) => option.id === value)) return options;
  return [{ id: value, label: value }, ...options];
}

export function ComplianceLibrary({
  visible = true,
  country,
  onCountryChange,
}: {
  visible?: boolean;
  country?: string;
  onCountryChange: (country: string | undefined) => void;
}) {
  const { session } = useSession();
  const canAdd = session?.role === "owner" || session?.role === "editor";
  const [pickerOpen, setPickerOpen] = useState(false);
  const [lastAdded, setLastAdded] = useState<ComplianceLibraryItem | null>(null);
  const [scope, setScope] = useState<Scope>("deals");
  const [kind, setKind] = useState<Kind>("requirements");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [filters, setFilters] = useState<LocalFilters>({});
  const [filterOpen, setFilterOpen] = useState(false);
  const [resultRetry, setResultRetry] = useState(0);
  const [filterRetry, setFilterRetry] = useState(0);
  const resultRequestRef = useRef(0);
  const resultsRef = useRef<HTMLDivElement>(null);
  const [pageState, setPageState] = useState<{ contextKey: string; index: number }>({ contextKey: "", index: 0 });

  const effectiveIndustry: Industry | undefined = scope === "all" && kind === "requirements" ? filters.industry : undefined;
  const contextArgs = useMemo<ComplianceSearchParams>(() => ({
    scope,
    kind,
    q: debouncedQuery || undefined,
    company_id: filters.company_id,
    product_id: filters.product_id,
    twin_id: filters.twin_id,
    country: country || undefined,
    document_type: filters.document_type,
    review_status: filters.review_status,
    industry: effectiveIndustry,
  }), [country, debouncedQuery, effectiveIndustry, filters.company_id, filters.document_type, filters.product_id, filters.review_status, filters.twin_id, kind, scope]);
  const contextKey = useMemo(() => apiReadKey("searchCompliance", [contextArgs]), [contextArgs]);
  const effectivePageIndex = pageState.contextKey === contextKey ? pageState.index : 0;
  if (pageState.index > 0 && pageState.contextKey !== contextKey) {
    setPageState({ contextKey, index: 0 });
  }

  const readArgs = useMemo<ComplianceSearchParams>(() => ({
    ...contextArgs,
    page: effectivePageIndex + 1,
    page_size: PAGE_SIZE,
  }), [contextArgs, effectivePageIndex]);
  const resultKey = useMemo(() => apiReadKey("searchCompliance", [readArgs]), [readArgs]);
  const initialResult = peekApiRead("searchCompliance", readArgs);
  const [resultState, setResultState] = useState<ResultState | null>(() =>
    initialResult ? { key: resultKey, contextKey, data: initialResult } : null,
  );
  const [resultsLoading, setResultsLoading] = useState(() => initialResult === undefined);
  const [resultsError, setResultsError] = useState<string | null>(null);
  const [resultsErrorKey, setResultsErrorKey] = useState<string | null>(null);

  const initialFilterData = peekApiRead("getComplianceFilters");
  const [filterData, setFilterData] = useState<ComplianceFilters | null>(() => initialFilterData ?? null);
  const [filtersLoading, setFiltersLoading] = useState(() => initialFilterData === undefined);
  const [filtersError, setFiltersError] = useState<string | null>(null);
  const resultReadVersion = useApiReadVersion("searchCompliance", [readArgs]);
  const filterReadVersion = useApiReadVersion("getComplianceFilters", []);

  const currentResult = resultState?.key === resultKey ? resultState.data : null;
  const availableFilters = filterData ?? { companies: [], products: [], twins: [], countries: [] };
  const countryOptions = withSelectedOption(availableFilters.countries, country);
  const currentResultsError = resultsErrorKey === resultKey ? resultsError : null;
  const showResultsLoading = resultsLoading || (resultState?.key !== resultKey && !currentResultsError);

  const activeFilters = useMemo(() => {
    const values: Array<{ key: "country" | LocalFilterKey; label: string; value: string; display: string }> = [];
    if (filters.company_id) values.push({ key: "company_id", label: "公司", value: filters.company_id, display: optionLabel(availableFilters.companies, filters.company_id) });
    if (filters.product_id) values.push({ key: "product_id", label: "产品", value: filters.product_id, display: optionLabel(availableFilters.products, filters.product_id) });
    if (country) values.push({ key: "country", label: "国家/地区", value: country, display: optionLabel(availableFilters.countries, country) });
    if (filters.twin_id) values.push({ key: "twin_id", label: "Twin", value: filters.twin_id, display: optionLabel(availableFilters.twins, filters.twin_id) });
    if (filters.document_type) values.push({ key: "document_type", label: "资料类型", value: filters.document_type, display: documentTypeLabels[filters.document_type] });
    if (filters.review_status) values.push({ key: "review_status", label: "资料复核状态", value: filters.review_status, display: reviewStatusLabels[filters.review_status] });
    if (effectiveIndustry) values.push({ key: "industry", label: "行业", value: effectiveIndustry, display: industries[effectiveIndustry].label });
    return values;
  }, [availableFilters.companies, availableFilters.products, availableFilters.twins, availableFilters.countries, country, effectiveIndustry, filters]);

  useEffect(() => {
    if (!visible) return;
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 220);
    return () => window.clearTimeout(timer);
  }, [query, visible]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    productApi.getComplianceFilters().then((data) => {
      if (cancelled) return;
      setFilterData(data);
      setFiltersLoading(false);
      setFiltersError(null);
    }).catch((reason: unknown) => {
      if (cancelled) return;
      setFiltersLoading(false);
      setFiltersError(apiMessage(reason, "筛选项暂时无法读取，请重试。"));
    });
    return () => { cancelled = true; };
  }, [filterReadVersion, filterRetry, visible]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    const requestId = ++resultRequestRef.current;
    productApi.searchCompliance(readArgs).then((data) => {
      if (cancelled || requestId !== resultRequestRef.current) return;
      setResultState({ key: resultKey, contextKey, data });
      setResultsLoading(false);
      setResultsError(null);
      setResultsErrorKey(null);
      setPageState({ contextKey, index: effectivePageIndex });
    }).catch((reason: unknown) => {
      if (cancelled || requestId !== resultRequestRef.current) return;
      setResultsLoading(false);
      setResultsError(apiMessage(reason, "合规资料暂时无法读取，请重试。"));
      setResultsErrorKey(resultKey);
    });
    return () => { cancelled = true; };
  }, [contextKey, effectivePageIndex, readArgs, resultKey, resultReadVersion, resultRetry, visible]);

  useEffect(() => {
    if (resultsRef.current) resultsRef.current.scrollTop = 0;
  }, [contextKey, effectivePageIndex]);

  function resetPagination() {
    resultRequestRef.current += 1;
    setPageState({ contextKey, index: 0 });
    setResultsLoading(true);
    setResultsError(null);
    setResultsErrorKey(null);
  }

  function changeScope(next: Scope) {
    if (next === scope) return;
    resetPagination();
    setScope(next);
  }

  function changeKind(next: Kind) {
    if (next === kind) return;
    resetPagination();
    setKind(next);
  }

  function changeQuery(value: string) {
    setQuery(value);
  }

  function changeFilter(key: LocalFilterKey, value: string | undefined) {
    if (filters[key] === value) return;
    resetPagination();
    setFilters((current) => ({ ...current, [key]: value || undefined }));
  }

  function changeCountry(value: string | undefined) {
    if (value === country) return;
    resetPagination();
    onCountryChange(value || undefined);
  }

  function clearFilter(key: "country" | LocalFilterKey) {
    if (key === "country") {
      changeCountry(undefined);
      return;
    }
    changeFilter(key, undefined);
  }

  function clearFilters() {
    if (!activeFilters.length) return;
    resetPagination();
    setFilters({});
    if (country) onCountryChange(undefined);
  }

  function retryFilters() {
    invalidateApiRead("getComplianceFilters");
    setFiltersLoading(true);
    setFilterRetry((value) => value + 1);
  }

  function retryResults() {
    invalidateApiRead("searchCompliance", readArgs);
    setResultsLoading(true);
    setResultsError(null);
    setResultsErrorKey(null);
    setResultRetry((value) => value + 1);
  }

  function navigate(delta: -1 | 1) {
    if (showResultsLoading || !currentResult) return;
    const pageCount = Math.max(1, Math.ceil(currentResult.total / PAGE_SIZE));
    const nextPage = effectivePageIndex + delta;
    if (nextPage < 0 || nextPage >= pageCount) return;
    resultRequestRef.current += 1;
    setResultsLoading(true);
    setResultsError(null);
    setResultsErrorKey(null);
    setPageState({ contextKey, index: nextPage });
    if (resultsRef.current) resultsRef.current.scrollTop = 0;
  }

  const knownTotal = currentResult?.total ?? (resultState?.contextKey === contextKey ? resultState.data.total : null);
  const pageCount = knownTotal === null ? 1 : Math.max(1, Math.ceil(knownTotal / PAGE_SIZE));
  const canPrevious = effectivePageIndex > 0;
  const canNext = effectivePageIndex < pageCount - 1;
  const activeCount = activeFilters.length;

  function viewAddedReference() {
    if (!lastAdded) return;
    resetPagination();
    setScope("deals");
    setKind("requirements");
    setFilters({});
    setQuery(lastAdded.title);
    setDebouncedQuery(lastAdded.title);
    onCountryChange(lastAdded.country ?? undefined);
    setLastAdded(null);
  }

  return <section className={styles.library} aria-labelledby="compliance-library-title">
    <header className={styles.heading}>
      <div>
        <h2 id="compliance-library-title">合规资料库</h2>
      </div>
      <div className={styles.headingActions}>
      <div className={styles.scopeTabs} role="tablist" aria-label="合规资料范围">
        <button type="button" role="tab" aria-selected={scope === "deals"} onClick={() => changeScope("deals")}>本工作区</button>
        <button type="button" role="tab" aria-selected={scope === "all"} onClick={() => changeScope("all")}>探索全部</button>
      </div>
      <button type="button" className={styles.addReference} onClick={() => setPickerOpen(true)} disabled={!canAdd} title={canAdd ? undefined : "需要工作区编辑权限"}><Icon name="plus" size={16} />添加合规资料</button>
      </div>
    </header>
    {lastAdded ? <div className={styles.addedNotice} role="status"><span>已添加：{lastAdded.title}</span><button type="button" onClick={viewAddedReference}>查看</button><button type="button" onClick={() => setLastAdded(null)} aria-label="关闭添加提示"><Icon name="close" size={14} /></button></div> : null}

    <div className={styles.toolbar}>
      <div className={styles.kindTabs} role="tablist" aria-label="合规资料类型">
        <button type="button" role="tab" aria-selected={kind === "requirements"} onClick={() => changeKind("requirements")}>合规要求</button>
        <button type="button" role="tab" aria-selected={kind === "documents"} onClick={() => changeKind("documents")}>证据文档</button>
      </div>
      <label className={styles.search}>
        <span className="sr-only">搜索合规资料</span>
        <Icon name="search" size={17} />
        <input
          type="search"
          value={query}
          maxLength={200}
          aria-label="搜索合规资料"
          placeholder="搜索标题、公司、产品或来源"
          onChange={(event) => changeQuery(event.target.value)}
        />
      </label>
      <button
        type="button"
        className={styles.filterButton}
        aria-expanded={filterOpen}
        aria-controls="compliance-library-filters"
        onClick={() => setFilterOpen((open) => !open)}
      >
        <Icon name="sliders" size={16} />筛选{activeCount ? <span className={styles.filterCount}>{activeCount}</span> : null}
      </button>
    </div>

    {filterOpen ? <div id="compliance-library-filters" className={styles.filters} aria-label="合规资料筛选">
      {filtersLoading && !filterData ? <p className={styles.loading} role="status">正在读取筛选项…</p> : filtersError && !filterData ? <div className={styles.error} role="alert"><span>{filtersError}</span><button type="button" onClick={retryFilters}>重试</button></div> : <div className={styles.filterGrid}>
        <FilterSelect label="公司" ariaLabel="按公司筛选" value={filters.company_id ?? ""} options={availableFilters.companies} onChange={(value) => changeFilter("company_id", value)} />
        <FilterSelect label="产品" ariaLabel="按产品筛选" value={filters.product_id ?? ""} options={availableFilters.products} onChange={(value) => changeFilter("product_id", value)} />
        <FilterSelect label="国家/地区" ariaLabel="按国家或地区筛选" value={country ?? ""} options={countryOptions} onChange={changeCountry} />
        <FilterSelect label="Twin" ariaLabel="按 Twin 筛选" value={filters.twin_id ?? ""} options={availableFilters.twins} onChange={(value) => changeFilter("twin_id", value)} />
        <FilterSelect label="资料类型" ariaLabel="按资料类型筛选" value={filters.document_type ?? ""} options={Object.entries(documentTypeLabels).map(([id, label]) => ({ id, label }))} onChange={(value) => changeFilter("document_type", value as ComplianceDocumentType | undefined)} />
        <FilterSelect label="资料复核状态" ariaLabel="按资料复核状态筛选" value={filters.review_status ?? ""} options={Object.entries(reviewStatusLabels).map(([id, label]) => ({ id, label }))} onChange={(value) => changeFilter("review_status", value as ComplianceReviewStatus | undefined)} />
        {scope === "all" && kind === "requirements" ? <FilterSelect label="行业" ariaLabel="按行业筛选" value={filters.industry ?? ""} options={Object.entries(industries).map(([id, item]) => ({ id, label: item.label }))} onChange={(value) => changeFilter("industry", value as Industry | undefined)} /> : null}
      </div>}
      {filterData && filtersError ? <p className={styles.refreshNote} role="status">筛选项暂时无法更新，仍显示上次读取的选项。</p> : null}
      {activeCount ? <div className={styles.activeFilters} aria-label="当前筛选条件">
        {activeFilters.map((filter) => <button type="button" key={filter.key} className={styles.filterChip} onClick={() => clearFilter(filter.key)} aria-label={`移除${filter.label}筛选：${filter.display}`}>
          <span>{filter.label}：{filter.display}</span><Icon name="close" size={13} />
        </button>)}
        <button type="button" className={styles.clearFilters} onClick={clearFilters}>清除筛选</button>
      </div> : null}
    </div> : null}

    <div className={styles.resultsHeader}>
      <h3>匹配结果</h3>
      {showResultsLoading && currentResult ? <span className={styles.refreshNote} role="status">正在更新…</span> : currentResult ? <span className={styles.total}>{currentResult.total} 条</span> : null}
    </div>
    <div ref={resultsRef} className={styles.results} role="region" aria-label="合规资料结果" tabIndex={0} data-compliance-list-scroll aria-live="polite" aria-busy={showResultsLoading}>
      {showResultsLoading && !currentResult ? <p className={styles.loading} role="status">正在读取合规资料…</p> : currentResultsError && !currentResult ? <div className={styles.error} role="alert"><span>{currentResultsError}</span><button type="button" onClick={retryResults}>重试</button></div> : currentResult?.items.length ? currentResult.items.map((item) => <ComplianceResult key={`${item.kind}:${item.id}`} item={item} />) : currentResult ? <p className={styles.empty}>没有匹配的合规资料。</p> : null}
    </div>
    {currentResult || showResultsLoading ? <div className={styles.paginationFooter}>
      <CollectionPagination
        pageIndex={effectivePageIndex}
        pageCount={pageCount}
        total={currentResult?.total ?? null}
        itemCount={currentResult?.items.length ?? 0}
        loading={showResultsLoading}
        canPrevious={canPrevious}
        canNext={canNext}
        error={null}
        onPrevious={() => navigate(-1)}
        onNext={() => navigate(1)}
        onRetry={retryResults}
        label="合规资料分页"
      />
    </div> : null}
    {pickerOpen && visible ? <ComplianceReferencePicker country={country} onClose={() => setPickerOpen(false)} onAdded={setLastAdded} /> : null}
  </section>;
}

function FilterSelect({
  label,
  ariaLabel,
  value,
  options,
  onChange,
}: {
  label: string;
  ariaLabel: string;
  value: string;
  options: Array<{ id: string; label: string }>;
  onChange: (value: string | undefined) => void;
}) {
  const labelCounts = new Map<string, number>();
  for (const option of options) labelCounts.set(option.label, (labelCounts.get(option.label) ?? 0) + 1);
  return <label className={styles.filterSelect}>
    <span>{label}</span>
    <select aria-label={ariaLabel} value={value} onChange={(event) => onChange(event.target.value || undefined)}>
      <option value="">全部</option>
      {options.map((option) => <option value={option.id} key={option.id}>{option.label}{(labelCounts.get(option.label) ?? 0) > 1 ? ` · ${shortRecordId(option.id)}` : ""}</option>)}
    </select>
  </label>;
}

function ComplianceResult({ item }: { item: ComplianceLibraryItem }) {
  const resultTwinHref = twinHref(item);
  const archiveHref = twinEvidenceHref(item);
  const resultProductHref = productHref(item);
  const resultStatus = item.kind === "requirement" ? findingLabel(item.status) : item.kind === "document" ? reviewLabel(item.review_status) : null;
  const description = item.reference ? null : displayBusinessText(item.description)?.replace(/[（(](?:演练|测试|模拟)资料[）)]/g, "").trim();
  return <article className={styles.result}>
    <details>
      <summary>
        <div className={styles.resultSummary}>
          <div className={styles.resultTitle}>
            {item.kind === "reference" || resultStatus ? <div className={styles.resultMeta}>{item.kind === "reference" ? <span className={styles.kindLabel}>通用参考</span> : null}{resultStatus ? <span className={styles.status} data-status={(item.kind === "document" ? item.review_status : item.status) ?? ""}>{resultStatus}</span> : null}</div> : null}
            <h4>{item.title}</h4>
            <p className={styles.resultContext}>{[item.country, item.twin?.label, item.product?.label].filter(Boolean).join(" · ")}</p>
          </div>
          <Icon name="chevron" size={17} />
        </div>
      </summary>
      <div className={styles.resultBody}>
        {description ? <p className={styles.description}>{description}</p> : null}
        {item.reference ? <ReferenceContent entry={item.reference} /> : null}
        {item.companies.length || item.product || resultTwinHref ? <div className={styles.relatedLinks}>
          {resultTwinHref && item.twin ? <Link href={resultTwinHref}>打开 Twin · {item.twin.label}</Link> : null}
          {resultProductHref && item.product ? <Link href={resultProductHref}>查看产品 · {item.product.label}</Link> : null}
          {item.companies.map((company) => <Link href={`/companies/${encodeURIComponent(company.id)}`} key={company.id}>查看公司 · {company.label}</Link>)}
        </div> : null}
        {item.sources.length && !item.reference ? <div className={styles.sourceList}>
          <h5>来源</h5>
          {item.sources.map((source) => <SourceDetails key={source.id} source={source} archiveHref={archiveHref} />)}
        </div> : null}
      </div>
    </details>
  </article>;
}

function SourceDetails({ source, archiveHref }: { source: ComplianceSource; archiveHref: string | null }) {
  const sourceUrl = safeSourceUrl(source.url);
  return <details className={styles.source}>
    <summary><Icon name="quote" size={14} /><span>{source.label}</span></summary>
    <div className={styles.sourceBody}>
      {source.quote?.trim() ? <blockquote>{source.quote}</blockquote> : null}
      {source.page_index !== null && source.page_index !== undefined ? <p>第 {source.page_index + 1} 页</p> : null}
      {sourceUrl ? <a href={sourceUrl} target="_blank" rel="noreferrer">查看原始来源</a> : null}
      {source.document_id && archiveHref ? <Link href={archiveHref}>在 Twin 中查看文档</Link> : null}
    </div>
  </details>;
}

function ReferenceContent({ entry }: { entry: Entry }) {
  const sources = [entry.source, entry.alternate, entry.discoveredBy].filter((source): source is readonly [string, string] => Array.isArray(source) && source.length >= 2);
  return <div className={styles.reference}>
    {entry.scope || entry.responsibility ? <dl>{entry.scope ? <><dt>适用范围</dt><dd>{entry.scope}</dd></> : null}{entry.responsibility ? <><dt>通常负责方</dt><dd>{entry.responsibility}</dd></> : null}</dl> : null}
    {entry.detail ? <p>{entry.detail}</p> : null}
    {entry.documents?.length ? <><h5>通常需核对的资料</h5><ul>{entry.documents.map((document) => <li key={document}>{document}</li>)}</ul></> : null}
    <div className={styles.referenceSources}>
      {sources.map(([label, url], index) => {
        const safeUrl = safeSourceUrl(url);
        const key = `${url}:${index}`;
        return safeUrl ? <a href={safeUrl} target="_blank" rel="noreferrer" key={key}>{label}</a> : <span key={key}>{label}</span>;
      })}
    </div>
  </div>;
}
