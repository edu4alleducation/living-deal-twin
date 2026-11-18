import type { ReactNode } from "react";

type Tone = "good" | "warn" | "muted" | "bad";

const toneClasses: Record<Tone, string> = {
  good: "border-teal-400/25 bg-teal-400/10 text-teal-200",
  warn: "border-amber-300/25 bg-amber-300/10 text-amber-100",
  muted: "border-white/10 bg-white/[0.04] text-slate-300",
  bad: "border-rose-300/25 bg-rose-300/10 text-rose-100",
};

export function StatusPill({ children, tone = "muted" }: { children: ReactNode; tone?: Tone }) {
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium ${toneClasses[tone]}`}>
      {children}
    </span>
  );
}
