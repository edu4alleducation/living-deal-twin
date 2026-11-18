"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { WorkspaceShell } from "@/components/app-shell";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { Claim, CompanyDetail, DealListItem, DocumentSummary, Evidence, Subject } from "@/lib/product-api/types";
import { EmptyState, ErrorState, formatDate, Icon, LoadingBlock, stageLabel, StatusPill } from "@/components/ui";

const DEAL_PAGE_SIZE = 10;

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function claimLabel(claim: Claim) {
  return ({ legal_identifier: "公司标识", product_spec: "产品规格", test_result: "测试结果", certification: "认证记录", delivery_reference: "交付记录" } as Record<Claim["kind"], string>)[claim.kind];
}

function claimSummary(claim: Claim) {
  switch (claim.kind) {
    case "legal_identifier": return `${claim.value.scheme} · ${claim.value.identifier}${claim.value.jurisdiction ? ` · ${claim.value.jurisdiction}` : ""}`;
    case "product_spec": return `${claim.value.attribute}：${claim.value.value}${claim.value.unit ? ` ${claim.value.unit}` : ""}`;
    case "test_result": return `${claim.value.product_model} · ${claim.value.attribute} ${claim.value.value}${claim.value.unit} · ${claim.value.conditions}`;
    case "certification": return `${claim.value.scheme} · ${claim.value.certificate_reference} · ${claim.value.issuer}`;
    case "delivery_reference": return `${claim.value.reference_id} · ${claim.value.quantity} ${claim.value.unit}`;
  }
}

function claimStatus(status: Claim["status"]) {
  return ({ proposed: "待复核", accepted: "已记录", rejected: "已拒绝", superseded: "已替代" } as Record<Claim["status"], string>)[status];
}

function claimTone(status: Claim["status"]) {
  if (status === "accepted") return "good" as const;
  if (status === "proposed") return "warn" as const;
  return "muted" as const;
}

function parseLabel(state: DocumentSummary["latest_version"]["parse_state"]) {
  return ({ pending: "等待解析", processing: "解析中", ready: "可引用", needs_review: "待复核", failed: "解析失败" } as Record<typeof state, string>)[state];
}

function parseTone(state: DocumentSummary["latest_version"]["parse_state"]) {
  if (state === "ready") return "good" as const;
  if (state === "needs_review" || state === "processing") return "warn" as const;
  if (state === "failed") return "bad" as const;
  return "muted" as const;
}

export function CompanyProfileWorkspace({ companyId }: { companyId: string }) {
  return <WorkspaceShell active="/companies" backHref="/companies" backLabel="返回公司"><CompanyProfileContent companyId={companyId} /></WorkspaceShell>;
}

function CompanyProfileContent({ companyId }: { companyId: string }) {
  const [company, setCompany] = useState<CompanyDetail | null>(null);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [dealFilter, setDealFilter] = useState<"active" | "archived">("active");
  const [deals, setDeals] = useState<DealListItem[]>([]);
  const [dealsCursor, setDealsCursor] = useState<string | null>(null);
  const [dealsLoading, setDealsLoading] = useState(true);
  const [dealsError, setDealsError] = useState<string | null>(null);
  const [dealsMoreLoading, setDealsMoreLoading] = useState(false);
  const [documentBusy, setDocumentBusy] = useState<string | null>(null);
  const [selectedEvidence, setSelectedEvidence] = useState<Evidence | null>(null);
  const [sourceLoadingId, setSourceLoadingId] = useState<string | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(null);
      const subject: Subject = { type: "company", id: companyId };
      Promise.all([productApi.getCompany(companyId), productApi.getDocuments(subject), productApi.getClaims(subject)]).then(([companyResult, documentResult, claimResult]) => {
        if (cancelled) return;
        setCompany(companyResult);
        setDocuments(documentResult.items);
        setClaims(claimResult.items);
      }).catch((reason: unknown) => {
        if (!cancelled) setError(apiMessage(reason, "公司资料暂时无法读取，请重试。"));
      }).finally(() => {
        if (!cancelled) setLoading(false);
      });
    }, 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [companyId, reloadToken]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setDeals([]);
      setDealsCursor(null);
      setDealsLoading(true);
      setDealsError(null);
      productApi.listDeals({ company_id: companyId, status: dealFilter, limit: DEAL_PAGE_SIZE }).then((result) => {
        if (cancelled) return;
        setDeals(result.items);
        setDealsCursor(result.next_cursor);
      }).catch((reason: unknown) => {
        if (!cancelled) setDealsError(apiMessage(reason, "相关 Twin 暂时无法读取，请重试。"));
      }).finally(() => {
        if (!cancelled) setDealsLoading(false);
      });
    }, 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [companyId, dealFilter, reloadToken]);

  async function loadMoreDeals() {
    if (!dealsCursor || dealsMoreLoading) return;
    setDealsMoreLoading(true);
    setDealsError(null);
    try {
      const result = await productApi.listDeals({ company_id: companyId, status: dealFilter, cursor: dealsCursor, limit: DEAL_PAGE_SIZE });
      setDeals((current) => [...current, ...result.items.filter((item) => !current.some((candidate) => candidate.id === item.id))]);
      setDealsCursor(result.next_cursor);
    } catch (reason) {
      setDealsError(apiMessage(reason, "更多 Twin 暂时无法读取，请重试。"));
    } finally {
      setDealsMoreLoading(false);
    }
  }

  async function openDocument(document: DocumentSummary) {
    setDocumentBusy(document.latest_version.id);
    setError(null);
    try {
      const file = await productApi.getFile(document.latest_version.id);
      window.open(file.url, "_blank", "noopener,noreferrer");
    } catch (reason) {
      setError(apiMessage(reason, "原文件链接暂时无法生成。"));
    } finally {
      setDocumentBusy(null);
    }
  }

  async function openSource(evidenceId: string) {
    setSourceLoadingId(evidenceId);
    setSourceError(null);
    try {
      const evidence = await productApi.getSharedEvidence({ type: "company", id: companyId }, evidenceId);
      setSelectedEvidence(evidence);
    } catch (reason) {
      setSourceError(apiMessage(reason, "来源暂时无法读取，请重试。"));
    } finally {
      setSourceLoadingId(null);
    }
  }

  if (loading && !company) return <div className="glass-panel rounded-3xl p-7"><LoadingBlock lines={8} /></div>;
  if (error && !company) return <ErrorState message={error} onRetry={() => setReloadToken((value) => value + 1)} />;
  if (!company) return <EmptyState icon="building" title="找不到这家公司" description="公司资料可能已被移除，或当前工作区无权访问。" />;

  return <CompanyProfileLayout company={company} documents={documents} claims={claims} dealFilter={dealFilter} setDealFilter={setDealFilter} deals={deals} dealsCursor={dealsCursor} dealsLoading={dealsLoading} dealsError={dealsError} dealsMoreLoading={dealsMoreLoading} loadMoreDeals={loadMoreDeals} documentBusy={documentBusy} openDocument={openDocument} sourceLoadingId={sourceLoadingId} openSource={openSource} sourceError={sourceError} clearSourceError={() => setSourceError(null)} selectedEvidence={selectedEvidence} closeEvidence={() => setSelectedEvidence(null)} error={error} reload={() => setReloadToken((value) => value + 1)} />;
}

type CompanyProfileLayoutProps = {
  company: CompanyDetail;
  documents: DocumentSummary[];
  claims: Claim[];
  dealFilter: "active" | "archived";
  setDealFilter: (value: "active" | "archived") => void;
  deals: DealListItem[];
  dealsCursor: string | null;
  dealsLoading: boolean;
  dealsError: string | null;
  dealsMoreLoading: boolean;
  loadMoreDeals: () => Promise<void>;
  documentBusy: string | null;
  openDocument: (document: DocumentSummary) => Promise<void>;
  sourceLoadingId: string | null;
  openSource: (evidenceId: string) => Promise<void>;
  sourceError: string | null;
  clearSourceError: () => void;
  selectedEvidence: Evidence | null;
  closeEvidence: () => void;
  error: string | null;
  reload: () => void;
};

function CompanyProfileLayout({ company, documents, claims, dealFilter, setDealFilter, deals, dealsCursor, dealsLoading, dealsError, dealsMoreLoading, loadMoreDeals, documentBusy, openDocument, sourceLoadingId, openSource, sourceError, clearSourceError, selectedEvidence, closeEvidence, error, reload }: CompanyProfileLayoutProps) {
  const visibleClaims = claims.filter((claim) => claim.kind !== "legal_identifier" || !company.identifiers.some((identifier) => identifier.scheme === claim.value.scheme && identifier.value === claim.value.identifier));
  return <div className="space-y-5">
    <section className="glass-panel rounded-3xl p-6 sm:p-7">
      <div className="flex flex-wrap items-start justify-between gap-5"><div className="min-w-0"><p className="text-xs text-slate-500">公司资料</p><h1 className="mt-2 break-words text-3xl font-semibold tracking-[-0.035em] text-white">{company.legal_name}</h1><p className="mt-3 max-w-3xl text-sm leading-7 text-slate-400">{company.description ?? "公司简介尚未补充。"}</p></div><div className="grid size-12 shrink-0 place-items-center rounded-2xl border border-teal-200/15 bg-teal-300/8 text-teal-100"><Icon name="building" size={22} /></div></div>
      <div className="mt-7 border-t border-white/[0.07] pt-5"><p className="text-[11px] text-slate-600">注册地</p><p className="mt-1 text-sm text-slate-200">{company.jurisdiction ?? "未提供"}</p></div>
      <div className="mt-6 border-t border-white/[0.07] pt-5"><h2 className="text-sm font-semibold text-slate-200">公司标识</h2>{company.identifiers.length ? <div className="mt-3 space-y-2">{company.identifiers.map((identifier) => <div key={`${identifier.scheme}:${identifier.value}`} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-white/[0.02] px-3.5 py-3"><div><p className="text-xs font-medium text-slate-200">{identifier.scheme}</p><p className="mt-1 text-sm text-slate-400">{identifier.value}{identifier.jurisdiction ? ` · ${identifier.jurisdiction}` : ""}</p></div><SourceButton evidenceId={identifier.evidence_id} loadingId={sourceLoadingId} onOpen={openSource} /></div>)}</div> : <p className="mt-3 text-sm text-slate-500">暂无公司标识。</p>}</div>
    </section>

    <section className="glass-panel rounded-3xl p-5 sm:p-7"><div className="flex flex-wrap items-end justify-between gap-4"><div><h2 className="text-xl font-semibold text-white">相关 Twin</h2></div><div className="flex rounded-xl border border-white/[0.08] bg-white/[0.02] p-1" role="group" aria-label="Twin 状态"><button type="button" aria-pressed={dealFilter === "active"} onClick={() => setDealFilter("active")} className={`rounded-lg px-3 py-1.5 text-xs transition ${dealFilter === "active" ? "bg-teal-300/12 text-teal-50" : "text-slate-500 hover:text-slate-200"}`}>进行中</button><button type="button" aria-pressed={dealFilter === "archived"} onClick={() => setDealFilter("archived")} className={`rounded-lg px-3 py-1.5 text-xs transition ${dealFilter === "archived" ? "bg-teal-300/12 text-teal-50" : "text-slate-500 hover:text-slate-200"}`}>已归档</button></div></div><div className="mt-5">{dealsLoading ? <LoadingBlock lines={3} /> : dealsError && !deals.length ? <ErrorState message={dealsError} onRetry={reload} /> : deals.length ? <div className="space-y-2">{deals.map((deal) => <DealRow key={deal.id} deal={deal} />)}</div> : <EmptyState icon="grid" title={dealFilter === "active" ? "没有进行中的 Twin" : "没有已归档的 Twin"} description="这个公司资料下暂时没有匹配的商机分身。" />}</div>{dealsError && deals.length ? <p className="mt-3 text-xs text-rose-100">{dealsError}</p> : null}{dealsCursor ? <div className="mt-5 flex justify-center"><button type="button" onClick={() => void loadMoreDeals()} disabled={dealsMoreLoading} className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-white/10 bg-white/[0.035] px-4 py-2 text-xs font-semibold text-slate-200 transition hover:border-teal-200/25 hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-50">{dealsMoreLoading ? "加载中…" : "加载更多"}<Icon name="chevron" size={13} /></button></div> : null}</section>

    {documents.length || visibleClaims.length ? <section className="grid gap-5 xl:grid-cols-2">{documents.length ? <article className="glass-panel rounded-3xl p-5 sm:p-7"><div><h2 className="text-xl font-semibold text-white">公司文档</h2><p className="mt-1.5 text-sm text-slate-500">保留原始文件与解析状态。</p></div><div className="mt-5"><div className="space-y-2">{documents.map((document) => <DocumentRow key={document.id} document={document} busy={documentBusy === document.latest_version.id} onOpen={() => void openDocument(document)} />)}</div></div></article> : null}

      {visibleClaims.length ? <article className="glass-panel rounded-3xl p-5 sm:p-7"><div><h2 className="text-xl font-semibold text-white">公司事实</h2><p className="mt-1.5 text-sm text-slate-500">每条事实都可以回看对应来源。</p></div><div className="mt-5"><div className="space-y-2">{visibleClaims.map((claim) => <ClaimRow key={claim.id} claim={claim} loadingId={sourceLoadingId} onOpen={openSource} />)}</div></div></article> : null}</section> : null}

    {error ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200/15 bg-rose-300/7 px-4 py-3 text-xs text-rose-100"><span className="flex items-center gap-2"><Icon name="warning" size={15} />{error}</span><button type="button" onClick={reload} className="text-rose-100/80 hover:text-rose-50">刷新</button></div> : null}
    {sourceError ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200/15 bg-rose-300/7 px-4 py-3 text-xs text-rose-100"><span>{sourceError}</span><button type="button" onClick={clearSourceError} className="text-rose-100/80 hover:text-rose-50">关闭</button></div> : null}
    {selectedEvidence ? <EvidenceDialog evidence={selectedEvidence} onClose={closeEvidence} /> : null}
  </div>;
}

function DealRow({ deal }: { deal: DealListItem }) {
  return <Link href={`/twins/${deal.id}`} className="group flex items-center justify-between gap-4 rounded-2xl border border-white/[0.08] bg-white/[0.02] px-4 py-3.5 transition hover:border-teal-200/25 hover:bg-white/[0.045]"><div className="min-w-0"><h3 className="truncate text-sm font-semibold text-slate-200 group-hover:text-teal-50">{deal.title}</h3><p className="mt-1 text-[11px] text-slate-500">{deal.counterparty_name ?? "交易对手待确认"} · {stageLabel(deal.commercial_stage)}</p></div><div className="flex shrink-0 items-center gap-3"><span className="hidden text-[11px] text-slate-600 sm:block">{formatDate(deal.updated_at)}</span><Icon name="arrow" size={14} /></div></Link>;
}

function DocumentRow({ document, busy, onOpen }: { document: DocumentSummary; busy: boolean; onOpen: () => void }) {
  const version = document.latest_version;
  return <article className="flex items-start gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.02] p-4"><div className="grid size-9 shrink-0 place-items-center rounded-xl border border-teal-200/15 bg-teal-300/7 text-teal-100"><Icon name="file" size={17} /></div><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><h3 className="truncate text-sm font-semibold text-slate-200">{document.title}</h3><StatusPill tone={parseTone(version.parse_state)}>{parseLabel(version.parse_state)}</StatusPill></div><p className="mt-1 truncate text-[11px] text-slate-500">{version.file_name} · v{version.version_no} · {Math.max(1, Math.round(version.size_bytes / 1024))} KB</p><button type="button" onClick={onOpen} disabled={busy} className="mt-3 inline-flex items-center gap-1 text-[11px] text-teal-100/80 hover:text-teal-50 disabled:opacity-50"><Icon name="external" size={12} />{busy ? "打开中…" : "打开原文件"}</button></div></article>;
}

function ClaimRow({ claim, loadingId, onOpen }: { claim: Claim; loadingId: string | null; onOpen: (evidenceId: string) => void }) {
  return <article className="rounded-2xl border border-white/[0.08] bg-white/[0.02] p-4"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><StatusPill tone={claimTone(claim.status)}>{claimStatus(claim.status)}</StatusPill><span className="text-[10px] text-slate-600">{claimLabel(claim)}</span></div><p className="mt-3 text-sm font-semibold leading-6 text-slate-100">{claimSummary(claim)}</p></div></div>{claim.evidence_ids.length ? <div className="mt-4 flex flex-wrap gap-2 border-t border-white/[0.07] pt-3">{claim.evidence_ids.map((evidenceId) => <SourceButton key={evidenceId} evidenceId={evidenceId} loadingId={loadingId} onOpen={onOpen} />)}</div> : <p className="mt-3 text-[11px] text-slate-600">暂未关联来源</p>}</article>;
}

function SourceButton({ evidenceId, loadingId, onOpen }: { evidenceId: string; loadingId: string | null; onOpen: (evidenceId: string) => void }) {
  return <button type="button" onClick={() => onOpen(evidenceId)} disabled={loadingId === evidenceId} className="inline-flex min-h-8 items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.035] px-3 py-1.5 text-[11px] text-slate-300 transition hover:border-teal-200/25 hover:text-teal-50 disabled:opacity-50">{loadingId === evidenceId ? "读取中…" : "查看来源"}<Icon name="quote" size={12} /></button>;
}

function EvidenceDialog({ evidence, onClose }: { evidence: Evidence; onClose: () => void }) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/65 p-4 sm:items-center" onMouseDown={onClose}><section role="dialog" aria-modal="true" aria-label="原文与解释" className="max-h-[min(700px,calc(100vh-2rem))] w-full max-w-2xl overflow-y-auto rounded-3xl border border-white/[0.12] bg-[#0b1e20] p-5 shadow-[0_30px_90px_rgb(0_0_0_/_0.45)] sm:p-7" onMouseDown={(event) => event.stopPropagation()}><div className="flex items-start justify-between gap-4"><div><p className="text-xs text-slate-500">来源</p><h2 className="mt-1.5 text-xl font-semibold text-white">原文与解释</h2></div><button type="button" aria-label="关闭证据" onClick={onClose} className="grid size-9 place-items-center rounded-xl border border-white/10 text-slate-400 transition hover:border-white/20 hover:text-white"><Icon name="close" size={16} /></button></div><div className="mt-6 space-y-5"><div><p className="text-[11px] font-semibold text-slate-500">原文</p><blockquote className="mt-2 rounded-2xl border border-white/[0.08] bg-white/[0.025] px-4 py-4 text-sm leading-7 text-slate-100">{evidence.quote ?? "未提供原文。"}</blockquote></div>{evidence.translation_zh ? <div><p className="text-[11px] font-semibold text-slate-500">中文翻译</p><p className="mt-2 rounded-2xl border border-teal-200/10 bg-teal-300/5 px-4 py-4 text-sm leading-7 text-teal-50">{evidence.translation_zh}</p></div> : null}{evidence.summary ? <div><p className="text-[11px] font-semibold text-slate-500">说明</p><p className="mt-2 text-sm leading-6 text-slate-400">{evidence.summary}</p></div> : null}{evidence.source_url ? <a href={evidence.source_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-xs text-teal-100 hover:text-teal-50"><Icon name="external" size={13} />打开来源链接</a> : null}</div></section></div>;
}
