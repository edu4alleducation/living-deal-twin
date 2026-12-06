"use client";

import { Button, Icon, StatusPill, fieldClass } from "./ui";
import type { components } from "@/lib/generated/api";

type Freight = NonNullable<components["schemas"]["SalesTerms-Output"]["freight"]>;
const actionClass = "rounded px-1 py-1 text-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-2";
const amountFormat = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 });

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
  const eligible = options.filter(option => option.valid_to >= today && option.carrier.trim()
    && option.transit_days > 0 && String(option.cost).trim() !== "" && Number(option.cost) >= 0);
  const cheapest = eligible.length > 1
    ? [...eligible].sort((a, b) => Number(a.cost) - Number(b.cost) || a.transit_days - b.transit_days)[0]
    : undefined;
  const fastest = eligible.length > 1
    ? [...eligible].sort((a, b) => a.transit_days - b.transit_days || Number(a.cost) - Number(b.cost))[0]
    : undefined;
  const charge = Number(freight.charge ?? 0);
  const margin = current && String(current.cost).trim() !== "" && freight.charge != null
    ? charge - Number(current.cost)
    : null;
  function edit(index: number, changes: Partial<(typeof options)[number]>) {
    onChange({ ...freight, options: options.map((item, row) => row === index ? { ...item, ...changes } : item) });
  }
  return <fieldset className="grid gap-3 rounded-lg border border-white/15 p-3">
    <legend className="px-2 font-semibold">报价运费</legend>
    <label className="grid gap-1">向买方收取的运费（{currency}）<input required type="number" min="0" step="0.001"
      className={fieldClass()} value={freight.charge ?? ""} onChange={event => onChange({ ...freight, charge: event.target.value || null })} /></label>
    {options.map((option, index) => {
      const isSelected = selected === index;
      const expired = Boolean(option.valid_to && option.valid_to < today);
      const facts = [
        String(option.cost).trim() !== "" ? `成本 ${currency} ${amountFormat.format(Number(option.cost))}` : "",
        option.transit_days > 0 ? `预计 ${option.transit_days} 天` : "",
        option.valid_to ? `有效至 ${option.valid_to}` : "",
      ].filter(Boolean).join(" · ");
      return <details key={index} className="group/carrier rounded-lg border border-white/15" open={!isSelected || expired}>
        <summary className="cursor-pointer list-none rounded-lg px-3 py-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
          <span className="flex items-start gap-2">
            <span className="mt-1 shrink-0 text-slate-300 group-open/carrier:rotate-90"><Icon name="chevron" size={15} /></span>
            <span className="min-w-0 flex-1">
              <span className="block break-words font-medium">{option.carrier || "新承运方案"}</span>
              {facts && <span className="block text-sm text-slate-300">{facts}</span>}
            </span>
            {expired ? <StatusPill tone="warn">已过期</StatusPill> : isSelected && <StatusPill tone="good">已选</StatusPill>}
          </span>
        </summary>
        <div className="grid items-end gap-3 border-t border-white/10 p-3 sm:grid-cols-2">
          <label className="grid gap-1">承运方／服务<input required className={fieldClass()} maxLength={160}
            value={option.carrier} onChange={event => edit(index, { carrier: event.target.value })} /></label>
          <label className="grid gap-1">运费成本（{currency}）<input required type="number" min="0" step="0.001"
            className={fieldClass()} value={option.cost} onChange={event => edit(index, { cost: event.target.value })} /></label>
          <label className="grid gap-1">预计运输天数<input required type="number" min="1" max="365" className={fieldClass()}
            value={option.transit_days || ""} onChange={event => edit(index, { transit_days: Number(event.target.value) })} /></label>
          <label className="grid gap-1">承运报价有效至<input required type="date" className={fieldClass()}
            value={option.valid_to} onChange={event => edit(index, { valid_to: event.target.value })} /></label>
          <div className="col-span-full flex flex-wrap items-center gap-x-3 gap-y-1">
            {!isSelected && <Button type="button" tone="quiet" disabled={!eligible.includes(option)}
              onClick={() => onChange({ ...freight, selected: index })}>选择此方案</Button>}
            <button type="button" className={`${actionClass} text-slate-300`} onClick={() => onChange({ ...freight,
              options: options.filter((_, row) => row !== index),
              selected: selected == null || selected === index ? null : selected > index ? selected - 1 : selected,
            })}>移除此方案</button>
            {option === cheapest && <span className="text-sm text-sky-300">成本最低</span>}
            {option === fastest && <span className="text-sm text-sky-300">预计最快</span>}
            {isSelected && margin !== null && <span className="text-sm text-slate-300">
              运费毛利 {currency} {amountFormat.format(margin)}{charge > 0 && ` · ${(margin / charge * 100).toFixed(1)}%`}
            </span>}
          </div>
        </div>
      </details>;
    })}
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <button type="button" className={`${actionClass} inline-flex items-center gap-1 text-sky-300 disabled:opacity-50`}
        disabled={options.length >= 5} onClick={() => onChange({ ...freight,
          options: [...options, { carrier: "", cost: "", transit_days: 0, valid_to: "" }],
        })}><Icon name="plus" size={15} />添加承运报价</button>
      <button type="button" className={`${actionClass} text-slate-300`}
        onClick={() => onChange(null)}>移除报价运费</button>
    </div>
  </fieldset>;
}

