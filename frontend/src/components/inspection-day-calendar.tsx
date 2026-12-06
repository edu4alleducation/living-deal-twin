"use client";

import { Button } from "./ui";
import styles from "./twin-stage-delivery-preview.module.css";
import type { components } from "@/lib/generated/api";

type Schemas = components["schemas"];
type Schedule = Schemas["SharedSchedule"];
type Assignment = Schemas["Assignment"];

const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const time = (value: string) => clock.format(new Date(value));
const beijingDay = (value: string) => new Date(Date.parse(value) + 8 * 3_600_000).toISOString().slice(0, 10);
const shortDay = (day: string) => day.slice(5).replace("-", "/");
const windowLabel = ({ start, end }: Schemas["TestSlot"], day?: string) =>
  `${day === beijingDay(start) ? "" : `${shortDay(beijingDay(start))} `}${time(start)}–${time(end)}`;
const halfHour = 30 * 60_000;
const sameTime = (left?: string | null, right?: string | null) => Boolean(left && right && Date.parse(left) === Date.parse(right));

const labels: Record<string, string> = {
  past: "早于当前时间",
  not_ready: "备货未就绪",
  buyer_window: "超出买方可验收时段",
  short_slot: "时段不足",
  factory_hours: "超出工厂工作时间",
  bench_closed: "验收台当天关闭",
  occupied: "验收台已占用",
  bench_gap: "验收台间隔不足",
  freight_cutoff: "无法赶上截货",
  no_half_hour: "无整点或半点时段",
  missing_inputs: "交付条件不齐全",
};

export function InspectionDayCalendar({ schedule, assignment, duration, busy, pickedStart, onDay, onStart }: {
  schedule: Schedule;
  assignment: Assignment | null;
  duration: number;
  busy: boolean;
  pickedStart?: string | null;
  onDay: (day: string) => void;
  onStart: (start: string) => void;
}) {
  const active = schedule.inspection_days?.find(day => day.day === schedule.inspection_day);
  const ranges = active?.ranges ?? [];
  const starts = ranges.filter(range => !range.reasons?.length).flatMap(range => {
    const first = Math.ceil(Date.parse(range.first) / halfHour) * halfHour;
    const last = Date.parse(range.last);
    const count = Math.max(0, Math.floor((last - first) / halfHour) + 1);
    return Array.from({ length: count }, (_, index) => new Date(first + index * halfHour).toISOString());
  });
  const blocked = ranges.filter(range => range.reasons?.length).flatMap(range => {
    const first = Math.ceil(Date.parse(range.first) / halfHour) * halfHour;
    const last = Math.floor(Date.parse(range.last) / halfHour) * halfHour;
    return first <= last ? [{ first: new Date(first).toISOString(), last: new Date(last).toISOString(), reasons: range.reasons }] : [];
  });
  const conflict = schedule.initial_inspection_conflict;
  if (!active && !conflict) return null;
  const sameConflictWindow = conflict && sameTime(conflict.requested.start, conflict.occupied.start)
    && sameTime(conflict.requested.end, conflict.occupied.end);
  const otherBookings = active?.bookings?.filter(({ slot, title }) => !conflict || title !== conflict.occupied_by ||
    !sameTime(slot.start, conflict.occupied.start) || !sameTime(slot.end, conflict.occupied.end)) ?? [];
  const suggested = assignment && (!active || active.day === beijingDay(assignment.slot.start))
    ? new Date(assignment.slot.start).toISOString() : "";
  const slotLabel = (start: string) => {
    const end = new Date(Date.parse(start) + duration * 60_000).toISOString();
    return `${time(start)}–${time(end)}`;
  };
  const label = pickedStart && sameTime(pickedStart, suggested) ? "验收时段" : "建议验收时段";
  return <section className={styles.inspectionCalendar} aria-label="验收日历" aria-busy={busy}>
    <header className={styles.inspectionCalendarHeader}>
      <h4>验收日历 <span>北京时间</span></h4>
      {active && <label className={styles.field}>
        <input aria-label="查看验收日期" type="date" value={active.day} disabled={busy}
          min="2000-01-02" max="9999-12-29"
          onChange={event => { if (event.target.value && event.target.validity.valid) onDay(event.target.value); }} />
      </label>}
    </header>
    {active && <div className={styles.inspectionDays} role="group" aria-label="相邻验收日期">
      {schedule.inspection_days?.map(day => <button key={day.day} type="button"
        aria-pressed={day.day === active.day} disabled={busy}
        onClick={() => { if (day.day !== active.day) onDay(day.day); }}>
        <strong>{shortDay(day.day)}</strong>
        <span data-available={!day.unavailable_reason}>
          {day.unavailable_reason ? labels[day.unavailable_reason] ?? "暂无可用时段" : "有可选时段"}
        </span>
      </button>)}
    </div>}
    <div className={styles.inspectionTimes} role="group" aria-label="验收时段">
      {conflict && <div className={styles.inspectionSingle} role="group" aria-label="原拟验收冲突">
        <span>原拟验收时段</span>
        <strong>{windowLabel(conflict.requested, active?.day)}</strong>
        <span>验收台已订给 {conflict.occupied_by}{!sameConflictWindow && `（${windowLabel(conflict.occupied, active?.day)}）`}</span>
      </div>}
      {starts.length <= 1 && (starts[0] || suggested) &&
        <div className={styles.inspectionSingle}>
          <span>{!starts.length || sameTime(starts[0], suggested) ? label : "可选验收时段"}</span>
          <strong>{slotLabel(starts[0] ?? suggested)}</strong>
          {starts.length === 1 && !sameTime(starts[0], suggested) &&
            <Button type="button" tone="quiet" disabled={busy} onClick={() => onStart(starts[0])}>选择此时段</Button>}
        </div>}
      {starts.length > 1 && <label className={styles.field}>
          <span>{suggested && starts.includes(suggested) ? label : "验收时段"}</span>
          <select value={starts.includes(suggested) ? suggested : ""} disabled={busy}
            onChange={event => onStart(event.target.value)}>
            {!starts.includes(suggested) && <option value="" disabled>选择验收时段</option>}
            {starts.map(value => <option key={value} value={value}>{slotLabel(value)}</option>)}
          </select>
        </label>}
      {suggested && starts.length > 0 && !starts.includes(suggested) &&
        <p>建议验收时段 · {slotLabel(suggested)}</p>}
      {blocked.length > 0 && <section className={styles.inspectionBlocked}>
        <h5>不可选的开始时间</h5>
        <ul>
          {blocked.map(({ first, last, reasons }) => <li key={first}>
            <strong>{time(first)}{first !== last && `–${time(last)}`}</strong>
            <span>{reasons?.map(reason => labels[reason] ?? reason).join("、")}</span>
          </li>)}
        </ul>
      </section>}
    </div>
    {(otherBookings.length > 0 || (conflict && !!schedule.working_hours?.gap_minutes)) &&
      <ul className={styles.inspectionBookings} aria-label="验收台占用与间隔">
      {otherBookings.map(({ slot, title }, index) => <li key={`${slot.start}-${index}`}>
          验收台已订 {windowLabel(slot, active?.day)} · {title}
        </li>)}
      {!!schedule.working_hours?.gap_minutes && <li>两场验收至少间隔 {schedule.working_hours.gap_minutes} 分钟</li>}
    </ul>}
  </section>;
}
