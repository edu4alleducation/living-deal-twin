"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError, invalidateApiRead, productApi } from "@/lib/product-api/client";
import { GuidedDealReply } from "./guided-deal-reply";
import type { DealDetail } from "@/lib/product-api/types";
import type { components } from "@/lib/generated/api";
import { useSession } from "./app-shell";
import { Button } from "./ui";
import { useDeliveryCase, useSchedule } from "./delivery-workspace";
import { TwinQuoteStage } from "./twin-stage-quote";
import { TwinBuyerStage } from "./twin-stage-buyer";
import { TwinDeliveryStage } from "./twin-stage-delivery";
import styles from "./workspace-chat.module.css";

type Case = components["schemas"]["DeliveryCase"];
export type ChatWorkflowStage = "verification" | "quote" | "buyer" | "delivery";
export function chatWorkflowStage(value: string | null): ChatWorkflowStage | undefined {
  return value === "verification" || value === "quote" || value === "buyer" || value === "delivery" ? value : undefined;
}

export function DealChatWorkflow({ dealId, state, footer, initialStage, initialRelease, preview, incomingProof, onChange, onShowReply, onShowVerification, onSelectRelease }: {
  dealId: string;
  state: ReturnType<typeof useDeliveryCase>;
  footer: HTMLSpanElement;
  initialStage?: ChatWorkflowStage;
  initialRelease?: number;
  preview?: { revision: number; language: string };
  incomingProof?: { id: string; acceptedOn: string | null };
  onChange: () => void;
  onShowReply: () => void;
  onShowVerification: () => void;
  onSelectRelease: (release: number) => void;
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
  const loaded = Boolean(data && deal);
  const { schedule, setSchedule, error: scheduleError, retry } = useSchedule(stage === "delivery" && Boolean(data));
  const canWrite = Boolean(session?.capabilities.includes("deal_write") && deal?.status === "active");
  const canWriteCommercial = canWrite && !delivered && !data?.blockers.length && data?.phase !== "rejected";
  const canConfirmVerification = canWriteCommercial && !data?.screening_hold && !quoteReached;
  useEffect(() => {
    if (!loaded) return;
    if (stage === "verification" && !canConfirmVerification) onShowVerification();
    else onShowReply();
  }, [stage, data?.phase, loaded, canConfirmVerification, onShowReply, onShowVerification]);

  useEffect(() => {
    let current = true;
    void productApi.getDeal(dealId).then(result => {
      if (current) { setDeal(result); setError(""); }
    }).catch(() => { if (current) setError("暂时无法读取商机。"); });
    return () => { current = false; };
  }, [dealId, data?.revision, readAttempt]);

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

  if (!deal || !data) return error ? <p role="alert">{error} <Button type="button" onClick={() => setReadAttempt(value => value + 1)}>重试</Button></p> : null;
  if (data.phase === "rejected") return null;
  const panelContext = { deal, guided: true, onAskAgent: () => {}, onChanged: changed, onShowReply };
  const navigate = (target?: ChatWorkflowStage) => setRequestedStage(target);

  return <section className={styles.workflowCard} aria-label="对话中的商机流程">
    {stage === "verification" && (canConfirmVerification || error) && <GuidedDealReply title="核验已完成，请确认"
      guidance="请核对结论。确认后，我会用已核对的资料准备报价。">
      {canConfirmVerification && <div className={styles.guidedActions}>
        <Button type="button" disabled={busy} onClick={() => void verify()}>确认核验，进入报价</Button>
      </div>}
      {error && <p role="alert">{error}</p>}
    </GuidedDealReply>}
    {stage === "quote" && <TwinQuoteStage {...panelContext} data={data} canEdit={canWriteCommercial}
      chatPreview={preview} onPreviewGenerated={changed} onProceed={() => navigate()} />}
    {stage === "buyer" && <TwinBuyerStage {...panelContext} data={data} canEdit={canWriteCommercial} incomingProof={incomingProof}
      onProceed={() => navigate()} />}
    {stage === "delivery" && <TwinDeliveryStage {...panelContext} state={state} schedule={schedule} setSchedule={setSchedule}
      scheduleError={scheduleError} retrySchedule={retry} canEdit={canWrite}
      canManageLifecycle={Boolean(session?.capabilities.includes("deal_write"))} initialRelease={initialRelease} onSelectRelease={onSelectRelease} />}
    {createPortal(<>
      {stage === "quote" && <button type="button" onClick={() => navigate("verification")}>返回查看核验</button>}
      {stage === "buyer" && <button type="button" onClick={() => navigate("quote")}>返回查看报价</button>}
      {stage === "delivery" && <button type="button" onClick={() => navigate("buyer")}>返回查看买方确认</button>}
      {stage !== current && <button type="button" onClick={() => navigate()}>回到当前步骤</button>}
    </>, footer)}
  </section>;
}
