"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { useSession } from "@/components/app-shell";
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
  ComplianceOption,
  ComplianceSearchParams,
  ComplianceSearchResult,
  ComplianceSource,
} from "@/lib/product-api/compliance-types";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import { displayBusinessText } from "@/lib/deal-presentation";
import { shortRecordId } from "@/lib/display-format";
import { industries, type Entry, type Industry, type OfficialCompliancePdf } from "./catalog";
import { markets } from "./markets";
import { TwinLinkDialog } from "./twin-selector";
import { ComplianceReferencePicker } from "./reference-picker";

import { CompliancePdfIntakeButton } from "./pdf-intake";
import styles from "./library.module.css";

const PAGE_SIZE = 10;

type LocalFilterKey = "company_id" | "product_id" | "twin_id" | "document_type";
type LocalFilters = Pick<ComplianceSearchParams, LocalFilterKey>;
type ResultState = { key: string; contextKey: string; data: ComplianceSearchResult };

const documentTypeLabels: Record<ComplianceDocumentType, string> = {
  uploaded_pdf: "上传 PDF",
  external_reference: "外部参考",
  source_excerpt: "来源摘录",
};

const countryLabels = new Map<string, string>([
  ["EU", "欧盟"],
  ...markets.map((market) => [market.code, market.name] as const),
]);
const euMarketCodes = new Set(markets.filter((market) => market.group === "eu").map((market) => market.code));

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}
function safeSourceUrl(url: string | null | undefined) {
  return typeof url === "string" && (/^https:\/\//i.test(url)
    || /^\/api\/v1\/files\/[a-f0-9-]{36}\/download\?inline=true$/i.test(url)) ? url : null;
}

function optionLabel(options: readonly ComplianceOption[], value: string | undefined) {
  if (!value) return "";
  return options.find((option) => option.id === value)?.label ?? value;
}

function countryLabel(country: string) {
  return countryLabels.get(country) ?? country;
}

function compactCountryLabels(countries: readonly string[]) {
  const codes = new Set(countries.map((country) => country.toUpperCase()));
  const representsEu = codes.has("EU") || [...euMarketCodes].every((code) => codes.has(code));
  const labels: string[] = representsEu ? ["欧盟"] : [];
  for (const country of countries) {
    const code = country.toUpperCase();
    if (representsEu && (code === "EU" || euMarketCodes.has(code))) continue;
    labels.push(countryLabel(country));
  }
  return labels.length <= 3 ? labels : [...labels.slice(0, 3), `另${labels.length - 3}个市场`];
}

function withSelectedOption(options: ComplianceFilters["countries"], value: string | undefined) {
  if (!value || options.some((option) => option.id === value)) return options;
  return [{ id: value, label: countryLabel(value) }, ...options];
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
  const { session, source } = useSession();
  const canEdit = session?.role === "owner" || session?.role === "editor";
  const [pickerOpen, setPickerOpen] = useState(false);
  const [linkItem, setLinkItem] = useState<ComplianceLibraryItem | null>(null);
  const [lastAdded, setLastAdded] = useState<ComplianceLibraryItem | null>(null);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [filters, setFilters] = useState<LocalFilters>({});
  const [filterOpen, setFilterOpen] = useState(false);
  const [resultRetry, setResultRetry] = useState(0);
  const [filterRetry, setFilterRetry] = useState(0);
  const resultRequestRef = useRef(0);
  const resultsRef = useRef<HTMLDivElement>(null);
  const [pageState, setPageState] = useState<{ contextKey: string; index: number }>({ contextKey: "", index: 0 });

  const contextArgs = useMemo<ComplianceSearchParams>(() => ({
    q: debouncedQuery || undefined,
    company_id: filters.company_id,
    product_id: filters.product_id,
    twin_id: filters.twin_id,
    country: country || undefined,
    document_type: filters.document_type,
  }), [country, debouncedQuery, filters.company_id, filters.document_type, filters.product_id, filters.twin_id]);
  const contextKey = useMemo(() => apiReadKey("searchCompliance", [contextArgs]), [contextArgs]);
  const effectivePageIndex = pageState.contextKey === contextKey ? pageState.index : 0;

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
    if (country) values.push({ key: "country", label: "国家/地区", value: country, display: optionLabel(countryOptions, country) });
    if (filters.twin_id) values.push({ key: "twin_id", label: "Twin", value: filters.twin_id, display: optionLabel(availableFilters.twins, filters.twin_id) });
    if (filters.document_type) values.push({ key: "document_type", label: "资料类型", value: filters.document_type, display: documentTypeLabels[filters.document_type] });
    return values;
  }, [availableFilters.companies, availableFilters.products, availableFilters.twins, country, countryOptions, filters]);

  useEffect(() => {
    if (!visible) return;
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim().slice(0, 200)), 220);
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

  function viewAddedReference() {
    if (!lastAdded) return;
    const added = lastAdded;
    setLastAdded(null);
    resetPagination();
    setFilters({});
    setQuery(added.title);
    setDebouncedQuery(added.title);
    if (country && !added.countries.includes(country)) onCountryChange(undefined);
  }

  return <section className={styles.library} aria-labelledby="compliance-library-title">
    <header className={styles.heading}>
      <h2 id="compliance-library-title">合规资料库</h2>
      <div className={styles.headingActions}>
        {visible && source === "backend" && canEdit ? <CompliancePdfIntakeButton country={country} onAdded={setLastAdded} /> : null}
        <button type="button" className={styles.addReference} onClick={() => setPickerOpen(true)} disabled={!canEdit} title={canEdit ? undefined : "需要工作区编辑权限"}>
          <Icon name="plus" size={16} />添加合规资料
        </button>
      </div>
    </header>
    {lastAdded ? <div className={styles.addedNotice} role="status">
      <span>已添加：{lastAdded.title}</span>
      <button type="button" onClick={viewAddedReference}>查看</button>
      <button type="button" onClick={() => setLastAdded(null)} aria-label="关闭添加提示"><Icon name="close" size={14} /></button>
    </div> : null}

    {country ? <OfficialMarketReferences key={country} country={country} visible={visible} /> : null}
    <div className={styles.toolbar}>
      <label className={styles.search}>
        <span className="sr-only">搜索合规资料</span>
        <Icon name="search" size={17} />
        <input type="search" value={query} maxLength={200} aria-label="搜索合规资料" placeholder="搜索团队资料" onChange={(event) => setQuery(event.target.value.slice(0, 200))} />
      </label>
      <button type="button" className={styles.filterButton} aria-haspopup="dialog" aria-expanded={filterOpen} onClick={() => setFilterOpen(true)}>
        <Icon name="sliders" size={16} />筛选{activeFilters.length ? <span className={styles.filterCount}>{activeFilters.length}</span> : null}
      </button>
    </div>

    {activeFilters.length ? <div className={styles.activeFilters} aria-label="当前筛选条件">
      {activeFilters.map((filter) => <button type="button" key={filter.key} className={styles.filterChip} onClick={() => clearFilter(filter.key)} aria-label={`移除${filter.label}筛选：${filter.display}`}><span>{filter.label}：{filter.display}</span><Icon name="close" size={13} /></button>)}
      <button type="button" className={styles.clearFilters} onClick={clearFilters}>清除筛选</button>
    </div> : null}
    {filterOpen && visible ? <ComplianceFilterDialog
      filters={filters}
      country={country}
      availableFilters={availableFilters}
      loading={filtersLoading && !filterData}
      error={filtersError}
      hasOptions={filterData !== null}
      onRetry={retryFilters}
      onClose={() => setFilterOpen(false)}
      onApply={(nextFilters, nextCountry) => {
        const changed = country !== nextCountry || (["company_id", "product_id", "twin_id", "document_type"] as const).some((key) => filters[key] !== nextFilters[key]);
        if (changed) {
          resetPagination();
          setFilters(nextFilters);
          if (country !== nextCountry) onCountryChange(nextCountry);
        }
        setFilterOpen(false);
      }}
    /> : null}

    <div className={styles.resultsHeader}>
      <h3>团队资料</h3>
      {showResultsLoading && currentResult ? <span className={styles.refreshNote} role="status">正在更新…</span> : currentResult ? <span className={styles.total}>{currentResult.total} 条</span> : null}
    </div>
    <div ref={resultsRef} className={styles.results} role="region" aria-label="合规资料结果" tabIndex={0} data-compliance-list-scroll aria-live="polite" aria-busy={showResultsLoading}>
      {showResultsLoading && !currentResult ? <p className={styles.loading} role="status">正在读取合规资料…</p> : currentResultsError && !currentResult ? <div className={styles.error} role="alert"><span>{currentResultsError}</span><button type="button" onClick={retryResults}>重试</button></div> : currentResult?.items.length ? currentResult.items.map((item) => <ComplianceResult key={item.id} item={item} canEdit={canEdit} onManage={setLinkItem} />) : currentResult ? <p className={styles.empty}>没有匹配的团队资料。</p> : null}
    </div>
    {currentResult || showResultsLoading ? <div className={styles.paginationFooter}>
      <CollectionPagination pageIndex={effectivePageIndex} pageCount={pageCount} total={currentResult?.total ?? null} itemCount={currentResult?.items.length ?? 0} loading={showResultsLoading} canPrevious={canPrevious} canNext={canNext} error={null} onPrevious={() => navigate(-1)} onNext={() => navigate(1)} onRetry={retryResults} label="合规资料分页" />
    </div> : null}
    {pickerOpen && visible ? <ComplianceReferencePicker country={country} onClose={() => setPickerOpen(false)} onAdded={setLastAdded} /> : null}
    {linkItem ? <TwinLinkDialog item={linkItem} onClose={() => setLinkItem(null)} /> : null}
  </section>;
}


function OfficialMarketReferences({ country, visible }: { country: string; visible: boolean }) {
  const headingId = useId();
  const name = countryLabel(country);
  const [industry, setIndustry] = useState<Industry>("machinery");
  const [retry, setRetry] = useState(0);
  const [pdfResult, setPdfResult] = useState<{ version: number; items: OfficialCompliancePdf[] | null }>();
  const pdfVersion = useApiReadVersion("getOfficialCompliancePdfs", []);
  const pdfs = pdfResult?.version === pdfVersion ? pdfResult.items : undefined;
  const marketPdfs = pdfs?.filter(pdf => pdf.market === country && pdf.industries.includes(industry));
  useEffect(() => {
    if (!visible) return;
    let active = true;
    productApi.getOfficialCompliancePdfs().then(({ items }) => {
      if (active) setPdfResult({ version: pdfVersion, items });
    }).catch(() => {
      if (active) setPdfResult({ version: pdfVersion, items: null });
    });
    return () => { active = false; };
  }, [pdfVersion, visible]);
  const [result, setResult] = useState<{ key: string; entries: Entry[] | null } | null>(null);
  const version = useApiReadVersion("getComplianceCatalog", [country, industry]);
  const requestKey = `${industry}:${retry}:${version}`;
  const entries = result?.key === requestKey ? result.entries : undefined;

  useEffect(() => {
    if (!visible) return;
    let active = true;
    productApi.getComplianceCatalog(country, industry).then((catalog) => {
      if (active) setResult({
        key: requestKey,
        entries: catalog.entries,
      });
    }).catch(() => {
      if (active) setResult({ key: requestKey, entries: null });
    });
    return () => { active = false; };
  }, [country, industry, requestKey, visible]);

  return <section className={styles.official} aria-labelledby={headingId} aria-busy={entries === undefined}>
    <header className={styles.officialHeading}>
      <h3 id={headingId}>{name}官方合规参考</h3>
      <select aria-label="行业" value={industry} onChange={(event) => setIndustry(event.target.value as Industry)}>
        {Object.entries(industries).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
      </select>
    </header>
    <div className={styles.officialDocuments}>
      <h4>官方 PDF</h4>
      {pdfs === undefined ? <p role="status">正在读取官方文件…</p>
        : pdfs === null ? <p role="alert">暂时无法读取官方文件。<button type="button" onClick={() => {
          invalidateApiRead("getOfficialCompliancePdfs");
        }}>重试</button></p>
          : marketPdfs?.length ? <ul className={styles.officialEntries}>
            {marketPdfs.map(pdf => {
              const pdfUrl = safeSourceUrl(pdf.pdfUrl);
              const sourceUrl = safeSourceUrl(pdf.sourceUrl);
              return <li key={pdf.id}>
                <div><strong>{pdf.title}</strong><small>{pdf.publisher}</small></div>
                {pdfUrl ? <a href={pdfUrl} target="_blank" rel="noreferrer" aria-label={`查看 PDF · ${pdf.title}`}>
                  <Icon name="file" size={15} />查看 PDF<Icon name="external" size={13} />
                </a> : null}
                {sourceUrl ? <a href={sourceUrl} target="_blank" rel="noreferrer">发布页面<Icon name="external" size={13} /></a> : null}
              </li>;
            })}
          </ul> : <p>此市场和行业暂无已收录的官方 PDF。</p>}
    </div>
    {entries === undefined ? <p role="status">正在读取官方参考…</p> : entries === null ? <p role="alert">暂时无法读取官方参考。<button type="button" onClick={() => {
      invalidateApiRead("getComplianceCatalog", country, industry);
      setRetry((value) => value + 1);
    }}>重试</button></p> : entries.length === 0 ? <p>目前没有此市场和行业的官方参考条目。</p> : (
      <ul className={styles.officialEntries}>
        {entries.filter(entry => !entry.discoveredBy).map((entry) => {
          const sourceUrl = safeSourceUrl(entry.source[1]);
          const alternateUrl = safeSourceUrl(entry.alternate?.[1]);
          return <li key={entry.title}>
            <details>
              <summary>{entry.title}<Icon name="chevron" size={13} /></summary>
              <ReferenceContent entry={entry} />
              {entry.alternate && alternateUrl ? <a href={alternateUrl} target="_blank" rel="noreferrer">
                {entry.alternate[0]}<Icon name="external" size={13} />
              </a> : null}
            </details>
            {sourceUrl ? <a href={sourceUrl} target="_blank" rel="noreferrer">
              {entry.source[0]}<Icon name="external" size={13} />
            </a> : <span>{entry.source[0]}</span>}
          </li>;
        })}
      </ul>
    )}
    {entries?.some(entry => entry.discoveredBy) ? <div className={styles.officialDocuments}>
      <h4>工作区补充参考</h4>
      <ul className={styles.officialEntries}>
        {entries.filter(entry => entry.discoveredBy).map(entry => {
          const discoveryUrl = safeSourceUrl(entry.discoveredBy?.[1]);
          return <li key={entry.title}>
            <details><summary>{entry.title}<Icon name="chevron" size={13} /></summary><ReferenceContent entry={entry} /></details>
            {discoveryUrl ? <a href={discoveryUrl} target="_blank" rel="noreferrer">
              {entry.discoveredBy?.[0]}<Icon name="external" size={13} />
            </a> : null}
          </li>;
        })}
      </ul>
    </div> : null}
  </section>;
}


function ComplianceFilterDialog({
  filters, country, availableFilters, loading, error, hasOptions, onRetry, onClose, onApply,
}: {
  filters: LocalFilters;
  country?: string;
  availableFilters: ComplianceFilters;
  loading: boolean;
  error: string | null;
  hasOptions: boolean;
  onRetry: () => void;
  onClose: () => void;
  onApply: (filters: LocalFilters, country: string | undefined) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const [draft, setDraft] = useState(() => ({ ...filters, country }));
  const countries = withSelectedOption(availableFilters.countries, draft.country);

  useEffect(() => {
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => {
      dialog.close();
      if (trigger?.isConnected) trigger.focus();
    };
  }, []);

  function changeDraft(key: LocalFilterKey | "country", value: string | undefined) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  return <dialog ref={dialogRef} className={styles.filterDialog} aria-labelledby={titleId} aria-describedby={descriptionId}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <form className={styles.filterDialogForm} onSubmit={(event) => {
      event.preventDefault();
      const { country: nextCountry, ...nextFilters } = draft;
      onApply(nextFilters, nextCountry);
    }}>
      <header className={styles.filterDialogHeader}>
        <div><h2 id={titleId}>筛选合规资料</h2><p id={descriptionId}>选择条件后应用；取消将保留当前结果。</p></div>
        <button type="button" className={styles.filterDialogClose} aria-label="取消筛选" onClick={onClose}><Icon name="close" size={20} /></button>
      </header>
      <div className={styles.filterDialogBody}>
        {loading ? <p className={styles.loading} role="status">正在读取筛选项…</p> : error && !hasOptions ? <div className={styles.error} role="alert"><span>{error}</span><button type="button" onClick={onRetry}>重试</button></div> : <div className={styles.filterGrid}>
          <FilterSelect label="公司" ariaLabel="按公司筛选" value={draft.company_id ?? ""} options={availableFilters.companies} onChange={(value) => changeDraft("company_id", value)} />
          <FilterSelect label="产品" ariaLabel="按产品筛选" value={draft.product_id ?? ""} options={availableFilters.products} onChange={(value) => changeDraft("product_id", value)} />
          <FilterSelect label="国家/地区" ariaLabel="按国家或地区筛选" value={draft.country ?? ""} options={countries} onChange={(value) => changeDraft("country", value)} />
          <FilterSelect label="Twin" ariaLabel="按 Twin 筛选" value={draft.twin_id ?? ""} options={availableFilters.twins} onChange={(value) => changeDraft("twin_id", value)} />
          <FilterSelect label="资料类型" ariaLabel="按资料类型筛选" value={draft.document_type ?? ""} options={Object.entries(documentTypeLabels).map(([id, label]) => ({ id, label }))} onChange={(value) => changeDraft("document_type", value as ComplianceDocumentType | undefined)} />
        </div>}
        {hasOptions && error ? <p className={styles.refreshNote} role="status">筛选项暂时无法更新，仍显示上次读取的选项。</p> : null}
      </div>
      <footer className={styles.filterDialogFooter}>
        <button type="button" className={styles.filterReset} onClick={() => setDraft({ country: undefined })}>重置</button>
        <button type="button" className={styles.filterCancel} onClick={onClose}>取消</button>
        <button type="submit" className={styles.filterApply} disabled={loading || (!hasOptions && !!error)}>应用筛选</button>
      </footer>
    </form>
  </dialog>;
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
  options: readonly ComplianceOption[];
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

function ComplianceResult({ item, canEdit, onManage }: { item: ComplianceLibraryItem; canEdit: boolean; onManage: (item: ComplianceLibraryItem) => void }) {
  const description = displayBusinessText(item.description)?.replace(/[（(](?:演练|测试|模拟)资料[）)]/g, "").trim();
  const descriptionMatchesReference = Boolean(description && item.reference && [item.reference.detail, item.reference.scope].some((value) => typeof value === "string" && description === value.trim()));
  const countries = item.countries.map(countryLabel);
  const contextLabels = [...compactCountryLabels(item.countries), item.twins.length ? `关联 ${item.twins.length} 个 Twin` : "团队参考"];
  return <article className={styles.result}>
    <details>
      <summary>
        <div className={styles.resultSummary}>
          <div className={styles.resultTitle}>
            <div className={styles.resultMeta}><span className={styles.kindLabel}>{documentTypeLabels[item.document_type]}</span></div>
            <h4>{item.title}</h4>
            <p className={styles.resultContext}>{contextLabels.length ? contextLabels.join(" · ") : "未标注市场"}</p>
          </div>
          <Icon name="chevron" size={17} />
        </div>
      </summary>
      <div className={styles.resultBody}>
        {description && !descriptionMatchesReference ? <p className={styles.description}>{description}</p> : null}
        {item.reference ? <ReferenceContent entry={item.reference} /> : null}
        <section className={styles.associationSection} aria-label="关联 Twin">
          <div className={styles.sectionHeading}>
            <h5>关联 Twin</h5>
            {canEdit ? <button type="button" className={styles.manageButton} onClick={() => onManage(item)}>管理关联Twin</button> : null}
          </div>
          {item.twins.length ? <div className={styles.twinLinks}>{item.twins.map((twin) => <Link href={`/twins/${encodeURIComponent(twin.id)}`} key={twin.id}>{twin.label}</Link>)}</div> : <p className={styles.teamReference}>团队参考</p>}
        </section>
        {item.products.length || item.companies.length ? <div className={styles.relatedLinks}>
          {item.products.map((product) => <Link href={`/knowledge/products/${encodeURIComponent(product.id)}`} key={`product:${product.id}`}>产品 · {product.label}</Link>)}
          {item.companies.map((company) => <Link href={`/companies/${encodeURIComponent(company.id)}`} key={`company:${company.id}`}>公司 · {company.label}</Link>)}
        </div> : null}
        {countries.length ? <div className={styles.scopeLine}><strong>适用国家/地区</strong><span>{countries.join("、")}</span></div> : null}
        {item.sources.length ? <div className={styles.sourceList}><h5>来源</h5>{item.sources.map((source) => <SourceDetails key={source.id} source={source} />)}</div> : null}
      </div>
    </details>
  </article>;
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
      {source.document_id && twinHref ? <Link href={twinHref}>在原始 Twin 中查看文档</Link> : null}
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
