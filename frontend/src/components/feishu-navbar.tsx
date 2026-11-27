"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { DealListItem } from "@/lib/product-api/types";
import type { components } from "@/lib/generated/api";
import { Icon } from "./ui";
import styles from "./workspace-chat.module.css";

type Connection = components["schemas"]["FeishuChatConnection"];

export function FeishuNavbar({ role }: { role: "viewer" | "owner" | "editor" }) {
  const pathname = usePathname();
  const currentDeal = /^\/twins\/([0-9a-f-]{36})$/i.exec(pathname)?.[1] ?? "";
  const [connection, setConnection] = useState<Connection | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState("");
  const [deals, setDeals] = useState<DealListItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    void productApi.getChatFeishu().then(result => {
      if (active) { setConnection(result); setUnavailable(false); }
    }).catch(() => { if (active) setUnavailable(true); });
    return () => { active = false; };
  }, [open]);

  useEffect(() => {
    if (!open || !connection?.connected || role === "viewer") return;
    let active = true;
    const timer = window.setTimeout(() => {
      const result = currentDeal && !search
        ? productApi.getDeal(currentDeal).then(deal => [deal as unknown as DealListItem])
        : productApi.listDeals({ q: search || undefined, limit: 20, status: "active" }).then(result => result.items);
      void result.then(items => { if (active) setDeals(items); })
        .catch(() => { if (active) setDeals([]); });
    }, 175);
    return () => { active = false; window.clearTimeout(timer); };
  }, [open, connection?.connected, currentDeal, role, search]);

  const label = unavailable ? "连接异常" : connection?.connected ? "已连接" : "未连接";
  async function toggleConnection() {
    setBusy(true);
    setNotice("");
    try { setConnection(await productApi.setChatFeishu(!connection?.connected)); }
    catch (error) { setNotice(error instanceof ApiError ? error.message : "暂时无法更新连接。"); }
    finally { setBusy(false); }
  }

  async function linkDeal() {
    if (!selected) return;
    setBusy(true);
    setNotice("");
    try {
      await productApi.linkChatFeishu(selected, message.trim());
      setNotice("已提交商机关联，请查看飞书讨论或稍候刷新。");
    } catch (error) {
      setNotice(error instanceof ApiError ? error.message : "暂时无法关联商机。");
    } finally { setBusy(false); }
  }

  return <div className={styles.feishu}>
    <button type="button" className={styles.feishuIcon} data-connected={connection?.connected || undefined}
      data-unavailable={unavailable || undefined} aria-label={`飞书 · ${label}`} title={`飞书 · ${label}`}
      aria-expanded={open} onClick={() => {
        setOpen(value => !value); setNotice(""); setSearch(""); setSelected(currentDeal); setMessage("");
      }}><Icon name="link" size={20} /></button>
    {open && <div className={styles.feishuPopup} aria-label="飞书集成" onKeyDown={event => {
      if (event.key === "Escape") setOpen(false);
    }}>
      <strong>飞书 · {label}</strong>
      {connection?.connected && <small>{connection.group}</small>}
      {!connection?.configured && <Link href="/settings/connections">查看飞书连接设置</Link>}
      {connection?.configured && role === "owner" && <button type="button" disabled={busy} onClick={() => void toggleConnection()}>
        {connection.connected ? "断开连接" : "连接飞书"}
      </button>}
      {connection?.connected && role !== "viewer" && <div className={styles.linkDeal}>
        <label>关联商机<input aria-label="搜索要关联的商机" value={search} onChange={event => {
          setSearch(event.target.value); setSelected("");
        }} placeholder="搜索商机" /></label>
        <select aria-label="选择要关联的商机" value={selected} onChange={event => setSelected(event.target.value)}>
          <option value="">选择商机</option>
          {deals.map(deal => <option key={deal.id} value={deal.id}>{deal.title}</option>)}
        </select>
        <details><summary>关联已有讨论</summary>
          <input aria-label="飞书消息 ID" placeholder="飞书消息 ID" maxLength={160}
            value={message} onChange={event => setMessage(event.target.value)} />
        </details>
        <button type="button" disabled={!selected || busy} onClick={() => void linkDeal()}>{message.trim() ? "关联飞书讨论" : "创建飞书讨论"}</button>
      </div>}
      {notice && <small role="status">{notice}</small>}
    </div>}
  </div>;
}
