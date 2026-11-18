"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { ApiError, productApi } from "@/lib/product-api/client";
import type { DealListItem, Lifecycle, Stage } from "@/lib/product-api/types";
import { EmptyState, ErrorState, Icon, LoadingBlock, recommendationLabel, stageLabel, StatusPill } from "@/components/ui";

const stageOptions: Array<{ value: Stage | ""; label: string }> = [
  { value: "", label: "全部阶段" },
  { value: "evaluating", label: "评估中" },
  { value: "preparing_quote", label: "准备报价" },
  { value: "negotiating", label: "谈判中" },
  { value: "won", label: "已赢单" },
  { value: "lost", label: "已失单" },
];

function statusTone(status: DealListItem["status"]) {
  return status === "active" ? "good" as const : "muted" as const;
}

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

  return <div className="space-y-6">
    <section className="glass-panel rounded-3xl p-5 sm:p-7">
      <div className="flex flex-col gap-4 border-b border-white/[0.07] pb-5 lg:flex-row lg:items-center lg:justify-end"><div className="flex flex-wrap items-center gap-2"><label className="relative min-w-52 flex-1 sm:flex-none"><span className="sr-only">搜索机会</span><span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"><Icon name="search" size={15} /></span><input value={query} onChange={(event) => setQuery(event.target.value)} className="w-full rounded-xl border border-white/10 bg-[#071719] py-2.5 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-600 focus:border-teal-200/40" placeholder="搜索买方、产品或机会" /></label><select value={stage} onChange={(event) => setStage(event.target.value as Stage | "")} className="rounded-xl border border-white/10 bg-[#071719] px-3 py-2.5 text-xs text-slate-300 focus:border-teal-200/40" aria-label="按商业阶段筛选">{stageOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select><select value={status} onChange={(event) => setStatus(event.target.value as Lifecycle | "")} className="rounded-xl border border-white/10 bg-[#071719] px-3 py-2.5 text-xs text-slate-300 focus:border-teal-200/40" aria-label="按状态筛选"><option value="active">进行中</option><option value="archived">已归档</option></select></div></div>

      <div className="pt-5">
        {loading ? <LoadingBlock lines={5} /> : error ? <ErrorState message={error} onRetry={() => setReloadToken((value) => value + 1)} /> : items.length === 0 ? <EmptyState icon="grid" title="还没有匹配的机会" description="换一个搜索词或筛选条件，看看工作区里是否有其他 Twin。" /> : <div className="grid gap-3 xl:grid-cols-2">{items.map((item) => <DealCard key={item.id} deal={item} />)}</div>}
      </div>
    </section>
  </div>;
}

function DealCard({ deal }: { deal: DealListItem }) {
  const activeJob = deal.active_jobs[0];
  return <Link href={`/twins/${deal.id}`} className="group relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0a1a1c]/75 p-5 transition hover:-translate-y-0.5 hover:border-teal-200/25 hover:bg-[#0d2224] hover:shadow-[0_18px_50px_rgb(0_0_0_/_0.16)]"><div className="absolute inset-y-0 left-0 w-0.5 bg-teal-300/0 transition group-hover:bg-teal-300/70" /><div className="flex items-start justify-between gap-4"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><StatusPill tone={statusTone(deal.status)} dot>{deal.status === "active" ? "进行中" : "已归档"}</StatusPill><span className="text-[11px] text-slate-600">{relativeDate(deal.updated_at)}</span></div><h3 className="mt-3 truncate text-base font-semibold text-white group-hover:text-teal-50">{deal.title}</h3><p className="mt-1 text-xs text-slate-500">{deal.counterparty_name ?? "交易对手待确认"}</p></div><span className="grid size-8 shrink-0 place-items-center rounded-full border border-white/10 text-slate-500 transition group-hover:border-teal-200/25 group-hover:text-teal-100"><Icon name="arrow" size={14} /></span></div><div className="mt-5 flex flex-wrap items-center gap-2"><StatusPill tone={deal.recommendation_state === "ready_for_next_step" ? "good" : deal.recommendation_state === "deprioritise" ? "muted" : "warn"}>{recommendationLabel(deal.recommendation_state)}</StatusPill><span className="rounded-full border border-white/[0.08] bg-white/[0.025] px-2.5 py-1 text-[11px] text-slate-400">{stageLabel(deal.commercial_stage)}</span>{activeJob ? <span className="inline-flex items-center gap-1.5 rounded-full border border-teal-200/15 bg-teal-300/7 px-2.5 py-1 text-[11px] text-teal-100"><Icon name="clock" size={12} />任务处理中</span> : null}</div><div className="mt-5 flex items-center justify-between gap-3 border-t border-white/[0.06] pt-4"><span className="truncate text-xs text-slate-500">{deal.next_action ? `下一步：${deal.next_action.title}` : "暂无开放动作"}</span></div></Link>;
}
