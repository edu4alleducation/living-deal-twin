"use client";

import { useEffect, useRef, useState } from "react";
import { Dropdown } from "@/components/dropdown";
import { Button, Icon, fieldClass } from "@/components/ui";
import { regionFlag } from "@/lib/display-format";
import type { components } from "@/lib/generated/api";
import { ApiError, productApi } from "@/lib/product-api/client";

type Catalogue = components["schemas"]["Catalogue"];

function useCatalogue(companyId: string) {
  const [data, setData] = useState<Catalogue | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    productApi.getQuoteCatalogue(companyId).then(value => {
      if (active) setData(value);
    }).catch(reason => {
      if (active) setError(reason instanceof ApiError ? reason.message : "暂时无法读取报价设置。");
    });
    return () => { active = false; };
  }, [companyId, attempt]);
  return { data, setData, error, setError, retry: () => { setError(""); setAttempt(value => value+1); } };
}

export function CompanyQuoteLogo({ companyId, canEdit }: { companyId: string; canEdit: boolean }) {
  const { data, setData, error, setError, retry } = useCatalogue(companyId);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function upload(file: File) {
    if (!data || !canEdit || busy) return;
    setBusy(true);
    setError("");
    try {
      setData(await productApi.saveQuoteLogo(companyId, data.revision, file));
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "暂时无法保存公司标志。");
    } finally {
      setBusy(false);
    }
  }

  return <section className="grid gap-2" aria-label="公司标志">
    {data?.has_logo ? <div className="w-fit max-w-full rounded-md bg-white px-3 py-2">
      {/* eslint-disable-next-line @next/next/no-img-element -- The workspace image is private and must bypass shared image caching. */}
      <img src={`/api/v1/companies/${companyId}/quote-catalogue/logo?v=${encodeURIComponent(data.revision)}`}
        className="max-h-11 w-auto max-w-full" alt="公司标志" />
    </div> : <Icon name="building" size={30} />}
    {data && canEdit ? <div>
      <Button type="button" tone="quiet" disabled={busy} onClick={() => input.current?.click()}>{busy ? "保存中…" : data.has_logo ? "更换报价标志" : "上传报价标志"}</Button>
      <input ref={input} hidden type="file" accept="image/png,image/jpeg,image/webp" aria-label="上传公司标志" onChange={event => {
        const file = event.target.files?.[0];
        event.currentTarget.value = "";
        if (file) void upload(file);
      }} />
    </div> : null}
    {error && <p role="alert" className="text-xs text-rose-200">{error} <button type="button" onClick={retry}>重试</button></p>}
  </section>;
}

export function CompanyQuotePrices({ companyId, canEdit }: { companyId: string; canEdit: boolean }) {
  const { data, setData, error, setError, retry } = useCatalogue(companyId);
  const [marketCode, setMarket] = useState("DE");
  const [edit, setEdit] = useState<{ productId: string; currency: string; price: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const market = data?.markets.find(item => item.code === marketCode);

  async function save() {
    if (!data || !edit || busy) return;
    setBusy(true);
    setSaved(false);
    setError("");
    try {
      setData(await productApi.saveQuotePrice(companyId, {
        revision: data.revision, product_id: edit.productId, market: marketCode,
        currency: edit.currency.trim().toUpperCase(), unit_price: edit.price,
      }));
      setEdit(null);
      setSaved(true);
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "暂时无法保存市场价格。");
    } finally {
      setBusy(false);
    }
  }

  return <section className="signal-panel my-5 grid gap-4 p-4" aria-labelledby="quote-catalogue-heading">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 id="quote-catalogue-heading" className="font-semibold">产品报价价格</h3>
      {data && <div className="w-44"><Dropdown label="报价市场" searchable value={marketCode} disabled={busy}
        options={data.markets.map(item => ({ value: item.code, label: item.names[1] ?? item.names[0], flag: regionFlag(item.code) }))}
        onChange={value => { setMarket(value); setEdit(null); setSaved(false); }} /></div>}
    </div>
    {data && market && <div className="overflow-x-auto"><table className="w-full text-left text-sm">
      <thead className="text-slate-400"><tr><th className="p-2">型号</th><th className="p-2">币种</th><th className="p-2">默认报价单价</th>{canEdit && <th className="p-2"><span className="sr-only">操作</span></th>}</tr></thead>
      <tbody>{data.products.map(product => {
        const override = product.overrides?.[marketCode];
        const price = override?.unit_price ?? (data.seeded ? market.prices[product.sku.toUpperCase()] : undefined);
        const currency = override?.currency ?? market.currency;
        return <tr key={product.id} className="border-t border-white/10">
          <th scope="row" className="p-2 font-medium">{product.sku}</th>
          <td className="p-2">{regionFlag(marketCode)} {currency}</td>
          <td className="p-2 tabular-nums">{price === undefined ? "未设置" : Number(price).toLocaleString("zh-CN", { maximumFractionDigits: 3 })}</td>
          {canEdit && <td className="p-2 text-right"><Button tone="quiet" type="button" disabled={busy}
            onClick={() => { setEdit({ productId: product.id, currency, price: price === undefined ? "" : String(price) }); setSaved(false); }}
            aria-label={`编辑 ${product.sku} 价格`}>编辑</Button></td>}
        </tr>;
      })}</tbody>
    </table></div>}
    {edit && <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); void save(); }}>
      <label className="grid gap-1">币种<input className={fieldClass()} required pattern="[a-zA-Z]{3}" maxLength={3}
        value={edit.currency} onChange={event => setEdit({ ...edit, currency: event.target.value })} /></label>
      <label className="grid gap-1">单价<input className={fieldClass()} required type="number" min="0" step="0.001"
        value={edit.price} onChange={event => setEdit({ ...edit, price: event.target.value })} /></label>
      <Button disabled={busy}>保存价格</Button>
      <Button tone="quiet" type="button" disabled={busy} onClick={() => setEdit(null)}>取消</Button>
    </form>}
    {saved && <p role="status" className="text-sm text-emerald-200">价格已保存</p>}
    {error && <p role="alert" className="text-sm text-rose-200">{error} <button type="button" onClick={retry}>重试</button></p>}
  </section>;
}
