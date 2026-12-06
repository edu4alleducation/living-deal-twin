"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";

import { RegionLabel } from "@/components/region-label";
import { Icon } from "@/components/ui";
import { regionLabel } from "@/lib/display-format";
import { productApi } from "@/lib/product-api/client";

import { industries, type Industry, type OfficialCompliancePdf } from "../compliance/catalog";
import styles from "./workspace.module.css";

export type OfficialPath = [] | [Industry] | [Industry, string];

export function FolderGrid({ entries, disabled = false }: {
  entries: ({ id: string; name: ReactNode } & ({ open: () => void } | { href: string }))[];
  disabled?: boolean;
}) {
  return <ul className={styles.folderGrid}>
    {entries.map(entry => {
      const content = <>
        <span className={styles.folderIcon} aria-hidden="true"><i /></span>
        <span>{entry.name}</span>
      </>;
      return <li key={entry.id}>{"href" in entry
        ? <Link className={styles.folderButton} href={entry.href} prefetch={false}>{content}</Link>
        : <button type="button" className={styles.folderButton} disabled={disabled} onClick={entry.open}>{content}</button>}</li>;
    })}
  </ul>;
}

function officialUrl(raw: string) {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function OfficialFolderContents({ path, onNavigate }: {
  path: OfficialPath;
  onNavigate: (path: OfficialPath) => void;
}) {
  const [result, setResult] = useState<{ attempt: number; items: OfficialCompliancePdf[] | null }>();
  const [attempt, setAttempt] = useState(0);
  const [industry, market] = path;
  const items = result?.attempt === attempt ? result.items : undefined;

  useEffect(() => {
    let current = true;
    productApi.getOfficialCompliancePdfs().then(result => {
      if (current) setResult({ attempt, items: result.items });
    }).catch(() => {
      if (current) setResult({ attempt, items: null });
    });
    return () => { current = false; };
  }, [attempt]);

  const title = market ? <RegionLabel value={market} /> : industry ? industries[industry].label : "合规资料";
  const industryFiles = items?.filter(file => industry && file.industries.includes(industry)) ?? [];
  const marketCodes = [...new Set(industryFiles.map(file => file.market))]
    .sort((a, b) => regionLabel(a).localeCompare(regionLabel(b), "zh-CN"));
  const files = industryFiles.filter(file => file.market === market);

  return <section className={styles.collection} aria-labelledby="official-folder">
    <header className={styles.officialHeader}>
      <h2 id="official-folder">{title}</h2>
      <span>官方资料 · 只读</span>
    </header>
    {!industry ? <FolderGrid entries={(Object.keys(industries) as Industry[]).map(key => ({
      id: key, name: industries[key].label, open: () => onNavigate([key]),
    }))} /> : items === undefined ? <p role="status">正在读取官方资料…</p> : items === null ? (
      <div className={styles.notice} role="alert">
        暂时无法读取官方资料。
        <button type="button" onClick={() => setAttempt(value => value + 1)}>重试</button>
      </div>
    ) : !market ? (
      marketCodes.length > 0 ? <FolderGrid entries={marketCodes.map(code => ({
        id: code, name: <RegionLabel value={code} />, open: () => onNavigate([industry, code]),
      }))} /> : <p>此行业暂无官方 PDF。</p>
    ) : files.length ? <ul className={styles.fileList}>
      {files.map(file => {
        const href = officialUrl(file.pdfUrl);
        const source = officialUrl(file.sourceUrl);
        return <li key={file.id} className={styles.officialFile}>
          <div className={styles.officialFileTitle}>
            <Icon name="file" size={22} />
            <div><strong>{file.title}</strong><span>{file.publisher}</span></div>
          </div>
          <div className={styles.officialFileLinks}>
            {href && <a href={href} target="_blank" rel="noreferrer" aria-label={`查看官方 PDF · ${file.title}`}>查看官方 PDF<Icon name="external" size={13} /></a>}
            {source && <a href={source} target="_blank" rel="noreferrer" aria-label={`发布页面 · ${file.title}`}>发布页面<Icon name="external" size={13} /></a>}
          </div>
        </li>;
      })}
    </ul> : <p>此国家或地区暂无官方 PDF。</p>}
  </section>;
}
