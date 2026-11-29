"use client";

import { useCallback, useEffect, useState } from "react";

import { Dropdown } from "@/components/dropdown";
import { useSession, WorkspaceShell } from "@/components/app-shell";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { Connection, Resource } from "@/lib/product-api/types";
import { Button, EmptyState, ErrorState, fieldClass, formatDate, Icon, LoadingBlock } from "@/components/ui";
import styles from "./connections-workspace.module.css";

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function connectionStatus(status: Connection["status"]) {
  return ({ needs_setup: "待配置", active: "已连接", unavailable: "暂不可用", disabled: "已停用" } as Record<Connection["status"], string>)[status];
}

function resourceStatus(status: Resource["access_status"]) {
  return ({ accessible: "可访问", unavailable: "不可访问", unknown: "访问状态未知" } as Record<Resource["access_status"], string>)[status];
}

function resourceTitle(resource: Resource) {
  if (resource.title && resource.title !== resource.external_id) return resource.title;
  return resource.resource_type === "chat" ? "未命名团队聊天" : "未命名共享文档";
}

export function ConnectionsWorkspace() {
  return <WorkspaceShell active="/settings" backHref="/settings" backLabel="返回设置"><ConnectionsContent /></WorkspaceShell>;
}

function ConnectionsPageHeader() {
  return <header className={styles.pageHeader}>
    <h1>连接</h1>
    <p>管理飞书聊天与文档授权。飞书登录不受此处的业务连接状态影响。</p>
  </header>;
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
  const resourceCount = connection?.resources.length ?? 0;
  const enabledResourceCount = connection?.resources.filter((resource) => resource.enabled).length ?? 0;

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

  const retry = () => { setLoading(true); setReloadToken((value) => value + 1); };

  if (loading) return <div className={`${styles.workspace} ${styles.connectionsPage}`}><ConnectionsPageHeader /><div className={styles.loadingPanel}><LoadingBlock lines={7} /></div></div>;
  if (error && !connections.length) return <div className={`${styles.workspace} ${styles.connectionsPage}`}><ConnectionsPageHeader /><ErrorState message={error} onRetry={retry} /></div>;

  return <div className={`${styles.workspace} ${styles.connectionsPage}`}>
    <ConnectionsPageHeader />
    {toast ? <div className={styles.notice}><span><Icon name="check" size={15} />{toast}</span><button type="button" onClick={() => setToast(null)}>关闭</button></div> : null}
    {error ? <div className={`${styles.notice} ${styles.errorNotice}`}><span><Icon name="warning" size={15} />{error}</span><Button tone="quiet" onClick={retry}><Icon name="refresh" size={13} />刷新</Button></div> : null}

    <section className={styles.providerSection} aria-labelledby="connection-provider-heading">
      <div className={styles.providerHeading}>
        <div className={styles.providerTitleLine}>
          <h2 id="connection-provider-heading">飞书连接</h2>
          {connection ? <span className={styles.providerStatus} data-status={connection.status}><span className={styles.statusDot} aria-hidden="true" />{connectionStatus(connection.status)}</span> : null}
        </div>
          {connection?.tenant_name && connection.tenant_name !== "Feishu" ? <p className={styles.providerTenant}>{connection.tenant_name}</p> : null}
      </div>
      {canManageConnections ? <p className={styles.providerDescription}>选择工作区需要读取的团队聊天和共享文档。</p> : <div className={styles.connectionReadOnly}><p>{sessionState.source === "backend" ? "业务连接需要管理员配置；当前账号可查看状态。" : "当前角色只能查看连接状态。"}</p></div>}
      <p className={styles.providerContext}>飞书登录不受此处的业务连接状态影响。</p>
    </section>

    {connection ? <section className={styles.resourceSection} aria-labelledby="shared-resources-heading">
      <div className={styles.subsectionHeading}><div><h2 id="shared-resources-heading">共享资源</h2><p>{resourceCount} 项 · {enabledResourceCount} 项已启用</p></div>{connection.last_success_at ? <span className={styles.subsectionAside}>最近检查 {formatDate(connection.last_success_at, true)}</span> : null}</div>
      {connection.resources.length ? <div className={styles.resourceTable} role="table" aria-label="共享资源">
        <div className={styles.resourceHeader} role="row"><span role="columnheader">资源</span><span role="columnheader">类型</span><span role="columnheader">访问状态</span><span role="columnheader">启用状态</span><span role="columnheader">维护权限</span></div>
        {connection.resources.map((resource) => <ResourceRow key={resource.id} resource={resource} busy={busyAction === resource.id} canManage={canManageConnections} onToggle={() => toggleResource(resource)} />)}
      </div> : <EmptyState icon="link" title="还没有选择资源" description="添加团队聊天或共享文档后，这里会显示访问状态。" />}
      {canManageConnections ? <details open className={styles.disclosure}><summary className={styles.disclosureSummary}><span><Icon name="plus" size={16} />添加资源</span><small>管理员</small></summary><div className={styles.disclosureBody}><p>输入已授权的 Feishu 资源 ID。</p><div className={styles.addResourceControls}><Dropdown label="资源类型" value={resourceType} onChange={value => setResourceType(value as "chat" | "document")}
        options={[{ value: "chat", label: "团队聊天" }, { value: "document", label: "共享文档" }]} /><input value={externalId} onChange={(event) => setExternalId(event.target.value)} className={fieldClass()} placeholder="例如 oc_xxx 或 doc_xxx" aria-label="资源 ID" /><Button onClick={addResource} disabled={!externalId.trim() || busyAction === "add-resource"}>{busyAction === "add-resource" ? "添加中…" : "添加资源"}</Button></div></div></details> : null}
    </section> : <section className={styles.resourceSection} aria-labelledby="shared-resources-heading"><div className={styles.subsectionHeading}><div><h2 id="shared-resources-heading">共享资源</h2><p>{resourceCount} 项 · {enabledResourceCount} 项已启用</p></div></div><EmptyState icon="link" title="还没有可用连接" description="请让管理员先配置 Feishu 连接。" /></section>}
  </div>;
}

function ResourceRow({ resource, busy, canManage, onToggle }: { resource: Resource; busy: boolean; canManage: boolean; onToggle: () => void }) {
  return <article className={styles.resourceRow} role="row">
    <div className={styles.resourceIdentity} role="cell"><span className={styles.resourceIcon}><Icon name={resource.resource_type === "chat" ? "link" : "file"} size={17} /></span><h3>{resourceTitle(resource)}</h3></div>
    <div className={styles.resourceCell} role="cell">{resource.resource_type === "chat" ? "团队聊天" : "共享文档"}</div>
    <div className={styles.resourceCell} role="cell">{resourceStatus(resource.access_status)}</div>
    <div className={styles.resourceCell} role="cell">{resource.enabled ? "已启用" : "已停用"}</div>
    <div className={styles.resourceMaintenance} role="cell">{canManage ? <Button tone="quiet" disabled={busy} onClick={onToggle}>{busy ? "更新中…" : resource.enabled ? "停用" : "启用"}</Button> : <span>管理员维护</span>}</div>
  </article>;
}
