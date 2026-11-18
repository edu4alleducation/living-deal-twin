"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";

import { useSession, WorkspaceShell } from "@/components/app-shell";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { Action, Claim, DealDetail, Evidence, Finding, Job, Requirement, Stage, VersionedSubject } from "@/lib/product-api/types";
import { Button, EmptyState, ErrorState, fieldClass, findingLabel, findingTone, formatDate, Icon, LoadingBlock, recommendationLabel, stageLabel, StatusPill } from "@/components/ui";

type Tab = "overview" | "requirements" | "risks" | "evidence" | "actions" | "activity";

const tabs: Array<{ id: Tab; label: string; icon: string }> = [
  { id: "overview", label: "总览", icon: "spark" },
  { id: "requirements", label: "要求", icon: "quote" },
  { id: "risks", label: "风险与判断", icon: "warning" },
  { id: "evidence", label: "证据", icon: "file" },
  { id: "actions", label: "行动", icon: "arrow" },
  { id: "activity", label: "活动", icon: "activity" },
];

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function relationshipLabel(role: string) {
  return ({ manufacturer: "制造商", buyer: "买方", distributor: "经销伙伴", partner: "合作伙伴" } as Record<string, string>)[role] ?? role;
}

function claimKindLabel(kind: Claim["kind"]) {
  return ({ legal_identifier: "法律标识", product_spec: "产品规格", test_result: "测试结果", certification: "认证证书", delivery_reference: "交付记录" } as Record<Claim["kind"], string>)[kind];
}

function actorLabel(actorKind: string) {
  return ({ human: "成员", agent: "商机助手", system: "系统" } as Record<string, string>)[actorKind] ?? "记录者";
}

function jobStatusLabel(status: Job["status"]) {
  return ({ queued: "排队中", running: "处理中", needs_review: "待复核", succeeded: "已完成", failed: "失败" } as Record<Job["status"], string>)[status];
}

function stageOptions(): Array<{ value: Stage; label: string }> {
  return [
    { value: "evaluating", label: "评估中" },
    { value: "preparing_quote", label: "准备报价" },
    { value: "negotiating", label: "谈判中" },
    { value: "won", label: "已赢单" },
    { value: "lost", label: "已失单" },
  ];
}

export function TwinDetailWorkspace({ dealId }: { dealId: string }) {
  return <WorkspaceShell active="/twins" backHref="/twins" backLabel="返回 Twins"><TwinDetailContent dealId={dealId} /></WorkspaceShell>;
}

function TwinDetailContent({ dealId }: { dealId: string }) {
  const sessionState = useSession();
  const [deal, setDeal] = useState<DealDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [tab, setTab] = useState<Tab>("overview");
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftStage, setDraftStage] = useState<Stage>("evaluating");
  const [saving, setSaving] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [jobMessage, setJobMessage] = useState<string | null>(null);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [claimsLoading, setClaimsLoading] = useState(false);
  const [reviewClaimId, setReviewClaimId] = useState<string | null>(null);
  const [reviewReason, setReviewReason] = useState("核对上传报告后，接受这条有来源的事实。");
  const [selectedEvidence, setSelectedEvidence] = useState<Evidence | null>(null);
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const [uploadActionId, setUploadActionId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    productApi.getDeal(dealId).then((result) => {
      if (cancelled) return;
      setDeal(result);
      setDraftTitle(result.title);
      setDraftStage(result.commercial_stage);
      setError(null);
      setLoading(false);
    }).catch((reason: unknown) => {
      if (cancelled) return;
      setError(apiMessage(reason, "Twin 暂时无法读取，请重试。"));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [dealId, reloadToken]);

  const loadDeal = useCallback(async () => {
    try {
      const result = await productApi.getDeal(dealId);
      setDeal(result);
      setDraftTitle(result.title);
      setDraftStage(result.commercial_stage);
      setError(null);
    } catch (reason) {
      setError(apiMessage(reason, "Twin 暂时无法读取，请重试。"));
    } finally {
      setLoading(false);
    }
  }, [dealId]);

  const loadClaims = useCallback(async () => {
    setClaimsLoading(true);
    try {
      const result = await productApi.getClaims({ type: "deal", id: dealId }, "proposed");
      setClaims(result.items);
    } catch (reason) {
      setToast(apiMessage(reason, "待复核事实暂时无法读取。"));
    } finally {
      setClaimsLoading(false);
    }
  }, [dealId]);

  const refreshAfterJob = useCallback(async () => {
    await loadDeal();
    setJob(null);
    setJobMessage(null);
    setReviewClaimId(null);
    setToast("Twin 已更新，相关判断与行动已重新读取。");
  }, [loadDeal]);

  const pollJob = useCallback(async (jobId: string) => {
    setJobMessage("正在处理最新变化…");
    for (let attempt = 0; attempt < 24; attempt += 1) {
      if (document.hidden) { await new Promise<void>((resolve) => window.setTimeout(resolve, 2000)); attempt -= 1; continue; }
      try {
        const next = await productApi.getJob(jobId);
        setJob(next);
        if (next.status === "needs_review") {
          setJobMessage("解析完成，等待你复核一条提议事实。");
          setTab("actions");
          await loadClaims();
          return;
        }
        if (next.status === "succeeded") {
          await refreshAfterJob();
          return;
        }
        if (next.status === "failed") {
          setJobMessage(next.error ?? "后台任务未能完成，请查看错误后重试。");
          return;
        }
      } catch (reason) {
        setJobMessage(apiMessage(reason, "暂时无法读取任务状态。"));
        return;
      }
      await new Promise<void>((resolve) => window.setTimeout(resolve, 2000));
    }
    setJobMessage("任务仍在后台处理，稍后可以再次打开本 Twin 查看结果。");
  }, [loadClaims, refreshAfterJob]);

  async function saveEdits() {
    if (!deal || !draftTitle.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await productApi.updateDeal(deal.id, { base_revision: deal.revision, title: draftTitle.trim(), commercial_stage: draftStage });
      setDeal(updated);
      setEditing(false);
      setToast("Twin 已保存，版本已前进。");
    } catch (reason) {
      setError(apiMessage(reason, "保存失败。若 Twin 已被更新，请先刷新后再试。"));
    } finally {
      setSaving(false);
    }
  }

  async function requestRefresh() {
    if (!deal) return;
    setBusyAction("refresh");
    setError(null);
    try {
      const accepted = await productApi.refreshDeal(deal.id, deal.revision);
      await pollJob(accepted.job_id);
    } catch (reason) {
      setError(apiMessage(reason, "重新评估未能提交。"));
    } finally {
      setBusyAction(null);
    }
  }

  async function resolveAction(action: Action, command: "acknowledge" | "dismiss") {
    if (!deal) return;
    setBusyAction(action.id);
    setError(null);
    try {
      const updated = await productApi.resolveAction(deal.id, action.id, deal.revision, command, command === "acknowledge" ? "已在工作台确认此行动。" : "当前不再推进此行动。");
      setDeal(updated);
      setToast(command === "acknowledge" ? "行动已确认。" : "行动已关闭。未改变判断结果。");
    } catch (reason) {
      setError(apiMessage(reason, "行动状态未能更新。"));
    } finally {
      setBusyAction(null);
    }
  }

  async function reviewClaim(claim: Claim, decision: "accept" | "reject") {
    if (!deal) return;
    setBusyAction(claim.id);
    setError(null);
    try {
      const subject: VersionedSubject = { type: "deal", id: deal.id, base_revision: deal.revision };
      const accepted = await productApi.reviewClaim(claim.id, subject, decision, reviewReason.trim() || "完成事实复核。");
      setJobMessage(decision === "accept" ? "事实已接受，正在更新相关判断…" : "事实已拒绝，正在更新 Twin…");
      setReviewClaimId(null);
      await pollJob(accepted.job_id);
    } catch (reason) {
      setError(apiMessage(reason, "事实复核未能提交。"));
    } finally {
      setBusyAction(null);
    }
  }

  async function reviewRequirement(requirement: Requirement, decision: "accept" | "reject") {
    if (!deal) return;
    setBusyAction(requirement.id);
    try {
      const accepted = await productApi.reviewRequirement(deal.id, requirement.id, deal.revision, decision, decision === "accept" ? "确认该要求适用于此 Twin。" : "暂不接受该要求版本。");
      setJobMessage("要求复核已提交，正在更新判断…");
      await pollJob(accepted.job_id);
    } catch (reason) {
      setError(apiMessage(reason, "要求复核未能提交。"));
    } finally {
      setBusyAction(null);
    }
  }

  async function onFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !deal || !uploadActionId) return;
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      setToast("请上传 PDF 文件，其他格式不会被提交。");
      return;
    }
    const actionId = uploadActionId;
    setUploadActionId(null);
    setBusyAction(actionId);
    setJobMessage("文件已提交，正在读取内容…");
    try {
      const accepted = await productApi.uploadDocument({ subject: { type: "deal", id: deal.id, base_revision: deal.revision }, file, actionId });
      await pollJob(accepted.job_id);
    } catch (reason) {
      setError(apiMessage(reason, "文件上传未能完成。"));
      setJobMessage(null);
    } finally {
      setBusyAction(null);
    }
  }

  async function openEvidence(evidenceId: string) {
    if (!deal) return;
    setEvidenceLoading(true);
    setEvidenceError(null);
    setSelectedEvidence(null);
    try {
      setSelectedEvidence(await productApi.getEvidence(deal.id, evidenceId));
    } catch (reason) {
      setEvidenceError(apiMessage(reason, "证据详情暂时无法打开。"));
    } finally {
      setEvidenceLoading(false);
    }
  }

  async function openDocument(versionId: string) {
    try {
      const file = await productApi.getFile(versionId);
      window.open(file.url, "_blank", "noopener,noreferrer");
    } catch (reason) {
      setToast(apiMessage(reason, "文件链接暂时无法生成。"));
    }
  }

  if (loading) return <div className="glass-panel rounded-3xl p-7"><LoadingBlock lines={8} /></div>;
  if (error && !deal) return <ErrorState message={error} onRetry={() => { setLoading(true); setReloadToken((value) => value + 1); }} />;
  if (!deal) return <EmptyState icon="grid" title="Twin 不存在或已移除" description="返回 Twins 列表，打开工作区中仍可访问的机会。" action={<Link href="/twins"><Button>返回 Twins</Button></Link>} />;

  const openActions = deal.actions.filter((action) => action.state === "open");
  const unresolved = deal.findings.filter((finding) => finding.freshness !== "current" || ["unresolved", "not_met", "stale"].includes(finding.status));
  const readyFindings = deal.findings.filter((finding) => finding.status === "met" && finding.freshness === "current");

  const buyerParty = deal.parties.find((party) => party.role === "buyer");
  const manufacturerParty = deal.parties.find((party) => party.role === "manufacturer");

  return <div className="space-y-6">
    {error ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200/15 bg-rose-300/7 px-4 py-3 text-xs text-rose-100"><span className="flex items-center gap-2"><Icon name="warning" size={15} />{error}</span><Button tone="quiet" className="min-h-8 px-2.5 py-1.5 text-[11px]" onClick={() => { setLoading(true); setReloadToken((value) => value + 1); }}><Icon name="refresh" size={13} />刷新 Twin</Button></div> : null}
    <section className="grid gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(19rem,0.75fr)]">
      <div className="glass-panel relative overflow-hidden rounded-3xl p-5 sm:p-6"><div className="absolute -right-20 -top-24 size-64 rounded-full bg-teal-300/7 blur-3xl" /><div className="relative"><div className="flex flex-wrap items-center gap-2"><StatusPill tone={deal.status === "active" ? "good" : "muted"} dot>{deal.status === "active" ? "进行中" : "已归档"}</StatusPill><span className="rounded-full border border-white/[0.08] bg-white/[0.025] px-2.5 py-1 text-[11px] text-slate-400">{stageLabel(deal.commercial_stage)}</span><span className="text-[11px] text-slate-600">版本 {deal.revision}</span></div><div className="mt-4 flex flex-wrap items-start justify-between gap-4"><div className="min-w-0"><h1 className="max-w-3xl text-3xl font-semibold leading-tight tracking-[-0.035em] text-white sm:text-4xl">{deal.title}</h1><p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-400"><span>{buyerParty ? <Link href={`/companies/${buyerParty.company_id}`} className="text-slate-200 underline decoration-white/15 underline-offset-4 transition hover:text-teal-100 hover:decoration-teal-200/45">{buyerParty.company_name}</Link> : deal.opportunity?.buyer_label ?? "买方待确认"}</span><span className="text-slate-700">·</span><span>{deal.product?.name ?? "产品待确认"}</span></p></div><Button tone="quiet" onClick={() => { setDraftTitle(deal.title); setDraftStage(deal.commercial_stage); setEditing(true); }} disabled={!deal.allowed_commands.includes("edit") || !sessionState.session?.capabilities.includes("deal_write")}><Icon name="edit" size={14} />编辑</Button></div><div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-white/[0.07] pt-4 text-xs text-slate-400"><span>制造商</span><Link href="/knowledge" className="text-slate-200 underline decoration-white/15 underline-offset-4 transition hover:text-teal-100 hover:decoration-teal-200/45">{manufacturerParty?.company_name ?? deal.manufacturer.legal_name}</Link>{deal.product?.sku ? <><span className="text-slate-700">·</span><span>{deal.product.sku}</span></> : null}</div></div></div>
      <div className="rounded-3xl border border-teal-200/15 bg-gradient-to-br from-[#10302e] to-[#0b2022] p-5 sm:p-6"><div className="flex items-center justify-between gap-3"><span className="text-xs font-semibold text-teal-100/75">建议</span><StatusPill tone={deal.recommendation.state === "ready_for_next_step" ? "good" : "warn"}>{recommendationLabel(deal.recommendation.state)}</StatusPill></div><p className="mt-4 text-lg font-medium leading-8 text-white">{deal.recommendation.summary}</p>{deal.recommendation.main_blocker ? <p className="mt-4 border-t border-white/10 pt-4 text-sm leading-6 text-amber-100/80"><span className="text-xs text-slate-500">阻塞：</span>{deal.recommendation.main_blocker}</p> : null}{openActions[0] ? <button className="mt-5 flex w-full items-center justify-between gap-3 rounded-xl border border-teal-200/15 bg-teal-300/7 px-3.5 py-3 text-left text-xs text-teal-50 transition hover:bg-teal-300/12" onClick={() => setTab("actions")}><span className="min-w-0"><span className="mb-1 block text-[10px] font-semibold text-teal-100/60">下一步</span><span className="block truncate">{openActions[0].title}</span></span><Icon name="arrow" size={14} /></button> : null}</div>
    </section>

    <section className="glass-panel overflow-hidden rounded-3xl"><div className="flex items-center justify-between gap-3 overflow-x-auto border-b border-white/[0.08] px-3 py-2 scrollbar-thin sm:px-5">{tabs.map((item) => <button key={item.id} onClick={() => setTab(item.id)} className={`flex shrink-0 items-center gap-2 rounded-xl px-3 py-2.5 text-xs font-semibold transition ${tab === item.id ? "bg-teal-300/12 text-teal-50" : "text-slate-500 hover:bg-white/[0.04] hover:text-slate-200"}`}><Icon name={item.icon} size={14} />{item.label}<span className="rounded-full bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-slate-500">{item.id === "requirements" ? deal.requirements.length : item.id === "risks" ? deal.findings.length : item.id === "evidence" ? deal.documents.length : item.id === "actions" ? deal.actions.length : item.id === "activity" ? deal.activity.length : ""}</span></button>)}</div><div className="p-5 sm:p-7"><TabContent tab={tab} deal={deal} readyFindings={readyFindings} unresolved={unresolved} openActions={openActions} busyAction={busyAction} sessionCapabilities={sessionState.session?.capabilities ?? []} onEvidence={openEvidence} onDocument={openDocument} onUpload={(actionId) => { setUploadActionId(actionId); fileInputRef.current?.click(); }} onResolve={resolveAction} onReviewRequirement={reviewRequirement} onRefresh={requestRefresh} onShowReviews={() => { setTab("actions"); void loadClaims(); }} /></div></section>

    {jobMessage ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-teal-200/15 bg-teal-300/7 px-4 py-3 text-xs text-teal-50"><span className="flex items-center gap-2"><span className="size-1.5 animate-pulse rounded-full bg-teal-300" />{jobMessage}{job?.status ? <span className="text-teal-100/55">· {jobStatusLabel(job.status)}</span> : null}</span>{job?.status === "needs_review" ? <Button tone="quiet" className="min-h-8 px-2.5 py-1.5 text-[11px]" onClick={() => setTab("actions")}>查看待复核</Button> : null}</div> : null}

    {claims.length > 0 || claimsLoading ? <ReviewPanel claims={claims} loading={claimsLoading} reviewClaimId={reviewClaimId} reason={reviewReason} busyAction={busyAction} onReason={setReviewReason} onStart={setReviewClaimId} onReview={reviewClaim} onEvidence={openEvidence} onClose={() => setClaims([])} /> : null}
    <input ref={fileInputRef} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(event) => void onFileSelected(event)} />
    {editing ? <EditPanel title={draftTitle} stage={draftStage} saving={saving} onTitle={setDraftTitle} onStage={setDraftStage} onSave={() => void saveEdits()} onClose={() => setEditing(false)} /> : null}
    {selectedEvidence || evidenceLoading || evidenceError ? <EvidenceDrawer evidence={selectedEvidence} loading={evidenceLoading} error={evidenceError} onClose={() => { setSelectedEvidence(null); setEvidenceError(null); }} /> : null}
    {toast ? <div className="fixed bottom-5 right-5 z-50 max-w-sm rounded-xl border border-teal-200/20 bg-[#0c2728] px-4 py-3 text-xs text-teal-50 shadow-2xl shadow-black/30" role="status"><div className="flex items-start gap-3"><Icon name="check" size={15} /><span>{toast}</span><button className="text-teal-100/50 hover:text-teal-50" onClick={() => setToast(null)} aria-label="关闭提示"><Icon name="close" size={14} /></button></div></div> : null}
  </div>;
}

function TabContent({ tab, deal, readyFindings, unresolved, openActions, busyAction, sessionCapabilities, onEvidence, onDocument, onUpload, onResolve, onReviewRequirement, onRefresh, onShowReviews }: { tab: Tab; deal: DealDetail; readyFindings: Finding[]; unresolved: Finding[]; openActions: Action[]; busyAction: string | null; sessionCapabilities: string[]; onEvidence: (id: string) => void; onDocument: (id: string) => void; onUpload: (id: string) => void; onResolve: (action: Action, command: "acknowledge" | "dismiss") => void; onReviewRequirement: (requirement: Requirement, decision: "accept" | "reject") => void; onRefresh: () => void; onShowReviews: () => void }) {
  if (tab === "requirements") return <RequirementsTab requirements={deal.requirements} busyAction={busyAction} onReview={onReviewRequirement} onEvidence={onEvidence} />;
  if (tab === "risks") return <RisksTab findings={deal.findings} requirements={deal.requirements} onEvidence={onEvidence} />;
  if (tab === "evidence") return <EvidenceTab deal={deal} onEvidence={onEvidence} onDocument={onDocument} />;
  if (tab === "actions") return <ActionsTab deal={deal} actions={deal.actions} openActions={openActions} claimsReady={deal.active_jobs.some((item) => item.status === "needs_review")} sessionCapabilities={sessionCapabilities} busyAction={busyAction} onUpload={onUpload} onResolve={onResolve} onShowReviews={onShowReviews} />;
  if (tab === "activity") return <ActivityTab activities={deal.activity} />;
  return <OverviewTab deal={deal} readyFindings={readyFindings} unresolved={unresolved} onEvidence={onEvidence} onRefresh={onRefresh} />;
}

function OverviewTab({ deal, readyFindings, unresolved, onEvidence, onRefresh }: { deal: DealDetail; readyFindings: Finding[]; unresolved: Finding[]; onEvidence: (id: string) => void; onRefresh: () => void }) {
  return <div className="grid gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(18rem,0.75fr)]"><div className="space-y-5"><div><div className="flex items-center justify-between gap-3"><h2 className="text-lg font-semibold text-white">当前判断</h2><StatusPill tone={unresolved.length ? "warn" : "good"} dot>{unresolved.length ? `${unresolved.length} 项需要留意` : "判断均已满足"}</StatusPill></div><div className="mt-4 grid gap-3 sm:grid-cols-2">{deal.findings.map((finding) => <FindingCard key={finding.id} finding={finding} label={deal.requirements.find(r => r.id === finding.requirement_id)?.label} onEvidence={onEvidence} compact />)}</div></div><div className="subtle-panel rounded-2xl p-5"><h2 className="text-sm font-semibold text-white">相关方</h2><div className="mt-4 grid gap-3 sm:grid-cols-2">{deal.parties.map((party) => <Link key={party.id} href={party.role === "manufacturer" ? "/knowledge" : `/companies/${party.company_id}`} className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-3 transition hover:border-teal-200/25 hover:bg-teal-300/7"><div className="min-w-0"><p className="truncate text-xs font-medium text-slate-200">{party.company_name}</p><p className="mt-0.5 text-[11px] text-slate-500">{relationshipLabel(party.role)}</p></div><Icon name="arrow" size={13} /></Link>)}</div></div></div><aside><div className="subtle-panel rounded-2xl p-5"><div className="flex items-start justify-between gap-3"><div><p className="text-xs font-semibold text-slate-300">就绪程度</p><div className="mt-3 flex items-end gap-2"><span className="text-4xl font-semibold tracking-[-0.05em] text-white">{readyFindings.length}</span><span className="pb-1 text-xs text-slate-500">/ {deal.findings.length} 项</span></div></div><StatusPill tone={unresolved.length ? "warn" : "good"}>{unresolved.length ? "待处理" : "可推进"}</StatusPill></div><div className="mt-4 h-1.5 overflow-hidden rounded-full bg-white/[0.08]"><div className="h-full rounded-full bg-teal-300/70" style={{ width: `${deal.findings.length ? Math.round((readyFindings.length / deal.findings.length) * 100) : 0}%` }} /></div><Button className="mt-5 w-full" onClick={onRefresh} disabled={!deal.allowed_commands.includes("refresh")}><Icon name="refresh" size={14} />请求重新评估</Button></div></aside></div>;
}

function FindingCard({ finding, label, onEvidence, compact = false }: { finding: Finding; label?: string; onEvidence: (id: string) => void; compact?: boolean }) {
  const evidenceIds = finding.evidence_ids ?? [];
  const displayStatus = finding.freshness === "current" ? finding.status : "stale";
  return <article className={`rounded-2xl border border-white/[0.07] bg-white/[0.02] p-4 ${compact ? "" : "p-5"}`}><div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="text-xs font-semibold text-slate-200">{label ?? ({requirement:"要求核验",screening:"交易方筛查",identity:"身份核实",fit:"商业匹配",commercial:"商业条款"} as Record<string,string>)[finding.kind] ?? "当前判断"}</p></div><StatusPill tone={findingTone(displayStatus)}>{finding.freshness === "reassessment_pending" ? "待重新评估" : findingLabel(displayStatus)}</StatusPill></div><p className="mt-3 text-xs leading-5 text-slate-400">{finding.explanation}</p>{finding.comparison ? <div className="mt-3 flex items-center gap-2 rounded-xl border border-white/[0.06] bg-black/10 px-3 py-2 text-[11px]"><span className="text-slate-500">观察值</span><span className="font-semibold text-slate-100">{finding.comparison.observed ?? "未知"} {finding.comparison.unit ?? ""}</span><span className="text-slate-700">/</span><span className="text-slate-500">要求</span><span className="font-semibold text-slate-200">{finding.comparison.required} {finding.comparison.unit ?? ""}</span></div> : null}<div className="mt-3 flex flex-wrap gap-1.5">{evidenceIds.slice(0, compact ? 2 : undefined).map((id, index) => <button key={id} onClick={() => onEvidence(id)} className="inline-flex items-center gap-1 rounded-lg border border-white/[0.07] bg-white/[0.025] px-2 py-1 text-[10px] text-slate-500 transition hover:border-teal-200/25 hover:text-teal-100"><Icon name="quote" size={11} />{evidenceIds.length === 1 ? "查看来源" : `来源 ${index + 1}`}</button>)}</div></article>;
}

function RequirementsTab({ requirements, busyAction, onReview, onEvidence }: { requirements: Requirement[]; busyAction: string | null; onReview: (requirement: Requirement, decision: "accept" | "reject") => void; onEvidence: (id: string) => void }) {
  return <div className="space-y-4"><h2 className="text-lg font-semibold text-white">要求版本与适用性</h2>{requirements.length ? <div className="grid gap-3 lg:grid-cols-2">{requirements.map((requirement) => <article key={requirement.id} className="rounded-2xl border border-white/[0.08] bg-white/[0.02] p-5"><div className="flex items-start justify-between gap-3"><div><div className="flex flex-wrap items-center gap-2"><span className="rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-1 text-[10px] text-slate-500">{({qualification:"准入条件",award:"评审偏好",contract:"合同要求",regulatory:"监管要求"} as Record<string,string>)[requirement.type] ?? "业务要求"}</span><StatusPill tone={requirement.applicability === "applicable" ? "good" : requirement.applicability === "unresolved" ? "warn" : "muted"}>{requirement.applicability === "applicable" ? "适用" : requirement.applicability === "unresolved" ? "适用性待确认" : "不适用"}</StatusPill></div><h3 className="mt-3 text-sm font-semibold leading-6 text-slate-100">{requirement.label}</h3></div><span className="shrink-0 text-[11px] text-slate-600">{requirement.rule_type === "manual_review" ? "需要人工核验" : "关联证据核验"}</span></div><div className="mt-4 grid gap-2 text-xs text-slate-500 sm:grid-cols-2"><div><span className="text-slate-600">管辖地</span><p className="mt-1 text-slate-300">{requirement.jurisdiction ?? "未限定"}</p></div><div><span className="text-slate-600">复核状态</span><p className="mt-1 text-slate-300">{requirement.review_status === "accepted" ? "已接受" : requirement.review_status === "proposed" ? "待复核" : requirement.review_status}</p></div></div>{requirement.clause_evidence_id ? <button onClick={() => onEvidence(requirement.clause_evidence_id ?? "")} className="mt-4 inline-flex items-center gap-1.5 text-[11px] text-teal-100/75 hover:text-teal-50"><Icon name="quote" size={12} />打开原始条款证据</button> : null}{requirement.review_status === "proposed" ? <div className="mt-4 flex flex-wrap gap-2 border-t border-white/[0.06] pt-4"><Button className="min-h-8 px-3 py-1.5 text-[11px]" disabled={busyAction === requirement.id} onClick={() => onReview(requirement, "accept")}><Icon name="check" size={13} />接受要求</Button><Button tone="quiet" className="min-h-8 px-3 py-1.5 text-[11px]" disabled={busyAction === requirement.id} onClick={() => onReview(requirement, "reject")}>暂不接受</Button></div> : null}</article>)}</div> : <EmptyState icon="quote" title="还没有结构化要求" description="识别到要求后会出现在这里。" />}</div>;
}

function RisksTab({ findings, requirements, onEvidence }: { findings: Finding[]; requirements:Requirement[]; onEvidence: (id: string) => void }) {
  return <div className="space-y-4"><h2 className="text-lg font-semibold text-white">风险与判断</h2><div className="grid gap-3 lg:grid-cols-2">{findings.map((finding) => <FindingCard key={finding.id} finding={finding} label={requirements.find(r => r.id === finding.requirement_id)?.label} onEvidence={onEvidence} />)}</div></div>;
}

function EvidenceTab({ deal, onEvidence, onDocument }: { deal: DealDetail; onEvidence: (id: string) => void; onDocument: (id: string) => void }) {
  const evidenceIds = Array.from(new Set(deal.findings.flatMap((finding) => finding.evidence_ids ?? [])));
  return <div className="space-y-6"><div><h2 className="text-lg font-semibold text-white">证据与文档</h2><p className="mt-2 text-sm leading-6 text-slate-400">打开来源可查看原文与中文解释。</p></div><div><p className="mb-3 text-xs font-semibold text-slate-300">已连接文档 <span className="ml-1 text-slate-600">{deal.documents.length}</span></p>{deal.documents.length ? <div className="grid gap-3 md:grid-cols-2">{deal.documents.map((document) => <DocumentCard key={document.id} document={document} onOpen={() => onDocument(document.latest_version.id)} />)}</div> : <EmptyState icon="file" title="还没有文档" description="上传相关 PDF 后，解析出的证据会进入这里。" />}</div><div><p className="mb-3 text-xs font-semibold text-slate-300">当前被引用的证据 <span className="ml-1 text-slate-600">{evidenceIds.length}</span></p>{evidenceIds.length ? <div className="flex flex-wrap gap-2">{evidenceIds.map((id, index) => <button key={id} onClick={() => onEvidence(id)} className="inline-flex items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.025] px-3 py-2 text-xs text-slate-300 transition hover:border-teal-200/25 hover:bg-teal-300/7 hover:text-teal-50"><Icon name="quote" size={14} />来源 {index + 1}<Icon name="chevron" size={12} /></button>)}</div> : <p className="text-sm text-slate-500">当前判断没有绑定可见证据。</p>}</div></div>;
}

function DocumentCard({ document, onOpen }: { document: DealDetail["documents"][number]; onOpen: () => void }) {
  const parseTone = document.latest_version.parse_state === "ready" ? "good" : document.latest_version.parse_state === "needs_review" ? "warn" : "muted";
  return <article className="flex items-start gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.02] p-4"><div className="grid size-9 shrink-0 place-items-center rounded-xl border border-teal-200/15 bg-teal-300/7 text-teal-100"><Icon name="file" size={17} /></div><div className="min-w-0 flex-1"><h3 className="truncate text-xs font-semibold text-slate-200">{document.title}</h3><p className="mt-1 truncate text-[11px] text-slate-500">{document.latest_version.file_name}</p><div className="mt-3 flex items-center justify-between gap-3"><StatusPill tone={parseTone}>{document.latest_version.parse_state === "ready" ? "可引用" : document.latest_version.parse_state === "needs_review" ? "待复核" : document.latest_version.parse_state}</StatusPill><button onClick={onOpen} className="inline-flex items-center gap-1 text-[11px] text-teal-100/80 hover:text-teal-50"><Icon name="external" size={12} />打开原文件</button></div></div></article>;
}

function ActionsTab({ deal, actions, openActions, claimsReady, sessionCapabilities, busyAction, onUpload, onResolve, onShowReviews }: { deal: DealDetail; actions: Action[]; openActions: Action[]; claimsReady: boolean; sessionCapabilities: string[]; busyAction: string | null; onUpload: (id: string) => void; onResolve: (action: Action, command: "acknowledge" | "dismiss") => void; onShowReviews: () => void }) {
  const canUpload = sessionCapabilities.includes("evidence_upload") && deal.allowed_commands.includes("upload_evidence");
  return <div className="space-y-5"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-lg font-semibold text-white">行动与待复核</h2>{claimsReady ? <Button tone="quiet" onClick={onShowReviews}><Icon name="shield" size={14} />打开事实复核</Button> : null}</div>{openActions.length ? <div className="space-y-3">{openActions.map((action) => <ActionCard key={action.id} action={action} busy={busyAction === action.id} canUpload={canUpload} onUpload={() => onUpload(action.id)} onResolve={onResolve} />)}</div> : <EmptyState icon="check" title="没有开放行动" description="当前没有需要人工推进的行动。" />}{actions.filter((action) => action.state !== "open").length ? <div><p className="mb-3 text-xs font-semibold text-slate-300">已处理行动</p><div className="space-y-2">{actions.filter((action) => action.state !== "open").map((action) => <div key={action.id} className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] px-4 py-3"><span className="truncate text-xs text-slate-400">{action.title}</span><StatusPill tone={action.state === "completed" ? "good" : "muted"}>{action.state === "completed" ? "已完成" : "已关闭"}</StatusPill></div>)}</div></div> : null}</div>;
}

function ActionCard({ action, busy, canUpload, onUpload, onResolve }: { action: Action; busy: boolean; canUpload: boolean; onUpload: () => void; onResolve: (action: Action, command: "acknowledge" | "dismiss") => void }) {
  return <article className="rounded-2xl border border-white/[0.08] bg-white/[0.02] p-5"><div className="flex items-start gap-4"><div className={`grid size-10 shrink-0 place-items-center rounded-xl border ${action.resolution_mode === "evidence" ? "border-teal-200/20 bg-teal-300/9 text-teal-100" : "border-amber-200/20 bg-amber-300/9 text-amber-100"}`}><Icon name={action.resolution_mode === "evidence" ? "upload" : "shield"} size={18} /></div><div className="min-w-0 flex-1"><StatusPill tone={action.resolution_mode === "evidence" ? "teal" : "warn"}>{action.resolution_mode === "evidence" ? "需要证据" : "需要确认"}</StatusPill><h3 className="mt-3 text-sm font-semibold leading-6 text-slate-100">{action.title}</h3><p className="mt-2 text-xs leading-5 text-slate-500">{action.resolution_mode === "evidence" ? "上传后会生成一条待复核事实。" : "确认行动不会改变仍待确认的风险。"}</p></div></div><div className="mt-5 flex flex-wrap gap-2 border-t border-white/[0.06] pt-4">{action.allowed_commands.includes("supply_evidence") ? <Button disabled={!canUpload || busy} onClick={onUpload}><Icon name="upload" size={14} />上传 PDF 证据</Button> : null}{action.allowed_commands.includes("acknowledge") ? <Button tone="quiet" disabled={busy} onClick={() => onResolve(action, "acknowledge")}><Icon name="check" size={14} />确认已处理</Button> : null}{action.allowed_commands.includes("dismiss") ? <Button tone="quiet" disabled={busy} onClick={() => onResolve(action, "dismiss")}>关闭行动</Button> : null}</div>{!canUpload && action.allowed_commands.includes("supply_evidence") ? <p className="mt-3 text-[11px] text-amber-100/65">当前工作区没有上传权限。</p> : null}</article>;
}

function ActivityTab({ activities }: { activities: DealDetail["activity"] }) {
  return <div className="space-y-4"><h2 className="text-lg font-semibold text-white">活动记录</h2>{activities.length ? <div className="relative space-y-0 pl-5 before:absolute before:bottom-3 before:left-[8px] before:top-3 before:w-px before:bg-white/[0.09]">{activities.map((activity) => <article key={activity.id} className="relative pb-6 last:pb-0"><span className="absolute -left-5 top-1 grid size-[17px] place-items-center rounded-full border border-teal-200/25 bg-[#0c2324] text-teal-100"><span className="size-1.5 rounded-full bg-current" /></span><div className="flex flex-wrap items-center gap-2"><span className="text-[11px] font-semibold text-slate-300">版本 {activity.revision}</span><span className="text-[11px] text-slate-600">{formatDate(activity.occurred_at, true)}</span><span className="text-[11px] text-slate-600">{activity.actor_display_name ?? actorLabel(activity.actor_kind)}</span></div><h3 className="mt-2 text-sm font-semibold text-slate-200">{activity.summary}</h3></article>)}</div> : <EmptyState icon="activity" title="还没有活动记录" description="Twin 的创建、证据和复核变化会显示在这里。" />}</div>;
}

function EditPanel({ title, stage, saving, onTitle, onStage, onSave, onClose }: { title: string; stage: Stage; saving: boolean; onTitle: (value: string) => void; onStage: (value: Stage) => void; onSave: () => void; onClose: () => void }) {
  return <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/55 p-4 backdrop-blur-sm sm:items-center"><div className="w-full max-w-lg rounded-3xl border border-white/10 bg-[#0c2022] p-6 shadow-2xl shadow-black/50"><div className="flex items-start justify-between gap-4"><h2 className="text-xl font-semibold text-white">更新商业信息</h2><button onClick={onClose} className="text-slate-500 hover:text-slate-100" aria-label="关闭编辑"><Icon name="close" size={18} /></button></div><label className="mt-6 block text-xs font-medium text-slate-400">机会标题<input value={title} onChange={(event) => onTitle(event.target.value)} className={`${fieldClass()} mt-2`} /></label><label className="mt-4 block text-xs font-medium text-slate-400">商业阶段<select value={stage} onChange={(event) => onStage(event.target.value as Stage)} className={`${fieldClass()} mt-2`}>{stageOptions().map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label><div className="mt-6 flex justify-end gap-2"><Button tone="quiet" onClick={onClose}>取消</Button><Button onClick={onSave} disabled={saving || !title.trim()}>{saving ? "保存中…" : "保存更新"}</Button></div></div></div>;
}

function ReviewPanel({ claims, loading, reviewClaimId, reason, busyAction, onReason, onStart, onReview, onEvidence, onClose }: { claims: Claim[]; loading: boolean; reviewClaimId: string | null; reason: string; busyAction: string | null; onReason: (value: string) => void; onStart: (id: string | null) => void; onReview: (claim: Claim, decision: "accept" | "reject") => void; onEvidence: (id: string) => void; onClose: () => void }) {
  return <div className="rounded-2xl border border-teal-200/15 bg-teal-300/6 p-5"><div className="flex flex-wrap items-start justify-between gap-4"><h2 className="text-lg font-semibold text-white">有一条事实需要你确认</h2><button onClick={onClose} className="text-xs text-slate-500 hover:text-slate-200">稍后处理</button></div>{loading ? <div className="mt-5"><LoadingBlock lines={3} /></div> : claims.length ? <div className="mt-5 space-y-3">{claims.map((claim) => <div key={claim.id} className="rounded-xl border border-white/[0.08] bg-[#091b1d]/60 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><StatusPill tone="warn">待复核</StatusPill><span className="text-[10px] text-slate-600">来源证据 {(claim.evidence_ids ?? []).length} 条</span></div><p className="mt-3 text-sm font-semibold text-slate-100">{claimKindLabel(claim.kind)}</p><p className="mt-2 text-xs leading-5 text-slate-400">{claimSummary(claim)}</p><div className="mt-3 flex flex-wrap gap-2">{claim.evidence_ids.map((id) => <button key={id} onClick={() => onEvidence(id)} className="text-xs text-teal-200 underline underline-offset-4">查看来源证据</button>)}</div>{reviewClaimId === claim.id ? <div className="mt-4"><label className="text-[11px] text-slate-500">复核理由<textarea value={reason} onChange={(event) => onReason(event.target.value)} className={`${fieldClass()} mt-2 min-h-20 resize-y`} /></label><div className="mt-3 flex flex-wrap gap-2"><Button disabled={busyAction === claim.id} onClick={() => onReview(claim, "accept")}><Icon name="check" size={14} />接受并重新评估</Button><Button tone="danger" disabled={busyAction === claim.id} onClick={() => onReview(claim, "reject")}>拒绝提议</Button></div></div> : <Button tone="quiet" className="mt-4 min-h-8 px-3 py-1.5 text-[11px]" onClick={() => onStart(claim.id)}>打开复核</Button>}</div>)}</div> : <p className="mt-5 text-sm text-slate-500">当前没有待复核事实。</p>}</div>;
}

function claimSummary(claim: Claim) {
  if (claim.kind === "test_result") return `${claim.value.product_model} · ${claim.value.attribute} ${claim.value.value}${claim.value.unit} · ${claim.value.conditions}`;
  if (claim.kind === "product_spec") return `${claim.value.attribute}：${claim.value.value}${claim.value.unit ?? ""}`;
  if (claim.kind === "legal_identifier") return `${claim.value.scheme} · ${claim.value.identifier}`;
  if (claim.kind === "certification") return `${claim.value.scheme} · ${claim.value.certificate_reference}`;
  return `${claim.value.reference_id} · ${claim.value.quantity}${claim.value.unit}`;
}

function EvidenceDrawer({ evidence, loading, error, onClose }: { evidence: Evidence | null; loading: boolean; error: string | null; onClose: () => void }) {
  return <div className="fixed inset-0 z-40 bg-black/45 backdrop-blur-sm" onClick={onClose}><aside role="dialog" aria-modal="true" aria-label="原文与解释" className="scrollbar-thin absolute inset-y-0 right-0 w-full max-w-xl overflow-y-auto border-l border-white/10 bg-[#0b1b1d] p-6 shadow-2xl shadow-black/50 sm:p-8" onClick={(event) => event.stopPropagation()}><div className="flex items-start justify-between gap-4"><h2 className="text-xl font-semibold text-white">原文与解释</h2><button onClick={onClose} className="text-slate-500 hover:text-slate-100" aria-label="关闭证据"><Icon name="close" size={19} /></button></div>{loading ? <div className="mt-10"><LoadingBlock lines={6} /></div> : error ? <div className="mt-8"><ErrorState message={error} /></div> : evidence ? <div className="mt-8 space-y-5"><div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-5"><div className="flex items-center justify-between gap-3"><span className="text-xs font-semibold text-slate-300">原始摘录</span><StatusPill tone={evidence.highlight_verified ? "good" : "warn"}>{evidence.highlight_verified ? "定位已验证" : "定位待验证"}</StatusPill></div><blockquote className="mt-4 border-l-2 border-teal-300/50 pl-4 text-sm leading-7 text-slate-100">{evidence.quote ?? "原文摘录未提供。"}</blockquote>{evidence.page_index !== null && evidence.page_index !== undefined ? <p className="mt-4 text-[11px] text-slate-600">第 {evidence.page_index + 1} 页 · {evidence.locator ?? "位置未提供"}</p> : null}</div><div className="rounded-2xl border border-teal-200/12 bg-teal-300/6 p-5"><p className="text-xs font-semibold text-teal-100/75">中文解释</p><p className="mt-3 text-sm leading-7 text-teal-50/90">{evidence.translation_zh ?? evidence.summary ?? "暂无中文解释，保留原文供复核。"}</p></div></div> : null}</aside></div>;
}
