import Link from "next/link";

import { Icon, LogoMark } from "@/components/ui";
import { PasswordForm } from "./password-form";
import styles from "./sign-in.module.css";

export const dynamic = "force-dynamic";

function safeReturnTo(value: unknown): string {
  if (typeof value !== "string" || value === "/") return "/";
  if (/^\/\?(?:deal|chat)=[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) return value;
  return /^\/(?:twins(?:\/[a-z0-9-]+(?:\?(?:finding=[a-z0-9_-]{1,120}|view=(?:upload|trade|evidence|delivery|requirements)|from_company=[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?)?|companies(?:\/[a-z0-9-]+)?|knowledge(?:\/products\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})?|schedule|compliance|settings(?:\/(?:connections|team|responsibilities|rules|workspace))?)$/i.test(value)
    ? value
    : "/";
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
    <main className={`${styles.page} app-noise grid place-items-center px-5 py-12`}>
      <section className={styles.shell}>
        <Link href="/" className={styles.back}>
          <span className={styles.backIcon}><Icon name="arrow" size={16} /></span>返回工作区
        </Link>
        <div className={styles.panel}>
          <div className={styles.mark}><LogoMark /></div>
          <h1 className={styles.title}>进入商机分身</h1>
          <p className={styles.description}>
            {localFixtures ? "本地样例工作区，未连接真实飞书认证。" : localBackend ? "使用本地数据库中的团队工作区。" : "登录团队工作区。"}
          </p>
          {!localFixtures && !localBackend && <PasswordForm returnTo={returnTo} />}
          <a href={`/api/v1/auth/${signInPath}/start?return_to=${encodeURIComponent(returnTo).replaceAll("%2F", "/")}`} className={styles.primary}>
            <Icon name="link" size={16} />
            {localFixtures || localBackend ? "继续本地工作区" : "使用飞书继续"}
            <Icon name="arrow" size={15} />
          </a>
          <div className={styles.disclosure}>
            <Icon name="shield" size={14} />
            {localFixtures ? "返回当前样例数据，保留已完成的操作。" : localBackend ? "本地开发环境。" : "需要团队管理员授权。"}
          </div>
        </div>
      </section>
    </main>
  );
}
