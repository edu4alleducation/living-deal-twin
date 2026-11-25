"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";

import { useSession, WorkspaceShell } from "@/components/app-shell";
import { ConnectionsWorkspace } from "@/components/connections-workspace";
import { WorkflowSettings } from "@/components/workflow-settings";
import { Button, EmptyState, ErrorState, Icon, LoadingBlock, StatusPill } from "@/components/ui";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { Connection, Member, Role } from "@/lib/product-api/types";
import type { WorkspaceSettings } from "./settings-types";
import styles from "./settings.module.css";

const links = [
  { href: "/settings/team", title: "团队与成员", description: "查看平台访问角色，维护成员的业务职责说明。", icon: "users" },
  { href: "/settings/responsibilities", title: "职责与分工", description: "编辑核心流程显示名称与额外协作事项。", icon: "network" },
  { href: "/settings/connections", title: "连接", description: "管理 Feishu 连接、共享资源和成员访问权限。", icon: "link" },
  { href: "/settings/rules", title: "规则", description: "了解自动化核验边界、升级时限与人工复核责任。", icon: "shield" },
  { href: "/settings/workspace", title: "工作区", description: "查看工作区身份、资料边界与数据保留范围。", icon: "building" },
] as const;

function subpageShell(title: string, description: string, children: ReactNode) {
  return <WorkspaceShell active="/settings" title={title} description={description} backHref="/settings" backLabel="返回设置">{children}</WorkspaceShell>;
}

export function SettingsLandingWorkspace() {
  const [connection, setConnection] = useState<Connection | null>(null);

  useEffect(() => {
    productApi.getConnections().then((result) => setConnection(result.items[0] ?? null)).catch(() => undefined);
  }, []);

  return <WorkspaceShell active="/settings" title="工作区设置" description="按用途管理团队访问、业务职责、连接与工作区规则。">
    <div className={`${styles.workspace} ${styles.landing}`}>
      <nav className={styles.settingsNavigation} aria-label="工作区设置分区">
        {links.map((item) => <Link className={styles.settingsCard} href={item.href} key={item.href}>
          <span className={styles.settingsCardIcon}><Icon name={item.icon} size={19} /></span>
          <span className={styles.settingsCardCopy}><strong>{item.title}</strong><span>{item.description}</span></span>
          <Icon name="chevron" size={17} />
        </Link>)}
      </nav>
      {connection ? <section className={styles.quickStatus} aria-label="连接概览">
        <div className={styles.quickStatusHeading}><div><h2>连接概览</h2><p>{connection.tenant_name ?? "Feishu"} · {connection.resources.length} 项共享资源</p></div><Link href="/settings/connections">查看连接</Link></div>
        <div className={styles.quickResources}><span><Icon name="link" size={15} />连接状态：{connection.status === "active" ? "已连接" : connection.status === "needs_setup" ? "待配置" : connection.status === "unavailable" ? "暂不可用" : "已停用"}</span><span><Icon name="layers" size={15} />共享资源仅在连接页面管理</span></div>
      </section> : null}
      <p className={styles.landingFootnote}>业务职责记录不会改变平台访问角色，也不会让系统根据成员名称推断新的自动流程。</p>
    </div>
  </WorkspaceShell>;
}

export function TeamSettingsWorkspace() {
  return subpageShell("团队与成员", "区分平台访问角色与团队对业务事项的职责说明。", <TeamSettingsContent />);
}

function TeamSettingsContent() {
  const sessionState = useSession();
  const canReadMembers = sessionState.session?.role === "owner";
  const [members, setMembers] = useState<Member[]>([]);
  const [settings, setSettings] = useState<WorkspaceSettings | null>(null);
  const [descriptions, setDescriptions] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [busyMember, setBusyMember] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [memberError, setMemberError] = useState("");
  const [memberOpenId, setMemberOpenId] = useState("");
  const [memberRole, setMemberRole] = useState<Role>("viewer");
  const canManageMembers = sessionState.session?.capabilities.includes("members_manage") ?? false;

  useEffect(() => {
    if (sessionState.loading) return;
    if (!canReadMembers) {
      return;
    }
    let cancelled = false;
    Promise.all([productApi.getMembers(), productApi.getOnboarding()]).then(([memberResult, onboarding]) => {
      if (cancelled) return;
      const nextSettings = onboarding.settings;
      setMembers(memberResult.items);
      setSettings(nextSettings);
      setDescriptions(nextSettings.member_descriptions ?? {});
    }).catch((reason: unknown) => {
      if (!cancelled) setStatus(reason instanceof ApiError ? reason.message : "团队信息暂时无法读取。");
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [canReadMembers, sessionState.loading]);

  async function saveDescriptions() {
    if (!settings || busy) return;
    setBusy(true);
    setStatus("");
    const normalizedDescriptions = Object.fromEntries(
      Object.entries(descriptions)
        .map(([memberId, description]) => [memberId, description.trim()])
        .filter(([, description]) => description),
    );
    try {
      const latest = await productApi.getOnboarding();
      const view = await productApi.saveWorkflowSettings({
        ...latest.settings,
        member_descriptions: normalizedDescriptions,
      });
      setSettings(view.settings);
      setDescriptions(view.settings.member_descriptions ?? {});
      setStatus("成员职责说明已保存。");
    } catch (reason) {
      setStatus(reason instanceof ApiError ? reason.message : "成员职责说明暂时无法保存。");
    } finally {
      setBusy(false);
    }
  }

  async function addMember() {
    if (!canManageMembers || !memberOpenId.trim() || busyMember) return;
    setBusyMember("add-member");
    setMemberError("");
    try {
      const member = await productApi.addMember(memberOpenId.trim(), memberRole);
      setMembers((current) => current.some((candidate) => candidate.id === member.id)
        ? current.map((candidate) => candidate.id === member.id ? member : candidate)
        : [...current, member]);
      setMemberOpenId("");
      setStatus(`已授权 ${member.display_name}。`);
    } catch (reason) {
      setMemberError(reason instanceof ApiError ? reason.message : "成员未能授权；请确认 Feishu Open ID 已由业务服务识别。");
    } finally {
      setBusyMember(null);
    }
  }

  async function updateMember(member: Member, changes: { role?: Role; status?: Member["status"] }) {
    if (!canManageMembers || busyMember) return;
    setBusyMember(member.id);
    setMemberError("");
    try {
      const updated = await productApi.updateMember(member.id, member.revision, changes);
      setMembers((current) => current.map((candidate) => candidate.id === updated.id ? updated : candidate));
      setStatus(`${updated.display_name} 的访问设置已更新。`);
    } catch (reason) {
      setMemberError(reason instanceof ApiError ? reason.message : "成员设置未能更新；请刷新后重试。");
      if (reason instanceof ApiError && [409, 412].includes(reason.status)) window.location.reload();
    } finally {
      setBusyMember(null);
    }
  }

  if (!canReadMembers && !sessionState.loading) return <div className={styles.workspace}><EmptyState icon="user" title="成员职责由管理员维护" description="当前平台访问角色可以继续使用已授权功能；请联系工作区管理员更新成员职责说明。" /></div>;
  if (loading) return <div className={styles.workspace}><div className="glass-panel rounded-3xl p-7"><LoadingBlock lines={5} /></div></div>;
  if (status && !members.length) return <div className={styles.workspace}><ErrorState message={status} onRetry={() => window.location.reload()} /></div>;

  return <div className={`${styles.workspace} ${styles.teamWorkspace}`}>
    <section className="glass-panel rounded-3xl p-5 sm:p-7">
      <div className={styles.subpageHeading}><div><h2>平台访问角色</h2><p>角色决定成员可以读取或修改哪些工作区数据。</p></div><StatusPill tone="muted">{members.length} 位成员</StatusPill></div>
      <div className={styles.memberList}>
        {members.map((member) => <article className={styles.teamMember} key={member.user_id}>
          <div className={styles.memberIdentity}><span className={styles.memberAvatar}>{member.display_name.slice(0, 1)}</span><div><h3>{member.display_name}</h3><p>{member.status === "active" ? "已启用" : "已停用"}</p></div></div>
          <div className={styles.memberAccessControls}><StatusPill tone={member.role === "owner" ? "good" : "muted"}>{member.role === "owner" ? "管理员" : member.role === "editor" ? "编辑者" : "查看者"}</StatusPill>{canManageMembers ? <><select value={member.role} disabled={busyMember === member.id} onChange={(event) => void updateMember(member, { role: event.target.value as Role })} aria-label={`${member.display_name} 角色`}><option value="owner">管理员</option><option value="editor">编辑者</option><option value="viewer">查看者</option></select><Button type="button" tone="quiet" className="min-h-8 px-3 py-1.5 text-[11px]" disabled={busyMember === member.id} onClick={() => void updateMember(member, { status: member.status === "active" ? "disabled" : "active" })}>{member.status === "active" ? "停用" : "启用"}</Button></> : null}</div>
          <label className={styles.memberDescription}>业务职责说明<textarea maxLength={255} value={descriptions[member.user_id] ?? ""} aria-label={`${member.display_name} 的业务职责说明`} onChange={(event) => setDescriptions((current) => ({ ...current, [member.user_id]: event.target.value }))} placeholder="例如：负责德国客户询盘与报价协调" /></label>
        </article>)}
      </div>
      {canManageMembers ? <details open className={styles.teamAddMember}><summary><span><Icon name="user" size={16} />授权新成员</span><small>管理员</small></summary><div><p>输入已验证的 Feishu Open ID。</p><div><input value={memberOpenId} onChange={(event) => setMemberOpenId(event.target.value)} placeholder="例如 ou_xxx" aria-label="Feishu Open ID" /><select value={memberRole} onChange={(event) => setMemberRole(event.target.value as Role)} aria-label="新成员平台角色"><option value="viewer">查看者</option><option value="editor">编辑者</option><option value="owner">管理员</option></select><Button type="button" onClick={() => void addMember()} disabled={!memberOpenId.trim() || busyMember === "add-member"}>{busyMember === "add-member" ? "授权中…" : "授权成员"}</Button></div></div></details> : null}
      {memberError ? <p role="alert" className={styles.memberError}>{memberError}</p> : null}
      <div className={styles.formActions}><Button onClick={() => void saveDescriptions()} disabled={busy}>{busy ? "保存中…" : "保存成员说明"}</Button>{status ? <p role="status">{status}</p> : null}</div>
    </section>
    <p className={styles.pageNote}>访问角色来自工作区成员授权；职责说明只是团队协作信息，不会提升权限或触发未配置的自动流程。</p>
  </div>;
}

export function ResponsibilitiesSettingsWorkspace() {
  return subpageShell("职责与分工", "保留核心流程路由，明确哪些职责是团队约定而不是平台权限。", <ResponsibilitiesSettingsContent />);
}

function ResponsibilitiesSettingsContent() {
  const sessionState = useSession();
  const canReadMembers = sessionState.session?.role === "owner";
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    if (sessionState.loading) return;
    if (!canReadMembers) {
      return;
    }
    let cancelled = false;
    productApi.getMembers().then((result) => {
      if (!cancelled) setMembers(result.items);
    }).catch((reason: unknown) => {
      if (!cancelled) setError(reason instanceof ApiError ? reason.message : "成员信息暂时无法读取。");
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [canReadMembers, sessionState.loading]);

  if (!canReadMembers && !sessionState.loading) return <div className={styles.workspace}><EmptyState icon="shield" title="职责设置仅管理员可编辑" description="当前角色可以查看已授权工作区内容；请联系管理员维护核心流程负责人。" /></div>;
  if (loading) return <div className={styles.workspace}><div className="glass-panel rounded-3xl p-7"><LoadingBlock lines={8} /></div></div>;
  if (error) return <div className={styles.workspace}><ErrorState message={error} onRetry={() => window.location.reload()} /></div>;
  return <div className={styles.workspace}><WorkflowSettings members={members} /></div>;
}

export function ConnectionsSettingsWorkspace() {
  return <ConnectionsWorkspace />;
}

export function RulesSettingsWorkspace() {
  return subpageShell("规则", "设置核验升级时限与报价前的公开记录核验要求。", <RulesSettingsContent />);
}

function RulesSettingsContent() {
  const sessionState = useSession();
  if (sessionState.loading) return <div className={styles.workspace}><div className="glass-panel rounded-3xl p-7"><LoadingBlock lines={6} /></div></div>;
  if (sessionState.session?.role !== "owner") return <div className={styles.workspace}><EmptyState icon="shield" title="规则设置仅管理员可编辑" description="当前角色可以继续使用已授权功能；请联系管理员维护核验规则。" /></div>;
  return <div className={styles.workspace}><WorkflowSettings focus="rules" /></div>;
}

export function WorkspaceSettingsWorkspace() {
  const sessionState = useSession();
  const workspace = sessionState.session?.workspace;
  return subpageShell("工作区", "查看当前团队工作区的身份与资料边界。", <div className={`${styles.workspace} ${styles.infoWorkspace}`}>
    <section className="glass-panel rounded-3xl p-5 sm:p-7"><div className={styles.subpageHeading}><div><h2>{workspace?.name ?? "当前工作区"}</h2><p>工作区身份由团队会话确定，成员权限与连接配置由管理员维护。</p></div><StatusPill tone="good">团队模式</StatusPill></div><dl className={styles.workspaceFacts}><div><dt>工作区资料</dt><dd>公司、产品、商机和证据按当前工作区隔离。</dd></div><div><dt>主公司</dt><dd>{workspace?.primary_company_id ? "已配置公司资料" : "尚未配置公司资料"}</dd></div><div><dt>数据来源</dt><dd>连接资源的访问状态由服务端返回；本地样例会明确标注为合成数据。</dd></div></dl></section>
  </div>);
}
