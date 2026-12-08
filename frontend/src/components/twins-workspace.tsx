"use client";

import Link from "./workspace-link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Dropdown } from "@/components/dropdown";
import { ApiError, apiReadKey, invalidateApiRead, peekApiRead, productApi } from "@/lib/product-api/client";
import type { CountedPage, DealListItem, DealListStage } from "@/lib/product-api/types";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import { EmptyState, ErrorState, Icon, LoadingBlock } from "@/components/ui";
import { regionLabel } from "@/lib/display-format";
import { exactUpdateLabel, relativeUpdateLabel } from "@/lib/relative-time";
import { DEAL_LIST_STAGES, getDealAttentionHref, getDealListStage } from "@/lib/deal-list-presentation";

import { CollectionPagination } from "@/components/collection-pagination";
import { PageEntrance } from "@/components/page-entrance";
import { CountrySelector } from "@/app/compliance/filter-selector";
import workspaceStyles from "@/app/compliance/workspace.module.css";
import libraryStyles from "@/app/compliance/library.module.css";
import styles from "./twins-workspace.module.css";

const PAGE_SIZE = 10;

type DealFilters = {
  q?: string;
  list_stage?: DealListStage;
  status?: "active";
  country?: string;
};

type DealPageRequest = {
  pageIndex: number;
  cursor?: string;
  filters: DealFilters;
  reset: boolean;
};

const stageOptions = [{ value: "", label: "全部阶段" }, ...DEAL_LIST_STAGES] as const;

function visibleCounterparty(deal: DealListItem) {
  const name = deal.counterparty_name?.trim();
  if (!name) return "交易对手待确认";
  return deal.title.toLocaleLowerCase().includes(name.toLocaleLowerCase()) ? null : name;
}

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function attentionTitle(context: DealListItem["attention_context"]) {
  switch (context) {
    case "requirements": return "产品要求待处理";
    case "risks": return "风险待处理";
    case "compliance": return "合规事项待处理";
    case "evidence": return "证据资料待复核";
    case "commercial": return "商务或交付事项待处理";
    default: return "待处理事项";
  }
}

function dealReadArgs(filters: DealFilters, cursor?: string) {
  const { country, ...rest } = filters;
  return { ...rest, destination_country: country, cursor, limit: PAGE_SIZE, include_list_state: "true" as const };
}

export function TwinsWorkspace() {
  const params = useSearchParams();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const rawCountry = params.get("country") ?? "";
  const country = /^[A-Za-z]{2}$/.test(rawCountry) ? rawCountry.toUpperCase() : undefined;
  const fromActiveCount = params.get("active") === "1";
  const initialRead = peekApiRead("listDeals", dealReadArgs({ country, status: fromActiveCount ? "active" : undefined }));
  const [items, setItems] = useState<DealListItem[]>(() => initialRead?.items ?? []);
  const [query, setQuery] = useState("");
  const [listStage, setListStage] = useState<DealListStage | "">("");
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
    list_stage: listStage || undefined,
    status: fromActiveCount && !listStage ? "active" : undefined,
    country,
  }), [country, fromActiveCount, listStage, query]);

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
      const result: CountedPage<DealListItem> = await productApi.listDeals(dealReadArgs(request.filters, request.cursor));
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
  }, [country, listStage, pageIndex, query]);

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

  return <PageEntrance ready={!loading}><div className={`${workspaceStyles.workspace} ${styles.page}`} data-collection-index>
    <header className={workspaceStyles.heading}>
      <div><h1>商机分身</h1><p>查看商机阶段与待处理事项。</p></div>
    </header>
    <section className={styles.indexPanel} aria-label="商机工作区">
      <div className={styles.filters}>
        <label className={`${libraryStyles.search} ${styles.search}`}><span className="sr-only">搜索机会</span><Icon name="search" size={16} /><input value={query} onChange={event => { resetPagination(); setQuery(event.target.value); }} placeholder="搜索买方、产品或机会" /></label>
        <CountrySelector label="按国家或地区筛选" value={country} onChange={changeCountry} showFlags={false} />
        <Dropdown label="按阶段筛选" value={listStage} onChange={value => { resetPagination(); setListStage(value as DealListStage | ""); }} options={stageOptions} />
      </div>
      <div ref={listRef} className={styles.listScroll} role="region" aria-label="商机列表" aria-busy={loading} tabIndex={0} data-twin-list-scroll>
        <div className={styles.tableHeader} aria-hidden="true"><span>商机</span><span>目的地</span><span>阶段</span><span>最近更新</span></div>
        <div className={styles.rows}>{loading ? <LoadingBlock lines={5} /> : error ? <ErrorState message={error} onRetry={retryLastRequest} /> : !items.length ? <EmptyState icon="grid" title="还没有匹配的机会" description="换一个搜索词或筛选条件。" /> : items.map(item => <DealCard key={item.id} deal={item} now={now} />)}</div>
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

function DealCard({ deal, now }: { deal: DealListItem; now: number }) {
  const activeJob = deal.active_jobs[0];
  const counterparty = visibleCounterparty(deal);
  const listStage = getDealListStage(deal);
  const stage = DEAL_LIST_STAGES.find(option => option.value === listStage)?.label ?? listStage;
  const destinationMarket = deal.destination_market?.trim() || null;
  const trailingModel = deal.title.match(/\s·\s([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*)$/);
  const model = trailingModel?.[1] ?? deal.title.match(/^([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*)\s·\s/)?.[1];
  const title = trailingModel ? deal.title.slice(0, trailingModel.index) : deal.title;
  const context = [model, counterparty ?? (model ? deal.counterparty_name : null)].filter(Boolean).join(" · ");
  return <div className={`signal-card ${styles.deal}`}>
    <div className={styles.dealPrimary}>
      <Link href={`/twins/${deal.id}`} prefetch={false} aria-label={[deal.title, counterparty ? `买方：${counterparty}` : null, `目的地：${destinationMarket ?? "未知"}`, `阶段：${stage}`, deal.needs_attention ? "需处理" : null].filter(Boolean).join(" · ")} className={styles.dealLink}>
        <h3 title={deal.title}>{title}</h3>
        {context ? <p className={styles.counterparty}>{context}</p> : null}
        {activeJob ? <div className={styles.primaryMeta}><span className={styles.job}><Icon name="clock" size={12} />{activeJob.status === "needs_review" ? "待复核" : "处理中"}</span></div> : null}
      </Link>
    </div>
    <div className={styles.market}><span className={styles.mobileLabel}>目的地</span><span className={styles.marketValue}>{destinationMarket ? regionLabel(destinationMarket) : "未知"}</span></div>
    <div className={styles.dealMeta}><span className={styles.mobileLabel}>阶段</span><span className={styles.stage} data-stage={listStage}>{stage}</span></div>
    <div className={styles.updated}><span className={styles.mobileLabel}>最近更新</span><time dateTime={deal.updated_at} title={exactUpdateLabel(deal.updated_at)}>{relativeUpdateLabel(deal.updated_at, now)}</time></div>
    {deal.needs_attention ? <div className={styles.attentionCell}><Link href={getDealAttentionHref(deal)} prefetch={false} className={styles.attention} aria-label={`查看待处理事项：${deal.title}`} title={attentionTitle(deal.attention_context)}><span className={styles.attentionDot} aria-hidden="true" /></Link></div> : null}
  </div>;
}
