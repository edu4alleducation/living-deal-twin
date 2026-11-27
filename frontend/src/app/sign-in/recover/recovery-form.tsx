"use client";

import { useState, type FormEvent } from "react";
import styles from "../sign-in.module.css";

export function RecoveryForm({ code }: { code?: string }) {
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const body = code ? { code, password: values.get("password") } : { email: values.get("email") };
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/v1/auth/password/${code ? "update" : "recover"}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      if (!response.ok) {
        setError((await response.json()).error?.message ?? "暂时无法处理，请重试。");
        return;
      }
      setStatus(code ? "密码已更新，可以返回登录。" : "如该邮箱已注册，请在当前浏览器打开收到的恢复链接。");
    } catch { setError("暂时无法处理，请重试。"); }
    finally { setBusy(false); }
  }

  return <form className={styles.passwordForm} onSubmit={submit}>
    {code
      ? <label>新密码<input name="password" type="password" minLength={8} autoComplete="new-password" required /></label>
      : <label>邮箱<input name="email" type="email" autoComplete="email" required /></label>}
    <button className={styles.primary} disabled={busy || Boolean(status)}>{code ? "保存新密码" : "发送恢复邮件"}</button>
    {status && <div role="status">{status}</div>}
    {error && <p role="alert">{error}</p>}
  </form>;
}
