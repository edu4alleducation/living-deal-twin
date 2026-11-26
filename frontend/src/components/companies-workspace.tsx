"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { PageEntrance } from "@/components/page-entrance";
import { WorkspaceShell } from "@/components/app-shell";
import { EmptyState, ErrorState, Icon, LoadingBlock } from "@/components/ui";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { CompanySummary } from "@/lib/product-api/types";
import { regionLabel, shortRecordId } from "@/lib/display-format";

import styles from "./companies-workspace.module.css";

const PAGE_SIZE = 12;

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

export function CompaniesWorkspace() {
  return (
    <WorkspaceShell
      active="/companies"
      title="公司"
      description="管理潜在或合作中的公司，洞察需求与商机进展。"
    >
      <CompaniesContent />
    </WorkspaceShell>
  );
}

function CompaniesContent() {
  const [query, setQuery] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  const [items, setItems] = useState<CompanySummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(null);
      setMoreError(null);
      productApi
        .listCompanies({ q: query.trim() || undefined, limit: PAGE_SIZE })
        .then((result) => {
          if (cancelled) return;
          setItems(result.items);
          setNextCursor(result.next_cursor);
        })
        .catch((reason: unknown) => {
          if (!cancelled) setError(apiMessage(reason, "公司列表暂时无法读取，请重试。"));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 160);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, reloadToken]);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const result = await productApi.listCompanies({
        q: query.trim() || undefined,
        cursor: nextCursor,
        limit: PAGE_SIZE,
      });
      setItems((current) => [
        ...current,
        ...result.items.filter((item) => !current.some((candidate) => candidate.id === item.id)),
      ]);
      setNextCursor(result.next_cursor);
    } catch (reason) {
      setMoreError(apiMessage(reason, "更多公司暂时无法读取，请重试。"));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <PageEntrance ready={!loading}><div className={styles.page}>
      <section className={`signal-panel ${styles.panel}`} aria-label="公司列表">
        <div className={styles.searchRow}>
          <label className={styles.searchControl}>
            <span className="sr-only">搜索公司</span>
            <span className={styles.searchIcon} aria-hidden="true">
              <Icon name="search" size={17} />
            </span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className={styles.searchInput}
              placeholder="搜索公司名称"
            />
          </label>
        </div>

        <div className={styles.rule} aria-hidden="true" />

        <div className={styles.content}>
          {loading ? (
            <div className={styles.loadingState}>
              <LoadingBlock lines={5} />
            </div>
          ) : error ? (
            <ErrorState message={error} onRetry={() => setReloadToken((value) => value + 1)} />
          ) : items.length === 0 ? (
            <EmptyState
              icon="building"
              title="没有匹配的公司"
              description="试试其他名称，或先在业务服务中保存公司资料。"
            />
          ) : (
            <div className={styles.grid}>
              {items.map((company) => <CompanyCard key={company.id} company={company} />)}
            </div>
          )}
        </div>

        {moreError ? (
          <div className={styles.moreError}>
            <span>{moreError}</span>
            <button type="button" onClick={() => void loadMore()}>
              重试
            </button>
          </div>
        ) : null}

        {nextCursor ? (
          <div className={styles.loadMoreRow}>
            <button
              type="button"
              onClick={() => void loadMore()}
              disabled={loadingMore}
              className={`signal-button ${styles.loadMore}`}
            >
              {loadingMore ? "加载中…" : "加载更多"}
              <Icon name="chevron" size={13} />
            </button>
          </div>
        ) : null}
      </section>
    </div></PageEntrance>
  );
}

function CompanyCard({ company }: { company: CompanySummary }) {
  const description = company.description?.split(/。|\n/)[0]?.trim() || null;
  const rawRegion = company.jurisdiction?.trim();
  const displayRegion = rawRegion && regionLabel(rawRegion) !== rawRegion ? regionLabel(rawRegion) : null;
  return (
    <Link href={`/companies/${company.id}`} className={`signal-card ${styles.card}`}>
      <span className={`signal-icon ${styles.companyIcon}`} aria-hidden="true">
        <Icon name="building" size={34} stroke={1.35} />
      </span>
      <span className={styles.identityDivider} aria-hidden="true" />
      <div className={styles.companyHeading}>
        <h2 title={company.legal_name}>{company.legal_name}</h2>
        {displayRegion ? <span className={styles.countryBadge}>{displayRegion}</span> : null}
      </div>
      <span className={styles.descriptionDivider} aria-hidden="true" />
      {description ? <p className={styles.description} title={company.description ?? undefined}>{description}</p> : <span className={styles.descriptionEmpty} title={`记录 ID：${company.id}`}>记录编号 {shortRecordId(company.id)}</span>}
      <span className={styles.cardArrow} aria-hidden="true">
        <Icon name="chevron" size={18} />
      </span>
    </Link>
  );
}
