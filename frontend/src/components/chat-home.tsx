"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useHomeTasks } from "@/lib/home-overview";
import { activeAgentChat, agentChatScope } from "@/lib/agent-chat-memory";
import type { HomeAttention, HomeDelivery } from "@/lib/home-overview-data";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { SavedChat } from "@/lib/product-api/workspace-files";
import { ChatMascot } from "./chat-mascot";
import { ChatTitleDialog, DealOverviewDialog, PinnedDealDetails, type DealPaneRequest } from "./chat-details-dialog";
import { useNavigationState } from "./navigation-state";
import { useSession } from "./app-shell";
import { TemporaryComplianceChat } from "./temporary-compliance-chat";
import { TwinDog } from "./twin-dog";
import { chatWorkflowStage, type ChatWorkflowStage } from "./deal-chat-workflow";
import { Conversation } from "./workspace-chat";
import { isGuestPreviewPath, workspaceHref } from "@/lib/guest-preview";
import { Icon } from "./ui";
import styles from "./chat-home.module.css";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const chatTabs = [["deals", "商机对话"], ["other", "其他对话"]] as const;
type ChatTab = (typeof chatTabs)[number][0];
type DealRow = { id: string; title: string; slot?: number | null; closed?: boolean;
  attention?: HomeAttention; schedule?: HomeDelivery[] };

function isDelivery(row: DealRow) {
  return !row.closed && (row.attention?.delivery ?? Boolean(row.schedule?.length));
}

function DealChatRows({ rows, selected, onOpen }: {
  rows: DealRow[]; selected: string | null; onOpen: (id: string) => void;
}) {
  return <ul>{rows.map(row => <li key={row.id}>
    <button type="button" className={styles.row} aria-current={row.id === selected || undefined}
      onClick={() => onOpen(row.id)}>
      <span className={styles.chatIcon} aria-hidden="true">{row.slot != null && <ChatMascot slot={row.slot} />}</span>
      <span>
        <strong>{row.title}</strong>
        {row.attention?.action && <small>{row.attention.action}</small>}
        {row.schedule?.map(event => <small key={event.id}>{event.dateKey} · {event.timeLabel} · {event.title} · {event.status}</small>)}
      </span>
      {isDelivery(row) ? <span className={styles.tag} data-delivery>交付</span>
        : row.attention && <span className={styles.tag} data-action={!row.closed && !row.attention.waiting}>{row.attention.label}</span>}
    </button>
  </li>)}</ul>;
}

export function ChatHome() {
  const { homeVersion } = useNavigationState();
  const params = useSearchParams();
  const deal = params.get("deal") ?? "";
  const saved = params.get("chat") ?? "";
  const dealId = uuid.test(deal) ? deal : null;
  const savedId = !dealId && uuid.test(saved) ? saved : undefined;
  const release = params.get("release") ?? "";
  const workflowRelease = /^(?:[1-9][0-9]?|100)$/.test(release) ? Number(release) : undefined;
  return <ChatWorkspace workflowRelease={workflowRelease} key={dealId ?? savedId ?? `home-${homeVersion}`} dealId={dealId} savedId={savedId} workflowStage={chatWorkflowStage(params.get("stage"))} inspectionReport={Boolean(dealId && params.get("inspection_report") === "1")} />;
}

const splitQuery = "(min-width: 1040px)";
function subscribeToSplit(listener: () => void) {
  const media = window.matchMedia(splitQuery);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
const getSplit = () => window.matchMedia(splitQuery).matches;
const noSplit = () => false;

function ChatWorkspace({ dealId, savedId, inspectionReport, workflowStage, workflowRelease }: { dealId: string | null; savedId?: string; inspectionReport: boolean; workflowStage?: ChatWorkflowStage; workflowRelease?: number }) {
  const router = useRouter();
  const guest = isGuestPreviewPath(usePathname());
  const desktop = useSyncExternalStore(subscribeToSplit, getSplit, noSplit);
  const split = Boolean(dealId && desktop);
  const { session } = useSession();
  const memoryScope = session ? agentChatScope(session) : null;
  const restart = useCallback(() => {
    if (memoryScope) activeAgentChat.delete(memoryScope);
    if (dealId || savedId) router.replace(workspaceHref("/", guest), { scroll: false });
  }, [memoryScope, dealId, savedId, router, guest]);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const { tasks, retry } = useHomeTasks(refreshVersion);
  const errors = tasks?.errors ?? {};
  const attention = tasks?.attention ?? [];
  const scheduled = tasks?.deliveries.filter(event => event.status === "已排程" || event.status === "计划发运") ?? [];
  const drawer = useRef<HTMLDialogElement>(null);
  const taskToggle = useRef<HTMLButtonElement>(null);
  const detailsToggle = useRef<HTMLButtonElement>(null);
  const restoreDetailsFocus = useRef(false);
  const composer = useRef<HTMLDivElement>(null);
  const [newChatControl, setNewChatControl] = useState<HTMLDivElement | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [tab, setTab] = useState<ChatTab>("deals");
  const [deleteTarget, setDeleteTarget] = useState<SavedChat | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const deleteTrigger = useRef<HTMLButtonElement | null>(null);
  const deletePrompt = useRef<HTMLDivElement>(null);
  const [chats, setChats] = useState<SavedChat[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [listAttempt, setListAttempt] = useState(0);
  const [dealQuery, setDealQuery] = useState("");
  const [otherQuery, setOtherQuery] = useState("");
  const [renameTarget, setRenameTarget] = useState<{ id: string; title: string } | null>(null);
  const [renamed, setRenamed] = useState<{ id: string; title: string } | null>(null);
  const [deliveryRelease, setDeliveryRelease] = useState<{ dealId: string; number: number }>();
  const [overviewOpen, setOverviewOpen] = useState<DealPaneRequest | null>(null);
  const requestSequence = useRef(0);
  const mobileDetailsOpen = !split && Boolean(overviewOpen && !overviewOpen.automatic);
  const details = useRef<HTMLDivElement>(null);
  const [workflowPending, setWorkflowPending] = useState(false);
  const [verificationReady, setVerificationReady] = useState(false);
  const [buyerProof, setBuyerProof] = useState<{ id: string; acceptedOn: string | null }>();
  const openInstruction = useCallback((stage: ChatWorkflowStage, automatic = false) => {
    if (automatic && details.current?.contains(document.activeElement) &&
      document.activeElement?.matches("input, textarea, select, [contenteditable=true]")) return;
    setOverviewOpen({ stage, automatic, sequence: ++requestSequence.current });
  }, [setOverviewOpen]);
  const [dealTools, setDealTools] = useState<HTMLDivElement | null>(null);
  const [dealHeading, setDealHeading] = useState<HTMLDivElement | null>(null);
  const [visibleStage, setVisibleStage] = useState<{ dealId: string; stage: ChatWorkflowStage }>();
  const showStage = useCallback((stage: ChatWorkflowStage) => {
    if (dealId) setVisibleStage(current => current?.dealId === dealId && current.stage === stage ? current : { dealId, stage });
  }, [dealId]);
  const [intake, setIntake] = useState<{ file?: File }>();

  useEffect(() => {
    if (!drawerOpen) return;
    let current = true;
    void productApi.listSavedChats()
      .then(result => { if (current) { setChats(result); setLoadError(""); } })
      .catch(error => {
        if (current) setLoadError(error instanceof ApiError ? error.message : "暂时无法读取对话。");
      });
    return () => { current = false; };
  }, [drawerOpen, listAttempt]);

  const dealRows = new Map<string, DealRow>();
  for (const chat of chats ?? []) {
    if (chat.deal_id) dealRows.set(chat.deal_id, {
      id: chat.deal_id, title: chat.title, slot: chat.mascot_slot, closed: chat.closed || chat.completed,
    });
  }
  for (const item of attention) {
    const row = dealRows.get(item.id) ?? { id: item.id, title: item.title };
    row.attention = item;
    row.closed ||= item.closed;
    dealRows.set(item.id, row);
  }
  for (const event of scheduled) {
    const row = dealRows.get(event.dealId) ?? { id: event.dealId, title: event.dealTitle };
    (row.schedule ??= []).push(event);
    dealRows.set(row.id, row);
  }
  const search = dealQuery.trim().toLocaleLowerCase();
  const matches = (row: DealRow) => !search || [
    row.title, tasks?.dealSearchTerms.get(row.id),
  ].filter(Boolean).join(" ").toLocaleLowerCase().includes(search);
  const otherActions = attention.flatMap(item => {
    const row = dealRows.get(item.id);
    return row && !row.closed && !item.waiting && !isDelivery(row) ? [row] : [];
  });
  const deliveryRows = [...dealRows.values()].filter(isDelivery);
  const taskCount = otherActions.length + deliveryRows.length;
  const matchingActions = otherActions.filter(matches);
  const visibleDeals = [...dealRows.values()].filter(matches);
  const delivery = deliveryRows.filter(matches)
    .sort((a, b) => Number(a.attention?.waiting ?? true) - Number(b.attention?.waiting ?? true));
  const waiting = visibleDeals.filter(row => !row.closed && !isDelivery(row) && (row.attention?.waiting ?? true));
  const closed = visibleDeals.filter(row => row.closed);
  const noMatches = search && chats && tasks && !visibleDeals.length;
  const otherChats = chats?.filter(chat => !chat.deal_id);
  const otherSearch = otherQuery.trim().toLocaleLowerCase();
  const visibleOtherChats = otherChats?.filter(chat => chat.title.toLocaleLowerCase().includes(otherSearch));

  function openDrawer() {
    if (drawer.current?.open) { drawer.current.close(); return; }
    if (desktop) drawer.current?.show();
    else drawer.current?.showModal();
    setDrawerOpen(true);
    if (tasks) setRefreshVersion(value => value + 1);
  }

  function resetList() {
    setLoadError("");
    setChats(null);
  }

  useEffect(() => {
    if (deleteTarget) deletePrompt.current?.querySelector("button")?.focus();
  }, [deleteTarget]);

  function cancelDelete() {
    setDeleteTarget(null);
    setDeleteError("");
    requestAnimationFrame(() => deleteTrigger.current?.focus());
  }

  async function removeChat() {
    if (!deleteTarget || deleting) return;
    const id = deleteTarget.id;
    setDeleting(true);
    setDeleteError("");
    try {
      await productApi.deleteSavedChat(id);
      setChats(current => current?.filter(chat => chat.id !== id) ?? null);
      setDeleteTarget(null);
      if (savedId === id) {
        if (session) activeAgentChat.delete(agentChatScope(session));
        drawer.current?.close();
        router.replace(workspaceHref("/", guest), { scroll: false });
      } else {
        drawer.current?.querySelector<HTMLElement>("#home-chat-other-tab")?.focus();
      }
    } catch (error) {
      setDeleteError(error instanceof ApiError ? error.message : "暂时无法删除对话。");
    } finally {
      setDeleting(false);
    }
  }

  function openDeal(id: string) {
    drawer.current?.close();
    setIntake(undefined);
    router.push(workspaceHref(`/?deal=${encodeURIComponent(id)}`, guest), { scroll: false });
  }

  function openSaved(chat: SavedChat) {
    drawer.current?.close();
    setIntake(undefined);
    router.push(workspaceHref(`/?chat=${encodeURIComponent(chat.id)}`, guest), { scroll: false });
  }

  const viewDeal = useCallback((section?: DealPaneRequest["section"], findingId?: string, task?: DealPaneRequest["task"]) => {
    setOverviewOpen({ section, findingId, task, sequence: ++requestSequence.current });
  }, [setOverviewOpen]);
  const returnToChat = useCallback((number?: number) => {
    if (dealId && typeof number === "number") setDeliveryRelease({ dealId, number });
    requestAnimationFrame(() => composer.current?.querySelector("textarea")?.focus({ preventScroll: true }));
  }, [dealId, setDeliveryRelease]);

  return <div className={styles.page} data-deal-chat={dealId ? "" : undefined} data-drawer-open={drawerOpen}
    data-split={split || undefined}
    onKeyDown={event => {
      if (event.key === "Escape" && drawerOpen && !renameTarget && (split || !overviewOpen)) {
        event.preventDefault();
        if (deleteTarget) {
          if (!deleting) cancelDelete();
        } else drawer.current?.close();
      }
    }}>
    <header className={styles.toolbar} aria-label="首页对话工具栏">
      {dealId ? <div className={styles.dealHeader}>
        <div ref={setDealHeading} className={styles.dealHeading} />
        {split && <div ref={setDealTools} inert={drawerOpen} className={styles.dealTools} role="group" aria-label="商机操作" />}
      </div> : <div ref={setNewChatControl} />}
      <div className={styles.toolbarActions}>
        {guest && <span className={styles.guestStatus}>访客预览 · 只读</span>}
        {dealId && <div className={styles.newChatSlot} ref={setNewChatControl} />}
        {dealId && !split && <button ref={detailsToggle} type="button" className={styles.detailsToggle} aria-haspopup="dialog"
          aria-expanded={mobileDetailsOpen} onClick={() => {
            restoreDetailsFocus.current = true;
            viewDeal();
          }}>
          商机详情<Icon name="chevron" size={15} />
        </button>}
        <button ref={taskToggle} type="button" className={styles.taskToggle} onClick={openDrawer} disabled={!session} aria-label="对话"
          aria-expanded={drawerOpen} aria-controls="home-task-drawer" aria-describedby="home-task-count">
          <Icon name="message" size={17} /><span className={styles.taskLabel}>对话</span>
          <span id="home-task-count" className={styles.taskCount} data-tone={otherActions.length ? "pending" : deliveryRows.length ? "delivery" : undefined}
            aria-label={`${taskCount} 项待办`}>{taskCount}</span>
        </button>
      </div>
    </header>
    <div className={styles.workspace}>
    <div className={styles.stage}>
      {intake && <TemporaryComplianceChat initialFile={intake.file} onClose={() => {
        setIntake(undefined);
        requestAnimationFrame(() => composer.current?.querySelector("textarea")?.focus());
      }} />}
      <div className={styles.chat} ref={composer} hidden={Boolean(intake)} aria-label="知球对话">
        <Conversation key={dealId ?? savedId ?? "home"} dealId={dealId} savedId={savedId}
          initialWorkflowStage={workflowStage}
          initialDeliveryRelease={deliveryRelease && deliveryRelease.dealId === dealId ? deliveryRelease.number : workflowRelease}
          newChatControl={intake ? null : newChatControl}
          renamed={renamed} onRename={setRenameTarget} onViewDeal={viewDeal} pinnedDetails={split}
          dealHeadingTarget={dealHeading} onOpenInstruction={openInstruction} workflowPending={workflowPending} verificationReady={verificationReady} onBuyerProof={setBuyerProof} viewedStage={visibleStage?.dealId === dealId ? visibleStage?.stage : undefined}
          onEndInspectionReport={inspectionReport ? () => router.replace(`/?deal=${dealId}`, { scroll: false }) : undefined}
          onRestart={restart}
          onMutation={retry}
          onOpenDealChat={openDeal}
          onOpenDeal={id => router.push(workspaceHref(`/twins/${id}`, guest))}
          onCompliance={file => setIntake({ file })}
          welcome={<div className={styles.welcome}>
            <div className={styles.mascot}>
              <div className={styles.mascotModel}>
                <TwinDog trackingMode="page" fallbackSrc="/artwork/chat-home-dog.webp" />
              </div>
            </div>
            <h1>今天想推进什么？</h1>
          </div>} />
      </div>
    </div>
    {split && dealId && <div className={styles.detailSlot} ref={details} inert={drawerOpen}>
      <PinnedDealDetails id={dealId} toolsTarget={dealTools} request={overviewOpen} release={deliveryRelease?.dealId === dealId ? deliveryRelease.number : workflowRelease}
        onReturnToChat={returnToChat} onStageChange={showStage} incomingProof={buyerProof} onWorkflowPending={setWorkflowPending} onVerificationReady={setVerificationReady}
        onSelectRelease={number => setDeliveryRelease({ dealId, number })} />
    </div>}
    {split && drawerOpen && <button type="button" className={styles.detailShade} aria-label="关闭对话列表" tabIndex={-1}
      onClick={() => drawer.current?.close()} />}
    <dialog ref={drawer} id="home-task-drawer" aria-labelledby="home-task-title" className={styles.drawer}
      onClose={() => {
        setDrawerOpen(false);
        setTab("deals");
        setDealQuery("");
        setOtherQuery("");
        setDeleteTarget(null);
        setDeleteError("");
        resetList();
        requestAnimationFrame(() => taskToggle.current?.focus());
      }}
      onClick={event => { if (!deleting && event.target === event.currentTarget) drawer.current?.close(); }}>
      <div className={styles.drawerFrame}>
        <header>
          <h2 id="home-task-title">待办与对话</h2>
          <button type="button" disabled={deleting} onClick={() => drawer.current?.close()} aria-label="关闭待办"><Icon name="close" /></button>
        </header>
        <div role="tablist" className={styles.drawerTabs} aria-label="对话类型">
          {chatTabs.map(([value, label]) => <button key={value} type="button" role="tab" id={`home-chat-${value}-tab`}
            disabled={deleting} aria-selected={tab === value} aria-controls={`home-chat-${value}-panel`} tabIndex={tab === value ? 0 : -1}
            onClick={() => { setTab(value); setDeleteTarget(null); setDeleteError(""); }}
            onKeyDown={event => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const next = event.key === "Home" ? "deals" : event.key === "End" ? "other"
                : tab === "deals" ? "other" : "deals";
              drawer.current?.querySelector<HTMLButtonElement>(`#home-chat-${next}-tab`)?.click();
              drawer.current?.querySelector<HTMLElement>(`#home-chat-${next}-tab`)?.focus();
            }}>{label}</button>)}
        </div>
        {loadError && <p className={styles.listState} role="alert">{loadError} <button type="button" onClick={() => {
          setLoadError(""); setListAttempt(value => value + 1);
        }}>重试</button></p>}
        <div className={styles.drawerPanel} id="home-chat-deals-panel" role="tabpanel" aria-labelledby="home-chat-deals-tab" hidden={tab !== "deals"}>
          <div className={styles.chatSearch}>
            <Icon name="search" size={17} />
            <input type="search" aria-label="搜索商机对话" placeholder="搜索商机对话"
              value={dealQuery} onChange={event => setDealQuery(event.target.value)} />
          </div>
          {(!search || matchingActions.length > 0 || !tasks || errors.deals) && <section className={styles.drawerSection}>
            <h3>需处理 {matchingActions.length > 0 && <span>{matchingActions.length}</span>}</h3>
            {(errors.deals) && <p role="alert">{errors.deals} <button type="button" onClick={retry}>重试</button></p>}
            {!tasks && <p role="status">正在读取待办…</p>}
            {tasks && !search && !otherActions.length && !errors.deals && <p>目前没有待办。</p>}
            <DealChatRows rows={matchingActions} selected={dealId} onOpen={openDeal} />
          </section>}
          {errors.schedule && <p className={styles.listState} role="alert">{errors.schedule} <button type="button" onClick={retry}>重试</button></p>}
          {delivery.length > 0 && <section className={styles.drawerSection}>
            <h3>需交付 <span>{delivery.length}</span></h3>
            <DealChatRows rows={delivery} selected={dealId} onOpen={openDeal} />
          </section>}
          {waiting.length > 0 && <section className={styles.drawerSection}>
            <h3>等待后续</h3>
            <DealChatRows rows={waiting} selected={dealId} onOpen={openDeal} />
          </section>}
          {noMatches && <p className={styles.listState} role="status">没有匹配的商机对话。</p>}
          {closed.length > 0 && <details className={styles.drawerSection} open={search ? true : undefined}>
            <summary>已结束 <span>{closed.length}</span></summary>
            <DealChatRows rows={closed} selected={dealId} onOpen={openDeal} />
          </details>}
        </div>
        <div className={styles.drawerSection} id="home-chat-other-panel" role="tabpanel" aria-labelledby="home-chat-other-tab" hidden={tab !== "other"}>
          <div className={styles.chatSearch}>
            <Icon name="search" size={17} />
            <input type="search" aria-label="搜索其他对话" placeholder="搜索其他对话"
              value={otherQuery} onChange={event => setOtherQuery(event.target.value)} />
          </div>
          {!otherChats && !loadError && <p role="status">正在加载对话…</p>}
          {visibleOtherChats?.length === 0 && <p role="status">{otherSearch ? "没有匹配的其他对话。" : "暂无其他对话。"}</p>}
          {visibleOtherChats && visibleOtherChats.length > 0 && <ul>{visibleOtherChats.map(chat => <li className={styles.otherRow} key={chat.id}>
            <button type="button" className={styles.row} disabled={deleting} aria-current={chat.id === savedId || undefined}
              onClick={() => openSaved(chat)}>
              <span className={styles.chatIcon}><ChatMascot /></span><strong>{chat.title}</strong>
            </button>
            <button type="button" className={styles.renameChat} aria-label={`编辑对话名称「${chat.title}」`}
              disabled={deleting} onClick={() => setRenameTarget(chat)}><Icon name="pencil" size={17} /></button>
            <button type="button" className={styles.deleteChat} aria-label={`删除对话「${chat.title}」`}
              disabled={deleting} onClick={event => {
                deleteTrigger.current = event.currentTarget;
                setDeleteError("");
                setDeleteTarget(chat);
              }}><Icon name="trash" size={17} /></button>
          </li>)}</ul>}
          {deleteTarget && <div ref={deletePrompt} className={styles.deletePrompt} role="group" aria-label="确认删除对话">
            <p>删除「{deleteTarget.title}」？</p>
            {deleteError && <p role="alert">{deleteError}</p>}
            <div>
              <button type="button" disabled={deleting} onClick={cancelDelete}>取消</button>
              <button type="button" disabled={deleting} onClick={() => void removeChat()}>{deleting ? "正在删除…" : "删除"}</button>
            </div>
          </div>}
        </div>
      </div>
    </dialog>
    </div>
    {renameTarget && <ChatTitleDialog target={renameTarget} onClose={() => setRenameTarget(null)}
      onSave={chat => {
        setRenamed(chat);
        setChats(current => current?.map(item => item.id === chat.id ? { ...item, title: chat.title } : item) ?? null);
      }} />}
    {mobileDetailsOpen && overviewOpen && dealId && <DealOverviewDialog key={guest ? dealId : overviewOpen.sequence} id={dealId}
      request={guest || overviewOpen.section !== "delivery" ? overviewOpen : { ...overviewOpen, section: undefined }}
      initialStage={guest ? (visibleStage?.dealId === dealId ? visibleStage.stage : workflowStage) : undefined}
      initialRelease={deliveryRelease?.dealId === dealId ? deliveryRelease.number : workflowRelease}
      onStageChange={showStage} onWorkflowPending={setWorkflowPending} incomingProof={buyerProof}
      onSelectRelease={number => setDeliveryRelease({ dealId, number })}
      onClose={() => {
        setOverviewOpen(null);
        if (restoreDetailsFocus.current) {
          restoreDetailsFocus.current = false;
          requestAnimationFrame(() => detailsToggle.current?.focus({ preventScroll: true }));
        }
      }} />}
  </div>;
}
