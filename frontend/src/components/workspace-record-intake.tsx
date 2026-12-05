"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";

import { ProductQuotePrices } from "@/components/company-quote-settings";
import { Button, fieldClass, Icon } from "@/components/ui";
import { shortRecordId } from "@/lib/display-format";
import { ApiError, workspaceRecordApi } from "@/lib/product-api/client";
import type {
  RecordCitation, RecordReview, ReviewKind, WorkspaceRecord, WorkspaceRecordKind,
} from "@/lib/product-api/workspace-records";
import styles from "./workspace-record-intake.module.css";

const labels: Record<string, string> = {
  company_name: "公司名称",
  jurisdiction: "国家/地区代码",
  description: "公司简介",
  registration: "注册编号",
  address: "注册地址",
  industry: "行业",
  website: "官网",
  phone: "电话",
  email: "电子邮箱",
  market: "主要市场",
  language: "业务语言",
  product_model: "产品型号",
  product_name: "产品名称",
  capability: "产品能力",
  certificate: "证书",
  rated_flow: "额定流量",
  rated_head: "额定扬程",
  rated_power: "额定功率",
  voltage: "电压",
  material: "材质",
};

const fieldsByKind = {
  company: ["company_name", "jurisdiction", "description", "registration", "address", "market", "language"],
  product: ["product_name", "product_model", "capability", "certificate", "rated_flow", "rated_head", "rated_power", "voltage", "material"],
};

function errorMessage(reason: unknown) {
  return reason instanceof ApiError ? reason.message : "操作未完成，请重试。";
}

export function IntakeDialog({ title, busy, close, children }: {
  title: string; busy: boolean; close: () => void; children: ReactNode;
}) {
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={heading} onCancel={(event) => {
    event.preventDefault();
    if (!busy) close();
  }}>
    <div className={styles.content}>
      <header className={styles.header}>
        <h2 id={heading}>{title}</h2>
        <Button type="button" tone="quiet" aria-label="关闭" onClick={close} disabled={busy}><Icon name="close" size={16} /></Button>
      </header>
      {children}
    </div>
  </dialog>;
}

export function IntakePdf({ kind, disabled, load, onLoaded, compact = false }: {
  kind: ReviewKind;
  compact?: boolean;
  disabled: boolean;
  load: (promise: Promise<RecordReview>, onLoaded: (value: RecordReview) => void) => void;
  onLoaded: (value: RecordReview) => void;
}) {
  const uploadInput = useRef<HTMLInputElement>(null);
  const [library, setLibrary] = useState<Awaited<ReturnType<typeof workspaceRecordApi.files>> | null>(null);
  const [folder, setFolder] = useState<string>();
  const [pickerBusy, setPickerBusy] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [previous, setPrevious] = useState<Array<string | undefined>>([]);

  async function browse(next: string | undefined, stack: Array<string | undefined>) {
    setPickerBusy(true);
    setPickerError(null);
    try {
      setLibrary(await workspaceRecordApi.files(next));
      setFolder(next);
      setPrevious(stack);
    } catch (error) {
      setPickerError(errorMessage(error));
    } finally {
      setPickerBusy(false);
    }
  }

  return <div className={compact ? styles.compactReview : styles.review}>
    <label className={compact ? "sr-only" : styles.field}>
      <span>上传 PDF</span>
      <input ref={uploadInput} className={compact ? undefined : fieldClass()} tabIndex={compact ? -1 : undefined} type="file" accept=".pdf,application/pdf" disabled={disabled || pickerBusy} onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) load(workspaceRecordApi.review(kind, file), onLoaded);
      }} />
    </label>
    {compact ? <Button type="button" tone="quiet" disabled={disabled || pickerBusy} onClick={() => uploadInput.current?.click()}>
      <Icon name="upload" size={15} />上传 PDF
    </Button> : null}
    {!library ? <Button type="button" tone="quiet" disabled={disabled || pickerBusy} onClick={() => { void browse(undefined, []); }}>从工作区文件选择</Button> : <div className={styles.review}>
      <div className={styles.header}>
        {previous.length ? <Button type="button" tone="quiet" disabled={pickerBusy || disabled} onClick={() => { void browse(previous.at(-1), previous.slice(0, -1)); }}>返回上一级</Button> : <span>工作区文件</span>}
        <Button type="button" tone="quiet" disabled={pickerBusy || disabled} onClick={() => setLibrary(null)}>收起</Button>
      </div>
      {pickerBusy ? <p role="status">正在读取文件…</p> : null}
      {library.folders.map((item) => <Button type="button" tone="quiet" key={item.id} disabled={pickerBusy || disabled} onClick={() => {
        void browse(item.id, [...previous, folder]);
      }}><Icon name="file" size={14} />{item.name}</Button>)}
      {library.files.map((item) => <Button type="button" tone="quiet" key={item.id} disabled={pickerBusy || disabled} onClick={() => {
        setLibrary(null);
        load(workspaceRecordApi.reviewStored(kind, item.id), onLoaded);
      }}>{item.filename}{library.files.filter(({ filename }) => filename === item.filename).length > 1
        ? ` · ${shortRecordId(item.id)}` : ""}</Button>)}
      {!library.files.length && !library.folders.length ? <p>此位置没有文件。</p> : null}
    </div>}
    {pickerBusy && !library ? <p role="status">正在读取文件…</p> : null}
    {pickerError ? <p className={styles.error} role="alert">{pickerError}</p> : null}
  </div>;
}

export function ReviewExcerpt({ review }: { review: RecordReview }) {
  return <div className={styles.review}>
    <a href={review.file.url} target="_blank" rel="noreferrer">{review.file.filename}</a>
    {review.excerpt ? <>
      <span className={styles.secondary}>第 {review.excerpt.page} 页</span>
      <blockquote className={styles.quote}>{review.excerpt.quote}</blockquote>
    </> : <p className={styles.secondary}>读取不到可靠文本，请打开 PDF 核对。</p>}
    {review.incomplete_pages.length ? <p className={styles.secondary}>第 {review.incomplete_pages.join("、")} 页需要查看原文。</p> : null}
  </div>;
}

type IntakeProps = {
  kind: WorkspaceRecordKind;
  label: string;
  recordId?: string;
  manufacturerId?: string;
  ourCompany?: boolean;
  onSaved: (record: WorkspaceRecord) => void;
};

export function RecordIntakeButton({ primary = false, iconOnly = false, triggerClassName = "signal-button", ...props }: IntakeProps & {
  primary?: boolean;
  iconOnly?: boolean;
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <Button type="button" tone={primary ? "default" : "quiet"} className={triggerClassName}
      aria-label={iconOnly ? props.label : undefined} title={iconOnly ? props.label : undefined} onClick={() => setOpen(true)}>
      <Icon name={props.recordId ? "edit" : "plus"} size={15} />{iconOnly ? null : props.label}
    </Button>
    {open ? <RecordIntake {...props} close={() => setOpen(false)} onSaved={(value) => {
      setOpen(false);
      props.onSaved(value);
    }} /> : null}
  </>;
}

function valuesFromRecord(kind: WorkspaceRecordKind, record: WorkspaceRecord): Record<string, string> {
  return kind === "company" ? {
    ...record.fields, company_name: record.name, jurisdiction: record.jurisdiction ?? "",
    description: record.description ?? "",
  } : { ...record.fields, product_name: record.name, product_model: record.sku ?? "" };
}

function RecordIntake({ kind, label, recordId, manufacturerId, ourCompany, onSaved, close }: IntakeProps & {
  close: () => void;
}) {
  const [current, setCurrent] = useState<WorkspaceRecord | null>(null);
  const [editing, setEditing] = useState<Record<string, string>>({});
  const [reviews, setReviews] = useState<RecordReview[]>([]);
  const [citations, setCitations] = useState<Record<string, RecordCitation>>({});
  const [matches, setMatches] = useState<WorkspaceRecord[] | null>(null);
  const [busy, setBusy] = useState(Boolean(recordId));
  const [failure, setFailure] = useState<string | null>(null);
  const product = kind === "product";
  const productEdit = product && Boolean(recordId);
  const [activePanel, setActivePanel] = useState<"details" | "pricing">("details");
  const [pricingOpened, setPricingOpened] = useState(false);
  const [priceBusy, setPriceBusy] = useState(false);
  const panelId = useId();
  const identityField = product ? "product_model" : "company_name";
  const manufacturer = current?.manufacturer_id ?? manufacturerId;
  const values = current ? { ...valuesFromRecord(kind, current), ...editing } : editing;

  useEffect(() => {
    if (!recordId) return;
    let cancelled = false;
    workspaceRecordApi.record(kind, recordId).then((item) => {
      if (!cancelled) setCurrent(item);
    }).catch((error) => {
      if (!cancelled) setFailure(errorMessage(error));
    }).finally(() => {
      if (!cancelled) setBusy(false);
    });
    return () => { cancelled = true; };
  }, [kind, recordId]);

  function change(field: string, value: string, source?: RecordCitation) {
    setMatches(null);
    setEditing((old) => ({ ...old, [field]: value }));
    setCitations((old) => {
      const next = { ...old };
      if (source) next[field] = source;
      else delete next[field];
      return next;
    });
  }

  async function run<T>(request: Promise<T>, result: (value: T) => void) {
    setBusy(true);
    setFailure(null);
    try {
      result(await request);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || priceBusy || (recordId && !current)) return;
    if (matches === null) {
      await run(workspaceRecordApi.matches(kind, values[identityField].trim(), manufacturer), (result) => {
        setMatches(result.items.filter((item) => item.id !== current?.id));
      });
      return;
    }
    const detailKeys = fieldsByKind[kind].slice(product ? 2 : 3);
    const fields = Object.fromEntries(detailKeys.filter((key) => editing[key]?.trim()).map((key) => [key, editing[key].trim()]));
    const filing = product
      ? { name: values.product_name.trim(), sku: values.product_model.trim(), manufacturer_id: manufacturer }
      : {
        name: values.company_name.trim(),
        jurisdiction: values.jurisdiction?.trim().toUpperCase() || null,
        description: values.description?.trim() || null,
        our_company: Boolean(ourCompany),
      };
    await run(workspaceRecordApi.save(kind, {
      ...filing, id: current?.id, revision: current?.revision,
      fields, file_ids: reviews.map(({ file }) => file.id), sources: Object.values(citations),
    }), onSaved);
  }

  const conflicts = matches?.filter((item) => product || !item.jurisdiction
    || !values.jurisdiction || item.jurisdiction === values.jurisdiction);
  const canSave = !conflicts?.length || Boolean(current);

  function selectPanel(panel: "details" | "pricing") {
    setActivePanel(panel);
    if (panel === "pricing") setPricingOpened(true);
  }

  return <IntakeDialog title={label} busy={busy || priceBusy} close={close}>
    {productEdit ? <div className={styles.tabs} role="tablist" aria-label="编辑产品">
      {(["details", "pricing"] as const).map(panel => <button key={panel} type="button" role="tab"
        id={`${panelId}-${panel}`} aria-controls={`${panelId}-${panel}-panel`}
        aria-selected={activePanel === panel} tabIndex={activePanel === panel ? 0 : -1}
        disabled={panel === "pricing" && !manufacturer}
        onClick={() => selectPanel(panel)}
        onKeyDown={event => {
          if (!manufacturer || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === "Home" ? "details" : event.key === "End" ? "pricing"
            : panel === "details" ? "pricing" : "details";
          selectPanel(next);
          document.getElementById(`${panelId}-${next}`)?.focus();
        }}>{panel === "details" ? "产品资料" : "报价价格"}</button>)}
    </div> : null}
    <div className={styles.panel} hidden={activePanel !== "details"}
      role={productEdit ? "tabpanel" : undefined} id={productEdit ? `${panelId}-details-panel` : undefined}
      aria-labelledby={productEdit ? `${panelId}-details` : undefined}>
      <IntakePdf kind={kind} compact={productEdit} disabled={busy || priceBusy || reviews.length >= 10}
        load={(request, done) => { void run(request, done); }} onLoaded={(review) => {
          setReviews((current) => current.some(({ file }) => file.id === review.file.id) ? current : [...current, review]);
          setMatches(null);
        }} />
      {reviews.map((review) => <div className={styles.review} key={review.file.id}>
        <ReviewExcerpt review={review} />
        {review.fields.map((proposal) => <div className={styles.review} key={JSON.stringify(proposal)}>
          <strong>{labels[proposal.field]} · {proposal.value}</strong>
          <span className={styles.secondary}>第 {proposal.page} 页 · {proposal.quote}</span>
          <Button type="button" tone="quiet" disabled={busy || citations[proposal.field] === proposal}
            onClick={() => change(proposal.field, proposal.field === "jurisdiction" ? proposal.value.toUpperCase() : proposal.value, proposal)}>
            {citations[proposal.field] === proposal ? "已采用" : "采用此字段"}
          </Button>
        </div>)}
        <Button type="button" tone="quiet" disabled={busy} onClick={() => {
          setReviews((items) => items.filter(({ file }) => file.id !== review.file.id));
          setCitations((old) => Object.fromEntries(Object.entries(old).filter(([, citation]) => citation.file_id !== review.file.id)));
          setMatches(null);
        }}>从本次复核移除文件</Button>
      </div>)}
      <form className={styles.panel} onSubmit={(event) => { void confirm(event); }}>
        <div className={productEdit ? `${styles.grid} ${styles.productGrid}` : styles.grid}>
          {fieldsByKind[kind].map((field, index) => <label key={field} className={styles.field}>
            <span>{labels[field]}{citations[field] ? " · 已引用 PDF" : ""}</span>
            <input className={fieldClass()} value={values[field] ?? ""} disabled={busy || priceBusy} required={index === 0 || (product && index === 1)}
              maxLength={field === "jurisdiction" ? 2 : field === "product_model" ? 100 : index === 0 ? 255 : 500}
              pattern={field === "jurisdiction" ? "[A-Za-z]{2}" : undefined}
              onChange={(event) => change(field, field === "jurisdiction" ? event.target.value.toUpperCase() : event.target.value)} />
          </label>)}
        </div>
        {matches !== null ? <div className={styles.review} role="status">
          <strong>{matches.length ? "匹配到已有记录" : current ? "将更新当前记录" : "将创建新记录"}</strong>
          {matches.map((item) => <Button type="button" tone="quiet" key={item.id} className={styles.match}
            disabled={busy || Boolean(recordId)} onClick={() => {
              setCurrent(item);
              setMatches(matches.filter(({ id }) => id !== item.id));
            }}>使用现有记录 · {item.name}{item.jurisdiction ? ` · ${item.jurisdiction}` : ""}</Button>)}
          {current ? <span>复核对象 · {current.name}</span> : null}
          {!canSave ? <span>请选用现有记录，或核对是否为不同注册地的公司。</span> : null}
        </div> : null}
        {failure ? <p role="alert" className={styles.error}>{failure}</p> : null}
        <div className={styles.actions}>
          <Button type="button" tone="quiet" disabled={busy || priceBusy} onClick={close}>取消</Button>
          <Button type="submit" disabled={busy || priceBusy || (matches !== null && !canSave) || Boolean(recordId && !current)}>
            {busy ? "处理中…" : matches === null ? "核对匹配记录" : "确认保存"}
          </Button>
        </div>
      </form>
    </div>
    {productEdit && <div className={styles.panel} hidden={activePanel !== "pricing"} role="tabpanel"
      id={`${panelId}-pricing-panel`} aria-labelledby={`${panelId}-pricing`}>
      {pricingOpened && manufacturer && recordId &&
        <ProductQuotePrices companyId={manufacturer} productId={recordId} busy={priceBusy} onBusyChange={setPriceBusy} />}
    </div>}
  </IntakeDialog>;
}

export function RecordSources({ kind, recordId }: { kind: WorkspaceRecordKind; recordId: string }) {
  const [record, setRecord] = useState<WorkspaceRecord | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const company = kind === "company";

  useEffect(() => {
    if (!company) return;
    let cancelled = false;
    workspaceRecordApi.record(kind, recordId).then(value => {
      if (!cancelled) setRecord(value);
    }).catch(() => {
      // Company disclosures appear once the supplemental record has confirmed contents.
    });
    return () => { cancelled = true; };
  }, [company, kind, recordId]);

  async function load() {
    setLoading(true);
    setFailure(null);
    try {
      setRecord(await workspaceRecordApi.record(kind, recordId));
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }
  const fields = Object.entries(record?.fields ?? {}).filter(([, value]) => !company || value.trim());
  const hasSources = Boolean(record?.files.length || record?.sources.length);
  if (company && !hasSources && !fields.length) return null;
  return <details className={styles.review} onToggle={(event) => {
    if (!company && event.currentTarget.open) void load();
  }}>
    <summary>{company ? hasSources ? "资料来源" : "补充资料" : "已核对的字段与 PDF"}</summary>
    {loading ? <span role="status">正在读取来源…</span> : null}
    {failure ? <p role="alert" className={styles.error}>{failure}</p> : null}
    {record && !hasSources && !fields.length ? <p className={styles.secondary}>还没有通过资料复核保存的字段或文件。</p> : null}
    {record ? <ul className={styles.sourceList}>
      {fields.map(([field, value]) => <li key={field}>{labels[field] ?? field} · {value}</li>)}
      {record.sources.map((source) => {
        const file = record.files.find(({ id }) => id === source.file_id);
        return <li className={styles.review} key={JSON.stringify(source)}>
          <strong>{labels[source.field] ?? source.field} · {source.value}</strong>
          <blockquote className={styles.quote}>{source.quote}</blockquote>
          {file ? <a href={file.url + `#page=${source.page}`} target="_blank" rel="noreferrer">{file.filename} · 第 {source.page} 页</a> : null}
        </li>;
      })}
      {record.files.map((file) => <li key={file.id}><a href={file.url} target="_blank" rel="noreferrer">{file.filename}</a></li>)}
    </ul> : null}
  </details>;
}
