"use client";

import { useState, type FormEvent } from "react";

import { CompanyQuoteLogo } from "@/components/company-quote-settings";
import { Dropdown } from "@/components/dropdown";
import { Button, Icon } from "@/components/ui";
import { RegionLabel } from "@/components/region-label";
import { regionCode, regionFlag, regionLabel } from "@/lib/display-format";
import { ApiError, workspaceRecordApi } from "@/lib/product-api/client";
import type { CompanyDetail, CompanySummary } from "@/lib/product-api/types";
import type { WorkspaceRecord } from "@/lib/product-api/workspace-records";

import styles from "./own-company.module.css";

const defaultIndustries = ["消防设备", "电气设备", "工业机械"];
const industries = [
  ...defaultIndustries,
  "农业", "林业", "畜牧业", "渔业", "采矿", "石油与天然气", "食品与饮料", "纺织品", "服装与鞋履", "皮革制品",
  "木材与家具", "纸品与印刷", "包装", "化工", "塑料与橡胶", "化妆品与个人护理", "医药", "医疗器械", "生物技术",
  "陶瓷与玻璃", "钢铁与有色金属", "金属制品", "汽车与零部件", "轨道交通", "船舶与海工", "航空航天",
  "半导体", "电子元器件", "消费电子", "家用电器", "仪器仪表", "工业自动化", "机器人", "安防设备",
  "泵阀与流体设备", "建筑与工程", "建筑材料", "房地产", "电力", "新能源", "电池与储能", "水务与环保",
  "批发与零售", "跨境电商", "物流与仓储", "货运代理与报关", "交通运输", "酒店与餐饮", "旅游",
  "软件与信息技术", "通信", "金融", "保险", "法律与会计", "咨询与专业服务", "科研与技术服务",
  "人力资源", "教育与培训", "医疗与公共卫生", "养老与社会服务", "文化与传媒", "体育与娱乐",
  "公共管理", "非营利组织", "维修与生活服务",
];
const profileFields = ["industry", "website", "phone", "email", "address", "registration"] as const;
type ProfileField = (typeof profileFields)[number];
type Draft = Record<ProfileField | "name" | "jurisdiction" | "description" | "inspectionMinutes", string>;

const countryCodes = Array.from({ length: 26 * 26 }, (_, index) => String.fromCharCode(
  65 + Math.floor(index / 26), 65 + index % 26,
)).filter(code => regionCode(code) === code).sort((left, right) => regionLabel(left).localeCompare(regionLabel(right), "zh-CN"));

function countryOption(code: string) {
  return { value: code, label: regionLabel(code), flag: regionFlag(code) };
}

const countryOptions = countryCodes.map(countryOption);

function profileValues(manufacturer: CompanySummary, record?: WorkspaceRecord): Draft {
  const fields = Object.fromEntries(profileFields.map(field => [
    field, record?.fields[field] ?? manufacturer.profile_details?.[field]?.value
      ?? (field === "industry" && record ? defaultIndustries.join("\n") : ""),
  ])) as Record<ProfileField, string>;
  return {
    ...fields,
    name: record?.name ?? manufacturer.legal_name,
    description: record ? record.description ?? "" : manufacturer.description ?? "",
    jurisdiction: record ? record.jurisdiction ?? "" : manufacturer.jurisdiction ?? "",
    inspectionMinutes: String(record?.default_inspection_minutes ?? 60),
  };
}

function industryValues(value: string) {
  return [...new Set(value.split(/[\n、,，]+/).map(item => item.trim()).filter(Boolean))];
}

function IdentifierList({ identifiers }: { identifiers: CompanyDetail["identifiers"] }) {
  if (!identifiers.length) return null;
  return <div className={styles.identifierSection}>
    <span className={styles.detailLabel}>企业标识</span>
    <ul className={styles.identifiers}>
      {identifiers.map(identifier => <li key={`${identifier.scheme}:${identifier.value}`}>
        <span>{identifier.scheme}</span><span aria-hidden="true"> · </span>{identifier.value}
        {identifier.jurisdiction ? <><span aria-hidden="true"> · </span><RegionLabel value={identifier.jurisdiction} /></> : null}
      </li>)}
    </ul>
  </div>;
}

export function OwnCompanyProfile({ manufacturer, company, canEdit, onSaved, showQuoteLogo }: {
  manufacturer: CompanySummary;
  company: CompanyDetail | null;
  canEdit: boolean;
  showQuoteLogo: boolean;
  onSaved: () => Promise<void>;
}) {
  const [edit, setEdit] = useState<{ record: WorkspaceRecord; initial: Draft; draft: Draft } | null>(null);
  const [saved, setSaved] = useState<{ previous: CompanySummary; values: Draft } | null>(null);
  const [busy, setBusy] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const values = edit?.draft ?? (saved?.previous === manufacturer ? saved.values : profileValues(manufacturer));
  const selectedIndustries = industryValues(values.industry);
  const industryOptions = [...new Set([...industries, ...industryValues(edit?.initial.industry ?? ""), ...selectedIndustries])];
  const industryLimit = 500;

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
    if (!edit || !canEdit || busy || logoBusy) return;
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
        ...(draft.description.trim() !== initial.description.trim() ? { description: draft.description.trim() || null } : {}),
        fields,
        clear_fields: clearFields,
        ...(draft.inspectionMinutes !== initial.inspectionMinutes
          ? { default_inspection_minutes: Number(draft.inspectionMinutes) } : {}),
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

  const detailItems = [
    ["官网", values.website],
    ["电话", values.phone],
    ["电子邮箱", values.email],
    ["公司地址", values.address],
    ["注册编号", values.registration],
  ] as const;
  const hasDetails = detailItems.some(([, value]) => Boolean(value.trim())) || Boolean(company?.identifiers.length);

  return <aside className={styles.profileCard} aria-label="公司档案">
    {!edit ? <>
      <div className={styles.masthead}>
        {showQuoteLogo ? <CompanyQuoteLogo companyId={manufacturer.id} />
          : <div className={styles.companyIcon} aria-hidden="true"><Icon name="building" size={40} stroke={1.35} /></div>}
        <div className={styles.mastheadContent}>
          <div className={styles.companyIdentity}>
            <h2 className={styles.companyName}>{values.name || "未命名公司"}</h2>
            {canEdit ? <Button type="button" tone="quiet" className={styles.editCompanyButton} disabled={busy} onClick={() => void startEdit()}>
              <Icon name="edit" size={16} />{busy ? "读取中…" : "编辑公司资料"}
            </Button> : null}
          </div>
          <div className={styles.companyMeta}>
            {values.jurisdiction ? <span><RegionLabel value={values.jurisdiction} /></span> : null}
            {selectedIndustries.map(industry => <span key={industry}>{industry}</span>)}
            {!values.jurisdiction && !selectedIndustries.length ? <span className={styles.mutedValue}>未提供国家/地区或行业</span> : null}
          </div>
        </div>
        <div className={styles.descriptionRow}>
          <span className={styles.descriptionLabel}>公司简介</span>
          <p>{values.description || "—"}</p>
        </div>
      </div>
      {hasDetails ? <div className={styles.profileDetails}>
        {detailItems.some(([, value]) => Boolean(value.trim())) ? <dl className={styles.detailsGrid}>
          {detailItems.filter(([, value]) => Boolean(value.trim())).map(([label, value]) => <div key={label}>
            <dt>{label}</dt><dd>{value}</dd>
          </div>)}
        </dl> : null}
        {company?.identifiers.length ? <IdentifierList identifiers={company.identifiers} /> : null}
      </div> : null}
      {error ? <p role="alert" className={styles.formError}>{error}</p> : null}
    </> : <form onSubmit={save} className={styles.profileForm}>
      <div className={styles.editFormHeader}>
        <div><h3>编辑公司资料</h3><p>更新公司名称、简介与可选联系信息。</p></div>
        <Button type="button" tone="quiet" className={styles.quietButton} disabled={busy || logoBusy} onClick={() => { setEdit(null); setError(null); }}>取消</Button>
      </div>
      {showQuoteLogo && <CompanyQuoteLogo companyId={manufacturer.id} editing disabled={busy} onBusyChange={setLogoBusy} />}
      <fieldset disabled={busy} className={styles.fields}>
        <div className={styles.field}>
          <label htmlFor="company-name">公司名称</label>
          {textField("name", "公司名称")}
        </div>
        <div className={styles.field}>
          <label htmlFor="company-jurisdiction">国家/地区</label>
          <Dropdown id="company-jurisdiction" label="国家/地区" value={values.jurisdiction}
            onChange={value => change("jurisdiction", value)}
            options={[
              { value: "", label: "未提供" },
              ...(values.jurisdiction && !countryCodes.includes(values.jurisdiction) ? [countryOption(values.jurisdiction)] : []),
              ...countryOptions,
            ]} />
        </div>
        <fieldset className={styles.field}>
          <legend>行业</legend>
          <div className={styles.industryPicker}>
            <Dropdown label="搜索或选择行业" value="" searchable disabled={busy} selectedValues={selectedIndustries}
              options={industryOptions.map(industry => ({
                value: industry, label: industry,
                disabled: !selectedIndustries.includes(industry)
                  && [...selectedIndustries, industry].join("\n").length > industryLimit,
              }))}
              customOption={query => query.length <= 60 && !/[、,，]/.test(query)
                && [...selectedIndustries, query].join("\n").length <= industryLimit
                ? { value: query, label: `添加「${query}」` } : undefined}
              onChange={industry => change("industry", (selectedIndustries.includes(industry)
                ? selectedIndustries.filter(value => value !== industry) : [...selectedIndustries, industry]).join("\n"))} />
            {selectedIndustries.length > 0 && <div className={styles.industrySelection}>
              <span>{selectedIndustries.join("、")}</span>
              <button type="button" onClick={() => change("industry", "")}>清空</button>
            </div>}
          </div>
        </fieldset>
        <div className={styles.field}>
          <label htmlFor="company-description">公司简介</label>
          <textarea id="company-description" rows={3} maxLength={500} value={values.description}
            onChange={event => change("description", event.target.value)} />
        </div>
        <div className={styles.field}>
          <label htmlFor="company-website">官网</label>
          {textField("website", "官网")}
        </div>
        <fieldset className={styles.field}>
          <legend>联系方式</legend>
          {textField("phone", "电话", "tel")}
          {textField("email", "电子邮箱", "email")}
        </fieldset>
        <div className={styles.field}>
          <label htmlFor="company-address">公司地址</label>
          {textField("address", "公司地址")}
        </div>
        <div className={styles.field}>
          <label htmlFor="company-registration">注册编号</label>
          {textField("registration", "注册编号")}
        </div>
        <div className={styles.field}>
          <label htmlFor="company-inspection-minutes">默认验收时长（分钟）</label>
          <input id="company-inspection-minutes" type="number" min={1} max={1440} step={1} required
            value={values.inspectionMinutes} onChange={event => change("inspectionMinutes", event.target.value)} />
        </div>
      </fieldset>
      {company?.identifiers.length ? <IdentifierList identifiers={company.identifiers} /> : null}
      {error ? <p role="alert" className={styles.formError}>{error}</p> : null}
      <div className={styles.formActions}>
        <Button type="submit" className={styles.primaryButton} disabled={busy || logoBusy || !values.name.trim()}>{busy ? "正在保存…" : "保存"}</Button>
      </div>
    </form>}
  </aside>;
}
