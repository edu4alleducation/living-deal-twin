"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import { Button, fieldClass, Icon } from "@/components/ui";

const maxUnits = 99_999_999;

export function TwinDocumentReview({ busy, disabled, hasQuantityRule, packing, measurement, title, onSubmit, onCancel }: {
  busy: boolean;
  disabled: boolean;
  hasQuantityRule: boolean;
  packing: boolean;
  measurement: boolean;
  title: string;
  onSubmit: (decision: "accept" | "reject", referenceId?: string, units?: number, reason?: string) => void;
  onCancel: () => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [packingConfirmed, setPackingConfirmed] = useState(false);
  const [reference, setReference] = useState("");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { formRef.current?.focus({ preventScroll: true }); }, []);

  function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (packing && !packingConfirmed) return;
    const referenceId = reference.trim();
    const units = Number(quantity);
    const hasFields = hasQuantityRule && Boolean(referenceId || quantity);
    if (hasFields && (!referenceId || !Number.isSafeInteger(units) || units < 1 || units > maxUnits)) {
      setError("请同时填写已核对的业绩编号和正整数数量，或将两项留空。");
      return;
    }
    setError(null);
    if (hasFields) onSubmit("accept", referenceId, units);
    else onSubmit("accept", undefined, undefined, reason.trim() || undefined);
  }

  return (
    <form ref={formRef} tabIndex={-1} className="mt-4 space-y-3 rounded-xl border border-white/10 bg-black/10 p-3 sm:p-4" aria-label={`复核 ${title}`} onSubmit={accept}>
      <p className="text-xs leading-5 text-slate-300">请核对原始文件和证据摘录，再决定是否采纳。</p>
      {packing ? <label className="flex items-start gap-2 text-xs leading-5 text-slate-300">
        <input type="checkbox" className="mt-1" checked={packingConfirmed} disabled={disabled} onChange={(event) => setPackingConfirmed(event.target.checked)} />
        我已核对本批包装单元，以及实物标识的 IPPC 图样、国家、生产商及处理代码。
      </label> : null}
      {measurement ? <label className="grid gap-1.5 text-xs text-slate-300">
        复核依据（请说明哪份报告适用于本单）
        <textarea className={fieldClass()} value={reason} maxLength={1000} rows={2} disabled={disabled}
          onChange={(event) => setReason(event.target.value)} />
      </label> : null}
      {hasQuantityRule ? (
        <>
          <p className="text-xs leading-5 text-slate-400">计入交付业绩时，请填写文件支持的编号和已交付数量。作为一般证据采纳时，两项留空。</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1.5 text-xs text-slate-300">
              业绩编号
              <input className={fieldClass()} value={reference} maxLength={100} disabled={disabled} onChange={(event) => setReference(event.target.value)} />
            </label>
            <label className="grid gap-1.5 text-xs text-slate-300">
              可计入的数量
              <input className={fieldClass()} type="number" inputMode="numeric" min={1} max={maxUnits} step={1} value={quantity} disabled={disabled} onChange={(event) => setQuantity(event.target.value)} />
            </label>
          </div>
        </>
      ) : null}
      {error ? <p role="alert" className="text-xs text-rose-200">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-8 px-3 py-1.5 text-xs" disabled={disabled || (packing && !packingConfirmed) || (measurement && !reason.trim())}><Icon name="check" size={14} />{busy ? "正在保存…" : "采纳文件"}</Button>
        <Button type="button" tone="danger" className="min-h-8 px-3 py-1.5 text-xs" disabled={disabled || (measurement && !reason.trim())}
          onClick={() => onSubmit("reject", undefined, undefined, reason.trim() || undefined)}>拒绝文件</Button>
        <Button type="button" tone="quiet" className="min-h-8 px-3 py-1.5 text-xs" disabled={busy} onClick={onCancel}>收起</Button>
      </div>
    </form>
  );
}
