"use client";

import { useState, type FormEvent } from "react";
import type { components } from "@/lib/generated/api";
import { ApiError, productApi } from "@/lib/product-api/client";
import { Button, fieldClass } from "./ui";

type Schemas = components["schemas"];
export function DeliveryActualForm({ dealId, revision, release, stage, refresh }: {
  dealId: string; revision: number; release?: number | null;
  stage: "inspection" | "dispatch"; refresh: () => void | Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const label = stage === "inspection" ? "记录实际验收" : "记录实际发运";
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const outcome = stage === "dispatch" ? "dispatched" : fields.get("outcome") === "failed" ? "failed" : "passed";
      await productApi.recordDeliveryActual(dealId, {
        stage, outcome, receipt_confirmed: false, base_revision: revision, release_number: release ?? undefined,
        actual_at: `${fields.get("at")}:00+08:00`, reason: String(fields.get("reason")).trim(),
      });
      await refresh();
      setOpen(false);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "暂时无法记录，请重试。");
    } finally { setBusy(false); }
  }
  return open ? <form className="grid gap-2 rounded-lg border border-white/15 p-3" onSubmit={save}>
    <strong>{label}</strong>
    {stage === "inspection" && <label>验收结果 <select name="outcome" className={fieldClass()}>
      <option value="passed">通过</option><option value="failed">未通过</option>
    </select></label>}
    <label>实际时间（北京时间）<input required type="datetime-local" name="at" className={fieldClass()} /></label>
    <label>记录依据<input required name="reason" maxLength={500} className={fieldClass()} /></label>
    {error && <p role="alert" className="text-rose-200">{error}</p>}
    <div className="flex gap-2">
      <Button type="submit" disabled={busy}>保存</Button>
      <Button type="button" tone="quiet" disabled={busy} onClick={() => setOpen(false)}>取消</Button>
    </div>
  </form> : <Button type="button" tone="quiet" onClick={() => setOpen(true)}>{label}</Button>;
}

const actualDate = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function actualLabel(value?: Schemas["ActualMilestone"]) {
  if (!value) return null;
  const name = { passed: "验收已通过", failed: "验收未通过", dispatched: "已发运", received: "已签收", issue: "到货异常" }[value.outcome];
  const at = value.actual_at ? actualDate.format(new Date(value.actual_at)) : value.actual_date;
  return at ? `${name} · 实际 ${at}` : name;
}

export function RecordedDelivery({ record, onEvidence }: {
  record: Schemas["DeliveryRecord"]; onEvidence: (id: string) => void;
}) {
  const plans = record.releases?.length ? record.releases : [record];
  const stages = [["inspection", "验收"], ["dispatch", "发运"], ["arrival", "到货"]] as const;
  return <section aria-label="实际交付记录" className="grid gap-3 rounded-lg border border-white/15 p-4">
    <h3 className="font-semibold">实际交付记录</h3>
    {plans.map((plan, index) => <div key={index}>
      {plans.length > 1 && <strong>第 {"number" in plan ? plan.number : index + 1} 批</strong>}
      <dl className="grid gap-1">{stages.map(([key, title]) => {
        const actual = plan.actual?.[key];
        return <div key={key} className="flex flex-wrap gap-x-2">
          <dt>{title}</dt>
          <dd>{actualLabel(actual) ?? "未记录"}{actual?.document_id && <>
            {" · "}<button type="button" className="text-sky-300 underline" onClick={() => onEvidence(actual.document_id!)}>查看凭证</button>
          </>}</dd>
        </div>;
      })}</dl>
    </div>)}
  </section>;
}
