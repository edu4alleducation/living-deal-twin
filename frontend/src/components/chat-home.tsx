"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useHomeTasks } from "@/lib/home-overview";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { SavedChat } from "@/lib/product-api/workspace-files";
import { useSession } from "./app-shell";
import { TemporaryComplianceChat } from "./temporary-compliance-chat";
import { TwinDog } from "./twin-dog";
import { Conversation, DealChooser } from "./workspace-chat";
import { Icon } from "./ui";
import styles from "./chat-home.module.css";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const colors = ["coral", "blue", "orange"] as const;

function Head({ color }: { color: typeof colors[number] | "green" }) {
  return <Image className={styles.head} src={`/artwork/chat-head-${color}.png`} alt="" width={38} height={38} />;
}

export function ChatHome() {
  const router = useRouter();
  const { session } = useSession();
  const params = useSearchParams();
  const deal = params.get("deal") ?? "";
  const saved = params.get("chat") ?? "";
  const dealId = uuid.test(deal) ? deal : null;
  const savedId = !dealId && uuid.test(saved) ? saved : undefined;
  const [refreshVersion, setRefreshVersion] = useState(0);
  const { tasks, retry } = useHomeTasks(refreshVersion);
  const errors = tasks?.errors ?? {};
  const attention = tasks?.attention ?? [];
  const scheduled = tasks?.deliveries.filter(event => event.status === "已排程" || event.status === "计划发运") ?? [];
  const drawer = useRef<HTMLDialogElement>(null);
  const taskToggle = useRef<HTMLButtonElement>(null);
  const composer = useRef<HTMLDivElement>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [allChats, setAllChats] = useState(false);
  const [chats, setChats] = useState<SavedChat[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [listAttempt, setListAttempt] = useState(0);
  const [choosing, setChoosing] = useState(false);
  const [intake, setIntake] = useState<{ file?: File }>();

  useEffect(() => {
    if (!drawerOpen || !allChats) return;
    let current = true;
    void productApi.listSavedChats()
      .then(result => { if (current) setChats(result); })
      .catch(error => {
        if (current) setLoadError(error instanceof ApiError ? error.message : "暂时无法读取对话。");
      });
    return () => { current = false; };
  }, [drawerOpen, allChats, listAttempt]);

  function openDrawer() {
    if (window.matchMedia("(min-width: 1040px)").matches) drawer.current?.show();
    else drawer.current?.showModal();
    setDrawerOpen(true);
    if (tasks) setRefreshVersion(value => value + 1);
  }

  function resetList() {
    setLoadError("");
    setChats(null);
  }

  function openDeal(id: string) {
    drawer.current?.close();
    setChoosing(false);
    setIntake(undefined);
    router.push(`/?deal=${encodeURIComponent(id)}`, { scroll: false });
  }

  function openSaved(chat: SavedChat) {
    if (chat.deal_id) {
      openDeal(chat.deal_id);
      return;
    }
    drawer.current?.close();
    setChoosing(false);
    setIntake(undefined);
    router.push(`/?chat=${encodeURIComponent(chat.id)}`, { scroll: false });
  }

  return <div className={styles.page} data-drawer-open={drawerOpen} data-expanded={allChats}
    onKeyDown={event => {
      if (event.key === "Escape" && drawerOpen) {
        event.preventDefault();
        drawer.current?.close();
      }
    }}>
    <header className={styles.toolbar}>
      <div>{dealId && <Link href="/" scroll={false}>返回工作区对话</Link>}</div>
      <button ref={taskToggle} type="button" className={styles.taskToggle} onClick={openDrawer} disabled={!session} aria-label="待办"
        aria-expanded={drawerOpen} aria-controls="home-task-drawer">
        <Icon name="activity" size={17} />待办
        {attention.length > 0 && <span aria-hidden="true">{attention.length}</span>}
      </button>
    </header>
    <div className={styles.stage}>
      {intake && <TemporaryComplianceChat initialFile={intake.file} onClose={() => {
        setIntake(undefined);
        requestAnimationFrame(() => composer.current?.querySelector("textarea")?.focus());
      }} />}
      {choosing && <div className={styles.chooser}>
        <DealChooser onChoose={openDeal} onWorkspace={() => setChoosing(false)} />
      </div>}
      <div className={styles.chat} ref={composer} hidden={Boolean(intake) || choosing} aria-label="知球对话">
        <Conversation key={dealId ?? savedId ?? "home"} dealId={dealId} savedId={savedId}
          onRestart={savedId ? () => router.replace("/", { scroll: false }) : undefined}
          onMutation={retry}
          onChoose={() => setChoosing(true)} onOpenDeal={id => router.push(`/twins/${id}`)}
          onCompliance={file => setIntake({ file })}
          welcome={<div className={styles.welcome}>
            <div className={styles.mascot}>
              <div className={styles.mascotModel}>
                <TwinDog trackingMode="page" fallbackSrc="/artwork/chat-home-dog.webp"
                  onActivate={() => composer.current?.querySelector("textarea")?.focus()} />
              </div>
            </div>
            <h1>今天想推进什么？</h1>
          </div>} />
      </div>
    </div>
    <dialog ref={drawer} id="home-task-drawer" aria-labelledby="home-task-title" className={styles.drawer} data-expanded={allChats}
      onClose={() => {
        setDrawerOpen(false);
        setAllChats(false);
        resetList();
        requestAnimationFrame(() => taskToggle.current?.focus());
      }}
      onClick={event => { if (event.target === event.currentTarget) drawer.current?.close(); }}>
      <div className={styles.drawerFrame}>
        <header>
          <h2 id="home-task-title">待办与对话</h2>
          <button type="button" onClick={() => drawer.current?.close()} aria-label="关闭待办"><Icon name="close" /></button>
        </header>
        <button type="button" className={styles.viewToggle} aria-expanded={allChats}
          onClick={() => { setAllChats(value => !value); resetList(); }}>
          {allChats ? "返回待办" : "查看全部对话"}<Icon name="chevron" size={14} />
        </button>
        {allChats ? <section id="all-home-chats" className={styles.drawerSection}>
          <h3>全部对话</h3>
          {loadError ? <p role="alert">{loadError} <button type="button" onClick={() => {
            resetList(); setListAttempt(value => value + 1);
          }}>重试</button></p> : !chats ? <p role="status">正在加载对话…</p>
            : chats.length ? <ul>{chats.map(chat => <li key={chat.id}>
              <button type="button" className={styles.row} aria-label={chat.title} onClick={() => openSaved(chat)}>
                <Head color={chat.deal_id ? "blue" : "green"} />
                <span><strong>{chat.title}</strong><small>{chat.deal_id ? "商机对话" : "工作区对话"}</small></span>
                <Icon name="chevron" size={15} />
              </button>
            </li>)}</ul> : <p>暂无已保存的对话。</p>}
        </section> : <>
          <section className={styles.drawerSection}>
            <h3>需要你关注</h3>
            {(errors.deals || errors.attention) && <p role="alert">{errors.deals ?? errors.attention} <button type="button" onClick={retry}>重试</button></p>}
            {!tasks && <p role="status">正在读取待办…</p>}
            {tasks && !attention.length && !errors.deals && !errors.attention && <p>目前没有待办。</p>}
            <ul>{attention.map((item, index) => <li key={item.id}>
              <button type="button" className={styles.row} onClick={() => openDeal(item.id)}>
                <Head color={colors[index % colors.length]} />
                <span><strong>{item.title}</strong><small>{item.action}</small></span>
                <span className={styles.tag}>{item.label}</span>
              </button>
            </li>)}</ul>
          </section>
          {(scheduled.length > 0 || errors.schedule) && <section className={styles.drawerSection}>
            <h3>已安排</h3>
            {errors.schedule && <p role="alert">{errors.schedule} <button type="button" onClick={retry}>重试</button></p>}
            <ul>{scheduled.map(event => <li key={event.id}>
              <button type="button" className={styles.row} onClick={() => openDeal(event.dealId)}>
                <Head color="green" />
                <span><strong>{event.dealTitle}</strong><small>{event.dateKey} · {event.timeLabel} · {event.title}</small></span>
                <span className={styles.tag}>{event.status}</span>
              </button>
            </li>)}</ul>
          </section>}
        </>}
      </div>
    </dialog>
  </div>;
}
