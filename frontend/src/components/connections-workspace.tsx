"use client";

import { useCallback, useEffect, useState } from "react";

import { WorkflowSettings } from "@/components/workflow-settings";
import { useSession, WorkspaceShell } from "@/components/app-shell";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { Connection, Member, Resource, Role } from "@/lib/product-api/types";
import { Button, EmptyState, ErrorState, fieldClass, formatDate, Icon, LoadingBlock, StatusPill } from "@/components/ui";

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

function roleLabel(role: Role) {
  return ({ owner: "管理员", editor: "编辑者", viewer: "查看者" } as Record<Role, string>)[role];
}

function memberStatus(status: Member["status"]) {
  return status === "active" ? "已启用" : "已停用";
}

function resourceTitle(resource: Resource) {
  if (resource.title && resource.title !== resource.external_id) return resource.title;
  return resource.resource_type === "chat" ? "未命名团队聊天" : "未命名共享文档";
}

export function ConnectionsWorkspace() {
  return <WorkspaceShell active="/settings" title="工作区设置" description="管理团队的 Feishu 连接、共享资源和成员权限。"><ConnectionsContent /></WorkspaceShell>;
}

function ConnectionsContent() {
  const sessionState = useSession();
  const [connections, setConnections] = useState<Connection[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [resourceType, setResourceType] = useState<"chat" | "document">("chat");
  const [externalId, setExternalId] = useState("");
  const [memberOpenId, setMemberOpenId] = useState("");
  const [memberRole, setMemberRole] = useState<Role>("viewer");

  const capabilities = sessionState.session?.capabilities ?? [];
  const canManageConnections = capabilities.includes("connections_manage");
  const canManageMembers = capabilities.includes("members_manage");
  const canReadMembers = sessionState.session?.role === "owner";

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const connectionsPromise = productApi.getConnections();
      const membersPromise = canReadMembers ? productApi.getMembers() : Promise.resolve({ items: [] as Member[] });
      const [connectionResult, memberResult] = await Promise.all([connectionsPromise, membersPromise]);
      setConnections(connectionResult.items);
      setMembers(memberResult.items);
    } catch (reason) {
      setError(apiMessage(reason, "连接与成员信息暂时无法读取，请重试。"));
    } finally {
      setLoading(false);
    }
  }, [canReadMembers]);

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

  async function addMember() {
    if (!canManageMembers || !memberOpenId.trim()) return;
    setBusyAction("add-member");
    setError(null);
    try {
      const member = await productApi.addMember(memberOpenId.trim(), memberRole);
      setMembers((current) => current.some((candidate) => candidate.id === member.id) ? current.map((candidate) => candidate.id === member.id ? member : candidate) : [...current, member]);
      setMemberOpenId("");
      setToast(`已授权 ${member.display_name} 为${roleLabel(member.role)}。`);
    } catch (reason) {
      setError(apiMessage(reason, "成员未能授权；请确认 Feishu Open ID 已由业务服务识别。"));
    } finally {
      setBusyAction(null);
    }
  }

  async function updateMember(member: Member, changes: { role?: Role; status?: Member["status"] }) {
    if (!canManageMembers) return;
    setBusyAction(member.id);
    setError(null);
    try {
      const updated = await productApi.updateMember(member.id, member.revision, changes);
      setMembers((current) => current.map((candidate) => candidate.id === updated.id ? updated : candidate));
      setToast(`${updated.display_name} 的访问设置已更新。`);
    } catch (reason) {
      setError(apiMessage(reason, "成员设置未能更新；请刷新后重试。"));
      if (reason instanceof ApiError && [409, 412].includes(reason.status)) setReloadToken((value) => value + 1);
    } finally {
      setBusyAction(null);
    }
  }

  if (loading) return <div className="glass-panel rounded-3xl p-7"><LoadingBlock lines={7} /></div>;
  if (error && !connections.length && !members.length) return <ErrorState message={error} onRetry={() => { setLoading(true); setReloadToken((value) => value + 1); }} />;

  return <div className="space-y-6">
    {sessionState.source === "backend" && canReadMembers ? <WorkflowSettings members={members} /> : null}
    {toast ? <div className="flex items-center justify-between gap-3 rounded-2xl border border-teal-200/15 bg-teal-300/7 px-4 py-3 text-xs text-teal-50"><span className="flex items-center gap-2"><Icon name="check" size={15} />{toast}</span><button type="button" onClick={() => setToast(null)} className="text-teal-100/60 hover:text-teal-50">关闭</button></div> : null}
    {error ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200/15 bg-rose-300/7 px-4 py-3 text-xs text-rose-100"><span className="flex items-center gap-2"><Icon name="warning" size={15} />{error}</span><Button tone="quiet" className="min-h-8 px-2.5 py-1.5 text-[11px]" onClick={() => setReloadToken((value) => value + 1)}><Icon name="refresh" size={13} />刷新</Button></div> : null}

    <section className="glass-panel rounded-3xl p-5 sm:p-7">
      <div className="flex flex-wrap items-start justify-between gap-4"><div><h2 className="text-xl font-semibold text-white">飞书连接</h2><p className="mt-1.5 text-sm leading-6 text-slate-400">选择工作区需要读取的团队聊天和共享文档。</p></div>{connection ? <StatusPill tone={connectionTone(connection.status)} dot>{connection.tenant_name ?? "Feishu"} · {connectionStatus(connection.status)}</StatusPill> : null}</div>
      {!canManageConnections ? <p className="mt-4 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2.5 text-[11px] text-slate-500">{sessionState.source === "backend" ? "连接配置由服务器管理，此处显示连接状态。" : "当前角色只能查看连接状态。"}</p> : null}
      {connection ? <div className="mt-6"><div className="mb-3 flex flex-wrap items-end justify-between gap-2"><div><p className="text-xs font-semibold text-slate-300">共享资源</p><p className="mt-1 text-[11px] text-slate-500">{connection.resources.length} 项 · {connection.resources.filter((resource) => resource.enabled).length} 项已启用</p></div>{connection.last_success_at ? <span className="text-[11px] text-slate-600">最近检查 {formatDate(connection.last_success_at, true)}</span> : null}</div>{connection.resources.length ? <div className="space-y-2">{connection.resources.map((resource) => <ResourceRow key={resource.id} resource={resource} busy={busyAction === resource.id} canManage={canManageConnections} onToggle={() => toggleResource(resource)} />)}</div> : <EmptyState icon="link" title="还没有选择资源" description="添加团队聊天或共享文档后，这里会显示访问状态。" />}</div> : <EmptyState icon="link" title="还没有可用连接" description="请让管理员先配置 Feishu 连接。" />}
      {connection && canManageConnections ? <details className="mt-6 rounded-2xl border border-teal-200/12 bg-teal-300/6"><summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold text-teal-50"><span className="flex items-center gap-2"><Icon name="plus" size={16} />添加资源</span><span className="text-[11px] font-normal text-teal-100/50">管理员</span></summary><div className="border-t border-teal-200/10 px-4 pb-4 pt-3"><p className="text-[11px] leading-5 text-teal-100/60">输入已授权的 Feishu 资源 ID。</p><div className="mt-3 grid gap-2 sm:grid-cols-[8rem_minmax(0,1fr)_auto]"><select value={resourceType} onChange={(event) => setResourceType(event.target.value as "chat" | "document")} className={fieldClass()} aria-label="资源类型"><option value="chat">团队聊天</option><option value="document">共享文档</option></select><input value={externalId} onChange={(event) => setExternalId(event.target.value)} className={fieldClass()} placeholder="例如 oc_xxx 或 doc_xxx" aria-label="资源 ID" /><Button onClick={addResource} disabled={!externalId.trim() || busyAction === "add-resource"}>{busyAction === "add-resource" ? "添加中…" : "添加资源"}</Button></div></div></details> : null}
    </section>

    <section className="glass-panel rounded-3xl p-5 sm:p-7">
      <div className="flex flex-wrap items-start justify-between gap-4"><div><h2 className="text-xl font-semibold text-white">团队成员</h2><p className="mt-1.5 text-sm leading-6 text-slate-400">{canManageMembers ? "查看成员并调整工作区角色。" : "查看工作区成员与角色。"}</p></div>{canReadMembers ? <StatusPill tone="muted">{members.length} 位成员</StatusPill> : null}</div>
      {!canReadMembers ? <EmptyState icon="user" title="成员列表仅管理员可查看" description="请联系工作区管理员完成成员授权与角色调整。" /> : <><div className="mt-6 space-y-2">{members.length ? members.map((member) => <MemberRow key={member.id} member={member} busy={busyAction === member.id} canManage={canManageMembers} onRole={(role) => updateMember(member, { role })} onStatus={() => updateMember(member, { status: member.status === "active" ? "disabled" : "active" })} />) : <EmptyState icon="user" title="还没有授权成员" description="添加一位已由 Feishu 识别的成员。" />}</div>{canManageMembers ? <details className="mt-6 rounded-2xl border border-white/[0.08] bg-white/[0.02]"><summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold text-slate-200"><span className="flex items-center gap-2"><Icon name="user" size={16} />授权新成员</span><span className="text-[11px] font-normal text-slate-500">管理员</span></summary><div className="border-t border-white/[0.08] px-4 pb-4 pt-3"><p className="text-[11px] leading-5 text-slate-500">输入已验证的 Feishu Open ID。</p><div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_auto]"><input value={memberOpenId} onChange={(event) => setMemberOpenId(event.target.value)} className={fieldClass()} placeholder="例如 ou_xxx" aria-label="Feishu Open ID" /><select value={memberRole} onChange={(event) => setMemberRole(event.target.value as Role)} className={fieldClass()} aria-label="成员角色"><option value="viewer">查看者</option><option value="editor">编辑者</option><option value="owner">管理员</option></select><Button onClick={addMember} disabled={!memberOpenId.trim() || busyAction === "add-member"}>{busyAction === "add-member" ? "授权中…" : "授权成员"}</Button></div></div></details> : null}</>}
    </section>
  </div>;
}

function ResourceRow({ resource, busy, canManage, onToggle }: { resource: Resource; busy: boolean; canManage: boolean; onToggle: () => void }) {
  return <article className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/[0.08] bg-white/[0.02] p-4"><div className="flex min-w-0 items-start gap-3"><div className="grid size-9 shrink-0 place-items-center rounded-xl border border-teal-200/15 bg-teal-300/7 text-teal-100"><Icon name={resource.resource_type === "chat" ? "link" : "file"} size={17} /></div><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="truncate text-sm font-semibold text-slate-200">{resourceTitle(resource)}</h3><StatusPill tone={resource.access_status === "accessible" ? "good" : resource.access_status === "unavailable" ? "bad" : "warn"}>{resourceStatus(resource.access_status)}</StatusPill></div><p className="mt-1 text-[11px] text-slate-500">{resource.resource_type === "chat" ? "团队聊天" : "共享文档"}</p></div></div><div className="flex items-center gap-3"><span className={`text-[11px] ${resource.enabled ? "text-teal-100/75" : "text-slate-600"}`}>{resource.enabled ? "已启用" : "已停用"}</span><Button tone="quiet" className="min-h-8 px-3 py-1.5 text-[11px]" disabled={!canManage || busy} onClick={onToggle}>{busy ? "更新中…" : resource.enabled ? "停用" : "启用"}</Button></div></article>;
}

function MemberRow({ member, busy, canManage, onRole, onStatus }: { member: Member; busy: boolean; canManage: boolean; onRole: (role: Role) => void; onStatus: () => void }) {
  return <article className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/[0.08] bg-white/[0.02] p-4"><div className="flex min-w-0 items-center gap-3"><div className="grid size-9 shrink-0 place-items-center rounded-full border border-white/10 bg-white/[0.04] text-xs font-semibold text-teal-100">{member.display_name.slice(0, 1)}</div><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="truncate text-sm font-semibold text-slate-200">{member.display_name}</h3></div><p className="mt-1 text-[11px] text-slate-500">{memberStatus(member.status)}</p></div></div><div className="flex flex-wrap items-center gap-2"><select value={member.role} disabled={!canManage || busy} onChange={(event) => onRole(event.target.value as Role)} className="rounded-xl border border-white/10 bg-[#071719] px-3 py-2 text-xs text-slate-300 disabled:opacity-50" aria-label={`${member.display_name} 角色`}><option value="owner">管理员</option><option value="editor">编辑者</option><option value="viewer">查看者</option></select><Button tone="quiet" className="min-h-8 px-3 py-1.5 text-[11px]" disabled={!canManage || busy} onClick={onStatus}>{busy ? "更新中…" : member.status === "active" ? "停用" : "启用"}</Button></div></article>;
}
