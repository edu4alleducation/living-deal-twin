"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { ApiError, getApiSource, productApi } from "@/lib/product-api/client";
import type { Session } from "@/lib/product-api/types";
import { WorkspaceAtmosphere } from "@/components/intelligence-art";
import { Button, Icon, LogoMark } from "@/components/ui";

type SessionState = {
  session: Session | null;
  loading: boolean;
  error: string | null;
  source: "fixtures" | "backend" | null;
  retry: () => void;
};

const SessionContext = createContext<SessionState>({ session: null, loading: true, error: null, source: null, retry: () => undefined });

export function useSession() {
  return useContext(SessionContext);
}

const navItems = [
  { href: "/twins", label: "商机分身", icon: "grid" },
  { href: "/companies", label: "公司", icon: "building" },
  { href: "/knowledge", label: "我们公司", icon: "building" },
] as const;

function matchesPath(pathname: string, href: string) {
  return href === "/twins" ? pathname === "/twins" || pathname.startsWith("/twins/") : pathname === href || pathname.startsWith(`${href}/`);
}

export function WorkspaceShell(props: { children: ReactNode; active?: string; eyebrow?: string; title?: string; description?: string; backHref?: string; backLabel?: string; variant?: "twin-detail" }) {
  const { children, active, title, description, backHref, backLabel, variant } = props;
  const compactTwin = variant === "twin-detail";
  const pathname = usePathname();
  const router = useRouter();
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [state, setState] = useState<Omit<SessionState, "retry">>({ session: null, loading: true, error: null, source: null });

  useEffect(() => {
    let cancelled = false;
    productApi.getSession().then((session) => {
      if (!cancelled) setState({ session, loading: false, error: null, source: getApiSource() });
    }).catch((error: unknown) => {
      if (cancelled) return;
      if (error instanceof ApiError && error.status === 401 && getApiSource() === "backend") {
        router.replace(`/sign-in?return_to=${encodeURIComponent(pathname)}`);
        return;
      }
      const message = error instanceof ApiError ? error.message : "登录状态暂时不可用，请重试。";
      setState({ session: null, loading: false, error: message, source: getApiSource() });
    });
    return () => { cancelled = true; };
  }, [attempt, pathname, router]);

  useEffect(() => {
    const timer = window.setTimeout(() => setMenuOpen(false), 0);
    return () => window.clearTimeout(timer);
  }, [pathname]);

  useEffect(() => {
    if (!menuOpen) return;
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
  }, [menuOpen]);

  const context = useMemo(() => ({ ...state, retry: () => setAttempt((value) => value + 1) }), [state]);
  const activeHref = active ?? pathname;
  const showFixtureIndicator = state.source === "fixtures";
  const visualWorkspace = matchesPath(pathname, "/twins") || pathname === "/knowledge" || pathname.startsWith("/companies");

  async function logout() {
    setMenuOpen(false);
    try {
      await productApi.logout();
      router.push("/sign-in");
    } catch (error: unknown) {
      if (error instanceof ApiError && error.status === 401) {
        router.push("/sign-in");
        return;
      }
      const message = error instanceof ApiError ? error.message : "退出登录暂时失败，请重试。";
      setState((current) => ({ ...current, error: message }));
    }
  }

  return (
    <SessionContext.Provider value={context}>
      <div className={`app-noise min-h-screen text-slate-100 ${visualWorkspace ? "product-theme signal-app" : ""} ${compactTwin ? "twin-detail-shell" : ""}`}>
        {visualWorkspace && !pathname.startsWith("/twins/") ? <WorkspaceAtmosphere className="signal-backdrop" lowerGlobe={pathname === "/companies"} /> : null}
        <header className={`sticky top-0 z-30 border-b border-white/[0.12] backdrop-blur-xl ${compactTwin ? "bg-[#0b1011]/95" : "bg-[#071315]/90"}`}>
          <div className={`mx-auto flex min-h-[4.2rem] items-center gap-5 ${compactTwin ? "max-w-[1800px] px-4 sm:px-7 lg:px-[3.2vw]" : "max-w-[1480px] px-5 sm:px-7 lg:px-10"}`}>
            <Link href="/twins" className="flex shrink-0 items-center gap-3" aria-label="返回商机分身">
              <LogoMark />
              <span className="hidden leading-tight sm:block"><span className="block text-sm font-semibold tracking-[0.08em] text-white">商机分身</span><span className="mt-0.5 block text-[10px] tracking-[0.14em] text-slate-500">LIVING DEAL TWIN</span></span>
            </Link>
            <div className="hidden h-7 w-px bg-white/10 md:block" />
            <nav className="hidden items-center gap-1 md:flex" aria-label="主导航">
              {navItems.map((item) => {
                const selected = matchesPath(pathname, item.href) || matchesPath(activeHref, item.href);
                return <Link key={item.href} href={item.href} aria-current={selected ? "page" : undefined} className={`group flex items-center gap-2 rounded-xl px-3 py-2 text-xs transition signal-nav-item`}><Icon name={item.icon} size={15} stroke={selected ? 1.9 : 1.6} /><span>{item.label}</span></Link>;
              })}
            </nav>
            <div className="ml-auto flex items-center gap-2">
              {showFixtureIndicator ? <span className="rounded-full border border-amber-200/15 bg-amber-300/7 px-2.5 py-1.5 text-[10px] text-amber-100/80" title="本地样例使用预设解析结果，尚未连接真实业务服务">本地样例</span> : null}
              <div className="relative" ref={menuRef}>
              {state.session ? <>
                <button ref={menuButtonRef} type="button" className="flex min-h-9 items-center gap-2 rounded-xl border border-white/10 bg-white/[0.035] px-2.5 py-1.5 text-left transition hover:border-teal-200/25 hover:bg-white/[0.07]" aria-label="用户菜单" aria-haspopup="menu" aria-expanded={menuOpen} aria-controls="workspace-user-menu" onClick={() => setMenuOpen((open) => !open)}>
                  <span className="grid size-7 shrink-0 place-items-center rounded-full bg-teal-300/12 text-xs font-semibold text-teal-100">{state.session.user.display_name.slice(0, 1)}</span>
                  <span className="hidden max-w-28 truncate text-xs font-medium text-slate-200 sm:block">{state.session.user.display_name}</span>
                  <span className={`transition ${menuOpen ? "-rotate-90" : "rotate-90"}`}><Icon name="chevron" size={13} /></span>
                </button>
                <div id="workspace-user-menu" role="menu" aria-label="用户菜单" data-open={menuOpen} aria-hidden={!menuOpen} inert={!menuOpen} className="motion-menu absolute right-0 top-[calc(100%+0.55rem)] w-52 rounded-2xl border border-white/[0.1] bg-[#0b1e20] p-1.5 shadow-[0_22px_60px_rgb(0_0_0_/_0.34)]">
                  <div className="border-b border-white/[0.07] px-3 py-2.5"><p className="truncate text-xs font-semibold text-slate-100">{state.session.user.display_name}</p><p className="mt-1 text-[11px] text-slate-500">{state.session.workspace.name}</p></div>
                  <Link href="/settings" role="menuitem" className="mt-1 flex items-center gap-2 rounded-xl px-3 py-2.5 text-xs text-slate-300 transition hover:bg-white/[0.07] hover:text-teal-50"><Icon name="sliders" size={14} />工作区设置</Link>
                  <button type="button" role="menuitem" onClick={() => void logout()} className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-xs text-slate-400 transition hover:bg-rose-300/10 hover:text-rose-100"><Icon name="logout" size={14} />退出登录</button>
                </div>
              </> : <Link href="/sign-in" className="rounded-xl border border-white/10 bg-white/[0.035] px-3 py-2 text-xs text-slate-300 transition hover:border-teal-200/25 hover:text-teal-50">登录</Link>}
              </div>
            </div>
          </div>
          <nav className="mx-auto flex max-w-[1480px] gap-1 overflow-x-auto border-t border-white/[0.05] px-5 py-2 md:hidden sm:px-7" aria-label="移动端主导航">
            {navItems.map((item) => { const selected = matchesPath(pathname, item.href); return <Link key={item.href} href={item.href} aria-current={selected ? "page" : undefined} className={`signal-nav-item flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs ${selected ? "bg-white/[0.08] text-teal-100" : "text-slate-400"}`}><Icon name={item.icon} size={14} />{item.label}</Link>; })}
          </nav>
        </header>

        {state.error ? <div className="mx-auto max-w-[1480px] px-5 pt-4 sm:px-7 lg:px-10"><div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200/15 bg-amber-300/7 px-4 py-3 text-xs text-amber-100"><span className="flex items-center gap-2"><Icon name="warning" size={15} />{state.error}</span><div className="flex items-center gap-2"><Button tone="quiet" className="min-h-8 px-2.5 py-1.5 text-[11px]" onClick={context.retry}><Icon name="refresh" size={13} />重试</Button><Link href="/sign-in" className="rounded-lg px-2.5 py-1.5 text-[11px] text-amber-100/80 hover:bg-white/5">查看登录入口</Link></div></div></div> : null}

        <main className={`signal-main mx-auto ${compactTwin ? "max-w-[1800px] px-4 pb-14 pt-2 sm:px-7 lg:px-[3.2vw]" : "max-w-[1480px] px-5 pb-20 pt-7 sm:px-7 lg:px-10 lg:pt-10"}`}>
          {backHref ? <Link href={backHref} className="mb-6 inline-flex items-center gap-1.5 text-xs text-slate-500 transition hover:text-teal-100"><span className="rotate-180"><Icon name="arrow" size={14} /></span>{backLabel ?? "返回"}</Link> : null}
          {title ? <div className="signal-page-heading"><div><h1>{title}</h1>{description ? <p>{description}</p> : null}</div></div> : null}
          {children}
        </main>
      </div>
    </SessionContext.Provider>
  );
}
