"use client";

import { useState, type FormEvent } from "react";
import styles from "./sign-in.module.css";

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
        return;
      }
      window.location.assign(result.return_to);
    } catch {
      setError("登录暂时不可用，请稍后再试。");
    } finally {
      setBusy(false);
    }
  }

  return <form className={styles.passwordForm} onSubmit={signIn}>
    <input type="hidden" name="return_to" value={returnTo} />
    <label>邮箱<input autoComplete="username" name="email" type="email" required /></label>
    <label>密码<input autoComplete="current-password" name="password" type="password" required /></label>
    {error && <p role="alert">{error}</p>}
    <button className={styles.primary} type="submit" disabled={busy}>{busy ? "登录中…" : "登录"}</button>
    <a href="/sign-in/recover">忘记密码</a>
  </form>;
}
