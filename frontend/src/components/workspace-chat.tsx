"use client";

import { createContext, useContext, useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { SavedChat } from "@/lib/product-api/workspace-files";
import type { DealListItem } from "@/lib/product-api/types";
import type { components } from "@/lib/generated/api";
import { DealChatActions } from "./deal-chat-actions";
import styles from "./workspace-chat.module.css";

type Feed = components["schemas"]["ConversationFeed"];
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
const Chat = createContext({ launch: () => {}, canLaunch: false, open: false });
export function useWorkspaceChat() { return useContext(Chat).launch; }

export function WorkspaceChatLauncher() {
  const { launch, canLaunch, open } = useContext(Chat);
  if (!canLaunch) return null;
  return <button type="button" className={`rail-link ${styles.railLauncher}`} onClick={launch}
    hidden={open} aria-label="问商机分身" title="问商机分身">
    <span className={styles.railIcon} aria-hidden="true">问</span><span className="rail-label">问商机分身</span>
  </button>;
}

function actionText(error: unknown) {
  return error instanceof ApiError ? error.message : "暂时无法完成，请重试。";
}

function safeLink(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return /^\/(?![\\/])/.test(value) || /^(https?):\/\//i.test(value) ? value : null;
}

export function WorkspaceChatHost({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const dealId = /^\/twins\/([0-9a-f-]{36})$/i.exec(pathname)?.[1] ?? null;
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState(false);
  const [changing, navigate] = useTransition();
  const [available, setAvailable] = useState(false);
  const active = pathname !== "/sign-in" && !pathname.startsWith("/sign-in/");
  const launchFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!active) return;
    let current = true;
    void productApi.getSession().then(() => { if (current) setAvailable(true); })
      .catch(() => { if (current) setAvailable(false); });
    return () => { current = false; };
  }, [active, pathname]);

  function launch() {
    launchFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setChoice(false);
    setOpen(true);
  }

  function close() {
    setOpen(false);
    const trigger = launchFocus.current;
    window.requestAnimationFrame(() => trigger?.focus());
  }

  function selectDeal(id: string) {
    setChoice(false);
    navigate(() => router.push(`/twins/${id}`));
  }

  const showChoice = choice;
  const canLaunch = available && active && !dealId && pathname !== "/";
  return <Chat.Provider value={{ launch, canLaunch, open }}>
    {children}
    {open && active && <aside role="dialog" aria-label="商机分身聊天" className={styles.panel}
      onKeyDown={event => { if (event.key === "Escape") close(); }}>
      <header className={styles.header}>
        <strong>{dealId ? "问这笔商机" : "问商机分身"}</strong>
        <button type="button" aria-label="关闭聊天" onClick={close}>×</button>
      </header>
      {changing ? <p className={styles.notice} role="status">正在打开商机…</p>
        : showChoice ? <DealChooser onChoose={selectDeal} onWorkspace={() => {
          setChoice(false);
        }} />
        : <Conversation key={dealId ?? "homepage"} dealId={dealId} onChoose={() => setChoice(true)} onOpenDeal={selectDeal} />}
    </aside>}
  </Chat.Provider>;
}

function DealChooser({ onChoose, onWorkspace }: { onChoose: (id: string) => void; onWorkspace: () => void }) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<DealListItem[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(() => {
      void productApi.listDeals({ q: query.trim() || undefined, status: "active", limit: 25 })
        .then(result => { if (current) { setMatches(result.items); setError(""); } })
        .catch(reason => { if (current) setError(actionText(reason)); });
    }, 175);
    return () => { current = false; window.clearTimeout(timer); };
  }, [query]);
  return <div className={styles.chooser}>
    <h2>你想聊哪笔商机？</h2>
    <button type="button" onClick={onWorkspace}>聊整个工作区</button>
    <input aria-label="搜索商机" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索买方或商机" autoFocus />
    {error && <p role="alert">{error}</p>}
    <ul>{matches.map(deal => <li key={deal.id}><button type="button" onClick={() => onChoose(deal.id)}>
      <strong>{deal.title}</strong><small>{[deal.counterparty_name, deal.commercial_stage].filter(Boolean).join(" · ")}</small>
    </button></li>)}</ul>
  </div>;
}

function Conversation({ dealId, onChoose, onOpenDeal }: { dealId: string | null; onChoose: () => void; onOpenDeal: (id: string) => void }) {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [title, setTitle] = useState("");
  const [draft, setDraft] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recording, setRecording] = useState(false);
  const [reportDelay, setReportDelay] = useState(false);
  const [linked, setLinked] = useState(false);
  const [savedChats, setSavedChats] = useState<SavedChat[] | null>(null);
  const speech = useRef<SpeechInput | null>(null);
  const upload = useRef<HTMLInputElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const request = useRef<string | null>(null);
  const latest = useRef(0);
  const sendable = Boolean(draft.trim() || file);
  const threadId = feed?.id;

  useEffect(() => {
    let current = true;
    void productApi.openConversation(dealId).then(result => { if (current) setFeed(result); })
      .catch(reason => { if (current) setError(actionText(reason)); });
    if (dealId) void productApi.getChatFeishuDeal(dealId).then(result => {
      if (current) setLinked(result.linked);
    }).catch(() => undefined);
    if (dealId) void productApi.getDeal(dealId).then(result => {
      if (current) setTitle(result.title);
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
  }, [dealId]);

  useEffect(() => {
    if (!threadId || busy) return;
    let current = true;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      void productApi.getConversation(threadId).then(result => {
        if (current) setFeed(value => {
          if (!value || value.id !== result.id) return value;
          const first = result.items[0]?.position;
          if (first === undefined) return value;
          const older = value.items.filter(item => item.position < first);
          return { ...result, items: [...older, ...result.items], next_cursor: older.length ? value.next_cursor : result.next_cursor };
        });
      }).catch(() => undefined);
    };
    const timer = window.setInterval(refresh, 5_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      current = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [threadId, busy]);

  useEffect(() => {
    const position = feed?.items.at(-1)?.position ?? 0;
    if (position > latest.current) bottom.current?.scrollIntoView({ block: "nearest" });
    latest.current = position;
  }, [feed]);

  async function send() {
    if (!threadId || busy || recording || !sendable) return;
    setBusy(true);
    setError("");
    const id = request.current ?? crypto.randomUUID();
    request.current = id;
    try {
      const result = await productApi.sendConversationMessage(threadId, id, draft, file, reportDelay ? "report_delay" : "message");
      setFeed(result);
      setDraft("");
      setReportDelay(false);
      setFile(null);
      request.current = null;
    } catch (reason) {
      setError(actionText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function confirmLead(position: number) {
    if (!threadId || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await productApi.confirmChatLead(threadId, position);
      setFeed(current => current?.id === result.id ? result : current);
    } catch (reason) {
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

  async function restart() {
    try {
      setFeed(await productApi.restartHomeConversation());
      setDraft("");
      setReportDelay(false);
      setFile(null);
      request.current = null;
      setError("");
    } catch (reason) { setError(actionText(reason)); }
  }

  async function showHistory() {
    if (savedChats) { setSavedChats(null); return; }
    try { setSavedChats(await productApi.listSavedChats()); }
    catch (reason) { setError(actionText(reason)); }
  }

  async function reopen(id: string) {
    setBusy(true);
    try {
      setFeed(await productApi.reopenChat(id));
      setDraft("");
      setFile(null);
      setSavedChats(null);
      request.current = null;
      setError("");
    } catch (reason) { setError(actionText(reason)); }
    finally { setBusy(false); }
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

  return <>
    <div className={styles.scope}>
      <span>{dealId ? title || "当前商机" : "整个工作区"}</span>
      {!dealId && <><button type="button" onClick={onChoose}>选择商机</button>
        <button type="button" onClick={() => void showHistory()} aria-expanded={savedChats !== null}>历史对话</button>
        <button type="button" onClick={() => void restart()} disabled={busy}>开启新对话</button></>}
    </div>
    {savedChats && <ul className={styles.chooser} aria-label="历史对话">
      {savedChats.map(chat => <li key={chat.id}><button type="button" disabled={busy || chat.active}
        onClick={() => void reopen(chat.id)}>{chat.title}</button></li>)}
    </ul>}
    {!dealId && !feed?.items.length && <div className={styles.scope}>
      <button type="button" onClick={() => upload.current?.click()}>评估询盘</button>
      <button type="button" onClick={onChoose}>继续核查</button>
    </div>}
    {dealId && <DealChatActions dealId={dealId} />}
    <div className={styles.history} aria-label="聊天记录">
      {feed?.next_cursor && <button type="button" onClick={() => void earlier()}>查看较早消息</button>}
      {feed?.items.map(item => <article key={item.position} className={item.role === "user" ? styles.mine : styles.reply}>
        {item.channel === "feishu" && <small>来自飞书</small>}
        {typeof item.details?.filename === "string" && <strong>{item.details?.filename}</strong>}
        {item.content && <p>{item.content}</p>}
        {Array.isArray(item.details?.sources) && item.details?.sources.map((source, index) => {
          if (source === null || typeof source !== "object") return null;
          const link = safeLink(source.url);
          return link && typeof source.label === "string" ? <a key={index} href={link} target="_blank" rel="noreferrer">{source.label}</a> : null;
        })}
        {!dealId && threadId && item.details?.intake_confirmation === true &&
          typeof item.details.attachment_position === "number" && (() => {
            const position = item.details.attachment_position;
            return <button type="button" onClick={() => {
              void productApi.confirmChatEnquiry(threadId, position).then(setFeed)
                .catch(reason => setError(actionText(reason)));
            }}>按询盘重新评估</button>;
          })()}
        {typeof item.details?.assessment_file_id === "string" &&
          <a href={`/files?selected=${encodeURIComponent(item.details.assessment_file_id)}`}>查看询盘评估</a>}
        {!dealId && threadId && item.role === "assistant" && Boolean(item.details?.manual_lead) &&
          <button type="button" disabled={busy} onClick={() => void confirmLead(item.position)}>确认创建商机</button>}
        {!dealId && typeof item.details?.deal_id === "string" && /^[0-9a-f-]{36}$/i.test(item.details.deal_id) &&
          <button type="button" onClick={() => onOpenDeal(String(item.details?.deal_id))}>打开商机</button>}
        {threadId && linked && item.channel === "web" && item.role === "assistant" &&
          <button type="button" onClick={() => {
            if (!window.confirm("将这条回复发送到已关联的飞书讨论？")) return;
            void productApi.shareChatMessage(threadId, item.position).catch(reason => setError(actionText(reason)));
          }}>发送到飞书</button>}
      </article>)}
      {!feed && !error && <p role="status">正在加载…</p>}
      {(busy || feed?.items.some(item => item.pending)) && <p role="status">正在处理…</p>}
      <div ref={bottom} />
    </div>
    {error && <p className={styles.error} role="alert">{error}</p>}
    {dealId && <div className={styles.scope}><button type="button" aria-pressed={reportDelay}
      disabled={!!file || busy} onClick={() => { request.current = null; setReportDelay(value => !value); }}>
      {reportDelay ? "取消记录验收变更" : "记录验收变更"}
    </button></div>}
    <form className={styles.composer} onSubmit={event => { event.preventDefault(); void send(); }}>
      {file && <div className={styles.attachment}>{file.name}
        <button type="button" disabled={busy} onClick={() => { request.current = null; setFile(null); }} aria-label="移除附件">×</button>
      </div>}
      <input hidden ref={upload} type="file" accept=".pdf,application/pdf" onChange={event => {
        const selected = event.target.files?.[0];
        event.target.value = "";
        if (!selected) return;
        if (!selected.name.toLowerCase().endsWith(".pdf") || selected.size > 3 * 1024 * 1024) {
          setError("请添加 3 MB 以内的 PDF。");
          return;
        }
        request.current = null;
        setFile(selected);
        setError("");
      }} />
      <button type="button" onClick={() => upload.current?.click()} disabled={busy || reportDelay} aria-label="添加 PDF">＋</button>
      <textarea aria-label="输入消息" value={draft} maxLength={4000} rows={1} disabled={busy}
        onChange={event => { request.current = null; setDraft(event.target.value); }}
        onKeyDown={event => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            void send();
          }
        }} />
      {recording || !sendable
        ? <button type="button" aria-label={recording ? "停止录音" : "麦克风"} onClick={dictate} disabled={busy}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
            {recording ? <rect x="6" y="6" width="12" height="12" rx="2" /> : <><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10a7 7 0 0 0 14 0M12 17v5m-4 0h8" /></>}
          </svg>
        </button>
        : <button type="submit" aria-label="发送" disabled={busy || !threadId}>↑</button>}
    </form>
  </>;
}
