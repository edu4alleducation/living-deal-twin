"use client";

import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type SyntheticEvent } from "react";

import { CollectionPagination } from "@/components/collection-pagination";
import { Icon } from "@/components/ui";
import { ApiError, apiReadKey, invalidateApiRead, peekApiRead, productApi } from "@/lib/product-api/client";
import type {
  ComplianceLibraryItem,
  ComplianceReferenceSearchParams,
  ComplianceSearchResult,
} from "@/lib/product-api/compliance-types";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import { industries, type Industry, type Entry } from "./catalog";
import { markets } from "./markets";
import { TwinSelector } from "./twin-selector";

import styles from "./reference-picker.module.css";

const PAGE_SIZE = 10;

const documentTypeLabels = {
  uploaded_pdf: "上传 PDF",
  external_reference: "外部参考",
  source_excerpt: "来源摘录",
} as const;

type CountryOption = {
  code: string;
  name: string;
};

const countryOptions: CountryOption[] = [
  { code: "EU", name: "欧盟" },
  ...markets.map((market) => ({ code: market.code, name: market.name })),
];
const euMarketCodes = new Set(markets.filter((market) => market.group === "eu").map((market) => market.code));

function errorMessage(error: unknown) {
  return error instanceof ApiError ? error.message : "资料暂时无法读取，请重试。";
}
function safeSourceUrl(url: string | null | undefined) {
  return typeof url === "string" && /^https:\/\//i.test(url) ? url : null;
}

function countryName(country: string | null | undefined) {
  if (typeof country !== "string" || !country) return "未标注市场";
  return countryOptions.find((option) => option.code === country)?.name ?? country;
}

function compactCountryLabels(countries: readonly string[]) {
  const codes = new Set(countries.map((country) => country.toUpperCase()));
  const representsEu = codes.has("EU") || [...euMarketCodes].every((code) => codes.has(code));
  const labels: string[] = representsEu ? ["欧盟"] : [];
  for (const country of countries) {
    const code = country.toUpperCase();
    if (representsEu && (code === "EU" || euMarketCodes.has(code))) continue;
    labels.push(countryName(country));
  }
  return labels.length <= 3 ? labels : [...labels.slice(0, 3), `另${labels.length - 3}个市场`];
}

function isSourcePair(value: unknown): value is readonly [string, string] {
  return Array.isArray(value) && value.length >= 2 && typeof value[0] === "string" && typeof value[1] === "string";
}

function sourceLinks(item: ComplianceLibraryItem) {
  const links: Array<{ label: string; url: string | null; key: string }> = item.sources.map((source) => ({
    key: source.id,
    label: typeof source.label === "string" ? source.label : "来源",
    url: typeof source.url === "string" ? source.url : null,
  }));
  const reference = item.reference;
  const entries = [reference?.source, reference?.alternate, reference?.discoveredBy].filter(
    isSourcePair,
  );
  entries.forEach(([label, url], index) => links.push({ key: `${url}:${index}`, label, url }));
  const seen = new Set<string>();
  return links.filter((link) => {
    const key = `${link.label}:${link.url ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function ReferenceDetails({ item }: { item: ComplianceLibraryItem }) {
  const reference: Entry | null = item.reference;
  const sources = sourceLinks(item);
  const documents = Array.isArray(reference?.documents)
    ? reference.documents.filter((document): document is string => typeof document === "string")
    : [];
  const hasDetails = Boolean(
    item.description?.trim()
      || reference?.scope
      || reference?.responsibility
      || reference?.detail
      || documents.length
      || sources.length,
  );
  if (!hasDetails) return null;

  return (
    <details className={styles.details}>
      <summary>
        <span>查看适用范围与来源</span>
        <Icon name="chevron" size={16} />
      </summary>
      <div className={styles.detailsBody}>
        {reference?.scope || reference?.responsibility ? (
          <dl className={styles.scope}>
            {reference.scope ? <><dt>适用范围</dt><dd>{reference.scope}</dd></> : null}
            {reference.responsibility ? <><dt>通常负责方</dt><dd>{reference.responsibility}</dd></> : null}
          </dl>
        ) : null}
        {reference?.detail || (!reference?.scope && item.description) ? (
          <p className={styles.description}>{reference?.detail || item.description}</p>
        ) : null}
        {documents.length ? (
          <div className={styles.documents}>
            <h5>通常需核对的资料</h5>
            <ul>{documents.map((document) => <li key={document}>{document}</li>)}</ul>
          </div>
        ) : null}
        {sources.length ? (
          <div className={styles.sources}>
            <h5>来源</h5>
            <div className={styles.sourceList}>
              {sources.map((source) => {
                const url = safeSourceUrl(source.url);
                return url ? (
                  <a key={source.key} href={url} target="_blank" rel="noreferrer">
                    {source.label}
                    <Icon name="external" size={13} />
                  </a>
                ) : <span key={source.key}>{source.label}</span>;
              })}
            </div>
          </div>
        ) : null}
      </div>
    </details>
  );
}

export function ComplianceReferencePicker({
  country,
  onClose,
  onAdded,
}: {
  country?: string;
  onClose: () => void;
  onAdded: (item: ComplianceLibraryItem) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const suppressCloseRef = useRef(false);
  const closeFinishedRef = useRef(false);
  const requestIdRef = useRef(0);
  const pendingIdsRef = useRef<Set<string>>(new Set());
  const titleId = useId();
  const descriptionId = useId();

  const initialCountry = country?.trim().toUpperCase() ?? "";
  const [query, setQuery] = useState("");
  const [selectedCountry, setSelectedCountry] = useState(initialCountry);
  const [selectedIndustry, setSelectedIndustry] = useState<Industry | "">("");
  const [submittedArgs, setSubmittedArgs] = useState<ComplianceReferenceSearchParams | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [retry, setRetry] = useState(0);
  const [resultState, setResultState] = useState<{ key: string; data: ComplianceSearchResult } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [addedIds, setAddedIds] = useState<Set<string>>(new Set());
  const [addErrors, setAddErrors] = useState<Record<string, string>>({});
  const [selectedTwinIds, setSelectedTwinIds] = useState<string[]>([]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (!dialog) return;
    suppressCloseRef.current = false;
    closeFinishedRef.current = false;
    if (!dialog.open) dialog.showModal();
    const focusFrame = window.requestAnimationFrame(() => searchRef.current?.focus());
    return () => {
      window.cancelAnimationFrame(focusFrame);
      suppressCloseRef.current = true;
      requestIdRef.current += 1;
      if (dialog.open) dialog.close();
    };
  }, []);

  const searchArgs = useMemo<ComplianceReferenceSearchParams | null>(() => submittedArgs ? ({
    ...submittedArgs,
    page: page + 1,
    page_size: PAGE_SIZE,
  }) : null, [page, submittedArgs]);
  const requestKey = useMemo(() => searchArgs ? apiReadKey("searchComplianceReferences", [searchArgs]) : null, [searchArgs]);
  const cacheArgs = searchArgs ?? {};
  const readVersion = useApiReadVersion("searchComplianceReferences", [cacheArgs]);
  const initialResult = searchArgs ? peekApiRead("searchComplianceReferences", searchArgs) : undefined;
  const currentResult = requestKey && resultState?.key === requestKey ? resultState.data : null;
  const currentError = requestKey && errorKey === requestKey ? error : null;
  const retainedResult = currentResult ?? initialResult ?? null;
  const pageCount = Math.max(Math.ceil((retainedResult?.total ?? 0) / PAGE_SIZE), 1);
  const countries = useMemo(() => {
    if (!selectedCountry || countryOptions.some((option) => option.code === selectedCountry)) return countryOptions;
    return [{ code: selectedCountry, name: selectedCountry }, ...countryOptions];
  }, [selectedCountry]);

  useEffect(() => {
    if (!searchArgs || !requestKey) return;
    let active = true;
    const requestId = ++requestIdRef.current;
    productApi.searchComplianceReferences(searchArgs).then((data) => {
      if (!active || requestIdRef.current !== requestId) return;
      setResultState({ key: requestKey, data });
      setLoading(false);
      setError(null);
      setErrorKey(null);
    }).catch((reason: unknown) => {
      if (!active || requestIdRef.current !== requestId) return;
      setLoading(false);
      setError(errorMessage(reason));
      setErrorKey(requestKey);
    });
    return () => {
      active = false;
    };
  }, [readVersion, requestKey, searchArgs, retry]);

  function finishClose() {
    if (closeFinishedRef.current) return;
    closeFinishedRef.current = true;
    requestIdRef.current += 1;
    const returnFocus = returnFocusRef.current;
    if (returnFocus && document.contains(returnFocus)) returnFocus.focus();
    onCloseRef.current();
  }

  function closePicker() {
    const dialog = dialogRef.current;
    if (dialog?.open) dialog.close();
    else finishClose();
  }

  function handleCancel(event: SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    closePicker();
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextArgs: ComplianceReferenceSearchParams = {
      q: query.trim().slice(0, 200) || undefined,
      country: selectedCountry || undefined,
      industry: selectedIndustry || undefined,
    };
    if (!nextArgs.q && !nextArgs.country && !nextArgs.industry) {
      setSearchError("请输入搜索词、国家/地区或行业后搜索。");
      return;
    }
    setSearchError(null);
    setPage(0);
    setResultState(null);
    setError(null);
    setErrorKey(null);
    setLoading(true);
    setSubmittedArgs(nextArgs);
  }

  function retrySearch() {
    if (!searchArgs) return;
    invalidateApiRead("searchComplianceReferences", searchArgs);
    setLoading(true);
    setError(null);
    setErrorKey(null);
    setRetry((value) => value + 1);
  }

  function navigatePage(delta: -1 | 1) {
    const nextPage = page + delta;
    if (nextPage < 0 || nextPage >= pageCount || loading) return;
    setLoading(true);
    setError(null);
    setErrorKey(null);
    setPage(nextPage);
  }

  async function addReference(item: ComplianceLibraryItem) {
    if (item.in_workspace || addedIds.has(item.id) || pendingIdsRef.current.has(item.id)) return;
    pendingIdsRef.current.add(item.id);
    setPendingIds((current) => new Set(current).add(item.id));
    setAddErrors((current) => {
      const next = { ...current };
      delete next[item.id];
      return next;
    });
    try {
      const saved = await productApi.addComplianceReference(item.id, selectedTwinIds);
      setAddedIds((current) => new Set(current).add(item.id));
      onAdded(saved.item);
    } catch (reason: unknown) {
      setAddErrors((current) => ({ ...current, [item.id]: errorMessage(reason) }));
    } finally {
      pendingIdsRef.current.delete(item.id);
      setPendingIds((current) => {
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
    }
  }

  return <dialog
    ref={dialogRef}
    className={styles.dialog}
    aria-labelledby={titleId}
    aria-describedby={descriptionId}
    onCancel={handleCancel}
    onKeyDown={(event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closePicker();
      }
    }}
    onClose={(event) => { if (suppressCloseRef.current || event.currentTarget.open) return; finishClose(); }}
    onMouseDown={(event) => { if (event.target === event.currentTarget) closePicker(); }}
  >
    <div className={styles.frame}>
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>内部资料库</p>
          <h2 id={titleId}>添加合规资料</h2>
          <p id={descriptionId} className={styles.subtitle}>搜索可加入当前工作区的资料，并可选择关联多个 Twin。</p>
        </div>
        <button type="button" className={styles.closeButton} onClick={closePicker} aria-label="关闭添加合规资料"><Icon name="close" size={19} /></button>
      </header>

      <form className={styles.controls} onSubmit={submitSearch}>
        <label className={styles.search}>
          <span className="sr-only">搜索合规参考</span>
          <Icon name="search" size={17} />
          <input ref={searchRef} type="search" aria-label="搜索合规参考" maxLength={200} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索标题、范围或来源" />
        </label>
        <label className={styles.selectField}>
          <span>国家/地区</span>
          <select aria-label="参考国家或地区" value={selectedCountry} onChange={(event) => setSelectedCountry(event.target.value)}>
            <option value="">全部市场</option>
            {countries.map((option) => <option key={option.code} value={option.code}>{option.name} · {option.code}</option>)}
          </select>
        </label>
        <label className={styles.selectField}>
          <span>行业（可选）</span>
          <select aria-label="按行业筛选" value={selectedIndustry} onChange={(event) => setSelectedIndustry(event.target.value as Industry | "")}>
            <option value="">全部行业</option>
            {Object.entries(industries).map(([id, item]) => <option key={id} value={id}>{item.label}</option>)}
          </select>
        </label>
        <button type="submit" className={styles.searchSubmit}>搜索资料</button>
      </form>
      <p className={styles.note}><Icon name="info" size={14} />不关联 Twin 时，资料将保存为团队参考。</p>
      {searchError ? <p className={styles.formError} role="alert">{searchError}</p> : <span className={styles.formErrorPlaceholder} aria-hidden="true" />}

      <div className={styles.searchBody}>
        <details className={styles.twinDetails}>
          <summary><span>关联 Twin（可选）</span><Icon name="chevron" size={16} /></summary>
          <div className={styles.twinDetailsBody}>
            <TwinSelector selectedIds={selectedTwinIds} onChange={setSelectedTwinIds} deferInitialSearch />
          </div>
        </details>

        <div className={styles.resultsHeader}>
          <div><h3>可添加的资料</h3>{loading && currentResult ? <span>正在更新…</span> : currentResult ? <span>{currentResult.total} 条</span> : null}</div>
        </div>
        <div className={styles.results} aria-live="polite" aria-busy={loading}>
          {!submittedArgs ? <p className={styles.empty}>输入搜索词、国家/地区或行业，再搜索可添加资料。</p> : loading && !currentResult ? <p className={styles.loading} role="status">正在搜索资料…</p> : currentError && !currentResult ? <div className={styles.error} role="alert"><div><strong>资料暂时无法读取</strong><span>{currentError}</span></div><button type="button" onClick={retrySearch}>重试</button></div> : currentResult?.items.length ? currentResult.items.map((item) => {
            const pending = pendingIds.has(item.id);
            const alreadyAdded = item.in_workspace || addedIds.has(item.id);
            return <article className={styles.result} key={item.id}>
              <div className={styles.resultHeading}>
                <div className={styles.resultTitle}>
                  <div className={styles.meta}><span>{documentTypeLabels[item.document_type]}</span>{compactCountryLabels(item.countries).map((market) => <span key={market}>{market}</span>)}</div>
                  <h4>{item.title}</h4>
                </div>
                <button type="button" className={styles.addButton} disabled={pending || alreadyAdded} onClick={() => void addReference(item)}>{pending ? "添加中…" : alreadyAdded ? "已在工作区" : "添加到工作区"}</button>
              </div>
              <ReferenceDetails item={item} />
              {addErrors[item.id] ? <p className={styles.addError} role="alert">{addErrors[item.id]}</p> : null}
            </article>;
          }) : currentResult ? <p className={styles.empty}>没有匹配的资料。</p> : null}
        </div>
      </div>

      {currentResult || loading || currentError ? <div className={styles.paginationFooter}>
        <CollectionPagination pageIndex={page} pageCount={pageCount} total={retainedResult?.total ?? null} itemCount={retainedResult?.items.length ?? 0} loading={loading} canPrevious={page > 0} canNext={page < pageCount - 1} error={null} onPrevious={() => navigatePage(-1)} onNext={() => navigatePage(1)} onRetry={retrySearch} label="资料搜索分页" />
      </div> : null}

      <footer className={styles.footer}><button type="button" className={styles.cancelButton} onClick={closePicker}>取消</button></footer>
    </div>
  </dialog>;
}
