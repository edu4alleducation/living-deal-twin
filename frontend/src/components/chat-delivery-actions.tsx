"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { components } from "@/lib/generated/api";
import type { DealDetail } from "@/lib/product-api/types";
import { ApiError, invalidateApiRead, productApi } from "@/lib/product-api/client";
import { useSession } from "./app-shell";
import { DeliveryCompletion } from "./delivery-completion";
import { DeliveryActualForm } from "./delivery-actual";
import { DeliveryReceiptPicker } from "./delivery-receipt-picker";
import { TwinWorkDrawer } from "./twin-work-drawer";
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
    {archived && <p role="status">商机已归档，记录和证据仍可查阅。 <a href={`/twins/${deal.id}`}>打开商机</a></p>}
    <Button type="button" disabled={busy} onClick={() => void change()}>{archived ? "恢复商机" : "归档商机"}</Button>
    {!archived && <Button type="button" tone="quiet" disabled={busy} onClick={() => setDismissed(true)}>保持活跃</Button>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function ChatDeliveryActions({ dealId, state, onChange }: {
  dealId: string; state: ReturnType<typeof useDeliveryCase>; onChange: () => Promise<void>;
}) {
  const { session, source } = useSession();
  const data = state.data;
  const [action, setAction] = useState<Action>();
  const [deal, setDeal] = useState<DealDetail>();
  const [orders, setOrders] = useState<Schemas["ScheduledOrder"][]>();
  const [release, setRelease] = useState<number>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const upload = useRef<HTMLInputElement>(null);
  const [receipt, setReceipt] = useState<string>();
  const [buyerDocument, setBuyerDocument] = useState<string>();
  const [quotationDocument, setQuotationDocument] = useState<string>();
  const [uploadRole, setUploadRole] = useState<"buyer" | "quotation">("buyer");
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
  if (!data || !session?.capabilities.includes("deal_write") || data.phase === "rejected"
    || (deal?.status === "archived" && data.phase !== "completed")) return null;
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
      const next = decision === "approve_quote" && source === "backend"
        ? await productApi.verifySellerQuoteChecks(dealId, current.revision)
        : await productApi.decideDelivery(dealId, {
        decision, base_revision: current.revision, accepted_on: String(form?.get("date") || "") || undefined,
        reason: String(form?.get("note") || "").trim() || undefined,
        confirmation_document_id: buyerDocument, quotation_document_id: quotationDocument,
      });
      state.setData(next);
      setAction(undefined);
      await onChange();
    });
  }
  async function uploadEvidence(file: File, select: (id: string) => void) {
    const job = await productApi.uploadDocument({
      subject: { type: "deal", id: dealId, base_revision: current.revision }, file,
    });
    const uploaded = await productApi.getJob(job.job_id);
    if (uploaded.document_id) select(uploaded.document_id);
    await refresh();
  }
  const supportingRoles = [{
    purpose: "buyer" as const, name: "买方确认单", id: buyerDocument, select: setBuyerDocument,
    fileName: /确认|采购订单|purchase order|order acceptance|buyer.{0,5}confirm/i,
  }, {
    purpose: "quotation" as const, name: "已接受的报价", id: quotationDocument, select: setQuotationDocument,
    fileName: /报价|quotation|quote|angebot/i,
  }];
  const supportingFilesPending = supportingRoles.some(role => role.id &&
    deal?.documents.find(doc => doc.id === role.id)?.review_state !== "accepted");
  const order = orders?.find(item => item.release_number === release) ?? orders?.[0];
  const releases = current.record.releases ?? [];
  const planMissing = releases.length ? releases.some(item => !item.inputs) : !current.record.inputs;
  return <div className={styles.replyActions}>
    {current.phase === "review" && !current.blockers.length && !current.screening_hold && <div className="space-y-2">
      {source === "backend" && current.record.quotation_verified
        ? <a href={`/twins/${dealId}?view=delivery`} className="text-sky-200 underline">前往我方报价</a>
        : <>
          <p>{source === "backend" ? "必要核验已完成，确认后可准备我方报价。" : "必要核验已完成。签核后，可在收到买方答复时登记接受。"}</p>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" disabled={busy} onClick={() => advance("approve_quote")}>确认核验结果</Button>
            <a href={`/twins/${dealId}`} className="text-sky-200 underline">查看核验详情</a>
          </div>
        </>}
    </div>}
    {current.phase === "awaiting_buyer" && (action !== "buyer"
      ? <Button type="button" onClick={() => setAction("buyer")}>记录买方接受</Button>
      : <form className="grid gap-2" onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault(); advance("confirm_buyer", new FormData(event.currentTarget));
      }}>
        <label>买方回复（选填）<input className={fieldClass()} name="note" maxLength={500} /></label>
        <label>买方接受日期（选填）<input className={fieldClass()} name="date" type="date" /></label>
        {deal && supportingRoles.map(role => {
          const selected = deal.documents.find(doc => doc.id === role.id);
          const reviewed = deal.documents.filter(doc => doc.review_state === "accepted" && role.fileName.test(doc.title));
          return <div key={role.purpose} className="grid gap-2">
            <DeliveryReceiptPicker purpose={role.purpose} documents={reviewed} selectedReceiptId={role.id ?? ""}
              canSelectExisting={reviewed.length > 0} uploadAllowed={deal.allowed_commands.includes("upload_evidence")}
              disabled={busy} onSelectExisting={role.select} onUpload={() => {
                setUploadRole(role.purpose);
                upload.current?.click();
              }} onStoredFile={async file => uploadEvidence(await productApi.readWorkspacePdf(file), role.select)} />
            {selected && <div className="flex flex-wrap items-center gap-2">
              <a href={`/api/v1/deals/${dealId}/documents/${selected.id}/file`} target="_blank" rel="noreferrer">{selected.title}</a>
              {selected.review_state === "pending" && deal.allowed_commands.includes("review") &&
                <Button type="button" disabled={busy} onClick={() => void perform(async () => {
                  await productApi.reviewDealDocument(dealId, selected.id, current.revision, "accept");
                  await refresh();
                })}>确认已核对{role.name}</Button>}
              <Button type="button" tone="quiet" onClick={() => role.select(undefined)}>移除</Button>
            </div>}
          </div>;
        })}
        <Button type="submit" disabled={busy || Boolean(current.blockers.length) || supportingFilesPending}>确认买方已接受</Button>
        <Button type="button" tone="quiet" disabled={busy} onClick={() => setAction(undefined)}>取消</Button>
      </form>)}
    {current.phase === "ongoing" && !action && <>
      {!current.exceptions?.length && planMissing &&
        <Button type="button" onClick={() => setAction("plan")}>填写交付信息</Button>}
      {(current.record.inputs || Boolean(current.record.releases?.length)) && <>
        <Button type="button" tone="quiet" onClick={() => setAction("actual")}>记录实际进度</Button>
        <Button type="button" onClick={() => setAction("complete")}>核对并完成交付</Button>
      </>}
    </>}
    {current.phase === "ongoing" && action === "plan" && <TwinWorkDrawer title="填写交付信息" onClose={() => setAction(undefined)}>
      {Boolean(orders && orders.length > 1) && <label>交付批次
        <select className={fieldClass()} value={order?.release_number ?? ""}
          onChange={event => setRelease(Number(event.target.value))}>
          {orders?.map(item => <option key={item.release_number} value={item.release_number ?? ""}>
            第 {item.release_number} 批{item.record.inputs ? " · 已填写" : " · 待填写"}
          </option>)}
        </select>
      </label>}
      {order ? <PlanEditor key={order.release_number ?? 0} order={order} close={() => setAction(undefined)} refresh={refresh} /> :
        <p role="status">{error || "正在读取交付信息…"}</p>}
    </TwinWorkDrawer>}
    {current.phase === "ongoing" && action === "actual" && orders?.map(row => <section key={row.release_number ?? 0}>
      {row.release_number && <strong>第 {row.release_number} 批</strong>}
      <DeliveryActualForm dealId={dealId} revision={current.revision} release={row.release_number} stage="inspection" refresh={refresh} />
      <DeliveryActualForm dealId={dealId} revision={current.revision} release={row.release_number} stage="dispatch" refresh={refresh} />
    </section>)}
    {(action === "buyer" || action === "complete") && <input type="file" hidden ref={upload} accept="application/pdf" onChange={event => {
        const file = event.currentTarget.files?.[0];
        const select = action === "complete" ? setReceipt : uploadRole === "quotation" ? setQuotationDocument : setBuyerDocument;
        if (file) void perform(() => uploadEvidence(file, select));
        event.currentTarget.value = "";
      }} />}
    {current.phase === "ongoing" && action === "complete" && deal && orders && <>
      <DeliveryCompletion dealId={dealId} state={state} documents={deal.documents} orders={orders}
        openInitially canReview={deal.allowed_commands.includes("review")}
        canUpload={deal.allowed_commands.includes("upload_evidence")} reviewDocumentId={receipt} busyAction={busy ? "receipt" : null}
        onUpload={() => upload.current?.click()}
        onStoredFile={async file => uploadEvidence(await productApi.readWorkspacePdf(file), setReceipt)}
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
    {current.phase === "completed" && deal && <DeliveryArchiveAction deal={deal} onUpdate={updated => {
      setDeal(updated);
      void onChange().catch(failure => setError(errorText(failure)));
    }} />}
    {error && <p role="alert">{error}</p>}
  </div>;
}
