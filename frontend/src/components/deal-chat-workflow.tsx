"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError, invalidateApiRead, productApi } from "@/lib/product-api/client";
import { GuidedDealReply } from "./guided-deal-reply";
import type { DealDetail } from "@/lib/product-api/types";
import type { components } from "@/lib/generated/api";
import { useSession } from "./app-shell";
import { Button } from "./ui";
import type { useDeliveryCase } from "./delivery-workspace";
import { TwinQuoteStage } from "./twin-stage-quote";
import { TwinBuyerStage } from "./twin-stage-buyer";
import styles from "./workspace-chat.module.css";

type Case = components["schemas"]["DeliveryCase"];
const deliveryTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
function time(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : deliveryTime.format(date);
}
export type ChatWorkflowStage = "verification" | "quote" | "buyer" | "delivery";
export function chatWorkflowStage(value: string | null): ChatWorkflowStage | undefined {
  return value === "verification" || value === "quote" || value === "buyer" || value === "delivery" ? value : undefined;
}

export function DealChatWorkflow({ dealId, state, footer, initialStage, preview, incomingProof, onChange, onShowReply, onShowVerification, onOpenDelivery, pinnedDetails, releaseNumber, hasDeliveryInstruction }: {
  dealId: string;
  state: ReturnType<typeof useDeliveryCase>;
  footer: HTMLSpanElement | null;
  initialStage?: ChatWorkflowStage;
  preview?: { revision: number; language: string };
  incomingProof?: { id: string; acceptedOn: string | null };
  onChange: () => void;
  onShowReply: () => void;
  onShowVerification: () => void;
  onOpenDelivery: (section?: "delivery" | "inspection") => void;
  pinnedDetails?: boolean;
  hasDeliveryInstruction?: boolean;
  releaseNumber?: number;
}) {
  const { session } = useSession();
  const data = state.data;
  const [deal, setDeal] = useState<DealDetail>();
  const [requestedStage, setRequestedStage] = useState<ChatWorkflowStage | undefined>(initialStage);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [readAttempt, setReadAttempt] = useState(0);
  const delivered = data?.phase === "ongoing" || data?.phase === "completed";
  const buyerReached = Boolean(delivered || data?.phase === "awaiting_buyer");
  const quoteReached = Boolean(buyerReached || data?.record.quotation_verified || data?.record.quote);
  const current = delivered ? "delivery" : buyerReached ? "buyer" : quoteReached ? "quote" : "verification";
  const reached = (stage: ChatWorkflowStage) => stage === "verification" || stage === "quote" && quoteReached
    || stage === "buyer" && buyerReached || stage === "delivery" && delivered;
  const stage = requestedStage && reached(requestedStage) ? requestedStage : current;
  const loaded = Boolean(data && (deal || stage === "delivery"));
  const canWrite = Boolean(session?.capabilities.includes("deal_write") && deal?.status === "active");
  const canWriteCommercial = canWrite && !delivered && !data?.blockers.length && data?.phase !== "rejected";
  const canConfirmVerification = canWriteCommercial && !data?.screening_hold && !quoteReached;
  useEffect(() => {
    if (!loaded || pinnedDetails) return;
    if (stage === "verification" && !canConfirmVerification) onShowVerification();
    else onShowReply();
  }, [stage, data?.phase, loaded, canConfirmVerification, onShowReply, onShowVerification, pinnedDetails]);

  useEffect(() => {
    if (stage === "delivery" || pinnedDetails) return;
    let current = true;
    void productApi.getDeal(dealId).then(result => {
      if (current) { setDeal(result); setError(""); }
    }).catch(() => { if (current) setError("暂时无法读取商机。"); });
    return () => { current = false; };
  }, [dealId, data?.revision, readAttempt, stage, pinnedDetails]);

  function changed(updated?: Case) {
    if (updated) state.setData(updated);
    invalidateApiRead("getDeal", dealId);
    onChange();
    onShowReply();
  }

  async function verify() {
    if (!data || !canWriteCommercial || data.screening_hold || busy) return;
    if (quoteReached) { setRequestedStage("quote"); return; }
    setBusy(true);
    setError("");
    try {
      changed(await productApi.verifySellerQuoteChecks(dealId, data.revision));
      setRequestedStage(undefined);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "暂时无法确认核验。");
    } finally { setBusy(false); }
  }

  if (pinnedDetails && stage !== "delivery") return null;
  if (!data || (!deal && stage !== "delivery")) return error ? <p role="alert">{error} <Button type="button" onClick={() => setReadAttempt(value => value + 1)}>重试</Button></p> : null;
  if (data.phase === "rejected") return null;
  const panelContext = deal && { deal, guided: true, onChanged: changed, onShowReply };
  const navigate = (target?: ChatWorkflowStage) => setRequestedStage(target);
  const complete = data.phase === "completed";
  const plan = data.record.releases?.find(release => release.number === releaseNumber) ?? data.record.releases?.[0] ?? data.record;
  const planned = Boolean(plan.inputs);
  const assignment = plan.last_assignment;
  const scheduleNeedsConfirmation = plan.disruption && (!assignment ||
    assignment.mode === "remote_pending" || assignment.mode === "remote_declined");
  const checklist = plan.inspection_checklist;
  const items = checklist?.items ?? [];
  const guidance = complete ? "验收、发运和收货均已记录。"
    : !planned ? "买方已接受。请核对右侧的建议验收与发运时间，再确认交付安排。"
    : scheduleNeedsConfirmation ? "验收安排需要确认。可在右侧保留原排程，或比较改期对到货的影响。"
    : plan.actual?.dispatch?.outcome === "dispatched" ? "货物已发运。收到签收资料后，可在右侧确认到货。"
    : plan.actual?.inspection?.outcome === "passed" ? "验收已通过。请核对发运单据，发运后记录实际时间。"
    : "可以先查看验收清单。验收完成后，请在右侧记录结果。";


  return <section className={styles.workflowCard} aria-label="对话中的商机流程">
    {stage === "verification" && (canConfirmVerification || error) && <GuidedDealReply title="核验已完成，请确认"
      guidance="请核对结论。确认后，我会用已核对的资料准备报价。">
      {canConfirmVerification && <div className={styles.guidedActions}>
        <Button type="button" disabled={busy} onClick={() => void verify()}>确认核验，进入报价</Button>
      </div>}
      {error && <p role="alert">{error}</p>}
    </GuidedDealReply>}
    {stage === "quote" && panelContext && <TwinQuoteStage {...panelContext} data={data} canEdit={canWriteCommercial}
      chatPreview={preview} onPreviewGenerated={changed} onProceed={() => navigate()} />}
    {stage === "buyer" && panelContext && <TwinBuyerStage {...panelContext} data={data} canEdit={canWriteCommercial} incomingProof={incomingProof}
      onProceed={() => navigate()} />}
    {stage === "delivery" && (!pinnedDetails || !hasDeliveryInstruction || planned || complete) && <GuidedDealReply title={complete ? "交付已完成" : scheduleNeedsConfirmation ? "验收安排待确认" : planned ? "交付进行中" : "可以开始安排交付"}
      guidance={pinnedDetails ? guidance : complete ? "可以查看本单的交付记录。" : planned ? "打开交付查看当前安排和下一步。" : "买方已确认，可以查看并确认交付安排。"}>
      {pinnedDetails && assignment && <dl className={styles.deliverySummary}>
        <dt>验收</dt><dd>{time(assignment.slot.start)}–{time(assignment.test_end)}</dd>
        <dt>发运</dt><dd>{time(assignment.freight.departure)}</dd>
        <dt>预计到货</dt><dd>{time(assignment.freight.arrival)}（北京时间）</dd>
      </dl>}
      {pinnedDetails && items.length > 0 && <p>验收清单 · {items.filter(item => item.result !== "pending").length}/{items.length} 项已记录</p>}
      <div className={styles.guidedActions}>
        {pinnedDetails ? <>
          {data.record.order && <Button type="button" tone="quiet" onClick={() => onOpenDelivery("inspection")}>查看验收清单</Button>}
          <Button type="button" tone="quiet" onClick={() => onOpenDelivery("delivery")}>{planned ? "查看交付进度" : "查看交付安排"}</Button>
        </> : <Button type="button" aria-haspopup="dialog" onClick={() => onOpenDelivery()}>打开交付</Button>}
      </div>
    </GuidedDealReply>}
    {!pinnedDetails && footer && createPortal(<>
      {stage === "quote" && <button type="button" onClick={() => navigate("verification")}>返回查看核验</button>}
      {stage === "buyer" && <button type="button" onClick={() => navigate("quote")}>返回查看报价</button>}
      {stage === "delivery" && <button type="button" onClick={() => navigate("buyer")}>返回查看买方确认</button>}
      {stage !== current && <button type="button" onClick={() => navigate()}>回到当前步骤</button>}
    </>, footer)}
  </section>;
}
