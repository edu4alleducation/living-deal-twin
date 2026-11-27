import { RecoveryForm } from "./recovery-form";
import styles from "../sign-in.module.css";

export default async function RecoveryPage({ searchParams }: { searchParams: Promise<{ code?: string }> }) {
  const params = await searchParams;
  return <main className={`${styles.page} grid place-items-center px-5 py-12`}>
    <section className={styles.panel}>
      <h1 className={styles.title}>找回密码</h1>
      <RecoveryForm code={params.code} />
      <a href="/sign-in">返回登录</a>
    </section>
  </main>;
}
