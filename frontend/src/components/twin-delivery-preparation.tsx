"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, fieldClass } from "./ui";
import styles from "./twin-stage-delivery-preview.module.css";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { components } from "@/lib/generated/api";

type Schemas = components["schemas"];
type Preparation = Schemas["DeliveryPreparation"];
type Checklist = Schemas["InspectionChecklist"];
type Shipment = Schemas["DispatchDraft-Output"];
type Package = Schemas["ShipmentPackage-Output"];
type Line = Schemas["ShipmentLine-Output"];

const packageMeasurements = [
  ["length_cm", "长 (cm)"], ["width_cm", "宽 (cm)"], ["height_cm", "高 (cm)"],
  ["net_kg", "净重 (kg)"], ["gross_kg", "毛重 (kg)"],
] as const;

const dispatchFields = [
  ["seller_address", "卖方地址"], ["buyer_address", "买方地址"], ["delivery_term", "贸易术语"],
  ["delivery_place", "约定交货地点"], ["dispatch_date", "发运日期"], ["currency", "币种"],
] as const;

function Field({ label, children, required, invalid }: {
  label: string; children: ReactNode; required?: boolean; invalid?: boolean;
}) {
  return <label className="grid min-w-0 gap-1 text-sm" data-dispatch-invalid={invalid || undefined}>
    <span>{label}{required && <span className="ml-1 text-rose-300" aria-hidden="true">*</span>}</span>
    {children}
    {invalid && <span className="text-xs text-rose-200">请填写{label}</span>}
  </label>;
}

function TextInput({ label, value, onChange, maxLength = 500, required, validate }: {
  label: string; value?: string | null; onChange: (value: string) => void; maxLength?: number;
  required?: boolean; validate?: boolean;
}) {
  const invalid = Boolean(required && validate && !value?.trim());
  return <Field label={label} required={required} invalid={invalid}>
    <input className={`${fieldClass()} ${invalid ? "outline outline-1 outline-rose-400" : ""}`} aria-required={required}
    aria-invalid={invalid || undefined} value={value ?? ""} maxLength={maxLength}
    onChange={event => onChange(event.target.value)} /></Field>;
}

export function issuedShipmentMatches(issue: Preparation["issues"][number] | undefined, shipment?: Shipment | null) {
  if (!issue || issue.provisional || !shipment) return false;
  const withoutChecks = (key: string, value: unknown) => key === "checked" ? undefined : value;
  return JSON.stringify(issue.shipment, withoutChecks) === JSON.stringify(shipment, withoutChecks);
}

function ChecklistView({ checklist, procedures, dealId, editable, onCheck }: {
  checklist: Checklist; procedures: Preparation["procedures"]; dealId: string;
  editable: boolean; onCheck: (index: number, checked: boolean) => void;
}) {
  const items = checklist.items ?? [];
  if (!items.length) return <p className="text-sm text-slate-300">此批暂无指定的验收项目。</p>;

  const isChecked = (item: (typeof items)[number]) => item.result === "passed" || item.result === "not_applicable";
  const count = items.filter(isChecked).length;
  return <section className={styles.inspectionChecklist} aria-label="验收检查项目">
    <header>
      <h4>检查项目</h4>
      <span aria-live="polite">{count}/{items.length} 已核对</span>
    </header>
    <progress aria-label="验收核对进度" value={count} max={items.length} />
    <ul>
      {items.map((item, index) => <li key={index}>
        <label>
          <input type="checkbox" checked={isChecked(item)} disabled={!editable}
            onChange={event => onCheck(index, event.target.checked)} />
          <span>{item.title && <strong className={styles.inspectionItemTitle}>{item.title}</strong>}
            {item.instruction}
          </span>
        </label>
        {item.procedure_document_id && procedures?.[item.procedure_document_id] &&
          <a className="text-sky-300 underline" target="_blank" rel="noreferrer"
            href={`/api/v1/deals/${dealId}/documents/${item.procedure_document_id}/file`}>
            {procedures[item.procedure_document_id]}
          </a>}
      </li>)}
    </ul>
  </section>;
}

function PackingChecklist({ packages, editable, onCheck }: {
  packages: Package[]; editable: boolean; onCheck: (index: number, checked: boolean) => void;
}) {
  return <section className="grid gap-2" aria-label="装箱核对">
    <h4 className="font-semibold">装箱核对 <span className="ml-2 text-sm font-normal text-slate-300">
      {packages.filter(item => item.checked).length}/{packages.length} 已核对
    </span></h4>
    {packages.map((item, index) => <label key={item.mark || index}
      className="flex items-start gap-2 rounded-md border border-white/15 px-3 py-2">
      <input className="mt-1" type="checkbox" checked={Boolean(item.checked)} disabled={!editable}
        onChange={event => onCheck(index, event.target.checked)} />
      <span>
        <span className="font-medium">{item.mark || `包装 ${index + 1}`}</span>
        <span className="block text-sm text-slate-300">
          {item.items?.map(content => `${content.sku || content.description || "配件"} × ${content.quantity}${content.serials ? ` · ${content.serials}` : ""}`).join("、")}
        </span>
      </span>
    </label>)}
  </section>;
}

function DispatchEditor({ shipment, onChange, lockedPrices, lockedFreight, readOnly, plannedDate, importPackingSheet, validate, useChat }: {
  shipment: Shipment; onChange: (value: Shipment) => void; lockedPrices: boolean; lockedFreight: boolean; readOnly: boolean;
  plannedDate?: string | null; importPackingSheet: (file: File) => void; validate: boolean; useChat: boolean;
}) {
  const lines = shipment.lines ?? [];
  const packages = shipment.packages ?? [];
  function patchLine(index: number, patch: Partial<Line>) {
    onChange({ ...shipment, lines: lines.map((line, row) => row === index ? { ...line, ...patch } : line) });
  }
  function patchPackage(index: number, patch: Partial<Package>) {
    onChange({ ...shipment, packages: packages.map((item, row) => row === index ? { ...item, ...patch } : item) });
  }
  const missing = (key: keyof Shipment) => validate && !shipment[key];
  const invalidStyle = (invalid: boolean) => invalid ? "outline outline-1 outline-rose-400" : "";
  const missingParty = dispatchFields.some(([key]) => !shipment[key]);
  return <div className="grid gap-4">
    <details open={missingParty || undefined} className="rounded-lg border border-white/15 p-3">
      <summary className="cursor-pointer font-semibold">发运信息 <span className="ml-2 font-normal text-slate-300">{shipment.delivery_term} {shipment.delivery_place}</span></summary>
    <div className="mt-3 grid gap-3 sm:grid-cols-2">
      {([["seller_address", "卖方地址"], ["buyer_address", "买方地址"], ["consignee", "收货方"],
        ["ship_to_address", "收货地址"], ["order_reference", "采购订单编号"], ["delivery_term", "贸易术语"], ["delivery_place", "约定交货地点"],
        ["payment_terms", "付款条件"]] as const).map(([key, label]) =>
        <TextInput key={key} label={label} required={dispatchFields.some(([field]) => field === key)} validate={validate} value={shipment[key]} maxLength={key === "order_reference" || key === "delivery_term" ? 80 : undefined}
          onChange={value => onChange({ ...shipment, [key]: value })} />)}
      <Field label="发运日期" required invalid={missing("dispatch_date")}><input type="date" aria-required aria-invalid={missing("dispatch_date") || undefined}
        className={`${fieldClass()} ${invalidStyle(missing("dispatch_date"))}`} value={shipment.dispatch_date ?? ""}
        onChange={event => onChange({ ...shipment, dispatch_date: event.target.value || null })} /></Field>
      {plannedDate && !shipment.dispatch_date && !readOnly && <Button type="button" tone="quiet" className="justify-self-start self-end"
        onClick={() => onChange({ ...shipment, dispatch_date: plannedDate })}>采用计划发运日期 · {plannedDate}</Button>}
      <Field label="币种" required invalid={missing("currency")}><input aria-required aria-invalid={missing("currency") || undefined}
        className={`${fieldClass()} ${invalidStyle(missing("currency"))}`} value={shipment.currency ?? ""} maxLength={3}
        readOnly={lockedPrices} onChange={event => onChange({ ...shipment, currency: event.target.value.toUpperCase() || null })} /></Field>
    </div>
    </details>
    <details className="grid rounded-lg border border-white/15 p-3">
      <summary className="cursor-pointer font-semibold">运输及报关信息</summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {([["shipper", "发货方"], ["origin_location", "起运地"], ["transport_mode", "运输方式"],
          ["carrier", "承运人"], ["transport_reference", "提单／运单／追踪编号"],
          ["seller_tax_id", "出口方登记号"], ["buyer_tax_id", "进口方登记号"],
          ["authorised_by", "签发人"]] as const).map(([key, label]) =>
          <TextInput key={key} label={label} value={shipment[key]}
            maxLength={["shipper", "origin_location", "carrier"].includes(key) ? 500 : 80}
            onChange={value => onChange({ ...shipment, [key]: value })} />)}
        {([["freight_charge", "另计运费"], ["insurance_charge", "另计保险费"]] as const).map(([key, label]) =>
          <Field key={key} label={label}><input type="number" min="0" step="0.001" className={fieldClass()}
            value={shipment[key] ?? ""} readOnly={key === "freight_charge" && lockedFreight} onChange={event => onChange({ ...shipment, [key]: event.target.value || null })} /></Field>)}
      </div>
    </details>
    <details open={(!lockedPrices || !lines.length || lines.some(line => !line.description || !line.sku || line.unit_price == null)) || undefined}
      className="rounded-lg border border-white/15 p-3">
      <summary className="cursor-pointer font-semibold" tabIndex={0} data-dispatch-invalid={validate && !lines.length || undefined}>
        本批货物 <span className="ml-2 font-normal text-slate-300">
        {lines.map(line => `${line.sku} × ${line.quantity}`).join("、")}
      </span></summary>
    {validate && !lines.length && <p className="text-sm text-rose-200">请添加本批货物。</p>}
    {lines.map((line, index) => <fieldset key={index} className="grid gap-3 rounded-lg border border-white/15 p-3 sm:grid-cols-2">
      <legend className="px-1 text-sm font-semibold">{line.sku || `货物 ${index + 1}`}</legend>
      <Field label="型号" required invalid={validate && !line.sku.trim()}><input aria-required
        aria-invalid={validate && !line.sku.trim() || undefined} className={`${fieldClass()} ${invalidStyle(validate && !line.sku.trim())}`}
        value={line.sku} maxLength={80} readOnly={lockedPrices}
        onChange={event => patchLine(index, { sku: event.target.value })} /></Field>
      <Field label="数量" required invalid={validate && !line.quantity}><input aria-required
        aria-invalid={validate && !line.quantity || undefined} className={`${fieldClass()} ${invalidStyle(validate && !line.quantity)}`}
        type="number" min="1" max="9999999" value={line.quantity || ""}
        readOnly={lockedPrices} onChange={event => patchLine(index, { quantity: event.target.valueAsNumber || 0 })} /></Field>
      <TextInput label="计量单位" value={line.unit ?? "pcs"} maxLength={80} onChange={unit => patchLine(index, { unit })} />
      <TextInput label="品名" required validate={validate} value={line.description} onChange={description => patchLine(index, { description })} />
      <Field label="成交单价" required invalid={validate && line.unit_price == null}><input aria-required
        aria-invalid={validate && line.unit_price == null || undefined} className={`${fieldClass()} ${invalidStyle(validate && line.unit_price == null)}`}
        type="number" min="0" step="0.001"
        value={line.unit_price ?? ""} readOnly={lockedPrices}
        onChange={event => patchLine(index, { unit_price: event.target.value || null })} /></Field>
      <TextInput label="商品编码" value={line.hs_code} maxLength={80} onChange={hs_code => patchLine(index, { hs_code })} />
      <TextInput label="原产地" value={line.origin} maxLength={80} onChange={origin => patchLine(index, { origin })} />
      {!lockedPrices && !readOnly && <Button type="button" tone="quiet" className="justify-self-start"
        onClick={() => onChange({ ...shipment, lines: lines.filter((_, row) => row !== index) })}>移除货物</Button>}
    </fieldset>)}
    {!lockedPrices && !readOnly && <Button type="button" tone="quiet" className="justify-self-start" disabled={lines.length >= 30}
      onClick={() => onChange({ ...shipment, lines: [...lines, { sku: "", description: "", quantity: 1, unit: "pcs", hs_code: "", origin: "" }] })}>添加货物</Button>}
    </details>
    <h3 className="font-semibold" tabIndex={-1} data-dispatch-invalid={validate && !packages.length || undefined}>装箱明细 <span className="text-rose-300">*</span>
    </h3>
    {!packages.length && useChat && <p className={validate ? "text-rose-200" : "text-slate-300"}>请在对话上传仓库包装表 PDF，或在此添加包装。</p>}
    {!readOnly && !useChat && <Field label={packages.length ? "导入新包装表 PDF（替换草稿装箱明细）" : "导入包装表 PDF"}>
      <input type="file" accept=".pdf,application/pdf" className={fieldClass()} onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) importPackingSheet(file);
      }} />
    </Field>}
    {packages.map((item, index) => <fieldset key={index} className="grid min-w-0 gap-3 rounded-lg border border-white/15 p-3">
      <legend className="px-1 text-sm font-semibold" tabIndex={-1} data-dispatch-invalid={validate && !item.items?.length || undefined}>包装 {index + 1}</legend>
      {validate && !item.items?.length && <p className="text-sm text-rose-200">请添加包装内容。</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <TextInput label="包装标记" required validate={validate} value={item.mark} maxLength={80} onChange={mark => patchPackage(index, { mark, checked: false })} />
        <TextInput label="包装类型" required validate={validate} value={item.kind} maxLength={80} onChange={kind => patchPackage(index, { kind, checked: false })} />
        {packageMeasurements.map(([key, label]) => <Field key={key} label={label} required invalid={validate && !item[key]}>
          <input type="number" aria-required aria-invalid={validate && !item[key] || undefined} min="0.001" max="100000" step="0.001"
            className={`${fieldClass()} ${invalidStyle(validate && !item[key])}`} value={item[key] ?? ""}
            onChange={event => patchPackage(index, { [key]: event.target.value || null, checked: false })} />
        </Field>)}
      </div>
      {(item.items ?? []).map((content, row) => {
        function change(patch: Partial<Schemas["PackageItem"]>) {
          patchPackage(index, { items: item.items?.map((value, i) => i === row ? { ...value, ...patch } : value), checked: false });
        }
        return <div key={row} className="grid items-end gap-2 rounded-md bg-white/5 p-2 sm:grid-cols-2">
          <Field label="货物型号"><select className={fieldClass()} value={content.sku ?? ""} onChange={event => change({ sku: event.target.value })}>
            <option value="">随箱配件</option>
            {lines.filter(line => line.sku).map((line, key) => <option key={key} value={line.sku}>{line.sku}</option>)}
          </select></Field>
          <TextInput label="序列号或标签范围" value={content.serials} onChange={serials => change({ serials })} />
          <TextInput label="包装内品名" value={content.description} onChange={description => change({ description })} />
          <Field label="包装内数量"><input className={fieldClass()} type="number" min="1" max="9999999" value={content.quantity || ""}
            onChange={event => change({ quantity: event.target.valueAsNumber || 0 })} /></Field>
          {!readOnly && <Button type="button" tone="quiet" onClick={() => patchPackage(index, {
            items: item.items?.filter((_, i) => i !== row), checked: false,
          })}>移除内容</Button>}
        </div>;
      })}
      <div className="flex flex-wrap items-center gap-3">
        {!readOnly && <>
          <Button type="button" tone="quiet" disabled={(item.items?.length ?? 0) >= 30} onClick={() => patchPackage(index, {
            items: [...item.items ?? [], { sku: lines[0]?.sku ?? "", quantity: 1, description: "", serials: "" }], checked: false,
          })}>添加内容</Button>
          <Button type="button" tone="quiet" onClick={() => onChange({
            ...shipment, packages: packages.filter((_, row) => row !== index),
          })}>移除包装</Button>
        </>}
      </div>
    </fieldset>)}
    {!readOnly && <Button type="button" tone="quiet" className="justify-self-start" disabled={packages.length >= 60}
      onClick={() => onChange({ ...shipment, packages: [...packages, { checked: false, mark: "", kind: "", items: [{ sku: lines[0]?.sku ?? "", quantity: 1, description: "", serials: "" }] }] })}>添加包装</Button>}
  </div>;
}

export function TwinDeliveryPreparation({ dealId, releaseNumber, mode, editable, onSave, deliveryRevision, useChat = false, onChecksChanged }: {
  dealId: string; releaseNumber?: number; mode: "inspection" | "dispatch";
  editable: boolean; onSave: (value: Schemas["DeliveryCase"]) => void; deliveryRevision?: number; useChat?: boolean;
  onChecksChanged?: (mode: "inspection" | "dispatch", dirty: boolean) => void;
}) {
  const [data, setData] = useState<Preparation>();
  const [validate, setValidate] = useState(false);
  const [editingIssued, setEditingIssued] = useState(false);
  const form = useRef<HTMLDivElement>(null);
  const server = useRef<Preparation | null>(null);
  const [saved, setSaved] = useState<Preparation | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState<{ mode: typeof mode; text: string }>();
  useEffect(() => {
    let active = true;
    productApi.getDeliveryPreparation(dealId, releaseNumber).then(value => {
      if (!active) return;
      const previous = server.current;
      server.current = value;
      setSaved(value);
      setData(current => {
        if (!current || !previous) return value;
        const fields = Object.keys(value.dispatch) as Array<keyof Shipment>;
        const pending = Object.fromEntries(fields.filter(key =>
          JSON.stringify(current.dispatch[key]) !== JSON.stringify(previous.dispatch[key]) &&
          JSON.stringify(value.dispatch[key]) === JSON.stringify(previous.dispatch[key]),
        ).map(key => [key, current.dispatch[key]]));
        const localInspection = JSON.stringify(current.inspection) !== JSON.stringify(previous.inspection)
          && JSON.stringify(value.inspection) === JSON.stringify(previous.inspection);
        return { ...value, inspection: localInspection ? current.inspection : value.inspection,
          dispatch: { ...value.dispatch, ...pending } };
      });
    })
      .catch(reason => { if (active) setError(reason instanceof ApiError ? reason.message : "暂时无法读取交付资料。"); });
    return () => { active = false; };
  }, [dealId, releaseNumber, attempt, deliveryRevision]);

  async function save(issue = false) {
    if (!data || busy || !editable || mode !== "dispatch") return;
    if (issue) {
      setValidate(true);
      const incomplete = dispatchFields.some(([key]) => !data.dispatch[key]?.trim()) ||
        !data.dispatch.lines?.length || data.dispatch.lines.some(line => !line.sku.trim() ||
          !line.description?.trim() || !line.quantity || line.unit_price == null) ||
        !data.dispatch.packages?.length || data.dispatch.packages.some(item => !item.mark?.trim() || !item.kind?.trim() ||
          !item.items?.length || packageMeasurements.some(([key]) => !item[key]));
      if (incomplete) {
        setError("");
        requestAnimationFrame(() => form.current?.querySelector<HTMLElement>(
          '[aria-invalid="true"], [data-dispatch-invalid][tabindex]',
        )?.focus());
        return;
      }
    }
    setBusy(true);
    setFeedback(undefined);
    setError("");
    const scope = { base_revision: data.revision, release_number: releaseNumber };
    try {
      const updated = await productApi.saveDispatchPreparation(dealId, { ...scope, shipment: data.dispatch, issue });
      const plan = releaseNumber ? updated.record.releases?.find(item => item.number === releaseNumber) : updated.record;
      setData(current => {
        if (!current) return current;
        return {
          ...current,
          revision: updated.revision,
          dispatch: plan?.dispatch_draft ?? current.dispatch,
          issues: plan?.dispatch_issues ?? [],
        };
      });
      if (plan?.dispatch_draft && server.current) {
        server.current = { ...server.current, dispatch: plan.dispatch_draft };
        setSaved(server.current);
      }
      if (issue) { setValidate(false); setEditingIssued(false); }
      onSave(updated);
      setFeedback({ mode, text: issue ? "商业发票及装箱单已生成" : "已保存" });
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "暂时无法保存，请重试。");
    } finally {
      setBusy(false);
    }
  }

  async function saveInspection(reviewed: boolean) {
    if (!data || busy || !editable) return;
    setBusy(true);
    setError("");
    setFeedback(undefined);
    try {
      const updated = await productApi.saveInspectionChecklist(dealId, {
        base_revision: data.revision, release_number: releaseNumber, checklist: { ...data.inspection, reviewed },
      });
      const plan = releaseNumber ? updated.record.releases?.find(item => item.number === releaseNumber) : updated.record;
      const checklist = plan?.inspection_checklist;
      if (checklist) {
        setData({ ...data, revision: updated.revision, inspection: checklist });
        setFeedback({ mode, text: "验收清单已保存" });
        if (server.current) {
          server.current = { ...server.current, inspection: checklist };
          setSaved(server.current);
        }
      }
      onSave(updated);
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "暂时无法保存，请重试。");
    } finally {
      setBusy(false);
    }
  }

  async function importPackingSheet(file: File) {
    if (!data || busy || !editable) return;
    setBusy(true);
    setError("");
    setFeedback(undefined);
    try {
      const packages = await productApi.previewPackingSheet(dealId, releaseNumber, file);
      setData(current => current && { ...current, dispatch: { ...current.dispatch, packages } });
      setFeedback({ mode: "dispatch", text: "已填入装箱明细，请核对后保存。" });
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "暂时无法读取包装表，请重试。");
    } finally {
      setBusy(false);
    }
  }

  const hasCurrentIssue = issuedShipmentMatches(data?.issues.at(-1), saved?.dispatch ?? data?.dispatch);
  const showEditor = !hasCurrentIssue || editingIssued;
  const checklistChanged = Boolean(data && saved && JSON.stringify(data.inspection) !== JSON.stringify(saved.inspection));
  const packages = data?.dispatch.packages ?? [];
  const packingChanged = packages.some((item, index) => Boolean(item.checked) !== Boolean(saved?.dispatch.packages?.[index]?.checked));
  const checksChanged = mode === "inspection" ? checklistChanged : packingChanged || Boolean(editingIssued);
  useEffect(() => { onChecksChanged?.(mode, checksChanged); }, [checksChanged, mode, onChecksChanged]);
  useEffect(() => () => onChecksChanged?.(mode, false), [mode, onChecksChanged]);
  return <div ref={form} className="grid gap-4">
    {!data && !error && <p role="status">读取交付资料中…</p>}
    {data && <>
      {mode === "dispatch" && data.quotation_reference && <p className="text-sm text-slate-300">关联报价 · {data.quotation_reference}</p>}
      {mode === "dispatch" && data.issues.length > 0 && <ul className="grid gap-2 text-sm" aria-label="已生成的发运单据">
        {data.issues.toReversed().map(issue => {
          const url = `/api/v1/deals/${dealId}/delivery/preparation/${issue.number}`;
          const release = releaseNumber ? `?release_number=${releaseNumber}` : "";
          return <li key={issue.number} className="flex flex-wrap gap-x-3 gap-y-1 rounded-md border border-white/15 p-2">
            <span>{issue.reference}{issue.provisional ? " · 待核对" : ""}</span>
            <a className="text-sky-300 underline" href={`${url}/invoice.pdf${release}`} target="_blank" rel="noreferrer">商业发票 PDF</a>
            <a className="text-sky-300 underline" href={`${url}/packing-list.pdf${release}`} target="_blank" rel="noreferrer">装箱单 PDF</a>
          </li>;
        })}
      </ul>}
      {mode === "inspection" ? <>
        <ChecklistView checklist={data.inspection} dealId={dealId} procedures={data.procedures} editable={editable && !busy}
          onCheck={(index, checked) => setData({ ...data, inspection: { ...data.inspection,
            items: data.inspection.items?.map((item, row) => row === index ? { ...item, result: checked ? "passed" : "pending" } : item),
          } })} />
        {editable || data.inspection.notes ? <label className={styles.field}>
          <span>验收备注 <small>选填</small></span>
          <textarea value={data.inspection.notes ?? ""} maxLength={500} readOnly={!editable} disabled={busy}
            placeholder="记录检查情况或需要跟进的事项"
            onChange={event => setData({ ...data, inspection: { ...data.inspection, notes: event.target.value } })} />
        </label> : null}
        {editable && !data.inspection.reviewed && <Button type="button" className="justify-self-end"
          disabled={busy || !data.inspection.items?.length} onClick={() => void saveInspection(true)}>确认验收清单</Button>}
        {editable && data.inspection.reviewed && checklistChanged && <Button type="button" className="justify-self-end"
          disabled={busy} onClick={() => void saveInspection(true)}>保存验收核对</Button>}
      </> : showEditor ? <>
        <fieldset className="grid min-w-0 gap-4" disabled={!editable || busy}>
          <DispatchEditor shipment={data.dispatch} lockedPrices={data.locked_prices ?? false} lockedFreight={data.locked_freight ?? false}
            readOnly={!editable} validate={validate} useChat={useChat} plannedDate={data.planned_dispatch_date} importPackingSheet={file => void importPackingSheet(file)}
            onChange={dispatch => setData({ ...data, dispatch })} />
        </fieldset>
        {editable && <div className="flex flex-wrap justify-end gap-2">
          {editingIssued && hasCurrentIssue && saved && <Button type="button" tone="quiet" disabled={busy}
            onClick={() => { setEditingIssued(false); setData({ ...data, dispatch: saved.dispatch }); setValidate(false); setError(""); }}>
            取消编辑
          </Button>}
          <Button type="button" tone="quiet" disabled={busy} onClick={() => void save()}>保存草稿</Button>
          <Button type="button" disabled={busy} onClick={() => void save(true)}>生成商业发票及装箱单</Button>
        </div>}
      </> : <>
        <PackingChecklist packages={packages} editable={editable && !busy} onCheck={(index, checked) => setData({
          ...data, dispatch: { ...data.dispatch, packages: packages.map((item, row) => row === index ? { ...item, checked } : item) },
        })} />
        {editable && <div className="flex flex-wrap justify-between gap-2">
          <Button type="button" tone="quiet" disabled={busy} onClick={() => setEditingIssued(true)}>编辑发运资料</Button>
          {packingChanged && <Button type="button" disabled={busy} onClick={() => void save()}>保存装箱核对</Button>}
        </div>}
      </>}
      {feedback?.mode === mode && <p role="status" className="text-sm text-emerald-200">{feedback.text}</p>}
    </>}
    {error && <p role="alert" className="text-sm text-rose-200">{error} <button type="button" className="underline"
      onClick={() => { setError(""); setAttempt(value => value + 1); }}>重新读取</button></p>}
  </div>;
}
