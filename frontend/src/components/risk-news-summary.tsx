import type { components } from "@/lib/generated/api";

type NewsSearch = components["schemas"]["NewsSearch"];

export function RiskNewsSummary({ search, onEvidence }: {
  search: NewsSearch; onEvidence: (id: string) => void;
}) {
  const scope = [
    search.subject && `检索对象 · ${search.subject}`,
    search.completed_queries != null && search.total_queries != null &&
      `完成 ${search.completed_queries}/${search.total_queries} 项检索`,
  ].filter(Boolean).join("　");
  if (!scope && !search.leads.length) return null;
  return <section className="my-3 grid gap-2 text-sm" aria-label="知乎检索摘要">
    {scope && <p className="text-slate-300">{scope}</p>}
    {search.leads.length > 0 && <>
      <ul className="grid gap-3">
        {search.leads.map(lead => <li key={lead.evidence_id} className="grid gap-1 rounded-md border border-white/15 p-3">
          {lead.publisher && <span className="break-words text-xs text-slate-400">{lead.publisher}</span>}
          <button type="button" className="justify-self-start break-words text-left text-sky-300 underline underline-offset-2"
            onClick={() => onEvidence(lead.evidence_id)}>{lead.title_zh ?? lead.title}</button>
          {(lead.excerpt_zh ?? lead.excerpt) &&
            <p className="break-words text-slate-300">{lead.excerpt_zh ?? lead.excerpt}</p>}
        </li>)}
      </ul>
      <p className="text-slate-300">以上为来源摘录及译文。点击标题查看原文。</p>
    </>}
  </section>;
}
