"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { WorkspaceShell } from "@/components/app-shell";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { CompanySummary } from "@/lib/product-api/types";
import { EmptyState, ErrorState, Icon, LoadingBlock } from "@/components/ui";

const PAGE_SIZE = 12;

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

export function CompaniesWorkspace() {
  return <WorkspaceShell active="/companies" title="公司"><CompaniesContent /></WorkspaceShell>;
}

function CompaniesContent() {
  const [query, setQuery] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  const [items, setItems] = useState<CompanySummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(null);
      setMoreError(null);
      productApi.listCompanies({ q: query.trim() || undefined, limit: PAGE_SIZE }).then((result) => {
        if (cancelled) return;
        setItems(result.items);
        setNextCursor(result.next_cursor);
      }).catch((reason: unknown) => {
        if (!cancelled) setError(apiMessage(reason, "公司列表暂时无法读取，请重试。"));
      }).finally(() => {
        if (!cancelled) setLoading(false);
      });
    }, 160);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, reloadToken]);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const result = await productApi.listCompanies({ q: query.trim() || undefined, cursor: nextCursor, limit: PAGE_SIZE });
      setItems((current) => [...current, ...result.items.filter((item) => !current.some((candidate) => candidate.id === item.id))]);
      setNextCursor(result.next_cursor);
    } catch (reason) {
      setMoreError(apiMessage(reason, "更多公司暂时无法读取，请重试。"));
    } finally {
      setLoadingMore(false);
    }
  }

  return <div className="space-y-5">
    <section className="glass-panel rounded-3xl p-5 sm:p-7">
      <div className="flex flex-col gap-4 border-b border-white/[0.07] pb-5 sm:flex-row sm:items-center sm:justify-between">
        <label className="relative block sm:w-72"><span className="sr-only">搜索公司</span><span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"><Icon name="search" size={15} /></span><input value={query} onChange={(event) => setQuery(event.target.value)} className="w-full rounded-xl border border-white/10 bg-[#071719] py-2.5 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-600 focus:border-teal-200/40" placeholder="搜索公司名称" /></label>
      </div>

      <div className="pt-5">
        {loading ? <LoadingBlock lines={5} /> : error ? <ErrorState message={error} onRetry={() => setReloadToken((value) => value + 1)} /> : items.length === 0 ? <EmptyState icon="building" title="没有匹配的公司" description="试试其他名称，或先在业务服务中保存公司资料。" /> : <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{items.map((company) => <CompanyCard key={company.id} company={company} />)}</div>}
      </div>

      {moreError ? <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200/15 bg-rose-300/7 px-3 py-2.5 text-xs text-rose-100"><span>{moreError}</span><button type="button" onClick={() => void loadMore()} className="text-rose-100/80 hover:text-rose-50">重试</button></div> : null}
      {nextCursor ? <div className="mt-5 flex justify-center"><button type="button" onClick={() => void loadMore()} disabled={loadingMore} className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-white/10 bg-white/[0.035] px-4 py-2 text-xs font-semibold text-slate-200 transition hover:border-teal-200/25 hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-50">{loadingMore ? "加载中…" : "加载更多"}<Icon name="chevron" size={13} /></button></div> : null}
    </section>
  </div>;
}

function CompanyCard({ company }: { company: CompanySummary }) {
  return <Link href={`/companies/${company.id}`} className="group flex min-h-44 flex-col rounded-2xl border border-white/[0.08] bg-[#0a1a1c]/75 p-5 transition hover:-translate-y-0.5 hover:border-teal-200/25 hover:bg-[#0d2224] hover:shadow-[0_18px_50px_rgb(0_0_0_/_0.16)]"><div className="flex items-start justify-between gap-3"><div className="grid size-9 shrink-0 place-items-center rounded-xl border border-teal-200/15 bg-teal-300/8 text-teal-100"><Icon name="building" size={17} /></div><span className="grid size-8 shrink-0 place-items-center rounded-full border border-white/10 text-slate-500 transition group-hover:border-teal-200/25 group-hover:text-teal-100"><Icon name="arrow" size={14} /></span></div><h3 className="mt-5 text-base font-semibold text-white group-hover:text-teal-50">{company.legal_name}</h3><p className="mt-1 text-xs text-slate-500">{company.jurisdiction ?? "注册地未提供"}</p><p className="mt-4 line-clamp-3 text-sm leading-6 text-slate-400">{company.description ?? "公司简介尚未补充。"}</p></Link>;
}
