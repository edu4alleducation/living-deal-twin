"use client";

import { useEffect, useState } from "react";
import type { DealDetail } from "@/lib/product-api/types";
import { ApiError, invalidateApiRead, productApi } from "@/lib/product-api/client";
import { useSession } from "./app-shell";
import { type useDeliveryCase } from "./delivery-workspace";
import { Button } from "./ui";
import styles from "./workspace-chat.module.css";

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

export function ChatDeliveryActions({ dealId, state, onChange, onOpenWorkflow }: {
  dealId: string; state: ReturnType<typeof useDeliveryCase>; onChange: () => Promise<void>;
  onOpenWorkflow?: () => void;
}) {
  const { session, source } = useSession();
  const data = state.data;
  const [deal, setDeal] = useState<DealDetail>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data?.phase !== "completed") return;
    let current = true;
    void productApi.getDeal(dealId).then(result => { if (current) setDeal(result); })
      .catch(failure => { if (current) setError(errorText(failure)); });
    return () => { current = false; };
  }, [data?.phase, data?.revision, dealId]);
  if (!data || !session?.capabilities.includes("deal_write") || data.phase === "rejected") return null;
  const open = (label: string) => onOpenWorkflow ? <Button type="button" onClick={onOpenWorkflow}>{label}</Button> : <a href={`/twins/${dealId}?view=delivery`}>{label}</a>;
  async function verify() {
    if (!data || busy) return;
    setBusy(true); setError("");
    try {
      const next = source === "backend" ? await productApi.verifySellerQuoteChecks(dealId,data.revision)
        : await productApi.decideDelivery(dealId,{base_revision:data.revision,decision:"approve_quote"});
      state.setData(next); await onChange();
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }
  return <div className={styles.replyActions}>
    {data.phase === "review" && !data.blockers.length && !data.screening_hold && (data.record.quotation_verified
      ? open("准备我方报价") : <div className={styles.quoteHandover}>
        <p>必要核验已完成。</p>
        <Button type="button" className={styles.quoteHandoverButton} disabled={busy} onClick={() => void verify()}>确认核验，进入报价</Button>
      </div>)}
    {data.phase === "awaiting_buyer" && open("记录买方接受")}
    {data.phase === "ongoing" && open("查看交付安排")}
    {data.phase === "completed" && deal && <DeliveryArchiveAction deal={deal} onUpdate={updated => { setDeal(updated); void onChange().catch(failure => setError(errorText(failure))); }} />}
    {error && <p role="alert">{error}</p>}
  </div>;
}
