"use client";

import { useState, type FormEvent } from "react";
import { Icon } from "@/components/ui";
import styles from "./sign-in.module.css";

function MailIcon() {
  return <svg className={styles.fieldIcon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3.5" y="5" width="17" height="14" rx="2" />
    <path d="m4.5 7 7.5 6 7.5-6" />
  </svg>;
}

function LockIcon() {
  return <svg className={styles.fieldIcon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="5" y="10" width="14" height="10" rx="2" />
    <path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" />
  </svg>;
}

export function PasswordForm({ returnTo }: { returnTo: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setError("");
    setBusy(true);
    try {
      const response = await fetch("/api/v1/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: fields.get("email"), password: fields.get("password"), return_to: returnTo }),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error?.message ?? "登录失败，请重试。");
        setBusy(false);
        return;
      }
      window.location.assign(result.return_to);
    } catch {
      setError("登录暂时不可用，请稍后再试。");
      setBusy(false);
    }
  }

  return <form className={styles.loginForm} onSubmit={signIn}>
    <input type="hidden" name="return_to" value={returnTo} />
    <div className={styles.loginField}>
      <label className={styles.loginLabel} htmlFor="sign-in-email">工作邮箱</label>
      <div className={styles.inputShell}>
        <MailIcon />
        <input id="sign-in-email" autoComplete="username" name="email" type="email" placeholder="请输入工作邮箱" required />
      </div>
    </div>
    <div className={styles.loginField}>
      <label className={styles.loginLabel} htmlFor="sign-in-password">密码</label>
      <div className={styles.inputShell}>
        <LockIcon />
        <input id="sign-in-password" autoComplete="current-password" name="password" type="password" placeholder="请输入密码" required />
      </div>
    </div>
    <a className={styles.loginForgot} href="/sign-in/recover">忘记密码</a>
    {error && <p className={styles.loginError} id="sign-in-error" role="alert">{error}</p>}
    <button className={styles.loginPrimary} type="submit" disabled={busy}>
      <span>{busy ? "登录中…" : "登录知球"}</span>
      <Icon name="arrow" size={24} />
    </button>
  </form>;
}
