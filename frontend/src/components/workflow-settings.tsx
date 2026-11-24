"use client";

import { useEffect, useState } from "react";

import { Button, fieldClass } from "@/components/ui";
import type { components } from "@/lib/generated/api";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { Member } from "@/lib/product-api/types";

type Settings = components["schemas"]["WorkflowSettings"];
const roles = { bd: "外贸", engineering: "工程", qa: "质检", compliance: "合规" } as const;

export function WorkflowSettings({ members }: { members: Member[] }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    productApi.getOnboarding().then((view) => {
      if (!cancelled) setSettings(view.settings);
    }).catch(() => { if (!cancelled) setStatus("暂时无法读取流程设置。"); });
    return () => { cancelled = true; };
  }, []);

  async function save() {
    if (!settings || busy) return;
    setBusy(true);
    setStatus("");
    try {
      const view = await productApi.saveWorkflowSettings(settings);
      setSettings(view.settings);
      setStatus("流程设置已保存。新建商机使用这些设置。");
    } catch (reason) {
      setStatus(reason instanceof ApiError ? reason.message : "暂时无法保存流程设置。");
    } finally {
      setBusy(false);
    }
  }

  return <section className="glass-panel grid gap-3 rounded-3xl p-5 sm:p-7">
    <h2 className="text-xl font-semibold">业务流程设置</h2>
    {settings ? <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        {Object.entries(roles).map(([key, label]) => {
          const role = key as keyof typeof roles;
          return <label key={key}>{label}负责人
            <select className={fieldClass()} value={settings.owners?.[role] ?? ""} onChange={(event) => {
              const owners = { ...settings.owners };
              if (event.target.value) owners[role] = event.target.value;
              else delete owners[role];
              setSettings({ ...settings, owners });
            }}>
              <option value="">暂不指派</option>
              {members.map((member) => <option value={member.user_id} key={member.user_id}>{member.display_name}</option>)}
            </select>
          </label>;
        })}
      </div>
      <label>核验升级时限（小时）<input className={fieldClass()} type="number" min={1} max={168} required
        value={settings.escalation_hours ?? 24} onChange={(event) => setSettings({ ...settings, escalation_hours: Number(event.target.value) })} /></label>
      <label className="flex gap-2">
        <input type="checkbox" checked={settings.require_adverse_news ?? false}
          onChange={(event) => setSettings({ ...settings, require_adverse_news: event.target.checked })} />
        <span>报价前要求核对负面新闻与公开记录</span>
      </label>
      <div><Button type="submit" disabled={busy}>保存流程设置</Button></div>
    </form> : null}
    {status ? <p role="status" className="text-sm">{status}</p> : null}
  </section>;
}
