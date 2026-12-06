"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { components } from "@/lib/generated/api";
import { Button } from "./ui";
import styles from "./twin-stage-delivery-preview.module.css";

type Feed = components["schemas"]["ConversationFeed"];
const example = "买方验收员无法按原定时间到场。请比较可行的方案，说明对发运和到货的影响。";

export function DeliveryAssistant({ dealId, onUpdate, onChoose }: {
  dealId: string; onUpdate: () => void; onChoose?: () => void;
}) {
  const questionId = useId();
  const [draft, setDraft] = useState("");
  const [feed, setFeed] = useState<Feed>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const refresh = useRef(onUpdate);
  refresh.current = onUpdate;

  useEffect(() => {
    let active = true;
    productApi.openConversation(dealId).then(value => {
      if (active) setFeed(current => current ?? value);
    }).catch(() => {});
    return () => { active = false; };
  }, [dealId]);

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
      setDraft("");
      setFeed(updated);
      refresh.current();
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "暂时无法发送，请重试。");
    } finally {
      setSending(false);
    }
  }

  return <section className={`${styles.timelineCard} ${styles.deliveryAssistant}`} aria-label="知球交付协助">
    <div aria-live="polite">
      {turns.filter(item => !item.pending || item.role === "user").map(item => <div key={item.position}>
        <strong>{item.role === "user" ? "你" : "知球"}</strong>
        <p>{item.content}</p>
        {Array.isArray(item.details?.sections) && <dl>{item.details?.sections.map((section, index) =>
          <div key={index}><dt>{section.label}</dt><dd>{section.text}</dd></div>)}</dl>}
        {Array.isArray(item.details?.sources) && <ul>{item.details?.sources.map((source, index) =>
          typeof source.url === "string" && /^(https:\/\/|\/(?!\/))/.test(source.url)
            ? <li key={index}><a href={source.url} target="_blank" rel="noreferrer">{source.label}</a></li> : null)}</ul>}
      </div>)}
      {pending && <p>知球正在处理…</p>}
      {error && <p role="alert">{error}</p>}
      {onChoose && <Button type="button" onClick={onChoose}>查看并选择方案</Button>}
    </div>
    <form onSubmit={send}>
      <label htmlFor={questionId}>交付安排有什么变化？</label>
      <div className={styles.assistantInput}>
        <input id={questionId} ref={input} value={draft} maxLength={4000}
          placeholder="描述变化，或询问当前交付安排" onChange={event => setDraft(event.target.value)} />
        <Button type="submit" disabled={!draft.trim() || sending || pending}>发送</Button>
      </div>
      <button type="button" className={styles.contextLink} onClick={() => { setDraft(example); input.current?.focus(); }}>试填示例</button>
    </form>
  </section>;
}
