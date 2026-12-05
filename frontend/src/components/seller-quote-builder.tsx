"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button, ErrorState, Icon, LoadingBlock, StatusPill, fieldClass } from "@/components/ui";
import styles from "./seller-quote-builder.module.css";
import { Dropdown } from "@/components/dropdown";
import { regionFlag, regionLabel } from "@/lib/display-format";
import type { components } from "@/lib/generated/api";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { DealDetail } from "@/lib/product-api/types";

type Schemas = components["schemas"];
type Terms = Schemas["SalesTerms-Output"];
type Line = Schemas["SalesLine-Output"];
type Delivery = Schemas["DeliveryCase"];
type Offer = Schemas["SalesOffer"];

const displayLanguages = new Intl.DisplayNames("zh-CN", { type: "language" });
const specialLanguage: Record<string, string> = { "zh-Hans": "简体中文", "zh-Hant": "繁體中文", en: "English", de: "Deutsch" };
function languageName(code: string) {
  return specialLanguage[code] ?? displayLanguages.of(code) ?? code;
}

function amount(price: string | number | null | undefined) {
  const [units, fraction = ""] = String(price || "0").split(".");
  if (!/^\d+$/.test(units) || !/^\d{0,3}$/.test(fraction)) return BigInt(0);
  return BigInt(units) * BigInt(1000) + BigInt(fraction.padEnd(3, "0"));
}
function amountText(value: bigint) {
  return `${(value / BigInt(1000)).toLocaleString("zh-CN")}.${String(value % BigInt(1000)).padStart(3, "0").replace(/0$/, "")}`;
}

type Freight = NonNullable<Terms["freight"]>;

function QuoteFreightEditor({ freight, currency, onChange }: {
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
    <p className="text-sm text-slate-300">录入承运方报价并比较。成本、运价有效期及毛利仅供内部核对。</p>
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

export function ApprovedSellerQuote({ deal, data, revisions = false }: { deal: DealDetail; data: Delivery; revisions?: boolean }) {
  const offers = data.record.sales_offers ?? [];
  const current = offers.at(-1);
  const externalId = data.record.external_quote_document_id;
  const external = deal.documents.find(doc => doc.id === externalId);
  const active = externalId ? null : current;

  function file(id: string, label: string) {
    return <a key={id} href={`/api/v1/deals/${deal.id}/documents/${id}/file`} target="_blank" rel="noreferrer"
      className={styles.file}><Icon name="file" size={17} /><span>{label}</span><Icon name="external" size={15} /></a>;
  }

  function row(offer: Schemas["SalesIssue"], expanded = false) {
    const { terms } = offer;
    const lines = terms.lines ?? [];
    const total = lines.reduce((sum, line) => sum + amount(line.unit_price) * BigInt(line.quantity), amount(terms.freight?.charge));
    const price = (value: bigint) => `${terms.currency} ${amountText(value)}`;
    const issuedOn = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date(offer.issued_at));
    const deposit = terms.deposit_percent ?? 30;
    return <div key={offer.number} className={styles.offer}>
      <div className={styles.overview}>
        <div><h4>{offer.reference}</h4><p>签发日期 <time dateTime={issuedOn}>{issuedOn}</time>
          {offer.valid_to && <> · 有效至 <time dateTime={offer.valid_to}>{offer.valid_to}</time></>}</p></div>
        <div className={styles.total}><span>未税合计</span><strong>{price(total)}</strong></div>
      </div>
      {expanded && <>
        <div className={styles.tableScroll}>
          <table className={styles.table}>
            <thead><tr><th scope="col">型号 / 产品说明</th><th scope="col">数量</th><th scope="col">未税单价</th><th scope="col">未税金额</th></tr></thead>
            <tbody>{lines.map(line => <tr key={line.sku}>
              <th scope="row">{line.sku}{line.description && <span>{line.description}</span>}</th>
              <td>{line.quantity}</td><td>{price(amount(line.unit_price))}</td><td>{price(amount(line.unit_price) * BigInt(line.quantity))}</td>
            </tr>)}{terms.freight?.charge != null && <tr><th scope="row" colSpan={3}>运费</th><td>{price(amount(terms.freight.charge))}</td></tr>}</tbody>
          </table>
        </div>
        <dl className={styles.terms}>
          <div><dt>交货条件</dt><dd>{terms.delivery_term} {terms.delivery_place}</dd></div>
          <div><dt>付款条件</dt><dd>{deposit}% 预付 · {100 - deposit}% {terms.balance_due === "shipment_documents" ? "凭约定装运单证支付" : "出厂验收后、发运前支付"}</dd></div>
        </dl>
      </>}
      <div className={styles.files} aria-label="报价 PDF">
        {Object.entries(offer.documents).map(([code, id]) => file(id, `${languageName(code)} PDF`))}
      </div>
    </div>;
  }

  if (!active && !externalId && !offers.length) return null;
  const history = active ? offers.slice(0, -1) : offers;
  return <section className={styles.approved} aria-label="已批准的我方报价">
    <header className={styles.heading}><Icon name="file" size={20} /><h3>已批准的我方报价</h3><StatusPill tone="good">已批准</StatusPill></header>
    {active ? row(active, revisions) : externalId ? file(externalId, external?.title ?? "查看报价 PDF") : null}
    {revisions && history.length > 0 ? <details>
      <summary>历史版本</summary>
      <div className={styles.history}>{[...history].reverse().map(offer => row(offer))}</div>
    </details> : null}
  </section>;
}

export function SellerQuoteBuilder({ deal, data, canEdit, onUpdate, onDraftSaved, onUpload }: {
  deal: DealDetail; data: Delivery; canEdit: boolean; onUpdate: (value: Delivery) => void;
  onDraftSaved: () => void; onUpload?: () => void;
}) {
  const [offer, setOffer] = useState<Offer | null>(null);
  const [terms, setTerms] = useState<Terms | null>(null);
  const [loadedId, setLoadedId] = useState("");
  const [edit, setEdit] = useState(!data.record.sales_offers?.length && !data.record.external_quote_document_id);
  const [preview, setPreview] = useState("");
  const [source, setSource] = useState<"generate" | "upload">("generate");
  const [file, setFile] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!canEdit) return;
    let active = true;
    productApi.getSellerQuote(deal.id).then(result => {
      if (!active) return;
      setOffer(result);
      if (loadedId !== deal.id) {
        setLoadedId(deal.id);
        setTerms(result.draft?.terms ?? result.offers.at(-1)?.terms ?? result.defaults);
        setEdit(Boolean(result.draft) || (!result.offers.length && !data.record.external_quote_document_id));
      }
    }).catch(reason => { if (active) setError(reason instanceof ApiError ? reason.message : "无法读取我方报价。"); });
    return () => { active = false; };
  }, [deal.id, data.revision, data.record.external_quote_document_id, canEdit, attempt, loadedId]);

  const selected = terms?.languages ?? [];
  const approvedIds = new Set((data.record.sales_offers ?? []).flatMap(item => Object.values(item.documents)));
  const uploaded = deal.documents.filter(doc => doc.review_state === "accepted" && !approvedIds.has(doc.id));
  const lines = terms?.lines ?? [];
  const dirty = JSON.stringify(offer?.draft?.terms) !== JSON.stringify(terms);
  const latestRevision = Math.max(offer?.base_revision ?? 0, data.revision);

  function patchTerms(changes: Partial<Terms>) {
    setTerms(current => current ? { ...current, ...changes } : null);
    setPreview("");
  }
  function updateLine(index: number, change: Partial<Line>) {
    patchTerms({ lines: lines.map((line, row) => row === index ? { ...line, ...change } : line) });
  }
  function setMarket(market: string) {
    if (!offer) return;
    const nextPrices = offer.catalogue[market];
    const available = lines.map(line => nextPrices?.[line.sku.toUpperCase()]);
    const currencies = [...new Set(available.map(price => price?.currency).filter(Boolean))];
    const currency = currencies.length === 1 ? currencies[0] : null;
    const oldDefaults = offer.default_languages_by_market[terms?.market ?? ""] ?? offer.defaults.languages;
    const notes = terms?.notes ?? {};
    const followsDefaults = JSON.stringify(selected) === JSON.stringify(oldDefaults) && !Object.keys(notes).length;
    patchTerms({
      market, currency, ...(currency !== terms?.currency ? { freight: null } : {}), ...(followsDefaults ? { languages: offer.default_languages_by_market[market] } : {}),
      lines: lines.map((line, index) => ({
        ...line, unit_price: currency === available[index]?.currency ? available[index]?.unit_price : null,
      })),
    });
  }
  function chooseLanguage(code: string, add: boolean) {
    if (!terms) return;
    const notes = { ...terms.notes };
    if (!add) delete notes[code];
    patchTerms({ languages: add ? [...selected, code] : selected.filter(value => value !== code), notes });
  }
  function actionError(reason: unknown) {
    setError(reason instanceof ApiError ? reason.message : "暂时无法更新报价，请重试。");
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!terms || busy || !selected.length) return;
    setBusy(true);
    setError("");
    try {
      const result = await productApi.saveSellerQuote(deal.id, { base_revision: latestRevision, terms });
      setOffer(result);
      setTerms(result.draft?.terms ?? terms);
      setPreview(terms.languages[0]);
      onDraftSaved();
    } catch (reason) {
      actionError(reason);
    } finally {
      setBusy(false);
    }
  }
  async function approve(approvedDocument?: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = approvedDocument
        ? await productApi.approveExternalQuote(deal.id, latestRevision, approvedDocument)
        : await productApi.issueSellerQuote(deal.id, latestRevision);
      onUpdate(response);
      setEdit(false);
    } catch (reason) {
      actionError(reason);
    } finally {
      setBusy(false);
    }
  }

  return <div className="grid gap-4">
    <ApprovedSellerQuote deal={deal} data={data} revisions />
    {!edit && canEdit && <div><Button type="button" tone="quiet" onClick={() => setEdit(true)}>创建新版本</Button></div>}
    {edit && canEdit && <section className="signal-panel grid gap-5 rounded-xl p-5" aria-label="我方报价编辑器">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-lg font-semibold">我方报价</h2>{offer && <p className="text-sm text-slate-300">{offer.buyer} · {offer.reference}</p>}</div>
        <div className="flex gap-2" role="group" aria-label="报价来源">
          <Button type="button" tone={source === "generate" ? "default" : "quiet"} aria-pressed={source === "generate"} onClick={() => setSource("generate")}>生成报价单</Button>
          <Button type="button" tone={source === "upload" ? "default" : "quiet"} aria-pressed={source === "upload"} onClick={() => setSource("upload")}>使用已有报价</Button>
        </div>
      </div>
      {source === "upload" ? <div className="grid gap-3">
        <p className="text-sm text-slate-300">上传并复核报价 PDF 后，在这里选择该文件。</p>
        {onUpload && <div><Button type="button" tone="quiet" onClick={onUpload}>上传报价 PDF</Button></div>}
        <label className="grid gap-1">已审核的报价 PDF<select className={fieldClass()} value={file}
          onChange={event => setFile(event.target.value)}>
          <option value="">选择报价 PDF</option>{uploaded.map(doc => <option key={doc.id} value={doc.id}>{doc.title}</option>)}
        </select></label>
        <div><Button disabled={!file || busy} onClick={() => void approve(file)}>批准已有报价</Button></div>
      </div> : offer && terms ? <>
        <form className="grid gap-5" onSubmit={event => void save(event)}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Dropdown label="报价市场" value={terms.market ?? ""} searchable
              options={Object.keys(offer.catalogue).map(code => ({ value: code, label: regionLabel(code), flag: regionFlag(code) }))}
              onChange={setMarket} />
            <label className="grid gap-1">报价币种<input className={fieldClass()} value={terms.currency ?? ""} pattern="[A-Z]{3}" maxLength={3}
              required onChange={event => patchTerms({ currency: event.target.value.toUpperCase(), freight: null })} /></label>
          </div>
          <div className="grid gap-3">
            {lines.map((line, index) => {
              const saved = offer.catalogue[terms.market ?? ""]?.[line.sku.toUpperCase()];
              return <div key={index} className="grid gap-2 rounded border border-white/10 p-3 sm:grid-cols-[1fr_6rem_1fr_auto]">
                <label className="grid gap-1">型号<input required className={fieldClass()} value={line.sku}
                  onChange={event => updateLine(index, { sku: event.target.value.toUpperCase() })} /></label>
                <label className="grid gap-1">数量<input required type="number" min={1} max={9999999} className={fieldClass()} value={line.quantity || ""}
                  onChange={event => updateLine(index, { quantity: Number(event.target.value) })} /></label>
                <label className="grid gap-1">未税单价<input required type="number" min={0} step="0.001" className={fieldClass()}
                  value={line.unit_price ?? ""} onChange={event => updateLine(index, { unit_price: event.target.value || null })} /></label>
                <div className="flex flex-wrap items-end gap-1"><Button type="button" tone="quiet" disabled={!saved || saved.currency !== terms.currency}
                  onClick={() => updateLine(index, { unit_price: saved.unit_price })}>恢复默认价</Button>
                  <Button type="button" tone="quiet" disabled={lines.length <= 1}
                    onClick={() => patchTerms({ lines: lines.filter((_, row) => row !== index) })}>移除</Button></div>
                <label className="col-span-full grid gap-1">产品说明<textarea rows={2} maxLength={240} className={fieldClass()}
                  value={line.description ?? ""} onChange={event => updateLine(index, { description: event.target.value })} /></label>
              </div>;
            })}
            <div className="flex flex-wrap items-center justify-between gap-3"><Button type="button" tone="quiet" disabled={lines.length >= 12}
              onClick={() => patchTerms({ lines: [...lines, { sku: "", quantity: 1, description: "" }] })}>添加产品</Button>
              <div>未税合计 <strong className="ml-2 tabular-nums">{terms.currency} {amountText(lines.reduce(
                (sum, item) => sum + amount(item.unit_price) * BigInt(item.quantity), amount(terms.freight?.charge)))}</strong></div>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1">贸易术语<select className={fieldClass()} value={terms.delivery_term} onChange={event => patchTerms({ delivery_term: event.target.value as Terms["delivery_term"] })}>
              {["EXW", "FCA", "CPT", "CIP", "DAP", "DPU", "DDP", "FAS", "FOB", "CFR", "CIF"].map(term => <option key={term}>{term}</option>)}
            </select></label>
            <label className="grid gap-1">交货地点<input className={fieldClass()} maxLength={240} value={terms.delivery_place ?? ""}
              onChange={event => patchTerms({ delivery_place: event.target.value })} /></label>
            <label className="grid gap-1">有效期（天）<input required className={fieldClass()} type="number" min={1} max={365}
              value={terms.validity_days || ""} onChange={event => patchTerms({ validity_days: Number(event.target.value) })} /></label>
            <label className="grid gap-1">预付比例（%）<input className={fieldClass()} type="number" min={0} max={100}
              value={terms.deposit_percent ?? 30} onChange={event => patchTerms({ deposit_percent: Number(event.target.value) })} /></label>
            <label className="grid gap-1">余款支付条件<select className={fieldClass()} value={terms.balance_due ?? "factory_inspection"}
              onChange={event => patchTerms({ balance_due: event.target.value as Terms["balance_due"] })}>
              <option value="factory_inspection">出厂验收后、发运前</option>
              <option value="shipment_documents">凭约定装运单证</option>
            </select></label>
          </div>
          <QuoteFreightEditor freight={terms.freight} currency={terms.currency} onChange={freight => patchTerms({ freight })} />
          <fieldset className="grid gap-3"><legend className="mb-2 font-semibold">报价语言</legend>
            <div className="flex flex-wrap gap-2">
              {selected.map(code => <Button key={code} type="button" tone="quiet" aria-label={`移除 ${languageName(code)}`}
                onClick={() => chooseLanguage(code, false)}>{languageName(code)} ×</Button>)}
            </div>
            <Dropdown label="添加语言" searchable value="" disabled={selected.length >= 12}
              options={offer.supported_languages.filter(code => !selected.includes(code)).map(code => ({ value: code, label: languageName(code) }))}
              onChange={code => chooseLanguage(code, true)} />
            <details><summary>按语言添加备注</summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">{selected.map(code =>
                <label key={code} className="grid gap-1">{languageName(code)}备注<textarea rows={2} className={fieldClass()} maxLength={700}
                  value={terms.notes?.[code] ?? ""} onChange={event => patchTerms({ notes: { ...terms.notes, [code]: event.target.value } })} /></label>)}</div>
            </details>
          </fieldset>
          <div><Button type="submit" disabled={busy || !selected.length || !lines.length}>{busy ? "正在处理…" : "生成报价预览"}</Button></div>
        </form>
        {!dirty && preview && <section className="grid gap-3" aria-label="报价预览">
          <div className="flex flex-wrap gap-2">{selected.map(code => <Button key={code} type="button" tone={preview === code ? "default" : "quiet"} aria-pressed={preview === code} onClick={() => setPreview(code)}>{languageName(code)}</Button>)}</div>
          <iframe title={`${languageName(preview)}报价 PDF`} className="h-[34rem] w-full rounded bg-white"
            src={`/api/v1/deals/${deal.id}/seller-quote/preview/${preview}?v=${offer.base_revision}`} />
          <div><Button type="button" disabled={busy} onClick={() => void approve()}>批准我方报价</Button></div>
        </section>}
      </> : error ? <ErrorState message={error} onRetry={() => { setError(""); setAttempt(value => value+1); }} /> : <LoadingBlock lines={4} />}
      {error && offer && <p role="alert" className="text-sm text-rose-200">{error}</p>}
    </section>}
  </div>;
}
