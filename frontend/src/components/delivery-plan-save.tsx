"use client";

import { useState } from "react";
import { Button } from "./ui";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { components } from "@/lib/generated/api";

type Schemas = components["schemas"];
type Plan = Schemas["DeliveryPlanEdit"];
type Change = {
  deal_id: string; title: string; release_number: number | null;
  before: Schemas["Assignment"] | null; after: Schemas["Assignment"] | null;
};
type Preview = { impact_token: string; preview_at: string; gap_minutes: number; changes: Change[] };
const format = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const date = (value: string) => format.format(new Date(value));

export function useDeliveryPlanSave(dealId: string) {
  const [pending, setPending] = useState<{ plan: Plan; preview: Preview }>();
  async function submit(plan: Plan) {
    try {
      const updated = await productApi.updateDelivery(dealId, plan);
      setPending(undefined);
      return updated;
    } catch (error) {
      if (error instanceof ApiError && error.code === "schedule_impact_confirmation"
        && typeof error.details.impact_token === "string" && Array.isArray(error.details.changes)) {
        setPending({ plan, preview: error.details as Preview });
        return;
      }
      if (error instanceof ApiError && error.code === "schedule_impact_changed") setPending(undefined);
      throw error;
    }
  }
  return {
    submit, pending,
    cancel: () => setPending(undefined),
    confirm: () => pending && submit({
      ...pending.plan, impact_token: pending.preview.impact_token, preview_at: pending.preview.preview_at,
    }),
  };
}

function Assignment({ value }: { value: Schemas["Assignment"] | null }) {
  if (!value) return <span>待安排</span>;
  return <span>
    验收 {date(value.slot.start)}–{date(value.test_end)} · 发运 {date(value.freight.departure)} · 到货 {date(value.freight.arrival)}
    {value.lateness_seconds > 0 ? ` · 预计晚到 ${Math.ceil(value.lateness_seconds / 3600)} 小时` : " · 按时"}
    {` · 运费 €${value.freight.cost}`}
  </span>;
}

function ScheduleChanges({ changes, nextLabel }: { changes: Change[]; nextLabel: string }) {
  return <ul className="grid gap-2">{changes.map(change => <li key={`${change.deal_id}:${change.release_number}`}>
    <strong>{change.title}</strong>
    <div>原安排 · <Assignment value={change.before} /></div>
    <div>{nextLabel} · <Assignment value={change.after} /></div>
  </li>)}</ul>;
}

export function SavedScheduleImpact({ change, actorNames = {} }: {
  change?: Schemas["DeliveryRecord"]["schedule_change"]; actorNames?: Record<string, string>;
}) {
  if (!change || !Array.isArray(change.changes) || typeof change.confirmed_at !== "string") return null;
  const actor = typeof change.confirmed_by_name === "string" ? change.confirmed_by_name :
    typeof change.confirmed_by === "string" ? actorNames[change.confirmed_by] : undefined;
  return <details className="grid gap-2 rounded-lg border border-white/15 p-3">
    <summary>已确认的排程变更 · {date(change.confirmed_at)}（北京时间）</summary>
    <p>{actor ? `${actor} 已确认。 ` : ""}{typeof change.reason === "string" ? change.reason : "根据共享验收台和交付期限调整。"}</p>
    <ScheduleChanges changes={change.changes as Change[]} nextLabel="确认后" />
  </details>;
}

export function ScheduleImpact({ preview, busy, onConfirm, onCancel }: {
  preview: Preview; busy: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  return <section className="grid gap-3 rounded-lg border border-amber-400/40 p-3" aria-label="排程变更预览">
    <strong>本次变更影响其他订单（北京时间）</strong>
    <p>共享验收台按验收间隔 {preview.gap_minutes} 分钟、截货和到货期限重新排程。</p>
    <ScheduleChanges changes={preview.changes} nextLabel="拟调整" />
    <div className="flex flex-wrap gap-2">
      <Button type="button" disabled={busy} onClick={onConfirm}>确认变更</Button>
      <Button type="button" tone="quiet" disabled={busy} onClick={onCancel}>取消变更</Button>
    </div>
  </section>;
}

export function InfeasibleInputs({ inputs }: { inputs: Schemas["DeliveryInputs"] }) {
  const earliest = new Date(Date.parse(inputs.ready_at) + (inputs.test_minutes + inputs.release_minutes) * 60_000);
  const conflicts = inputs.freight.every(option => Date.parse(option.cutoff) < earliest.getTime());
  return <div className="grid gap-1 text-sm text-amber-200" role="status">
    {conflicts ? "最早交接晚于所有截货时间。请调整验收条件或选择较晚的运输班次。" : "当前没有符合工作时间、可用验收台和截货条件的时段。"}
    <span>可开始验收 {date(inputs.ready_at)} · 最早交接 {date(earliest.toISOString())} · 买方期限 {date(inputs.due_at)}（北京时间）</span>
    {inputs.freight.map((option, index) => <span key={index}>
      {option.label} · 截货 {date(option.cutoff)} · 发运 {date(option.departure)} · 到货 {date(option.arrival)}
    </span>)}
  </div>;
}
