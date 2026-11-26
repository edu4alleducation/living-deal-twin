"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { DealDetail } from "@/lib/product-api/types";
import type { components } from "@/lib/generated/api";
import { Button } from "@/components/ui";

type Run = components["schemas"]["InvestigationRun"];
const statusLabel: Record<Run["status"], string> = {
  queued: "待核查", running: "核查中", waiting: "待补充", succeeded: "已完成",
  needs_review: "待复核", cancelled: "已取消",
};

export function EvidenceInvestigations({ deal, editable, onChanged }: {
  deal: DealDetail;
  editable: boolean;
  onChanged: () => void;
}) {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [requirement, setRequirement] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const result = await productApi.getInvestigations(deal.id);
    setRuns(result.items);
    setEnabled(result.enabled);
    setError(null);
    if (result.items.some(item => item.revision > deal.revision)) onChanged();
  }, [deal.id, deal.revision, onChanged]);

  useEffect(() => {
    let mounted = true;
    let checking = false;
    const refresh = () => {
      if (checking) return;
      checking = true;
      void load().catch(() => { if (mounted) setError("暂时无法读取证据核查。"); })
        .finally(() => { checking = false; });
    };
    refresh();
    const timer = window.setInterval(refresh, 5_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      mounted = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  async function submit(action: () => Promise<Run>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await load();
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "证据核查暂时不可用。");
    } finally {
      setBusy(false);
    }
  }

  const pending = deal.requirements.filter(item =>
    item.rule_type === "documented_minimum_performance" &&
    (item.review_status === "accepted" || item.review_status === "legacy") &&
    deal.findings.some(finding => finding.is_current && finding.requirement_id === item.id &&
      (finding.status === "unresolved" || finding.status === "stale"))
  );
  return <section className="my-4 space-y-3 rounded-xl border border-white/15 p-4" aria-label="证据核查">
    <h3 className="font-semibold">证据核查</h3>
    {enabled && editable && pending.length > 0 && <div className="flex flex-wrap items-end gap-2">
      <label className="grid gap-1 text-sm">选择待核验要求
        <select value={requirement} onChange={event => setRequirement(event.target.value)}
          className="rounded-md border border-white/20 bg-slate-900 p-2">
          <option value="">请选择</option>
          {pending.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <Button disabled={busy || !requirement}
        onClick={() => void submit(() => productApi.startInvestigation(deal.id, requirement))}>开始核查</Button>
    </div>}
    {error && <p role="alert" className="text-sm">{error}</p>}
    {runs?.map(run => <details key={run.id} className="rounded-lg border border-white/10 p-3">
      <summary className="cursor-pointer">{run.goal} · {statusLabel[run.status]} · {run.mode === "zhida" ? "知乎直答" : "固定流程"}</summary>
      {run.outcome && <p className="my-2 text-sm">{run.outcome}</p>}
      {run.question && <p className="my-2 text-sm">{run.question}</p>}
      {run.status === "waiting" && enabled && editable && <form className="flex flex-wrap gap-2" onSubmit={event => {
        event.preventDefault();
        const answer = answers[run.id]?.trim();
        if (answer) void submit(() => productApi.replyToInvestigation(deal.id, run.id, answer));
      }}>
        <input aria-label="补充说明" maxLength={500} value={answers[run.id] ?? ""}
          className="rounded-md border border-white/20 bg-slate-900 p-2"
          onChange={event => setAnswers(current => ({ ...current, [run.id]: event.target.value }))} />
        <Button type="submit" disabled={busy || !answers[run.id]?.trim()}>继续核查</Button>
      </form>}
      <ol className="my-2 list-decimal space-y-1 pl-5 text-sm">
        {run.steps.map((step, index) => <li key={index}>
          {step.summary}
          {step.url && <a href={step.url} target="_blank" rel="noreferrer" className="ml-2 underline">查看原页</a>}
        </li>)}
      </ol>
    </details>)}
    {!runs && !error && <p role="status" className="text-sm">正在读取证据核查…</p>}
    {runs?.length === 0 && <p className="text-sm">暂无证据核查记录。</p>}
  </section>;
}
