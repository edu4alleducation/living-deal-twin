"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { components } from "@/lib/generated/api";
import type { DealDetail } from "@/lib/product-api/types";
import { ApiError, invalidateApiRead, productApi } from "@/lib/product-api/client";
import { useSession } from "./app-shell";
import { DeliveryCompletion } from "./delivery-completion";
import { DeliveryActualForm } from "./delivery-actual";
import { PlanEditor, type useDeliveryCase } from "./delivery-workspace";
import { Button, fieldClass } from "./ui";
import styles from "./workspace-chat.module.css";

type Schemas = components["schemas"];
type Action = "buyer" | "plan" | "complete" | "actual";
const errorText = (failure: unknown) => failure instanceof ApiError ? failure.message : "暂时无法更新，请重试。";

export function DeliveryArchiveAction({ deal, onUpdate }: {
  deal: Pick<DealDetail, "id" | "status" | "revision" | "delivery_completed">;
  onUpdate: (deal: DealDetail) => void;
}) {
  const { session } = useSession();
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const archived = deal.status === "archived";
  if (!session?.capabilities.includes("deal_write") || (!archived && (!deal.delivery_completed || dismissed))) return null;
  async function change() {
    setBusy(true);
    setError("");
    try {
      onUpdate(await productApi.updateDeal(deal.id, { base_revision: deal.revision, status: archived ? "active" : "archived" }));
      invalidateApiRead("listDeals");
      invalidateApiRead("getSchedule");
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }
  return <div className={styles.replyActions}>
    <Button type="button" disabled={busy} onClick={() => void change()}>{archived ? "恢复商机" : "归档商机"}</Button>
    {!archived && <Button type="button" tone="quiet" disabled={busy} onClick={() => setDismissed(true)}>保持活跃</Button>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function ChatDeliveryActions({ dealId, state, onChange }: {
  dealId: string; state: ReturnType<typeof useDeliveryCase>; onChange: () => Promise<void>;
}) {
  const { session } = useSession();
  const data = state.data;
  const [action, setAction] = useState<Action>();
  const [deal, setDeal] = useState<DealDetail>();
  const [orders, setOrders] = useState<Schemas["ScheduledOrder"][]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const upload = useRef<HTMLInputElement>(null);
  const [receipt, setReceipt] = useState<string>();
  useEffect(() => {
    if (!action && data?.phase !== "completed") return;
    let current = true;
    void productApi.getDeal(dealId).then(result => { if (current) setDeal(result); })
      .catch(failure => { if (current) setError(errorText(failure)); });
    if (action === "plan" || action === "complete" || action === "actual")
      void productApi.getSchedule().then(result => { if (current) setOrders(result.orders.filter(row => row.deal_id === dealId)); })
        .catch(failure => { if (current) setError(errorText(failure)); });
    return () => { current = false; };
  }, [action, data?.phase, dealId]);
  if (!data || !session?.capabilities.includes("deal_write") || data.phase === "rejected" || deal?.status === "archived") return null;
  const current = data;

  async function refresh() {
    invalidateApiRead("getDeal", dealId);
    invalidateApiRead("getSchedule");
    const [nextDeal, nextDelivery, nextSchedule] = await Promise.all([
      productApi.getDeal(dealId), productApi.getDelivery(dealId), productApi.getSchedule(),
    ]);
    setDeal(nextDeal);
    state.setData(nextDelivery);
    setOrders(nextSchedule.orders.filter(row => row.deal_id === dealId));
    await onChange();
  }
  async function perform(run: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await run(); }
    catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }
  function advance(decision: "approve_quote" | "confirm_buyer", form?: FormData) {
    void perform(async () => {
      const next = await productApi.decideDelivery(dealId, {
        decision, base_revision: current.revision, accepted_on: String(form?.get("date") || "") || undefined,
        reason: String(form?.get("note") || "").trim() || undefined,
        confirmation_document_id: String(form?.get("document") || "") || undefined,
      });
      state.setData(next);
      setAction(undefined);
      await onChange();
    });
  }
  async function uploadReceipt(file: File) {
    const job = await productApi.uploadDocument({
      subject: { type: "deal", id: dealId, base_revision: current.revision }, file,
    });
    const uploaded = await productApi.getJob(job.job_id);
    if (uploaded.document_id) setReceipt(uploaded.document_id);
    await refresh();
  }
  const accepted = (deal?.documents ?? []).filter(doc => doc.review_state === "accepted");
  const order = orders?.[0];
  return <div className={styles.replyActions}>
    {current.phase === "review" && !current.blockers.length && !current.screening_hold &&
      <Button type="button" disabled={busy} onClick={() => advance("approve_quote")}>确认核验结果</Button>}
    {current.phase === "awaiting_buyer" && (action !== "buyer"
      ? <Button type="button" onClick={() => setAction("buyer")}>记录买方接受</Button>
      : <form className="grid gap-2" onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault(); advance("confirm_buyer", new FormData(event.currentTarget));
      }}>
        <label>买方回复（选填）<input className={fieldClass()} name="note" maxLength={500} /></label>
        <label>买方接受日期（选填）<input className={fieldClass()} name="date" type="date" /></label>
        {accepted.length > 0 && <label>已审核的买方确认单（选填）<select className={fieldClass()} name="document">
          <option value="">选择买方确认单</option>{accepted.map(doc => <option key={doc.id} value={doc.id}>{doc.title}</option>)}
        </select></label>}
        <Button type="submit" disabled={busy || Boolean(current.blockers.length)}>确认买方已接受</Button>
        <Button type="button" tone="quiet" disabled={busy} onClick={() => setAction(undefined)}>取消</Button>
      </form>)}
    {current.phase === "ongoing" && !action && <>
      {!current.exceptions?.length && !current.record.inputs && !current.record.releases?.length &&
        <Button type="button" onClick={() => setAction("plan")}>填写交付信息</Button>}
      {(current.record.inputs || Boolean(current.record.releases?.length)) && <>
        <Button type="button" tone="quiet" onClick={() => setAction("actual")}>记录实际进度</Button>
        <Button type="button" onClick={() => setAction("complete")}>核对并完成交付</Button>
      </>}
    </>}
    {current.phase === "ongoing" && action === "plan" && order && <PlanEditor order={order}
      close={() => setAction(undefined)} refresh={refresh} />}
    {current.phase === "ongoing" && action === "actual" && orders?.map(row => <section key={row.release_number ?? 0}>
      {row.release_number && <strong>第 {row.release_number} 批</strong>}
      <DeliveryActualForm dealId={dealId} revision={current.revision} release={row.release_number} stage="inspection" refresh={refresh} />
      <DeliveryActualForm dealId={dealId} revision={current.revision} release={row.release_number} stage="dispatch" refresh={refresh} />
    </section>)}
    {current.phase === "ongoing" && action === "complete" && deal && orders && <>
      <input type="file" hidden ref={upload} accept="application/pdf" onChange={event => {
        const file = event.currentTarget.files?.[0];
        if (file) void perform(() => uploadReceipt(file));
        event.currentTarget.value = "";
      }} />
      <DeliveryCompletion dealId={dealId} state={state} documents={deal.documents} orders={orders}
        openInitially canReview={deal.allowed_commands.includes("review")}
        canUpload={deal.allowed_commands.includes("upload_evidence")} reviewDocumentId={receipt} busyAction={busy ? "receipt" : null}
        onUpload={() => upload.current?.click()}
        onStoredFile={async file => uploadReceipt(await productApi.readWorkspacePdf(file))}
        onDocument={version => window.open(`/api/v1/deals/${dealId}/documents/${version}/file`, "_blank", "noopener,noreferrer")}
        onReviewDocument={async (id, decision, reference, units, reason) => perform(async () => {
          await productApi.reviewDealDocument(dealId, id, deal.revision, decision, reference, units, reason);
          await refresh();
        })}
        onTransition={() => { setAction(undefined); void refresh().catch(failure => setError(errorText(failure))); }}>
        {({ footer }) => footer}
      </DeliveryCompletion>
    </>}
    {(action === "actual" || action === "complete") && <Button type="button" tone="quiet" disabled={busy}
      onClick={() => setAction(undefined)}>返回交付步骤</Button>}
    {current.phase === "completed" && deal && <DeliveryArchiveAction deal={deal} onUpdate={setDeal} />}
    {error && <p role="alert">{error}</p>}
  </div>;
}
