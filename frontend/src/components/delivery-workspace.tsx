"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";

import { useSession } from "@/components/app-shell";
import { Button, ErrorState, fieldClass, LoadingBlock, StatusPill } from "@/components/ui";
import type { components } from "@/lib/generated/api";
import { ApiError, productApi } from "@/lib/product-api/client";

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

function useSchedule(enabled = true) {
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [error, setError] = useState("");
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
    }, 3000);
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [enabled]);
  return { schedule, setSchedule, error };
}

function Timeline({ order }: { order: Order }) {
  const { assignment, record } = order;
  const items = [
    ["订单确认", record.order?.at],
    ["工厂验收", assignment?.slot.start],
    ["截货", assignment?.freight.cutoff],
    ["计划发运", assignment?.freight.departure],
    ["预计到货", assignment?.freight.arrival],
    ["买方到货期限", record.inputs?.due_at],
  ];
  return <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
    {items.map(([label, value]) => <div key={label} className="signal-inset min-w-0 p-3">
      <dt className="text-xs text-slate-400">{label}</dt>
      <dd className="mt-1 text-sm font-medium tabular-nums text-slate-100">{shortDate(value)}</dd>
    </div>)}
  </dl>;
}

export function DeliveryWorkflow({ dealId, revision, onTransition }: {
  dealId: string; revision: number; onTransition: () => void;
}) {
  const { session } = useSession();
  const [data, setData] = useState<Case | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const canWrite = session?.capabilities.includes("deal_write");
  const { schedule } = useSchedule(data?.phase === "ongoing");
  useEffect(() => {
    let current = true;
    productApi.getDelivery(dealId).then(result => {
      if (current) setData(previous => previous && previous.revision > result.revision ? previous : result);
    }).catch(reason => {
      if (current) setError(errorText(reason));
    });
    return () => { current = false; };
  }, [dealId, revision, retry]);

  async function advance() {
    if (!data || busy) return;
    setBusy(true);
    setError("");
    try {
      setData(await productApi.decideDelivery(dealId, {
        base_revision: data.revision,
        decision: data.phase === "review" ? "approve_quote" : "confirm_buyer",
      }));
      onTransition();
    } catch (reason) {
      setError(errorText(reason));
      setRetry(value => value + 1);
    } finally {
      setBusy(false);
    }
  }

  if (!data) return error ? <p role="alert" className="mt-4 text-sm text-rose-200">{error}</p> : null;
  const phase = data.phase;
  const order = schedule?.orders.find(item => item.deal_id === dealId);
  return <section className="glass-panel my-5 space-y-4 rounded-2xl p-4 sm:p-5" aria-label="报价与交付">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-base font-semibold text-white">{phase === "ongoing" ? "履约中" : "报价审批"}</h2>
        {phase === "review" ? <StatusPill tone={data.blockers.length ? "warn" : "good"}>
          {data.blockers.length ? "待核验" : "文件已齐 · 待审批"}
        </StatusPill> : null}
        {phase === "awaiting_buyer" ? <StatusPill tone="good">待买方确认</StatusPill> : null}
      </div>
      {phase === "ongoing" ? <Link href="/schedule" className="text-sm font-medium text-teal-200 hover:underline">打开交付排程 →</Link>
        : canWrite ? <Button disabled={busy || data.blockers.length > 0} onClick={() => void advance()}>
          {phase === "review" ? "批准报价" : "确认买方已接受"}
        </Button> : null}
    </div>
    {phase === "review" && data.blockers.length ? <ul className="list-disc space-y-1 pl-5 text-sm text-amber-200/90">
      {data.blockers.map(item => <li key={item}>{item}</li>)}
    </ul> : null}
    {phase === "ongoing" ? order ? <Timeline order={order} /> :
      <p className="text-sm text-slate-300">订单已确认 · {shortDate(data.record.order?.at)}</p> : null}
    {error ? <p className="text-sm text-rose-200" role="alert">{error}</p> : null}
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
  return <form onSubmit={submit} className="signal-inset space-y-3 p-4">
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

function PlanEditor({ order, close, refresh }: { order: Order; close: () => void; refresh: () => Promise<void> }) {
  const saved = order.record.inputs;
  const [rows, setRows] = useState(() => saved?.freight.map((option, index) => ({ key: String(index), option })) ?? [{ key: "first" }]);
  async function save(data: FormData) {
    const inputs: Plan = {
      ready_at: fromLocal(data.get("ready")), due_at: fromLocal(data.get("due")),
      test_minutes: Number(data.get("test")), release_minutes: Number(data.get("release")),
      freight: rows.map(({ key }) => ({
        label: String(data.get(`freight-${key}`)), cutoff: fromLocal(data.get(`cutoff-${key}`)),
        departure: fromLocal(data.get(`departure-${key}`)), arrival: fromLocal(data.get(`arrival-${key}`)),
        cost: Number(data.get(`cost-${key}`)),
      })),
    };
    await productApi.updateDelivery(order.deal_id, { base_revision: order.revision, inputs });
    await refresh();
  }
  return <Editor title="交付条件" onClose={close} onSave={save}>
    <div className="grid gap-2 sm:grid-cols-2">
      <Input label="可开始验收"><input name="ready" type="datetime-local" required className={fieldClass()} defaultValue={localDate(saved?.ready_at)} /></Input>
      <Input label="买方到货期限"><input name="due" type="datetime-local" required className={fieldClass()} defaultValue={localDate(saved?.due_at)} /></Input>
      <Input label="验收时长（分钟）"><input name="test" type="number" min={1} max={1440} required className={fieldClass()} defaultValue={saved?.test_minutes ?? 60} /></Input>
      <Input label="验收后到可交运（分钟）"><input name="release" type="number" min={0} max={10080} required className={fieldClass()} defaultValue={saved?.release_minutes ?? 0} /></Input>
    </div>
    {rows.map(row => {
      const { key } = row;
      const option = "option" in row ? row.option : undefined;
      return <div key={key} className="grid gap-2 border-t border-white/10 pt-3 sm:grid-cols-2 xl:grid-cols-5">
        <Input label="运输方式"><input name={`freight-${key}`} required maxLength={100} className={fieldClass()} defaultValue={option?.label} /></Input>
        <Input label="截货"><input name={`cutoff-${key}`} type="datetime-local" required className={fieldClass()} defaultValue={localDate(option?.cutoff)} /></Input>
        <Input label="计划发运"><input name={`departure-${key}`} type="datetime-local" required className={fieldClass()} defaultValue={localDate(option?.departure)} /></Input>
        <Input label="预计到货"><input name={`arrival-${key}`} type="datetime-local" required className={fieldClass()} defaultValue={localDate(option?.arrival)} /></Input>
        <Input label="额外运费（EUR）"><input name={`cost-${key}`} type="number" min={0} className={fieldClass()} defaultValue={option?.cost ?? 0} /></Input>
        {rows.length > 1 ? <Button type="button" tone="quiet" onClick={() => setRows(values => values.filter(value => value.key !== key))}>移除</Button> : null}
      </div>;
    })}
    {rows.length < 4 ? <Button type="button" tone="quiet" onClick={() => setRows(values => [...values, { key: crypto.randomUUID() }])}>添加运输选项</Button> : null}
  </Editor>;
}

export function DeliverySchedule() {
  const { session, source } = useSession();
  const { schedule, setSchedule, error } = useSchedule(source === "backend");
  const [calendarDraft, setCalendarDraft] = useState<Slot[] | null>(null);
  const [draftOrder, setDraftOrder] = useState<Order | null>(null);
  const canWrite = session?.capabilities.includes("deal_write");
  if (source === "fixtures") return <p>请连接业务服务后查看交付排程。</p>;
  if (!schedule) return error ? <ErrorState message={error} /> : <LoadingBlock lines={4} />;
  const orders = schedule.orders;
  const planned = orders.length > 0 && orders.every(order =>
    order.assignment && order.assignment.lateness_seconds === 0 && order.assignment.mode !== "remote_pending",
  );
  return <div className="space-y-5">
    <section className="glass-panel space-y-4 rounded-2xl p-4 sm:p-6" aria-label="共享验收台">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-lg font-semibold text-white">共享验收台</h2><p className="mt-1 text-xs text-slate-400">建议排程 · 北京时间</p></div>
        {orders.length > 0 && <StatusPill tone={planned ? "good" : "warn"}>{planned ? "各单预计按时交付" : "排程待确认"}</StatusPill>}
        {canWrite && !calendarDraft ? <Button tone="quiet" onClick={() => setCalendarDraft(schedule.slots)}>编辑时段</Button> : null}
      </div>
      {calendarDraft ? <CalendarEditor slots={calendarDraft} close={() => setCalendarDraft(null)}
        save={async slots => setSchedule(await productApi.updateCalendar({ slots, previous_slots: calendarDraft }))} /> : null}
      {schedule.slots.length ? <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {schedule.slots.map(slot => {
          const order = orders.find(item => item.assignment?.slot.start === slot.start);
          return <article key={slot.start} className="signal-inset min-w-0 space-y-2 p-4">
            <p className="text-xs text-teal-200">{slot.label} · {shortDate(slot.start)}</p>
            {order ? <Link href={`/twins/${order.deal_id}`} className="break-words font-semibold text-white hover:underline">{order.title}</Link>
              : <p className="text-sm text-slate-400">可用</p>}
            {order?.assignment?.mode === "remote_pending" ? <StatusPill tone="warn">远程见证待确认</StatusPill> : null}
            {order?.assignment?.mode === "remote" ? <StatusPill tone="good">远程见证已确认</StatusPill> : null}
          </article>;
        })}
      </div> : <p className="text-sm text-slate-400">添加验收时段后可计算排程。</p>}
    </section>
    {!orders.length ? <p className="text-sm text-slate-400">买方已接受的订单会出现在这里。</p> : null}
    {orders.map(order => {
      const disruption = order.record.disruption;
      const assignment = order.assignment;
      return <section key={order.deal_id} className="glass-panel space-y-4 rounded-2xl p-4 sm:p-6">
        <header className="flex flex-wrap items-center gap-3">
          <Link href={`/twins/${order.deal_id}`} className="min-w-0 flex-1 break-words font-semibold text-white hover:underline">{order.title}</Link>
          {order.record.inputs && !assignment ? <StatusPill tone="warn">暂无可用安排</StatusPill> : null}
          {assignment && assignment.lateness_seconds > 0 ? <StatusPill tone="warn">预计晚于买方期限</StatusPill> : null}
          {canWrite && draftOrder?.deal_id !== order.deal_id ? <Button tone="quiet" onClick={() => setDraftOrder(order)}>编辑交付条件</Button> : null}
        </header>
        <Timeline order={order} />
        {order.latest_on_time_slot ? <p className="text-xs text-teal-200">
          最晚可按时交付的验收时段 · {shortDate(order.latest_on_time_slot.start)}
        </p> : null}
        {assignment ? <p className="text-xs text-slate-300">{assignment.freight.label}{assignment.freight.cost ? ` · 额外运费 €${assignment.freight.cost}` : ""}</p> : null}
        {draftOrder?.deal_id === order.deal_id ? <PlanEditor order={draftOrder} close={() => setDraftOrder(null)}
          refresh={async () => setSchedule(await productApi.getSchedule())} /> : null}
        {disruption ? <div className="signal-inset space-y-2 p-4 text-sm">
          <h3 className="font-medium text-teal-100">飞书更新</h3>
          <p className="break-words text-slate-300">{disruption.reported.text} · {shortDate(disruption.reported.at)}</p>
          {assignment?.mode === "remote_pending" || assignment?.mode === "remote" ? <p className="text-slate-300">
            买方同意{disruption.buyer ? ` · ${shortDate(disruption.buyer.at)}` : "待确认"} · QA{disruption.qa ? `已确认 ${shortDate(disruption.qa.at)}` : "待确认"}
          </p> : null}
          {disruption.leads?.map(lead => <div key={lead.action}>
            <p>{lead.action}</p><a href={lead.url} target="_blank" rel="noreferrer" className="break-words text-xs text-teal-200 underline">{lead.title}</a>
          </div>)}
        </div> : null}
      </section>;
    })}
    {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : null}
  </div>;
}
