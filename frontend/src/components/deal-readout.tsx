import type { DealDetail } from "@/lib/api";
import { brand, copy, findingStatusCopy, recommendationCopy } from "@/lib/copy";
import { StatusPill } from "@/components/status-pill";

function text(value: string | null | undefined, fallback: string): string {
  if (typeof value === "string" && value.trim()) return value;
  return fallback;
}

function dateLabel(value: string): string {
  if (typeof value !== "string") return "时间未提供";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeZone: "UTC" }).format(date);
}

export function DealReadout({ deal }: { deal: DealDetail }) {
  const opportunity = deal.opportunity;
  const recommendation = deal.recommendation;
  const state = recommendation.state;
  const recommendationMeta = recommendationCopy[state] ?? recommendationCopy.investigate;
  const provenanceLabel = deal.provenance.length > 0
    ? deal.provenance.map((item) => `${item.provenance} · ${item.source_system}`).join(" / ")
    : copy.syntheticProvenance;

  return (
    <main className="min-h-screen bg-[#071012] text-slate-100">
      <header className="border-b border-white/[0.08] bg-[#091719]/90">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-6 px-6 py-5 lg:px-10">
          <div className="flex items-center gap-3">
            <div className="grid size-9 place-items-center rounded-xl border border-teal-300/25 bg-teal-300/10 text-sm font-semibold text-teal-200">L</div>
            <div>
              <p className="text-sm font-semibold tracking-[0.08em] text-white">商机分身</p>
              <p className="text-xs text-slate-500">{brand.englishName} · {brand.tagline}</p>
            </div>
          </div>
          <StatusPill>{copy.localMode}</StatusPill>
        </div>
      </header>

      <div className="mx-auto max-w-7xl space-y-6 px-6 py-10 lg:px-10 lg:py-14">
        <section className="grid gap-6 lg:grid-cols-[minmax(0,1.65fr)_minmax(19rem,0.85fr)]">
          <div className="rounded-3xl border border-white/[0.09] bg-[#0b1b1d] p-7 shadow-2xl shadow-black/20 lg:p-10">
            <div className="flex flex-wrap items-center gap-2 text-xs uppercase tracking-[0.18em] text-teal-200/70">
              <span>{copy.phaseLabel}</span><span className="text-white/20">/</span><span>{provenanceLabel}</span>
            </div>
            <h1 className="mt-5 max-w-3xl text-3xl font-semibold leading-tight tracking-[-0.03em] text-white sm:text-4xl">{text(deal.title, "未命名商机")}</h1>
            <p className="mt-4 max-w-2xl text-sm leading-7 text-slate-300">只读查看后端返回的案例状态。这里保留未知项，不把合成数据呈现为已验证的商业结论。</p>
            <div className="mt-8 flex flex-wrap gap-3 text-xs text-slate-400">
              <span className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5">{copy.revisionLabel} {deal.revision}</span>
              <span className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5">{text(deal.status, "状态未知")}</span>
              <span className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5">更新于 {dateLabel(deal.updated_at)}</span>
            </div>
            <p className="mt-5 break-all font-mono text-[11px] text-slate-500" data-testid="deal-id">{deal.id}</p>
          </div>

          <aside className="rounded-3xl border border-teal-200/15 bg-[#0c2020] p-7 lg:p-8">
            <div className="flex items-center justify-between gap-4">
              <p className="text-xs uppercase tracking-[0.18em] text-teal-200/70">{copy.recommendationLabel}</p>
              <StatusPill tone={recommendationMeta.tone}>{recommendationMeta.label}</StatusPill>
            </div>
            <p className="mt-6 text-lg leading-8 text-white">{text(recommendation.summary, "后端未提供建议摘要。")}</p>
            <div className="mt-8 border-t border-white/10 pt-5">
              <p className="text-xs uppercase tracking-[0.16em] text-slate-500">主要阻塞项</p>
              <p className="mt-2 text-sm leading-6 text-slate-300">{text(recommendation.main_blocker, copy.noBlocker)}</p>
            </div>
          </aside>
        </section>

        <section className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(20rem,0.6fr)]">
          <div className="rounded-3xl border border-white/[0.09] bg-[#0a1719] p-7 lg:p-8">
            <div className="flex items-end justify-between gap-4"><div><p className="text-xs uppercase tracking-[0.18em] text-teal-200/70">{copy.findingsLabel}</p><h2 className="mt-2 text-xl font-semibold text-white">已返回的安全状态</h2></div><span className="text-xs text-slate-500">{deal.findings.length} 项</span></div>
            <div className="mt-6 divide-y divide-white/[0.07]">
              {deal.findings.length === 0 ? <p className="py-5 text-sm text-slate-400">{copy.noFindings}</p> : deal.findings.map((finding, index) => {
                const status = finding.status;
                const meta = findingStatusCopy[status] ?? { label: "状态未映射", tone: "muted" as const };
                return <article className="flex flex-col gap-3 py-5 sm:flex-row sm:items-start sm:justify-between" key={`${finding.kind}-${index}`}><div className="max-w-2xl"><p className="text-sm font-medium text-slate-100">{finding.kind || finding.check_key}</p><p className="mt-1 text-sm leading-6 text-slate-400">{finding.explanation}</p></div><StatusPill tone={meta.tone}>{meta.label}</StatusPill></article>;
              })}
            </div>
          </div>

          <aside className="space-y-6">
            <div className="rounded-3xl border border-white/[0.09] bg-[#0a1719] p-7 lg:p-8">
              <p className="text-xs uppercase tracking-[0.18em] text-teal-200/70">机会摘要</p>
              <p className="mt-3 text-base font-medium text-white">{text(opportunity?.title, copy.noOpportunity)}</p>
              <dl className="mt-6 space-y-4 text-sm"><div><dt className="text-slate-500">买方 / 市场</dt><dd className="mt-1 text-slate-300">{text(opportunity?.buyer_label, "买方未提供")} · {text(opportunity?.market, "市场未提供")}</dd></div><div><dt className="text-slate-500">交易方</dt><dd className="mt-1 text-slate-300">{deal.parties.length ? deal.parties.map((party) => party.company_name).join(" · ") : copy.noParty}</dd></div></dl>
            </div>
            <div className="rounded-3xl border border-white/[0.09] bg-[#0a1719] p-7 lg:p-8">
              <p className="text-xs uppercase tracking-[0.18em] text-teal-200/70">{copy.boundariesLabel}</p>
              <dl className="mt-5 space-y-4 text-sm"><div className="flex justify-between gap-4"><dt className="text-slate-500">来源</dt><dd className="text-right text-slate-200">{provenanceLabel}</dd></div><div className="flex justify-between gap-4"><dt className="text-slate-500">要求</dt><dd className="text-right text-slate-200">{deal.requirements.length} 项</dd></div><div className="flex justify-between gap-4"><dt className="text-slate-500">开放动作</dt><dd className="text-right text-slate-200">{deal.actions.length} 项</dd></div><div className="flex justify-between gap-4"><dt className="text-slate-500">活动记录</dt><dd className="text-right text-slate-200">{deal.activity.length} 条</dd></div></dl>
              <p className="mt-6 border-t border-white/[0.07] pt-5 text-xs leading-5 text-slate-500">{copy.syntheticProvenance} · 适用性、批次与筛选状态仍以 API 返回的判定为准。</p>
            </div>
          </aside>
        </section>
      </div>
    </main>
  );
}
