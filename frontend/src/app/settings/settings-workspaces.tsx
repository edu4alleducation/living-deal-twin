"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";

import { Dropdown } from "@/components/dropdown";
import { useSession, WorkspaceShell } from "@/components/app-shell";
import { ConnectionsWorkspace } from "@/components/connections-workspace";
import { WorkflowSettings } from "@/components/workflow-settings";
import { Button, ErrorState, Icon, LoadingBlock, StatusPill } from "@/components/ui";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { Connection, Member, Role } from "@/lib/product-api/types";
import type { WorkspaceSettings } from "./settings-types";
import styles from "./settings.module.css";

const links = [
  { href: "/settings/team", title: "团队与成员", description: "查看成员权限与业务职责。", icon: "users" },
  { href: "/settings/responsibilities", title: "职责与分工", description: "安排流程负责人和协作事项。", icon: "network" },
  { href: "/settings/connections", title: "连接", description: "管理 Feishu 连接、共享资源和成员访问权限。", icon: "link" },
  { href: "/settings/rules", title: "规则", description: "管理核验时限与人工复核要求。", icon: "shield" },
  { href: "/settings/workspace", title: "工作区", description: "查看当前团队和公司资料状态。", icon: "building" },
] as const;

function connectionStatusLabel(status: Connection["status"]) {
  return ({ needs_setup: "待配置", active: "已连接", unavailable: "暂不可用", disabled: "已停用" } as Record<Connection["status"], string>)[status];
}

function subpageShell(title: string, description: string, children: ReactNode) {
  return <WorkspaceShell active="/settings" title={title} description={description} backHref="/settings" backLabel="返回设置">{children}</WorkspaceShell>;
}

export function SettingsLandingWorkspace() {
  const [connection, setConnection] = useState<Connection | null>(null);

  useEffect(() => {
    productApi.getConnections().then((result) => setConnection(result.items[0] ?? null)).catch(() => undefined);
  }, []);

  return <WorkspaceShell active="/settings">
    <div className={`${styles.workspace} ${styles.landing}`}>
      <header className={styles.ownedPageHeader}>
        <h1>工作区设置</h1>
        <p>按用途管理团队访问、业务职责、连接与工作区规则。</p>
      </header>
      <div className={styles.landingLayout}>
        <nav className={styles.settingsNavigation} aria-label="工作区设置分区">
          {links.map((item) => <Link className={styles.settingsCard} href={item.href} prefetch={false} key={item.href}>
            <span className={styles.settingsCardIcon}><Icon name={item.icon} size={18} /></span>
            <span className={styles.settingsCardCopy}><strong className={styles.settingsCardTitle}>{item.title}</strong><span className={styles.settingsCardDescription}>{item.description}</span></span>
            <span className={styles.settingsCardMeta}>{["/settings/team", "/settings/responsibilities", "/settings/rules"].includes(item.href) ? <AdminAccessHint /> : null}</span>
            <Icon name="chevron" size={17} />
          </Link>)}
        </nav>
        {connection ? <section className={styles.quickStatus} aria-label="连接概览">
          <div className={styles.quickStatusHeading}><div><h2>飞书业务连接</h2><p>{connection.tenant_name ?? "Feishu"} · {connection.resources.length} 项共享资源</p></div><Link href="/settings/connections" prefetch={false}>查看连接</Link></div>
          <div className={styles.quickResources}>
            <span className={styles.connectionState} data-status={connection.status}><span className={styles.statusDot} aria-hidden="true" />连接状态：{connectionStatusLabel(connection.status)}</span>
            <span><Icon name="layers" size={15} />聊天与文档授权</span>
          </div>
          <p className={styles.landingFootnote}>飞书登录与聊天、文档授权分别管理。</p>
        </section> : null}
      </div>
    </div>
  </WorkspaceShell>;
}

function AdminAccessHint() {
  const { session } = useSession();
  return session && session.role !== "owner" ? <small className={styles.accessHint}>管理员可查看与维护</small> : null;
}

export function TeamSettingsWorkspace() {
  return subpageShell("团队与成员", "区分平台访问角色与团队对业务事项的职责说明。", <TeamSettingsContent />);
}

const roleOptions = [
  { value: "owner", label: "管理员" },
  { value: "editor", label: "编辑者" },
  { value: "viewer", label: "查看者" },
];
const newMemberRoleOptions = [...roleOptions].reverse();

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
      const latest = await productApi.getFreshOnboarding();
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

  if (!sessionState.loading && !sessionState.session) return <ErrorState message="暂时无法确认当前成员权限。" onRetry={sessionState.retry} />;
  if (!canReadMembers && !sessionState.loading) return <div className={styles.workspace}><RestrictedSettings area="团队成员" detail="成员名单和职责说明由管理员维护。" /></div>;
  if (loading) return <div className={styles.workspace}><div className="glass-panel rounded-3xl p-7"><LoadingBlock lines={5} /></div></div>;
  if (status && !members.length) return <div className={styles.workspace}><ErrorState message={status} onRetry={() => window.location.reload()} /></div>;

  return <div className={`${styles.workspace} ${styles.teamWorkspace}`}>
    <section className="glass-panel rounded-3xl p-5 sm:p-7">
      <div className={styles.subpageHeading}><div><h2>平台访问角色</h2><p>角色决定成员可以读取或修改哪些工作区数据。</p></div><StatusPill tone="muted">{members.length} 位成员</StatusPill></div>
      <div className={styles.memberList}>
        {members.map((member) => <article className={styles.teamMember} key={member.user_id}>
          <div className={styles.memberIdentity}><span className={styles.memberAvatar}>{member.display_name.slice(0, 1)}</span><div><h3>{member.display_name}</h3><p>{member.status === "active" ? "已启用" : "已停用"}</p></div></div>
          <div className={styles.memberAccessControls}><StatusPill tone={member.role === "owner" ? "good" : "muted"}>{member.role === "owner" ? "管理员" : member.role === "editor" ? "编辑者" : "查看者"}</StatusPill>{canManageMembers ? <><Dropdown label={`${member.display_name} 角色`} value={member.role} disabled={busyMember === member.id}
            onChange={value => void updateMember(member, { role: value as Role })} options={roleOptions} /><Button type="button" tone="quiet" className="min-h-8 px-3 py-1.5 text-[11px]" disabled={busyMember === member.id} onClick={() => void updateMember(member, { status: member.status === "active" ? "disabled" : "active" })}>{member.status === "active" ? "停用" : "启用"}</Button></> : null}</div>
          <label className={styles.memberDescription}>业务职责说明<textarea maxLength={255} value={descriptions[member.user_id] ?? ""} aria-label={`${member.display_name} 的业务职责说明`} onChange={(event) => setDescriptions((current) => ({ ...current, [member.user_id]: event.target.value }))} placeholder="例如：负责德国客户询盘与报价协调" /></label>
        </article>)}
      </div>
      {canManageMembers ? <details open className={styles.teamAddMember}><summary><span><Icon name="user" size={16} />授权新成员</span><small>管理员</small></summary><div><p>输入已验证的 Feishu Open ID。</p><div><input value={memberOpenId} onChange={(event) => setMemberOpenId(event.target.value)} placeholder="例如 ou_xxx" aria-label="Feishu Open ID" /><Dropdown label="新成员平台角色" value={memberRole} onChange={value => setMemberRole(value as Role)} options={newMemberRoleOptions} /><Button type="button" onClick={() => void addMember()} disabled={!memberOpenId.trim() || busyMember === "add-member"}>{busyMember === "add-member" ? "授权中…" : "授权成员"}</Button></div></div></details> : null}
      {memberError ? <p role="alert" className={styles.memberError}>{memberError}</p> : null}
      <div className={styles.formActions}><Button onClick={() => void saveDescriptions()} disabled={busy}>{busy ? "保存中…" : "保存成员说明"}</Button>{status ? <p role="status">{status}</p> : null}</div>
    </section>
    <p className={styles.pageNote}>访问角色来自工作区成员授权；职责说明只是团队协作信息，不会提升权限或触发未配置的自动流程。</p>
  </div>;
}

export function ResponsibilitiesSettingsWorkspace() {
  return subpageShell("职责与分工", "安排流程负责人和团队协作事项。", <ResponsibilitiesSettingsContent />);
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

  if (!sessionState.loading && !sessionState.session) return <ErrorState message="暂时无法确认当前成员权限。" onRetry={sessionState.retry} />;
  if (!canReadMembers && !sessionState.loading) return <div className={styles.workspace}><RestrictedSettings area="职责与分工" detail="流程负责人及协作事项由管理员维护。" /></div>;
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
  if (!sessionState.session) return <ErrorState message="暂时无法确认当前成员权限。" onRetry={sessionState.retry} />;
  if (sessionState.session.role !== "owner") return <div className={styles.workspace}><RestrictedSettings area="核验规则" detail="核验时限和报价前检查由管理员维护。" /></div>;
  return <div className={styles.workspace}><WorkflowSettings focus="rules" /></div>;
}

function RestrictedSettings({ area, detail }: { area: string; detail: string }) {
  const { session } = useSession();
  return <section className={styles.restrictedSection}>
    <div className={styles.memberIdentity}><span className={styles.memberAvatar}>{session?.user.display_name.slice(0, 1)}</span><div><h2>{session?.user.display_name}</h2><p>{session?.role === "editor" ? "编辑者" : "查看者"}</p></div></div>
    <p>{detail} 当前账号没有查看{area}的权限。</p>
    <Link href="/settings" prefetch={false}>返回设置 <Icon name="arrow" size={14} /></Link>
  </section>;
}

export function WorkspaceSettingsWorkspace() {
  return subpageShell("工作区", "查看当前团队与公司资料状态。", <WorkspaceSettingsContent />);
}

function WorkspaceSettingsContent() {
  const sessionState = useSession();
  const workspace = sessionState.session?.workspace;
  if (sessionState.loading) return <LoadingBlock lines={4} />;
  if (!workspace) return <ErrorState message="暂时无法读取工作区信息。" onRetry={sessionState.retry} />;
  return <div className={`${styles.workspace} ${styles.infoWorkspace}`}>
    <section className="glass-panel rounded-3xl p-5 sm:p-7"><div className={styles.subpageHeading}><div><h2>{workspace.name}</h2><p>当前登录团队的资料与权限。</p></div></div><dl className={styles.workspaceFacts}><div><dt>资料范围</dt><dd>公司、产品、商机和证据仅在当前工作区内共享。</dd></div><div><dt>主公司</dt><dd><Link href="/knowledge" prefetch={false}>{workspace.primary_company_id ? "查看公司资料" : "设置公司资料"} →</Link></dd></div><div><dt>当前成员</dt><dd>{sessionState.session?.user.display_name} · {sessionState.session?.role === "owner" ? "管理员" : sessionState.session?.role === "editor" ? "编辑者" : "查看者"}</dd></div></dl></section>
    {sessionState.source === "backend" && <LinkPasswordForm csrf={sessionState.session?.csrf_token ?? ""} />}
  </div>;
}

function LinkPasswordForm({ csrf }: { csrf: string }) {
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function link(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/v1/auth/password/link", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({ email: values.get("email"), password: values.get("password") }),
      });
      setFailed(!response.ok);
      setNotice(response.ok ? "已关联邮箱登录。" : (await response.json()).error?.message ?? "暂时无法关联。");
      if (response.ok) form.reset();
    } catch { setFailed(true); setNotice("暂时无法关联，请稍后重试。"); }
    finally { setBusy(false); }
  }

  return <details className="glass-panel rounded-3xl p-5">
    <summary>关联邮箱登录</summary>
    <form className="mt-3 grid max-w-sm gap-3" onSubmit={link}>
      <label className="grid gap-1">已验证的邮箱<input name="email" type="email" required autoComplete="username" /></label>
      <label className="grid gap-1">邮箱账号密码<input name="password" type="password" required autoComplete="current-password" /></label>
      <Button disabled={busy || !csrf}>关联当前账号</Button>
      {notice && <p role={failed ? "alert" : "status"}>{notice}</p>}
    </form>
  </details>;
}
