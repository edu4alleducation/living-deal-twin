"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError, invalidateApiRead, productApi } from "@/lib/product-api/client";
import type { DealDetail } from "@/lib/product-api/types";
import type { components } from "@/lib/generated/api";
import { PlanEditor } from "./delivery-workspace";
import styles from "./workspace-chat.module.css";

type Schemas = components["schemas"];
const time = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
});

export function DealChatActions({ dealId, onMutation }: { dealId: string; onMutation?: () => void }) {
  const [opened, setOpened] = useState(false);
  const [details, setDetails] = useState<DealDetail | null>(null);
  const [delivery, setDelivery] = useState<Schemas["DeliveryCase"] | null>(null);
  const [investigations, setInvestigations] = useState<Schemas["InvestigationRun"][]>([]);
  const [clarification, setClarification] = useState("");
  const [order, setOrder] = useState<Schemas["ScheduledOrder"]>();
  const [writable, setWritable] = useState(false);
  const [confirmation, setConfirmation] = useState<{ label: string; action: () => Promise<unknown> }>();
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const read = useCallback(async () => {
    const [deal, status, schedule, session, runs] = await Promise.all([
      productApi.getDeal(dealId), productApi.getDelivery(dealId),
      productApi.getSchedule(), productApi.getSession(),
      productApi.getInvestigations(dealId).catch(() => null),
    ]);
    setDetails(deal);
    setInvestigations(runs?.items ?? []);
    setDelivery(status);
    setOrder(schedule.orders.find(item => item.deal_id === dealId && !item.release_number));
    setWritable(session.role !== "viewer" && deal.status === "active");
  }, [dealId]);

  useEffect(() => {
    if (!opened || confirmation || editing) return;
    const timer = window.setInterval(() => { void read().catch(() => undefined); }, 10_000);
    return () => window.clearInterval(timer);
  }, [opened, read, confirmation, editing]);

  async function run() {
    if (!confirmation || busy) return;
    setBusy(true);
    try {
      await confirmation.action();
      setConfirmation(undefined);
      setReason("");
      setNotice("已保存到商机记录。");
      setError("");
      invalidateApiRead("getDeal", dealId);
      invalidateApiRead("getSchedule");
      onMutation?.();
      await read();
    } catch (error) {
      setError(error instanceof ApiError ? error.message : "暂时无法保存，请重试。");
    } finally { setBusy(false); }
  }

  const slot = order?.assignment?.slot ?? order?.infeasible_slot;
  const remote = order?.record.disruption;
  return <details className={styles.actions} open={opened} onToggle={event => {
    const next = event.currentTarget.open;
    setOpened(next);
    if (next) void read().catch(error => setError(error instanceof ApiError ? error.message : "暂时无法读取商机。"));
  }}>
    <summary>商机操作</summary>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {opened && !details && !error && <p role="status">正在读取商机…</p>}
    {details && delivery && <>
      {investigations.filter(item => item.status === "waiting").map(item =>
        <div key={item.id}><p>{item.question}</p>
          {writable && <><label>补充说明<input maxLength={500} value={clarification}
            onChange={event => setClarification(event.target.value)} /></label>
            <button type="button" disabled={!clarification.trim() || busy} onClick={() => setConfirmation({
              label: "提交说明并继续核查？",
              action: () => productApi.replyToInvestigation(dealId, item.id, clarification.trim()),
            })}>继续核查</button></>}
        </div>)}
      {delivery.blockers.length > 0 && <ul>{delivery.blockers.map(item => <li key={item}>{item}</li>)}</ul>}
      {writable && details.requirements.some(item => item.review_status === "proposed") &&
        <label>复核说明<input value={reason} onChange={event => setReason(event.target.value)} maxLength={500} /></label>}
      {writable && details.requirements.filter(item => item.review_status === "proposed").map(requirement =>
        <div key={requirement.id}>
          <p>{requirement.label}</p>
          <button type="button" disabled={!reason.trim() || busy} onClick={() => setConfirmation({
            label: `接受「${requirement.label}」？`,
            action: () => productApi.reviewRequirement(dealId, requirement.id, {
              base_revision: details.revision, decision: "accept", reason: reason.trim(),
            }),
          })}>接受要求</button>
          <button type="button" disabled={!reason.trim() || busy} onClick={() => setConfirmation({
            label: `拒绝「${requirement.label}」？`,
            action: () => productApi.reviewRequirement(dealId, requirement.id, {
              base_revision: details.revision, decision: "reject", reason: reason.trim(),
            }),
          })}>拒绝要求</button>
        </div>)}
      {writable && delivery.phase === "review" && !delivery.blockers.length &&
        <button type="button" onClick={() => setConfirmation({
          label: `批准「${details.title}」的报价？`,
          action: () => productApi.decideDelivery(dealId, { base_revision: delivery.revision, decision: "approve_quote" }),
        })}>批准报价</button>}
      {writable && delivery.phase === "awaiting_buyer" &&
        <button type="button" onClick={() => setConfirmation({
          label: "确认已收到买方接受报价的回复？",
          action: () => productApi.decideDelivery(dealId, { base_revision: delivery.revision, decision: "confirm_buyer" }),
        })}>记录买方接受</button>}
      {writable && delivery.phase === "ongoing" && !delivery.record.releases?.length &&
        <button type="button" onClick={() => setEditing(true)}>填写交付条件</button>}
      {delivery.phase === "ongoing" && Boolean(delivery.record.releases?.length) &&
        <a href={`/twins/${dealId}?view=delivery`}>查看与安排各交付批次</a>}
      {editing && <PlanEditor order={{ deal_id: dealId, revision: delivery.revision, record: delivery.record }}
        close={() => setEditing(false)} refresh={async () => { onMutation?.(); await read(); }} />}
      {delivery.record.completion && <a
        href={`/api/v1/deals/${dealId}/documents/${delivery.record.completion.document_id}/file`}>下载签收单</a>}
      {slot && <p>当前验收 · {time.format(new Date(slot.start))}（北京时间）</p>}
      {remote?.leads?.map(lead => <a href={lead.url} key={lead.url} target="_blank" rel="noreferrer">
        知乎 · {lead.title}
      </a>)}
      {slot && order && writable && remote && <>
        {(["buyer", "qa_time", "qa_video"] as const).map((decision, index) => {
          const label = ["买方同意视频验收", "质检档期已确认", "质检可视频见证"][index];
          if (remote[decision]) return <p key={decision}>{label} ✓</p>;
          return <button type="button" key={decision} onClick={() => setConfirmation({
            label: `记录「${label}」？`,
            action: () => productApi.decideRecovery(dealId, {
              base_revision: order.revision, current_start: slot.start, decision,
            }),
          })}>{label}</button>;
        })}
        {order.recovery_windows?.filter(window => window.assignment).map(window =>
          <button type="button" key={window.slot.start} onClick={() => setConfirmation({
            label: `双方同意改期？${time.format(new Date(slot.start))} → ${time.format(new Date(window.slot.start))}（北京时间）`,
            action: () => productApi.decideRecovery(dealId, {
              base_revision: order.revision, current_start: slot.start, new_start: window.slot.start, decision: "reschedule",
            }),
          })}>查看备选时段 · {time.format(new Date(window.slot.start))}</button>)}
      </>}
    </>}
    {confirmation && <div className={styles.confirmation}><p>{confirmation.label}</p>
      <button type="button" disabled={busy} onClick={() => void run()}>确认</button>
      <button type="button" disabled={busy} onClick={() => setConfirmation(undefined)}>取消</button>
    </div>}
  </details>;
}
