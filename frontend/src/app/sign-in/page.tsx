import Image from "next/image";

import { PasswordForm } from "./password-form";
import styles from "./sign-in.module.css";

export const dynamic = "force-dynamic";

function safeReturnTo(value: unknown): string {
  if (typeof value !== "string" || value === "/") return "/";
  if (/^\/\?(?:deal=[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:&stage=(?:verification|quote|buyer|delivery))?(?:&release=(?:[1-9][0-9]?|100))?|chat=[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(value)) return value;
  return /^\/(?:twins(?:\/[a-z0-9-]+(?:\?(?:finding=[a-z0-9_-]{1,120}|view=(?:upload|trade|evidence|delivery|requirements)|from_company=[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?)?|companies(?:\/[a-z0-9-]+)?|knowledge(?:\/products\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})?|schedule|compliance|settings(?:\/(?:connections|team|responsibilities|rules|workspace))?)$/i.test(value)
    ? value
    : "/";
}

export default async function SignInPage({ searchParams }: {
  searchParams: Promise<{ return_to?: string }>;
}) {
  const returnTo = safeReturnTo((await searchParams).return_to);

  return (
    <main className={styles.loginPage}>
      <section className={styles.loginShell} aria-labelledby="sign-in-title">
        <div className={styles.loginArtwork}>
          <Image
            src="/artwork/navbar-dog-front.webp"
            alt="知球吉祥物"
            width={512}
            height={512}
            preload
            unoptimized
          />
        </div>
        <h1 id="sign-in-title" className={styles.loginTitle}>知球</h1>
        <p className={styles.loginDescription}>登录团队工作区</p>
        <PasswordForm returnTo={returnTo} />
        {/* A full navigation clears any retained workspace UI before entering the public demo. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a className={styles.guestLink} href="/preview">免登录预览</a>
      </section>
    </main>
  );
}
