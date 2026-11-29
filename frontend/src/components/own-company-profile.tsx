"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import { Button, Icon } from "@/components/ui";
import { RegionLabel } from "@/components/region-label";
import { RecordSources } from "@/components/workspace-record-intake";
import { regionCode, regionFlag, regionLabel } from "@/lib/display-format";
import { ApiError, workspaceRecordApi } from "@/lib/product-api/client";
import type { CompanyDetail, CompanySummary } from "@/lib/product-api/types";
import { companyFileCategories, companyFilesHref, type CompanyFileCategory } from "@/lib/product-api/workspace-files";
import type { WorkspaceRecord } from "@/lib/product-api/workspace-records";

import styles from "./own-company.module.css";

const industries = ["消防设备", "电气设备", "工业机械", "纺织品"];
const details = {
  registration: "注册编号",
  market: "主要市场",
  language: "业务语言",
} as const;
const profileFields = ["industry", "website", "phone", "email", "address", "registration", "market", "language"] as const;
type ProfileField = (typeof profileFields)[number];
type Draft = Record<ProfileField | "name" | "jurisdiction" | "description", string>;

const countryCodes = Array.from({ length: 26 * 26 }, (_, index) => String.fromCharCode(
  65 + Math.floor(index / 26), 65 + index % 26,
)).filter(code => regionCode(code) === code).sort((left, right) => regionLabel(left).localeCompare(regionLabel(right), "zh-CN"));

function countryText(code: string) {
  if (!code) return "未提供";
  const flag = regionFlag(code);
  return flag ? `${flag} ${regionLabel(code)}` : regionLabel(code);
}

function profileValues(manufacturer: CompanySummary, record?: WorkspaceRecord): Draft {
  const fields = Object.fromEntries(profileFields.map(field => [
    field, record?.fields[field] ?? manufacturer.profile_details?.[field]?.value ?? "",
  ])) as Record<ProfileField, string>;
  return {
    ...fields,
    name: record?.name ?? manufacturer.legal_name,
    jurisdiction: record ? record.jurisdiction ?? "" : manufacturer.jurisdiction ?? "",
    description: record ? record.description ?? "" : manufacturer.description ?? "",
  };
}

function industryValues(value: string) {
  return [...new Set(value.split(/[\n、,，]+/).map(item => item.trim()).filter(Boolean))];
}

export function OwnCompanyProfile({ manufacturer, company, canEdit, canReadSources, onSaved }: {
  manufacturer: CompanySummary;
  company: CompanyDetail | null;
  canEdit: boolean;
  canReadSources: boolean;
  onSaved: () => Promise<void>;
}) {
  const [edit, setEdit] = useState<{ record: WorkspaceRecord; initial: Draft; draft: Draft } | null>(null);
  const [saved, setSaved] = useState<{ previous: CompanySummary; values: Draft } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const values = edit?.draft ?? (saved?.previous === manufacturer ? saved.values : profileValues(manufacturer));
  const selectedIndustries = industryValues(values.industry);
  const industryOptions = [...new Set([...industries, ...industryValues(edit?.initial.industry ?? "")])];

  async function startEdit() {
    setBusy(true);
    setError(null);
    try {
      const record = await workspaceRecordApi.record("company", manufacturer.id);
      const initial = profileValues(manufacturer, record);
      setEdit({ record, initial, draft: initial });
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "公司档案暂时无法编辑，请重试。");
    } finally {
      setBusy(false);
    }
  }

  function change(field: keyof Draft, value: string) {
    setEdit(current => current ? { ...current, draft: { ...current.draft, [field]: value } } : null);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!edit || !canEdit || busy) return;
    const { record, initial, draft } = edit;
    const changed = profileFields.filter(field => draft[field].trim() !== initial[field].trim());
    const fields = Object.fromEntries(changed.filter(field => draft[field].trim()).map(field => [field, draft[field].trim()]));
    const clearFields = changed.filter(field => !draft[field].trim());
    setError(null);
    setBusy(true);
    try {
      const result = await workspaceRecordApi.save("company", {
        id: record.id,
        revision: record.revision,
        name: draft.name.trim(),
        jurisdiction: draft.jurisdiction || null,
        ...(draft.description !== initial.description ? { description: draft.description.trim() || null } : {}),
        fields,
        clear_fields: clearFields,
        file_ids: [],
        sources: [],
      });
      const confirmed = profileValues(manufacturer, result);
      for (const field of clearFields) confirmed[field] = "";
      setSaved({ previous: manufacturer, values: confirmed });
      setEdit(null);
      await onSaved();
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "公司档案暂时无法保存，请重试。");
    } finally {
      setBusy(false);
    }
  }

  function textField(field: keyof Draft, label: string, type = "text") {
    return edit ? <input id={`company-${field}`} aria-label={label} type={type} value={values[field]}
      placeholder={field === "phone" || field === "email" ? label : undefined}
      required={field === "name"} maxLength={field === "name" ? 255 : 500} onChange={event => change(field, event.target.value)} />
      : <span>{values[field] || "—"}</span>;
  }

  return <aside className={styles.panel} aria-labelledby="company-profile-title">
    <div className={styles.sectionHead}>
      <h2 id="company-profile-title">公司档案</h2>
      {canEdit && !edit ? <Button type="button" tone="quiet" className={styles.quietButton} disabled={busy} onClick={() => void startEdit()}>
        <Icon name="edit" size={16} />{busy ? "读取中…" : "编辑"}
      </Button> : null}
    </div>
    <form onSubmit={save} className={styles.profileForm}>
      <fieldset disabled={busy} className={styles.fields}>
        <div className={styles.field}>
          <label htmlFor={edit ? "company-name" : undefined}>公司名称</label>
          {edit ? textField("name", "公司名称") : <h3>{values.name}</h3>}
        </div>
        <div className={styles.field}>
          <label htmlFor={edit ? "company-jurisdiction" : undefined}>国家/地区</label>
          {edit ? <select id="company-jurisdiction" value={values.jurisdiction} onChange={event => change("jurisdiction", event.target.value)}>
            <option value="">未提供</option>
            {values.jurisdiction && !countryCodes.includes(values.jurisdiction) ? <option value={values.jurisdiction}>{countryText(values.jurisdiction)}</option> : null}
            {countryCodes.map(code => <option key={code} value={code}>{countryText(code)}</option>)}
          </select> : <span><RegionLabel value={values.jurisdiction} /></span>}
        </div>
        <fieldset className={styles.field}>
          <legend>行业</legend>
          {edit ? <div className={styles.industryOptions}>
            {industryOptions.map(industry => <label key={industry}>
              <input type="checkbox" checked={selectedIndustries.includes(industry)} onChange={event => change("industry",
                (event.target.checked ? [...selectedIndustries, industry] : selectedIndustries.filter(value => value !== industry)).join("\n"),
              )} />
              {industry}
            </label>)}
          </div> : <span>{selectedIndustries.join("、") || "—"}</span>}
        </fieldset>
        <div className={styles.field}>
          <label htmlFor={edit ? "company-website" : undefined}>官网</label>
          {textField("website", "官网")}
        </div>
        <fieldset className={styles.field}>
          <legend>联系方式</legend>
          {edit ? <>
            {textField("phone", "电话", "tel")}
            {textField("email", "电子邮箱", "email")}
          </> : <>
            {values.phone ? <span>{values.phone}</span> : null}
            {values.email ? <span>{values.email}</span> : null}
            {!values.phone && !values.email ? <span>—</span> : null}
          </>}
        </fieldset>
        <div className={styles.field}>
          <label htmlFor={edit ? "company-address" : undefined}>公司地址</label>
          {textField("address", "公司地址")}
        </div>
        <details className={styles.additionalFields}>
          <summary>其他公司信息</summary>
          <div className={styles.fields}>
            <div className={styles.field}>
              <label htmlFor={edit ? "company-description" : undefined}>公司简介</label>
              {edit ? <textarea id="company-description" rows={3} maxLength={500} value={values.description}
                onChange={event => change("description", event.target.value)} /> : <span>{values.description || "—"}</span>}
            </div>
            {(Object.entries(details) as [keyof typeof details, string][]).map(([field, label]) =>
              <div key={field} className={styles.field}>
                <label htmlFor={edit ? `company-${field}` : undefined}>{label}</label>
                {textField(field, label)}
              </div>,
            )}
          </div>
        </details>
      </fieldset>
      {error ? <p role="alert" className={styles.formError}>{error}</p> : null}
      {edit ? <div className={styles.formActions}>
        <Button type="button" tone="quiet" className={styles.quietButton} disabled={busy} onClick={() => { setEdit(null); setError(null); }}>取消</Button>
        <Button type="submit" className={styles.primaryButton} disabled={busy || !values.name.trim()}>{busy ? "正在保存…" : "保存"}</Button>
      </div> : null}
    </form>

    <section className={styles.files} aria-labelledby="company-files-title">
      <div className={styles.sectionHead}>
        <h2 id="company-files-title">公司文件</h2>
        <Link className={styles.allFiles} href={companyFilesHref(manufacturer.id)}>查看全部 <Icon name="arrow" size={16} /></Link>
      </div>
      <ul className={styles.folderList}>
        {(Object.entries(companyFileCategories) as [CompanyFileCategory, string][]).map(([category, name]) => <li key={category}>
          <Link href={companyFilesHref(manufacturer.id, category)}>
            <span className={styles.folderIcon} aria-hidden="true" />{name}
          </Link>
        </li>)}
      </ul>
    </section>
    {company?.identifiers.length ? <ul className={styles.identifiers}>
      {company.identifiers.map(identifier => <li key={`${identifier.scheme}:${identifier.value}`}>{identifier.scheme} · {identifier.value}</li>)}
    </ul> : null}
    {canReadSources ? <RecordSources kind="company" recordId={manufacturer.id} /> : null}
    {Object.values(manufacturer.profile_details ?? {}).some(detail => detail.sources.length > 0) ? <details className={styles.additionalFields}>
      <summary>公司资料来源</summary>
      <ul className={styles.identifiers}>
        {Object.entries(manufacturer.profile_details ?? {}).flatMap(([field, detail]) => detail.sources.map(source =>
          <li key={`${field}:${source.document_id}:${source.page}`}>{source.filename} · 第 {source.page} 页 · {source.quote}</li>,
        ))}
      </ul>
    </details> : null}
  </aside>;
}
