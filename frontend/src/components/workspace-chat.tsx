"use client";

import { guestPreviewActive, workspaceApiPath, workspaceHref } from "@/lib/guest-preview";

import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import type { ReactNode } from "react";
import { ApiError, invalidateApiRead, productApi } from "@/lib/product-api/client";
import { activeAgentChat, agentChatPositions, agentChatScope } from "@/lib/agent-chat-memory";
import type { components } from "@/lib/generated/api";
import type { DealDetail, Evidence, Requirement, RequirementReview } from "@/lib/product-api/types";
import { DealChatMascotSlot, GuidedDealReply, MessageAuthor, WorkflowInstruction } from "./guided-deal-reply";
import { ChatEnquiryReview } from "./chat-enquiry-review";
import { DealChatWorkflow, type ChatWorkflowStage } from "./deal-chat-workflow";
import { ChatDeliveryActions } from "./chat-delivery-actions";
import { Icon } from "./ui";
import { regionFlag, regionLabel } from "@/lib/display-format";
import { DealChatActions } from "./deal-chat-actions";
import { EvidenceRejection, ShipmentTradeReview, TradeEvidenceForm, useDeliveryCase } from "./delivery-workspace";
import { useSession } from "./app-shell";
import { PendingDiscoveries, ReplyBody, ReplyChoices, ReplySourceDisclosure, type ReplyChoice } from "./workspace-chat-reply";
import type { DealPaneRequest } from "./chat-details-dialog";
import styles from "./workspace-chat.module.css";

const RequirementReviewForm = dynamic(() => import("./twin-detail-sections").then(module => module.RequirementReviewForm));
const IssuedQuotePreview = dynamic(() => import("./twin-stage-quote").then(module => module.IssuedQuotePreview));

const dealQuestions = ["总结当前商机", "还缺什么？", "下一步做什么？"];
const stageQuestions = {
  verification: { title: "核验与证据", questions: ["哪些要求还缺证据？", "买方筛查结果是什么？"] },
  quote: { title: "我方报价", questions: ["报价批准了吗？", "报价什么时候截止？"] },
  buyer: { title: "买方确认", questions: ["买方已确认了吗？", "买方确认还差什么？"] },
  delivery: { title: "交付", questions: ["查看验收清单", "预计什么时候到货？"] },
} satisfies Record<ChatWorkflowStage, { title: string; questions: string[] }>;

type Feed = components["schemas"]["ConversationFeed"];
type IssuedQuote = components["schemas"]["SalesIssue"];
type SpeechResult = { results: ArrayLike<ArrayLike<{ transcript: string }>> };
type SpeechInput = {
  lang: string;
  onresult: ((event: SpeechResult) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};
type SpeechWindow = Window & { SpeechRecognition?: new () => SpeechInput; webkitSpeechRecognition?: new () => SpeechInput };
const CHECKLIST_PROMPT = "这单还需要什么？";
const EVIDENCE_BATCH_BYTES = 4_000_000;
const EVIDENCE_BATCH_FILES = 40;
const EXECUTION_PROMPT = "这单的执行计划是什么？";
const NEW_DEAL_PROMPT = "我想新建商机。";
const newsTasks = new Set(["知乎负面新闻 · 买方企业", "知乎负面新闻 · 买方联系人"]);
const tradeTaskKeys = { "买方身份核实": "counterparty_identity", "出口合规": "market_export", "进口合规": "market_import" } as const;
const buyerRecordedTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function QuoteInHistory({ dealId, quote }: { dealId: string; quote: IssuedQuote }) {
  const [open, setOpen] = useState(false);
  return <details className={styles.quoteInHistory} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>查看已批准报价 · {quote.reference}</summary>
    {open && <IssuedQuotePreview dealId={dealId} documents={quote.documents} />}
  </details>;
}

function actionText(error: unknown) {
  return error instanceof ApiError ? error.message : "暂时无法完成，请重试。";
}

function suggestedReviewTask(answer: Feed["items"][number] | undefined) {
  const followup = answer?.details?.discovery_followup_task;
  if (typeof followup === "string") return followup;
  const label = answer?.details?.trade_review_task;
  return typeof label === "string" && Object.hasOwn(tradeTaskKeys, label) ? label : "";
}

function SelectedTask({ threadId, task, guidanceId, disabled, inline, showGuidance, onRemove, onApprove, onViewFinding, children }: {
  threadId: string; task: string; guidanceId: string; disabled: boolean; onRemove: () => void;
  inline: boolean;
  showGuidance: boolean;
  onApprove?: () => void;
  onViewFinding?: () => void;
  children?: ReactNode;
}) {
  const [guidance, setGuidance] = useState("");
  useEffect(() => {
    if (!showGuidance) return;
    const request = new AbortController();
    void productApi.getConversationTaskGuidance(threadId, task, request.signal).then(result => {
      if (!request.signal.aborted) setGuidance(result.text);
    }).catch(() => {
      if (!request.signal.aborted) setGuidance("暂时无法读取指引，请重试。");
    });
    return () => request.abort();
  }, [threadId, task, showGuidance]);
  return <div className={`${styles.attachment} ${styles.selectedTask} ${styles.taskMention}`}>
    <div>
      {!inline && <span>待处理 · {task}</span>}
      {showGuidance && <div id={guidanceId} className={styles.taskGuidance} role="status">
        {guidance || "正在读取任务要求…"}
      </div>}
      {onViewFinding && <button type="button" className={styles.findingLink} onClick={onViewFinding}>查看核验记录</button>}
      {(guidance || !showGuidance) && onApprove && <div className={styles.taskDecision}>
        <button type="button" disabled={disabled} onClick={onApprove}>批准继续</button>
        <button type="button" disabled={disabled} onClick={onRemove}>暂不批准</button>
      </div>}
      {children}
    </div>
    <button type="button" disabled={disabled} aria-label="移除待处理事项" onClick={onRemove}>×</button>
  </div>;
}

function ChatRequirementReview({ dealId, documents, requirement, busy, onReview }: {
  dealId: string;
  documents: DealDetail["documents"];
  requirement: Requirement;
  busy: boolean;
  onReview: (requirement: Requirement, review: Omit<RequirementReview, "base_revision">) => Promise<boolean>;
}) {
  const [source, setSource] = useState<Evidence | null>();
  const sourceId = requirement.clause_evidence_id;
  useEffect(() => {
    if (!sourceId) return;
    let current = true;
    void productApi.getEvidence(dealId, sourceId).then(result => {
      if (current) setSource(result);
    }).catch(() => {
      if (current) setSource(null);
    });
    return () => { current = false; };
  }, [dealId, sourceId]);
  if (sourceId && source === undefined) return <p className={styles.taskGuidance} role="status">正在读取询盘原文…</p>;
  const snapshotId = source?.provenance?.source_snapshot_id;
  const documentId = source?.document_version_id ?? (snapshotId
    ? documents.find(document => document.latest_version.source_snapshot_id === snapshotId)?.id : undefined);
  const page = source?.page_index == null ? null : source.page_index + 1;
  const fileUrl = documentId
    ? workspaceApiPath(`/deals/${dealId}/documents/${documentId}/file${page === null ? "" : `#page=${page}`}`)
    : null;
  return <>
    {fileUrl
      ? <a className={styles.findingLink} href={fileUrl} target="_blank" rel="noreferrer" title={source?.locator ?? undefined}>
        询盘原文{page !== null && ` · 第 ${page} 页`}
      </a>
      : <p className={styles.taskGuidance}>暂无可打开的询盘原文。请核对原件后填写审核依据。</p>}
    <RequirementReviewForm requirement={requirement} busy={busy} onReview={onReview}
      acceptFromSource={Boolean(fileUrl && source?.quote?.trim())} controlsClassName={styles.taskDecision} />
  </>;
}

function ChatBuyerRegistration({ dealId, documentId, busy, onApprove, onReject, fallback }: {
  dealId: string; documentId: string; busy: boolean;
  onApprove?: () => void; onReject?: (reason: string) => void; fallback: ReactNode;
}) {
  const [preview, setPreview] = useState<components["schemas"]["BuyerRegistrationPreview"] | null>();
  useEffect(() => {
    let current = true;
    void productApi.getBuyerRegistrationPreview(dealId, documentId).then(result => {
      if (current) setPreview(result);
    }).catch(() => {
      if (current) setPreview(null);
    });
    return () => { current = false; };
  }, [dealId, documentId]);
  if (preview === undefined) return <p className={styles.taskGuidance} role="status">正在读取登记资料…</p>;
  const pages = Array.from(new Set([preview?.name_page_index, preview?.registration_page_index]
    .filter((index): index is number => typeof index === "number"))).sort((a, b) => a - b);
  const fileUrl = workspaceApiPath(`/deals/${dealId}/documents/${documentId}/file`);
  return <>
    {preview?.buyer_name && <p className={styles.taskGuidance}>法定名称：{preview.buyer_name}</p>}
    {preview?.registration_number && <p className={styles.taskGuidance}>登记编号或 LEI：{preview.registration_number}</p>}
    {(pages.length ? pages : [null]).map(index =>
      <a className={styles.findingLink} key={index ?? "document"}
        href={index === null ? fileUrl : `${fileUrl}#page=${index + 1}`} target="_blank" rel="noreferrer">
        登记资料{index !== null && ` · 第 ${index + 1} 页`}
      </a>)}
    {preview?.can_accept ? onApprove && <div className={styles.taskDecision}>
      <button type="button" disabled={busy} onClick={onApprove}>复核通过</button>
      {onReject && <EvidenceRejection busy={busy} onReject={onReject} />}
    </div> : <>
      <p className={styles.taskGuidance}>{preview?.warning || "暂时无法读取登记信息，请查看原件后复核。"}</p>
      {fallback}
    </>}
  </>;
}

function instructionStage(details?: Record<string, unknown> | null): ChatWorkflowStage | undefined {
  const stage = details?.workflow_instruction;
  if (stage === "quote" || stage === "buyer" || stage === "delivery") return stage;
  if (details?.quote_preview === true) return "quote";
  if (details?.delivery_event === "quote_issued") return "buyer";
  if (details?.delivery_event === "buyer_confirmed") return "delivery";
}

export function Conversation({ dealId, savedId, onOpenDeal, onOpenDealChat, onCompliance, onRestart, onMutation, welcome, newChatControl, renamed, onRename, onViewDeal, onEndInspectionReport, initialDeliveryRelease, initialWorkflowStage, pinnedDetails, dealHeadingTarget, viewedStage, onOpenInstruction, workflowPending, verificationReady, onBuyerProof }: {
  dealId: string | null;
  savedId?: string;
  initialDeliveryRelease?: number;
  initialWorkflowStage?: ChatWorkflowStage;
  onOpenDeal: (id: string) => void;
  onOpenDealChat?: (id: string) => void;
  onCompliance?: (file?: File) => void;
  onRestart?: () => void;
  newChatControl?: HTMLElement | null;
  renamed?: { id: string; title: string } | null;
  onRename?: (chat: { id: string; title: string }) => void;
  onOpenInstruction?: (stage: ChatWorkflowStage, automatic?: boolean) => void;
  workflowPending?: boolean;
  verificationReady?: boolean;
  onBuyerProof?: (proof: { id: string; acceptedOn: string | null } | undefined) => void;
  onViewDeal?: (section?: "delivery" | "inspection", findingId?: string, task?: DealPaneRequest["task"]) => void;
  pinnedDetails?: boolean;
  dealHeadingTarget?: HTMLElement | null;
  viewedStage?: ChatWorkflowStage;
  onEndInspectionReport?: () => void;
  onMutation?: () => void;
  welcome?: ReactNode;
}) {
  const [feed, setFeed] = useState<Feed | null>(null);
  const { session, source } = useSession();
  const guest = guestPreviewActive();
  const memoryScope = welcome && session ? agentChatScope(session) : null;
  const routeHref = dealId ? workspaceHref(`/?deal=${dealId}`, guest) : savedId ? workspaceHref(`/?chat=${savedId}`, guest) : null;
  const href = routeHref ?? (feed?.id ? `/?chat=${feed.id}` : null);
  const memoryKey = memoryScope && href ? `${memoryScope}:${href}` : null;
  const [resume] = useState(() => memoryKey ? agentChatPositions.get(memoryKey) : undefined);
  const [observedDeal, setObservedDeal] = useState<{ id: string; revision: number }>();
  const [dealIdentity, setDealIdentity] = useState<{ title: string; market?: string | null; company?: string }>();
  const [draft, setDraft] = useState(resume?.draft ?? "");
  const [attachments, setAttachments] = useState<{ file: File; id: string }[]>([]);
  const [task, setTask] = useState(resume?.task ?? "");
  const [taskReveal, setTaskReveal] = useState<{ label: string; forUpload?: boolean }>();
  const revealedTask = useRef<typeof taskReveal>(undefined);
  const [requirementDetail, setRequirementDetail] = useState<Pick<DealDetail, "requirements" | "documents" | "actions" | "findings">>();
  const taskGuidanceId = useId();
  const quickQuestionsId = useId();
  const [quickQuestionsOpen, setQuickQuestionsOpen] = useState(false);
  const composerControls = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!quickQuestionsOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !composerControls.current?.contains(event.target)) setQuickQuestionsOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [quickQuestionsOpen]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recording, setRecording] = useState(false);
  const [resolvedChoice, setResolvedChoice] = useState<number | null>(null);
  const reportDelay = Boolean(dealId && onEndInspectionReport);
  const messageInput = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = messageInput.current;
    if (!welcome || !element || CSS.supports("field-sizing", "content")) return;
    const resize = () => {
      element.style.height = "auto";
      element.style.height = `${element.scrollHeight}px`;
    };
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [draft, welcome]);
  useEffect(() => {
    if (reportDelay) messageInput.current?.focus({ preventScroll: true });
  }, [reportDelay]);
  const [openingAttempt, setOpeningAttempt] = useState(0);
  const speech = useRef<SpeechInput | null>(null);
  const upload = useRef<HTMLInputElement>(null);
  const submittedUploads = useRef(new Set<number>());
  const history = useRef<HTMLDivElement>(null);
  const request = useRef<string | null>(null);
  const batchRequest = useRef<{ id: string; signature: string } | null>(null);
  const choiceRequest = useRef<{ position: number; value: string; id: string } | null>(null);
  const latest = useRef(0);
  const wasReplying = useRef(false);
  const seenInstruction = useRef<number | null>(null);

  const hasAttachments = attachments.length > 0;
  const sendable = Boolean(draft.trim() || hasAttachments || (!reportDelay && task));
  const threadId = feed?.id;
  const lastAnswer = feed?.items.at(-1);
  const checklistRevision = feed?.items.findLast(item => typeof item.details?.checklist_revision === "number")
    ?.details?.checklist_revision;
  const replyRevision = lastAnswer?.details?.revision;
  const revision = Math.max(typeof checklistRevision === "number" ? checklistRevision : 0,
    typeof replyRevision === "number" ? replyRevision : 0,
    observedDeal && observedDeal.id === dealId ? observedDeal.revision : 0) || undefined;
  const deliveryState = useDeliveryCase(dealId ?? "", revision, Boolean(dealId && threadId));
  const { data: delivery, setData: setDelivery, retry: retryDelivery } = deliveryState;
  useEffect(() => {
    if (!memoryScope || !memoryKey || !href || !threadId) return;
    activeAgentChat.set(memoryScope, href);
    agentChatPositions.set(memoryKey, { draft, task, scroll: history.current?.scrollTop ?? 0 });
  }, [memoryScope, memoryKey, href, threadId, draft, task]);
  const screeningCheck = delivery?.screening_tasks?.[task];
  const findingTargets = new Map<string, string | null>();
  for (const item of delivery?.packet?.items ?? []) {
    if (!item.finding_id) continue;
    findingTargets.set(item.label, findingTargets.has(item.label) ? null : item.finding_id);
  }

  function findingTarget(label: string) {
    if (findingTargets.has(label)) return findingTargets.get(label);
    const requirement = requirementDetail?.requirements.find(item => item.review_status === "proposed"
      && label === `买方要求待审核：${item.label}`);
    if (requirement) return requirement.id;
    const action = requirementDetail?.actions.find(item => item.state === "open" && item.title === label);
    const finding = action?.finding_id && requirementDetail?.findings.find(item =>
      item.is_current && item.id === action.finding_id);
    if (finding) return finding.id;
    return delivery?.screening_tasks?.[label] ?? (delivery?.blockers.includes(label)
      ? tradeTaskKeys[label as keyof typeof tradeTaskKeys] : undefined);
  }
  function openFinding(label: string) {
    const findingId = findingTarget(label);
    return findingId && onViewDeal ? () => {
      setTaskReveal(undefined);
      onViewDeal(undefined, findingId);
    } : undefined;
  }
  const requestedFinding = taskReveal ? findingTarget(taskReveal.label) : undefined;
  useEffect(() => {
    if (!taskReveal || !requestedFinding || !threadId || !onViewDeal || revealedTask.current === taskReveal) return;
    revealedTask.current = taskReveal;
    onViewDeal(undefined, requestedFinding, { threadId, label: taskReveal.label });
  }, [onViewDeal, taskReveal, requestedFinding, threadId]);
  useEffect(() => {
    if (!dealId || !feed || !delivery || !submittedUploads.current.size || !onViewDeal) return;
    let findingId: string | undefined;
    for (const reply of feed.items) {
      const positions = Array.isArray(reply.details?.attachment_positions) ? reply.details.attachment_positions
        : [reply.details?.attachment_position];
      const submitted = positions.filter((position): position is number =>
        typeof position === "number" && submittedUploads.current.has(position));
      if (reply.pending || reply.role !== "assistant" || !submitted.length) continue;
      const resolved = reply.details?.resolved_upload_checks;
      if (!Array.isArray(resolved) || !resolved.length) {
        for (const position of submitted) submittedUploads.current.delete(position);
        continue;
      }
      const match = resolved.find(check => check && typeof check === "object" && "label" in check &&
        delivery.packet?.items.some(item => item.label === check.label && item.checklist_status === "verified" && item.finding_id));
      const resolvedId = match && delivery.packet?.items.find(item => item.label === match.label && item.checklist_status === "verified")?.finding_id;
      if (resolvedId) {
        for (const position of submitted) submittedUploads.current.delete(position);
        findingId = resolvedId;
      }
    }
    if (findingId) {
      invalidateApiRead("getDeal", dealId);
      onViewDeal(undefined, findingId);
    }
  }, [dealId, feed, delivery, onViewDeal]);
  const selectedFinding = findingTargets.get(task);
  const followupDocument = delivery?.packet?.items.find(item => item.label === task)?.followup_document_id;
  const newsReview = selectedFinding && delivery?.waivable_risks?.[selectedFinding] ? selectedFinding : null;
  const requirementReview = requirementDetail?.requirements.find(item =>
    item.review_status === "proposed" && task === `买方要求待审核：${item.label}`);
  const tradeKey = tradeTaskKeys[task as keyof typeof tradeTaskKeys];
  const tradeReview = delivery?.trade_reviews?.find(item => item.document_id && item.key === tradeKey);
  const registrationDocument = tradeReview?.key === "counterparty_identity" ? tradeReview.document_id : null;
  const shipmentDocument = tradeKey !== "counterparty_identity" ? tradeReview?.document_id : null;
  const canReviewTrade = session?.role === "owner" ||
    (session?.role === "editor" && session.user.id === delivery?.trade_reviewer_id);
  const shortcut = delivery?.phase === "ongoing"
    ? source === "backend" ? null : delivery.exceptions?.length ? CHECKLIST_PROMPT : EXECUTION_PROMPT
    : delivery?.phase === "review" || (source === "backend" && delivery?.phase === "awaiting_buyer") ? CHECKLIST_PROMPT : null;
  const releases = delivery?.record.releases ?? [];
  const releaseNumber = releases.some(release => release.number === initialDeliveryRelease)
    ? initialDeliveryRelease : source === "backend" ? releases[0]?.number : undefined;
  const promptStage = viewedStage ?? initialWorkflowStage ?? (delivery?.phase === "ongoing" || delivery?.phase === "completed" ? "delivery"
    : delivery?.phase === "awaiting_buyer" ? "buyer" : delivery?.record.quotation_verified || delivery?.record.quote ? "quote" : "verification");
  const actualDelivery = (releases.find(release => release.number === releaseNumber) ?? delivery?.record)?.actual;
  const deliveryPrompt = actualDelivery?.dispatch?.outcome === "dispatched" ? "预计什么时候到货？"
    : actualDelivery?.inspection?.outcome === "passed" ? "查看发运单据" : "查看验收清单";
  const contextualQuestions = promptStage !== "delivery" ? stageQuestions[promptStage].questions
    : [...new Set([deliveryPrompt, "预计什么时候到货？"])];
  const order = delivery?.record.order;
  const confirmationUrl = order?.confirmation_document_id && dealId
    ? workspaceApiPath(`/deals/${dealId}/documents/${order.confirmation_document_id}/file`)
    : null;
  const visibleItems = feed?.items.filter(item => item.details?.investigation_status !== "waiting"
    && item.details?.action !== "delivery_help" && typeof item.details?.delivery_help_position !== "number");
  const buyerEvent = visibleItems?.findLast(item => item.details?.delivery_event === "buyer_confirmed");
  const issuedQuotes = delivery?.record.sales_offers ?? [];
  const historicalQuotes = new Map<number | undefined, IssuedQuote[]>();
  const quoteEvents = new Map<number, IssuedQuote>();
  for (const quote of issuedQuotes) {
    const issueEvent = visibleItems?.find(item =>
      item.details?.delivery_event === "quote_issued" && item.details.quote_reference === quote.reference);
    if (issueEvent) {
      quoteEvents.set(issueEvent.position, quote);
    } else {
      const next = visibleItems?.find(item => Date.parse(item.created_at) >= Date.parse(quote.issued_at));
      const position = next?.position ?? buyerEvent?.position;
      historicalQuotes.set(position, [...(historicalQuotes.get(position) ?? []), quote]);
    }
  }
  const externalQuoteId = delivery?.record.external_quote_document_id;
  const externalQuoteEvent = externalQuoteId && visibleItems?.findLast(item =>
    item.details?.delivery_event === "quote_issued" && item.details.quote_document_id === externalQuoteId);
  const documentUrl = (id: string) => workspaceApiPath(`/deals/${dealId}/documents/${encodeURIComponent(id)}/file`);
  const buyerMilestone = order && <div className={styles.orderMilestone}>
    {order.accepted_on && <p>买方接受日期 · {order.accepted_on}</p>}
    <p>登记时间 · {buyerRecordedTime.format(new Date(order.at))}（北京时间）</p>
    {confirmationUrl && <a href={confirmationUrl} target="_blank" rel="noreferrer">打开采购确认</a>}
  </div>;
  const historyAttachments = (position?: number) => {
    const quotes = historicalQuotes.get(position);
    const external = externalQuoteId && !externalQuoteEvent && buyerEvent?.position === position;
    const acceptance = position === undefined && !buyerEvent && buyerMilestone;
    if (!dealId || !feed || (!quotes?.length && !external && !acceptance)) return null;
    return <article className={styles.message}>
      <MessageAuthor assistant slot={feed.mascot_slot} deal />
      <div className={styles.reply}>
        {quotes?.map(quote => <QuoteInHistory key={quote.reference} dealId={dealId} quote={quote} />)}
        {external && <a href={documentUrl(externalQuoteId)} target="_blank" rel="noreferrer">查看已批准报价</a>}
        {acceptance && <><p>已登记买方接受。</p>{acceptance}</>}
      </div>
    </article>;
  };
  const stageReply = visibleItems?.findLast(item => item.role === "assistant" && !item.pending);
  const [workflowFooter, setWorkflowFooter] = useState<HTMLSpanElement | null>(null);
  const inlineWorkflow = Boolean(dealId && threadId && !reportDelay && source === "backend");
  const previewEvent = visibleItems?.findLast(item => item.details?.quote_preview === true);
  const previewRevision = previewEvent?.details?.revision;
  const previewLanguage = previewEvent?.details?.quote_language;
  const chatPreview = typeof previewRevision === "number" && typeof previewLanguage === "string"
    ? { revision: previewRevision, language: previewLanguage } : undefined;
  const proofEvent = visibleItems?.findLast(item => typeof item.details?.buyer_proof_document_id === "string");
  const proof = proofEvent?.details;
  const proofId = typeof proof?.buyer_proof_document_id === "string" ? proof.buyer_proof_document_id : undefined;
  const acceptedOn = typeof proof?.buyer_proof_accepted_on === "string" ? proof.buyer_proof_accepted_on : null;
  const incomingProof = proofId ? { id: proofId, acceptedOn } : undefined;
  const quoteVerification = visibleItems?.find(item => item.details?.workflow_action === "delivery.quotation_checks_verified");
  const verificationCompleted = Boolean(delivery?.record.quotation_verified || delivery?.record.quote);
  const latestInstruction = visibleItems?.findLast(item => item.role === "assistant" && instructionStage(item.details));
  const instructionPosition = latestInstruction?.position ?? 0;
  const instructionTarget = instructionStage(latestInstruction?.details);
  const feedLoaded = Boolean(feed);
  const reachedInstruction = instructionTarget === "quote" ? verificationCompleted
    : instructionTarget === "buyer" ? delivery?.phase === "awaiting_buyer" || Boolean(order)
    : instructionTarget === "delivery" ? Boolean(order) : false;

  useEffect(() => { onBuyerProof?.(proofId ? { id: proofId, acceptedOn } : undefined); }, [proofId, acceptedOn, onBuyerProof]);
  useEffect(() => {
    if (!feedLoaded || !pinnedDetails) return;
    if (seenInstruction.current === null) seenInstruction.current = instructionPosition;
    else if (instructionTarget && reachedInstruction && instructionPosition > seenInstruction.current) {
      seenInstruction.current = instructionPosition;
      onOpenInstruction?.(instructionTarget, true);
    }
  }, [feedLoaded, pinnedDetails, instructionTarget, reachedInstruction, instructionPosition, onOpenInstruction]);
  useEffect(() => {
    if (pinnedDetails && verificationReady) onOpenInstruction?.("verification", true);
  }, [pinnedDetails, verificationReady, onOpenInstruction]);
  const verifyInstruction = onOpenInstruction && <div className={styles.workflowCard} data-guided-latest={verificationReady || undefined}>
    <article className={styles.guidedReply}>
      <MessageAuthor assistant slot={feed?.mascot_slot} deal />
      <WorkflowInstruction complete={verificationCompleted} onOpen={() => onOpenInstruction("verification")}>
        <strong>核验已完成，请确认</strong>请核对右侧的核验结论，确认后即可准备报价。
      </WorkflowInstruction>
    </article>
  </div>;
  const showWorkflowReply = useCallback(() => {
    requestAnimationFrame(() => {
      const transcript = history.current;
      const reply = transcript?.querySelectorAll('[data-guided-latest="true"]');
      const latest = reply?.item(reply.length - 1);
      if (transcript && latest) {
        transcript.scrollTop += latest.getBoundingClientRect().top - transcript.getBoundingClientRect().top;
      }
    });
  }, []);
  const showVerification = useCallback(() => {
    requestAnimationFrame(() => {
      const transcript = history.current;
      if (!transcript) return;
      const checklists = transcript.querySelectorAll("[data-verification-checklist]");
      const intro = transcript.querySelector("[data-verification-intro]");
      const target = checklists.length > 1 ? checklists.item(checklists.length - 1) : intro ?? checklists.item(0);
      if (target) transcript.scrollTop += target.getBoundingClientRect().top - transcript.getBoundingClientRect().top;
    });
  }, []);
  const refreshWorkflowFeed = useCallback(() => {
    if (threadId) void productApi.getConversation(threadId).then(result => {
      setFeed(current => {
        if (!current || current.id !== result.id || !result.items.length ||
          (current.items.at(-1)?.position ?? 0) > (result.items.at(-1)?.position ?? 0)) return current;
        const older = current.items.filter(item => item.position < result.items[0].position);
        return { ...result, items: [...older, ...result.items], next_cursor: older.length ? current.next_cursor : result.next_cursor };
      });
    }).catch(() => undefined);
  }, [threadId]);
  const deliveryRevision = delivery?.phase === "ongoing" || delivery?.phase === "completed" ? delivery.revision : undefined;
  const workflowRevision = pinnedDetails ? delivery?.revision : deliveryRevision;
  useEffect(() => {
    if (!workflowPending && workflowRevision !== undefined) refreshWorkflowFeed();
  }, [workflowPending, workflowRevision, refreshWorkflowFeed]);
  const workflowChanged = () => {
    refreshWorkflowFeed();
    onMutation?.();
  };
  const stageActions = dealId && threadId && !reportDelay && !inlineWorkflow ? <ChatDeliveryActions dealId={dealId} state={deliveryState} onOpenWorkflow={onViewDeal ? () => onViewDeal("delivery") : undefined}
    onChange={async () => {
      setFeed(await productApi.getConversation(threadId));
      onMutation?.();
    }} /> : null;
  const replying = busy || Boolean(feed?.items.some(item =>
    item.pending && item.details?.action !== "recovery_research"));
  const quickQuestionsAvailable = Boolean(!reportDelay && (dealId ? threadId : guest));
  const showQuickQuestions = quickQuestionsOpen && quickQuestionsAvailable
    && !draft && !replying && !recording && !hasAttachments;
  const quickQuestionGroups = dealId
    ? [{ title: "当前商机", questions: dealQuestions }, { title: stageQuestions[promptStage].title, questions: contextualQuestions }]
    : [{ title: "快捷提问", questions: [NEW_DEAL_PROMPT, "帮我核对出口合规要求。", "今天有哪些待办？"] }];
  const fresh = !dealId && !savedId;
  const tradeReviewForm = dealId && delivery && threadId && !reportDelay && registrationDocument && tradeReview && canReviewTrade && (
    <TradeEvidenceForm key={tradeReview.document_id} item={tradeReview} dealId={dealId}
      revision={delivery.revision} canUpload={false} canReview inline
      onEvidence={id => window.open(workspaceApiPath(`/deals/${dealId}/documents/${id}/file`), "_blank", "noopener,noreferrer")}
      onChange={updated => {
        setDelivery(updated);
        setTask("");
        onMutation?.();
        void productApi.getConversation(threadId).then(setFeed).catch(reason => setError(actionText(reason)));
      }} />
  );

  async function approveTask(decision: "accept" | "reject" = "accept", reason?: string) {
    if (!dealId || !delivery || !threadId || replying) return;
    const tradeDocument = tradeReview?.document_id;
    const approval = screeningCheck
      ? () => productApi.approveScreening(dealId, { base_revision: delivery.revision, check: screeningCheck })
      : newsReview ? () => productApi.acceptDeliveryRisk(dealId, {
        base_revision: delivery.revision, finding_id: newsReview, reason: "在商机对话中批准继续。",
      }) : tradeReview && tradeDocument && canReviewTrade
        ? () => productApi.decideTradeEvidence(dealId, tradeReview.key, {
          base_revision: delivery.revision, document_id: tradeDocument, decision, reason,
        }) : null;
    if (!approval) return;
    setBusy(true);
    setError("");
    try {
      const updated = await approval();
      setDelivery(updated);
      setTask("");
      request.current = null;
      onMutation?.();
      setFeed(await productApi.getConversation(threadId));
    } catch (reason) {
      setError(actionText(reason));
      retryDelivery();
    } finally {
      setBusy(false);
    }
  }

  const taskToResolve = taskReveal?.label ?? task;
  useEffect(() => {
    if (!dealId || !taskToResolve || requestedFinding && !task.startsWith("买方要求待审核：")) return;
    let current = true;
    void productApi.getDeal(dealId).then(result => {
      if (current) setRequirementDetail(result);
    }).catch(() => undefined);
    return () => { current = false; };
  }, [dealId, task, taskToResolve, requestedFinding, delivery?.revision]);

  const newsVerified = newsTasks.has(task) && delivery?.packet?.items.some(item =>
    item.label === task && item.checklist_status === "verified");
  useEffect(() => {
    if (!newsVerified) return;
    request.current = null;
    const clearTask = window.setTimeout(() => setTask(selected => selected === task ? "" : selected), 0);
    return () => window.clearTimeout(clearTask);
  }, [newsVerified, task]);

  async function reviewComplianceDiscovery(evidenceId: string, decision: "accept" | "dismiss", reason?: string) {
    if (!dealId || !threadId || !delivery || replying) return;
    setBusy(true);
    setError("");
    try {
      const updated = await productApi.decideComplianceDiscovery(dealId, {
        base_revision: delivery.revision, evidence_id: evidenceId, decision, reason,
      });
      setDelivery(updated);
      setFeed(await productApi.getConversation(threadId));
      onMutation?.();
    } catch (reason) {
      setError(actionText(reason));
      retryDelivery();
    } finally {
      setBusy(false);
    }
  }

  async function reviewFollowup(documentId: string, reviewedTask: string, decision: "accept" | "reject") {
    if (!dealId || !delivery || !threadId || replying) return;
    setBusy(true);
    setError("");
    try {
      await productApi.reviewDealDocument(dealId, documentId, delivery.revision, decision);
      const [updated, conversation] = await Promise.all([
        productApi.getDelivery(dealId), productApi.getConversation(threadId),
      ]);
      setDelivery(updated);
      setFeed(conversation);
      if (decision === "accept") setTask(current => current === reviewedTask ? "" : current);
      onMutation?.();
    } catch (reason) {
      setError(actionText(reason));
      retryDelivery();
    } finally {
      setBusy(false);
    }
  }

  function followupReviewControls(documentId: string, label: string) {
    return <>
      <a className={styles.findingLink} href={documentUrl(documentId)}
        target="_blank" rel="noreferrer">查看书面回复 PDF</a>
      {session && session.role !== "viewer" && <div className={styles.taskDecision}>
        <button type="button" disabled={replying} onClick={() => void reviewFollowup(documentId, label, "accept")}>复核通过</button>
        <button type="button" disabled={replying} onClick={() => void reviewFollowup(documentId, label, "reject")}>复核未通过</button>
      </div>}
    </>;
  }

  async function reviewRequirement(requirement: Requirement, review: Omit<RequirementReview, "base_revision">) {
    if (!dealId || !threadId || !delivery || replying) return false;
    setBusy(true);
    setError("");
    try {
      const updated = await productApi.reviewRequirement(dealId, requirement.id, {
        ...review, base_revision: delivery.revision,
      });
      setRequirementDetail(updated);
      setTask("");
      onMutation?.();
      retryDelivery();
      setFeed(await productApi.getConversation(threadId));
      return true;
    } catch (reason) {
      setError(actionText(reason));
      retryDelivery();
      return false;
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let current = true;
    if (dealId || savedId) {
      void (guest ? productApi.getConversation(savedId ?? dealId!) : savedId ? productApi.reopenChat(savedId) : productApi.openConversation(dealId))
        .then(result => { if (current) { setFeed(result); setError(""); } })
        .catch(reason => {
          if (!current) return;
          if (memoryScope && routeHref === activeAgentChat.get(memoryScope) && reason instanceof ApiError
            && (reason.status === 403 || reason.status === 404)) onRestart?.();
          else setError(actionText(reason));
        });
    }
    if (dealId) void productApi.getDeal(dealId).then(result => {
      if (!current) return;
      const buyer = result.parties.find(party => party.role === "buyer") ??
        result.parties.find(party => party.role !== "manufacturer");
      const company = (buyer?.company_name ?? result.opportunity?.buyer_label)?.trim();
      const segments = result.title.split(/\s+[·•]\s+/);
      if (company && segments.length > 1 && segments.at(-1)?.toLocaleLowerCase() === company.toLocaleLowerCase()) {
        segments.pop();
      }
      const title = segments.join(" · ");
      setDealIdentity({
        title,
        market: result.opportunity?.market,
        company: company && !title.toLocaleLowerCase().includes(company.toLocaleLowerCase()) ? company : undefined,
      });
    }).catch(() => undefined);
    return () => {
      current = false;
      if (speech.current) {
        speech.current.onresult = null;
        speech.current.onend = null;
        speech.current.onerror = null;
        speech.current.abort();
      }
    };
  }, [dealId, savedId, openingAttempt, memoryScope, routeHref, onRestart, guest]);

  useEffect(() => {
    if (!threadId || busy) return;
    let current = true;
    let checking = false;
    const refresh = () => {
      if (document.visibilityState !== "visible" || checking) return;
      checking = true;
      void productApi.pollConversation(threadId, dealId).then(({ feed: result, revision }) => {
        if (!current) return;
        if (dealId && revision !== undefined && !result?.items.some(item => item.pending && item.details?.evidence_batch)) {
          setObservedDeal(previous =>
          previous?.id === dealId && previous.revision >= revision
            ? previous : { id: dealId, revision });
        }
        if (!result) return;
        setFeed(value => {
          if (!value || value.id !== result.id) return value;
          const first = result.items[0]?.position;
          if (first === undefined) return value;
          const older = value.items.filter(item => item.position < first);
          return { ...result, items: [...older, ...result.items], next_cursor: older.length ? value.next_cursor : result.next_cursor };
        });
      }).catch(() => undefined).finally(() => { checking = false; });
    };
    const timer = window.setInterval(refresh, replying ? 1_000 : 5_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      current = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [dealId, threadId, busy, replying]);

  useEffect(() => {
    if (inlineWorkflow && task) showWorkflowReply();
  }, [inlineWorkflow, task, showWorkflowReply]);

  useEffect(() => {
    if (workflowPending && history.current) history.current.scrollTop = history.current.scrollHeight;
  }, [workflowPending]);

  useEffect(() => {
    const position = feed?.items.at(-1)?.position ?? 0;
    if (latest.current > 0 && position > latest.current) {
      history.current?.querySelectorAll<HTMLElement>("[data-message-position]").forEach(message => {
        if (Number(message.dataset.messagePosition) > latest.current) message.dataset.messageNew = "";
      });
    }
    if (position > 0 && latest.current === 0 && resume && history.current) history.current.scrollTop = resume.scroll;
    else if (position > latest.current || (replying && !wasReplying.current)) {
      const details = feed?.items.at(-1)?.details;
      if (!pinnedDetails && inlineWorkflow && (details?.workflow_step || details?.quote_preview || details?.buyer_proof_document_id)) showWorkflowReply();
      else if (history.current) history.current.scrollTop = history.current.scrollHeight;
    }
    latest.current = position;
    wasReplying.current = replying;
  }, [feed, replying, resume, inlineWorkflow, pinnedDetails, showWorkflowReply]);

  async function send(prompt?: string, quickQuestion = false) {
    if (guest || (!threadId && !fresh) || busy || recording || (!prompt && !sendable)) return;
    if (reportDelay && hasAttachments) {
      setError("请移除附件，再用文字说明验收员无法到场的情况。");
      return;
    }
    const text = prompt ?? draft;
    const generalComplianceUpload = /(?:上传|添加|录入|存入).{0,12}合规|合规.{0,12}(?:上传|添加|入库)|\b(?:upload|add|save)\b.{0,50}\bcompliance\b/i.test(text)
      && !/(?:商机|关联|绑定|\b(?:deal|link|associate)\b)/i.test(text);
    if (!dealId && onCompliance && generalComplianceUpload) {
      onCompliance(attachments[0]?.file);
      setDraft("");
      setAttachments([]);
      request.current = null;
      return;
    }
    setBusy(true);
    setError("");
    const linkedTask = taskReveal?.forUpload ? taskReveal.label : undefined;
    const pendingTasks = delivery?.phase === "ongoing" ? delivery.exceptions : delivery?.blockers;
    const linkedUploadTask = attachments.length === 1 && linkedTask && pendingTasks?.includes(linkedTask) ? linkedTask : "";
    const submittedTask = reportDelay || prompt || attachments.length > 1 ? "" : task || linkedUploadTask;
    if (!quickQuestion) setTask("");
    let uploadName: string | undefined;
    try {
      let target = threadId;
      if (!target) {
        const created = await productApi.restartHomeConversation();
        setFeed(created);
        target = created.id;
      }
      const verifyingDeal = delivery
        ? delivery.phase === "review" && !delivery.record.quotation_verified && !delivery.record.quote
        : promptStage === "verification";
      if (dealId && verifyingDeal && attachments.length > 1) {
        const signature = JSON.stringify([text, ...attachments.map(attachment => attachment.id)]);
        const batch = batchRequest.current?.signature === signature
          ? batchRequest.current : { id: crypto.randomUUID(), signature };
        batchRequest.current = batch;
        const files = attachments.map(attachment => attachment.file);
        let offset = 0;
        while (offset < files.length) {
          const part: File[] = [];
          let bytes = 0;
          while (offset + part.length < files.length) {
            const file = files[offset + part.length];
            if (bytes + file.size > EVIDENCE_BATCH_BYTES) break;
            part.push(file);
            bytes += file.size;
          }
          const result = await productApi.sendEvidenceBatch(target, batch.id, text, files.length, offset, part);
          offset += part.length;
          if (offset === files.length) {
            for (const item of result.items) {
              if (item.pending && item.role === "user" && typeof item.details?.filename === "string") {
                submittedUploads.current.add(item.position);
              }
            }
            setFeed(result);
          }
        }
        batchRequest.current = null;
        setDraft("");
        setAttachments([]);
      } else if (hasAttachments) {
        for (const [index, attachment] of attachments.entries()) {
          uploadName = attachment.file.name;
          const result = await productApi.sendConversationMessage(
            target, attachment.id, index === 0 ? text : "", attachment.file,
            "message", submittedTask || undefined, releaseNumber,
          );
          const submitted = result.items.findLast(item => item.role === "user" && item.details?.filename === attachment.file.name);
          if (dealId && submitted) submittedUploads.current.add(submitted.position);
          setFeed(result);
          setAttachments(current => current.filter(item => item.id !== attachment.id));
          if (index === 0) setDraft("");
        }
      } else {
        const id = quickQuestion ? crypto.randomUUID() : request.current ?? crypto.randomUUID();
        if (!quickQuestion) request.current = id;
        setFeed(await productApi.sendConversationMessage(
          target, id, text, null, quickQuestion ? "quick_question" : reportDelay ? "report_delay" : "message",
          submittedTask || undefined, reportDelay ? undefined : releaseNumber,
        ));
        if (!quickQuestion) setDraft("");
      }
      if (!quickQuestion) {
        if (taskReveal?.forUpload) setTaskReveal(current => current === taskReveal ? undefined : current);
        onEndInspectionReport?.();
        request.current = null;
      }
    } catch (reason) {
      if (submittedTask && task) setTask(submittedTask);
      const message = hasAttachments && reason instanceof ApiError && (reason.status === 0 || reason.status >= 500)
        ? "暂未收到上传确认。请重试，已收到的文件不会重复提交。"
        : actionText(reason);
      setError(uploadName && attachments.length > 1 ? `「${uploadName}」上传中断。${message}` : message);
    } finally {
      setBusy(false);
    }
  }

  async function confirm(position: number, action: "lead" | "workspace") {
    if (!threadId || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await (action === "lead" ? productApi.confirmChatLead(threadId, position)
        : productApi.confirmChatAction(threadId, position));
      setFeed(current => current?.id === result.id ? result : current);
      onMutation?.();
    } catch (reason) {
      setError(actionText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function choose(position: number, choice: ReplyChoice) {
    if (guest || !threadId || replying || recording || reportDelay || visibleItems?.at(-1)?.position !== position) return;
    if (choice.kind === "delivery" && !dealId) return;
    setBusy(true);
    setError("");
    const { value } = choice;
    const previous = choiceRequest.current;
    const id = previous?.position === position && previous.value === value ? previous.id : crypto.randomUUID();
    choiceRequest.current = { position, value, id };
    try {
      if (choice.kind === "delivery" && dealId) {
        await productApi.decideRecovery(dealId, choice.body);
        setResolvedChoice(position);
        onMutation?.();
        setFeed(await productApi.getConversation(threadId));
      } else {
        const result = await productApi.sendConversationMessage(threadId, id, value, null);
        setFeed(current => current?.id === result.id ? result : current);
      }
      choiceRequest.current = null;
    } catch (reason) {
      if (choice.kind === "delivery" && reason instanceof ApiError && reason.status === 409) {
        setResolvedChoice(position);
        onMutation?.();
        void productApi.getConversation(threadId).then(setFeed).catch(() => undefined);
      }
      setError(actionText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function earlier() {
    if (!feed?.next_cursor) return;
    try {
      const page = await productApi.getConversation(feed.id, feed.next_cursor);
      setFeed(value => value?.id === page.id ? {
        ...value, items: [...page.items, ...value.items], next_cursor: page.next_cursor,
      } : value);
    } catch (reason) { setError(actionText(reason)); }
  }

  function restart() {
    if (busy) return;
    if (memoryScope) activeAgentChat.delete(memoryScope);
    if (memoryKey) agentChatPositions.delete(memoryKey);
    setFeed(null);
    setDraft("");
    setAttachments([]);
    setTaskReveal(undefined);
    request.current = null;
    choiceRequest.current = null;
    setResolvedChoice(null);
    setError("");
    onRestart?.();
  }

  function dictate() {
    if (recording) {
      speech.current?.stop();
      return;
    }
    const voice = window as SpeechWindow;
    const Recognition = voice.SpeechRecognition ?? voice.webkitSpeechRecognition;
    if (!Recognition) {
      setError("此浏览器不支持语音输入，可以继续打字。");
      return;
    }
    const engine = new Recognition();
    speech.current = engine;
    engine.lang = "zh-CN";
    engine.onresult = event => {
      const words = Array.from(event.results).map(result => result[0]?.transcript ?? "").join("").trim();
      if (words) setDraft(words);
    };
    engine.onerror = () => {
      setError("暂时无法使用麦克风，可以继续打字。");
      setRecording(false);
    };
    engine.onend = () => setRecording(false);
    setError("");
    try {
      engine.start();
      setRecording(true);
    } catch { setError("暂时无法使用麦克风，可以继续打字。"); }
  }

  const complianceDecision = session?.role === "owner" || session?.role === "editor"
    ? (id: string, decision: "accept" | "dismiss", reason?: string) => void reviewComplianceDiscovery(id, decision, reason)
    : undefined;
  const verificationChecklists = dealId ? visibleItems?.filter(item =>
    item.role === "assistant" && typeof item.details?.checklist_revision === "number") : undefined;
  const discoveryChecklist = verificationChecklists?.at(-1);
  const verificationIntro = inlineWorkflow && !(pinnedDetails && (verificationReady || verificationCompleted)) && <div className={styles.workflowCard} data-verification-intro>
    <DealChatMascotSlot.Provider value={feed?.mascot_slot}>
      <GuidedDealReply title="核验与证据" latest={false}
        guidance="请核对下面的待处理事项。核验完成后，我会带你准备报价。" />
    </DealChatMascotSlot.Provider>
  </div>;
  const discoveryRevision = discoveryChecklist?.details?.checklist_revision;
  const candidates = delivery && (typeof discoveryRevision !== "number" || delivery.revision >= discoveryRevision)
    ? delivery.packet?.compliance_discoveries
    : discoveryChecklist?.details?.compliance_discoveries;
  const pendingDiscoveries = dealId && Boolean(Array.isArray(candidates) && candidates.length) &&
    <PendingDiscoveries candidates={candidates}
      disabled={replying || busy || !delivery || (revision !== undefined && delivery.revision < revision)}
      onDecision={complianceDecision} />;
  const home = Boolean(welcome);
  const chatTitle = renamed && renamed.id === threadId ? renamed.title : feed?.title || "新对话";
  const empty = !dealId && !replying && (fresh || feed !== null) && !feed?.items.length;
  const taskFinding = findingTarget(task);
  const guidanceInPane = Boolean(pinnedDetails && taskFinding && onViewDeal);
  const selectedTaskPanel = task && threadId && !reportDelay && <SelectedTask key={`${task}:${shipmentDocument ?? followupDocument ?? ""}`} threadId={threadId} task={task}
        guidanceId={taskGuidanceId} disabled={replying} inline={inlineWorkflow} showGuidance={!guidanceInPane}
        onViewFinding={guidanceInPane ? () => setTaskReveal({ label: task }) : openFinding(task)}
        onApprove={(screeningCheck || newsReview) && session?.role === "owner" ? () => void approveTask() : undefined}
        onRemove={() => { request.current = null; setTask(""); }}>
        {dealId && delivery && requirementDetail && requirementReview && session && session.role !== "viewer" &&
          <ChatRequirementReview key={`${dealId}:${requirementReview.id}:${requirementReview.clause_evidence_id}`}
            dealId={dealId} documents={requirementDetail.documents} requirement={requirementReview}
            busy={replying} onReview={reviewRequirement} />}
        {dealId && registrationDocument && <ChatBuyerRegistration
          key={`${dealId}:${registrationDocument}`} dealId={dealId} documentId={registrationDocument}
          busy={replying} onApprove={canReviewTrade ? () => void approveTask() : undefined}
          onReject={canReviewTrade ? reason => void approveTask("reject", reason) : undefined} fallback={tradeReviewForm} />}
        {dealId && followupDocument && followupReviewControls(followupDocument, task)}
        {dealId && shipmentDocument && (tradeKey === "market_export" || tradeKey === "market_import") &&
          <ShipmentTradeReview key={shipmentDocument} dealId={dealId}
            check={tradeKey} documentId={shipmentDocument} filename={tradeReview?.filename}
            busy={replying || hasAttachments || Boolean(revision && delivery && delivery.revision < revision)}
            onApprove={canReviewTrade ? () => void approveTask() : undefined}
            onReject={canReviewTrade ? reason => void approveTask("reject", reason) : undefined} />}
      </SelectedTask>;

  return <div className={home ? styles.homeConversation : styles.conversation} data-empty={empty}>
    {!empty && newChatControl && createPortal(
      <button className={styles.newChat} type="button" aria-label="开启新对话" onClick={restart} disabled={guest || busy || recording}>
        <Icon name="plus" size={16} /><span>开启新对话</span>
      </button>,
      newChatControl,
    )}
    {dealId && dealHeadingTarget && createPortal(<>
      {dealIdentity?.market && <span className={styles.chatMarket}>
        <span aria-hidden="true">{regionFlag(dealIdentity.market)}</span>{regionLabel(dealIdentity.market)}
      </span>}
      <strong className={styles.dealScopeTitle}>{dealIdentity?.title || "当前商机"}
        {dealIdentity?.company && <> · {dealIdentity.company}</>}
      </strong>
    </>, dealHeadingTarget)}
    {!pinnedDetails && (!dealId || !dealHeadingTarget) && (!empty || dealId) && <div className={styles.scope}>
      <span className={styles.scopeName}>
        {dealId ? <strong className={styles.dealScopeTitle}>{dealIdentity?.title || "当前商机"}
          {dealIdentity?.company && <> · {dealIdentity.company}</>}
        </strong> : <><Icon name="quote" size={16} />{chatTitle}</>}
        {!dealId && threadId && feed?.items.length && onRename ? <button type="button" className={styles.renameTitle}
          aria-label="编辑对话名称" onClick={() => onRename({ id: threadId, title: chatTitle })}><Icon name="pencil" size={15} /></button> : null}
      </span>
    </div>}
    {home && empty && welcome}
    {order && !pinnedDetails && <div className={styles.orderAcceptance}>
      <span>{order.accepted_on ? `买方接受 · ${order.accepted_on}`
        : `已登记买方接受 · ${buyerRecordedTime.format(new Date(order.at))}（北京时间）`}</span>
      {confirmationUrl && <a href={confirmationUrl} target="_blank" rel="noreferrer">查看采购确认</a>}
      {order.quotation_document_id && dealId && <a href={workspaceApiPath(`/deals/${dealId}/documents/${order.quotation_document_id}/file`)}
        target="_blank" rel="noreferrer">查看已接受的报价</a>}
    </div>}
    {dealId && !home && <DealChatActions dealId={dealId} onMutation={onMutation} />}
    <div ref={history} className={styles.history} aria-label="聊天记录" data-home-empty={home && empty}
      onScroll={event => {
        if (memoryKey) agentChatPositions.set(memoryKey, { draft, task, scroll: event.currentTarget.scrollTop });
      }}>
      {feed?.next_cursor && <button type="button" onClick={() => void earlier()}>查看较早消息</button>}
      {feed && visibleItems?.map(item => {
        const target = item.details?.deal_id;
        const linkedDeal = !dealId && typeof target === "string" && /^[0-9a-f-]{36}$/i.test(target) ? target : null;
        const assistant = item.role === "assistant";
        const filename = typeof item.details?.filename === "string" ? item.details.filename : null;
        const attachmentUrl = !assistant && item.channel === "web" &&
          workspaceApiPath(`/chat/conversations/${feed.id}/attachments/${item.position}/file`);
        const attachmentPosition = item.details?.attachment_position;
        const confirmEnquiry = !dealId && threadId && item.details?.intake_confirmation === true
          && typeof attachmentPosition === "number";
        const confirmLead = !dealId && threadId && assistant && Boolean(item.details?.manual_lead);
        const confirmWorkspace = threadId && assistant && item.details?.workspace_action === true;
        const reviewTask = dealId && assistant ? suggestedReviewTask(item) : "";
        const batchReviewTasks = dealId && assistant && Array.isArray(item.details?.batch_review_tasks)
          ? item.details.batch_review_tasks.filter((label): label is string => typeof label === "string") : [];
        const reviewTradeKey = tradeTaskKeys[reviewTask as keyof typeof tradeTaskKeys];
        const inlineDocument = item.details?.discovery_followup_task === reviewTask && reviewTask
          ? delivery?.packet?.items.find(check => check.label === reviewTask)?.followup_document_id
          : null;
        const replySources = item.details?.sources;
        const showFollowup = inlineDocument && Array.isArray(replySources) && replySources.some(source =>
          source && typeof source === "object" && "url" in source && source.url === documentUrl(inlineDocument));
        const showTradeReview = reviewTradeKey &&
          delivery?.trade_reviews?.some(review => review.key === reviewTradeKey && review.document_id);
        const issuedQuote = quoteEvents.get(item.position);
        const externalIssue = item.details?.delivery_event === "quote_issued" && typeof item.details.quote_document_id === "string"
          ? item.details.quote_document_id : null;
        const attachedProof = typeof item.details?.buyer_proof_document_id === "string" ? item.details.buyer_proof_document_id : null;
        const preparationMode = (item.details?.delivery_preparation as { mode?: string } | undefined)?.mode;
        const quickTarget = item.details?.quick_section === "inspection" || preparationMode === "inspection" ? "inspection"
          : item.details?.quick_section === "delivery" || preparationMode === "dispatch" ? "delivery" : undefined;
        const instruction = assistant && onOpenInstruction ? instructionStage(item.details) : undefined;
        const quoteReference = item.details?.quote_preview === true ? item.details?.quote_reference : null;
        const completeInstruction = instruction === "quote" ? quoteReference
          ? issuedQuotes.some(quote => quote.reference === quoteReference) : Boolean(delivery?.record.quote || order)
          : instruction === "buyer" ? Boolean(order) : instruction === "delivery" ? Boolean(delivery?.record.inputs ||
            delivery?.record.releases?.some(batch => batch.inputs)) : false;
        return <Fragment key={item.position}>
        {pinnedDetails && quoteVerification === item && verifyInstruction}
        {historyAttachments(item.position)}
        {verificationChecklists?.[0] === item && verificationIntro}
        <article className={`${styles.message} ${item.role === "user" ? styles.outgoing : ""}`}
          data-message-position={item.position}
          data-verification-checklist={assistant && typeof item.details?.checklist_revision === "number" || undefined}>
          <MessageAuthor assistant={assistant} slot={feed.mascot_slot} deal={Boolean(dealId)} />
          <div className={item.role === "user" ? styles.mine : instruction ? styles.instructionReply : styles.reply}
            data-enquiry-created={assistant && item.details?.enquiry_created === true ? true : undefined}>
            {filename && (attachmentUrl
              ? <a className={styles.messageFile} href={attachmentUrl} target="_blank" rel="noopener noreferrer">{filename}</a>
              : <strong className={styles.messageFile}>{filename}</strong>)}
            {!assistant && typeof item.details?.task === "string" &&
              <small className={styles.taskMention}>待处理 · {item.details.task}</small>}
            {instruction && onOpenInstruction ? <WorkflowInstruction complete={completeInstruction} onOpen={() => onOpenInstruction(instruction)}>
              {item.content}
            </WorkflowInstruction> : assistant ? <ReplyBody content={item.content} details={item.details} openFinding={openFinding} dealChat={Boolean(dealId)}
              discoveries={item.position === discoveryChecklist?.position ? pendingDiscoveries : undefined}
              onTask={dealId && !replying && !reportDelay ? selected => {
                if (newsTasks.has(selected) && delivery?.packet?.items.some(check =>
                  check.label === selected && check.checklist_status === "verified")) {
                  openFinding(selected)?.();
                  return;
                }
                request.current = null;
                if (onViewDeal && (pinnedDetails || guest)) {
                  setTask("");
                  setTaskReveal({ label: selected, forUpload: true });
                } else {
                  setTask(selected);
                  messageInput.current?.focus({ preventScroll: true });
                }
              } : undefined} /> : item.content && <p>{item.content}</p>}
            {assistant && onViewDeal && quickTarget && <button type="button" className={styles.findingLink}
              onClick={() => onViewDeal(quickTarget)}>{quickTarget === "inspection" ? "打开验收清单" : "查看交付安排"}</button>}
            {!instruction && dealId && issuedQuote && <QuoteInHistory dealId={dealId} quote={issuedQuote} />}
            {!instruction && dealId && externalIssue && <div className={styles.orderMilestone}>
              <a href={documentUrl(externalIssue)} target="_blank" rel="noreferrer">查看已批准报价</a>
            </div>}
            {!pinnedDetails && buyerEvent === item && buyerMilestone}
            {dealId && attachedProof && <div className={styles.orderMilestone}>
              <a href={documentUrl(attachedProof)} target="_blank" rel="noreferrer">查看买方签署文件</a>
            </div>}
            {!instruction && <ReplySourceDisclosure details={item.details} linkedDeal={linkedDeal}
              candidates={item.position === discoveryChecklist?.position ? candidates : undefined} />}
            {stageReply === item && stageActions}
            {showFollowup && <div className={styles.replyActions}>
              {followupReviewControls(inlineDocument, reviewTask)}
            </div>}
            {showTradeReview && <div className={styles.replyActions}>
              <button type="button" disabled={replying || reportDelay} onClick={() => {
                request.current = null;
                setTask(reviewTask);
                if (pinnedDetails) setTaskReveal({ label: reviewTask });
              }}>复核资料 · {reviewTask}</button>
            </div>}
            {batchReviewTasks.map(label => {
              const followup = delivery?.packet?.items.find(check => check.label === label)?.followup_document_id;
              const trade = delivery?.trade_reviews?.find(review => review.key === tradeTaskKeys[label as keyof typeof tradeTaskKeys]);
              if (!followup && !trade?.document_id) return null;
              return <div key={label} className={styles.replyActions}>
                <button type="button" disabled={replying || reportDelay} onClick={() => {
                  request.current = null;
                  setTask(label);
                  if (pinnedDetails) setTaskReveal({ label });
                }}>复核资料 · {label}</button>
              </div>;
            })}
            {assistant && visibleItems?.at(-1)?.position === item.position && item.position !== resolvedChoice && !reportDelay &&
              !(inlineWorkflow && deliveryRevision !== undefined) &&
              <ReplyChoices details={item.details} disabled={guest || replying || recording} delivery={Boolean(dealId)}
                onChoose={choice => { void choose(item.position, choice); }} />}
            {typeof item.details?.assessment_file_id === "string" &&
              <ChatEnquiryReview fileId={item.details.assessment_file_id} onApproved={id => {
                onMutation?.();
                (onOpenDealChat ?? onOpenDeal)(id);
              }} />}
            {(confirmEnquiry || confirmLead || confirmWorkspace || linkedDeal) && <div className={styles.replyActions}>
              {confirmEnquiry && <button type="button" onClick={() => {
                void productApi.confirmChatEnquiry(threadId, attachmentPosition).then(setFeed)
                  .catch(reason => setError(actionText(reason)));
              }}>按询盘重新评估</button>}
              {confirmLead && <button type="button" disabled={busy}
                onClick={() => void confirm(item.position, "lead")}>确认创建商机</button>}
              {confirmWorkspace && <button type="button" disabled={busy}
                onClick={() => void confirm(item.position, "workspace")}>确认变更</button>}
              {linkedDeal && <button type="button" onClick={() => onOpenDeal(linkedDeal)}>打开商机</button>}
            </div>}
          </div>
        </article>
        </Fragment>;
      })}
      {historyAttachments()}
      {pinnedDetails && verificationReady && !quoteVerification && verifyInstruction}
      {!discoveryChecklist && delivery?.phase === "review" && !delivery.record.quotation_verified && verificationIntro}
      {!discoveryChecklist && pendingDiscoveries && <div className={styles.reply}>{pendingDiscoveries}</div>}
      {!stageReply && stageActions}
      <DealChatMascotSlot.Provider value={feed?.mascot_slot}>
        {inlineWorkflow && (workflowFooter || pinnedDetails) && dealId && <DealChatWorkflow dealId={dealId} state={deliveryState}
          footer={workflowFooter} initialStage={initialWorkflowStage} pinnedDetails={pinnedDetails} hasDeliveryInstruction={Boolean(buyerEvent)} releaseNumber={releaseNumber} onOpenDelivery={section => onViewDeal?.(section ?? "delivery")}
          preview={chatPreview} incomingProof={incomingProof} onChange={workflowChanged} onShowReply={showWorkflowReply}
          onShowVerification={showVerification} />}

        {inlineWorkflow && selectedTaskPanel && <div className={styles.workflowCard}>
          <GuidedDealReply title={task}>{selectedTaskPanel}</GuidedDealReply>
        </div>}
      </DealChatMascotSlot.Provider>
      {!fresh && !feed && !error && <p role="status">正在加载…</p>}
      {(replying || workflowPending) && <div className={styles.message} role="status" aria-label="知球正在回复">
        <MessageAuthor assistant slot={feed?.mascot_slot} deal={Boolean(dealId)} />
        <div className={`${styles.reply} ${styles.typing}`} aria-hidden="true"><i /><i /><i /></div>
      </div>}
    </div>
    {error && <div className={styles.error} role="alert">{error}{!fresh && !feed &&
      <button type="button" onClick={() => setOpeningAttempt(value => value + 1)}>重试</button>}</div>}
    {reportDelay && <div className={styles.scope}>
      <span>报告验收员无法到场</span>
      <button type="button" disabled={busy} onClick={() => {
        request.current = null;
        setError("");
        onEndInspectionReport?.();
        messageInput.current?.focus();
      }}>取消报告</button>
    </div>}
    <div className={styles.composer} role="group" aria-label="消息编辑器" onClick={event => {
      if (event.target !== event.currentTarget && event.target !== composerControls.current) return;
      messageInput.current?.focus({ preventScroll: true });
      setQuickQuestionsOpen(!draft);
    }}>
      {!inlineWorkflow && selectedTaskPanel}
      <form ref={composerControls} className={styles.messageForm} data-quick-questions={(guest || Boolean(dealId)) && !reportDelay || undefined}
        onSubmit={event => { event.preventDefault(); if (!guest) void send(); }}
        onBlur={event => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setQuickQuestionsOpen(false);
        }}
        onKeyDown={event => {
          if (event.key !== "Escape" || !showQuickQuestions) return;
          event.stopPropagation();
          messageInput.current?.focus({ preventScroll: true });
          setQuickQuestionsOpen(false);
        }}>
        {hasAttachments && <div className={styles.composerAttachments} aria-label="待发送附件">
          {attachments.map(({ file, id }) => <div className={styles.attachment} key={id}>{file.name}
            <button type="button" disabled={busy} onClick={() => {
              setAttachments(current => current.filter(item => item.id !== id));
              setError("");
            }} aria-label={`移除附件 ${file.name}`}>×</button>
          </div>)}
          {attachments.length > 1 && task && <small>多份 PDF 将分别核验。指定待处理事项时，请保留一份附件。</small>}
        </div>}
        <input hidden disabled={guest} ref={upload} type="file" accept=".pdf,application/pdf" multiple={Boolean(dealId)} onChange={event => {
          const selected = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (!selected.length) return;
          const valid = selected.filter(file => file.name.toLowerCase().endsWith(".pdf") && file.size <= 3 * 1024 * 1024);
          const additions = valid.slice(0, EVIDENCE_BATCH_FILES - attachments.length)
            .map(file => ({ file, id: crypto.randomUUID() }));
          request.current = null;
          if (additions.length) {
            if (dealId && attachments.length + additions.length > 1) setTask("");
            setAttachments(current => dealId ? [...current, ...additions] : additions.slice(0, 1));
          }
          setError(valid.length !== selected.length ? "有文件未添加。每份附件须为 3 MB 以内的 PDF。"
            : additions.length !== valid.length ? "每次最多发送 40 份 PDF。" : "");
        }} />
        <button type="button" className={styles.addAttachment} onClick={() => upload.current?.click()}
          disabled={guest || busy || reportDelay} aria-label="添加 PDF"><Icon name="plus" size={20} /></button>
        <textarea ref={messageInput} placeholder={guest ? "输入消息，登录后可发送" : reportDelay ? "说明哪位验收员无法按原定时间到场" : dealId ? "询问进展或说明要更新的内容" : "描述你想做的事，或粘贴买方消息…"} aria-label="输入消息" value={draft} maxLength={4000} rows={1} disabled={busy}
          aria-describedby={task && threadId && !reportDelay && !guidanceInPane ? taskGuidanceId : undefined}
          aria-controls={showQuickQuestions ? quickQuestionsId : undefined}
          onKeyUp={event => { if (event.key === "Tab" && !draft) setQuickQuestionsOpen(true); }}
          onFocus={guest ? () => setQuickQuestionsOpen(!draft) : undefined}
          onClick={() => setQuickQuestionsOpen(!draft)}
          onChange={event => { request.current = null; setQuickQuestionsOpen(false); setDraft(event.target.value); }}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault();
              if (!guest) void send();
            }
          }} />
        {showQuickQuestions && <div id={quickQuestionsId} className={styles.quickMenu} role="group" aria-label="快捷提问选项">
          {quickQuestionGroups.map(group =>
            <div key={group.title}>
              <p>{group.title}</p>
              {group.questions.map(question => <button type="button" key={question}
                disabled={replying || recording || hasAttachments}
                onClick={() => {
                  messageInput.current?.focus({ preventScroll: true });
                  setQuickQuestionsOpen(false);
                  if (guest) setDraft(question);
                  else void send(question, true);
                }}>{question}</button>)}
            </div>)}
        </div>}
        {recording || !sendable
          ? <button type="button" aria-label={recording ? "停止录音" : "麦克风"} onClick={dictate} disabled={guest || busy}>
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
              {recording ? <rect x="6" y="6" width="12" height="12" rx="2" /> : <><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10a7 7 0 0 0 14 0M12 17v5m-4 0h8" /></>}
            </svg>
          </button>
          : <button type="submit" aria-label="发送" disabled={guest || busy || (!threadId && !fresh)}>
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 20V4m-6.2 6.2L12 4l6.2 6.2" />
            </svg>
          </button>}
      </form>
    </div>
    {!guest && dealId && !reportDelay && (inlineWorkflow ? !pinnedDetails : shortcut) && <div className={styles.shortcuts} aria-label={inlineWorkflow ? "商机对话导航" : undefined}>
      {shortcut && <button type="button" disabled={replying || recording || hasAttachments ||
          Boolean(draft.trim() && ![CHECKLIST_PROMPT, EXECUTION_PROMPT].includes(draft))} onClick={() => {
          if (draft !== shortcut || task) request.current = null;
          setTask("");
          setDraft(shortcut);
          void send(shortcut);
        }}>{shortcut === EXECUTION_PROMPT ? "查看待执行" : "查看待处理"}</button>}
      {inlineWorkflow && !pinnedDetails && <span className={styles.workflowLinks} ref={setWorkflowFooter} />}
    </div>}
    {home && empty && !savedId && <div className={styles.shortcuts}>
      <button type="button" disabled={guest || replying || recording} onClick={() => {
        const details = draft.trim();
        const prompt = details.startsWith(NEW_DEAL_PROMPT) ? details
          : details ? `${NEW_DEAL_PROMPT}\n${details}` : NEW_DEAL_PROMPT;
        if (draft !== prompt) request.current = null;
        setDraft(prompt);
        void send(prompt);
        messageInput.current?.focus();
      }}>新建商机</button>
      <button type="button" disabled={guest || busy} onClick={() => onCompliance?.()}>上传合规资料</button>
    </div>}
  </div>;
}
