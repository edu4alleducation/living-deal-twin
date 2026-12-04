"use client";

import { useId, useState, type FormEvent, type ReactNode } from "react";

import { ApiError } from "@/lib/product-api/client";
import type { components } from "@/lib/generated/api";
import { fieldClass } from "@/components/ui";

import styles from "./delivery-stage-editor.module.css";
import { ScheduleImpact, useDeliveryPlanSave } from "./delivery-plan-save";

type Schemas = components["schemas"];
type Order = Schemas["ScheduledOrder"];
type DeliveryInputs = Schemas["DeliveryInputs"];
type Freight = Schemas["Freight"];

export type DeliveryStageEditorScope = "inspection" | "dispatch" | "arrival";

export type DeliveryStageEditorProps = {
  scope: DeliveryStageEditorScope;
  order: Order;
  close: () => void;
  refresh: () => Promise<void>;
};

type FreightRow = {
  key: string;
  option: Freight;
};

const hourMs = 60 * 60 * 1000;

const localDates = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function localDate(value?: string | null) {
  if (!value) return "";
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "";
  return localDates.format(new Date(timestamp)).replace(" ", "T");
}

function fromLocal(value: FormDataEntryValue | null, label: string) {
  const text = String(value ?? "").trim();
  if (!text) throw new ApiError(422, "invalid_delivery_input", `请输入${label}。`);
  return `${text}:00+08:00`;
}

function numberValue(value: FormDataEntryValue | null, label: string, { min = 0, max }: { min?: number; max?: number } = {}) {
  const parsed = Number(String(value ?? "").trim());
  if (!Number.isInteger(parsed) || parsed < min || (max !== undefined && parsed > max)) {
    throw new ApiError(422, "invalid_delivery_input", `请输入有效的${label}。`);
  }
  return parsed;
}

function transitArrival(departure: string, transit: string) {
  const hours = Number(transit);
  const timestamp = Date.parse(`${departure}:00+08:00`);
  if (!departure || !Number.isFinite(hours) || hours <= 0 || !Number.isFinite(timestamp)) return undefined;
  const arrival = new Date(timestamp + hours * hourMs);
  return Number.isFinite(arrival.getTime()) ? arrival.toISOString() : undefined;
}

function errorText(error: unknown) {
  return error instanceof ApiError ? error.message : "暂时无法更新，请重试。";
}

function scopeTitle(scope: DeliveryStageEditorScope) {
  if (scope === "inspection") return "验收条件";
  if (scope === "dispatch") return "运输条件";
  return "到货期限";
}

function missingContext(scope: DeliveryStageEditorScope, saved: DeliveryInputs | null) {
  if (!saved) return "当前没有已保存的交付条件，请先补全交付条件后再进行局部编辑。";
  if (scope === "dispatch" && !saved.freight.length) return "当前没有已保存的运输方案，无法只更新运输条件。";
  return null;
}

function Field({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return <label className={styles.field} htmlFor={id}>
    <span>{label}</span>
    {children}
  </label>;
}

function FreightTiming({ rowKey, option }: { rowKey: string; option: Freight }) {
  const departureId = `delivery-${rowKey}-departure`;
  const transitId = `delivery-${rowKey}-transit`;
  const arrivalId = `delivery-${rowKey}-arrival`;
  const [departure, setDeparture] = useState(() => localDate(option.departure));
  const [transit, setTransit] = useState(() => {
    const hours = (Date.parse(option.arrival) - Date.parse(option.departure)) / hourMs;
    return Number.isFinite(hours) && hours > 0 ? String(hours) : "";
  });
  const arrival = transitArrival(departure, transit);
  return <>
    <Field label="计划发运" id={departureId}>
      <input id={departureId} name={`departure-${rowKey}`} type="datetime-local" required className={fieldClass()}
        value={departure} onChange={event => setDeparture(event.target.value)} />
    </Field>
    <Field label="预计运输时长（小时）" id={transitId}>
      <input id={transitId} name={`transit-${rowKey}`} type="number" min={0} step="any" required className={fieldClass()}
        value={transit} onChange={event => setTransit(event.target.value)} />
    </Field>
    <div className={styles.calculatedField}>
      <span id={arrivalId}>预计到货</span>
      <output aria-labelledby={arrivalId} className={styles.calculatedValue}>
        {arrival ? new Intl.DateTimeFormat("zh-CN", {
          timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
        }).format(new Date(arrival)) : "填写发运时间和运输时长后自动计算"}
      </output>
    </div>
  </>;
}

function FreightRow({ row, removable, onRemove }: { row: FreightRow; removable: boolean; onRemove: () => void }) {
  const labelId = `delivery-${row.key}-label`;
  const cutoffId = `delivery-${row.key}-cutoff`;
  const costId = `delivery-${row.key}-cost`;
  return <div className={styles.freightRow}>
    <Field label="运输方式" id={labelId}>
      <input id={labelId} name={`freight-${row.key}`} required maxLength={100} className={fieldClass()} defaultValue={row.option.label} />
    </Field>
    <Field label="截货" id={cutoffId}>
      <input id={cutoffId} name={`cutoff-${row.key}`} type="datetime-local" required className={fieldClass()} defaultValue={localDate(row.option.cutoff)} />
    </Field>
    <FreightTiming rowKey={row.key} option={row.option} />
    <Field label="额外运费（EUR）" id={costId}>
      <input id={costId} name={`cost-${row.key}`} type="number" min={0} max={10000000} step={1} required className={fieldClass()} defaultValue={row.option.cost ?? 0} />
    </Field>
    {removable ? <button type="button" className={styles.removeButton} onClick={onRemove}>移除运输方案</button> : null}
  </div>;
}

export function DeliveryStageEditor({ scope, order, close, refresh }: DeliveryStageEditorProps) {
  const saved = order.record.inputs ?? null;
  const missing = missingContext(scope, saved);
  const formId = useId();
  const [rows, setRows] = useState<FreightRow[]>(() => saved?.freight.map((option, index) => ({ key: String(index), option })) ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const impact = useDeliveryPlanSave(order.deal_id);

  async function save(data: FormData) {
    if (!saved || missing) return;
    let inputs: DeliveryInputs;
    if (scope === "inspection") {
      inputs = {
        ...saved,
        ready_at: fromLocal(data.get("ready"), "可开始验收时间"),
        test_minutes: numberValue(data.get("test"), "验收时长", { min: 1, max: 1440 }),
        release_minutes: numberValue(data.get("release"), "验收后放行缓冲", { min: 0, max: 10080 }),
        buyer_timezone: String(data.get("buyer-zone") ?? "").trim() || null,
      };
    } else if (scope === "arrival") {
      inputs = {
        ...saved,
        due_at: fromLocal(data.get("due"), "买方到货期限"),
      };
    } else {
      if (!rows.length) throw new ApiError(422, "invalid_delivery_input", "请至少保留一个运输方案。");
      inputs = {
        ...saved,
        freight: rows.map(({ key, option }) => {
          const departure = String(data.get(`departure-${key}`) ?? "").trim();
          const arrival = transitArrival(departure, String(data.get(`transit-${key}`) ?? "").trim());
          if (!arrival) throw new ApiError(422, "invalid_transit", "请输入有效且大于 0 的预计运输时长。");
          return {
            ...option,
            label: String(data.get(`freight-${key}`) ?? "").trim(),
            cutoff: fromLocal(data.get(`cutoff-${key}`), "截货时间"),
            departure: fromLocal(departure, "计划发运时间"),
            arrival,
            cost: numberValue(data.get(`cost-${key}`), "额外运费", { min: 0, max: 10000000 }),
          };
        }),
      };
    }
    return impact.submit({
      base_revision: order.revision,
      inputs,
      release_number: order.release_number ?? undefined,
    });
  }

  async function perform(request: () => ReturnType<typeof impact.confirm>) {
    if (missing) return;
    setBusy(true);
    setError("");
    try {
      if (await request()) {
        await refresh();
        close();
      }
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  return <form className={styles.editor} onSubmit={(event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void perform(() => save(data));
  }} aria-labelledby={`${formId}-title`}>
    <header className={styles.editorHeader}>
      <div>
        <h4 id={`${formId}-title`} className={styles.editorTitle}>{scopeTitle(scope)}<span>北京时间</span></h4>
      </div>
    </header>
    {missing ? <div className={styles.missingContext} role="status">
      <strong>无法局部编辑</strong>
      <span>{missing}</span>
    </div> : <fieldset className={styles.editorFieldset} disabled={busy || Boolean(impact.pending)}>
      {scope === "inspection" ? <div className={styles.fieldGrid}>
        <Field label="可开始验收" id={`${formId}-ready`}>
          <input id={`${formId}-ready`} name="ready" type="datetime-local" required className={fieldClass()} defaultValue={localDate(saved?.ready_at)} />
        </Field>
        <Field label="验收时长（分钟）" id={`${formId}-test`}>
          <input id={`${formId}-test`} name="test" type="number" min={1} max={1440} step={1} required className={fieldClass()} defaultValue={saved?.test_minutes} />
        </Field>
        <Field label="验收后到可交运（分钟）" id={`${formId}-release`}>
          <input id={`${formId}-release`} name="release" type="number" min={0} max={10080} step={1} required className={fieldClass()} defaultValue={saved?.release_minutes ?? 0} />
        </Field>
        <Field label="买方当地时区（可选）" id={`${formId}-buyer-zone`}>
          <input id={`${formId}-buyer-zone`} name="buyer-zone" maxLength={100} placeholder="Europe/Berlin" className={fieldClass()} defaultValue={saved?.buyer_timezone ?? ""} />
        </Field>
      </div> : null}
      {scope === "arrival" ? <div className={styles.fieldGrid}>
        <Field label="买方到货期限" id={`${formId}-due`}>
          <input id={`${formId}-due`} name="due" type="datetime-local" required className={fieldClass()} defaultValue={localDate(saved?.due_at)} />
        </Field>
      </div> : null}
      {scope === "dispatch" ? <div className={styles.freightList}>
        {rows.map(row => <FreightRow key={row.key} row={row} removable={rows.length > 1} onRemove={() => setRows(values => values.filter(value => value.key !== row.key))} />)}
        {rows.length < 4 ? <button type="button" className={styles.addButton} onClick={() => setRows(values => [...values, { key: crypto.randomUUID(), option: { ...values[0].option } }])}>添加运输方案</button> : null}
      </div> : null}
      <div className={styles.editorActions}>
        <button type="submit" className={styles.saveButton}>保存</button>
        <button type="button" className={styles.cancelButton} onClick={close}>取消</button>
      </div>
    </fieldset>}
    {impact.pending && <ScheduleImpact preview={impact.pending.preview} busy={busy}
      onCancel={impact.cancel} onConfirm={() => void perform(impact.confirm)} />}
    {missing ? <div className={styles.editorActions}>
      <button type="button" className={styles.cancelButton} onClick={close}>关闭</button>
    </div> : null}
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
  </form>;
}
