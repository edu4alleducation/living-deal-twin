"use client";

import { Button, fieldClass } from "./ui";
import type { components } from "@/lib/generated/api";

type Freight = NonNullable<components["schemas"]["SalesTerms-Output"]["freight"]>;

export function QuoteFreightEditor({ freight, currency, onChange }: {
  freight?: Freight | null; currency?: string | null; onChange: (value: Freight | null) => void;
}) {
  if (!freight) return <div>
    <Button type="button" tone="quiet" disabled={!currency}
      onClick={() => onChange({ options: [], selected: null, charge: null })}>添加报价运费</Button>
  </div>;
  const options = freight.options ?? [];
  const selected = freight.selected;
  const current = selected == null ? undefined : options[selected];
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
  const eligible = options.filter(option => option.valid_to >= today && option.carrier && option.transit_days > 0);
  const cheapest = [...eligible].sort((a, b) => Number(a.cost) - Number(b.cost) || a.transit_days - b.transit_days)[0];
  const fastest = [...eligible].sort((a, b) => a.transit_days - b.transit_days || Number(a.cost) - Number(b.cost))[0];
  const charge = Number(freight.charge ?? 0);
  function edit(index: number, changes: Partial<(typeof options)[number]>) {
    onChange({ ...freight, options: options.map((item, row) => row === index ? { ...item, ...changes } : item) });
  }
  return <fieldset className="grid gap-3 rounded-lg border border-white/15 p-3">
    <legend className="px-2 font-semibold">报价运费</legend>
    <p className="text-sm text-slate-300">报价需包含运费时，先录入并选择承运报价，再填写向买方收取的运费。无需报价运费时，可移除此项。</p>
    {options.map((option, index) => <div key={index} className="grid items-end gap-2 rounded border border-white/10 p-3 sm:grid-cols-2">
      <label className="grid gap-1">承运方／服务<input required className={fieldClass()} maxLength={160}
        value={option.carrier} onChange={event => edit(index, { carrier: event.target.value })} /></label>
      <label className="grid gap-1">运费成本（{currency}）<input required type="number" min="0" step="0.001"
        className={fieldClass()} value={option.cost} onChange={event => edit(index, { cost: event.target.value })} /></label>
      <label className="grid gap-1">预计运输天数<input required type="number" min="1" max="365" className={fieldClass()}
        value={option.transit_days || ""} onChange={event => edit(index, { transit_days: Number(event.target.value) })} /></label>
      <label className="grid gap-1">承运报价有效至<input required type="date" className={fieldClass()}
        value={option.valid_to} onChange={event => edit(index, { valid_to: event.target.value })} /></label>
      <div className="col-span-full flex flex-wrap items-center gap-2">
        <Button type="button" tone={selected === index ? "default" : "quiet"} aria-pressed={selected === index}
          disabled={!eligible.includes(option)} onClick={() => onChange({ ...freight, selected: index })}>
          {selected === index ? "已选方案" : "选择此方案"}
        </Button>
        <Button type="button" tone="quiet" onClick={() => onChange({ ...freight,
          options: options.filter((_, row) => row !== index),
          selected: selected == null || selected === index ? null : selected > index ? selected - 1 : selected,
        })}>移除此方案</Button>
        {option === cheapest && <span className="text-sm text-sky-300">成本最低</span>}
        {option === fastest && <span className="text-sm text-sky-300">预计最快</span>}
        {option.valid_to && option.valid_to < today && <span className="text-sm text-amber-200">已过期</span>}
      </div>
    </div>)}
    <div className="flex flex-wrap gap-2">
      <Button type="button" tone="quiet" disabled={options.length >= 5} onClick={() => onChange({ ...freight,
        options: [...options, { carrier: "", cost: "", transit_days: 0, valid_to: "" }],
      })}>添加承运报价</Button>
      <Button type="button" tone="quiet" onClick={() => onChange(null)}>移除报价运费</Button>
    </div>
    <label className="grid gap-1">向买方收取的运费（{currency}）<input required type="number" min="0" step="0.001"
      className={fieldClass()} value={freight.charge ?? ""} onChange={event => onChange({ ...freight, charge: event.target.value || null })} /></label>
    {current && freight.charge != null && <p className="text-sm text-slate-300">
      运费毛利 {currency} {(charge - Number(current.cost)).toLocaleString("zh-CN", { maximumFractionDigits: 3 })}
      {charge > 0 && ` · 毛利率 ${((charge - Number(current.cost)) / charge * 100).toFixed(1)}%`}
    </p>}
  </fieldset>;
}

