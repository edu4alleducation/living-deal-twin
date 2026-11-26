"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";

import { CollectionPagination } from "@/components/collection-pagination";
import { Button, Icon } from "@/components/ui";
import { ApiError, productApi } from "@/lib/product-api/client";
import type {
  ComplianceLibraryItem,
  ComplianceReferenceSearchParams,
  ComplianceSearchResult,
} from "@/lib/product-api/compliance-types";
import { industries, type Industry, type Entry } from "./catalog";
import { markets } from "./markets";

import styles from "./reference-picker.module.css";

const PAGE_SIZE = 10;

type CountryOption = {
  code: string;
  name: string;
};

const countryOptions: CountryOption[] = [
  { code: "EU", name: "欧盟" },
  ...markets.map((market) => ({ code: market.code, name: market.name })),
];

function errorMessage(error: unknown) {
  return error instanceof ApiError ? error.message : "公开参考暂时无法读取，请重试。";
}

function safeSourceUrl(url: string | null | undefined) {
  return url && /^https:\/\//i.test(url) ? url : null;
}

function countryName(country: string | null | undefined) {
  if (!country) return "未标注市场";
  return countryOptions.find((option) => option.code === country)?.name ?? country;
}

function sourceLinks(item: ComplianceLibraryItem) {
  const links: Array<{ label: string; url: string | null; key: string }> = item.sources.map((source) => ({
    key: source.id,
    label: source.label,
    url: source.url,
  }));
  const reference = item.reference;
  const entries = [reference?.source, reference?.alternate, reference?.discoveredBy].filter(
    (source): source is readonly [string, string] => Array.isArray(source) && source.length >= 2,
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
  const hasDetails = Boolean(
    item.description?.trim()
      || reference?.scope
      || reference?.responsibility
      || reference?.detail
      || reference?.documents?.length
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
        {reference?.documents?.length ? (
          <div className={styles.documents}>
            <h5>通常需核对的资料</h5>
            <ul>{reference.documents.map((document) => <li key={document}>{document}</li>)}</ul>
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
  const requestIdRef = useRef(0);
  const pendingIdsRef = useRef<Set<string>>(new Set());
  const suppressCloseRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const titleId = useId();
  const descriptionId = useId();

  const initialCountry = country?.trim().toUpperCase() ?? "";
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selectedCountry, setSelectedCountry] = useState(initialCountry);
  const [selectedIndustry, setSelectedIndustry] = useState<Industry | "">("");
  const [page, setPage] = useState(0);
  const [retry, setRetry] = useState(0);
  const [resultState, setResultState] = useState<{ key: string; data: ComplianceSearchResult } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [addedIds, setAddedIds] = useState<Set<string>>(new Set());
  const [addErrors, setAddErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim().slice(0, 200)), 220);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (!dialog) return;
    suppressCloseRef.current = false;
    if (!dialog.open) dialog.showModal();
    const focusFrame = window.requestAnimationFrame(() => searchRef.current?.focus());
    return () => {
      window.cancelAnimationFrame(focusFrame);
      suppressCloseRef.current = true;
      requestIdRef.current += 1;
      if (dialog.open) dialog.close();
    };
  }, []);

  const searchArgs = useMemo<ComplianceReferenceSearchParams>(() => ({
    q: debouncedQuery || undefined,
    country: selectedCountry || undefined,
    industry: selectedIndustry || undefined,
    page: page + 1,
    page_size: PAGE_SIZE,
  }), [debouncedQuery, page, selectedCountry, selectedIndustry]);
  const requestKey = useMemo(() => JSON.stringify(searchArgs), [searchArgs]);
  const currentResult = resultState?.key === requestKey ? resultState.data : null;
  const retainedResult = resultState?.data ?? null;
  const paginationResult = currentResult ?? retainedResult;
  const currentError = errorKey === requestKey ? error : null;
  const pageCount = Math.max(Math.ceil((paginationResult?.total ?? 0) / PAGE_SIZE), 1);
  const countries = useMemo(() => {
    if (!selectedCountry || countryOptions.some((option) => option.code === selectedCountry)) return countryOptions;
    return [{ code: selectedCountry, name: selectedCountry }, ...countryOptions];
  }, [selectedCountry]);

  useEffect(() => {
    let active = true;
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    setErrorKey(null);
    productApi.searchComplianceReferences(searchArgs).then((data) => {
      if (!active || requestIdRef.current !== requestId) return;
      setResultState({ key: requestKey, data });
    }).catch((reason: unknown) => {
      if (!active || requestIdRef.current !== requestId) return;
      setError(errorMessage(reason));
      setErrorKey(requestKey);
    }).finally(() => {
      if (active && requestIdRef.current === requestId) setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [requestKey, retry, searchArgs]);

  function closePicker() {
    requestIdRef.current += 1;
    if (dialogRef.current?.open) dialogRef.current.close();
  }

  function handleDialogClose() {
    if (suppressCloseRef.current || dialogRef.current?.open) return;
    requestIdRef.current += 1;
    const returnFocus = returnFocusRef.current;
    if (returnFocus && document.contains(returnFocus)) returnFocus.focus();
    onCloseRef.current();
  }

  function handleCancel() {
    requestIdRef.current += 1;
  }

  function changeQuery(value: string) {
    setQuery(value.slice(0, 200));
    setPage(0);
  }

  function changeCountry(value: string) {
    setSelectedCountry(value);
    setPage(0);
  }

  function changeIndustry(value: string) {
    setSelectedIndustry(value as Industry | "");
    setPage(0);
  }

  async function addReference(item: ComplianceLibraryItem) {
    if (item.in_workspace === true || addedIds.has(item.id) || pendingIdsRef.current.has(item.id)) return;
    pendingIdsRef.current.add(item.id);
    setPendingIds((current) => new Set(current).add(item.id));
    setAddErrors((current) => {
      const next = { ...current };
      delete next[item.id];
      return next;
    });
    try {
      const saved = await productApi.addComplianceReference(item.id);
      setAddedIds((current) => new Set(current).add(item.id));
      onAdded(saved.item);
    } catch (reason: unknown) {
      setAddErrors((current) => ({ ...current, [item.id]: errorMessage(reason).replace("公开参考", "参考资料") }));
    } finally {
      pendingIdsRef.current.delete(item.id);
      setPendingIds((current) => {
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={handleCancel}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closePicker(); } }}
      onClose={handleDialogClose}
      onMouseDown={(event) => { if (event.target === event.currentTarget) closePicker(); }}
    >
      <div className={styles.frame}>
        <header className={styles.header}>
          <div>
            <p className={styles.eyebrow}>公开参考资料</p>
            <h2 id={titleId}>添加合规资料</h2>
            <p id={descriptionId} className={styles.subtitle}>从资料库选择参考，保存到当前工作区。</p>
          </div>
          <button type="button" className={styles.closeButton} onClick={closePicker} aria-label="关闭添加合规资料">
            <Icon name="close" size={19} />
          </button>
        </header>

        <div className={styles.controls}>
          <label className={styles.search}>
            <span className="sr-only">搜索合规参考</span>
            <Icon name="search" size={17} />
            <input
              ref={searchRef}
              type="search"
              aria-label="搜索合规参考"
              maxLength={200}
              value={query}
              onChange={(event) => changeQuery(event.target.value)}
              placeholder="搜索标题、范围或来源"
            />
          </label>
          <label className={styles.selectField}>
            <span>国家/地区</span>
            <select aria-label="参考国家或地区" value={selectedCountry} onChange={(event) => changeCountry(event.target.value)}>
              <option value="">全部市场</option>
              {countries.map((option) => <option key={option.code} value={option.code}>{option.name} · {option.code}</option>)}
            </select>
          </label>
          <label className={styles.selectField}>
            <span>行业（可选）</span>
            <select aria-label="按行业筛选" value={selectedIndustry} onChange={(event) => changeIndustry(event.target.value)}>
              <option value="">全部行业</option>
              {Object.entries(industries).map(([id, item]) => <option key={id} value={id}>{item.label}</option>)}
            </select>
          </label>
        </div>

        <p className={styles.note}><Icon name="info" size={14} />保存参考资料不会自动将任何检查标记为已满足。</p>

        <div className={styles.resultsHeader}>
          <div>
            <h3>可添加的公开参考</h3>
            <span>{loading && currentResult ? "正在更新…" : paginationResult ? `${paginationResult.total} 条` : ""}</span>
          </div>
        </div>

        <div className={styles.results} aria-live="polite" aria-busy={loading}>
          {loading && !currentResult ? <p className={styles.loading} role="status">正在读取公开参考…</p> : currentError ? (
            <div className={styles.error} role="alert">
              <div><strong>公开参考暂时无法读取</strong><span>{currentError}</span></div>
              <Button type="button" tone="quiet" onClick={() => setRetry((value) => value + 1)}>重试</Button>
            </div>
          ) : currentResult?.items.length ? currentResult.items.map((item) => {
            const pending = pendingIds.has(item.id);
            const inWorkspace = item.in_workspace === true || addedIds.has(item.id);
            return (
              <article className={styles.result} key={item.id}>
                <div className={styles.resultHeading}>
                  <div className={styles.resultTitle}>
                    {item.country !== selectedCountry ? <div className={styles.meta}><span>{countryName(item.country)}</span></div> : null}
                    <h4>{item.title}</h4>
                  </div>
                  <button
                    type="button"
                    className={styles.addButton}
                    disabled={pending || inWorkspace}
                    onClick={() => void addReference(item)}
                  >
                    {pending ? "添加中…" : inWorkspace ? "已在工作区" : "添加到工作区"}
                  </button>
                </div>
                <ReferenceDetails item={item} />
                {addErrors[item.id] ? <p className={styles.addError} role="alert">{addErrors[item.id]}</p> : null}
              </article>
            );
          }) : currentResult ? <p className={styles.empty}>没有匹配的公开参考。</p> : null}
        </div>

        {(currentResult || loading || currentError) ? (
          <div className={styles.paginationFooter}>
            <CollectionPagination
              pageIndex={page}
              pageCount={pageCount}
              total={paginationResult?.total ?? null}
              itemCount={paginationResult?.items.length ?? 0}
              loading={loading}
              canPrevious={page > 0}
              canNext={page < pageCount - 1}
              error={null}
              onPrevious={() => setPage((value) => Math.max(value - 1, 0))}
              onNext={() => setPage((value) => Math.min(value + 1, pageCount - 1))}
              onRetry={() => setRetry((value) => value + 1)}
              label="公开参考分页"
            />
          </div>
        ) : null}

        <footer className={styles.footer}>
          <Button type="button" tone="quiet" onClick={closePicker}>取消</Button>
        </footer>
      </div>
    </dialog>
  );
}
