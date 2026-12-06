"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Button, fieldClass, Icon } from "./ui";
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

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1 text-sm">{label}{children}</label>;
}

function TextInput({ label, value, onChange, maxLength = 500 }: {
  label: string; value?: string | null; onChange: (value: string) => void; maxLength?: number;
}) {
  return <Field label={label}><input className={fieldClass()} value={value ?? ""} maxLength={maxLength}
    onChange={event => onChange(event.target.value)} /></Field>;
}

function ChecklistEditor({ checklist, onChange, procedures, dealId, readOnly }: {
  checklist: Checklist; onChange: (value: Checklist) => void;
  procedures: Preparation["procedures"]; dealId: string; readOnly: boolean;
}) {
  const items = checklist.items ?? [];
  function changeItem(index: number, patch: Partial<Schemas["InspectionItem"]>, structure = false) {
    onChange({
      ...checklist, reviewed: structure ? false : checklist.reviewed,
      items: items.map((item, row) => row === index ? { ...item, ...patch } : item),
    });
  }
  return <div className="grid gap-3">
    {!items.length && <p className="text-sm text-slate-300">尚无验收项目。可添加现场检查或引用已核对的程序文件。</p>}
    {items.map((item, index) => <fieldset key={index} className="grid gap-3 rounded-lg border border-white/15 p-3">
      <legend className="px-1 text-sm font-semibold">项目 {index + 1}</legend>
      {item.requirement_id ? <div className="text-sm"><span className="text-slate-300">买方要求</span><p>{item.instruction}</p></div>
        : <TextInput label="检查内容" value={item.instruction} onChange={instruction => changeItem(index, { instruction }, true)} />}
      <Field label="依据程序">
        <select className={fieldClass()} value={item.procedure_document_id ?? ""} onChange={event => changeItem(index, {
          procedure_document_id: event.target.value || null,
        }, true)}>
          <option value="">未关联</option>
          {Object.entries(procedures ?? {}).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </Field>
      {item.procedure_document_id && <a className="text-sm text-sky-300 underline" target="_blank" rel="noreferrer"
        href={`/api/v1/deals/${dealId}/documents/${item.procedure_document_id}/file`}>查看程序文件</a>}
      <Field label="结果">
        <select className={fieldClass()} value={item.result ?? "pending"} onChange={event => changeItem(index, {
          result: event.target.value as Schemas["InspectionItem"]["result"],
        })}>
          <option value="pending">待检查</option><option value="passed">通过</option>
          <option value="failed">未通过</option><option value="not_applicable">不适用</option>
        </select>
      </Field>
      <Field label="实测值或观察记录"><textarea className={fieldClass()} rows={2} maxLength={500} value={item.observation ?? ""}
        onChange={event => changeItem(index, { observation: event.target.value })} /></Field>
      {!readOnly && <Button tone="quiet" type="button" className="justify-self-start" onClick={() => onChange({
        ...checklist, reviewed: false, items: items.filter((_, row) => row !== index),
      })}>移除项目</Button>}
    </fieldset>)}
    {!readOnly && <Button tone="quiet" type="button" className="justify-self-start" disabled={items.length >= 60}
      onClick={() => onChange({ ...checklist, reviewed: false, items: [...items, { instruction: "", result: "pending", observation: "" }] })}>
      <Icon name="plus" size={14} />添加检查项目
    </Button>}
    {items.length > 0 && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={checklist.reviewed ?? false}
      onChange={event => onChange({ ...checklist, reviewed: event.target.checked })} />已核对验收清单</label>}
  </div>;
}

function DispatchEditor({ shipment, onChange, lockedPrices, lockedFreight, readOnly, plannedDate, importPackingSheet }: {
  shipment: Shipment; onChange: (value: Shipment) => void; lockedPrices: boolean; lockedFreight: boolean; readOnly: boolean;
  plannedDate?: string | null; importPackingSheet: (file: File) => void;
}) {
  const lines = shipment.lines ?? [];
  const packages = shipment.packages ?? [];
  function patchLine(index: number, patch: Partial<Line>) {
    onChange({ ...shipment, lines: lines.map((line, row) => row === index ? { ...line, ...patch } : line) });
  }
  function patchPackage(index: number, patch: Partial<Package>) {
    onChange({ ...shipment, packages: packages.map((item, row) => row === index ? { ...item, ...patch } : item) });
  }
  return <div className="grid gap-4">
    <div className="grid gap-3 sm:grid-cols-2">
      {([["seller_address", "卖方地址"], ["buyer_address", "买方地址"], ["consignee", "收货方"],
        ["ship_to_address", "收货地址"], ["order_reference", "采购订单编号"], ["delivery_term", "贸易术语"], ["delivery_place", "约定交货地点"],
        ["payment_terms", "付款条件"]] as const).map(([key, label]) =>
        <TextInput key={key} label={label} value={shipment[key]} maxLength={key === "order_reference" || key === "delivery_term" ? 80 : undefined}
          onChange={value => onChange({ ...shipment, [key]: value })} />)}
      <Field label="发运日期"><input type="date" className={fieldClass()} value={shipment.dispatch_date ?? ""}
        onChange={event => onChange({ ...shipment, dispatch_date: event.target.value || null })} /></Field>
      {plannedDate && !shipment.dispatch_date && !readOnly && <Button type="button" tone="quiet" className="justify-self-start self-end"
        onClick={() => onChange({ ...shipment, dispatch_date: plannedDate })}>采用计划发运日期 · {plannedDate}</Button>}
      <Field label="币种"><input className={fieldClass()} value={shipment.currency ?? ""} maxLength={3}
        readOnly={lockedPrices} onChange={event => onChange({ ...shipment, currency: event.target.value.toUpperCase() || null })} /></Field>
    </div>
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
    <h3 className="font-semibold">本批货物</h3>
    {lines.map((line, index) => <fieldset key={index} className="grid gap-3 rounded-lg border border-white/15 p-3 sm:grid-cols-2">
      <legend className="px-1 text-sm font-semibold">{line.sku || `货物 ${index + 1}`}</legend>
      <Field label="型号"><input className={fieldClass()} value={line.sku} maxLength={80} readOnly={lockedPrices}
        onChange={event => patchLine(index, { sku: event.target.value })} /></Field>
      <Field label="数量"><input className={fieldClass()} type="number" min="1" max="9999999" value={line.quantity || ""}
        readOnly={lockedPrices} onChange={event => patchLine(index, { quantity: event.target.valueAsNumber || 0 })} /></Field>
      <TextInput label="计量单位" value={line.unit ?? "pcs"} maxLength={80} onChange={unit => patchLine(index, { unit })} />
      <TextInput label="品名" value={line.description} onChange={description => patchLine(index, { description })} />
      <Field label="成交单价"><input className={fieldClass()} type="number" min="0" step="0.001"
        value={line.unit_price ?? ""} readOnly={lockedPrices}
        onChange={event => patchLine(index, { unit_price: event.target.value || null })} /></Field>
      <TextInput label="商品编码" value={line.hs_code} maxLength={80} onChange={hs_code => patchLine(index, { hs_code })} />
      <TextInput label="原产地" value={line.origin} maxLength={80} onChange={origin => patchLine(index, { origin })} />
      {!lockedPrices && !readOnly && <Button type="button" tone="quiet" className="justify-self-start"
        onClick={() => onChange({ ...shipment, lines: lines.filter((_, row) => row !== index) })}>移除货物</Button>}
    </fieldset>)}
    {!lockedPrices && !readOnly && <Button type="button" tone="quiet" className="justify-self-start" disabled={lines.length >= 30}
      onClick={() => onChange({ ...shipment, lines: [...lines, { sku: "", description: "", quantity: 1, unit: "pcs", hs_code: "", origin: "" }] })}>添加货物</Button>}
    <h3 className="font-semibold">装箱明细 <span className="ml-2 text-sm font-normal text-slate-300">{packages.filter(item => item.checked).length}/{packages.length} 已核对</span></h3>
    {!readOnly && <Field label={packages.length ? "导入新包装表 PDF（替换草稿装箱明细）" : "导入包装表 PDF"}>
      <input type="file" accept=".pdf,application/pdf" className={fieldClass()} onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) importPackingSheet(file);
      }} />
    </Field>}
    {packages.map((item, index) => <fieldset key={index} className="grid min-w-0 gap-3 rounded-lg border border-white/15 p-3">
      <legend className="px-1 text-sm font-semibold">包装 {index + 1}</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextInput label="包装标记" value={item.mark} maxLength={80} onChange={mark => patchPackage(index, { mark, checked: false })} />
        <TextInput label="包装类型" value={item.kind} maxLength={80} onChange={kind => patchPackage(index, { kind, checked: false })} />
        {packageMeasurements.map(([key, label]) => <Field key={key} label={label}>
          <input type="number" min="0.001" max="100000" step="0.001" className={fieldClass()} value={item[key] ?? ""}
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
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={item.checked ?? false}
          onChange={event => patchPackage(index, { checked: event.target.checked })} />已核对包装</label>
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

export function TwinDeliveryPreparation({ dealId, releaseNumber, mode, editable, onSave }: {
  dealId: string; releaseNumber?: number; mode: "inspection" | "dispatch";
  editable: boolean; onSave: (value: Schemas["DeliveryCase"]) => void;
}) {
  const [data, setData] = useState<Preparation>();
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState<{ mode: typeof mode; text: string }>();
  useEffect(() => {
    let active = true;
    productApi.getDeliveryPreparation(dealId, releaseNumber).then(value => { if (active) setData(value); })
      .catch(reason => { if (active) setError(reason instanceof ApiError ? reason.message : "暂时无法读取交付资料。"); });
    return () => { active = false; };
  }, [dealId, releaseNumber, attempt]);

  async function save(issue = false) {
    if (!data || busy || !editable) return;
    setBusy(true);
    setFeedback(undefined);
    setError("");
    const scope = { base_revision: data.revision, release_number: releaseNumber };
    try {
      const updated = mode === "inspection"
        ? await productApi.saveInspectionChecklist(dealId, { ...scope, checklist: data.inspection })
        : await productApi.saveDispatchPreparation(dealId, { ...scope, shipment: data.dispatch, issue });
      const plan = releaseNumber ? updated.record.releases?.find(item => item.number === releaseNumber) : updated.record;
      setData(current => {
        if (!current) return current;
        return {
          ...current,
          revision: updated.revision,
          dispatch: mode === "dispatch" ? plan?.dispatch_draft ?? current.dispatch : current.dispatch,
          inspection: mode === "inspection" ? plan?.inspection_checklist ?? current.inspection : current.inspection,
          issues: plan?.dispatch_issues ?? [],
        };
      });
      onSave(updated);
      setFeedback({ mode, text: issue ? "商业发票及装箱单已生成" : "已保存" });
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

  return <div className="grid gap-4">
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
      <fieldset className="grid min-w-0 gap-4" disabled={!editable || busy}>
        {mode === "inspection"
          ? <ChecklistEditor checklist={data.inspection} dealId={dealId} procedures={data.procedures}
            readOnly={!editable} onChange={inspection => setData({ ...data, inspection })} />
          : <DispatchEditor shipment={data.dispatch} lockedPrices={data.locked_prices ?? false} lockedFreight={data.locked_freight ?? false} readOnly={!editable}
            plannedDate={data.planned_dispatch_date} importPackingSheet={file => void importPackingSheet(file)}
            onChange={dispatch => setData({ ...data, dispatch })} />}
      </fieldset>
      {editable && <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" tone={mode === "dispatch" ? "quiet" : "default"} disabled={busy}
          onClick={() => void save()}>{mode === "inspection" ? "保存验收清单" : "保存草稿"}</Button>
        {mode === "dispatch" && <Button type="button" disabled={busy} onClick={() => void save(true)}>生成商业发票及装箱单</Button>}
      </div>}
      {feedback?.mode === mode && <p role="status" className="text-sm text-emerald-200">{feedback.text}</p>}
    </>}
    {error && <p role="alert" className="text-sm text-rose-200">{error} <button type="button" className="underline"
      onClick={() => { setError(""); setAttempt(value => value + 1); }}>重新读取</button></p>}
  </div>;
}
