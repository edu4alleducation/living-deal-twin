"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { CollectionPagination } from "@/components/collection-pagination";
import { useSession, WorkspaceShell } from "@/components/app-shell";
import { ApiError, apiReadKey, invalidateApiRead, peekApiRead, productApi } from "@/lib/product-api/client";
import type {
  CompanyClaim as Claim,
  CompanyDetail,
  CountedPage,
  DealListItem,
  DocumentSummary,
  Evidence,
} from "@/lib/product-api/types";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import {
  EmptyState,
  ErrorState,
  formatDate,
  Icon,
  LoadingBlock,
  stageLabel,
  StatusPill,
} from "@/components/ui";
import { RegionLabel } from "@/components/region-label";

import { RecordIntakeButton, RecordSources } from "@/components/workspace-record-intake";
import { PartnerDealIntake } from "@/components/partner-deal-intake";
import styles from "./company-profile-workspace.module.css";

const DEAL_PAGE_SIZE = 10;

function relatedDealsReadArgs(companyId: string, status: "active" | "archived", cursor?: string) {
  return { company_id: companyId, status, cursor, limit: DEAL_PAGE_SIZE };
}

type RelatedDealsRequest = {
  pageIndex: number;
  cursor?: string;
  companyId: string;
  status: "active" | "archived";
  reset: boolean;
};

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function claimLabel(claim: Claim) {
  return ({
    legal_identifier: "公司标识",
    company_fact: claim.kind === "company_fact" ? claim.value.label : "公司事实",
    product_spec: "产品规格",
    test_result: "测试结果",
    certification: "认证记录",
    delivery_reference: "交付记录",
  } as Record<Claim["kind"], string>)[claim.kind];
}

function claimSummary(claim: Claim) {
  switch (claim.kind) {
    case "legal_identifier":
      return <>{claim.value.scheme} · {claim.value.identifier}{claim.value.jurisdiction ? <> · <RegionLabel value={claim.value.jurisdiction} /></> : null}</>;
    case "company_fact":
      return claim.value.value;
    case "product_spec":
      return `${claim.value.attribute}：${claim.value.value}${claim.value.unit ? ` ${claim.value.unit}` : ""}`;
    case "test_result":
      return `${claim.value.product_model} · ${claim.value.attribute} ${claim.value.value}${claim.value.unit} · ${claim.value.conditions}`;
    case "certification":
      return `${claim.value.scheme} · ${claim.value.certificate_reference} · ${claim.value.issuer}`;
    case "delivery_reference":
      return `${claim.value.reference_id} · ${claim.value.quantity} ${claim.value.unit}`;
  }
}

function claimStatus(status: Claim["status"]) {
  return ({ proposed: "待复核", accepted: "已记录", rejected: "已拒绝", superseded: "已替代" } as Record<Claim["status"], string>)[status];
}

function claimTone(status: Claim["status"]) {
  if (status === "accepted") return "good" as const;
  if (status === "proposed") return "warn" as const;
  return "muted" as const;
}

function parseLabel(state: DocumentSummary["latest_version"]["parse_state"]) {
  return ({ pending: "等待解析", processing: "解析中", ready: "可引用", needs_review: "待复核", failed: "解析失败" } as Record<typeof state, string>)[state];
}

function parseTone(state: DocumentSummary["latest_version"]["parse_state"]) {
  if (state === "ready") return "good" as const;
  if (state === "needs_review" || state === "processing") return "warn" as const;
  if (state === "failed") return "bad" as const;
  return "muted" as const;
}

function fileSizeLabel(value: number | null | undefined) {
  if (value === null || value === undefined) return null;
  if (value < 1024) return `${value} B`;
  const kilobytes = value / 1024;
  if (kilobytes < 1024) return `${Math.round(kilobytes)} KB`;
  return `${(kilobytes / 1024).toFixed(1)} MB`;
}

function visibleCounterparty(deal: DealListItem) {
  const name = deal.counterparty_name?.trim();
  if (!name) return "交易对手待确认";
  return deal.title.toLocaleLowerCase().includes(name.toLocaleLowerCase()) ? null : name;
}

export function CompanyProfileWorkspace({ companyId }: { companyId: string }) {
  return (
    <WorkspaceShell active="/companies" backHref="/companies" backLabel="全部业务伙伴">
      <CompanyProfileContent companyId={companyId} />
    </WorkspaceShell>
  );
}

export function CompanyProfileContent({ companyId, compact = false }: { companyId: string; compact?: boolean }) {
  const companySubject = useMemo(() => ({ type: "company" as const, id: companyId }), [companyId]);
  const initialCompany = peekApiRead("getCompany", companyId);
  const initialDocuments = peekApiRead("getDocuments", companySubject);
  const initialClaims = peekApiRead("getClaims", companySubject);
  const initialDeals = peekApiRead("listDeals", relatedDealsReadArgs(companyId, "active"));
  const [company, setCompany] = useState<CompanyDetail | null>(() => initialCompany ?? null);
  const [documents, setDocuments] = useState<DocumentSummary[]>(() => initialDocuments?.items ?? []);
  const [claims, setClaims] = useState<Claim[]>(() => initialClaims?.items ?? []);
  const [loading, setLoading] = useState(() => initialCompany === undefined);
  const [recordsLoading, setRecordsLoading] = useState(() => initialDocuments === undefined || initialClaims === undefined);
  const [recordsError, setRecordsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [dealFilter, setDealFilter] = useState<"active" | "archived">("active");
  const [deals, setDeals] = useState<DealListItem[]>(() => initialDeals?.items ?? []);
  const [dealsPageIndex, setDealsPageIndex] = useState(0);
  const [dealsPageCursors, setDealsPageCursors] = useState<Array<string | undefined>>([undefined]);
  const [dealsCursor, setDealsCursor] = useState<string | null>(() => initialDeals?.next_cursor ?? null);
  const [dealsTotal, setDealsTotal] = useState<number | null>(() => initialDeals?.total ?? null);
  const [dealsLoading, setDealsLoading] = useState(() => initialDeals === undefined);
  const [dealsError, setDealsError] = useState<string | null>(null);
  const [dealsNavigationError, setDealsNavigationError] = useState<string | null>(null);
  const dealsRequestIdRef = useRef(0);
  const lastDealsRequestRef = useRef<RelatedDealsRequest | null>(null);
  const [documentBusy, setDocumentBusy] = useState<string | null>(null);
  const [selectedEvidence, setSelectedEvidence] = useState<Evidence | null>(null);
  const [sourceLoadingId, setSourceLoadingId] = useState<string | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const evidenceTriggerRef = useRef<HTMLButtonElement | null>(null);

  const companyReadVersion = useApiReadVersion("getCompany", [companyId]);
  const recordsReadVersion = useApiReadVersion("getDocuments", [companySubject]);
  const claimsReadVersion = useApiReadVersion("getClaims", [companySubject]);
  const dealsReadArgs = relatedDealsReadArgs(companyId, dealFilter, dealsPageCursors[dealsPageIndex]);
  const dealsReadVersion = useApiReadVersion("listDeals", [dealsReadArgs]);
  const dealsReadKey = apiReadKey("listDeals", [dealsReadArgs]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const cached = peekApiRead("getCompany", companyId);
      if (cached) {
        setCompany(cached);
        setLoading(false);
      } else {
        setLoading(true);
      }
      setError(null);
      productApi.getCompany(companyId)
        .then((companyResult) => {
          if (!cancelled) setCompany(companyResult);
        })
        .catch((reason: unknown) => {
          if (!cancelled) setError(apiMessage(reason, "公司资料暂时无法读取，请重试。"));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [companyId, companyReadVersion, reloadToken]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const cachedDocuments = peekApiRead("getDocuments", companySubject);
      const cachedClaims = peekApiRead("getClaims", companySubject);
      if (cachedDocuments) setDocuments(cachedDocuments.items);
      if (cachedClaims) setClaims(cachedClaims.items);
      setRecordsLoading(!(cachedDocuments && cachedClaims));
      setRecordsError(null);
      Promise.all([productApi.getDocuments(companySubject), productApi.getClaims(companySubject)])
        .then(([documentResult, claimResult]) => {
          if (cancelled) return;
          setDocuments(documentResult.items);
          setClaims(claimResult.items);
        })
        .catch((reason: unknown) => {
          if (!cancelled) setRecordsError(apiMessage(reason, "公司资料详情暂时无法读取，请重试。"));
        })
        .finally(() => {
          if (!cancelled) setRecordsLoading(false);
        });
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [companyId, claimsReadVersion, companySubject, recordsReadVersion, reloadToken]);

  const currentDealsRequest = useMemo<RelatedDealsRequest>(() => ({
    pageIndex: dealsPageIndex,
    cursor: dealsPageCursors[dealsPageIndex],
    companyId,
    status: dealFilter,
    reset: false,
  }), [companyId, dealFilter, dealsPageCursors, dealsPageIndex]);

  const loadDealsPage = useCallback(async (request: RelatedDealsRequest) => {
    const requestId = dealsRequestIdRef.current + 1;
    dealsRequestIdRef.current = requestId;
    lastDealsRequestRef.current = request;
    setDealsError(null);
    setDealsNavigationError(null);
    const readArgs = relatedDealsReadArgs(request.companyId, request.status, request.cursor);
    const cached = peekApiRead("listDeals", readArgs);
    if (cached) {
      setDeals(cached.items);
      setDealsCursor(cached.next_cursor);
      setDealsTotal(cached.total);
      setDealsPageIndex(request.pageIndex);
      setDealsPageCursors((current) => {
        const next = request.reset ? [undefined] : [...current];
        next[request.pageIndex] = request.cursor;
        next[request.pageIndex + 1] = cached.next_cursor ?? undefined;
        return next;
      });
      setDealsLoading(false);
    } else {
      setDealsLoading(true);
    }
    if (request.reset) {
      if (!cached) {
        setDeals([]);
        setDealsPageIndex(0);
        setDealsPageCursors([undefined]);
        setDealsCursor(null);
        setDealsTotal(null);
      }
    }
    try {
      const result: CountedPage<DealListItem> = await productApi.listDeals({
        company_id: request.companyId,
        status: request.status,
        cursor: request.cursor,
        limit: DEAL_PAGE_SIZE,
      });
      if (requestId !== dealsRequestIdRef.current) return;
      setDeals(result.items);
      setDealsCursor(result.next_cursor);
      setDealsTotal(result.total);
      setDealsPageIndex(request.pageIndex);
      setDealsPageCursors((current) => {
        const next = request.reset ? [undefined] : [...current];
        next[request.pageIndex] = request.cursor;
        next[request.pageIndex + 1] = result.next_cursor ?? undefined;
        return next;
      });
      setDealsLoading(false);
    } catch (reason: unknown) {
      if (requestId !== dealsRequestIdRef.current) return;
      setDealsLoading(false);
      const message = apiMessage(reason, "相关 Twin 暂时无法读取，请重试。");
      if (request.reset) setDealsError(message);
      else setDealsNavigationError(message);
    }
  }, []);

  useEffect(() => {
    const effectId = dealsRequestIdRef.current + 1;
    dealsRequestIdRef.current = effectId;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled || effectId !== dealsRequestIdRef.current) return;
      void loadDealsPage({
        pageIndex: 0,
        cursor: undefined,
        companyId,
        status: dealFilter,
        reset: true,
      });
    }, 0);
    return () => {
      cancelled = true;
      dealsRequestIdRef.current += 1;
      window.clearTimeout(timer);
    };
  }, [companyId, dealFilter, loadDealsPage, reloadToken]);

  const didMountDealsVersionRef = useRef(false);
  const previousDealsReadRef = useRef({ key: dealsReadKey, version: dealsReadVersion });
  useEffect(() => {
    const previous = previousDealsReadRef.current;
    previousDealsReadRef.current = { key: dealsReadKey, version: dealsReadVersion };
    if (!didMountDealsVersionRef.current) {
      didMountDealsVersionRef.current = true;
      return;
    }
    if (previous.key !== dealsReadKey || previous.version === dealsReadVersion) return;
    void loadDealsPage(currentDealsRequest);
  }, [currentDealsRequest, dealsReadKey, dealsReadVersion, loadDealsPage]);

  function resetDealsPagination() {
    dealsRequestIdRef.current += 1;
    lastDealsRequestRef.current = null;
    setDeals([]);
    setDealsPageIndex(0);
    setDealsPageCursors([undefined]);
    setDealsCursor(null);
    setDealsTotal(null);
    setDealsLoading(true);
    setDealsError(null);
    setDealsNavigationError(null);
  }

  function retryDealsRequest() {
    const request = lastDealsRequestRef.current;
    if (request) {
      invalidateApiRead("listDeals", relatedDealsReadArgs(request.companyId, request.status, request.cursor));
      void loadDealsPage(request);
    }
  }

  function reload() {
    invalidateApiRead("getCompany", companyId);
    invalidateApiRead("getDocuments", companySubject);
    invalidateApiRead("getClaims", companySubject);
    invalidateApiRead("listDeals", relatedDealsReadArgs(companyId, dealFilter));
    resetDealsPagination();
    setReloadToken((value) => value + 1);
  }

  function navigateDeals(delta: -1 | 1) {
    if (dealsLoading) return;
    const pageCount = dealsTotal === null ? 1 : Math.max(1, Math.ceil(dealsTotal / DEAL_PAGE_SIZE));
    const targetPage = dealsPageIndex + delta;
    if (targetPage < 0 || targetPage >= pageCount) return;
    const cursor = dealsPageCursors[targetPage] ?? (delta === 1 ? dealsCursor ?? undefined : undefined);
    if (targetPage > 0 && !cursor) return;
    void loadDealsPage({
      pageIndex: targetPage,
      cursor,
      companyId,
      status: dealFilter,
      reset: false,
    });
  }

  const dealsPageCount = dealsTotal === null ? 1 : Math.max(1, Math.ceil(dealsTotal / DEAL_PAGE_SIZE));
  const dealsCanPrevious = dealsPageIndex > 0;
  const dealsCanNext = dealsPageIndex < dealsPageCount - 1 && Boolean(dealsCursor);

  async function openDocument(document: DocumentSummary) {
    setDocumentBusy(document.latest_version.id);
    setError(null);
    try {
      const file = await productApi.getFile(document.latest_version.id);
      window.open(file.url, "_blank", "noopener,noreferrer");
    } catch (reason) {
      setError(apiMessage(reason, "原文件链接暂时无法生成。"));
    } finally {
      setDocumentBusy(null);
    }
  }

  async function openSource(evidenceId: string, trigger: HTMLButtonElement) {
    setSourceError(null);
    evidenceTriggerRef.current = trigger;
    const cached = peekApiRead("getSharedEvidence", companySubject, evidenceId);
    if (cached) {
      setSelectedEvidence(cached);
      return;
    }
    setSourceLoadingId(evidenceId);
    try {
      const evidence = await productApi.getSharedEvidence(
        companySubject,
        evidenceId,
      );
      setSelectedEvidence(evidence);
    } catch (reason) {
      setSourceError(apiMessage(reason, "来源暂时无法读取，请重试。"));
    } finally {
      setSourceLoadingId(null);
    }
  }

  if (loading && !company) {
    return (
      <div className={`signal-panel ${styles.loadingPanel}`}>
        <LoadingBlock lines={8} />
      </div>
    );
  }
  if (error && !company) {
    return <ErrorState message={error} onRetry={reload} />;
  }
  if (!company) {
    return (
      <EmptyState
        icon="building"
        title="找不到这家公司"
        description="公司资料可能已被移除，或当前工作区无权访问。"
      />
    );
  }

  return (
    <CompanyProfileLayout
      compact={compact}
      company={company}
      sourceRevision={reloadToken}
      documents={documents}
      claims={claims}
      recordsLoading={recordsLoading}
      recordsError={recordsError}
      dealFilter={dealFilter}
      setDealFilter={(value) => {
        if (value !== dealFilter) resetDealsPagination();
        setDealFilter(value);
      }}
      deals={deals}
      dealsPageIndex={dealsPageIndex}
      dealsPageCount={dealsPageCount}
      dealsTotal={dealsTotal}
      dealsLoading={dealsLoading}
      dealsError={dealsError}
      dealsNavigationError={dealsNavigationError}
      dealsCanPrevious={dealsCanPrevious}
      dealsCanNext={dealsCanNext}
      navigateDeals={navigateDeals}
      retryDealsRequest={retryDealsRequest}
      documentBusy={documentBusy}
      openDocument={openDocument}
      sourceLoadingId={sourceLoadingId}
      openSource={openSource}
      sourceError={sourceError}
      clearSourceError={() => setSourceError(null)}
      selectedEvidence={selectedEvidence}
      closeEvidence={() => {
        setSelectedEvidence(null);
        evidenceTriggerRef.current?.focus({ preventScroll: true });
      }}
      error={error}
      reload={() => {
        reload();
      }}
    />
  );
}

type CompanyProfileLayoutProps = {
  compact: boolean;
  company: CompanyDetail;
  sourceRevision: number;
  documents: DocumentSummary[];
  claims: Claim[];
  recordsLoading: boolean;
  recordsError: string | null;
  dealFilter: "active" | "archived";
  setDealFilter: (value: "active" | "archived") => void;
  deals: DealListItem[];
  dealsPageIndex: number;
  dealsPageCount: number;
  dealsTotal: number | null;
  dealsLoading: boolean;
  dealsError: string | null;
  dealsNavigationError: string | null;
  dealsCanPrevious: boolean;
  dealsCanNext: boolean;
  navigateDeals: (delta: -1 | 1) => void;
  retryDealsRequest: () => void;
  documentBusy: string | null;
  openDocument: (document: DocumentSummary) => Promise<void>;
  sourceLoadingId: string | null;
  openSource: (evidenceId: string, trigger: HTMLButtonElement) => Promise<void>;
  sourceError: string | null;
  clearSourceError: () => void;
  selectedEvidence: Evidence | null;
  closeEvidence: () => void;
  error: string | null;
  reload: () => void;
};

function CompanyProfileLayout({
  compact,
  company,
  sourceRevision,
  documents,
  claims,
  recordsLoading,
  recordsError,
  dealFilter,
  setDealFilter,
  deals,
  dealsPageIndex,
  dealsPageCount,
  dealsTotal,
  dealsLoading,
  dealsError,
  dealsNavigationError,
  dealsCanPrevious,
  dealsCanNext,
  navigateDeals,
  retryDealsRequest,
  documentBusy,
  openDocument,
  sourceLoadingId,
  openSource,
  sourceError,
  clearSourceError,
  selectedEvidence,
  closeEvidence,
  error,
  reload,
}: CompanyProfileLayoutProps) {
  const visibleClaims = claims.filter(
    (claim) =>
      claim.kind !== "legal_identifier" ||
      !company.identifiers.some(
        (identifier) =>
          identifier.scheme === claim.value.scheme && identifier.value === claim.value.identifier,
      ),
  );
  const description = company.description?.trim() ?? "";
  const contextStart = description.indexOf("当前正在");
  const companyDescription = contextStart > 0 ? description.slice(0, contextStart).trim() : description;
  const { session, source } = useSession();
  const canEdit = source === "backend" && (session?.role === "owner" || session?.role === "editor");
  const companyContext = contextStart > 0 ? description.slice(contextStart).trim() : null;
  const hasHeroFacts = Boolean(companyContext || company.jurisdiction || company.identifiers.length);

  return (
    <div className={compact ? `${styles.page} ${styles.compact}` : styles.page}>
      <section className={styles.heroPanel} aria-labelledby="company-profile-heading">
        <div className={styles.heroMain}>
          <div className={styles.heroCopy}>
            <div className={styles.heroIdentity}>
              <div className={styles.heroText}>
                <h1 id="company-profile-heading">{company.legal_name}</h1>
                {companyDescription ? <p>{companyDescription}</p> : null}
              </div>
            </div>
          </div>
          {canEdit ? <div className={styles.recordActions}>
            <RecordIntakeButton kind="company" recordId={company.id} label="编辑" onSaved={reload} />
            {!compact && session?.workspace.primary_company_id !== company.id ? <PartnerDealIntake company={company} /> : null}
          </div> : null}
        </div>

        {hasHeroFacts ? <div className={styles.heroFacts}>
          <span className={styles.heroIcon} aria-hidden="true">
            <Icon name="building" size={53} stroke={1.2} />
          </span>
          <div className={styles.heroContext}>
            {companyContext ? <p className={styles.contextDescription}>{companyContext}</p> : null}
            {company.jurisdiction ? <p className={styles.registrationLine}>注册地：<strong><RegionLabel value={company.jurisdiction} /></strong></p> : null}
            {company.identifiers.length ? (
              <div className={styles.identifierList}>
                {company.identifiers.map((identifier) => (
                  <div
                    key={`${identifier.scheme}:${identifier.value}`}
                    className={styles.identifierRow}
                  >
                    <div className={styles.identifierCopy}>
                      <p><span className={styles.identifierLabel}>公司标识：</span>{identifier.scheme} / <strong>{identifier.value}{identifier.jurisdiction ? <> · <RegionLabel value={identifier.jurisdiction} /></> : null}</strong></p>
                    </div>
                    <SourceButton
                      evidenceId={identifier.evidence_id}
                      loadingId={sourceLoadingId}
                      onOpen={openSource}
                    />
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div> : null}
      </section>

      {source === "backend" ? <RecordSources key={`${company.id}-${company.knowledge_revision}-${sourceRevision}`}
        kind="company" recordId={company.id} /> : null}
      <section className={styles.relatedPanel} aria-labelledby="related-twins-heading">
        <div className={styles.sectionHeading}>
          <div className={styles.sectionTitleGroup}>
            <span className={styles.sectionIcon} aria-hidden="true">
              <Icon name="network" size={22} stroke={1.35} />
            </span>
            <div>
              <h2 id="related-twins-heading">相关商机</h2>
            </div>
            {compact && dealsTotal !== null ? <span className={styles.relatedCount}>{dealsTotal} 条商机</span> : null}
          </div>

          <div className={styles.toggle} role="group" aria-label="商机状态">
            <button
              type="button"
              aria-pressed={dealFilter === "active"}
              onClick={() => setDealFilter("active")}
            >
              未归档
            </button>
            <button
              type="button"
              aria-pressed={dealFilter === "archived"}
              onClick={() => setDealFilter("archived")}
            >
              已归档
            </button>
          </div>
        </div>

        <div className={styles.dealsContent}>
          {dealsLoading ? (
            <LoadingBlock lines={3} />
          ) : dealsError && !deals.length ? (
            <ErrorState message={dealsError} onRetry={retryDealsRequest} />
          ) : deals.length ? (
            <div className={styles.dealList}>
              {deals.map((deal) => (
                <DealRow key={deal.id} deal={deal} companyId={company.id} companyName={company.legal_name} compact={compact} />
              ))}
            </div>
          ) : (
            <p className={styles.emptyDeals}>{dealFilter === "active" ? "暂无未归档商机" : "暂无已归档商机"}</p>
          )}
        </div>
        {(dealsPageCount > 1 || (dealsLoading && dealsTotal === null && !dealsError)) ? <CollectionPagination
          pageIndex={dealsPageIndex}
          pageCount={dealsPageCount}
          total={dealsTotal}
          itemCount={deals.length}
          loading={dealsLoading}
          canPrevious={dealsCanPrevious}
          canNext={dealsCanNext}
          error={dealsNavigationError}
          onRetry={retryDealsRequest}
          onPrevious={() => navigateDeals(-1)}
          onNext={() => navigateDeals(1)}
          label="相关商机分页"
        /> : null}
        {!compact && !dealsLoading && dealsTotal !== null && dealsTotal > 0 && dealsPageCount === 1 ? <p className={styles.dealCount}>{dealsTotal} 条商机</p> : null}
      </section>

      {recordsLoading ? (
        <section className={styles.recordsGrid} aria-label="公司资料详情">
          <article className={styles.recordPanel}>
            <LoadingBlock lines={5} />
          </article>
        </section>
      ) : recordsError ? (
        <section className={styles.recordsGrid} aria-label="公司资料详情">
          <article className={styles.recordPanel}>
            <ErrorState message={recordsError} onRetry={reload} />
          </article>
        </section>
      ) : documents.length || visibleClaims.length ? (
        <section className={styles.recordsGrid} aria-label="公司资料详情">
          {documents.length ? (
            <article className={styles.recordPanel}>
              <div className={styles.recordHeading}>
                <div>
                  <p className={styles.sectionEyebrow}>原始资料</p>
                  <h2>公司文档</h2>
                  <p>保留原始文件与解析状态。</p>
                </div>
              </div>
              <div className={styles.recordList}>
                {documents.map((document) => (
                  <DocumentRow
                    key={document.id}
                    document={document}
                    busy={documentBusy === document.latest_version.id}
                    onOpen={() => void openDocument(document)}
                  />
                ))}
              </div>
            </article>
          ) : null}

          {visibleClaims.length ? (
            <article className={styles.recordPanel}>
              <div className={styles.recordHeading}>
                <div>
                  <p className={styles.sectionEyebrow}>结构化资料</p>
                  <h2>公司事实</h2>
                  <p>每条事实都可以回看对应来源。</p>
                </div>
              </div>
              <div className={styles.recordList}>
                {visibleClaims.map((claim) => (
                  <ClaimRow
                    key={claim.id}
                    claim={claim}
                    loadingId={sourceLoadingId}
                    onOpen={openSource}
                  />
                ))}
              </div>
            </article>
          ) : null}
        </section>
      ) : null}

      {error ? (
        <div className={styles.notice}>
          <span>
            <Icon name="warning" size={15} />
            {error}
          </span>
          <button type="button" onClick={reload}>
            刷新
          </button>
        </div>
      ) : null}

      {sourceError ? (
        <div className={styles.notice}>
          <span>{sourceError}</span>
          <button type="button" onClick={clearSourceError}>
            关闭
          </button>
        </div>
      ) : null}

      {selectedEvidence ? <EvidenceDialog evidence={selectedEvidence} onClose={closeEvidence} nested={compact} /> : null}
    </div>
  );
}

function compactCounterparty(deal: DealListItem) {
  const name = deal.counterparty_name?.trim();
  if (!name || deal.title.toLocaleLowerCase().includes(name.toLocaleLowerCase())) return null;
  return name;
}

function compactDealContent(deal: DealListItem, companyName: string) {
  const title = deal.title.trim();
  const company = companyName.trim();
  const companySuffix = company ? ` · ${company}` : "";
  const suffixTitle = companySuffix && title.endsWith(companySuffix)
    ? title.slice(0, -companySuffix.length).trim()
    : null;
  const titleWithoutCompany = suffixTitle || title;
  const model = deal.home_context?.model?.trim();
  const primary = model || titleWithoutCompany;
  const secondary = [
    model && titleWithoutCompany && model.toLocaleLowerCase() !== titleWithoutCompany.toLocaleLowerCase()
      ? titleWithoutCompany
      : null,
    suffixTitle ? company : compactCounterparty(deal),
  ].filter((value): value is string => Boolean(value)).join(" · ");
  return { primary, secondary };
}

function DealRow({ deal, companyId, companyName, compact = false }: { deal: DealListItem; companyId: string; companyName: string; compact?: boolean }) {
  const counterparty = visibleCounterparty(deal);
  const compactContent = compact ? compactDealContent(deal, companyName) : null;
  const secondary = compactContent
    ? compactContent.secondary
    : `${counterparty ? `${counterparty} · ` : ""}${deal.delivery_completed ? "已交付" : stageLabel(deal.commercial_stage)}`;
  return (
    <Link href={`/twins/${deal.id}?from_company=${encodeURIComponent(companyId)}`} className={styles.dealRow}>
      <span className={styles.dealIcon} aria-hidden="true">
        <Icon name="layers" size={22} stroke={1.35} />
      </span>
      <div className={styles.dealCopy}>
        <h3 title={deal.title}>{compactContent?.primary ?? deal.title}</h3>
        {secondary ? <p>{secondary}</p> : null}
      </div>
      <div className={styles.dealMeta}>
        <span>{compact ? (deal.delivery_completed ? "已交付" : stageLabel(deal.commercial_stage)) : formatDate(deal.updated_at)}</span>
        <Icon name="arrow" size={18} />
      </div>
    </Link>
  );
}

function DocumentRow({
  document,
  busy,
  onOpen,
}: {
  document: DocumentSummary;
  busy: boolean;
  onOpen: () => void;
}) {
  const version = document.latest_version;
  const sizeLabel = fileSizeLabel(version.size_bytes);
  return (
    <article className={styles.documentRow}>
      <span className={styles.recordIcon} aria-hidden="true">
        <Icon name="file" size={17} />
      </span>
      <div className={styles.recordCopy}>
        <div className={styles.recordTitleLine}>
          <h3>{document.title}</h3>
          <StatusPill tone={parseTone(version.parse_state)}>{parseLabel(version.parse_state)}</StatusPill>
        </div>
        <p>
          {version.file_name} · v{version.version_no}{sizeLabel ? ` · ${sizeLabel}` : ""}
        </p>
        <button type="button" onClick={onOpen} disabled={busy} className={styles.documentLink}>
          <Icon name="external" size={12} />
          {busy ? "打开中…" : "打开原文件"}
        </button>
      </div>
    </article>
  );
}

function ClaimRow({
  claim,
  loadingId,
  onOpen,
}: {
  claim: Claim;
  loadingId: string | null;
  onOpen: (evidenceId: string, trigger: HTMLButtonElement) => void;
}) {
  return (
    <article className={styles.claimRow}>
      <div className={styles.claimHeader}>
        <div className={styles.claimTitleLine}>
          <StatusPill tone={claimTone(claim.status)}>{claimStatus(claim.status)}</StatusPill>
          <span>{claimLabel(claim)}</span>
        </div>
        <p>{claimSummary(claim)}</p>
      </div>
      {claim.evidence_ids.length ? (
        <div className={styles.claimSources}>
          {claim.evidence_ids.map((evidenceId) => (
            <SourceButton key={evidenceId} evidenceId={evidenceId} loadingId={loadingId} onOpen={onOpen} />
          ))}
        </div>
      ) : (
        <p className={styles.noSource}>暂未关联来源</p>
      )}
    </article>
  );
}

function SourceButton({
  evidenceId,
  loadingId,
  onOpen,
}: {
  evidenceId: string;
  loadingId: string | null;
  onOpen: (evidenceId: string, trigger: HTMLButtonElement) => void;
}) {
  return (
    <button
      type="button"
      onClick={event => onOpen(evidenceId, event.currentTarget)}
      disabled={loadingId === evidenceId}
      className={`signal-button ${styles.sourceButton}`}
    >
      {loadingId === evidenceId ? "读取中…" : "查看来源"}
      <Icon name="quote" size={12} />
    </button>
  );
}

function EvidenceDialog({ evidence, onClose, nested }: { evidence: Evidence; onClose: () => void; nested: boolean }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    if (nested) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [nested, onClose]);

  const content = <>
    <div className={styles.dialogHeader}>
      <div>
        <h2>来源 / 原文与解释</h2>
      </div>
      <button type="button" aria-label="关闭证据" onClick={() => {
        if (nested) dialogRef.current?.close();
        else onClose();
      }} className={styles.closeButton}>
        <Icon name="close" size={16} />
      </button>
    </div>

    <div className={styles.dialogBody}>
      <div className={styles.dialogSource}>
        <Icon name="file" size={18} />
        <span>{evidence.locator ?? evidence.provenance.source_system}</span>
      </div>
      <div>
        <p className={styles.dialogLabel}>原文</p>
        <blockquote className={styles.dialogQuote}>{evidence.quote ?? "未提供原文。"}</blockquote>
      </div>
      {evidence.translation_zh ? (
        <div>
          <p className={styles.dialogLabel}>中文翻译</p>
          <p className={styles.translation}>{evidence.translation_zh}</p>
        </div>
      ) : null}
      {evidence.summary ? (
        <div>
          <p className={styles.dialogLabel}>说明</p>
          <p className={styles.dialogSummary}>{evidence.summary}</p>
        </div>
      ) : null}
      {evidence.source_url ? (
        <a href={evidence.source_url} target="_blank" rel="noreferrer" className={styles.externalLink}>
          <Icon name="external" size={13} />
          打开来源链接
        </a>
      ) : null}
    </div>
  </>;

  if (nested) return <dialog ref={dialogRef} aria-label="原文与解释" className={`${styles.dialog} ${styles.nestedEvidence}`} onClose={onClose}>
    {content}
  </dialog>;

  return (
    <div className={`motion-overlay ${styles.dialogBackdrop}`} onMouseDown={onClose}>
      <section role="dialog" aria-modal="true" aria-label="原文与解释" className={`motion-dialog ${styles.dialog}`}
        onMouseDown={event => event.stopPropagation()}>
        {content}
      </section>
    </div>
  );
}
