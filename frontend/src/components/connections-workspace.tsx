"use client";

import { useCallback, useEffect, useState } from "react";

import { useSession, WorkspaceShell } from "@/components/app-shell";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { Connection, Resource } from "@/lib/product-api/types";
import { Button, EmptyState, ErrorState, fieldClass, formatDate, Icon, LoadingBlock, StatusPill } from "@/components/ui";
import styles from "./secondary-workspace.module.css";

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function connectionStatus(status: Connection["status"]) {
  return ({ needs_setup: "待配置", active: "已连接", unavailable: "暂不可用", disabled: "已停用" } as Record<Connection["status"], string>)[status];
}

function connectionTone(status: Connection["status"]) {
  if (status === "active") return "good" as const;
  if (status === "unavailable") return "bad" as const;
  if (status === "needs_setup") return "warn" as const;
  return "muted" as const;
}

function resourceStatus(status: Resource["access_status"]) {
  return ({ accessible: "可访问", unavailable: "不可访问", unknown: "访问状态未知" } as Record<Resource["access_status"], string>)[status];
}

function resourceTitle(resource: Resource) {
  if (resource.title && resource.title !== resource.external_id) return resource.title;
  return resource.resource_type === "chat" ? "未命名团队聊天" : "未命名共享文档";
}

export function ConnectionsWorkspace() {
  return <WorkspaceShell active="/settings" title="连接" description="管理飞书聊天与文档授权。飞书登录不受此处的业务连接状态影响。" backHref="/settings" backLabel="返回设置"><ConnectionsContent /></WorkspaceShell>;
}

function ConnectionsContent() {
  const sessionState = useSession();
  const [connections, setConnections] = useState<Connection[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [resourceType, setResourceType] = useState<"chat" | "document">("chat");
  const [externalId, setExternalId] = useState("");

  const capabilities = sessionState.session?.capabilities ?? [];
  const canManageConnections = capabilities.includes("connections_manage");

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const connectionResult = await productApi.getConnections();
      setConnections(connectionResult.items);
    } catch (reason) {
      setError(apiMessage(reason, "连接信息暂时无法读取，请重试。"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadWorkspace(); }, 0);
    return () => window.clearTimeout(timer);
  }, [loadWorkspace, reloadToken]);

  const connection = connections[0] ?? null;

  async function toggleResource(item: Resource) {
    if (!connection || !canManageConnections) return;
    setBusyAction(item.id);
    setError(null);
    try {
      const updated = await productApi.setResource(connection.id, item.id, connection.revision, !item.enabled);
      setConnections((current) => current.map((candidate) => candidate.id === updated.id ? updated : candidate));
      setToast(item.enabled ? `已停用资源「${resourceTitle(item)}」。` : `已启用资源「${resourceTitle(item)}」。`);
    } catch (reason) {
      setError(apiMessage(reason, "资源状态未能更新；如果连接刚有变化，请先刷新。"));
    } finally {
      setBusyAction(null);
    }
  }

  async function addResource() {
    if (!connection || !canManageConnections || !externalId.trim()) return;
    setBusyAction("add-resource");
    setError(null);
    try {
      const result = await productApi.addResource(connection.id, connection.revision, resourceType, externalId.trim());
      setConnections((current) => current.map((candidate) => candidate.id === result.connection.id ? result.connection : candidate));
      setExternalId("");
      setToast(`已添加资源「${resourceTitle(result.resource)}」，请确认访问状态。`);
    } catch (reason) {
      setError(apiMessage(reason, "资源未能添加，请确认 ID 来自已授权的 Feishu 资源。"));
    } finally {
      setBusyAction(null);
    }
  }

  if (loading) return <div className={`${styles.workspace} glass-panel rounded-3xl p-7`}><LoadingBlock lines={7} /></div>;
  if (error && !connections.length) return <div className={styles.workspace}><ErrorState message={error} onRetry={() => { setLoading(true); setReloadToken((value) => value + 1); }} /></div>;

  return <div className={`${styles.workspace} ${styles.settingsWorkspace}`}>
    {toast ? <div className={`${styles.notice} flex items-center justify-between gap-3 rounded-2xl border border-teal-200/15 bg-teal-300/7 px-4 py-3 text-xs text-teal-50`}><span className="flex items-center gap-2"><Icon name="check" size={15} />{toast}</span><button type="button" onClick={() => setToast(null)} className="text-teal-100/60 hover:text-teal-50">关闭</button></div> : null}
    {error ? <div className={`${styles.notice} flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200/15 bg-rose-300/7 px-4 py-3 text-xs text-rose-100`}><span className="flex items-center gap-2"><Icon name="warning" size={15} />{error}</span><Button tone="quiet" className="min-h-8 px-2.5 py-1.5 text-[11px]" onClick={() => setReloadToken((value) => value + 1)}><Icon name="refresh" size={13} />刷新</Button></div> : null}

    <section className={`glass-panel ${styles.settingsSection} ${styles.primarySection} rounded-3xl p-5 sm:p-7`}>
      <div className={styles.sectionHeading}><h2 className={styles.sectionTitle}>飞书连接</h2><span className={styles.sectionSlash}>/</span><p className={styles.sectionDescription}>选择工作区需要读取的团队聊天和共享文档。</p>{connection && sessionState.source !== "backend" ? <StatusPill tone={connectionTone(connection.status)} dot>{connection.tenant_name ?? "Feishu"} · {connectionStatus(connection.status)}</StatusPill> : null}</div>
      {!canManageConnections ? <div className={sessionState.source === "backend" ? styles.connectionReadOnly : styles.notice}>{sessionState.source === "backend" && connection ? <StatusPill tone={connectionTone(connection.status)}>{connection.tenant_name ?? "Feishu"} · {connectionStatus(connection.status)}</StatusPill> : null}<p>{sessionState.source === "backend" ? "业务连接需要管理员配置；当前账号可查看状态。" : "当前角色只能查看连接状态。"}</p></div> : null}
      {connection ? <div className={`${styles.resourceBlock} mt-6`}><div className={styles.subsectionHeading}><h3 className={styles.subsectionTitle}>共享资源</h3><span className={styles.subsectionMeta}>{connection.resources.length} 项 · {connection.resources.filter((resource) => resource.enabled).length} 项已启用</span>{connection.last_success_at ? <span className={styles.subsectionAside}>最近检查 {formatDate(connection.last_success_at, true)}</span> : null}</div>{connection.resources.length ? <div className={styles.ledger}>{connection.resources.map((resource) => <ResourceRow key={resource.id} resource={resource} busy={busyAction === resource.id} canManage={canManageConnections} onToggle={() => toggleResource(resource)} />)}</div> : <EmptyState icon="link" title="还没有选择资源" description="添加团队聊天或共享文档后，这里会显示访问状态。" />}</div> : <EmptyState icon="link" title="还没有可用连接" description="请让管理员先配置 Feishu 连接。" />}
      {connection && canManageConnections ? <details open className={`${styles.disclosure} mt-6 rounded-2xl border border-teal-200/12 bg-teal-300/6`}><summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold text-teal-50"><span className="flex items-center gap-2"><Icon name="plus" size={16} />添加资源</span><span className="text-[11px] font-normal text-teal-100/50">管理员</span></summary><div className="border-t border-teal-200/10 px-4 pb-4 pt-3"><p className="text-[11px] leading-5 text-teal-100/60">输入已授权的 Feishu 资源 ID。</p><div className="mt-3 grid gap-2 sm:grid-cols-[8rem_minmax(0,1fr)_auto]"><select value={resourceType} onChange={(event) => setResourceType(event.target.value as "chat" | "document")} className={fieldClass()} aria-label="资源类型"><option value="chat">团队聊天</option><option value="document">共享文档</option></select><input value={externalId} onChange={(event) => setExternalId(event.target.value)} className={fieldClass()} placeholder="例如 oc_xxx 或 doc_xxx" aria-label="资源 ID" /><Button onClick={addResource} disabled={!externalId.trim() || busyAction === "add-resource"}>{busyAction === "add-resource" ? "添加中…" : "添加资源"}</Button></div></div></details> : null}
    </section>

  </div>;
}

function ResourceRow({ resource, busy, canManage, onToggle }: { resource: Resource; busy: boolean; canManage: boolean; onToggle: () => void }) {
  return <article className={`${styles.ledgerRow} flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/[0.08] bg-white/[0.02] p-4`}><div className={styles.ledgerIdentity}><div className={styles.resourceIcon}><Icon name={resource.resource_type === "chat" ? "link" : "file"} size={17} /></div><h3 className={`${styles.ledgerTitle} truncate`}>{resourceTitle(resource)}</h3></div><p className={`${styles.ledgerMeta} mt-1 text-[11px] text-slate-500`}>{resource.resource_type === "chat" ? "团队聊天" : "共享文档"}</p><div className={styles.accessStatus}>{resourceStatus(resource.access_status)}</div><span className={`${styles.ledgerState} text-[11px] ${resource.enabled ? "text-teal-100/75" : "text-slate-600"}`}>{resource.enabled ? "已启用" : "已停用"}</span><div className={styles.ledgerAction}>{canManage ? <Button tone="quiet" className="min-h-8 px-3 py-1.5 text-[11px]" disabled={busy} onClick={onToggle}>{busy ? "更新中…" : resource.enabled ? "停用" : "启用"}</Button> : <span className="text-sm text-slate-400">管理员维护</span>}</div></article>;
}
