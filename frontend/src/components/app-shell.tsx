"use client";

import { activeAgentChat, agentChatScope } from "@/lib/agent-chat-memory";

import Image from "next/image";
import Link from "./workspace-link";
import { usePathname, useRouter } from "next/navigation";
import { Fragment, createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { ApiError, getApiSource, productApi } from "@/lib/product-api/client";
import { getReadCacheScope, subscribeReadCacheScope } from "@/lib/product-api/read-cache";
import { isGuestPreviewPath, workspaceHref } from "@/lib/guest-preview";
import type { Session } from "@/lib/product-api/types";
import { Button, Icon } from "@/components/ui";
import { FeishuNavbar } from "./feishu-navbar";
import { AuthLoading } from "./auth-loading";
import { useNavigationState } from "@/components/navigation-state";

type SessionState = {
  session: Session | null;
  loading: boolean;
  error: string | null;
  source: "fixtures" | "backend" | null;
  retry: () => void;
};

// Keep the last verified identity while another page revalidates the session.
let previousSession: Omit<SessionState, "retry"> | null = null;

const SessionContext = createContext<SessionState>({ session: null, loading: true, error: null, source: null, retry: () => undefined });

export function useSession() {
  return useContext(SessionContext);
}

const navItems = [
  { href: "/twins", label: "商机分身", icon: "briefcase" },
  { href: "/schedule", label: "交付排程", icon: "calendar" },
  { href: "/companies", label: "业务伙伴", icon: "building" },
  { href: "/knowledge", label: "我们公司", icon: "users" },
  { href: "/compliance", label: "全球合规", icon: "globe" },
] as const;

function matchesPath(pathname: string, href: string) {
  if (href === "/") return pathname === "/";
  return href === "/twins" ? pathname === "/twins" || pathname.startsWith("/twins/") : pathname === href || pathname.startsWith(`${href}/`);
}

function DealResetButton({ workspaceName, demo }: { workspaceName: string; demo: boolean }) {
  const resetConfirmation = demo ? "清空新增数据" : "清空工作区数据";
  const dialog = useRef<HTMLDialogElement>(null);
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingFiles, setPendingFiles] = useState(0);
  const [pendingCalendar, setPendingCalendar] = useState(0);
  const cleanupPending = pendingFiles + pendingCalendar > 0;

  async function submit() {
    if (busy || (!cleanupPending && confirmation !== resetConfirmation)) return;
    setBusy(true);
    setError(null);
    try {
      const reset = demo ? productApi.resetDemo : productApi.resetWorkspace;
      const result = await reset(cleanupPending);
      if (result.pending_files === 0 && !result.pending_calendar) {
        window.location.replace(demo ? "/twins" : "/knowledge");
        return;
      }
      setPendingFiles(result.pending_files);
      setPendingCalendar(result.pending_calendar ?? 0);
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "清空失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  return <>
    <Button tone="danger" className="shrink-0 text-xs" onClick={() => dialog.current?.showModal()}>
      {resetConfirmation}
    </Button>
    <dialog
      ref={dialog}
      aria-labelledby="deal-reset-title"
      aria-describedby="deal-reset-description"
      className="m-auto w-[calc(100%_-_2rem)] max-w-md rounded-2xl border border-white/15 bg-[#0b1e20] p-6 text-slate-100 backdrop:bg-black/65"
      onCancel={(event) => { if (busy) event.preventDefault(); }}
      onClose={() => { setConfirmation(""); setError(null); }}
    >
      <form onSubmit={(event) => { event.preventDefault(); void submit(); }} className="space-y-4">
        <h2 id="deal-reset-title" className="text-lg font-semibold">{cleanupPending ? "正在清理附件和日历" : `${resetConfirmation}？`}</h2>
        <p id="deal-reset-description" className="text-sm leading-6 text-slate-300">
          {cleanupPending
            ? `还有 ${pendingFiles} 个附件及 ${pendingCalendar} 个飞书日历预约待清理。`
            : demo
              ? "恢复预置商机、原始排程、PDF 和已保存的商机对话。清除新增的商机、附件、网站对话和日历预约。飞书里的消息仍保留。"
              : `将永久清空「${workspaceName}」的公司档案、产品、文件、商机、排程及本工作区发现的合规规则，并清理系统创建的飞书日历预约。成员、飞书连接、聊天记录及默认合规规则会保留。`}
        </p>
        {!cleanupPending ? <label className="block text-sm">
          输入「{resetConfirmation}」确认
          <input
            autoComplete="off"
            value={confirmation}
            disabled={busy}
            onChange={(event) => setConfirmation(event.target.value)}
            className="mt-2 block w-full rounded-lg border border-white/15 bg-black/20 px-3 py-2 text-slate-100"
          />
        </label> : null}
        {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" tone="quiet" disabled={busy} onClick={() => dialog.current?.close()}>取消</Button>
          <Button type="submit" tone="danger" disabled={busy || (!cleanupPending && confirmation !== resetConfirmation)}>
            {busy ? "正在清理…" : cleanupPending ? "检查并重试清理" : demo ? "清空新增数据" : "永久删除"}
          </Button>
        </div>
      </form>
    </dialog>
  </>;
}

export function WorkspaceShell(props: { children: ReactNode; active?: string; eyebrow?: string; title?: string; description?: string; backHref?: string; backLabel?: string; variant?: "twin-detail"; enabled?: boolean }) {
  const { children, active, title, description, backHref, backLabel, variant, enabled = true } = props;
  const compactTwin = variant === "twin-detail";
  const cacheScope = useSyncExternalStore(subscribeReadCacheScope, getReadCacheScope, () => null);
  const [identityLost, setIdentityLost] = useState(false);
  const pathname = usePathname();
  const guest = isGuestPreviewPath(pathname);
  const router = useRouter();
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const { pinned, setPinned, resetHome } = useNavigationState();
  const [navigationHovered, setNavigationHovered] = useState(false);
  const [navigationFocused, setNavigationFocused] = useState(false);
  const navigationExpanded = pinned || navigationHovered || navigationFocused;
  const navigationMode = pinned ? "pinned" : navigationExpanded ? "preview" : "collapsed";

  function toggleNavigation() {
    setPinned(value => !value);
    setNavigationHovered(false);
    setNavigationFocused(false);
  }

  function navigate() {
    setNavigationHovered(false);
    setNavigationFocused(false);
    if (window.matchMedia("(max-width: 700px)").matches) setPinned(false);
  }
  const [state, setState] = useState<Omit<SessionState, "retry">>(() => previousSession?.session && Date.parse(previousSession.session.expires_at) > Date.now() ? previousSession : { session: null, loading: true, error: null, source: null });

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    productApi.getSession().then((session) => {
      if (!cancelled) {
        previousSession = { session, loading: false, error: null, source: getApiSource() };
        setState(previousSession);
      }
    }).catch((error: unknown) => {
      if (cancelled) return;
      if (error instanceof ApiError && error.status === 401) {
        previousSession = null;
        setState({ session: null, loading: false, error: null, source: getApiSource() });
        const search = new URLSearchParams(window.location.search);
        const finding = search.get("finding");
        let returnTo = pathname;
        if (pathname === "/") {
          const key = search.has("deal") ? "deal" : "chat";
          const thread = search.get(key);
          if (thread && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(thread)) returnTo += `?${key}=${thread}`;
        } else if (/^\/twins\/[a-z0-9-]+$/i.test(pathname)) {
          const view = search.get("view");
          if (["upload", "trade", "evidence", "delivery", "requirements"].includes(view ?? "")) returnTo += `?view=${view}`;
          else if (finding && /^[a-z0-9_-]{1,120}$/i.test(finding)) returnTo += `?finding=${finding}`;
          else {
            const company = search.get("from_company");
            if (company && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(company)) returnTo += `?from_company=${company}`;
          }
        }
        router.replace(`/sign-in?return_to=${encodeURIComponent(returnTo)}`);
        return;
      }
      const message = error instanceof ApiError ? error.message : "登录状态暂时不可用，请重试。";
      setState(current => ({ ...current, loading: false, error: message, source: getApiSource() }));
    });
    return () => { cancelled = true; };
  }, [attempt, pathname, router, enabled]);

  useEffect(() => {
    let previousScope = getReadCacheScope();
    return subscribeReadCacheScope(() => {
      const nextScope = getReadCacheScope();
      if (previousScope !== null && nextScope === null) {
        previousSession = null;
        setIdentityLost(true);
        setState({ session: null, loading: false, error: null, source: getApiSource() });
        if (enabled) router.replace(`/sign-in?return_to=${encodeURIComponent(pathname + window.location.search)}`);
      }
      previousScope = nextScope;
    });
  }, [enabled, pathname, router]);

  useEffect(() => {
    const timer = window.setTimeout(() => setMenuOpen(false), 0);
    return () => window.clearTimeout(timer);
  }, [pathname]);

  useEffect(() => {
    if (!menuOpen || !enabled) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    }
    function onPointerDown(event: PointerEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [menuOpen, enabled]);

  const context = useMemo(() => ({ ...state, retry: () => setAttempt((value) => value + 1) }), [state]);
  const activeHref = active ?? pathname;

  async function logout() {
    setMenuOpen(false);
    try {
      await productApi.logout();
      previousSession = null;
      router.push("/sign-in");
    } catch (error: unknown) {
      if (error instanceof ApiError && error.status === 401) {
        previousSession = null;
        router.push("/sign-in");
        return;
      }
      const message = error instanceof ApiError ? error.message : "退出登录暂时失败，请重试。";
      setState((current) => ({ ...current, error: message }));
    }
  }

  const publicAuthRoute = pathname === "/sign-in" || pathname === "/sign-in/recover";
  if (publicAuthRoute || !state.session || identityLost) {
    const message = identityLost || publicAuthRoute
      ? "登录状态已失效，请重新登录。"
      : state.error ?? "暂时无法确认登录状态，请重试。";
    return (
      <SessionContext.Provider value={context}>
        <main className="app-noise grid min-h-screen place-items-center px-5 py-12" aria-busy={state.loading}>
          {state.loading ? <AuthLoading /> : <section className="signal-inset w-full max-w-md rounded-2xl p-6 text-center">
            <p role="alert" aria-live="assertive">{message}</p>
            {!state.loading && !identityLost && !publicAuthRoute ? <Button tone="quiet" className="mt-4" onClick={context.retry}>重试</Button> : null}
            {!state.loading || identityLost || publicAuthRoute ? <Link href="/sign-in" className="mt-4 inline-block">进入登录</Link> : null}
          </section>}
        </main>
      </SessionContext.Provider>
    );
  }

  return (
    <SessionContext.Provider value={context}>
      <div data-page={activeHref} data-navigation={navigationMode} className={`product-theme signal-app ${compactTwin ? "twin-detail-shell" : ""}`}>
        <aside className={`workspace-rail ${navigationExpanded ? "rail-expanded" : ""}`} aria-label="工作区导航"
          onPointerEnter={event => {
            if (event.pointerType === "mouse" && window.matchMedia("(min-width: 701px) and (hover: hover) and (pointer: fine)").matches) setNavigationHovered(true);
          }}
          onPointerLeave={() => setNavigationHovered(false)}
          onFocusCapture={event => {
            if (event.target.matches(":focus-visible")) setNavigationFocused(true);
          }}
          onBlurCapture={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) setNavigationFocused(false);
          }}
          onKeyDown={event => {
            if (event.key === "Escape" && !menuOpen && !pinned) {
              event.currentTarget.querySelector<HTMLButtonElement>(".rail-menu")?.focus();
              setNavigationHovered(false);
              setNavigationFocused(false);
            }
          }}>

          <button type="button" className="rail-menu" aria-label={pinned ? "收起导航" : navigationExpanded ? "固定导航" : "展开导航"} aria-expanded={navigationExpanded} aria-pressed={pinned} onClick={toggleNavigation}><Icon name="menu" size={23} /></button>
          <Link href="/" prefetch={false} className="rail-brand" aria-label="知球" title="知球" aria-current={activeHref === "/" ? "page" : undefined} onClick={navigate} onNavigate={event => {
            const previous = state.session && activeAgentChat.get(agentChatScope(state.session));
            if (previous) {
              event.preventDefault();
              router.push(workspaceHref(previous, guest), { scroll: false });
            } else resetHome();
          }}>
            <Image src="/artwork/navbar-dog-front-144.webp" width={48} height={48} alt="" unoptimized />
            <span className="rail-label rail-brand-name">知球</span>
          </Link>
          <nav className="rail-navigation" aria-label="主导航">
            {navItems.map(item => {
              const selected = matchesPath(pathname, item.href) || matchesPath(activeHref, item.href);
              return <Link key={item.href} href={item.href} prefetch={false} className="rail-link" aria-label={item.label} title={item.label} aria-current={selected ? "page" : undefined} onClick={navigate}><Icon name={item.icon} size={23} stroke={1.4} /><span className="rail-label">{item.label}</span></Link>;
            })}
          </nav>
          <div className="rail-account" ref={menuRef}>
            {!guest && state.session && state.source === "backend" && <FeishuNavbar role={state.session.role} />}
            {guest ? <a href="/sign-in" className="rail-avatar !text-xs" aria-label="登录" title="登录">登录</a> : state.session ? <>
              <button ref={menuButtonRef} type="button" className="rail-avatar" aria-label="用户菜单" aria-haspopup="menu" aria-expanded={menuOpen} aria-controls="workspace-user-menu" onClick={() => setMenuOpen(open => !open)}>{state.session.user.display_name.slice(0,1)}</button>
              <div id="workspace-user-menu" role="menu" aria-label="用户菜单" data-open={menuOpen} aria-hidden={!menuOpen} inert={!menuOpen} className="motion-menu workspace-account-menu">
                <div className="account-identity"><p>{state.session.user.display_name}</p><p>{state.session.workspace.name}</p></div>
                <Link href="/files" prefetch={false} role="menuitem"><Icon name="file" size={17} />文件</Link>
                <Link href="/settings" prefetch={false} role="menuitem"><Icon name="sliders" size={17} />工作区设置</Link>
                <button type="button" role="menuitem" onClick={() => void logout()}><Icon name="logout" size={17} />退出登录</button>
                {state.session.role === "owner" && state.source === "backend" ? <DealResetButton key={state.session.workspace.id} workspaceName={state.session.workspace.name} demo={state.session.capabilities.includes("demo_reset")} /> : null}
              </div>
            </> : state.loading ? <span className="rail-avatar" role="status" aria-label="正在确认登录状态"><Icon name="user" size={21} /></span> : <Link href="/sign-in" className="rail-avatar" aria-label="登录" title="登录"><Icon name="user" size={21} /></Link>}
          </div>
        </aside>
        {state.error ? <div className="workspace-error"><div role="alert" className="signal-inset flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"><span className="flex items-center gap-2"><Icon name="warning" size={17} />{state.error}</span><div className="flex items-center gap-2"><Button tone="quiet" onClick={context.retry}><Icon name="refresh" size={14} />重试</Button><Link href="/sign-in">查看登录入口</Link></div></div></div> : null}
        <main className="signal-main">
          {backHref ? <Link href={backHref} prefetch={false} className="workspace-back"><span className="rotate-180"><Icon name="chevron" size={17} /></span>{backLabel ?? "返回"}</Link> : null}
          {title ? <div className="signal-page-heading"><div><h1>{title}</h1>{description ? <p>{description}</p> : null}</div></div> : null}
          <Fragment key={cacheScope ?? "unverified"}>{identityLost ? null : children}</Fragment>
        </main>
      </div>
    </SessionContext.Provider>
  );
}
