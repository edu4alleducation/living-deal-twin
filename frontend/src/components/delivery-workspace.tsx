"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";

import { useSession } from "@/components/app-shell";
import { Button, ErrorState, fieldClass, Icon, LoadingBlock, StatusPill } from "@/components/ui";
import type { components } from "@/lib/generated/api";
import { ApiError, productApi } from "@/lib/product-api/client";
import styles from "./delivery-workspace.module.css";

type Schemas = components["schemas"];
type Slot = Schemas["TestSlot"];
type Order = Schemas["ScheduledOrder"];
type Plan = Schemas["DeliveryInputs"];
type Schedule = Schemas["SharedSchedule"];
type Case = Schemas["DeliveryCase"];

const dates = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});
const localDates = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});
const shortDate = (value?: string | null) => value ? dates.format(new Date(value)) : "待安排";
const localDate = (value?: string) => value ? localDates.format(new Date(value)).replace(" ", "T") : "";
const fromLocal = (value: FormDataEntryValue | null) => `${value}:00+08:00`;
const errorText = (error: unknown) => error instanceof ApiError ? error.message : "暂时无法更新，请重试。";
const hourMs = 60 * 60 * 1000;

function transitArrival(departure: FormDataEntryValue | null, transit: FormDataEntryValue | null) {
  const hours = Number(transit);
  if (hours <= 0) return undefined;
  const arrival = new Date(Date.parse(fromLocal(departure)) + hours * hourMs);
  return Number.isFinite(arrival.getTime()) ? arrival.toISOString() : undefined;
}

export function useSchedule(enabled = true) {
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [error, setError] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let busy = false;
    async function read() {
      if (busy) return;
      busy = true;
      try {
        const value = await productApi.getSchedule();
        if (active) {
          setSchedule(value);
          setError("");
        }
      } catch (reason) {
        if (active) setError(errorText(reason));
      } finally {
        busy = false;
      }
    }
    void read();
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void read();
    }, 30000);
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [enabled, reloadToken]);
  return { schedule, setSchedule, error, retry: () => setReloadToken(value => value + 1) };
}

export function useDeliveryCase(dealId: string, revision: number | undefined, enabled: boolean) {
  const [data, setData] = useState<Case | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const loaded = useRef<{ dealId: string; revision: number; attempt: number } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    // A deep link can start this read before the independent deal read finishes.
    // Avoid refetching the same revision when that read catches up.
    if (revision !== undefined && loaded.current?.dealId === dealId && loaded.current.revision >= revision && loaded.current.attempt === retry) return;
    let current = true;
    productApi.getDelivery(dealId).then(result => {
      if (!current) return;
      loaded.current = { dealId, revision: result.revision, attempt: retry };
      setData(previous => previous && previous.revision > result.revision ? previous : result);
      setError("");
    }).catch(reason => {
      if (current) setError(errorText(reason));
    });
    return () => { current = false; };
  }, [dealId, enabled, revision, retry]);
  return { data, setData, error, retry: () => setRetry(value => value + 1) };
}

export function DeliveryWorkflow({ dealId, state, onTransition, onEvidence }: {
  dealId: string; state: ReturnType<typeof useDeliveryCase>; onTransition: (phase: Case["phase"]) => void;
  onEvidence: (id: string) => void;
}) {
  const { session } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [rejectionReason, setRejectionReason] = useState("");
  const [riskReason, setRiskReason] = useState("");
  const [buyerReply, setBuyerReply] = useState("");
  const tradeSection = useRef<HTMLElement>(null);
  const hasTradeReviews = Boolean(state.data?.trade_reviews?.length);
  useEffect(() => {
    if (hasTradeReviews && new URLSearchParams(window.location.search).get("view") === "trade") {
      tradeSection.current?.scrollIntoView({ block: "start" });
    }
  }, [hasTradeReviews]);
  const { data, setData, retry } = state;
  if (!data) return state.error ? <p role="alert">{state.error}</p> : null;
  const canWrite = session?.capabilities.includes("deal_write");

  async function advance(decision: Schemas["QuoteDecision"]["decision"]) {
    if (!data || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await productApi.decideDelivery(dealId, {
        base_revision: data.revision,
        decision,
        reason: decision === "reject_deal" ? rejectionReason.trim() :
          decision === "confirm_buyer" ? buyerReply.trim() || undefined : undefined,
      });
      setData(result);
      onTransition(result.phase);
    } catch (reason) {
      setError(errorText(reason));
      retry();
    } finally {
      setBusy(false);
    }
  }

  async function acceptRisk() {
    if (!data?.waivable_risk || busy || !riskReason.trim()) return;
    setBusy(true);
    setError("");
    try {
      setData(await productApi.acceptDeliveryRisk(dealId, {
        base_revision: data.revision, finding_id: data.waivable_risk, reason: riskReason.trim(),
      }));
      setRiskReason("");
      onTransition("review");
    } catch (reason) {
      setError(errorText(reason));
      retry();
    } finally {
      setBusy(false);
    }
  }

  return <section ref={tradeSection} className={`${styles.workspace} ${styles.quoteWorkflow} glass-panel my-5 scroll-mt-24 space-y-4 rounded-2xl p-4 sm:p-5`} aria-label="报价与交付">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-base font-semibold text-white">{data.phase === "ongoing" ? "报价记录" : "报价审批"}</h2>
        <StatusPill tone={data.blockers.length || data.exceptions?.length || data.phase === "rejected" ? "warn" : "good"}>
          {data.phase === "rejected" ? "已拒绝" : data.screening_hold ? "暂停报价" :
            data.phase === "ongoing" ? data.exceptions?.length ? "需重新核对" : "履约中" :
            data.phase === "awaiting_buyer" ? "待买方确认" : data.blockers.length ? "待核验" : "文件已齐 · 待审批"}
        </StatusPill>
      </div>
      {canWrite && data.phase !== "rejected" && data.phase !== "ongoing" ? <div className="flex flex-wrap gap-2">
        <Button disabled={busy || data.blockers.length > 0}
          onClick={() => void advance(data.phase === "review" ? "approve_quote" : "confirm_buyer")}>
          {data.phase === "review" ? "批准报价" : "确认买方已接受"}
        </Button>
        {data.screening_hold && !rejecting ? <Button tone="quiet" disabled={busy} onClick={() => setRejecting(true)}>
          拒绝商机
        </Button> : null}
      </div> : null}
    </div>
    {data.screening_hold ? <p className="text-sm text-amber-100">请在「风险」中核对 OpenSanctions 筛查记录。</p> : null}
    {data.record.rejected?.text ? <p className="text-sm text-slate-200">{data.record.rejected.text}</p> : null}
    {canWrite && data.phase === "awaiting_buyer" ? <label className="block text-sm">
      买方回复或沟通记录（选填）
      <input className={fieldClass()} maxLength={500} value={buyerReply}
        onChange={event => setBuyerReply(event.target.value)} />
    </label> : null}
    {data.record.order?.text ? <p className="text-sm">{data.record.order.text}</p> : null}
    {data.phase === "ongoing" && data.qa_owner && !data.record.inputs ?
      <p className="text-sm">验收交接 · {data.qa_owner} 请确认可用时段，再填写交付条件。</p> : null}
    {rejecting && canWrite && data.phase !== "rejected" ? <form className="space-y-3"
      onSubmit={event => { event.preventDefault(); void advance("reject_deal"); }}>
      <label className="block space-y-1 text-sm">
        <span>拒绝原因</span>
        <textarea className={fieldClass()} rows={2} required maxLength={500}
          value={rejectionReason} onChange={event => setRejectionReason(event.target.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || !rejectionReason.trim()}>确认拒绝</Button>
        <Button tone="quiet" type="button" disabled={busy} onClick={() => setRejecting(false)}>取消</Button>
      </div>
    </form> : null}
    {data.blockers.length ? <ul className="list-disc space-y-1 pl-5 text-sm text-amber-200/90">
      {data.blockers.map(item => <li key={item}>{item}</li>)}
    </ul> : null}
    {data.exceptions?.length ? <ul className="list-disc space-y-1 pl-5 text-sm text-amber-200/90">
      {data.exceptions.map(item => <li key={item}>{item}</li>)}
    </ul> : null}
    {session?.role === "owner" && data.waivable_risk ? <details className="rounded-xl border border-amber-200/20 p-3 text-sm">
      <summary>记录已评估的负面新闻风险</summary>
      <form className="mt-2 grid gap-2" onSubmit={(event) => { event.preventDefault(); void acceptRisk(); }}>
        <label>说明接受此风险的原因
          <textarea className={fieldClass()} maxLength={500} value={riskReason} rows={2}
            onChange={(event) => setRiskReason(event.target.value)} />
        </label>
        <div><Button type="submit" tone="quiet" disabled={busy || !riskReason.trim()}>记录风险处置</Button></div>
      </form>
    </details> : null}
    {canWrite ? data.trade_reviews?.map(item => (
      <TradeEvidenceForm key={item.key} item={item} dealId={dealId} revision={data.revision}
        canReview={session?.role === "owner" || session?.user.id === data.trade_reviewer_id}
        onEvidence={onEvidence} onChange={result => { setData(result); onTransition(result.phase); }} />
    )) : null}
    {data.packet ? <QuotePacket packet={data.packet} onEvidence={onEvidence} /> : null}
    {data.record.quote_history?.map((packet) =>
      <QuotePacket key={packet.revision} packet={packet} historical onEvidence={onEvidence} />
    )}
    {error ? <p className="text-sm text-rose-200" role="alert">{error}</p> : null}
  </section>;
}

function TradeEvidenceForm({ item, dealId, revision, canReview, onEvidence, onChange }: {
  item: Schemas["TradeReviewItem"];
  dealId: string;
  revision: number;
  canReview: boolean;
  onEvidence: (id: string) => void;
  onChange: (result: Case) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const [reason, setReason] = useState("");
  const [expires, setExpires] = useState("");
  const label = item.key === "market_export" ? "出口贸易资料" : "进口贸易资料";
  const documentId = item.document_id;

  async function run(action: () => Promise<Case>) {
    setError("");
    setBusy(true);
    try {
      onChange(await action());
      setReason("");
      setCode("");
      setExpires("");
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  function decide(decision: "accept" | "reject") {
    if (!documentId || busy || !reason.trim()) return;
    void run(() => productApi.decideTradeEvidence(dealId, item.key, {
      base_revision: revision, document_id: documentId, decision, reason: reason.trim(),
      commodity_code: decision === "accept" ? code.trim() : undefined,
      valid_until: decision === "accept" && expires ? `${expires}T23:59:59+08:00` : undefined,
    }));
  }

  return <details className="rounded-xl border border-white/15 p-3 text-sm">
    <summary className="cursor-pointer font-medium">{label} · {documentId ? "待复核" :
      item.status === "met" ? "已核对" : item.status === "not_met" ? "未通过" : "待补充"}</summary>
    <label className="mt-2 block">上传{label} PDF
      <input className="mt-1 block max-w-full" type="file" accept=".pdf,application/pdf" disabled={busy}
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void run(() => productApi.submitTradeEvidence(dealId, item.key, revision, file));
        }} />
    </label>
    {documentId ? <button type="button" className="mt-2 text-teal-200 underline"
      onClick={() => onEvidence(documentId)}>{item.filename || "查看待复核资料"}</button> : null}
    {documentId && canReview ? <form className="mt-2 grid gap-2"
      onSubmit={event => { event.preventDefault(); decide("accept"); }}>
      <label>资料中的 HS 或商品编码
        <input className={fieldClass()} maxLength={24} value={code} onChange={event => setCode(event.target.value)} />
      </label>
      <label>核对依据与结论
        <textarea className={fieldClass()} rows={2} maxLength={500} value={reason}
          placeholder="记录商品、适用范围、限制或许可证，以及核对依据"
          onChange={event => setReason(event.target.value)} />
      </label>
      <label>有效期（选填，北京时间）
        <input className={fieldClass()} type="date" value={expires} onChange={event => setExpires(event.target.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || !reason.trim() || !code.trim()}>复核通过</Button>
        <Button type="button" tone="quiet" disabled={busy || !reason.trim()} onClick={() => decide("reject")}>复核未通过</Button>
      </div>
    </form> : null}
    {busy ? <p role="status">正在提交…</p> : null}
    {error ? <p role="alert" className="mt-2 text-rose-200">{error}</p> : null}
  </details>;
}

function QuotePacket({ packet, historical = false, onEvidence }: {
  packet: Schemas["QuotePacket"]; historical?: boolean; onEvidence: (id: string) => void;
}) {
  const [copied, setCopied] = useState("");
  async function copy(text: string, language: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(`已复制${language}草稿。`);
    } catch {
      setCopied("无法自动复制，请选中草稿复制。");
    }
  }
  return <details className="rounded-xl border border-white/15 p-3">
    <summary className="cursor-pointer font-medium">{historical ? "已批准的历史核对记录" : "报价前核对"} · 第 {packet.revision} 版</summary>
    <ul className="mt-3 grid gap-3 text-sm">
      {packet.items.map((item, index) => <li key={index} className="space-y-1">
        <div>{item.status === "met" ? "✅" : item.status === "not_applicable" ? "—" : "⚠️"} {item.label}</div>
        {item.assignee_name ? <p className="text-slate-300">负责人 · {item.assignee_name}</p> : null}
        <p className="text-slate-300">{item.explanation}</p>
        {item.exception ? <p className="text-amber-200">已接受的风险 · {item.exception}</p> : null}
        {item.evidence_ids.map((id, evidenceIndex) => <button type="button" key={id} onClick={() => onEvidence(id)}
          className="mr-3 text-xs text-teal-200 underline">来源 {evidenceIndex + 1}</button>)}
      </li>)}
    </ul>
    {[["中文", packet.questions_zh], ["英文", packet.questions_en], ["德文", packet.questions_de]].map(([language, text]) => text ?
      <div key={language} className="mt-3 whitespace-pre-wrap rounded-lg bg-white/5 p-3 text-sm">
        <p>{text}</p>
        <Button type="button" tone="quiet" onClick={() => void copy(text, language || "")}>复制{language}草稿</Button>
      </div> : null)}
    {copied ? <p role="status" className="mt-2 text-sm">{copied}</p> : null}
  </details>;
}

function TimelineEntry({ children, completed = false, current = false }: {
  children: ReactNode; completed?: boolean; current?: boolean;
}) {
  return <li className={`${styles.timelineEntry} ${current ? styles.currentEntry : ""}`}>
    <span aria-hidden="true" className={`${styles.timelineMarker} ${completed ? styles.completedMarker : ""}`} />
    {children}
  </li>;
}

function durationLabel(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return [hours ? `${hours} 小时` : "", remainder ? `${remainder} 分钟` : ""].filter(Boolean).join(" ");
}

function buyerTime(value: string, zone?: string | null) {
  if (!zone) return null;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: zone, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
    timeZoneName: "short", hourCycle: "h23",
  }).format(new Date(value));
}

function latenessLabel(seconds: number) {
  return `预计晚到 ${durationLabel(Math.ceil(seconds / 60))}`;
}

function ZhihuRecoverySources({ leads }: { leads?: Schemas["RecoveryLead"][] }) {
  if (!leads?.length) return null;
  return <details className="text-sm">
    <summary className="cursor-pointer font-semibold text-teal-100">知乎调研建议</summary>
    <ul className="mt-2 space-y-2">{leads.map(lead => <li key={lead.action}>
      <p>{lead.action}</p>
      <a href={lead.url} target="_blank" rel="noreferrer" className="text-teal-200 underline">{lead.title}</a>
    </li>)}</ul>
  </details>;
}

export function DeliveryTimeline({ order, error, refresh, onShowCalendar }: {
  order?: Order;
  error: string;
  refresh: () => Promise<void>;
  onShowCalendar?: () => void;
}) {
  const { session } = useSession();
  const [editing, setEditing] = useState<boolean | null>(null);
  if (!order) return <div className="p-6">{error ? <ErrorState message={error} /> : <LoadingBlock lines={4} />}</div>;
  const { assignment, record } = order;
  const awaitingReplacement = assignment?.mode === "remote_pending" || assignment?.mode === "remote_declined";
  const currentSlot = assignment?.slot ?? order.infeasible_slot;
  const currentHeld = awaitingReplacement || Boolean(order.infeasible_slot);
  const currentLabel = currentHeld ? "原时段暂留" : assignment?.mode === "remote" ? "视频验收" : assignment ? "工厂验收" : "待安排";
  const currentStatus = awaitingReplacement ? "待重新确认" : order.infeasible_slot ? "待改期" : assignment ? "已确认" : "待安排";
  const canWrite = session?.capabilities.includes("deal_write");
  const editPlan = canWrite && (editing ?? !record.inputs);
  const changes = record.reschedules ?? [];
  const activity = changes.map(change => ({
    at: change.receipt.at,
    body: <div className={styles.historyChange}>
      <div className={styles.historyChangeHeader}>
        <time dateTime={change.receipt.at} className={styles.historyTime}>{shortDate(change.receipt.at)}</time>
        <span className={styles.historyChangeType}>验收改期</span>
        <StatusPill tone="good">已确认</StatusPill>
      </div>
      <div className={styles.historyRoute} aria-label="原时段与新时段">
        <span><span className={styles.historyRouteLabel}>原</span><del>{shortDate(change.previous.start)}</del></span>
        <span aria-hidden="true" className={styles.historyArrow}>→</span>
        <span><span className={styles.historyRouteLabel}>新</span><time dateTime={change.confirmed.start}>{shortDate(change.confirmed.start)}</time></span>
      </div>
      {change.disruption?.reported.text ? <p className={styles.historyNote}>改期原因 · {change.disruption.reported.text}</p> : null}
      {change.receipt.text ? <p className={styles.historyNote}>{change.receipt.message_id ? "飞书" : "网页"}确认 · {change.receipt.text}</p> : null}
      <ZhihuRecoverySources leads={change.disruption?.leads} />
    </div>,
  }));
  const disruption = record.disruption;
  for (const restoration of record.onsite_restorations ?? []) activity.push({
    at: restoration.receipt.at,
    body: <div className={styles.historyChange}>
      <div className={styles.historyChangeHeader}>
        <time dateTime={restoration.receipt.at} className={styles.historyTime}>{shortDate(restoration.receipt.at)}</time>
        <span className={styles.historyChangeType}>现场验收已恢复</span>
      </div>
      <p className={styles.historyNote}>按原时段 {shortDate(restoration.disruption.slot.start)} 现场验收。</p>
      {restoration.receipt.message_id && restoration.receipt.text ? <details className={styles.historySource}>
        <summary>飞书原文</summary>
        <p>{restoration.receipt.text}</p>
      </details> : null}
    </div>,
  });
  if (disruption) activity.push({
    at: disruption.reported.at,
    body: <div className={styles.historyChange}>
      <div className={styles.historyChangeHeader}>
        <time dateTime={disruption.reported.at} className={styles.historyTime}>{shortDate(disruption.reported.at)}</time>
        <span className={styles.historyChangeType}>买方验收员无法到场</span>
      </div>
      {disruption.reported.text ? <details className="text-xs text-slate-300">
        <summary className="cursor-pointer text-teal-200">飞书原文</summary>
        <p className="mt-1">{disruption.reported.text}</p>
      </details> : null}
    </div>,
  });
  activity.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return <section className={styles.workspace} aria-labelledby="delivery-timeline-heading">
    <header className="flex flex-wrap items-center gap-3 border-b border-teal-200/15 bg-teal-100/[.03] px-5 py-4">
      <Icon name="activity" size={21} />
      <h2 id="delivery-timeline-heading" className="text-xl font-semibold text-white">交付时间线</h2>
      {!record.inputs ? <StatusPill tone="warn">待填写交付条件</StatusPill> : null}
      {!awaitingReplacement && assignment?.lateness_seconds ? <StatusPill tone="warn">{latenessLabel(assignment.lateness_seconds)}</StatusPill> : null}
      {awaitingReplacement ? <StatusPill tone="warn">验收待重新确认</StatusPill> : null}
      {order.infeasible_slot ? <StatusPill tone="warn">原时段已不满足交付条件</StatusPill> : null}
    </header>
    <div className={styles.timelineBody}>
      <ol className={styles.timeline}>
        <TimelineEntry completed><div className={styles.timelineLine}><span className={styles.timelineLabel}>订单</span><span className={styles.timelineValue}>{shortDate(record.order?.at)} · 已确认</span></div></TimelineEntry>
        {record.inputs ? <>
          <TimelineEntry completed current>
            <div className={styles.currentBlock}>
              <div className={styles.currentHeader}>
                <span className={styles.currentLabel}>当前安排</span>
                <StatusPill tone={currentStatus === "已确认" ? "good" : "warn"}>{currentStatus}</StatusPill>
              </div>
              <p className={styles.currentValue}>{currentLabel} · {shortDate(currentSlot?.start)}</p>
              {currentHeld ? <p className={styles.currentMeta}>到货期限 · {shortDate(record.inputs.due_at)}</p> : null}
              {!currentHeld && assignment ? <div className={styles.currentMeta}>
                <span>截货 {shortDate(assignment.freight.cutoff)}</span>
                <span>计划发运 {shortDate(assignment.freight.departure)}</span>
                {record.inputs.buyer_timezone ? <span>买方当地时间 {buyerTime(assignment.slot.start, record.inputs.buyer_timezone)}</span> : null}
              </div> : null}
            </div>
          </TimelineEntry>
          {!awaitingReplacement ? <TimelineEntry>
            <div className={styles.timelineLine}><span className={styles.timelineLabel}>预计到货</span><span className={styles.timelineValue}>{shortDate(assignment?.freight.arrival)}</span></div>
            <p className={styles.timelineMeta}>买方期限 · {shortDate(record.inputs.due_at)}</p>
          </TimelineEntry> : null}
        </> : null}
        {activity.length ? <TimelineEntry>
          <details className={styles.historyDetails}>
            <summary className={styles.historySummary}>
              <span>历史变更</span><span className={styles.historyCount}>{activity.length} 条记录</span>
            </summary>
            <div className={styles.historyList}>
              {[...activity].reverse().map((item, index) => <div key={`${item.at}-${index}`} className={styles.historyItem}>{item.body}</div>)}
            </div>
          </details>
        </TimelineEntry> : null}
      </ol>
      {!record.inputs ? <p className="mb-3 text-sm text-slate-300">填写验收、到货期限和运输时间后，即可计算本单排程。</p> : null}
      {editPlan ? <PlanEditor order={order} close={() => setEditing(false)} refresh={refresh} /> : null}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-teal-200">
        {canWrite && !editPlan ? <Button tone="quiet" onClick={() => setEditing(true)}>
          {record.inputs ? "编辑交付条件" : "填写交付条件"}
        </Button> : null}
        {record.inputs ? <a href="#shared-bench-calendar" onClick={() => onShowCalendar?.()} className="ml-auto font-semibold hover:underline">
          {awaitingReplacement ? "比较验收方案 ↓" : "查看共享排程 ↓"}
        </a> : null}
      </div>
      {record.inputs && !assignment ? <p className="mt-3 text-sm text-slate-300">
        {order.infeasible_slot ? <>原时段 {shortDate(order.infeasible_slot.start)} 暂留。请在下方确认一个符合新条件的时段。</>
          : <>暂无匹配时段。可在<Link href="/schedule" className="text-teal-200 underline">完整排程</Link>中补充或调整验收时段。</>}
      </p> : null}
    </div>
  </section>;
}

const benchDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
});
const benchTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const dayName = new Intl.DateTimeFormat("zh-CN", { timeZone: "UTC", weekday: "short", month: "2-digit", day: "2-digit" });

function weekOf(date: string) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  return day.toISOString().slice(0, 10);
}

function ArrivalImpact({ plan, dueAt }: { plan: Schemas["Assignment"]; dueAt?: string }) {
  const earlyMs = dueAt ? Date.parse(dueAt) - Date.parse(plan.freight.arrival) : 0;
  const earlyMinutes = Math.floor(earlyMs / (hourMs / 60));
  const impact = plan.lateness_seconds ? latenessLabel(plan.lateness_seconds) :
    earlyMs > 0 ? `预计提前${earlyMinutes ? ` ${durationLabel(earlyMinutes)}` : "不到 1 分钟"}` : "预计按时";
  return <span className={plan.lateness_seconds ? "text-amber-200" : "text-emerald-200"}>
    {shortDate(plan.freight.arrival)} 到货 · {impact}
    {plan.freight.cost ? ` · 额外运费 €${plan.freight.cost}` : ""}
  </span>;
}

type RecoveryView = "current" | "video" | "local" | "onsite";

function compareRecoveryPlans(a: Schemas["Assignment"], b: Schemas["Assignment"]) {
  return Date.parse(a.freight.arrival) - Date.parse(b.freight.arrival) ||
    Date.parse(a.test_end) - Date.parse(b.test_end) || a.freight.cost - b.freight.cost;
}

export function SharedBenchCalendar({ schedule, dealId, onSelectCurrent, onUpdate }: {
  schedule: Schedule; dealId: string; onSelectCurrent: () => void; onUpdate: (value: Schedule) => void;
}) {
  const { session } = useSession();
  const [view, setView] = useState<RecoveryView | null>(null);
  const [targetStarts, setTargetStarts] = useState({ onsite: "", local: "" });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const focus = schedule.orders.find(order => order.deal_id === dealId);
  const assignment = focus?.assignment;
  const currentSlot = assignment?.slot ?? focus?.infeasible_slot;
  const disruption = focus?.record.disruption;
  const restoration = focus?.record.onsite_restorations?.at(-1);
  const videoDeclined = Boolean(disruption?.buyer_video_declined);
  const qaBlocked = Boolean(disruption?.qa_blocked?.time || disruption?.qa_blocked?.video);
  const awaitingReplacement = assignment?.mode === "remote_pending" || assignment?.mode === "remote_declined";
  const windows = focus?.recovery_windows ?? [];
  const videoSource = disruption?.leads?.find(lead => lead.technique === "video");
  const localSource = disruption?.leads?.find(lead => lead.technique === "local_representative");
  const otherSources = disruption?.leads?.filter(lead => !lead.technique);
  const preferredView = view ?? (videoDeclined ? "onsite" : "current");
  const activeView = disruption && assignment && (preferredView !== "local" || localSource)
    ? videoDeclined && preferredView === "video" ? "onsite" : preferredView
    : "current";
  const moving = activeView === "onsite" || activeView === "local";
  const defaultWindow = windows.flatMap(window => window.assignment ? [{ ...window, assignment: window.assignment }] : [])
    .sort((a, b) => compareRecoveryPlans(a.assignment, b.assignment))[0];
  const selectedOnsite = windows.find(window => window.slot.start === targetStarts.onsite);
  const recommended = !videoDeclined && !qaBlocked && assignment && selectedOnsite
    ? selectedOnsite.assignment && compareRecoveryPlans(selectedOnsite.assignment, assignment) < 0 ? "onsite" : "video"
    : focus?.recommended_recovery;
  const originalWindow = assignment ? { slot: assignment.slot, assignment, occupied_by: null } : undefined;
  const selectableWindows = windows.filter(window => window.assignment || window.occupied_by);
  const options = activeView === "local" && originalWindow ? [originalWindow, ...selectableWindows] : selectableWindows;
  const target = moving ? options.find(window => window.slot.start === targetStarts[activeView]) ??
    (activeView === "local" ? originalWindow : defaultWindow ?? options[0]) : undefined;
  const preview = moving ? target?.assignment : activeView === "video" ? assignment : undefined;
  const occupied = reservedOrdersByStart(schedule);
  const canWrite = session?.capabilities.includes("deal_write");

  async function recordDecision(decision: Schemas["RecoveryDecision"]["decision"]) {
    if (!focus || !currentSlot || busy) return;
    const replacement = focus.infeasible_slot ? selectedOnsite ?? defaultWindow : target;
    if (decision === "reschedule" && (!replacement?.assignment || (!focus.infeasible_slot && activeView !== "onsite"))) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const updated = await productApi.decideRecovery(dealId, {
        base_revision: focus.revision, decision, current_start: currentSlot.start,
        new_start: decision === "reschedule" ? replacement?.slot.start : null,
      });
      onUpdate(updated);
      if (decision === "reschedule" || decision === "restore_onsite") {
        setTargetStarts({ onsite: "", local: "" });
        setView("current");
        setNotice(decision === "restore_onsite" ? "现场验收已恢复。" : "验收改期已确认。");
      } else if (decision === "decline_video") {
        setView("onsite");
        setNotice("已记录买方拒绝视频验收。");
      } else {
        if (decision === "reopen_video") setView("video");
        const mode = updated.orders.find(order => order.deal_id === dealId)?.assignment?.mode;
        setNotice(mode === "remote" ? "视频验收已确认。" : "已记录本方确认。");
      }
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  const changes = focus?.record.reschedules ?? [];
  const lastChange = changes.at(-1);
  const previous = lastChange?.previous.start;
  const days = new Set(schedule.slots.map(slot => benchDay.format(new Date(slot.start))));
  if (previous) days.add(benchDay.format(new Date(previous)));
  const weeks = [...new Set([...days].map(weekOf))].sort();

  return <section id="shared-bench-calendar" aria-labelledby="shared-bench-heading" className={`${styles.workspace} glass-panel mt-6 scroll-mt-6 rounded-2xl p-4 sm:p-6`}>
    <header className="mb-4 flex flex-wrap items-center gap-3">
      <Icon name="activity" size={21} />
      <h2 id="shared-bench-heading" className="text-lg font-semibold text-white">共享验收排程</h2>
      <span className="text-xs text-slate-300">北京时间</span>
      <Link href="/schedule" className="ml-auto text-sm text-teal-200 hover:underline">查看完整排程 →</Link>
    </header>
    {focus?.infeasible_slot ? <div className="mb-5 grid gap-3 rounded-xl border border-amber-200/25 p-4">
      <h3 className="font-semibold text-amber-100">原验收时段已不可行 · {shortDate(focus.infeasible_slot.start)}</h3>
      {defaultWindow ? <label>选择新的现场验收时段
        <select className={fieldClass()} value={selectedOnsite?.slot.start ?? defaultWindow.slot.start}
          onChange={(event) => setTargetStarts({ ...targetStarts, onsite: event.target.value })}>
          {windows.filter((window) => window.assignment).map((window) => <option key={window.slot.start} value={window.slot.start}>
            {shortDate(window.slot.start)}{focus.record.inputs?.buyer_timezone ? ` · 买方当地 ${buyerTime(window.slot.start, focus.record.inputs.buyer_timezone)}` : ""} · 预计到货 {shortDate(window.assignment?.freight.arrival)}
          </option>)}
        </select>
      </label> : <p>当前没有符合交付条件的时段。请检查共享排程或运输条件。</p>}
      {canWrite && defaultWindow ? <Button disabled={busy} onClick={() => void recordDecision("reschedule")}>买方及质检已同意，确认改期</Button> : null}
    </div> : null}
    {disruption && assignment ? <div className="mb-5 space-y-4">
      {awaitingReplacement ? <div className="space-y-1 border-l-2 border-amber-300 pl-3">
        <h3 className="text-base font-semibold text-amber-100">{videoDeclined ? "买方已拒绝视频验收" : "现场验收无法进行，待确认新方案"}</h3>
        <p className="text-sm text-slate-300">{videoDeclined
          ? "原时段暂保留，待双方确认新的验收方案。"
          : "买方验收员无法到场，原时段先保留以便改用视频。"}
          {focus?.record.inputs ? ` 到货期限 ${shortDate(focus.record.inputs.due_at)}。` : ""}
        </p>
      </div> : null}
      <div className="flex flex-wrap gap-2" role="group" aria-label="排程方案">
        {([
          ["current", "原排程"],
          ...(!videoDeclined ? [["video", "视频验收"]] as const : []),
          ...(localSource ? [["local", "委托现场代表"]] as const : []),
          ["onsite", "改期现场验收"],
        ] as const).map(([key, label]) => {
          const source = key === "video" ? videoSource : key === "local" ? localSource : undefined;
          return <span key={key} className={`inline-flex items-stretch ${source ? "rounded-xl border border-sky-200/20" : ""}`}>
            <Button tone={activeView === key ? "default" : "quiet"} className={source ? "rounded-r-none border-0" : ""}
              aria-pressed={activeView === key} onClick={() => { setView(key); setError(""); setNotice(""); }}>
              {label}
              {key === "video" && assignment.mode === "remote" ? <StatusPill tone="good">已确认</StatusPill> :
                awaitingReplacement && recommended === key ? <StatusPill tone="good">推荐</StatusPill> : null}
            </Button>
            {source ? <a href={source.url} target="_blank" rel="noreferrer" title={source.title}
              aria-label={`${label} · 知乎调研`}
              className="inline-flex min-w-9 items-center justify-center rounded-r-xl border-l border-sky-200/20 bg-sky-300/[.06] px-2 hover:bg-sky-300/15">
              <Image src="/artwork/sources/zhihu.png" width={20} height={20} alt="" className="rounded" unoptimized />
            </a> : null}
          </span>;
        })}
      </div>
      {canWrite && activeView === "current" ? <Button tone="quiet" disabled={busy}
        onClick={() => void recordDecision("restore_onsite")}>
        {awaitingReplacement ? "验收员可到场，恢复现场验收" : "双方已同意改回现场验收"}
      </Button> : null}
      {canWrite && videoDeclined ? <Button tone="quiet" disabled={busy} onClick={() => void recordDecision("reopen_video")}>
        记录买方改为接受视频验收
      </Button> : null}
      {disruption.research_status === "pending" || disruption.research_status === "unavailable" ||
        (disruption.research_status === "ready" && !disruption.leads?.length) ?
        <p role="status" className="text-xs text-slate-300">
          {disruption.research_status === "pending" ? "知乎调研中 · 结果会自动显示" :
            disruption.research_status === "unavailable" ? "知乎调研暂不可用" : "知乎暂未找到相关建议"}
        </p> : null}
      <ZhihuRecoverySources leads={otherSources} />
      {activeView !== "current" ? <div className="space-y-3 rounded-xl border border-white/10 bg-white/[.025] p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          {preview ? <>
            <span className="font-semibold text-white">验收结束 {shortDate(preview.test_end)}</span>
            <ArrivalImpact plan={preview} dueAt={focus?.record.inputs?.due_at} />
          </> : target?.occupied_by ? <span className="font-semibold text-rose-200">时段冲突 · {target.occupied_by}</span> :
            <span className="text-slate-300">{videoDeclined && activeView === "onsite" ? "暂无可用现场验收时段" : "暂无匹配时段"}</span>}
          {awaitingReplacement && recommended === activeView && preview ?
            <span className="text-xs text-emerald-200">预计最早到货</span> : null}
        </div>
        {moving && options.length ? <div className="flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-xs text-slate-300">
            预览验收时段
            <select className={fieldClass()} value={target?.slot.start ?? ""}
              onChange={event => { setTargetStarts({ ...targetStarts, [activeView]: event.target.value }); setError(""); }}>
              {options.map(window => <option key={window.slot.start} value={window.slot.start}>
                {shortDate(window.slot.start)}{window.occupied_by ? " · 已占用" :
                  window.slot.start === assignment.slot.start ? " · 原时段" : ""}
              </option>)}
            </select>
          </label>
          {activeView === "onsite" && canWrite ? <Button disabled={busy || !preview} onClick={() => void recordDecision("reschedule")}>
            双方已同意，确认改期
          </Button> : null}
        </div> : null}
        {activeView === "local" ?
          <p className="text-xs text-amber-200">待买方授权并确认代表档期 · 到货时间为预估</p>
          : null}
        {activeView === "video" && awaitingReplacement ? <div className="flex flex-wrap items-center gap-2 text-sm">
            {([
              ["buyer", disruption.buyer, "买方已同意", "记录买方同意", "待买方同意", null, null],
              ["qa_time", disruption.qa_time ?? disruption.qa, "质检档期已确认", "确认时间", "质检档期待确认", "time", "时间无法配合"],
              ["qa_video", disruption.qa_video ?? disruption.qa, "视频见证能力已确认", "确认视频", "视频见证能力待确认", "video", "视频无法配合"],
            ] as const).map(([key, receipt, confirmed, action, pending, check, decline]) => {
              if (receipt) return <StatusPill key={key} tone="good">{confirmed}</StatusPill>;
              const blocked = check && disruption.qa_blocked?.[check];
              return <div key={key} className="flex flex-wrap items-center gap-2">
                <StatusPill tone="warn">{blocked ? decline : pending}</StatusPill>
                {canWrite ? <Button disabled={busy} onClick={() => void recordDecision(key)}>{action}</Button> : null}
                {canWrite && check && !blocked ? <Button tone="quiet" disabled={busy}
                  onClick={() => void recordDecision(check === "time" ? "decline_qa_time" : "decline_qa_video")}>{decline}</Button> : null}
              </div>;
            })}
        </div> : null}
        {activeView === "video" && canWrite ? <Button tone="quiet" disabled={busy} onClick={() => void recordDecision("decline_video")}>
          记录买方拒绝视频验收
        </Button> : null}
      </div> : null}
    </div> : null}
    {notice ? <p className="mb-3 text-sm text-emerald-200" role="status">{notice}</p> : null}
    {error ? <p className="mb-3 text-sm text-rose-200" role="alert">{error}</p> : null}
    {!weeks.length ? <p className="text-sm text-slate-300">暂无可用验收时段。</p> : null}
    {weeks.map(week => {
      const monday = new Date(`${week}T00:00:00Z`);
      const weekDates = Array.from({ length: 7 }, (_, index) => {
        const date = new Date(monday);
        date.setUTCDate(date.getUTCDate() + index);
        return date;
      });
      const columns = weekDates.filter((date, index) => index < 5 || days.has(date.toISOString().slice(0, 10)));
      return <div key={week} className="mb-3 overflow-x-auto rounded-xl border border-teal-200/20 last:mb-0">
        <div className="grid" style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(3rem, 1fr))` }}>
          {columns.map(date => {
            const day = date.toISOString().slice(0, 10);
            const slots = schedule.slots.filter(slot => benchDay.format(new Date(slot.start)) === day);
            const oldDay = previous && benchDay.format(new Date(previous)) === day;
            const oldSlotRepresented = previous && slots.some(slot => Date.parse(slot.start) === Date.parse(previous));
            return <section key={day} className="min-w-0 border-r border-teal-200/15 last:border-r-0" aria-label={dayName.format(date)}>
              <h3 className="border-b border-teal-200/20 bg-teal-200/[.04] px-1 py-2 text-center text-xs font-semibold text-white sm:text-sm">{dayName.format(date)}</h3>
              <div className="space-y-2 break-words p-1 sm:p-2">
                {slots.map(slot => {
                  const order = occupied.get(Date.parse(slot.start));
                  const current = order?.deal_id === dealId;
                  const proposed = preview && Date.parse(preview.slot.start) === Date.parse(slot.start) &&
                    (awaitingReplacement || moving);
                  const collision = moving && target?.occupied_by && target.slot.start === slot.start;
                  const released = previous && Date.parse(previous) === Date.parse(slot.start);
                  const time = benchTime.format(new Date(slot.start));
                  const proposalLabel = activeView === "video" ? "拟视频验收 · 待确认" :
                    activeView === "local" ? "拟委托现场代表 · 待核实" : "拟改期";
                  const marker = proposed ? <p className="rounded-lg border border-emerald-200/55 bg-emerald-300/15 px-2 py-1.5 text-xs font-semibold text-emerald-100">
                    {time} · {proposalLabel}
                  </p> : null;
                  if (current && awaitingReplacement) return <div key={slot.start} className="space-y-1.5">
                    <p className="rounded-lg border border-dashed border-rose-300/50 bg-rose-400/[.08] px-2 py-1.5 text-xs text-rose-100">
                      {time} · <del>原现场验收</del> · 原时段暂留
                    </p>
                    {marker}
                  </div>;
                  if (collision) return <div key={slot.start} className="rounded-lg border border-rose-300/65 bg-rose-400/15 px-2.5 py-2 text-xs text-rose-100">
                    <p className="font-semibold">{time} · 时段冲突</p>
                    <p className="mt-1 break-words">{target.occupied_by} 已占用</p>
                  </div>;
                  if (marker) return <div key={slot.start}>{marker}</div>;
                  const unusable = awaitingReplacement && windows.some(window =>
                    window.slot.start === slot.start && !window.assignment && !window.occupied_by);
                  if (!order) return <p key={slot.start} className="px-2 py-1.5 text-xs text-slate-300">
                    {time} · {released ? "原时段已释放" : unusable ? "本单不可用" : "空闲"}
                  </p>;
                  const restored = restoration && focus?.record.latest_update?.at === restoration.receipt.at;
                  const label = order.infeasible_slot ? "原时段暂留" : current ? (assignment?.mode === "remote" ? "视频验收已确认" :
                    restored ? "现场验收已恢复" : "当前安排") : "已占用";
                  return <Link key={slot.start} href={current ? "#delivery-timeline-heading" : `/twins/${order.deal_id}?view=delivery`}
                    onClick={current ? onSelectCurrent : undefined}
                    aria-current={current ? "true" : undefined}
                    className={`block rounded-lg border px-2.5 py-2 hover:brightness-125 ${current && !order.infeasible_slot ?
                      "border-teal-200/60 bg-teal-400/15 text-teal-100" : "border-amber-300/35 bg-amber-400/[.08] text-amber-100"}`}>
                    <span className="block text-xs font-semibold tabular-nums">{time} · {label}</span>
                    {!current ? <span className="mt-1 block break-words text-xs text-slate-200">{order.title}</span> : null}
                  </Link>;
                })}
                {oldDay && !oldSlotRepresented ? <p className="px-2 text-xs text-slate-300">原时段已释放</p> : null}
                {!slots.length && !oldDay ? <p className="text-center text-xs text-slate-400" aria-label="无排程">—</p> : null}
              </div>
            </section>;
          })}
        </div>
      </div>;
    })}
  </section>;
}

function Input({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid gap-1.5 text-xs text-slate-300">{label}{children}</label>;
}

function Editor({ title, onSave, onClose, children }: {
  title: string; onSave: (data: FormData) => Promise<void>; onClose: () => void; children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await onSave(data);
      onClose();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }
  return <form onSubmit={submit} className={`${styles.editor} signal-inset space-y-3 p-4`}>
    <h3 className="text-sm font-semibold">{title}<span className="ml-2 text-xs font-normal text-slate-400">北京时间</span></h3>
    <fieldset disabled={busy} className="space-y-3">
      {children}
      <div className="flex gap-2">
        <Button type="submit">保存</Button>
        <Button type="button" tone="quiet" onClick={onClose}>取消</Button>
      </div>
    </fieldset>
    {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : null}
  </form>;
}

function CalendarEditor({ slots, save, close }: {
  slots: Slot[]; save: (slots: Slot[]) => Promise<void>; close: () => void;
}) {
  const [rows, setRows] = useState<({ key: string; slot?: Slot })[]>(() =>
    slots.length ? slots.map((slot, index) => ({ key: String(index), slot })) : [{ key: "first" }],
  );
  return <Editor title="共享验收台时段" onClose={close} onSave={data => save(rows.map(({ key }) => ({
    label: String(data.get(`label-${key}`)), start: fromLocal(data.get(`start-${key}`)),
    end: fromLocal(data.get(`end-${key}`)),
  })))}>
    {rows.map(({ key, slot }) => <div key={key} className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end">
      <Input label="时段名称"><input className={fieldClass()} name={`label-${key}`} required maxLength={100} defaultValue={slot?.label} /></Input>
      <Input label="开始"><input className={fieldClass()} name={`start-${key}`} type="datetime-local" required defaultValue={localDate(slot?.start)} /></Input>
      <Input label="结束"><input className={fieldClass()} name={`end-${key}`} type="datetime-local" required defaultValue={localDate(slot?.end)} /></Input>
      <Button type="button" tone="quiet" onClick={() => setRows(values => values.filter(row => row.key !== key))}>移除</Button>
    </div>)}
    {rows.length < 8 ? <Button type="button" tone="quiet" onClick={() => setRows(values => [...values, { key: crypto.randomUUID() }])}>添加时段</Button> : null}
  </Editor>;
}

function FreightTiming({ rowKey, option }: { rowKey: string; option?: Schemas["Freight"] }) {
  const arrivalLabel = useId();
  const [departure, setDeparture] = useState(() => localDate(option?.departure));
  const [transit, setTransit] = useState(() => option
    ? String((Date.parse(option.arrival) - Date.parse(option.departure)) / hourMs) : "");
  const arrival = transitArrival(departure, transit);
  return <>
    <Input label="计划发运"><input name={`departure-${rowKey}`} type="datetime-local" required className={fieldClass()}
      value={departure} onChange={event => setDeparture(event.target.value)} /></Input>
    <Input label="预计运输时长（小时）"><input name={`transit-${rowKey}`} type="number" min={0} step="any" required className={fieldClass()}
      value={transit} onChange={event => setTransit(event.target.value)} /></Input>
    <div className="grid gap-1.5 text-xs text-slate-300">
      <span id={arrivalLabel}>预计到货</span>
      <output aria-labelledby={arrivalLabel} className="rounded-lg border border-white/10 bg-white/[.03] px-3 py-2.5 text-sm text-teal-100">
        {arrival ? shortDate(arrival) : "填写发运时间和运输时长后自动计算"}
      </output>
    </div>
  </>;
}

function PlanEditor({ order, close, refresh }: { order: Order; close: () => void; refresh: () => Promise<void> }) {
  const saved = order.record.inputs;
  const [rows, setRows] = useState(() => saved?.freight.map((option, index) => ({ key: String(index), option })) ?? [{ key: "first" }]);
  async function save(data: FormData) {
    const inputs: Plan = {
      ready_at: fromLocal(data.get("ready")), due_at: fromLocal(data.get("due")),
      buyer_timezone: String(data.get("buyer-zone") ?? "").trim() || undefined,
      test_minutes: Number(data.get("test")), release_minutes: Number(data.get("release")),
      freight: rows.map(({ key }) => {
        const departure = data.get(`departure-${key}`);
        const arrival = transitArrival(departure, data.get(`transit-${key}`));
        if (!arrival) throw new ApiError(422, "invalid_transit", "请输入有效且大于 0 的预计运输时长。");
        return {
          label: String(data.get(`freight-${key}`)), cutoff: fromLocal(data.get(`cutoff-${key}`)),
          departure: fromLocal(departure), arrival, cost: Number(data.get(`cost-${key}`)),
        };
      }),
    };
    await productApi.updateDelivery(order.deal_id, { base_revision: order.revision, inputs });
    await refresh();
  }
  return <Editor title="交付条件" onClose={close} onSave={save}>
    <div className="grid gap-2 sm:grid-cols-2">
      <Input label="可开始验收"><input name="ready" type="datetime-local" required className={fieldClass()} defaultValue={localDate(saved?.ready_at)} /></Input>
      <Input label="买方到货期限"><input name="due" type="datetime-local" required className={fieldClass()} defaultValue={localDate(saved?.due_at)} /></Input>
      <Input label="验收时长（分钟）"><input name="test" type="number" min={1} max={1440} required className={fieldClass()} defaultValue={saved?.test_minutes} /></Input>
      <Input label="验收后到可交运（分钟）"><input name="release" type="number" min={0} max={10080} required className={fieldClass()} defaultValue={saved?.release_minutes} /></Input>
    </div>
    <details>
      <summary className="text-sm text-slate-300">买方时区（可选）</summary>
      <Input label="买方当地时区"><input name="buyer-zone" placeholder="Europe/Berlin"
        maxLength={100} className={fieldClass()} defaultValue={saved?.buyer_timezone ?? ""} /></Input>
    </details>
    {rows.map(row => {
      const { key } = row;
      const option = "option" in row ? row.option : undefined;
      return <div key={key} className="grid gap-2 border-t border-white/10 pt-3 sm:grid-cols-2">
        <Input label="运输方式"><input name={`freight-${key}`} required maxLength={100} className={fieldClass()} defaultValue={option?.label} /></Input>
        <Input label="截货"><input name={`cutoff-${key}`} type="datetime-local" required className={fieldClass()} defaultValue={localDate(option?.cutoff)} /></Input>
        <FreightTiming rowKey={key} option={option} />
        <Input label="额外运费（EUR）"><input name={`cost-${key}`} type="number" min={0} className={fieldClass()} defaultValue={option?.cost ?? 0} /></Input>
        {rows.length > 1 ? <Button type="button" tone="quiet" onClick={() => setRows(values => values.filter(value => value.key !== key))}>移除</Button> : null}
      </div>;
    })}
    {rows.length < 4 ? <Button type="button" tone="quiet" onClick={() => setRows(values => [...values, { key: crypto.randomUUID() }])}>添加运输选项</Button> : null}
  </Editor>;
}

const workweekLabels = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const calendarDayCount = 28;

function shiftDay(day: string, step: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + step);
  return date.toISOString().slice(0, 10);
}

function scheduleStatus(order: Order) {
  if (order.infeasible_slot) return { label: "原时段暂留 · 待改期", tone: "warn" } as const;
  if (order.assignment?.mode === "remote_declined") return { label: "视频已拒绝 · 待改期", tone: "warn" } as const;
  if (order.assignment?.mode === "remote_pending") return { label: "验收待确认", tone: "warn" } as const;
  if (order.assignment?.lateness_seconds) return { label: latenessLabel(order.assignment.lateness_seconds), tone: "warn" } as const;
  if (order.assignment?.mode === "remote") return { label: "视频验收", tone: "good" } as const;
  return { label: "现场验收", tone: "teal" } as const;
}

function buyerLabel(title: string) {
  const separator = title.indexOf(" · ");
  return separator >= 0 ? title.slice(separator + 3).trim() || title : title;
}

function reservedOrdersByStart(schedule: Schedule) {
  return new Map(schedule.orders.flatMap(order => {
    const slot = order.assignment?.slot ?? order.infeasible_slot;
    return slot ? [[Date.parse(slot.start), order] as const] : [];
  }));
}

function DeliveryCalendar({ schedule, canWrite, refresh }: {
  schedule: Schedule; canWrite: boolean; refresh: () => Promise<void>;
}) {
  const [today] = useState(() => benchDay.format(new Date()));
  const [rangeStart, setRangeStart] = useState(() => weekOf(today));
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [editingOrder, setEditingOrder] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const days = Array.from({ length: calendarDayCount }, (_, index) => shiftDay(rangeStart, index));
  const rangeEnd = days[days.length - 1];
  const ordersByStart = reservedOrdersByStart(schedule);
  const slotsByDay = new Map<string, Slot[]>();
  for (const slot of schedule.slots) {
    const day = benchDay.format(new Date(slot.start));
    const slots = slotsByDay.get(day);
    if (slots) slots.push(slot);
    else slotsByDay.set(day, [slot]);
  }
  const selectedSlots = selectedDay ? slotsByDay.get(selectedDay) ?? [] : [];

  function openDay(day: string) {
    setSelectedDay(day);
    dialog.current?.showModal();
  }

  return <div className={styles.calendar}>
    <div className={styles.rangeHeader}>
      <h3 className="font-semibold tabular-nums text-white" aria-live="polite">{rangeStart} 至 {rangeEnd}</h3>
      <div className="flex gap-2">
        <Button tone="quiet" aria-label="前四周" onClick={() => setRangeStart(day => shiftDay(day, -calendarDayCount))}>←</Button>
        <Button tone="quiet" onClick={() => setRangeStart(weekOf(benchDay.format(new Date())))}>今天</Button>
        <Button tone="quiet" aria-label="后四周" onClick={() => setRangeStart(day => shiftDay(day, calendarDayCount))}>→</Button>
      </div>
    </div>
    <div className={`${styles.calendarGrid} overflow-x-auto rounded-xl border border-teal-200/20`}>
      <div className="grid min-w-[18rem] grid-cols-7" role="group" aria-label="四周验收日历">
        {workweekLabels.map(label => <div key={label}
          className="border-b border-teal-200/15 bg-teal-200/[.04] p-2 text-center text-xs font-medium text-teal-50">
          {label}
        </div>)}
        {days.map((day, index) => {
          const slots = slotsByDay.get(day) ?? [];
          const bookings = slots.flatMap(slot => {
            const order = ordersByStart.get(Date.parse(slot.start));
            return order ? [{ slot, order }] : [];
          });
          const available = slots.length - bookings.length;
          const held = bookings.filter(({ order }) => order.infeasible_slot).length;
          const confirmed = bookings.length - held;
          const dateLabel = dayName.format(new Date(`${day}T00:00:00Z`));
          const summary = [confirmed ? `${confirmed} 项验收` : "", held ? `${held} 个暂留时段` : "", available ? `${available} 个可用时段` : ""].filter(Boolean).join("，");
          return <button key={day} type="button" aria-current={day === today ? "date" : undefined}
            aria-haspopup="dialog" aria-label={summary ? `${dateLabel}，${summary}` : `${dateLabel}，无排程`} onClick={() => openDay(day)}
            className={`flex min-h-24 min-w-0 flex-col items-start gap-1 border-b border-r border-teal-200/10 p-1 text-left transition hover:bg-teal-200/10 focus-visible:z-10 focus-visible:outline focus-visible:outline-teal-200 sm:min-h-28 sm:p-2 ${index % 7 > 4 ? "bg-white/[.025]" : ""} ${day === today ? "bg-teal-200/[.07]" : ""}`}>
            <time dateTime={day} className={`inline-flex min-w-6 items-center justify-center rounded-md px-1 py-0.5 text-xs tabular-nums sm:text-sm ${day === today ? "bg-teal-200 text-[#0f1724]" : "text-slate-200"}`}>
              {Number(day.slice(-2))}
            </time>
            {bookings.slice(0, 2).map(({ slot, order }) => {
              const status = scheduleStatus(order);
              const buyer = buyerLabel(order.title);
              return <span key={slot.start} title={order.title} aria-label={`${order.title} · ${status.label}`}
                className={`${styles.appointmentChip} ${status.tone === "warn" ? styles.appointmentWarn : styles.appointmentGood}`}>
                <span className={styles.appointmentTime}>{benchTime.format(new Date(slot.start))}</span>
                <span className={styles.appointmentBuyer}>买方 · {buyer}</span>
              </span>;
            })}
            {bookings.length > 2 ? <span className="block text-[10px] text-slate-300">+{bookings.length - 2} 项</span> : null}
            {available ? <span className="block truncate text-[10px] text-slate-300">可用 {available}</span> : null}
          </button>;
        })}
      </div>
    </div>
    <dialog ref={dialog} aria-labelledby={titleId}
      onClose={() => { setSelectedDay(null); setEditingOrder(null); }}
      className={`${styles.dayDialog} m-auto max-h-[85dvh] w-[calc(100%_-_2rem)] max-w-xl overflow-y-auto rounded-2xl border border-teal-200/25 bg-[#111824] p-4 text-slate-100 backdrop:bg-black/65 sm:p-6`}>
      <header className="mb-4 flex items-center justify-between gap-3">
        <h3 id={titleId} className="text-lg font-semibold text-white">
          {selectedDay ? dayName.format(new Date(`${selectedDay}T00:00:00Z`)) : "时段详情"}
        </h3>
        <Button tone="quiet" onClick={() => dialog.current?.close()}>关闭</Button>
      </header>
      {!selectedSlots.length ? <p className="text-sm text-slate-300">当天没有验收时段。</p> : <ul className="space-y-2">
        {selectedSlots.map(slot => {
          const order = ordersByStart.get(Date.parse(slot.start));
          const assignment = order?.assignment;
          const status = order ? scheduleStatus(order) : { tone: "muted", label: "可用" } as const;
          return <li key={slot.start} className="signal-inset grid gap-2 rounded-xl p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold tabular-nums text-white">{benchTime.format(new Date(slot.start))}–{benchTime.format(new Date(assignment?.test_end ?? slot.end))}</span>
              <StatusPill tone={status.tone}>{status.label}</StatusPill>
            </div>
            {order ? <>
              <Link href={`/twins/${order.deal_id}?view=delivery`} className="font-medium text-teal-100 hover:underline">{order.title} →</Link>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-300">
                {assignment && assignment.mode !== "remote_declined" ? <>
                  <span>截货 {shortDate(assignment.freight.cutoff)}</span>
                  <span>{assignment.mode === "remote_pending" ? "按原时段预计到货" : "预计到货"} {shortDate(assignment.freight.arrival)}</span>
                </> : null}
                {order.record.inputs ? <span>到货期限 {shortDate(order.record.inputs.due_at)}</span> : null}
              </div>
              {canWrite && editingOrder !== order.deal_id ? <Button tone="quiet" className="justify-self-start"
                onClick={() => setEditingOrder(order.deal_id)}>编辑交付条件</Button> : null}
              {editingOrder === order.deal_id ? <PlanEditor order={order} close={() => setEditingOrder(null)} refresh={refresh} /> : null}
            </> : <span className="text-xs text-slate-300">可用验收时段</span>}
          </li>;
        })}
      </ul>}
    </dialog>
  </div>;
}

export function DeliverySchedule() {
  const { session } = useSession();
  const { schedule, setSchedule, error } = useSchedule(Boolean(session));
  const [calendarDraft, setCalendarDraft] = useState<Slot[] | null>(null);
  const [draftOrder, setDraftOrder] = useState<string | null>(null);
  const canWrite = Boolean(session?.capabilities.includes("deal_write"));
  if (!schedule) return error ? <ErrorState message={error} /> : <LoadingBlock lines={4} />;
  const unscheduled = schedule.orders.filter(order => !order.assignment);
  const refresh = async () => setSchedule(await productApi.getSchedule());
  return <div className={`${styles.workspace} ${styles.delivery} space-y-5`}>
    <section className={`glass-panel ${styles.schedulePanel} space-y-4 rounded-2xl p-4 sm:p-6`} aria-label="共享验收台">
      <div className={styles.scheduleHeader}>
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-semibold text-white">共享验收台</h2>
          <span className="text-xs text-slate-300">北京时间</span>
        </div>
        {canWrite && !calendarDraft ? <Button tone="quiet" onClick={() => setCalendarDraft(schedule.slots)}>编辑时段</Button> : null}
      </div>
      {calendarDraft ? <CalendarEditor slots={calendarDraft} close={() => setCalendarDraft(null)}
        save={async slots => setSchedule(await productApi.updateCalendar({ slots, previous_slots: calendarDraft }))} /> : null}
      <DeliveryCalendar schedule={schedule} canWrite={canWrite} refresh={refresh} />
    </section>
    {unscheduled.length ? <section className={`glass-panel ${styles.unscheduledPanel} space-y-3 rounded-2xl p-4 sm:p-6`}>
      <h2 className="text-lg font-semibold text-white">待安排</h2>
      {unscheduled.map(order => <div key={order.deal_id} className={`${styles.unscheduledRow} space-y-2`}>
        <div className="flex flex-wrap items-center gap-2">
          <Link href={`/twins/${order.deal_id}?view=delivery`} className="flex-1 text-sm font-semibold text-teal-100 hover:underline">{order.title}</Link>
          <StatusPill tone="warn">{order.record.inputs ? "暂无可用时段" : "待填写交付条件"}</StatusPill>
          {canWrite && draftOrder !== order.deal_id ? <Button onClick={() => setDraftOrder(order.deal_id)}>
            {order.record.inputs ? "编辑交付条件" : "填写交付条件"}
          </Button> : null}
        </div>
        {draftOrder === order.deal_id ? <PlanEditor order={order} close={() => setDraftOrder(null)} refresh={refresh} /> : null}
      </div>)}
    </section> : null}
    {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : null}
  </div>;
}
