"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { WorkspaceShell } from "@/components/app-shell";
import { ApiError, productApi } from "@/lib/product-api/client";
import type {
  Claim,
  CompanyDetail,
  DealListItem,
  DocumentSummary,
  Evidence,
  Subject,
} from "@/lib/product-api/types";
import {
  EmptyState,
  ErrorState,
  formatDate,
  Icon,
  LoadingBlock,
  stageLabel,
  StatusPill,
} from "@/components/ui";
import { regionLabel, shortRecordId } from "@/lib/display-format";

import styles from "./company-profile-workspace.module.css";

const DEAL_PAGE_SIZE = 10;

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function claimLabel(claim: Claim) {
  return ({
    legal_identifier: "公司标识",
    product_spec: "产品规格",
    test_result: "测试结果",
    certification: "认证记录",
    delivery_reference: "交付记录",
  } as Record<Claim["kind"], string>)[claim.kind];
}

function claimSummary(claim: Claim) {
  switch (claim.kind) {
    case "legal_identifier":
      return `${claim.value.scheme} · ${claim.value.identifier}${claim.value.jurisdiction ? ` · ${claim.value.jurisdiction}` : ""}`;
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
    <WorkspaceShell active="/companies" backHref="/companies" backLabel="全部公司">
      <CompanyProfileContent companyId={companyId} />
    </WorkspaceShell>
  );
}

function CompanyProfileContent({ companyId }: { companyId: string }) {
  const [company, setCompany] = useState<CompanyDetail | null>(null);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [loading, setLoading] = useState(true);
  const [recordsLoading, setRecordsLoading] = useState(true);
  const [recordsError, setRecordsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [dealFilter, setDealFilter] = useState<"active" | "archived">("active");
  const [deals, setDeals] = useState<DealListItem[]>([]);
  const [dealsCursor, setDealsCursor] = useState<string | null>(null);
  const [dealsLoading, setDealsLoading] = useState(true);
  const [dealsError, setDealsError] = useState<string | null>(null);
  const [dealsMoreLoading, setDealsMoreLoading] = useState(false);
  const [documentBusy, setDocumentBusy] = useState<string | null>(null);
  const [selectedEvidence, setSelectedEvidence] = useState<Evidence | null>(null);
  const [sourceLoadingId, setSourceLoadingId] = useState<string | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setLoading(true);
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
  }, [companyId, reloadToken]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setRecordsLoading(true);
      setRecordsError(null);
      const subject: Subject = { type: "company", id: companyId };
      Promise.all([productApi.getDocuments(subject), productApi.getClaims(subject)])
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
  }, [companyId, reloadToken]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setDeals([]);
      setDealsCursor(null);
      setDealsLoading(true);
      setDealsError(null);
      productApi
        .listDeals({ company_id: companyId, status: dealFilter, limit: DEAL_PAGE_SIZE })
        .then((result) => {
          if (cancelled) return;
          setDeals(result.items);
          setDealsCursor(result.next_cursor);
        })
        .catch((reason: unknown) => {
          if (!cancelled) setDealsError(apiMessage(reason, "相关 Twin 暂时无法读取，请重试。"));
        })
        .finally(() => {
          if (!cancelled) setDealsLoading(false);
        });
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [companyId, dealFilter, reloadToken]);

  async function loadMoreDeals() {
    if (!dealsCursor || dealsMoreLoading) return;
    setDealsMoreLoading(true);
    setDealsError(null);
    try {
      const result = await productApi.listDeals({
        company_id: companyId,
        status: dealFilter,
        cursor: dealsCursor,
        limit: DEAL_PAGE_SIZE,
      });
      setDeals((current) => [
        ...current,
        ...result.items.filter((item) => !current.some((candidate) => candidate.id === item.id)),
      ]);
      setDealsCursor(result.next_cursor);
    } catch (reason) {
      setDealsError(apiMessage(reason, "更多 Twin 暂时无法读取，请重试。"));
    } finally {
      setDealsMoreLoading(false);
    }
  }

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

  async function openSource(evidenceId: string) {
    setSourceLoadingId(evidenceId);
    setSourceError(null);
    try {
      const evidence = await productApi.getSharedEvidence(
        { type: "company", id: companyId },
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
    return <ErrorState message={error} onRetry={() => setReloadToken((value) => value + 1)} />;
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
      company={company}
      documents={documents}
      claims={claims}
      recordsLoading={recordsLoading}
      recordsError={recordsError}
      dealFilter={dealFilter}
      setDealFilter={setDealFilter}
      deals={deals}
      dealsCursor={dealsCursor}
      dealsLoading={dealsLoading}
      dealsError={dealsError}
      dealsMoreLoading={dealsMoreLoading}
      loadMoreDeals={loadMoreDeals}
      documentBusy={documentBusy}
      openDocument={openDocument}
      sourceLoadingId={sourceLoadingId}
      openSource={openSource}
      sourceError={sourceError}
      clearSourceError={() => setSourceError(null)}
      selectedEvidence={selectedEvidence}
      closeEvidence={() => setSelectedEvidence(null)}
      error={error}
      reload={() => setReloadToken((value) => value + 1)}
    />
  );
}

type CompanyProfileLayoutProps = {
  company: CompanyDetail;
  documents: DocumentSummary[];
  claims: Claim[];
  recordsLoading: boolean;
  recordsError: string | null;
  dealFilter: "active" | "archived";
  setDealFilter: (value: "active" | "archived") => void;
  deals: DealListItem[];
  dealsCursor: string | null;
  dealsLoading: boolean;
  dealsError: string | null;
  dealsMoreLoading: boolean;
  loadMoreDeals: () => Promise<void>;
  documentBusy: string | null;
  openDocument: (document: DocumentSummary) => Promise<void>;
  sourceLoadingId: string | null;
  openSource: (evidenceId: string) => Promise<void>;
  sourceError: string | null;
  clearSourceError: () => void;
  selectedEvidence: Evidence | null;
  closeEvidence: () => void;
  error: string | null;
  reload: () => void;
};

function CompanyProfileLayout({
  company,
  documents,
  claims,
  recordsLoading,
  recordsError,
  dealFilter,
  setDealFilter,
  deals,
  dealsCursor,
  dealsLoading,
  dealsError,
  dealsMoreLoading,
  loadMoreDeals,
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
  const companyContext = contextStart > 0 ? description.slice(contextStart).trim() : null;
  const hasHeroFacts = Boolean(companyContext || company.jurisdiction || company.identifiers.length);

  return (
    <div className={styles.page}>
      <section className={styles.heroPanel} aria-labelledby="company-profile-heading">
        <div className={styles.heroLabelRow}>
          <span className="signal-section-heading">公司资料</span>
        </div>

        <div className={styles.heroMain}>
          <div className={styles.heroCopy}>
            <div className={styles.heroIdentity}>
              <div className={styles.heroText}>
                <h1 id="company-profile-heading">{company.legal_name}</h1>
                {companyDescription ? <p>{companyDescription}</p> : <p className={styles.missingField}>公司简介未提供</p>}
                <span className={styles.recordId} title={`记录 ID：${company.id}`}>记录 ID {shortRecordId(company.id)}</span>
              </div>
            </div>
          </div>
        </div>

        {hasHeroFacts ? <div className={styles.heroFacts}>
          <span className={styles.heroIcon} aria-hidden="true">
            <Icon name="building" size={53} stroke={1.2} />
          </span>
          <div className={styles.heroContext}>
            {companyContext ? <p className={styles.contextDescription}>{companyContext}</p> : null}
            {company.jurisdiction ? <p className={styles.registrationLine}>注册地：<strong>{regionLabel(company.jurisdiction)}</strong></p> : null}
            {company.identifiers.length ? (
              <div className={styles.identifierList}>
                {company.identifiers.map((identifier) => (
                  <div
                    key={`${identifier.scheme}:${identifier.value}`}
                    className={styles.identifierRow}
                  >
                    <div className={styles.identifierCopy}>
                      <p><span className={styles.identifierLabel}>公司标识：</span>{identifier.scheme} / <strong>{identifier.value}{identifier.jurisdiction ? ` · ${regionLabel(identifier.jurisdiction)}` : ""}</strong></p>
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
        </div> : <p className={styles.compactEmpty}>暂无更多公司资料</p>}
      </section>

      <section className={styles.relatedPanel} aria-labelledby="related-twins-heading">
        <div className={styles.sectionHeading}>
          <div className={styles.sectionTitleGroup}>
            <span className={styles.sectionIcon} aria-hidden="true">
              <Icon name="network" size={22} stroke={1.35} />
            </span>
            <div>
              <h2 id="related-twins-heading">相关商机</h2>
            </div>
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
            <ErrorState message={dealsError} onRetry={reload} />
          ) : deals.length ? (
            <div className={styles.dealList}>
              {deals.map((deal) => (
                <DealRow key={deal.id} deal={deal} companyId={company.id} />
              ))}
            </div>
          ) : (
            <EmptyState
              icon="grid"
              title={dealFilter === "active" ? "没有未归档的 Twin" : "没有已归档的 Twin"}
              description="这个公司资料下暂时没有匹配的商机分身。"
            />
          )}
        </div>

        {dealsError && deals.length ? <p className={styles.inlineError}>{dealsError}</p> : null}

        {dealsCursor ? (
          <div className={styles.loadMoreRow}>
            <button
              type="button"
              onClick={() => void loadMoreDeals()}
              disabled={dealsMoreLoading}
              className={`signal-button ${styles.loadMore}`}
            >
              {dealsMoreLoading ? "加载中…" : "加载更多"}
              <Icon name="chevron" size={13} />
            </button>
          </div>
        ) : null}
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

      {selectedEvidence ? <EvidenceDialog evidence={selectedEvidence} onClose={closeEvidence} /> : null}
    </div>
  );
}

function DealRow({ deal, companyId }: { deal: DealListItem; companyId: string }) {
  const counterparty = visibleCounterparty(deal);
  return (
    <Link href={`/twins/${deal.id}?from_company=${encodeURIComponent(companyId)}`} className={styles.dealRow}>
      <span className={styles.dealIcon} aria-hidden="true">
        <Icon name="layers" size={22} stroke={1.35} />
      </span>
      <div className={styles.dealCopy}>
        <h3 title={deal.title}>{deal.title}</h3>
        <p>
          {counterparty ? `${counterparty} · ` : ""}{stageLabel(deal.commercial_stage)}
        </p>
      </div>
      <div className={styles.dealMeta}>
        <span className={styles.recordId} title={`记录 ID：${deal.id}`}>ID {shortRecordId(deal.id)}</span>
        <span>{formatDate(deal.updated_at)}</span>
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
  onOpen: (evidenceId: string) => void;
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
  onOpen: (evidenceId: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(evidenceId)}
      disabled={loadingId === evidenceId}
      className={`signal-button ${styles.sourceButton}`}
    >
      {loadingId === evidenceId ? "读取中…" : "查看来源"}
      <Icon name="quote" size={12} />
    </button>
  );
}

function EvidenceDialog({ evidence, onClose }: { evidence: Evidence; onClose: () => void }) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className={`motion-overlay ${styles.dialogBackdrop}`} onMouseDown={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-label="原文与解释"
        className={`motion-dialog ${styles.dialog}`}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className={styles.dialogHeader}>
          <div>
            <h2>来源 / 原文与解释</h2>
          </div>
          <button type="button" aria-label="关闭证据" onClick={onClose} className={styles.closeButton}>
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
      </section>
    </div>
  );
}
