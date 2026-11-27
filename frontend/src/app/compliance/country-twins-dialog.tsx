"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { CollectionPagination } from "@/components/collection-pagination";
import { Icon, stageLabel } from "@/components/ui";
import { getDetailNextStep } from "@/lib/deal-presentation";
import { peekApiRead, productApi } from "@/lib/product-api/client";
import type { DealDetail } from "@/lib/product-api/types";
import type { CompanyRelationship } from "./relationships";

import styles from "./country-twins-dialog.module.css";

const PAGE_SIZE = 10;
type TwinRow = {
  id: string;
  title: string;
  companies: CompanyRelationship["company"][];
};
type DetailState = { detail?: DealDetail; error?: boolean };

function countryTwins(companies: CompanyRelationship[]): TwinRow[] {
  const rows = new Map<string, TwinRow>();
  for (const { company, deals } of companies) {
    for (const deal of deals) {
      const row = rows.get(deal.id) ?? { ...deal, companies: [] };
      if (!row.companies.some(item => item.id === company.id)) row.companies.push(company);
      rows.set(deal.id, row);
    }
  }
  return [...rows.values()];
}

export function CountryTwinsDialog({ countryName, companies, loading, error, onRetry, onClose }: {
  countryName: string;
  companies: CompanyRelationship[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const rows = useMemo(() => countryTwins(companies), [companies]);
  const companyCount = new Set(rows.flatMap(row => row.companies.map(company => company.id))).size;
  const [requestedPage, setRequestedPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const pageIndex = Math.min(requestedPage, pageCount - 1);
  const visibleRows = useMemo(() => rows.slice(pageIndex * PAGE_SIZE, (pageIndex + 1) * PAGE_SIZE), [pageIndex, rows]);
  const [details, setDetails] = useState<Record<string, DetailState>>(() => Object.fromEntries(
    rows.map(row => [row.id, { detail: peekApiRead("getDeal", row.id) }]),
  ));
  const [detailRetry, setDetailRetry] = useState(0);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => {
      dialog.close();
      if (trigger?.isConnected) trigger.focus();
    };
  }, []);

  useEffect(() => {
    if (loading || error || !visibleRows.length) return;
    let cancelled = false;
    Promise.allSettled(visibleRows.map(row => productApi.getDeal(row.id))).then(results => {
      if (cancelled) return;
      const updates = Object.fromEntries(results.map((result, index) => [visibleRows[index].id,
        result.status === "fulfilled" ? { detail: result.value } : { error: true },
      ]));
      setDetails(current => ({ ...current, ...updates }));
    });
    return () => { cancelled = true; };
  }, [detailRetry, error, loading, visibleRows]);

  function changePage(delta: -1 | 1) {
    setRequestedPage(Math.max(0, Math.min(pageCount - 1, pageIndex + delta)));
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }

  function retryDetails() {
    setDetails(current => {
      const next = { ...current };
      for (const row of visibleRows) if (next[row.id]?.error) delete next[row.id];
      return next;
    });
    setDetailRetry(value => value + 1);
  }

  const hasDetailErrors = visibleRows.some(row => details[row.id]?.error);
  const detailsLoading = !loading && !error && visibleRows.some(row => !details[row.id]?.detail && !details[row.id]?.error);

  return <dialog ref={dialogRef} className={styles.dialog} aria-labelledby={titleId} aria-describedby={descriptionId}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className={styles.frame}>
      <header className={styles.header}>
        <div className={styles.headingCopy}>
          <p className={styles.eyebrow}>公司所在市场</p>
          <h2 id={titleId}>{countryName}的商机</h2>
          <p id={descriptionId}>{loading ? "正在读取商机关联…" : error ? "商机关联暂时无法读取。" : `${rows.length} 笔未归档商机 · 关联 ${companyCount} 家公司`}</p>
        </div>
        <button type="button" className={styles.closeButton} aria-label="关闭国家商机列表" onClick={onClose}><Icon name="close" size={20} /></button>
      </header>
      <div ref={bodyRef} className={styles.body} role="region" aria-label={`${countryName}商机列表`} aria-busy={loading || detailsLoading} tabIndex={0}>
        {error ? <div className={styles.error} role="alert"><p>暂时无法读取公司与商机关联。</p><button type="button" className={styles.retryButton} onClick={onRetry}>重试</button></div>
          : loading ? <p className={styles.status} role="status">正在读取商机…</p>
            : !rows.length ? <p className={styles.empty}>此市场暂无关联的未归档商机。</p>
              : <>
                {hasDetailErrors ? <div className={styles.error} role="alert"><p>部分商机状态暂不可用，仍可打开商机查看详情。</p><button type="button" className={styles.retryButton} onClick={retryDetails}>重试状态</button></div> : null}
                <div className={styles.listHeader} aria-hidden="true"><span>商机</span><span>商业阶段</span><span>下一步</span><span /></div>
                {visibleRows.map(row => {
                  const detail = details[row.id]?.detail;
                  const unavailable = details[row.id]?.error;
                  const href = `/twins/${encodeURIComponent(row.id)}?from_company=${encodeURIComponent(row.companies[0].id)}`;
                  return <article className={styles.row} key={row.id}>
                    <div className={styles.identity}>
                      <Link className={styles.twinTitle} href={href} onClick={onClose}>{row.title}</Link>
                      <div className={styles.companies}>{row.companies.map(company => <Link key={company.id} className={styles.companyLink} href={`/companies/${encodeURIComponent(company.id)}`} onClick={onClose}>{company.legal_name}</Link>)}</div>
                    </div>
                    <span className={styles.stage}>{detail ? detail.delivery_completed ? "已交付" : stageLabel(detail.commercial_stage) : unavailable ? "暂不可用" : "读取中…"}</span>
                    <p className={styles.nextStep}>{detail ? getDetailNextStep(detail).text : unavailable ? "打开商机查看详情" : "正在读取下一步…"}</p>
                    <Link className={styles.rowArrow} href={href} onClick={onClose} aria-label={`打开商机：${row.title}`}><Icon name="arrow" size={18} /></Link>
                  </article>;
                })}
              </>}
      </div>
      <footer className={styles.footer}>
        {!loading && !error && pageCount > 1 ? <div className={styles.pagination}><CollectionPagination
          pageIndex={pageIndex} pageCount={pageCount} total={rows.length} itemCount={visibleRows.length} loading={false}
          canPrevious={pageIndex > 0} canNext={pageIndex < pageCount - 1} onPrevious={() => changePage(-1)} onNext={() => changePage(1)} label="国家商机分页"
        /></div> : <span className={styles.footerCount}>{!loading && !error ? `共 ${rows.length} 笔商机` : ""}</span>}
        <button type="button" className={styles.closeAction} onClick={onClose}>关闭</button>
      </footer>
    </div>
  </dialog>;
}
