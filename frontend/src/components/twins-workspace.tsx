"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ApiError, apiReadKey, invalidateApiRead, peekApiRead, productApi } from "@/lib/product-api/client";
import type { CountedPage, DealListItem, Lifecycle, Stage } from "@/lib/product-api/types";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import { EmptyState, ErrorState, Icon, LoadingBlock, recommendationLabel, stageLabel } from "@/components/ui";
import { getListNextStep } from "@/lib/deal-presentation";

import { CollectionPagination } from "@/components/collection-pagination";
import { PageEntrance } from "@/components/page-entrance";
import { CountrySelector } from "@/app/compliance/filter-selector";
import styles from "./twins-workspace.module.css";

const PAGE_SIZE = 10;

type DealFilters = {
  q?: string;
  commercial_stage?: Stage;
  status?: Lifecycle;
  country?: string;
};

type DealPageRequest = {
  pageIndex: number;
  cursor?: string;
  filters: DealFilters;
  reset: boolean;
};

const stageOptions: Array<{ value: Stage | ""; label: string }> = [
  { value: "", label: "全部阶段" },
  { value: "evaluating", label: "评估中" },
  { value: "preparing_quote", label: "准备报价" },
  { value: "negotiating", label: "谈判中" },
  { value: "won", label: "已赢单" },
  { value: "lost", label: "已失单" },
];

function relativeDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const days = Math.round((Date.now() - date.getTime()) / 86_400_000);
  if (days <= 0) return "今天更新";
  if (days === 1) return "昨天更新";
  if (days < 7) return `${days} 天前更新`;
  return new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" }).format(date);
}

function lifecycleLabel(value: Lifecycle) {
  return value === "active" ? "未归档" : "已归档";
}

function visibleCounterparty(deal: DealListItem) {
  const name = deal.counterparty_name?.trim();
  if (!name) return "交易对手待确认";
  return deal.title.toLocaleLowerCase().includes(name.toLocaleLowerCase()) ? null : name;
}

function recommendationDisplay(value: DealListItem["recommendation_state"]) {
  return recommendationLabel(value);
}

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function dealReadArgs(filters: DealFilters, cursor?: string) {
  return { ...filters, cursor, limit: PAGE_SIZE };
}

export function TwinsWorkspace() {
  const rawCountry = useSearchParams().get("country") ?? "";
  const country = /^[A-Za-z]{2}$/.test(rawCountry) ? rawCountry.toUpperCase() : undefined;
  const initialRead = peekApiRead("listDeals", { status: "active", country, cursor: undefined, limit: PAGE_SIZE });
  const [items, setItems] = useState<DealListItem[]>(() => initialRead?.items ?? []);
  const [query, setQuery] = useState("");
  const [stage, setStage] = useState<Stage | "">("");
  const [status, setStatus] = useState<Lifecycle | "">("active");
  const [pageIndex, setPageIndex] = useState(0);
  const [pageCursors, setPageCursors] = useState<Array<string | undefined>>([undefined]);
  const [nextCursor, setNextCursor] = useState<string | null>(() => initialRead?.next_cursor ?? null);
  const [total, setTotal] = useState<number | null>(() => initialRead?.total ?? null);
  const [loading, setLoading] = useState(() => initialRead === undefined);
  const [error, setError] = useState<string | null>(null);
  const [navigationError, setNavigationError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const requestIdRef = useRef(0);
  const lastRequestRef = useRef<DealPageRequest | null>(null);

  const currentFilters = useMemo<DealFilters>(() => ({
    q: query.trim() || undefined,
    commercial_stage: stage || undefined,
    status: status || undefined,
    country,
  }), [country, query, stage, status]);

  const currentReadArgs = useMemo(() => dealReadArgs(currentFilters, pageCursors[pageIndex]), [currentFilters, pageCursors, pageIndex]);
  const readVersion = useApiReadVersion("listDeals", [currentReadArgs]);
  const currentReadKey = apiReadKey("listDeals", [currentReadArgs]);
  const currentRequest = useMemo<DealPageRequest>(() => ({
    pageIndex,
    cursor: pageCursors[pageIndex],
    filters: currentFilters,
    reset: false,
  }), [currentFilters, pageCursors, pageIndex]);

  const loadPage = useCallback(async (request: DealPageRequest) => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    lastRequestRef.current = request;
    setError(null);
    setNavigationError(null);
    const readArgs = dealReadArgs(request.filters, request.cursor);
    const cached = peekApiRead("listDeals", readArgs);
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
      const result: CountedPage<DealListItem> = await productApi.listDeals({ ...request.filters, cursor: request.cursor, limit: PAGE_SIZE });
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
      const message = apiMessage(reason, "机会列表暂时无法读取，请重试。");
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
      void loadPage({
        pageIndex: 0,
        cursor: undefined,
        filters: currentFilters,
        reset: true,
      });
    }, 140);
    return () => {
      cancelled = true;
      requestIdRef.current += 1;
      window.clearTimeout(timer);
    };
  }, [currentFilters, loadPage]);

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
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [country, pageIndex, query, stage, status]);

  function changeCountry(value: string) {
    if (value === (country ?? "")) return;
    resetPagination();
    const url = new URL(window.location.href);
    if (value) url.searchParams.set("country", value);
    else url.searchParams.delete("country");
    window.history.replaceState(null, "", url);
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
      invalidateApiRead("listDeals", dealReadArgs(request.filters, request.cursor));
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
    void loadPage({ pageIndex: targetPage, cursor, filters: currentFilters, reset: false });
  }

  const pageCount = total === null ? 1 : Math.max(1, Math.ceil(total / PAGE_SIZE));
  const canPrevious = pageIndex > 0;
  const canNext = pageIndex < pageCount - 1 && Boolean(nextCursor);

  return <PageEntrance ready={!loading}><div className={styles.page} data-collection-index>
    <section className={`signal-page-heading ${styles.toolbar}`} aria-label="商机工作区">
      <div><h1>商机分身</h1><p>为每一个商机，构建专属的 Deal Twin</p></div>
    </section>
    <section className={`signal-panel ${styles.indexPanel}`}>
      <div className={styles.filters}>
        <label className={styles.search}><span className="sr-only">搜索机会</span><Icon name="search" size={18} /><input value={query} onChange={event => { resetPagination(); setQuery(event.target.value); }} placeholder="搜索买方、产品或机会" /></label>
        <CountrySelector label="按国家或地区筛选" value={country} onChange={changeCountry} />
        <select value={stage} onChange={event => { resetPagination(); setStage(event.target.value as Stage | ""); }} aria-label="按商业阶段筛选">{stageOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
        <select value={status} onChange={event => { resetPagination(); setStatus(event.target.value as Lifecycle); }} aria-label="按状态筛选"><option value="active">未归档</option><option value="archived">已归档</option></select>
      </div>
      <div ref={listRef} className={styles.listScroll} role="region" aria-label="商机列表" aria-busy={loading} tabIndex={0} data-twin-list-scroll>
        <div className={styles.tableHeader} aria-hidden="true"><span>商机</span><span>评估建议</span><span>商业阶段</span><span>下一步</span><span>最近更新</span><span /></div>
        <div className={styles.rows}>{loading ? <LoadingBlock lines={5} /> : error ? <ErrorState message={error} onRetry={retryLastRequest} /> : !items.length ? <EmptyState icon="grid" title="还没有匹配的机会" description="换一个搜索词或筛选条件。" /> : items.map(item => <DealCard key={item.id} deal={item} />)}</div>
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
          label="商机列表分页"
        />
      </div> : null}
    </section>
  </div></PageEntrance>;
}

function DealCard({ deal }: { deal: DealListItem }) {
  const activeJob = deal.active_jobs[0];
  const counterparty = visibleCounterparty(deal);
  const nextStep = getListNextStep(deal);
  const stage = deal.delivery_completed ? "已交付" : stageLabel(deal.commercial_stage);
  const recommendation = deal.delivery_completed ? "已签收" : recommendationDisplay(deal.recommendation_state);
  const trailingModel = deal.title.match(/\s·\s([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*)$/);
  const model = trailingModel?.[1] ?? deal.title.match(/^([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*)\s·\s/)?.[1];
  const title = trailingModel ? deal.title.slice(0, trailingModel.index) : deal.title;
  const context = [model, counterparty ?? (model ? deal.counterparty_name : null)].filter(Boolean).join(" · ");
  return <Link href={`/twins/${deal.id}`} aria-label={[deal.title, counterparty ? `买方：${counterparty}` : null, lifecycleLabel(deal.status), `评估建议：${recommendation}`, `商业阶段：${stage}`, `下一步：${nextStep}`, `最近更新：${relativeDate(deal.updated_at)}`].filter(Boolean).join(" · ")} className={`signal-card ${styles.deal}`}>
    <div className={styles.dealPrimary}>
      <h3 title={deal.title}>{title}</h3>
      {context ? <p className={styles.counterparty}>{context}</p> : null}
      {activeJob ? <div className={styles.primaryMeta}><span className={styles.job}><Icon name="clock" size={12} />{activeJob.status === "needs_review" ? "待复核" : "处理中"}</span></div> : null}
    </div>
    <div className={styles.dealMeta}><span className={styles.mobileLabel}>评估建议</span><span className={styles.recommendation} data-state={deal.recommendation_state}>{!deal.delivery_completed && deal.recommendation_state === "investigate" ? <span className={styles.recommendationDot} aria-hidden="true" /> : null}{recommendation}</span></div>
    <div className={styles.dealMeta}><span className={styles.mobileLabel}>商业阶段</span><span className={styles.stage}>{stage}</span></div>
    <div className={styles.next}><span className={styles.mobileLabel}>下一步</span><span className={styles.nextText}>{nextStep}</span></div>
    <div className={styles.date}><span className={styles.mobileLabel}>最近更新</span>{relativeDate(deal.updated_at)}</div>
    <span className={styles.arrow} aria-hidden="true"><Icon name="arrow" size={18} /></span>
  </Link>;
}
