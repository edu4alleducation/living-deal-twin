"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { PageEntrance } from "@/components/page-entrance";
import { WorkspaceShell } from "@/components/app-shell";
import { EmptyState, ErrorState, Icon, LoadingBlock } from "@/components/ui";
import { ApiError, apiReadKey, invalidateApiRead, peekApiRead, productApi } from "@/lib/product-api/client";
import type { CompanySummary, CountedPage } from "@/lib/product-api/types";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import { regionLabel, shortRecordId } from "@/lib/display-format";

import { CollectionPagination } from "@/components/collection-pagination";
import styles from "./companies-workspace.module.css";

const PAGE_SIZE = 10;

type CompanyPageRequest = {
  pageIndex: number;
  cursor?: string;
  query?: string;
  reset: boolean;
};

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function companyReadArgs(query: string | undefined, cursor?: string) {
  return { q: query, cursor, limit: PAGE_SIZE };
}

export function CompaniesWorkspace() {
  return (
    <WorkspaceShell active="/companies">
      <CompaniesContent />
    </WorkspaceShell>
  );
}

function CompaniesContent() {
  const initialRead = peekApiRead("listCompanies", { q: undefined, cursor: undefined, limit: PAGE_SIZE });
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<CompanySummary[]>(() => initialRead?.items ?? []);
  const [pageIndex, setPageIndex] = useState(0);
  const [pageCursors, setPageCursors] = useState<Array<string | undefined>>([undefined]);
  const [nextCursor, setNextCursor] = useState<string | null>(() => initialRead?.next_cursor ?? null);
  const [total, setTotal] = useState<number | null>(() => initialRead?.total ?? null);
  const [loading, setLoading] = useState(() => initialRead === undefined);
  const [error, setError] = useState<string | null>(null);
  const [navigationError, setNavigationError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const requestIdRef = useRef(0);
  const lastRequestRef = useRef<CompanyPageRequest | null>(null);

  const currentReadArgs = useMemo(() => companyReadArgs(query.trim() || undefined, pageCursors[pageIndex]), [pageCursors, pageIndex, query]);
  const readVersion = useApiReadVersion("listCompanies", [currentReadArgs]);
  const currentReadKey = apiReadKey("listCompanies", [currentReadArgs]);
  const currentRequest = useMemo<CompanyPageRequest>(() => ({
    pageIndex,
    cursor: pageCursors[pageIndex],
    query: query.trim() || undefined,
    reset: false,
  }), [pageCursors, pageIndex, query]);

  const loadPage = useCallback(async (request: CompanyPageRequest) => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    lastRequestRef.current = request;
    setError(null);
    setNavigationError(null);
    const readArgs = companyReadArgs(request.query, request.cursor);
    const cached = peekApiRead("listCompanies", readArgs);
    if (cached) {
      setItems(cached.items);
      setNextCursor(cached.next_cursor);
      setTotal(cached.total);
      setPageIndex(request.pageIndex);
      setPageCursors((current) => {
        const next = request.reset ? [undefined] : [...current];
        next[request.pageIndex] = request.cursor;
        next[request.pageIndex + 1] = cached.next_cursor ?? undefined;
        return next;
      });
      setLoading(false);
    } else {
      setLoading(true);
    }
    if (request.reset) {
      if (!cached) {
        setItems([]);
        setPageIndex(0);
        setPageCursors([undefined]);
        setNextCursor(null);
        setTotal(null);
      }
    }
    try {
      const result: CountedPage<CompanySummary> = await productApi.listCompanies({ q: request.query, cursor: request.cursor, limit: PAGE_SIZE });
      if (requestId !== requestIdRef.current) return;
      setItems(result.items);
      setNextCursor(result.next_cursor);
      setTotal(result.total);
      setPageIndex(request.pageIndex);
      setPageCursors((current) => {
        const next = request.reset ? [undefined] : [...current];
        next[request.pageIndex] = request.cursor;
        next[request.pageIndex + 1] = result.next_cursor ?? undefined;
        return next;
      });
      setLoading(false);
    } catch (reason: unknown) {
      if (requestId !== requestIdRef.current) return;
      setLoading(false);
      const message = apiMessage(reason, "公司列表暂时无法读取，请重试。");
      if (request.reset) setError(message);
      else setNavigationError(message);
    }
  }, []);

  useEffect(() => {
    const effectId = requestIdRef.current + 1;
    requestIdRef.current = effectId;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled || effectId !== requestIdRef.current) return;
      void loadPage({ pageIndex: 0, cursor: undefined, query: query.trim() || undefined, reset: true });
    }, 160);
    return () => {
      cancelled = true;
      requestIdRef.current += 1;
      window.clearTimeout(timer);
    };
  }, [loadPage, query]);

  const didMountVersionRef = useRef(false);
  const previousReadRef = useRef({ key: currentReadKey, version: readVersion });
  useEffect(() => {
    const previous = previousReadRef.current;
    previousReadRef.current = { key: currentReadKey, version: readVersion };
    if (!didMountVersionRef.current) {
      didMountVersionRef.current = true;
      return;
    }
    if (previous.key !== currentReadKey || previous.version === readVersion) return;
    void loadPage(currentRequest);
  }, [currentReadKey, currentRequest, loadPage, readVersion]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
  }, [pageIndex, query]);

  function resetPagination() {
    requestIdRef.current += 1;
    lastRequestRef.current = null;
    setItems([]);
    setPageIndex(0);
    setPageCursors([undefined]);
    setNextCursor(null);
    setTotal(null);
    setError(null);
    setNavigationError(null);
    setLoading(true);
  }

  function retryLastRequest() {
    const request = lastRequestRef.current;
    if (request) {
      invalidateApiRead("listCompanies", companyReadArgs(request.query, request.cursor));
      void loadPage(request);
    }
  }

  function navigate(delta: -1 | 1) {
    if (loading) return;
    const pageCount = total === null ? 1 : Math.max(1, Math.ceil(total / PAGE_SIZE));
    const targetPage = pageIndex + delta;
    if (targetPage < 0 || targetPage >= pageCount) return;
    const cursor = pageCursors[targetPage] ?? (delta === 1 ? nextCursor ?? undefined : undefined);
    if (targetPage > 0 && !cursor) return;
    void loadPage({ pageIndex: targetPage, cursor, query: query.trim() || undefined, reset: false });
  }

  const pageCount = total === null ? 1 : Math.max(1, Math.ceil(total / PAGE_SIZE));
  const canPrevious = pageIndex > 0;
  const canNext = pageIndex < pageCount - 1 && Boolean(nextCursor);

  return (
    <PageEntrance ready={!loading}><div className={styles.page} data-company-index data-collection-index>
      <header className={`signal-page-heading ${styles.header}`}>
        <div className={styles.identity}>
          <h1>公司</h1>
          <p>管理潜在或合作中的公司，洞察需求与商机进展。</p>
        </div>
        <div className={styles.searchRow}>
          <label className={styles.searchControl}>
            <span className="sr-only">搜索公司</span>
            <span className={styles.searchIcon} aria-hidden="true">
              <Icon name="search" size={17} />
            </span>
            <input
              value={query}
              onChange={(event) => { resetPagination(); setQuery(event.target.value); }}
              className={styles.searchInput}
              placeholder="搜索公司名称"
            />
          </label>
        </div>
      </header>

      <section className={`signal-panel ${styles.panel}`}>
        <div
          ref={listRef}
          className={styles.content}
          data-company-list-scroll
          role="region"
          aria-label="公司列表"
          tabIndex={0}
        >
          {loading ? (
            <div className={styles.loadingState}>
              <LoadingBlock lines={5} />
            </div>
          ) : error ? (
            <ErrorState message={error} onRetry={retryLastRequest} />
          ) : items.length === 0 ? (
            <EmptyState
              icon="building"
              title="没有匹配的公司"
              description="试试其他名称，或先在业务服务中保存公司资料。"
            />
          ) : (
            <div className={styles.grid}>
              {items.map((company) => <CompanyCard key={company.id} company={company} />)}
            </div>
          )}
        </div>
        {total !== null || (loading && !error) ? <div className={styles.paginationFooter}>
          <CollectionPagination
            pageIndex={pageIndex}
            pageCount={pageCount}
            total={total}
            itemCount={items.length}
            loading={loading}
            canPrevious={canPrevious}
            canNext={canNext}
            error={navigationError}
            onRetry={retryLastRequest}
            onPrevious={() => navigate(-1)}
            onNext={() => navigate(1)}
            label="公司列表分页"
          />
        </div> : null}
      </section>
    </div></PageEntrance>
  );
}

function CompanyCard({ company }: { company: CompanySummary }) {
  const description = company.description?.split(/。|\n/)[0]?.trim() || null;
  const rawRegion = company.jurisdiction?.trim();
  const displayRegion = rawRegion && regionLabel(rawRegion) !== rawRegion ? regionLabel(rawRegion) : null;
  return (
    <Link href={`/companies/${company.id}`} className={`signal-card ${styles.card}`}>
      <span className={`signal-icon ${styles.companyIcon}`} aria-hidden="true">
        <Icon name="building" size={34} stroke={1.35} />
      </span>
      <span className={styles.identityDivider} aria-hidden="true" />
      <div className={styles.companyHeading}>
        <h2 title={company.legal_name}>{company.legal_name}</h2>
        {displayRegion ? <span className={styles.countryBadge}>{displayRegion}</span> : null}
      </div>
      <span className={styles.descriptionDivider} aria-hidden="true" />
      {description ? <p className={styles.description} title={company.description ?? undefined}>{description}</p> : <span className={styles.descriptionEmpty} title={`记录 ID：${company.id}`}>记录编号 {shortRecordId(company.id)}</span>}
      <span className={styles.cardArrow} aria-hidden="true">
        <Icon name="chevron" size={18} />
      </span>
    </Link>
  );
}
