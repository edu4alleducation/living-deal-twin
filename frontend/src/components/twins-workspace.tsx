"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { ApiError, productApi } from "@/lib/product-api/client";
import type { CountedPage, DealListItem, Lifecycle, Stage } from "@/lib/product-api/types";
import { EmptyState, ErrorState, Icon, LoadingBlock, recommendationLabel, stageLabel } from "@/components/ui";
import { shortRecordId } from "@/lib/display-format";

import { CollectionPagination } from "@/components/collection-pagination";
import { PageEntrance } from "@/components/page-entrance";
import styles from "./twins-workspace.module.css";

const PAGE_SIZE = 10;

type DealFilters = {
  q?: string;
  commercial_stage?: Stage;
  status?: Lifecycle;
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

export function TwinsWorkspace() {
  const [items, setItems] = useState<DealListItem[]>([]);
  const [query, setQuery] = useState("");
  const [stage, setStage] = useState<Stage | "">("");
  const [status, setStatus] = useState<Lifecycle | "">("active");
  const [pageIndex, setPageIndex] = useState(0);
  const [pageCursors, setPageCursors] = useState<Array<string | undefined>>([undefined]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [navigationError, setNavigationError] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const lastRequestRef = useRef<DealPageRequest | null>(null);

  function currentFilters(): DealFilters {
    return {
      q: query.trim() || undefined,
      commercial_stage: stage || undefined,
      status: status || undefined,
    };
  }

  async function loadPage(request: DealPageRequest) {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    lastRequestRef.current = request;
    setLoading(true);
    setError(null);
    setNavigationError(null);
    if (request.reset) {
      setItems([]);
      setPageIndex(0);
      setPageCursors([undefined]);
      setNextCursor(null);
      setTotal(null);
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
  }

  useEffect(() => {
    const effectId = requestIdRef.current + 1;
    requestIdRef.current = effectId;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled || effectId !== requestIdRef.current) return;
      void loadPage({
        pageIndex: 0,
        cursor: undefined,
        filters: {
          q: query.trim() || undefined,
          commercial_stage: stage || undefined,
          status: status || undefined,
        },
        reset: true,
      });
    }, 140);
    return () => {
      cancelled = true;
      requestIdRef.current += 1;
      window.clearTimeout(timer);
    };
  }, [query, stage, status]);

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
    if (request) void loadPage(request);
  }

  function navigate(delta: -1 | 1) {
    if (loading) return;
    const pageCount = total === null ? 1 : Math.max(1, Math.ceil(total / PAGE_SIZE));
    const targetPage = pageIndex + delta;
    if (targetPage < 0 || targetPage >= pageCount) return;
    const cursor = pageCursors[targetPage] ?? (delta === 1 ? nextCursor ?? undefined : undefined);
    if (targetPage > 0 && !cursor) return;
    void loadPage({ pageIndex: targetPage, cursor, filters: currentFilters(), reset: false });
  }

  const pageCount = total === null ? 1 : Math.max(1, Math.ceil(total / PAGE_SIZE));
  const canPrevious = pageIndex > 0;
  const canNext = pageIndex < pageCount - 1 && Boolean(nextCursor);

  return <PageEntrance ready={!loading}><div className={styles.page}>
    <section className="signal-page-heading" aria-label="商机工作区">
      <h1>商机分身</h1><p>为每一个商机，构建专属的 Deal Twin</p>
    </section>
    <section className={`signal-panel ${styles.indexPanel}`}>
      <div className={styles.toolbar}>
        <div className={styles.listIdentity}><h2>我的商机分身</h2></div>
        <div className={styles.filters}>
          <label className={styles.search}><span className="sr-only">搜索机会</span><Icon name="search" size={18} /><input value={query} onChange={event => { resetPagination(); setQuery(event.target.value); }} placeholder="搜索买方、产品或机会" /></label>
          <select value={stage} onChange={event => { resetPagination(); setStage(event.target.value as Stage | ""); }} aria-label="按商业阶段筛选">{stageOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
          <select value={status} onChange={event => { resetPagination(); setStatus(event.target.value as Lifecycle); }} aria-label="按状态筛选"><option value="active">未归档</option><option value="archived">已归档</option></select>
        </div>
      </div>
      <div className={styles.tableHeader} aria-hidden="true"><span>商机</span><span>评估建议</span><span>商业阶段</span><span>下一步</span><span>最近更新</span><span /></div>
      <div className={styles.rows}>{loading ? <LoadingBlock lines={5} /> : error ? <ErrorState message={error} onRetry={retryLastRequest} /> : !items.length ? <EmptyState icon="grid" title="还没有匹配的机会" description="换一个搜索词或筛选条件。" /> : items.map(item => <DealCard key={item.id} deal={item} />)}</div>
      {total !== null || (loading && !error) ? <CollectionPagination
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
      /> : null}
    </section>
  </div></PageEntrance>;
}

function DealCard({ deal }: { deal: DealListItem }) {
  const activeJob = deal.active_jobs[0];
  const counterparty = visibleCounterparty(deal);
  return <Link href={`/twins/${deal.id}`} aria-label={[deal.title, counterparty ? `买方：${counterparty}` : null, lifecycleLabel(deal.status), `评估建议：${recommendationLabel(deal.recommendation_state)}`, `商业阶段：${stageLabel(deal.commercial_stage)}`, `下一步：${deal.next_action?.title ?? "暂无开放行动"}`, `最近更新：${relativeDate(deal.updated_at)}`].filter(Boolean).join(" · ")} className={`signal-card ${styles.deal}`}>
    <div className={styles.dealPrimary}>
      <h3 title={deal.title}>{deal.title}</h3>
      {counterparty ? <p className={styles.counterparty}>{counterparty}</p> : null}
      <div className={styles.primaryMeta}>
        <span className={styles.status} data-state={deal.status}><i aria-hidden="true" />{lifecycleLabel(deal.status)}</span>
        {activeJob ? <span className={styles.job}><Icon name="clock" size={12} />{activeJob.status === "needs_review" ? "待复核" : "处理中"}</span> : null}
        <span className={styles.recordId} title={`记录 ID：${deal.id}`}>ID {shortRecordId(deal.id)}</span>
      </div>
    </div>
    <div className={styles.dealMeta}><span className={styles.mobileLabel}>评估建议</span><span className={styles.recommendation} data-state={deal.recommendation_state}>{recommendationDisplay(deal.recommendation_state)}</span></div>
    <div className={styles.dealMeta}><span className={styles.mobileLabel}>商业阶段</span><span className={styles.stage}>{stageLabel(deal.commercial_stage)}</span></div>
    <div className={styles.next}><span className={styles.mobileLabel}>下一步</span><span className={styles.nextText}>{deal.next_action ? deal.next_action.title : "暂无开放行动"}</span></div>
    <div className={styles.date}><span className={styles.mobileLabel}>最近更新</span>{relativeDate(deal.updated_at)}</div>
    <span className={styles.arrow} aria-hidden="true"><Icon name="arrow" size={18} /></span>
  </Link>;
}
