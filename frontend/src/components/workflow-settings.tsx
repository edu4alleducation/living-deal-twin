"use client";

import { useEffect, useState } from "react";

import { Button, fieldClass } from "@/components/ui";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { Member } from "@/lib/product-api/types";
import {
  coreResponsibilities,
  defaultResponsibilityLabels,
  type AdditionalResponsibility,
  type CoreResponsibility,
  type WorkspaceSettings,
} from "@/app/settings/settings-types";
import styles from "./secondary-workspace.module.css";

const coreKeys = Object.keys(coreResponsibilities) as CoreResponsibility[];

function platformRoleLabel(role: Member["role"]) {
  return ({ owner: "管理员", editor: "编辑者", viewer: "查看者" } as const)[role];
}

function emptyResponsibility(): AdditionalResponsibility {
  return { key: crypto.randomUUID(), label: "", description: "", owner_id: null };
}

export function WorkflowSettings({
  members = [],
  focus = "responsibilities",
}: {
  members?: Member[];
  focus?: "responsibilities" | "rules";
}) {
  const [settings, setSettings] = useState<WorkspaceSettings | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    productApi.getOnboarding().then((view) => {
      if (!cancelled) setSettings(view.settings);
    }).catch(() => {
      if (!cancelled) setStatus("暂时无法读取设置。");
    });
    return () => { cancelled = true; };
  }, []);

  async function save() {
    if (!settings || busy) return;
    setBusy(true);
    setStatus("");
    try {
      const latest = await productApi.getFreshOnboarding();
      const latestSettings = latest.settings;
      const merged = focus === "rules"
        ? {
          ...latestSettings,
          escalation_hours: settings.escalation_hours,
          require_adverse_news: settings.require_adverse_news,
        }
        : {
          ...latestSettings,
          owners: settings.owners,
          owner_labels: settings.owner_labels,
          additional_responsibilities: settings.additional_responsibilities,
        };
      const view = await productApi.saveWorkflowSettings(merged);
      setSettings(view.settings);
      setStatus(focus === "rules" ? "规则设置已保存。" : "职责设置已保存。新建商机仍按既有流程处理。");
    } catch (reason) {
      setStatus(reason instanceof ApiError ? reason.message : "暂时无法保存设置。");
    } finally {
      setBusy(false);
    }
  }

  function updateOwnerLabel(key: CoreResponsibility, value: string) {
    if (!settings) return;
    setSettings({ ...settings, owner_labels: { ...settings.owner_labels, [key]: value } });
  }

  function updateOwner(key: CoreResponsibility, value: string) {
    if (!settings) return;
    const owners = { ...(settings.owners ?? {}) };
    if (value) owners[key] = value;
    else delete owners[key];
    setSettings({ ...settings, owners });
  }

  function updateAdditional(index: number, changes: Partial<AdditionalResponsibility>) {
    if (!settings) return;
    const additional = [...(settings.additional_responsibilities ?? [])];
    additional[index] = { ...additional[index], ...changes };
    setSettings({ ...settings, additional_responsibilities: additional });
  }

  function removeAdditional(index: number) {
    if (!settings) return;
    setSettings({
      ...settings,
      additional_responsibilities: (settings.additional_responsibilities ?? []).filter((_, item) => item !== index),
    });
  }

  return <section className={`glass-panel ${styles.workflow}`}>
    <div className={styles.workflowHeading}>
      <div>
        <h2 className={styles.sectionTitle}>{focus === "rules" ? "规则" : "职责与分工"}</h2>
        <p className={styles.workflowIntro}>{focus === "rules" ? "设置核验升级时限与报价前的公开记录核验要求。" : "编辑面向团队成员的职责名称与额外协作事项。"}</p>
      </div>
      <p className={styles.responsibilityNote}>{focus === "rules" ? "规则只作用于已有流程，仍需真实来源与人工复核；不会根据成员名称推断新的流程。" : "平台访问角色与业务职责分开管理。职责记录不会改变成员权限，也不会让系统推断新的自动流程。"}</p>
    </div>
    {settings ? <form className={styles.workflowForm} onSubmit={(event) => { event.preventDefault(); void save(); }}>
      {focus === "responsibilities" ? <>
        <fieldset className={styles.responsibilityFieldset}>
          <legend className={styles.subsectionTitle}>核心流程负责人</legend>
          <p className={styles.workflowHelp}>核心流程的显示名称与负责人由管理员维护；名称不会改变成员的平台访问角色。</p>
          <div className={styles.ownerGrid}>
            {coreKeys.map((key) => <div key={key} className={styles.ownerField}>
              <label htmlFor={`owner-label-${key}`}>{coreResponsibilities[key]}职责名称</label>
              <input id={`owner-label-${key}`} className={fieldClass()} value={settings.owner_labels?.[key] ?? defaultResponsibilityLabels[key]} maxLength={100} onChange={(event) => updateOwnerLabel(key, event.target.value)} />
              <label htmlFor={`owner-${key}`}>{coreResponsibilities[key]}负责人</label>
              <select id={`owner-${key}`} className={fieldClass()} value={settings.owners?.[key] ?? ""} onChange={(event) => updateOwner(key, event.target.value)}>
                <option value="">暂不指派</option>
                {members.filter((member) => member.status === "active").map((member) => <option value={member.user_id} key={member.user_id}>{member.display_name}</option>)}
              </select>
            </div>)}
          </div>
        </fieldset>

        <fieldset className={styles.responsibilityFieldset}>
          <legend className={styles.subsectionTitle}>额外协作事项</legend>
          <p className={styles.workflowHelp}>额外事项用于团队约定与展示，不会自动接管核心流程。</p>
          <div className={styles.additionalResponsibilities}>
            {(settings.additional_responsibilities ?? []).map((item, index) => <div className={styles.additionalResponsibility} key={item.key}>
              <label>显示名称<input className={fieldClass()} maxLength={100} value={item.label} aria-label={`额外职责名称-${index + 1}`} onChange={(event) => updateAdditional(index, { label: event.target.value })} /></label>
              <label>说明<textarea className={fieldClass()} maxLength={255} value={item.description} aria-label={`额外职责说明-${index + 1}`} onChange={(event) => updateAdditional(index, { description: event.target.value })} /></label>
              <label>协作成员<select className={fieldClass()} value={item.owner_id ?? ""} aria-label={`额外职责负责人-${index + 1}`} onChange={(event) => updateAdditional(index, { owner_id: event.target.value || null })}>
                <option value="">暂不指派</option>
                {members.filter((member) => member.status === "active").map((member) => <option value={member.user_id} key={member.user_id}>{member.display_name}</option>)}
              </select></label>
              <Button type="button" tone="quiet" className={styles.removeResponsibility} onClick={() => removeAdditional(index)}>移除</Button>
            </div>)}
          </div>
          <Button type="button" tone="quiet" onClick={() => setSettings({ ...settings, additional_responsibilities: [...(settings.additional_responsibilities ?? []), emptyResponsibility()] })}>添加协作事项</Button>
        </fieldset>
      </> : null}

      {focus === "rules" ? <fieldset className={styles.responsibilityFieldset}>
        <legend className={styles.subsectionTitle}>流程规则</legend>
        <div className={styles.workflowOptions}>
          <label className={styles.compactField}>核验升级时限（小时）<input className={fieldClass()} type="number" min={1} max={168} required value={settings.escalation_hours ?? 24} onChange={(event) => setSettings({ ...settings, escalation_hours: Number(event.target.value) })} /></label>
          <label className={styles.checkboxField}><input type="checkbox" checked={settings.require_adverse_news ?? false} onChange={(event) => setSettings({ ...settings, require_adverse_news: event.target.checked })} /><span>报价前要求核对负面新闻与公开记录</span></label>
        </div>
      </fieldset> : null}

      <div className={styles.workflowActions}><Button type="submit" disabled={busy}>{busy ? "保存中…" : focus === "rules" ? "保存规则设置" : "保存职责设置"}</Button></div>
    </form> : null}
    {status ? <p role="status" className={styles.workflowStatus}>{status}</p> : null}
    {focus === "responsibilities" && members.length ? <p className={styles.workflowHelp}>可指派成员：{members.map((member) => `${member.display_name}（${platformRoleLabel(member.role)}）`).join("、")}</p> : null}
  </section>;
}
