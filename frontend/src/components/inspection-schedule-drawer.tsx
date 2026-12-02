"use client";

import { useState } from "react";
import { SharedBenchCalendar } from "@/components/delivery-workspace";
import { TwinWorkDrawer } from "@/components/twin-work-drawer";
import type { components } from "@/lib/generated/api";
import styles from "./inspection-schedule-drawer.module.css";

type Schemas = components["schemas"];
type Schedule = Schemas["SharedSchedule"];
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });
const timeFormat = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function dayOf(value: string) {
  const parts = Object.fromEntries(dayFormat.formatToParts(new Date(value)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function InspectionScheduleDrawer({ schedule, dealId, releaseNumber, date, mode, onUpdate, onClose, readOnly = false }: {
  schedule: Schedule; dealId: string; releaseNumber?: number | null; date?: string;
  mode: "day" | "manage"; onUpdate: (value: Schedule) => void; onClose: () => void; readOnly?: boolean;
}) {
  const focus = schedule.orders.find(order => order.deal_id === dealId && (order.release_number ?? null) === (releaseNumber ?? null));
  const [view, setView] = useState(mode);
  const [day, setDay] = useState(() => dayOf((mode === "day" ? date : undefined) || focus?.assignment?.slot.start || focus?.infeasible_slot?.start || new Date().toISOString()));
  const appointments = schedule.orders.flatMap(order => {
    const slot = order.assignment?.slot;
    return slot && dayOf(slot.start) === day ? [{ order, slot }] : [];
  }).sort((a, b) => Date.parse(a.slot.start) - Date.parse(b.slot.start));
  return <TwinWorkDrawer title={view === "day" ? "当天验收安排" : "验收排程"} wide={view === "manage"} onClose={onClose}>
    {view === "day" ? <div className={styles.day}>
      <div className={styles.controls}><label>日期<input type="date" aria-label="查看日期" value={day} onChange={event => setDay(event.target.value)} /></label><span>北京时间</span></div>
      {appointments.length ? <ul className={styles.appointments}>{appointments.map(({ order, slot }) => {
        const current = order.deal_id === dealId && (order.release_number ?? null) === (releaseNumber ?? null);
        const held = Boolean(order.infeasible_slot || ["remote_pending", "remote_declined"].includes(order.assignment?.mode ?? ""));
        return <li key={`${order.deal_id}:${order.release_number ?? "single"}`} data-current={current || undefined}>
          <time dateTime={slot.start}>{timeFormat.format(new Date(slot.start))}–{timeFormat.format(new Date(slot.end))}</time>
          <div><strong>{order.title}</strong><p>{order.release_number ? `第 ${order.release_number} 批 · ` : ""}{held ? "原时段暂留，安排待确认" : order.assignment?.mode === "remote" ? "视频验收" : "现场验收"}{current ? " · 当前商机" : ""}</p></div>
        </li>;
      })}</ul> : <p className={styles.empty}>当天暂无已安排的验收。</p>}
    </div> : <SharedBenchCalendar schedule={schedule} dealId={dealId} releaseNumber={releaseNumber}
      onUpdate={onUpdate} readOnly={readOnly} onSelectCurrent={() => setView("day")} />}
  </TwinWorkDrawer>;
}
