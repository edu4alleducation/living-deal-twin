"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { Dropdown } from "@/components/dropdown";
import { useSession } from "@/components/app-shell";
import { RegionLabel } from "@/components/region-label";
import { Icon } from "@/components/ui";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { DealDetail } from "@/lib/product-api/types";
import { companyFileCategories, companyFilesHref, type CompanyFileCategory, type FileTarget, type WorkspaceFile, type WorkspaceFileList, type WorkspaceFolder } from "@/lib/product-api/workspace-files";

import { industries } from "../compliance/catalog";
import { FolderGrid, OfficialFolderContents, type OfficialPath } from "./official-folders";
import styles from "./workspace.module.css";

const labels: Record<string, string> = { met: "已通过", not_met: "未通过", unresolved: "待核验", stale: "需重新核验", not_applicable: "不适用" };
const inputStyle = "rounded border border-slate-600 bg-slate-950 px-3 py-2 text-slate-100";

export function FilesWorkspace({ companyId, companyCategory, embedded = false, initialFolder, initialFile }: {
  companyId?: string;
  companyCategory?: CompanyFileCategory;
  embedded?: boolean;
  initialFolder?: string;
  initialFile?: string;
}) {
  const { session, source } = useSession();
  const [inlineCategory, setInlineCategory] = useState<CompanyFileCategory>();
  const [path, setPath] = useState<WorkspaceFolder[]>([]);
  const [officialPath, setOfficialPath] = useState<OfficialPath | null>(null);
  const [listing, setListing] = useState<WorkspaceFileList | null>(null);
  const [folderName, setFolderName] = useState("");
  const [selected, setSelected] = useState<WorkspaceFile | null>(null);
  const [title, setTitle] = useState("");
  const [moveTo, setMoveTo] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [targets, setTargets] = useState<{ id: string; title: string }[]>([]);
  const [linkedDeal, setLinkedDeal] = useState("");
  const [targetKind, setTargetKind] = useState<FileTarget["kind"]>("deal");
  const [targetDeal, setTargetDeal] = useState<DealDetail | null>(null);
  const [targetRequirement, setTargetRequirement] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [openingFolder, setOpeningFolder] = useState(Boolean(initialFolder));
  const input = useRef<HTMLInputElement>(null);
  const folder = path.at(-1);
  const category = embedded ? inlineCategory : companyCategory;
  const editable = (!companyId || source === "backend") && (session?.role === "editor" || session?.role === "owner");

  useEffect(() => {
    if (!session || !initialFolder) return;
    let current = true;
    productApi.getWorkspaceFolderPath(initialFolder).then(result => {
      if (current) setPath(result);
    }).catch(reason => {
      if (current) setError(reason instanceof ApiError ? reason.message : "暂时无法读取文件夹。");
    }).finally(() => {
      if (current) setOpeningFolder(false);
    });
    return () => { current = false; };
  }, [session, initialFolder]);

  useEffect(() => {
    if (!session || openingFolder) return;
    let current = true;
    const request = companyId && !folder
      ? productApi.listCompanyWorkspaceFiles(companyId, category)
      : productApi.listWorkspaceFiles(folder?.id);
    request.then(result => {
      if (!current) return;
      setListing(result);
      if (initialFile && (folder?.id ?? undefined) === initialFolder) {
        const file = result.files.find(item => item.id === initialFile);
        if (file) selectFile(file);
      }
    }).catch(reason => {
      if (current) setError(reason instanceof ApiError ? reason.message : "暂时无法读取文件。");
    });
    return () => { current = false; };
  }, [session, folder, companyId, category, initialFile, initialFolder, openingFolder, reload]);

  async function writableFolder() {
    if (folder) return folder.id;
    if (!companyId) return null;
    return (await productApi.ensureCompanyWorkspaceFolder(companyId, category)).id;
  }

  function selectFile(file: WorkspaceFile) {
    setSelected(file);
    setTitle(file.assessment?.title ?? "");
    setMoveTo(file.folder_id);
    setMoving(false);
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (reason) { setError(reason instanceof ApiError ? reason.message : "暂时无法完成，请重试。"); }
    finally { setBusy(false); }
  }

  function navigate(next: WorkspaceFolder[], nextCategory: CompanyFileCategory | null = category ?? null) {
    if (embedded && busy) return;
    const targetCategory = nextCategory ?? undefined;
    const changed = next.at(-1)?.id !== folder?.id || targetCategory !== category;
    setOfficialPath(null);
    if (changed) {
      setPath(next);
      setListing(null);
      if (embedded) {
        setInlineCategory(targetCategory);
        setFolderName("");
      }
    }
    if (changed || !embedded) setError("");
    setSelected(null);
    setTargets([]);
    setTargetDeal(null);
  }

  function openOfficial(next: OfficialPath) {
    setOfficialPath(next);
    setError("");
    setSelected(null);
  }

  function loadTargets(kind: FileTarget["kind"]) {
    setTargetKind(kind);
    setLinkedDeal("");
    setTargetDeal(null);
    setTargetRequirement("");
    return run(async () => {
      if (kind === "product") {
        const result = await productApi.getKnowledge();
        setTargets(result.products.map(product => ({ id: product.id, title: product.name })));
      } else if (kind === "company") {
        const result = await productApi.listCompanies({ limit: 100 });
        setTargets(result.items.map(company => ({ id: company.id, title: company.legal_name })));
      } else {
        const result = await productApi.listDeals({ status: "active", limit: 100 });
        setTargets(result.items);
      }
    });
  }

  if (!session) return <p role="status">正在确认工作区…</p>;

  const [industry, market] = officialPath ?? [];
  const crumbs = officialPath ? [
    { key: "compliance", label: "合规资料", open: () => openOfficial([]) },
    ...(industry ? [{ key: industry, label: industries[industry].label, open: () => openOfficial([industry]) }] : []),
    ...(market ? [{ key: market, label: <RegionLabel value={market} />, open: () => openOfficial(officialPath) }] : []),
  ] : [
    ...(category ? [{ key: category, label: companyFileCategories[category], open: () => navigate([]) }] : []),
    ...path.map((entry, index) => ({ key: entry.id, label: entry.name, open: () => navigate(path.slice(0, index + 1)) })),
  ];
  const companyCategoryEntries = companyId && !category && !folder
    ? (Object.entries(companyFileCategories) as [CompanyFileCategory, string][]).map(([key, name]) => ({
        id: key, name, ...(embedded ? { open: () => navigate([], key) } : { href: companyFilesHref(companyId, key) }),
      }))
    : [];
  const visibleFolders = listing?.folders ?? [];
  return <div className={styles.workspace} data-embedded={embedded || undefined}>
    {(!embedded || crumbs.length > 0) && <nav aria-label="文件夹路径">
      <ol className={styles.breadcrumbs}>
        {embedded ? <li><button type="button" disabled={busy} onClick={() => navigate([], null)}>公司文件</button></li> : companyId ? <>
          <li>{companyId === session.workspace.primary_company_id
            ? <Link href="/knowledge" prefetch={false}>我们公司</Link>
            : <Link href={`/companies/${encodeURIComponent(companyId)}`} prefetch={false}>公司资料</Link>}</li>
          <li><Icon name="chevron" size={13} /><Link aria-current={!crumbs.length ? "location" : undefined} href={companyFilesHref(companyId)} prefetch={false}>公司文件</Link></li>
        </> : <li><button type="button" aria-current={!crumbs.length ? "location" : undefined} onClick={() => navigate([])}>全部文件</button></li>}
        {crumbs.map((crumb, index) => <li key={crumb.key}>
          <Icon name="chevron" size={13} />
          <button type="button" disabled={embedded && busy} aria-current={index === crumbs.length - 1 ? "location" : undefined} onClick={crumb.open}>{crumb.label}</button>
        </li>)}
      </ol>
    </nav>}
    {officialPath !== null ? <OfficialFolderContents path={officialPath} onNavigate={openOfficial} /> : <>
    {editable && <div className={styles.toolbar}>
      <button type="button" className={inputStyle} disabled={busy} onClick={() => input.current?.click()}>上传 PDF</button>
      <input ref={input} type="file" accept=".pdf,application/pdf" hidden onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void run(async () => {
          selectFile(await productApi.uploadWorkspaceFile(file, await writableFolder()));
          setReload(value => value + 1);
        });
      }} />
      {!companyId && <form className={styles.createFolder} onSubmit={event => {
        event.preventDefault();
        if (busy || !folderName.trim()) return;
        void run(async () => {
          await productApi.createWorkspaceFolder(folderName, await writableFolder());
          setFolderName("");
          setReload(value => value + 1);
        });
      }}>
        <input className={inputStyle} aria-label="文件夹名称" placeholder="文件夹名称" value={folderName} maxLength={120}
          onChange={event => setFolderName(event.target.value)} />
        <button className={inputStyle} disabled={busy || !folderName.trim()}>新建文件夹</button>
      </form>}
    </div>}
    {error && <p role="alert" className="text-amber-200">{error} {embedded && !listing && (
      <button className={styles.retry} type="button" onClick={() => {
        setError("");
        setReload(value => value + 1);
      }}>重试</button>
    )}</p>}
    {busy && <p role="status">正在处理…</p>}
    {embedded && !listing && !error && <p role="status">正在读取文件…</p>}
    {((!companyId && !folder) || companyCategoryEntries.length > 0 || visibleFolders.length > 0) && <section className={styles.collection} aria-labelledby="workspace-folders">
      <h2 id="workspace-folders">文件夹</h2>
      <FolderGrid disabled={embedded && busy} entries={[
        ...(!companyId && !folder ? [{ id: "official-compliance", name: "合规资料", open: () => openOfficial([]) }] : []),
        ...companyCategoryEntries,
        ...visibleFolders.map(entry => ({ ...entry, open: () => navigate([...path, entry]) })),
      ]} />
    </section>}
    {!!listing?.files.length && <section className={styles.collection} aria-labelledby="workspace-pdfs">
      <h2 id="workspace-pdfs">PDF 文件</h2>
      <ul className={styles.fileList}>
        {listing.files.map(file => <li key={file.id}>
          <button type="button" className={styles.fileButton} aria-expanded={selected?.id === file.id} onClick={() => selectFile(file)}>
            <Icon name="file" size={19} /><span>{file.filename}</span>
          </button>
        </li>)}
      </ul>
    </section>}
    {(folder || category) && listing && !listing.files.length && !listing.folders.length && <p>此文件夹暂无文件。</p>}
    {selected && <section className="signal-inset grid gap-3 p-4" aria-label="文件详情">
      <h2 className="text-lg font-semibold">{selected.filename}</h2>
      <div className="flex flex-wrap gap-3">
        {embedded && <a className="text-sky-300" href={`/api/v1/files/${selected.id}/download?inline=true`}
          target="_blank" rel="noreferrer">打开 PDF <Icon name="external" size={14} /></a>}
        <a className="text-sky-300" href={`/api/v1/files/${selected.id}/download`}>下载原始 PDF</a>
      </div>
      {selected.links.map(link => <Link className="text-sky-300" key={`${link.kind}:${link.id}`}
        href={`/${link.kind === "deal" ? "twins" : link.kind === "company" ? "companies" : "knowledge/products"}/${link.id}`} prefetch={false}>
        {link.kind === "deal" ? "打开关联商机" : link.kind === "company" ? "打开关联公司" : "打开关联产品"}
      </Link>)}
      {editable && <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={inputStyle} disabled={busy} onClick={() => void run(async () => {
          selectFile(await productApi.assessWorkspaceEnquiry(selected.id));
          setReload(value => value + 1);
        })}>{selected.assessment?.status === "ready" ? "重新评估" : "评估询盘"}</button>
        <button type="button" className={inputStyle} onClick={() => setMoving(value => !value)}>移动文件</button>
        <button type="button" className={inputStyle} disabled={busy} onClick={() => void loadTargets("deal")}>选择关联商机</button>
        <button type="button" className={inputStyle} disabled={busy} onClick={() => void loadTargets("company")}>关联公司</button>
        <button type="button" className={inputStyle} disabled={busy} onClick={() => void loadTargets("product")}>关联产品</button>
      </div>}
      {moving && <FolderMove folderId={moveTo} setFolderId={setMoveTo} busy={busy} save={() => void run(async () => {
        selectFile(await productApi.moveWorkspaceFile(selected.id, moveTo));
        setReload(value => value + 1);
      })} />}
      {targets.length > 0 && <form className="flex flex-wrap gap-2" onSubmit={event => {
        event.preventDefault();
        if (linkedDeal) void run(async () => selectFile(
          await productApi.linkWorkspaceFile(selected.id, { kind: targetKind, id: linkedDeal }),
        ));
      }}>
        <Dropdown label="关联记录" value={linkedDeal} onChange={value => {
          setLinkedDeal(value);
          setTargetDeal(null);
          setTargetRequirement("");
          if (targetKind === "deal" && value) void run(async () => setTargetDeal(await productApi.getDeal(value)));
        }} options={[{ value: "", label: "请选择记录" }, ...targets.map(deal => ({ value: deal.id, label: deal.title }))]} />
        <button className={inputStyle} disabled={!linkedDeal || busy}>关联</button>
      </form>}
      {targetDeal && targetDeal.requirements.length > 0 && <div className="flex flex-wrap gap-2">
        <Dropdown label="核验要求" value={targetRequirement} onChange={setTargetRequirement} options={[
          { value: "", label: "选择要核验的要求" },
          ...targetDeal.requirements.map(requirement => ({ value: requirement.id, label: requirement.label })),
        ]} />
        <button className={inputStyle} type="button" disabled={busy || !targetRequirement} onClick={() => void run(async () => {
          selectFile(await productApi.applyWorkspaceFile(selected.id, targetDeal.id, targetRequirement, targetDeal.revision));
          setTargetDeal(await productApi.getDeal(targetDeal.id));
          setReload(value => value + 1);
        })}>核验这份资料</button>
      </div>}
      {selected.assessment?.status === "needs_input" && <p>这份文件需要确认用途。可先关联到已有商机。</p>}
      {selected.assessment?.status === "ready" && <form className="grid gap-3" onSubmit={event => {
        event.preventDefault();
        void run(async () => {
          selectFile(await productApi.approveWorkspaceEnquiry(selected.id, title));
          setReload(value => value + 1);
        });
      }}>
        <label>商机名称 <input className={inputStyle} value={title} onChange={event => setTitle(event.target.value)} readOnly={!editable} required /></label>
        <p>{selected.assessment.buyer} · <RegionLabel value={selected.assessment.market} /></p>
        {selected.assessment.products?.map(product => <p key={product.id}>{product.name}</p>)}
        {selected.assessment.requirements?.map((requirement, index) => <p key={index}>{requirement}</p>)}
        <ul className="grid gap-2">{selected.assessment.findings?.map((finding, index) => <li key={index}>
          <strong>{labels[finding.status] ?? finding.status}</strong> · {finding.explanation}
        </li>)}</ul>
        {Array.from(new Set(selected.assessment.sources)).filter(url => /^https?:\/\//i.test(url)).map(url =>
          <a key={url} className="text-sky-300" href={url} target="_blank" rel="noreferrer">{url}</a>,
        )}
        {editable && <button className={inputStyle} disabled={busy || !title.trim()}>确认创建商机</button>}
      </form>}
    </section>}
    </>}
  </div>;
}

function FolderMove({ folderId, setFolderId, save, busy }: {
  folderId: string | null;
  setFolderId: (id: string | null) => void;
  save: () => void;
  busy: boolean;
}) {
  const [children, setChildren] = useState<WorkspaceFolder[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    productApi.listWorkspaceFiles(folderId ?? undefined).then(result => {
      if (current) setChildren(result.folders);
    }).catch(() => { if (current) setError("暂时无法读取文件夹。"); });
    return () => { current = false; };
  }, [folderId]);
  return <div className="flex flex-wrap items-center gap-3">
    <button type="button" className={inputStyle} onClick={() => setFolderId(null)}>全部文件</button>
    {children.map(child => <button key={child.id} type="button" className={inputStyle} onClick={() => setFolderId(child.id)}>{child.name} /</button>)}
    <button type="button" className={inputStyle} disabled={busy} onClick={save}>移到此处</button>
    {error && <p role="alert">{error}</p>}
  </div>;
}
