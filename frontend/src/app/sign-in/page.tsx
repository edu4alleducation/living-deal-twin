import Link from "next/link";

import { Icon, LogoMark } from "@/components/ui";

export const dynamic = "force-dynamic";

function safeReturnTo(value: unknown): string {
  if (typeof value !== "string") return "/twins";
  return /^\/(?:twins(?:\/[a-z0-9-]+(?:\?(?:finding=[a-z0-9_-]{1,120}|view=(?:upload|trade)))?)?|companies(?:\/[a-z0-9-]+)?|knowledge|schedule|settings(?:\/connections)?)$/i.test(value)
    ? value
    : "/twins";
}

export default async function SignInPage({ searchParams }: {
  searchParams: Promise<{ return_to?: string }>;
}) {
  const localFixtures = process.env.PRODUCT_API_MODE === "fixtures" && !process.env.VERCEL;
  const localBackend = process.env.WEB_LOCAL_SIGN_IN === "true"
    && !process.env.VERCEL
    && process.env.NODE_ENV === "development";
  const signInPath = localBackend && !localFixtures ? "local" : "feishu";
  const returnTo = safeReturnTo((await searchParams).return_to);

  return (
    <main className="product-theme signal-app app-noise grid min-h-screen place-items-center px-5 py-12 text-slate-100">
      <section className="w-full max-w-md">
        <Link href="/twins" className="mb-8 inline-flex items-center gap-2 text-xs text-slate-500 transition hover:text-teal-100">
          <span className="rotate-180"><Icon name="arrow" size={14} /></span>返回工作区
        </Link>
        <div className="signal-panel rounded-3xl p-7 sm:p-9">
          <LogoMark />
          <h1 className="mt-8 text-3xl font-semibold tracking-[-0.035em] text-white">进入商机分身</h1>
          <p className="mt-4 text-sm leading-7 text-slate-400">
            {localFixtures ? "本地样例工作区，未连接真实飞书认证。" : localBackend ? "使用本地数据库中的团队工作区。" : "使用飞书登录团队工作区。"}
          </p>
          <a href={`/api/v1/auth/${signInPath}/start?return_to=${encodeURIComponent(returnTo).replaceAll("%2F", "/")}`} className="signal-button mt-8 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-teal-200/25 bg-teal-300/12 px-4 text-sm font-semibold text-teal-50 transition hover:border-teal-200/40 hover:bg-teal-300/20">
            <Icon name="link" size={16} />
            {localFixtures || localBackend ? "继续本地工作区" : "使用飞书继续"}
            <Icon name="arrow" size={15} />
          </a>
          <div className="mt-7 flex items-start gap-2 border-t border-white/[0.07] pt-5 text-[11px] leading-5 text-slate-600">
            <Icon name="shield" size={14} />
            {localFixtures ? "返回当前样例数据，保留已完成的操作。" : localBackend ? "本地开发环境。" : "需要团队管理员授权。"}
          </div>
        </div>
      </section>
    </main>
  );
}
