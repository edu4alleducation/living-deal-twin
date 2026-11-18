"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { ApiError, productApi } from "@/lib/product-api/client";
import type { DealListItem, Lifecycle, Stage } from "@/lib/product-api/types";
import { EmptyState, ErrorState, Icon, LoadingBlock, recommendationLabel, stageLabel } from "@/components/ui";

import { PageEntrance } from "@/components/page-entrance";
import styles from "./twins-workspace.module.css";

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

export function TwinsWorkspace() {
  const [items, setItems] = useState<DealListItem[]>([]);
  const [query, setQuery] = useState("");
  const [stage, setStage] = useState<Stage | "">("");
  const [status, setStatus] = useState<Lifecycle | "">("active");
  const [reloadToken, setReloadToken] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(null);
      void productApi.listDeals({ q: query.trim() || undefined, commercial_stage: stage || undefined, status: status || undefined }).then((result) => {
        if (!cancelled) { setItems(result.items); setLoading(false); }
      }).catch((reason: unknown) => {
        if (!cancelled) { setError(reason instanceof ApiError ? reason.message : "机会列表暂时无法读取，请重试。"); setLoading(false); }
      });
    }, 140);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [query, stage, status, reloadToken]);

  return <PageEntrance ready={!loading}><div className={styles.page}>
    <section className="signal-page-heading" aria-label="商机工作区">
      <h1>商机分身</h1><p>为每一个商机，构建专属的 Deal Twin</p>
    </section>
    <section className={`signal-panel ${styles.indexPanel}`}>
      <div className={styles.toolbar}>
        <div className={styles.listIdentity}><Icon name="layers" size={27} /><h2>我的商机分身</h2>{!loading && !error ? <span className={styles.count}>{items.length}</span> : null}</div>
        <div className={styles.filters}>
          <label className={styles.search}><span className="sr-only">搜索机会</span><Icon name="search" size={18} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索买方、产品或机会" /></label>
          <select value={stage} onChange={event => setStage(event.target.value as Stage | "")} aria-label="按商业阶段筛选">{stageOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
          <select value={status} onChange={event => setStatus(event.target.value as Lifecycle)} aria-label="按状态筛选"><option value="active">进行中</option><option value="archived">已归档</option></select>
        </div>
      </div>
      <div className={styles.rows}>{loading ? <LoadingBlock lines={5} /> : error ? <ErrorState message={error} onRetry={() => setReloadToken(value => value + 1)} /> : !items.length ? <EmptyState icon="grid" title="还没有匹配的机会" description="换一个搜索词或筛选条件。" /> : items.map(item => <DealCard key={item.id} deal={item} />)}</div>
    </section>
  </div></PageEntrance>;
}

function DealCard({ deal }: { deal: DealListItem }) {
  const activeJob = deal.active_jobs[0];
  return <Link href={`/twins/${deal.id}`} className={`signal-card ${styles.deal}`}>
    <span className={styles.arrow} aria-hidden="true"><Icon name="arrow" size={18} /></span>
    <div className={styles.dealCopy}>
      <div className={styles.topLine}><span className={styles.status} data-state={deal.status}><i aria-hidden="true" />{deal.status === "active" ? "进行中" : "已归档"}</span><span className={styles.date}>{relativeDate(deal.updated_at)}</span></div>
      <h3>{deal.title}</h3><p className={styles.counterparty}>{deal.counterparty_name ?? "交易对手待确认"}</p>
      <div className={styles.badges}><span className={styles.recommendation} data-state={deal.recommendation_state}>{recommendationLabel(deal.recommendation_state)}</span><span className={styles.stage}>{stageLabel(deal.commercial_stage)}</span>{activeJob ? <span className={styles.job}><Icon name="clock" size={12} />{activeJob.status === "needs_review" ? "待复核" : "处理中"}</span> : null}</div>
      <div className={styles.next}><Icon name="file" size={17} /><span>{deal.next_action ? `下一步：${deal.next_action.title}` : "暂无开放行动"}</span></div>
    </div>
  </Link>;
}
