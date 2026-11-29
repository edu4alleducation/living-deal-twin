"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { CompanyProfileContent } from "@/components/company-profile-workspace";
import { Dropdown } from "@/components/dropdown";
import { PageEntrance } from "@/components/page-entrance";
import { RecordIntakeButton } from "@/components/workspace-record-intake";
import { useSession, WorkspaceShell } from "@/components/app-shell";
import { EmptyState, ErrorState, Icon, LoadingBlock } from "@/components/ui";
import { ApiError, apiReadKey, invalidateApiRead, peekApiRead, productApi } from "@/lib/product-api/client";
import type { CompanyListItem } from "@/lib/product-api/types";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import { regionFlag, regionLabel, shortRecordId } from "@/lib/display-format";

import { CollectionPagination } from "@/components/collection-pagination";
import workspaceStyles from "@/app/compliance/workspace.module.css";
import styles from "./companies-workspace.module.css";

const PAGE_SIZE = 10;

type CompanyPageRequest = {
  pageIndex: number;
  cursor?: string;
  query?: string;
  country?: string;
  reset: boolean;
};

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function companyReadArgs(query?: string, cursor?: string, country?: string) {
  return { q: query, cursor, limit: PAGE_SIZE, country, includeCountries: !cursor };
}

export function CompaniesWorkspace() {
  return (
    <WorkspaceShell active="/companies">
      <CompaniesContent />
    </WorkspaceShell>
  );
}

function CompaniesContent() {
  const router = useRouter();
  const { session, source } = useSession();
  const canEdit = source === "backend" && (session?.role === "owner" || session?.role === "editor");
  const initialRead = peekApiRead("listCompanies", companyReadArgs());
  const [query, setQuery] = useState("");
  const [country, setCountry] = useState("");
  const [countries, setCountries] = useState<string[]>(() => initialRead?.countries ?? []);
  const [items, setItems] = useState<CompanyListItem[]>(() => initialRead?.items ?? []);
  const [pageIndex, setPageIndex] = useState(0);
  const [pageCursors, setPageCursors] = useState<Array<string | undefined>>([undefined]);
  const [nextCursor, setNextCursor] = useState<string | null>(() => initialRead?.next_cursor ?? null);
  const [total, setTotal] = useState<number | null>(() => initialRead?.total ?? null);
  const [loading, setLoading] = useState(() => initialRead === undefined);
  const [error, setError] = useState<string | null>(null);
  const [navigationError, setNavigationError] = useState<string | null>(null);
  const [selectedCompany, setSelectedCompany] = useState<CompanyListItem | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLDialogElement>(null);
  const returnFocusRef = useRef<HTMLButtonElement | null>(null);
  const requestIdRef = useRef(0);
  const lastRequestRef = useRef<CompanyPageRequest | null>(null);

  const currentReadArgs = useMemo(() => companyReadArgs(query.trim() || undefined, pageCursors[pageIndex], country || undefined), [country, pageCursors, pageIndex, query]);
  const readVersion = useApiReadVersion("listCompanies", [currentReadArgs]);
  const currentReadKey = apiReadKey("listCompanies", [currentReadArgs]);
  const currentRequest = useMemo<CompanyPageRequest>(() => ({
    pageIndex,
    cursor: pageCursors[pageIndex],
    query: query.trim() || undefined,
    country: country || undefined,
    reset: false,
  }), [country, pageCursors, pageIndex, query]);

  const loadPage = useCallback(async (request: CompanyPageRequest) => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    lastRequestRef.current = request;
    setError(null);
    setNavigationError(null);
    const readArgs = companyReadArgs(request.query, request.cursor, request.country);
    const cached = peekApiRead("listCompanies", readArgs);
    if (cached) {
      setItems(cached.items);
      if (cached.countries) setCountries(cached.countries);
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
      const result = await productApi.listCompanies(readArgs);
      if (requestId !== requestIdRef.current) return;
      setItems(result.items);
      if (result.countries) setCountries(result.countries);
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
      void loadPage({ pageIndex: 0, query: query.trim() || undefined, country: country || undefined, reset: true });
    }, 160);
    return () => {
      cancelled = true;
      requestIdRef.current += 1;
      window.clearTimeout(timer);
    };
  }, [country, loadPage, query]);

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
  }, [country, pageIndex, query]);

  useEffect(() => {
    const drawer = drawerRef.current;
    if (selectedCompany && drawer && !drawer.open) drawer.showModal();
  }, [selectedCompany]);

  function openCompany(company: CompanyListItem, trigger: HTMLButtonElement) {
    returnFocusRef.current = trigger;
    setSelectedCompany(company);
  }

  function finishClosingCompany() {
    setSelectedCompany(null);
    const trigger = returnFocusRef.current;
    const target = trigger?.isConnected ? trigger : listRef.current;
    target?.focus({ preventScroll: true });
    returnFocusRef.current = null;
  }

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
      invalidateApiRead("listCompanies", companyReadArgs(request.query, request.cursor, request.country));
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
    void loadPage({ pageIndex: targetPage, cursor, query: query.trim() || undefined, country: country || undefined, reset: false });
  }

  const pageCount = total === null ? 1 : Math.max(1, Math.ceil(total / PAGE_SIZE));
  const canPrevious = pageIndex > 0;
  const canNext = pageIndex < pageCount - 1 && Boolean(nextCursor);
  const countryOptions = useMemo(() => countries
    .map(code => ({ code, name: regionLabel(code) ?? code }))
    .sort((a, b) => a.name.localeCompare(b.name, "zh-CN")), [countries]);
  const companyNameCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const company of items) {
      const key = company.legal_name.trim().toLocaleLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [items]);

  return (
    <PageEntrance ready={!loading}><div className={styles.page} data-company-index data-collection-index>
      <header className={`${workspaceStyles.workspace} ${workspaceStyles.heading} ${styles.header}`}>
        <div className={styles.identity}>
          <h1>业务伙伴</h1>
          <p>查找合作公司及其关联商机。</p>
        </div>
        {canEdit ? <RecordIntakeButton kind="company" label="添加伙伴" primary
          onSaved={(record) => router.push(`/companies/${encodeURIComponent(record.id)}`)} /> : null}
      </header>

      <section className={styles.panel}>
        <div className={styles.filters}>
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
          <Dropdown className={styles.countryControl} label="国家/地区" value={country}
            onChange={value => { resetPagination(); setCountry(value); }}
            options={[
              { value: "", label: "全部国家/地区" },
              ...countryOptions.map(({ code, name }) => ({ value: code, label: name, flag: regionFlag(code) })),
            ]} />
        </div>
        <div
          ref={listRef}
          className={styles.content}
          data-company-list-scroll
          role="region"
          aria-label="公司列表"
          aria-busy={loading}
          tabIndex={0}
        >
          <div className={styles.tableHeader} aria-hidden="true">
            <span>伙伴名称</span>
            <span>国家/地区</span>
            <span className={styles.dealColumn}>关联商机</span>
            <span />
          </div>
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
              description={query || country ? "试试其他名称或国家/地区。" : canEdit ? "点击「添加伙伴」登记合作公司。" : "工作区暂无合作公司。"}
            />
          ) : (
            <div className={styles.grid}>
              {items.map((company) => {
                const duplicate = (companyNameCounts.get(company.legal_name.trim().toLocaleLowerCase()) ?? 0) > 1;
                return <CompanyCard key={company.id} company={company} duplicate={duplicate}
                  onOpen={trigger => openCompany(company, trigger)} />;
              })}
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
      {selectedCompany ? <dialog ref={drawerRef} className={styles.drawer} aria-label={selectedCompany.legal_name}
        onClose={event => {
          if (event.target === event.currentTarget) finishClosingCompany();
        }}
        onClick={event => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}>
        <header className={styles.drawerHeader}>
          <span>伙伴详情</span>
          <button type="button" className={styles.drawerClose} aria-label="关闭伙伴详情"
            onClick={() => drawerRef.current?.close()}><Icon name="close" size={19} /></button>
        </header>
        <div className={styles.drawerBody}>
          <CompanyProfileContent key={selectedCompany.id} companyId={selectedCompany.id} compact />
        </div>
      </dialog> : null}
    </div></PageEntrance>
  );
}

function CompanyCard({ company, duplicate, onOpen }: {
  company: CompanyListItem;
  duplicate: boolean;
  onOpen: (trigger: HTMLButtonElement) => void;
}) {
  const id = useId();
  const flag = regionFlag(company.jurisdiction);
  return <div className={styles.card}>
    <div className={styles.companyHeading}>
      <h2 id={`${id}-name`} title={company.legal_name}>{company.legal_name}</h2>
      {duplicate ? <span id={`${id}-record`} className={styles.recordId} title={`记录 ID：${company.id}`}>{shortRecordId(company.id)}</span> : null}
    </div>
    <span id={`${id}-country`} className={styles.countryBadge}>
      {flag ? <span className={styles.flag} aria-hidden="true">{flag}</span> : null}
      <span>{regionLabel(company.jurisdiction)}</span>
    </span>
    <span className={styles.dealColumn}>
      <span id={`${id}-count`} className={styles.dealCount}><span className="sr-only">关联商机 </span>{company.linked_deal_count ?? "—"}</span>
    </span>
    <span className={styles.cardArrow} aria-hidden="true"><Icon name="chevron" size={18} /></span>
    <button type="button" className={styles.rowTrigger} aria-haspopup="dialog"
      aria-labelledby={duplicate ? `${id}-name ${id}-record` : `${id}-name`}
      aria-describedby={`${id}-country ${id}-count`} onClick={event => onOpen(event.currentTarget)} />
  </div>;
}
