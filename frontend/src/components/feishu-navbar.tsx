"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import Image from "next/image";
import { Dropdown } from "@/components/dropdown";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { DealListItem } from "@/lib/product-api/types";
import type { components } from "@/lib/generated/api";
import styles from "./workspace-chat.module.css";

type Connection = components["schemas"]["FeishuChatConnection"];

export function FeishuNavbar({ role }: { role: "viewer" | "owner" | "editor" }) {
  const pathname = usePathname();
  const [connection, setConnection] = useState<Connection | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [deals, setDeals] = useState<DealListItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    void productApi.getChatFeishu().then(result => {
      if (active) { setConnection(result); setUnavailable(false); }
    }).catch(() => { if (active) setUnavailable(true); });
    return () => { active = false; };
  }, [open]);

  useEffect(() => {
    if (!open || !connection?.connected) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void productApi.listDeals({ q: search.trim().slice(0, 200) || undefined, limit: 25 })
        .then(result => { if (active) setDeals(result.items); })
        .catch(() => {
          if (active) {
            setDeals([]);
            setNotice("暂时无法读取商机。");
          }
        });
    }, 175);
    return () => { active = false; window.clearTimeout(timer); };
  }, [open, connection?.connected, search]);

  const label = unavailable ? "连接异常" : !connection ? "正在检查连接" : connection.connected ? "已连接" : "未连接";
  const authorize = connection?.configured && !connection.connected && role === "owner";
  async function beginAuthorization() {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      const params = new URLSearchParams({
        connect_workspace: "true", return_to: window.location.pathname + window.location.search,
      });
      const response = await fetch(`/api/v1/auth/feishu/start?${params}`, {
        headers: { Accept: "application/json" }, cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message ?? "暂时无法授权，请重试。");
      const destination = new URL(result.authorization_url);
      if (destination.origin !== "https://accounts.feishu.cn" ||
        destination.pathname !== "/open-apis/authen/v1/authorize") {
        throw new Error("飞书授权地址无效，请重试。");
      }
      window.location.assign(destination);
    } catch (error) {
      setOpen(true);
      setNotice(error instanceof Error && error.message ? error.message : "暂时无法授权，请重试。");
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    setNotice("");
    try { setConnection(await productApi.setChatFeishu(false)); setOpen(false); }
    catch (error) { setNotice(error instanceof ApiError ? error.message : "暂时无法更新连接。"); }
    finally { setBusy(false); }
  }

  async function openDiscussion(dealId: string) {
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    setBusy(true);
    setNotice("");
    try {
      const { linked, url } = await productApi.getChatFeishuDeal(dealId);
      if (!url) {
        setNotice(linked ? "暂时无法打开此飞书讨论。" : "此商机的飞书讨论尚未同步。");
        tab?.close();
        return;
      }
      const destination = new URL(url);
      if (destination.origin !== "https://applink.feishu.cn" ||
        !["/client/thread/open", "/client/chat/open"].includes(destination.pathname) ||
        destination.username || destination.password) {
        throw new Error("Unexpected Feishu discussion URL");
      }
      if (tab?.closed) return;
      if (tab) tab.location.replace(destination.href);
      else window.location.assign(destination.href);
      setOpen(false);
    } catch {
      tab?.close();
      setNotice("暂时无法打开此飞书讨论。");
    } finally {
      setBusy(false);
    }
  }

  const logo = <Image src="/artwork/feishu-logo.svg" width={23} height={23} alt="" unoptimized />;
  return <div className={styles.feishu}>
    {authorize ? <a className={styles.feishuIcon} aria-label="飞书 · 授权连接" title="授权连接飞书"
      href={`/api/v1/auth/feishu/start?connect_workspace=true&return_to=${encodeURIComponent(pathname)}`}
      aria-busy={busy} onClick={event => { event.preventDefault(); void beginAuthorization(); }}>{logo}</a>
    : <button type="button" className={styles.feishuIcon} data-connected={connection?.connected || undefined}
      disabled={!connection && !unavailable}
      data-unavailable={unavailable || undefined} aria-label={`飞书 · ${label}`} title={`飞书 · ${label}`}
      aria-expanded={open} onClick={() => {
        setOpen(value => !value); setNotice(""); setSearch("");
      }}>{logo}</button>}
    {open && <div className={styles.feishuPopup} aria-label="飞书集成" onKeyDown={event => {
      if (event.key === "Escape") setOpen(false);
    }}>
      <strong>飞书 · {label}</strong>
      {unavailable ? <small>暂时无法读取飞书连接状态。</small>
        : connection && !connection.configured ? <small>此工作区尚未配置飞书团队群。</small>
        : connection && !connection.connected && role !== "owner" ? <small>请由工作区所有者完成授权。</small> : null}
      {connection?.connected && <>
        <Dropdown label="选择商机" value="" searchable disabled={busy} onSearch={value => {
          if (value !== search) {
            setDeals([]);
            setSearch(value);
          }
        }} onChange={dealId => void openDiscussion(dealId)}
          options={deals.map(deal => ({ value: deal.id, label: deal.title }))} />
        {role === "owner" && <details className={styles.feishuSettings}>
          <summary>连接设置</summary>
          <button type="button" disabled={busy} onClick={() => void disconnect()}>断开连接</button>
        </details>}
      </>}
      {notice && <small role="status">{notice}</small>}
    </div>}
  </div>;
}
