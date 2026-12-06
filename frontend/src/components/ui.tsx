import type { ButtonHTMLAttributes, ReactElement, ReactNode } from "react";

export type Tone = "good" | "warn" | "muted" | "bad" | "teal";

export function StatusPill({ children, tone = "muted", dot = false }: { children: ReactNode; tone?: Tone; dot?: boolean }) {
  return <span data-tone={tone} className="product-status">{dot ? <span className="size-1.5 rounded-full bg-current opacity-80" /> : null}{children}</span>;
}

export function Button({ className = "", tone = "default", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: "default" | "quiet" | "danger" }): ReactElement {
  return <button data-tone={tone} className={`product-button disabled:cursor-not-allowed ${className}`} {...props} />;
}

export function Icon({ name, size = 18, stroke = 1.7 }: { name: string; size?: number; stroke?: number }) {
  const common = { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: stroke, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  switch (name) {
    case "home": return <svg {...common}><path d="m3 10 9-7 9 7v11h-7v-7h-4v7H3Z" /></svg>;
    case "menu": return <svg {...common}><path d="M3 5h18M3 12h18M3 19h18" /></svg>;
    case "briefcase": return <svg {...common}><rect x="3" y="7" width="18" height="14" rx="1" /><path d="M8 7V4h8v3M3 12l9 3 9-3M10 14h4" /></svg>;
    case "users": return <svg {...common}><circle cx="10" cy="8" r="4" /><path d="M2 22v-3a8 8 0 0 1 16 0v3M17 5a4 4 0 0 1 0 7M19 15a7 7 0 0 1 3 6" /></svg>;
    case "globe": return <svg {...common}><circle cx="12" cy="12" r="9" /><ellipse cx="12" cy="12" rx="4" ry="9" /><path d="M3 12h18M5 6.5a18 18 0 0 0 14 0M5 17.5a18 18 0 0 1 14 0" /></svg>;
    case "calendar": return <svg {...common}><rect x="3" y="5" width="18" height="16" rx="1" /><path d="M7 2v6M17 2v6M3 11h18M7 15h3M14 15h3M7 18h3" /></svg>;
    case "cube": return <svg {...common}><path d="m12 2 10 5v10l-10 5L2 17V7Z M2 7l10 5 10-5M12 12v10" /></svg>;
    case "spark": return <svg {...common}><path d="m12 2 1.6 6.4L20 10l-6.4 1.6L12 18l-1.6-6.4L4 10l6.4-1.6L12 2Z" /><path d="m19 16 .7 2.3L22 19l-2.3.7L19 22l-.7-2.3L16 19l2.3-.7L19 16Z" /></svg>;
    case "paper-plane": return <svg {...common}><path d="m22 3-7 18-4.3-7.7L3 9l19-6ZM22 3 10.7 13.3" /></svg>;
    case "arrow": return <svg {...common}><path d="M5 12h13" /><path d="m13 6 6 6-6 6" /></svg>;
    case "chevron": return <svg {...common}><path d="m9 18 6-6-6-6" /></svg>;
    case "search": return <svg {...common}><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 5 5" /></svg>;
    case "sliders": return <svg {...common}><path d="M4 6h16M4 12h16M4 18h16" /><circle cx="8" cy="6" r="2" /><circle cx="15" cy="12" r="2" /><circle cx="11" cy="18" r="2" /></svg>;
    case "grid": return <svg {...common}><rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" /><rect x="4" y="14" width="6" height="6" rx="1" /><rect x="14" y="14" width="6" height="6" rx="1" /></svg>;
    case "target": return <svg {...common}><circle cx="10.5" cy="13.5" r="7" /><circle cx="10.5" cy="13.5" r="2.75" /><path d="m10.5 13.5 8-8M15.5 5.5h3v3M21 3h-3l-2.5 2.5M21 3v3l-2.5 2.5" /></svg>;
    case "layers": return <svg {...common}><path d="m12 3 10 5-10 5L2 8zM2 13l10 5 10-5M2 18l10 5 10-5" /></svg>;
    case "factory": return <svg {...common}><path d="M3 21V11l6-3v5l6-3V3h4l1 18H3ZM2 21h20M7 17v4M11 16v5M16 16v5" /></svg>;
    case "location": return <svg {...common}><path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="3" /></svg>;
    case "network": return <svg {...common}><circle cx="12" cy="5" r="3" /><circle cx="5" cy="19" r="3" /><circle cx="19" cy="19" r="3" /><path d="M12 8v4M5 16v-4h14v4" /></svg>;
    case "building": return <svg {...common}><path d="M4 21V5a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v16" /><path d="M2 21h20M8 8h2M13 8h2M8 12h2M13 12h2M8 16h2M13 16h2" /><path d="M9 21v-3h4v3" /></svg>;
    case "link": return <svg {...common}><path d="M10 13a5 5 0 0 0 7.1.1l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1" /><path d="M14 11a5 5 0 0 0-7.1-.1l-2 2a5 5 0 0 0 7.1 7.1l1.1-1.1" /></svg>;
    case "logout": return <svg {...common}><path d="M10 5H5a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h5" /><path d="m15 8 4 4-4 4M19 12H9" /></svg>;
    case "external": return <svg {...common}><path d="M14 4h6v6M20 4l-9 9" /><path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5" /></svg>;
    case "file": return <svg {...common}><path d="M6 3h8l4 4v14H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" /><path d="M14 3v5h5M8 13h8M8 17h6" /></svg>;
    case "upload": return <svg {...common}><path d="M12 16V4M8 8l4-4 4 4" /><path d="M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" /></svg>;
    case "check": return <svg {...common}><path d="m5 12 4 4L19 6" /></svg>;
    case "warning": return <svg {...common}><path d="M12 3 2.7 20a1 1 0 0 0 .9 1.5h16.8a1 1 0 0 0 .9-1.5L12 3Z" /><path d="M12 9v4M12 17h.01" /></svg>;
    case "clock": return <svg {...common}><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5l3 2" /></svg>;
    case "activity": return <svg {...common}><path d="M3 12h4l2-6 4 12 2-6h6" /></svg>;
    case "shield": return <svg {...common}><path d="M12 3 19 6v5c0 4.5-2.7 7.9-7 10-4.3-2.1-7-5.5-7-10V6l7-3Z" /><path d="m9 12 2 2 4-4" /></svg>;
    case "user": return <svg {...common}><circle cx="12" cy="8" r="3" /><path d="M5 20a7 7 0 0 1 14 0" /></svg>;
    case "plus": return <svg {...common}><path d="M12 5v14M5 12h14" /></svg>;
    case "edit": return <svg {...common}><path d="m4 16-.8 4.8L8 20l11.2-11.2a2.1 2.1 0 0 0-3-3L5 17Z" /><path d="m14 7 3 3" /></svg>;
    case "pencil": return <svg {...common}><path d="m3 17 10.5-10.5 4 4L7 21H3zM13.5 6.5 16 4a2.8 2.8 0 0 1 4 4l-2.5 2.5M3 17l4 4" /></svg>;
    case "refresh": return <svg {...common}><path d="M20 11a8 8 0 0 0-14.7-4.2L3 9" /><path d="M3 4v5h5M4 13a8 8 0 0 0 14.7 4.2L21 15" /><path d="M21 20v-5h-5" /></svg>;
    case "trash": return <svg {...common}><path d="M4 6h16M9 6V3h6v3m3 0-1 15H7L6 6m4 4v7m4-7v7" /></svg>;
    case "close": return <svg {...common}><path d="m6 6 12 12M18 6 6 18" /></svg>;
    case "quote": return <svg {...common}><path d="M6 11h5v6H6a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2ZM13 11h5v6h-5a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2ZM6 11a5 5 0 0 1 5-5M13 11a5 5 0 0 1 5-5" /></svg>;
    case "message": return <svg {...common}><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H5l1.3-3.4A7.5 7.5 0 1 1 20 11.5Z" /><path d="M9 10h6m-6 3h4" /></svg>;
    default: return <svg {...common}><circle cx="12" cy="12" r="8" /><path d="M12 8v4M12 16h.01" /></svg>;
  }
}

export function LogoMark() {
  return <span className="logo-mark" aria-hidden="true"><span lang="zh-CN" className="relative block size-7 text-[26px] leading-none font-semibold"><span className="absolute inset-0 grid place-items-center [clip-path:inset(0_50%_0_0)]">分</span><span className="absolute inset-0 grid -scale-x-100 place-items-center [clip-path:inset(0_50%_0_0)]">分</span></span></span>;
}

export function SectionHeading({ eyebrow, title, description, action }: { eyebrow?: string; title: string; description?: string; action?: ReactNode }) {
  return <div className="flex flex-wrap items-end justify-between gap-4"><div>{eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}<h2 className="mt-1.5 text-xl font-semibold tracking-[-0.02em] text-white sm:text-2xl">{title}</h2>{description ? <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">{description}</p> : null}</div>{action}</div>;
}

export function EmptyState({ icon = "spark", title, description, action }: { icon?: string; title: string; description: string; action?: ReactNode }) {
  return <div className="subtle-panel flex min-h-52 flex-col items-center justify-center rounded-2xl px-6 py-10 text-center"><div className="grid size-11 place-items-center rounded-2xl border border-teal-200/15 bg-teal-300/8 text-teal-200"><Icon name={icon} size={20} /></div><h3 className="mt-4 text-sm font-semibold text-white">{title}</h3><p className="mt-2 max-w-sm text-sm leading-6 text-slate-400">{description}</p>{action ? <div className="mt-5">{action}</div> : null}</div>;
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return <div className="subtle-panel flex min-h-48 flex-col items-center justify-center rounded-2xl px-6 py-10 text-center"><div className="grid size-11 place-items-center rounded-2xl border border-rose-200/15 bg-rose-300/8 text-rose-200"><Icon name="warning" size={20} /></div><h3 className="mt-4 text-sm font-semibold text-white">暂时无法读取这里</h3><p className="mt-2 max-w-sm text-sm leading-6 text-slate-400">{message}</p>{onRetry ? <div className="mt-5"><Button tone="quiet" onClick={onRetry}><Icon name="refresh" size={14} />重试</Button></div> : null}</div>;
}

export function LoadingBlock({ lines = 3 }: { lines?: number }) {
  return <div className="space-y-3" aria-label="加载中" aria-busy="true">{Array.from({ length: lines }, (_, index) => <div key={index} className={`animate-soft-pulse h-4 rounded-lg bg-white/[0.07] ${index === lines - 1 ? "w-2/3" : "w-full"}`} />)}</div>;
}

export function formatDate(value: string | null | undefined, withTime = false) {
  if (!value) return "未提供";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", withTime ? { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" } : { year: "numeric", month: "short", day: "numeric" }).format(date);
}

export function shortId(value: string | null | undefined) {
  if (!value) return "—";
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}

export function stageLabel(value: string | null | undefined) {
  return ({ evaluating: "评估中", preparing_quote: "准备报价", negotiating: "谈判中", won: "已赢单", lost: "已失单" } as Record<string, string>)[value ?? ""] ?? value ?? "未设置";
}

export function recommendationLabel(value: string | null | undefined) {
  return ({ investigate: "需要调查", clarify_and_prepare: "澄清后准备", ready_for_next_step: "可进入下一步", deprioritise: "暂缓推进" } as Record<string, string>)[value ?? ""] ?? value ?? "待判断";
}

export function findingLabel(value: string | null | undefined) {
  return ({ met: "已满足", not_met: "未满足", unresolved: "待确认", stale: "待重新评估", not_applicable: "不适用" } as Record<string, string>)[value ?? ""] ?? value ?? "未知";
}

export function findingTone(value: string | null | undefined): Tone {
  if (value === "met") return "good";
  if (value === "not_met") return "bad";
  if (value === "unresolved" || value === "stale") return "warn";
  return "muted";
}

export function fieldClass() { return "product-field w-full"; }
