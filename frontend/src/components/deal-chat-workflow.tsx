"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError, invalidateApiRead, productApi } from "@/lib/product-api/client";
import { workflowStageLabels } from "@/lib/deal-presentation";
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
const stages = [
  ["verification", workflowStageLabels.verification],
  ["quote", workflowStageLabels.quote_approval],
  ["buyer", workflowStageLabels.buyer_confirmation],
  ["delivery", workflowStageLabels.fulfillment],
] as const;

export function chatWorkflowStage(value: string | null): ChatWorkflowStage | undefined {
  return stages.find(([stage]) => stage === value)?.[0];
}

export function DealChatWorkflow({ dealId, state, footer, initialStage, initialRelease, preview, incomingProof, onChange }: {
  dealId: string;
  state: ReturnType<typeof useDeliveryCase>;
  footer: HTMLDivElement;
  initialStage?: ChatWorkflowStage;
  initialRelease?: number;
  preview?: { revision: number; language: string };
  incomingProof?: { id: string; acceptedOn: string | null };
  onChange: () => void;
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
  const { schedule, setSchedule, error: scheduleError, retry } = useSchedule(stage === "delivery" && Boolean(data));
  const canWrite = Boolean(session?.capabilities.includes("deal_write") && deal?.status === "active");
  const canWriteCommercial = canWrite && !delivered && !data?.blockers.length && data?.phase !== "rejected";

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
  }

  async function verify() {
    if (!data || !canWriteCommercial || data.screening_hold || busy) return;
    if (quoteReached) { setRequestedStage("quote"); return; }
    setBusy(true);
    setError("");
    try {
      changed(await productApi.verifySellerQuoteChecks(dealId, data.revision));
      setRequestedStage("quote");
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "暂时无法确认核验。");
    } finally { setBusy(false); }
  }

  if (!deal || !data) return error ? <p role="alert">{error} <Button type="button" onClick={() => setReadAttempt(value => value + 1)}>重试</Button></p> : null;
  if (data.phase === "rejected") return null;
  const panelContext = { deal, chatActions: footer, onAskAgent: () => {}, onChanged: changed };

  return <section className={styles.workflowCard} aria-label="对话中的商机流程">
    <nav aria-label="对话商机阶段" className={styles.workflowNavigation}>
      {stages.map(([value, label]) => <Button type="button" key={value} tone="quiet" disabled={!reached(value)}
        aria-current={stage === value ? "step" : undefined} onClick={() => setRequestedStage(value)}>{label}</Button>)}
    </nav>
    {stage === "verification" && <>
      <p>{quoteReached ? "核验结果已记录。可从上方查看报价。" : data.blockers.length || data.screening_hold
        ? "先处理对话中的待核验事项，再确认进入报价。" : "必要核验已完成，可以确认进入报价。"}</p>
    </>}
    {stage === "quote" && <TwinQuoteStage {...panelContext} data={data} canEdit={canWriteCommercial}
      chatPreview={preview} onPreviewGenerated={onChange} onProceed={() => setRequestedStage("buyer")} />}
    {stage === "buyer" && <TwinBuyerStage {...panelContext} data={data} canEdit={canWriteCommercial} incomingProof={incomingProof}
      onProceed={() => setRequestedStage("delivery")} />}
    {stage === "delivery" && <TwinDeliveryStage {...panelContext} state={state} schedule={schedule} setSchedule={setSchedule}
      scheduleError={scheduleError} retrySchedule={retry} canEdit={canWrite}
      canManageLifecycle={Boolean(session?.capabilities.includes("deal_write"))} initialRelease={initialRelease} />}
    <WorkflowNavigationActions footer={footer} stage={stage} canVerify={canWriteCommercial && !data.screening_hold && !quoteReached}
      busy={busy} error={error} verify={() => void verify()} navigate={setRequestedStage} />
  </section>;
}

function WorkflowNavigationActions({ footer, stage, canVerify, busy, error, verify, navigate }: {
  footer: HTMLDivElement; stage: ChatWorkflowStage; canVerify: boolean; busy: boolean; error: string;
  verify: () => void; navigate: (stage: ChatWorkflowStage) => void;
}) {
  return createPortal(<div className={styles.workflowBack}>
    {stage === "verification" && canVerify && <Button type="button" disabled={busy} onClick={verify}>确认核验，进入报价</Button>}
    {stage === "quote" && <Button type="button" tone="quiet" onClick={() => navigate("verification")}>返回查看核验</Button>}
    {stage === "buyer" && <Button type="button" tone="quiet" onClick={() => navigate("quote")}>返回查看报价</Button>}
    {stage === "delivery" && <Button type="button" tone="quiet" onClick={() => navigate("buyer")}>返回查看买方确认</Button>}
    {error && <p role="alert">{error}</p>}
  </div>, footer);
}
