import styles from "../sign-in/sign-in.module.css";

export const dynamic = "force-dynamic";

function safeReturnTo(value: unknown) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || /[\\\r\n]/.test(value)) return "/";
  const target = new URL(value, "https://session-retry.invalid");
  if (target.origin !== "https://session-retry.invalid" || target.pathname === "/session-unavailable") return "/";
  return target.pathname + target.search;
}

export default async function SessionUnavailablePage({ searchParams }: {
  searchParams: Promise<{ return_to?: string | string[] }>;
}) {
  const returnTo = safeReturnTo((await searchParams).return_to);
  return <main className={styles.loginPage}>
    <section className={styles.loginShell} aria-labelledby="session-unavailable-title">
      <h1 id="session-unavailable-title" className={styles.loginTitle}>暂时无法确认登录状态</h1>
      <p className={styles.loginDescription}>连接暂时不可用，请稍后重试。</p>
      <a href={returnTo} className={styles.loginPrimary}>重试</a>
    </section>
  </main>;
}
