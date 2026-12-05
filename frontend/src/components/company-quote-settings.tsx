"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Dropdown } from "@/components/dropdown";
import { Button, Icon, fieldClass } from "@/components/ui";
import { regionFlag } from "@/lib/display-format";
import type { components } from "@/lib/generated/api";
import { ApiError, productApi } from "@/lib/product-api/client";

import styles from "./own-company.module.css";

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

export function CompanyQuoteLogo({ companyId, editing = false, disabled = false, onBusyChange }: {
  companyId: string;
  editing?: boolean;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { data, setData, error, setError, retry } = useCatalogue(companyId);
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  async function upload() {
    if (!data || !file || busy || disabled) return;
    setBusy(true);
    onBusyChange?.(true);
    setError("");
    try {
      const current = await productApi.getQuoteCatalogue(companyId);
      setData(await productApi.saveQuoteLogo(companyId, current.revision, file));
      setFile(null);
      setSaved(true);
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "暂时无法保存公司标志。");
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  const preview = data?.has_logo ? <div className={styles.quoteLogoImage}>
    {/* eslint-disable-next-line @next/next/no-img-element -- The workspace image is private and must bypass shared image caching. */}
    <img src={`/api/v1/companies/${companyId}/quote-catalogue/logo?v=${encodeURIComponent(data.revision)}`} alt="公司标志" />
  </div> : <div className={styles.companyIcon} aria-hidden="true"><Icon name="building" size={32} /></div>;

  return <section className={editing ? styles.quoteLogoEditor : styles.quoteLogo} aria-label="公司标志">
    {editing ? <div className={styles.quoteLogo}>{preview}</div> : preview}
    {editing && <div className={styles.quoteLogoControls}>
      <span>公司标志</span>
      <div className="flex flex-wrap gap-2">
        <Button type="button" tone="quiet" className={styles.quietButton} disabled={!data || busy || disabled}
          onClick={() => input.current?.click()}>选择图片</Button>
        {file && <Button type="button" className={styles.primaryButton} disabled={busy || disabled}
          onClick={() => { void upload(); }}>{busy ? "保存中…" : "保存标志"}</Button>}
      </div>
      <input ref={input} hidden type="file" accept="image/png,image/jpeg,image/webp" aria-label="上传公司标志" onChange={event => {
        const selected = event.target.files?.[0];
        event.currentTarget.value = "";
        if (!selected) return;
        setFile(selected);
        setSaved(false);
        setError("");
      }} />
      {file && <p className={styles.quoteLogoFilename}>{file.name}</p>}
      {saved && <p role="status" className="text-sm text-emerald-200">公司标志已保存</p>}
      {error && <p role="alert" className="text-sm text-rose-200">{error} {!data && <button type="button" className="underline" onClick={retry}>重试</button>}</p>}
    </div>}
  </section>;
}

export function ProductQuotePrices({ companyId, productId, busy, onBusyChange }: {
  companyId: string;
  productId: string;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
}) {
  const { data, setData, error, setError, retry } = useCatalogue(companyId);
  const headingId = useId();
  const [selectedMarket, setMarket] = useState("DE");
  const [draft, setDraft] = useState<{ currency: string; price: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const market = data?.markets.find(item => item.code === selectedMarket) ?? data?.markets[0];
  const product = data?.products.find(item => item.id === productId);
  const override = market && product?.overrides?.[market.code];
  const defaultPrice = product && data?.seeded ? market?.prices[product.sku.toUpperCase()] : undefined;
  const price = override?.unit_price ?? defaultPrice;
  const currency = override?.currency ?? market?.currency ?? "";
  const values = draft ?? { currency, price: price === undefined ? "" : String(price) };

  async function save() {
    if (!data || !market || !product || !draft || busy) return;
    onBusyChange(true);
    setSaved(false);
    setError("");
    try {
      setData(await productApi.saveQuotePrice(companyId, {
        revision: data.revision, product_id: productId, market: market.code,
        currency: draft.currency.trim().toUpperCase(), unit_price: draft.price,
      }));
      setDraft(null);
      setSaved(true);
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "暂时无法保存市场价格。");
    } finally {
      onBusyChange(false);
    }
  }

  return <section className="grid gap-4" aria-labelledby={headingId}>
    <div>
      <h3 id={headingId} className="font-semibold">默认报价单价</h3>
      <p className="mt-1 text-sm text-slate-300">生成报价时按市场带入，可在单份报价中调整。</p>
    </div>
    {!data && !error && <p role="status" className="text-sm text-slate-300">正在读取报价价格…</p>}
    {data && (!market || !product) && <p className="text-sm text-slate-300">此产品暂无可用的报价价格设置。</p>}
    {data && market && product && <>
      <div className="grid max-w-xs gap-1 text-sm">
        <span aria-hidden="true">报价市场</span>
        <Dropdown label="报价市场" searchable value={market.code} disabled={busy}
          options={data.markets.map(item => ({ value: item.code, label: item.names[1] ?? item.names[0], flag: regionFlag(item.code) }))}
          onChange={value => { setMarket(value); setDraft(null); setSaved(false); setError(""); }} />
      </div>
      <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void save(); }}>
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3">
          <label className="grid min-w-0 gap-1 text-sm">币种代码
            <input className={fieldClass()} required pattern="[a-zA-Z]{3}" maxLength={3} disabled={busy}
              value={values.currency} onChange={event => { setDraft({ ...values, currency: event.target.value.toUpperCase() }); setSaved(false); }} />
          </label>
          <label className="grid min-w-0 gap-1 text-sm">单价
            <input className={fieldClass()} required type="number" min="0" step="0.001" disabled={busy}
              placeholder="未设置" value={values.price} onChange={event => { setDraft({ ...values, price: event.target.value }); setSaved(false); }} />
          </label>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3">
          {saved && <p role="status" className="text-sm text-emerald-200">价格已保存</p>}
          <Button disabled={busy || !draft}>{busy ? "保存中…" : "保存价格"}</Button>
        </div>
      </form>
    </>}
    {error && <p role="alert" className="text-sm text-rose-200">{error} <button type="button" className="underline" onClick={() => { setDraft(null); retry(); }}>重新读取</button></p>}
  </section>;
}
