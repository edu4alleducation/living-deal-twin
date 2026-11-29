"use client";

import { useState } from "react";

import { Button, fieldClass, Icon } from "@/components/ui";
import { IntakeDialog, IntakePdf, ReviewExcerpt } from "@/components/workspace-record-intake";
import { ApiError, productApi, workspaceRecordApi } from "@/lib/product-api/client";
import type { ComplianceLibraryItem, ComplianceOption } from "@/lib/product-api/compliance-types";
import type { RecordReview } from "@/lib/product-api/workspace-records";
import { TwinSelector } from "./twin-selector";
import styles from "@/components/workspace-record-intake.module.css";
import libraryStyles from "./library.module.css";

export function CompliancePdfIntakeButton({ country, onAdded }: {
  country?: string; onAdded: (value: ComplianceLibraryItem) => void;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={libraryStyles.addReference} onClick={() => setOpen(true)}>
      <Icon name="upload" size={16} />上传合规 PDF
    </button>
    {open ? <PdfIntake country={country} close={() => setOpen(false)} onAdded={(item) => {
      setOpen(false);
      onAdded(item);
    }} /> : null}
  </>;
}

function message(error: unknown) {
  return error instanceof ApiError ? error.message : "合规资料操作未完成，请重试。";
}

function PdfIntake({ country, close, onAdded }: {
  country?: string; close: () => void; onAdded: (value: ComplianceLibraryItem) => void;
}) {
  const [review, setReview] = useState<RecordReview | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [jurisdiction, setJurisdiction] = useState(country && /^[A-Z]{2}$/.test(country) ? country : "");
  const [twins, setTwins] = useState<string[]>([]);
  const [companyQuery, setCompanyQuery] = useState("");
  const [companyOptions, setCompanyOptions] = useState<ComplianceOption[]>([]);
  const [companies, setCompanies] = useState<ComplianceOption[]>([]);
  const [productOptions, setProductOptions] = useState<ComplianceOption[] | null>(null);
  const [products, setProducts] = useState<ComplianceOption[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run<T>(request: Promise<T>, result: (value: T) => void) {
    setBusy(true);
    setError(null);
    try {
      result(await request);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }

  const choose = (items: ComplianceOption[], item: ComplianceOption) =>
    items.some(({ id }) => id === item.id) ? items.filter(({ id }) => id !== item.id) : [...items, item];

  return <IntakeDialog title="复核合规 PDF" busy={busy} close={close}>
    <IntakePdf kind="compliance" disabled={busy} load={(request, loaded) => { void run(request, loaded); }}
      onLoaded={(value) => {
        setReview(value);
        setTitle(value.file.filename.replace(/\.pdf$/i, ""));
      }} />
    {busy && !review ? <p role="status">正在读取 PDF…</p> : null}
    {review ? <>
      <ReviewExcerpt review={review} />
      <details className={styles.review}>
        <summary>关联 Twin</summary>
        <TwinSelector selectedIds={twins} onChange={setTwins} deferInitialSearch disabled={busy} />
      </details>
      <details className={styles.review}>
        <summary>关联公司或产品</summary>
        <div className={styles.grid}>
          <label className={styles.field}><span>公司名称</span><input type="search" className={fieldClass()} value={companyQuery} onChange={(event) => setCompanyQuery(event.target.value)} maxLength={200} disabled={busy} /></label>
          <Button type="button" tone="quiet" disabled={busy} onClick={() => {
            void run(Promise.all([productApi.listCompanies({ q: companyQuery.trim() || undefined, limit: 15 }), productApi.getKnowledge()]), ([result, kb]) => {
              const partners = result.items.map(({ id, legal_name }) => ({ id, label: legal_name }));
              const manufacturer = kb.manufacturer;
              if (manufacturer && manufacturer.legal_name.toLowerCase().includes(companyQuery.trim().toLowerCase()) && !partners.some(({ id }) => id === manufacturer.id)) {
                partners.unshift({ id: manufacturer.id, label: manufacturer.legal_name });
              }
              setCompanyOptions(partners);
            });
          }}>搜索公司</Button>
        </div>
        <AssociationChoices items={companyOptions} selected={companies} toggle={(item) => setCompanies(choose(companies, item))} disabled={busy} />
        {productOptions === null ? <Button type="button" tone="quiet" disabled={busy} onClick={() => {
          void run(productApi.getKnowledge(), (kb) => setProductOptions(kb.products.map(({ id, sku, name }) => ({ id, label: sku + " · " + name }))));
        }}>读取产品目录</Button> : productOptions.length ? <AssociationChoices items={productOptions} selected={products} toggle={(item) => setProducts(choose(products, item))} disabled={busy} /> : <p>产品目录为空。</p>}
      </details>
      <form className={styles.content} onSubmit={(event) => {
        event.preventDefault();
        if (busy || !title.trim()) return;
        void run(workspaceRecordApi.compliance({
          file_id: review.file.id, title: title.trim(), jurisdiction: jurisdiction.trim() || null, description,
          twin_ids: twins, company_ids: companies.map(({ id }) => id), product_ids: products.map(({ id }) => id),
        }), onAdded);
      }}>
        <div className={styles.grid}>
          <label className={styles.field}><span>资料标题</span><input className={fieldClass()} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={255} required disabled={busy} /></label>
          <label className={styles.field}><span>适用国家/地区代码</span><input className={fieldClass()} value={jurisdiction} onChange={(event) => setJurisdiction(event.target.value.toUpperCase())} maxLength={2} pattern="[A-Z]{2}" disabled={busy} /></label>
        </div>
        <label className={styles.field}><span>适用范围或说明</span><textarea className={fieldClass()} value={description} onChange={(event) => setDescription(event.target.value)} maxLength={1200} rows={2} disabled={busy} /></label>
        <div className={styles.actions}><Button type="submit" disabled={busy}>{busy ? "处理中…" : "确认保存到合规资料库"}</Button></div>
      </form>
    </> : null}
    {error ? <p role="alert" className={styles.error}>{error}</p> : null}
  </IntakeDialog>;
}

function AssociationChoices({ items, selected, toggle, disabled }: {
  items: ComplianceOption[]; selected: ComplianceOption[];
  toggle: (item: ComplianceOption) => void; disabled: boolean;
}) {
  const all = new Map([...selected, ...items].map((item) => [item.id, item]));
  return <div className={styles.grid}>{Array.from(all.values()).map((item) => <label key={item.id}>
    <input type="checkbox" checked={selected.some(({ id }) => id === item.id)} onChange={() => toggle(item)} disabled={disabled} /> {item.label}
  </label>)}</div>;
}
