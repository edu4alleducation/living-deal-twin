"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { components } from "@/lib/generated/api";
import { Button, Icon } from "./ui";
import { ChatMascot } from "./chat-mascot";
import { TwinDog } from "./twin-dog";
import styles from "./twin-stage-delivery-preview.module.css";

type Feed = components["schemas"]["ConversationFeed"];
const example = "买方验收员无法按原定时间到场。请比较可行的方案，说明对发运和到货的影响。";

export function DeliveryAssistant({ dealId, onUpdate, recovery, canReview = false }: {
  dealId: string; onUpdate: () => void; recovery?: ReactNode; canReview?: boolean;
}) {
  const questionId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const threadLog = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const [opened, setOpened] = useState(false);
  const [showRecovery, setShowRecovery] = useState(false);
  const recoveryBack = useRef<HTMLButtonElement>(null);
  const recoveryAction = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState("");
  const [feed, setFeed] = useState<Feed>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const refresh = useRef(onUpdate);
  useEffect(() => { refresh.current = onUpdate; }, [onUpdate]);

  useEffect(() => {
    if (!opened) return;
    let active = true;
    productApi.openConversation(dealId).then(value => {
      if (active) setFeed(current => current ?? value);
    }).catch(() => {});
    return () => { active = false; };
  }, [dealId, opened]);

  const items = feed?.items ?? [];
  const turns = items.filter(item => item.details?.action === "delivery_help"
    || typeof item.details?.delivery_help_position === "number");
  const pending = turns.some(item => item.pending);
  const thread = feed?.id;
  useEffect(() => {
    if (!thread || !pending) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const updated = await productApi.getConversation(thread!);
        if (!active) return;
        setFeed(updated);
        if (!updated.items.some(item => item.pending && (item.details?.action === "delivery_help"
          || typeof item.details?.delivery_help_position === "number"))) {
          refresh.current();
          return;
        }
      } catch {
        if (!active) return;
      }
      timer = setTimeout(poll, 1800);
    }
    timer = setTimeout(poll, 900);
    return () => { active = false; clearTimeout(timer); };
  }, [pending, thread]);

  const lastPosition = turns.at(-1)?.position;
  const recommendation = turns.findLast(turn => turn.role === "assistant" && !turn.pending &&
    Array.isArray(turn.details?.sections) && turn.details.sections.some(section =>
      typeof section.label === "string" && /原时段视频验收|现场备选|建议改期/.test(section.label)));
  function switchView(next: boolean) {
    setShowRecovery(next);
    requestAnimationFrame(() => {
      (next ? recoveryBack.current : recoveryAction.current ?? input.current)?.focus({ preventScroll: true });
    });
  }
  const choose = canReview && <button type="button" ref={recoveryAction} className={styles.assistantChoose}
    onClick={() => switchView(true)}>查看并选择方案 <span aria-hidden="true">→</span></button>;
  useEffect(() => {
    const log = threadLog.current;
    if (dialog.current?.open && log && followLatest.current) log.scrollTop = log.scrollHeight;
  }, [lastPosition, pending]);

  function open() {
    const modal = dialog.current;
    if (!modal || modal.open) return;
    setOpened(true);
    modal.showModal();
    const log = threadLog.current;
    followLatest.current = true;
    if (log) log.scrollTop = log.scrollHeight;
    input.current?.focus({ preventScroll: true });
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const question = draft.trim();
    if (!question || sending || pending) return;
    setSending(true);
    setError("");
    try {
      const conversation = feed ?? await productApi.openConversation(dealId);
      const updated = await productApi.sendConversationMessage(
        conversation.id, crypto.randomUUID(), question, null, "delivery_help",
      );
      followLatest.current = true;
      setDraft("");
      setFeed(updated);
      refresh.current();
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "暂时无法发送，请重试。");
    } finally {
      setSending(false);
    }
  }

  return <div className={styles.assistCluster}>
    <TwinDog onOpenChat={open} />
    <button type="button" className={styles.chatBubble} aria-haspopup="dialog" onClick={open}>
      <Icon name="chat" size={14} />让知球协助
    </button>
    <dialog ref={dialog} className={`${styles.modal} ${styles.assistantDialog}`}
      aria-label={showRecovery ? "验收调整方案" : "知球交付协助"}
      onClose={event => { if (event.target === event.currentTarget) setShowRecovery(false); }}
      onCancel={event => {
        if (showRecovery) { event.preventDefault(); switchView(false); }
      }}>
      <div className={styles.assistantLayout}>
        <header className={styles.modalHeader}>
          <div className={styles.assistantTitle}>
            {showRecovery && <button type="button" ref={recoveryBack} className={styles.contextLink} onClick={() => switchView(false)}>
              <span aria-hidden="true">‹</span> 返回对话
            </button>}
            <h3>{showRecovery ? "验收调整方案" : "知球交付协助"}</h3>
          </div>
          <button type="button" className={styles.closeButton} aria-label="关闭交付协助"
            onClick={() => dialog.current?.close()}><Icon name="close" size={16} /></button>
        </header>
        <div hidden={showRecovery} ref={threadLog} className={styles.assistantLog} role="log" aria-label="交付协助对话"
          onScroll={event => {
            const log = event.currentTarget;
            followLatest.current = log.scrollHeight - log.clientHeight - log.scrollTop < 72;
          }}>
          {(!turns.length || (canReview && !recommendation)) && <article className={styles.assistantTurn}>
            <div className={styles.assistantSpeaker}><ChatMascot slot={feed?.mascot_slot} />知球</div>
            <div className={styles.assistantBubble}>
              <p>{canReview ? "当前验收安排有待确认的调整方案。" : "交付安排有变？告诉我发生了什么，我会核对可行方案。"}</p>
              {!recommendation && choose}
            </div>
          </article>}
          {turns.filter(item => (!item.pending && item.details?.action !== "recovery_research") || item.role === "user").map(item => <article className={styles.assistantTurn}
              data-user={item.role === "user" || undefined} key={item.position}>
            <div className={styles.assistantSpeaker}>
              {item.role === "assistant" && <ChatMascot slot={feed?.mascot_slot} />}
              {item.role === "user" ? "你" : "知球"}
            </div>
            <div className={styles.assistantBubble}>
              <p>{item.content}</p>
              {Array.isArray(item.details?.sections) && item.details.sections.length > 0 && <dl>{item.details.sections
                .filter(section => section.label !== "知乎调研中").map((section, index) =>
                  <div key={index}><dt>{section.label}</dt><dd>{section.text}</dd></div>)}</dl>}
              {Array.isArray(item.details?.sources) && item.details.sources.length > 0 && <details className={styles.assistantSources}>
                <summary>查看来源</summary>
                <ul>{item.details.sources.map((source, index) =>
                  typeof source.url === "string" && /^(https:\/\/|\/(?!\/))/.test(source.url)
                    ? <li key={index}><a href={source.url} target="_blank" rel="noreferrer">{source.label}</a></li> : null)}</ul>
              </details>}
              {recommendation?.position === item.position && choose}
            </div>
          </article>)}
          {pending && <p>知球正在处理…</p>}
        </div>
        {showRecovery && <div className={styles.assistantRecovery}>{recovery ??
          <p>验收方案已更新。返回对话可查看已有建议。</p>}</div>}
        <form hidden={showRecovery} className={styles.assistantComposer} onSubmit={send}>
          {error && <p role="alert">{error}</p>}
          <label htmlFor={questionId}>交付安排有什么变化？</label>
          <div className={styles.assistantInput}>
            <input id={questionId} ref={input} value={draft} maxLength={4000}
              placeholder="描述变化，或询问当前交付安排" onChange={event => setDraft(event.target.value)} />
            <Button type="submit" disabled={!draft.trim() || sending || pending}>发送</Button>
          </div>
          <button type="button" className={styles.contextLink} onClick={() => { setDraft(example); input.current?.focus(); }}>试填示例</button>
        </form>
      </div>
    </dialog>
  </div>;
}
