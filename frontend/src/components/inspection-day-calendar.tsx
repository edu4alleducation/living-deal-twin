"use client";

import { Button, fieldClass } from "./ui";
import type { components } from "@/lib/generated/api";

type Schemas = components["schemas"];
type Schedule = Schemas["SharedSchedule"];
type Assignment = Schemas["Assignment"];

const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const fullTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const time = (value: string) => clock.format(new Date(value));
const beijingDay = (value: string) => new Date(Date.parse(value) + 8 * 3_600_000).toISOString().slice(0, 10);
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
  missing_inputs: "交付条件不齐全",
};

export function InspectionDayCalendar({ schedule, assignment, duration, busy, onDay, onStart }: {
  schedule: Schedule;
  assignment: Assignment | null;
  duration: number;
  busy: boolean;
  onDay: (day: string) => void;
  onStart: (start: string) => void;
}) {
  const active = schedule.inspection_days?.find(day => day.day === schedule.inspection_day);
  const validRanges = active?.ranges.filter(range => !range.reasons?.length) ?? [];
  const blockedRanges = active?.ranges.filter(range => range.reasons?.length) ?? [];
  const conflict = schedule.initial_inspection_conflict;
  if (!active && !conflict) return null;
  const showConflict = conflict && (!active || active.day === beijingDay(conflict.requested.start));
  const slotLabel = (start: string) => {
    const end = new Date(Date.parse(start) + duration * 60_000).toISOString();
    return `${time(start)}–${time(end)}`;
  };
  return <section className="grid min-w-0 gap-3" aria-label="验收日历" aria-busy={busy}>
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
      <h4 className="font-semibold">验收日历 <small className="font-normal text-slate-300">北京时间</small></h4>
      {active && <input aria-label="查看验收日期" type="date" value={active.day} disabled={busy}
        min="2000-01-02" max="9999-12-29" className={`${fieldClass()} w-auto max-w-full`}
        onChange={event => { if (event.target.value && event.target.validity.valid) onDay(event.target.value); }} />}
    </div>
    {active && <div className="grid min-w-0 grid-cols-3 gap-2" role="group" aria-label="相邻验收日期">
      {schedule.inspection_days?.map(day => <button key={day.day} type="button"
        className={`grid min-w-0 gap-1 rounded-md border px-2 py-2 text-left text-sm ${day.day === active.day ? "border-sky-400 bg-sky-400/15" : "border-white/15"}`}
        aria-pressed={day.day === active.day} disabled={busy}
        onClick={() => { if (day.day !== active.day) onDay(day.day); }}>
        <span className="font-semibold">{day.day.slice(5).replace("-", "/")}</span>
        <span className={day.unavailable_reason ? "break-words text-amber-200" : "text-emerald-200"}>
          {day.unavailable_reason ? labels[day.unavailable_reason] ?? "暂无可用时段" : "有可选时段"}
        </span>
      </button>)}
    </div>}
    {showConflict &&
      <div className="min-w-0 rounded-md border border-amber-400/40 bg-amber-400/10 p-3 text-amber-100">
        <span className="font-semibold">原拟验收 · 已占用</span>
        <p className="mt-1 break-words">{time(conflict.requested.start)}–{time(conflict.requested.end)} · {conflict.occupied_by}
          {(!sameTime(conflict.requested.start, conflict.occupied.start) ||
            !sameTime(conflict.requested.end, conflict.occupied.end)) &&
            `（已订 ${time(conflict.occupied.start)}–${time(conflict.occupied.end)}）`}</p>
      </div>}
    {active?.bookings?.filter(({ slot, title }) => !showConflict || title !== conflict.occupied_by ||
      !sameTime(slot.start, conflict.occupied.start) || !sameTime(slot.end, conflict.occupied.end)).map(({ slot, title }, index) => <div key={`${slot.start}-${index}`}
      className="min-w-0 rounded-md border border-white/15 px-3 py-2 text-sm">
      <span className="font-medium">已占用 · {time(slot.start)}–{time(slot.end)}</span>
      <span className="ml-2 break-words text-slate-300">{title}</span>
    </div>)}
    {schedule.working_hours && <p className="text-sm text-slate-300">验收台间隔 {schedule.working_hours.gap_minutes} 分钟</p>}
    <div className="grid min-w-0 gap-2" role="group" aria-label="验收时段">
      {active ? <>
        {validRanges.map(range => {
          const span = Math.round((Date.parse(range.last) - Date.parse(range.first)) / 60_000);
          const selected = assignment && Date.parse(range.first) <= Date.parse(assignment.slot.start)
            && Date.parse(assignment.slot.start) <= Date.parse(range.last);
          const applied = selected && assignment ? new Date(assignment.slot.start).toISOString() : "";
          if (span === 0) return <Button key={range.first} type="button" tone="quiet" disabled={busy}
            aria-pressed={Boolean(selected)} onClick={() => { if (!selected) onStart(range.first); }}>
            {selected ? "已选验收" : "可选验收"} · {slotLabel(range.first)}
          </Button>;
          return <label className="grid min-w-0 gap-1 text-sm" key={range.first}>
            <span>可选开始时间 · {time(range.first)}–{time(range.last)}</span>
            <select className={`${fieldClass()} min-w-0 max-w-full`} value={applied} disabled={busy}
              onChange={event => onStart(event.target.value)}>
              <option value="" disabled>选择验收时间</option>
              {Array.from({ length: span + 1 }, (_, index) => {
                const value = new Date(Date.parse(range.first) + index * 60_000).toISOString();
                return <option key={value} value={value}>{slotLabel(value)}</option>;
              })}
            </select>
          </label>;
        })}
        {validRanges.length === 1 && sameTime(validRanges[0].first, validRanges[0].last) &&
          <p className="text-sm text-slate-300">当天仅此时段可用</p>}
        <p className="text-sm text-slate-300">以下为不可选的开始时间</p>
        <ul className="grid min-w-0 gap-1 text-sm">
          {blockedRanges.map(range => <li key={range.first}
            className="break-words rounded-md border border-white/10 px-3 py-2 text-slate-300">
            <span className="mr-2 font-medium text-slate-100">{time(range.first)}{!sameTime(range.first, range.last) && `–${time(range.last)}`}</span>
            {range.reasons?.map(reason => labels[reason] ?? reason).join("、")}
          </li>)}
        </ul>
      </> : assignment && <p>建议验收 · {slotLabel(assignment.slot.start)}</p>}
    </div>
    {assignment && <p className="break-words text-sm text-emerald-200">
      当前选择 · {fullTime.format(new Date(assignment.slot.start))}–{time(assignment.test_end)}
    </p>}
  </section>;
}
