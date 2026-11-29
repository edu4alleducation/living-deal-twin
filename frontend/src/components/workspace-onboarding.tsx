"use client";

import { useEffect, useState } from "react";

import { Dropdown } from "@/components/dropdown";
import { Button, ErrorState, fieldClass, LoadingBlock } from "@/components/ui";
import type { components } from "@/lib/generated/api";
import { ApiError, productApi } from "@/lib/product-api/client";

type View = components["schemas"]["OnboardingView"];
type Publish = components["schemas"]["PublishOnboarding"];
type Workflow = Publish["workflows"][number];
const profileKeys = ["registration", "address", "market", "language"] as const;

const fieldLabels = {
  company_name: "公司名称", jurisdiction: "注册地", registration: "注册编号", address: "地址",
  product_model: "产品型号", product_name: "产品名称", capability: "能力与规格",
  certificate: "证书资料", market: "市场", language: "业务语言",
};

function suggestions(view: View): Publish {
  const fields = view.files.flatMap((file) => file.fields);
  const company = Array.from(new Set(fields.filter((field) => field.field === "company_name").map((field) => field.value)));
  const jurisdictions = Array.from(new Set(fields
    .filter((field) => field.field === "jurisdiction" && /^[a-z]{2}$/i.test(field.value))
    .map((field) => field.value.toUpperCase())));
  const models = Array.from(new Set(fields.filter((field) => field.field === "product_model").map((field) => field.value)));
  const profile: NonNullable<Publish["profile_fields"]> = {};
  for (const key of profileKeys) {
    const values = Array.from(new Set(fields.filter((field) => field.field === key).map((field) => field.value)));
    if (values.length === 1) profile[key] = values[0];
  }
  return {
    company_name: company.length === 1 ? company[0] : "",
    jurisdiction: jurisdictions.length === 1 ? jurisdictions[0] : null,
    workflows: view.enabled.length ? view.enabled : Array.from(new Set(view.files.flatMap((file) => file.workflows))),
    default_workflow: view.default_workflow ?? null,
    profile_fields: profile,
    products: models.map((sku) => {
      const names = Array.from(new Set(fields.filter((field) => field.field === "product_name" && field.model === sku).map((field) => field.value)));
      return {
        sku, name: names.length === 1 ? names[0] : "", use_sourced_details: false,
        documents: view.files.filter((file) => file.fields.some((field) => field.model === sku || (field.field === "product_model" && field.value === sku))).map((file) => file.id),
      };
    }),
  };
}

function message(error: unknown) {
  return error instanceof ApiError ? error.message : "操作暂时失败，请重试。";
}

export function WorkspaceOnboarding({ onPublished }: { onPublished: () => void }) {
  const [view, setView] = useState<View | null>(null);
  const [draft, setDraft] = useState<Publish | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [filter, setFilter] = useState("");

  useEffect(() => {
    let cancelled = false;
    productApi.getOnboarding().then((result) => {
      if (!cancelled) {
        setView(result);
        setDraft(suggestions(result));
      }
    }).catch((reason: unknown) => { if (!cancelled) setError(message(reason)); });
    return () => { cancelled = true; };
  }, []);

  async function upload(files: File[]) {
    if (!view || busy || !files.length) return;
    setBusy("正在读取公司文件…");
    setError("");
    const updated = new Map(view.files.map((file) => [file.id, file]));
    const failed: string[] = [];
    try {
      for (const file of files) {
        try {
          const result = await productApi.uploadOnboardingDocument(file);
          updated.set(result.id, result);
        } catch (reason) {
          failed.push(`${file.name} · ${message(reason)}`);
        }
      }
      const next = { ...view, files: [...updated.values()] };
      setView(next);
      setDraft(suggestions(next));
      setError(failed.join("；"));
    } finally {
      setBusy("");
    }
  }

  async function remove(documentId: string) {
    if (!view || busy) return;
    setBusy("正在移除…");
    setError("");
    try {
      await productApi.discardOnboardingDocument(documentId);
      const next = { ...view, files: view.files.filter((file) => file.id !== documentId) };
      setView(next);
      setDraft(suggestions(next));
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy("");
    }
  }

  async function publish() {
    if (!draft || busy) return;
    setBusy("正在启用…");
    setError("");
    try {
      await productApi.publishOnboarding(draft);
      onPublished();
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy("");
    }
  }

  if (!view || !draft) return error ? <ErrorState message={error} /> : <LoadingBlock lines={3} />;
  const names = new Set(view.files.flatMap((file) => file.fields.filter((field) => field.field === "company_name").map((field) => field.value)));
  const ready = view.files.length && draft.company_name.trim() && draft.workflows.length &&
    draft.products.length && draft.products.every((product) => product.sku.trim() && product.name.trim());

  return <form aria-label="公司设置" className="mx-auto grid max-w-4xl gap-6" onSubmit={(event) => { event.preventDefault(); void publish(); }}>
    <section className="rounded-xl border border-white/15 bg-white/5 p-5">
      <h2 className="text-lg font-semibold">上传公司资料</h2>
      <label className="mt-3 grid gap-2">
        <span>公司简介、产品目录、测试报告或证书</span>
        <input type="file" accept="application/pdf,.pdf" multiple disabled={!!busy}
          onChange={(event) => { void upload(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
      </label>
      <div className="mt-3 grid gap-2">
        {view.files.map((file) => <div key={file.id} className="flex items-start justify-between gap-4 rounded-lg border border-white/10 p-3">
          <details>
            <summary>{file.filename}{file.needs_review ? " · 待核对" : ""}</summary>
            {file.incomplete_pages.length > 0 ? <p>未读完整的页码 {file.incomplete_pages.join("、")}</p> : null}
            <ul className="mt-2 grid gap-2 text-sm">{file.fields.map((field, index) =>
              <li key={index}>{fieldLabels[field.field]} · {field.value}<br /><span className="text-slate-300">第 {field.page} 页 · {field.quote}</span></li>
            )}</ul>
          </details>
          <Button type="button" tone="quiet" disabled={!!busy} onClick={() => void remove(file.id)}>移除</Button>
        </div>)}
      </div>
    </section>
    {view.files.length > 0 ? <section className="grid gap-4 rounded-xl border border-white/15 bg-white/5 p-5">
      <h2 className="text-lg font-semibold">核对并启用</h2>
      {names.size > 1 ? <p className="text-amber-200">文件中的公司名称不一致，请核对后填写。</p> : null}
      <label>公司名称<input className={fieldClass()} value={draft.company_name} onChange={(event) => setDraft({ ...draft, company_name: event.target.value })} /></label>
      <label>注册地（两位国家代码）<input className={fieldClass()} maxLength={2} value={draft.jurisdiction ?? ""} onChange={(event) => setDraft({ ...draft, jurisdiction: event.target.value.toUpperCase() || null })} /></label>
      <details className="rounded-lg border border-white/15 p-3">
        <summary>补充公司信息</summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {profileKeys.map((key) => <label key={key}>{fieldLabels[key]}
            <input className={fieldClass()} maxLength={255} value={draft.profile_fields?.[key] ?? ""}
              onChange={(event) => {
                const profile = { ...draft.profile_fields };
                if (event.target.value) profile[key] = event.target.value;
                else delete profile[key];
                setDraft({ ...draft, profile_fields: profile });
              }} />
          </label>)}
        </div>
      </details>
      <fieldset className="grid gap-2">
        <legend>产品</legend>
        {draft.products.map((product, index) => <div key={index} className="grid gap-2 rounded-lg border border-white/10 p-3 sm:grid-cols-2">
          <label>型号<input className={fieldClass()} value={product.sku} onChange={(event) => setDraft({ ...draft, products: draft.products.map((item, position) => position === index ? { ...item, sku: event.target.value } : item) })} /></label>
          <label>产品名称<input className={fieldClass()} value={product.name} onChange={(event) => setDraft({ ...draft, products: draft.products.map((item, position) => position === index ? { ...item, name: event.target.value } : item) })} /></label>
          <fieldset className="sm:col-span-2">
            <legend>关联资料</legend>
            {view.files.map((file) => <label className="mr-3 inline-flex gap-2" key={file.id}><input type="checkbox"
              checked={product.documents?.includes(file.id) ?? false} onChange={(event) => setDraft({ ...draft, products: draft.products.map((item, position) =>
                position === index ? { ...item, documents: event.target.checked ? [...(item.documents ?? []), file.id] : item.documents?.filter((id) => id !== file.id) } : item
              ) })} />{file.filename}</label>)}
          </fieldset>
          <label className="flex gap-2 sm:col-span-2">
            <input type="checkbox" checked={product.use_sourced_details ?? false} onChange={(event) =>
              setDraft({ ...draft, products: draft.products.map((item, position) =>
                position === index ? { ...item, use_sourced_details: event.target.checked } : item) })} />
            <span>已核对关联资料中的适用能力与证书</span>
          </label>
          <Button type="button" tone="quiet" onClick={() => setDraft({ ...draft, products: draft.products.filter((_, position) => position !== index) })}>移除产品</Button>
        </div>)}
        <Button type="button" tone="quiet" onClick={() => setDraft({ ...draft, products: [
          ...draft.products, { sku: "", name: "", documents: [], use_sourced_details: false },
        ] })}>添加产品</Button>
      </fieldset>
      <details className="rounded-lg border border-white/15 p-3">
        <summary>业务流程（可多选）{draft.workflows.length ? ` · 已选 ${draft.workflows.length} 项` : ""}</summary>
        <label className="block">搜索流程<input className={fieldClass()} type="search" value={filter} onChange={(event) => setFilter(event.target.value)} /></label>
        {view.workflows.filter((item) => `${item.label}${item.description}`.includes(filter)).map((item) => <label className="flex items-start gap-2 py-1" key={item.key}>
          <input type="checkbox" checked={draft.workflows.includes(item.key)} onChange={(event) => {
            const checked = event.target.checked;
            setDraft({ ...draft, workflows: checked ? [...draft.workflows, item.key] : draft.workflows.filter((key) => key !== item.key),
              default_workflow: !checked && draft.default_workflow === item.key ? null : draft.default_workflow });
          }} />
          <span>{item.label}<small className="block text-slate-300">{item.description}</small></span>
        </label>)}
      </details>
      <div className="flex flex-wrap gap-2">
        {view.workflows.filter((item) => draft.workflows.includes(item.key)).map((item) =>
          <span key={item.key} className="rounded-full border border-teal-200/30 px-3 py-1 text-sm">{item.label}</span>)}
      </div>
      {draft.workflows.length > 1 ? <label>飞书询盘默认流程<Dropdown label="飞书询盘默认流程" value={draft.default_workflow ?? ""}
        onChange={value => setDraft({ ...draft, default_workflow: (value || null) as Workflow | null })}
        options={[
          { value: "", label: "收到询盘时再选择" },
          ...view.workflows.filter(item => draft.workflows.includes(item.key)).map(item => ({ value: item.key, label: item.label })),
        ]} /></label> : null}
      <Button type="submit" disabled={!!busy || !ready}>启用公司资料</Button>
    </section> : null}
    {busy ? <p role="status">{busy}</p> : null}
    {error ? <p role="alert" className="text-rose-200">{error}</p> : null}
  </form>;
}
