"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";

import { useSession, WorkspaceShell } from "@/components/app-shell";
import { WorkspaceOnboarding } from "@/components/workspace-onboarding";
import { PageEntrance } from "@/components/page-entrance";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { Claim, ClaimValue, CompanyDetail, DocumentSummary, Evidence, Job, Knowledge, ProductSummary, VersionedSubject } from "@/lib/product-api/types";
import { Button, EmptyState, ErrorState, fieldClass, formatDate, Icon, LoadingBlock, StatusPill } from "@/components/ui";

import styles from "./knowledge-workspace.module.css";

const MAX_UPLOAD_BYTES = 6_000_000;

function apiMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function claimLabel(claim: Claim) {
  return ({
    legal_identifier: "法律标识",
    product_spec: "产品规格",
    test_result: "测试结果",
    certification: "认证证书",
    delivery_reference: "交付记录",
  } as Record<Claim["kind"], string>)[claim.kind];
}

function claimSummary(claim: Claim) {
  switch (claim.kind) {
    case "legal_identifier":
      return `${claim.value.scheme} · ${claim.value.identifier}${claim.value.jurisdiction ? ` · ${claim.value.jurisdiction}` : ""}`;
    case "product_spec":
      return `${attributeLabel(claim.value.attribute)}：${claim.value.value}${claim.value.unit ? ` ${attributeUnit(claim.value.unit)}` : ""}`;
    case "test_result":
      return `${claim.value.product_model} · ${attributeLabel(claim.value.attribute)} ${claim.value.value}${claim.value.unit ? ` ${attributeUnit(claim.value.unit)}` : ""} · ${claim.value.conditions}`;
    case "certification":
      return `${claim.value.scheme} · ${claim.value.certificate_reference} · ${claim.value.issuer}`;
    case "delivery_reference":
      return `${claim.value.reference_id} · ${claim.value.quantity} ${claim.value.unit}`;
  }
}

const attributeLabels: Record<string, string> = {
  rated_flow: "额定流量",
  flow: "流量",
  rated_head: "额定扬程",
  head: "扬程",
  power: "功率",
  rated_power: "额定功率",
  voltage: "电压",
  temperature: "温度",
  pressure: "压力",
  efficiency: "效率",
  material: "材质",
  capability: "已记录能力",
  certificate: "已记录证书资料",
};

function attributeLabel(value: string) {
  return attributeLabels[value.toLowerCase()] ?? value;
}

function attributeUnit(value: string) {
  return value.trim().toLowerCase() === "m3/h" ? "m³/h" : value;
}

function attributeValue(value: string, unit: string | null | undefined) {
  return `${value}${unit ? ` ${attributeUnit(unit)}` : ""}`;
}

function jobStatusLabel(status: Job["status"]) {
  return ({ queued: "排队中", running: "处理中", needs_review: "等待复核", succeeded: "已完成", failed: "处理失败" } as Record<Job["status"], string>)[status];
}



function reviewLabel(status: Claim["status"]) {
  return ({ proposed: "待复核", accepted: "已接受", rejected: "已拒绝", superseded: "已被替代" } as Record<Claim["status"], string>)[status];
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

function productSubject(product: ProductSummary): VersionedSubject {
  return { type: "product", id: product.id, base_knowledge_revision: product.knowledge_revision };
}

function sharedEvidenceSubject(claim: Claim) {
  return claim.subject.type === "company" || claim.subject.type === "product"
    ? { type: claim.subject.type, id: claim.subject.id }
    : null;
}

function evidenceLabel(evidence: Evidence | undefined, index: number) {
  if (!evidence) return `来源 ${index + 1}`;
  const detail = evidence.summary?.trim() || evidence.quote?.trim().replace(/\s+/g, " ").slice(0, 64);
  return detail ? `来源 ${index + 1} · ${detail}` : `来源 ${index + 1} · ${evidence.provenance.source_system}`;
}

export function KnowledgeWorkspace() {
  return <WorkspaceShell active="/knowledge" title="我们公司" description="管理自有公司的产品、资料与可复用事实。"><KnowledgeContent /></WorkspaceShell>;
}

function KnowledgeContent() {
  const sessionState = useSession();
  const [knowledge, setKnowledge] = useState<Knowledge | null>(null);
  const [company, setCompany] = useState<CompanyDetail | null>(null);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [companySettledFor, setCompanySettledFor] = useState<string | null>(null);
  const [productDetailsSettledFor, setProductDetailsSettledFor] = useState<string | null>(null);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [loading, setLoading] = useState(true);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [companyError, setCompanyError] = useState<string | null>(null);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [detailsReloadToken, setDetailsReloadToken] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [jobMessage, setJobMessage] = useState<string | null>(null);
  const [reviewClaimId, setReviewClaimId] = useState<string | null>(null);
  const [reviewReason, setReviewReason] = useState("已核对来源文件，按当前版本完成事实复核。");
  const [correctionClaimId, setCorrectionClaimId] = useState<string | null>(null);
  const [correctionDraft, setCorrectionDraft] = useState({ attribute: "", value: "", unit: "", evidenceId: "", reason: "修正产品规格，并保留当前来源证据。" });
  const [evidenceById, setEvidenceById] = useState<Record<string, Evidence>>({});
  const [selectedEvidenceId, setSelectedEvidenceId] = useState<string | null>(null);
  const [evidenceLoadingId, setEvidenceLoadingId] = useState<string | null>(null);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const capabilities = sessionState.session?.capabilities ?? [];
  const liveBackend = sessionState.source === "backend";
  const canReview = !liveBackend && capabilities.includes("fact_review");
  const canUpload = capabilities.includes("evidence_upload");
  const selectedProduct = useMemo(() => knowledge?.products.find((product) => product.id === selectedProductId) ?? null, [knowledge, selectedProductId]);

  const loadKnowledge = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await productApi.getKnowledge();
      setKnowledge(result);
      setSelectedProductId((current) => result.products.some((product) => product.id === current) ? current : result.products[0]?.id ?? null);
    } catch (reason) {
      setError(apiMessage(reason, "公司知识暂时无法读取，请重试。"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadKnowledge(); }, 0);
    return () => window.clearTimeout(timer);
  }, [loadKnowledge, reloadToken]);

  const manufacturerId = knowledge?.manufacturer?.id;
  useEffect(() => {
    if (!manufacturerId) return;
    let cancelled = false;
    productApi.getCompany(manufacturerId).then((result) => {
      if (!cancelled) {
        setCompany(result);
        setCompanyError(null);
      }
    }).catch((reason: unknown) => {
      if (!cancelled) setCompanyError(apiMessage(reason, "公司详情暂时无法读取，先显示已缓存的概要。"));
    }).finally(() => {
      if (!cancelled) setCompanySettledFor(manufacturerId);
    });
    return () => { cancelled = true; };
  }, [manufacturerId, reloadToken]);

  const selectedProductIdForEffect = selectedProduct?.id;
  const selectedProductRevision = selectedProduct?.knowledge_revision;
  useEffect(() => {
    if (!selectedProductIdForEffect) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setDetailsLoading(true);
      setDetailsError(null);
      const subject = { type: "product" as const, id: selectedProductIdForEffect };
      Promise.all([productApi.getDocuments(subject), productApi.getClaims(subject)]).then(([documentResult, claimResult]) => {
        if (cancelled) return;
        setDocuments(documentResult.items);
        setClaims(claimResult.items);
      }).catch((reason: unknown) => {
        if (!cancelled) setDetailsError(apiMessage(reason, "产品资料暂时无法读取，请重试。"));
      }).finally(() => {
        if (!cancelled) {
          setDetailsLoading(false);
          setProductDetailsSettledFor(selectedProductIdForEffect);
        }
      });
    }, 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [selectedProductIdForEffect, selectedProductRevision, detailsReloadToken]);

  const reloadDetails = useCallback(() => setDetailsReloadToken((value) => value + 1), []);

  const pollJob = useCallback(async (jobId: string) => {
    setJobMessage("资料已提交，正在等待业务服务处理…");
    for (let attempt = 0; attempt < 22; attempt += 1) {
      try {
        const next = await productApi.getJob(jobId);
        setJob(next);
        if (next.status === "needs_review") {
          setJobMessage("解析完成，有一条候选事实等待复核。");
          reloadDetails();
          return;
        }
        if (next.status === "succeeded") {
          setJobMessage("后台任务已完成，当前知识已刷新。");
          setReloadToken((value) => value + 1);
          return;
        }
        if (next.status === "failed") {
          setJobMessage(next.error ?? "后台任务未能完成，请稍后重试。");
          return;
        }
      } catch (reason) {
        setJobMessage(apiMessage(reason, "暂时无法读取后台任务状态。"));
        return;
      }
      await new Promise<void>((resolve) => window.setTimeout(resolve, 700));
    }
    setJobMessage("任务仍在后台处理；你可以稍后刷新这里查看结果。");
  }, [reloadDetails]);

  async function onFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !selectedProduct) return;
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      setToast("目前只支持 PDF 文件。");
      return;
    }
    const uploadLimit = liveBackend ? 3 * 1024 * 1024 : MAX_UPLOAD_BYTES;
    if (file.size <= 0 || file.size > uploadLimit) {
      setToast(liveBackend ? "PDF 文件需大于 0 且不超过 3 MiB。" : "PDF 文件需大于 0 且不超过 6 MB。");
      return;
    }
    setBusyAction("upload");
    setError(null);
    setJobMessage("正在上传 PDF，并创建资料版本…");
    try {
      if (liveBackend) {
        const document = await productApi.saveProductDocument(selectedProduct.id, file);
        setJobMessage(`已保存第 ${document.version} 版，后续商机会引用最新资料。`);
        reloadDetails();
        setReloadToken(value => value + 1);
      } else {
        const accepted = await productApi.uploadDocument({ subject: productSubject(selectedProduct), file });
        await pollJob(accepted.job_id);
      }
    } catch (reason) {
      setError(apiMessage(reason, "文件上传未能完成，请重试。"));
      setJobMessage(null);
    } finally {
      setBusyAction(null);
    }
  }

  async function openDocument(document: DocumentSummary) {
    if (liveBackend) {
      const productId = encodeURIComponent(document.subject.id);
      const versionId = encodeURIComponent(document.latest_version.id);
      window.open(`/api/v1/knowledge/products/${productId}/documents/${versionId}/file`, "_blank", "noopener,noreferrer");
      return;
    }
    setBusyAction(`file:${document.latest_version.id}`);
    try {
      const access = await productApi.getFile(document.latest_version.id);
      window.open(access.url, "_blank", "noopener,noreferrer");
    } catch (reason) {
      setToast(apiMessage(reason, "文件链接暂时无法生成。"));
    } finally {
      setBusyAction(null);
    }
  }

  async function reviewClaim(claim: Claim, decision: "accept" | "reject") {
    if (!selectedProduct || !canReview) return;
    setBusyAction(claim.id);
    setError(null);
    try {
      const accepted = await productApi.reviewClaim(claim.id, productSubject(selectedProduct), decision, reviewReason.trim() || "完成事实复核。");
      setReviewClaimId(null);
      await pollJob(accepted.job_id);
    } catch (reason) {
      setError(apiMessage(reason, "事实复核未能提交，请刷新后重试。"));
    } finally {
      setBusyAction(null);
    }
  }

  const loadEvidenceOptions = useCallback(async (claim: Claim) => {
    const subject = sharedEvidenceSubject(claim);
    if (!subject) return;
    const missing = claim.evidence_ids.filter((evidenceId) => !evidenceById[evidenceId]);
    if (!missing.length) return;
    const loaded = await Promise.all(missing.map(async (evidenceId) => {
      try {
        return [evidenceId, await productApi.getSharedEvidence(subject, evidenceId)] as const;
      } catch {
        return null;
      }
    }));
    setEvidenceById((current) => {
      const next = { ...current };
      loaded.forEach((item) => { if (item) next[item[0]] = item[1]; });
      return next;
    });
  }, [evidenceById]);

  const openEvidence = useCallback(async (claim: Claim, evidenceId: string) => {
    setSelectedEvidenceId(evidenceId);
    setEvidenceError(null);
    if (evidenceById[evidenceId]) return;
    const subject = sharedEvidenceSubject(claim);
    if (!subject) {
      setEvidenceError("当前事实没有可读取的共享来源。");
      return;
    }
    setEvidenceLoadingId(evidenceId);
    try {
      const evidence = await productApi.getSharedEvidence(subject, evidenceId);
      setEvidenceById((current) => ({ ...current, [evidenceId]: evidence }));
    } catch (reason) {
      setEvidenceError(apiMessage(reason, "来源证据暂时无法读取，请稍后重试。"));
    } finally {
      setEvidenceLoadingId(null);
    }
  }, [evidenceById]);

  function startCorrection(claim: Claim) {
    if (claim.kind !== "product_spec") {
      setToast("当前仅开放产品规格的结构化更正；其他事实请先回到来源文件复核。");
      return;
    }
    setCorrectionClaimId(claim.id);
    setCorrectionDraft({ attribute: claim.value.attribute, value: claim.value.value, unit: claim.value.unit ?? "", evidenceId: claim.evidence_ids[0] ?? "", reason: "修正产品规格，并保留当前来源证据。" });
    void loadEvidenceOptions(claim);
  }

  async function submitCorrection(claim: Claim) {
    if (!selectedProduct || !canReview || claim.kind !== "product_spec") return;
    const evidenceId = correctionDraft.evidenceId.trim();
    if (!correctionDraft.attribute.trim() || !correctionDraft.value.trim() || !evidenceId) {
      setToast("请填写规格名称、数值并选择一条来源证据。");
      return;
    }
    const replacement: ClaimValue = { kind: "product_spec", value: { attribute: correctionDraft.attribute.trim(), value: correctionDraft.value.trim(), unit: correctionDraft.unit.trim() || null } };
    setBusyAction(`correct:${claim.id}`);
    setError(null);
    try {
      const next = await productApi.correctClaim(claim.id, productSubject(selectedProduct), replacement, [evidenceId], correctionDraft.reason.trim() || "完成规格更正。");
      setClaims((current) => [...current, next]);
      setCorrectionClaimId(null);
      setToast("更正候选已创建，仍需单独复核后才会替代当前事实。");
    } catch (reason) {
      setError(apiMessage(reason, "更正未能提交，请刷新后重试。"));
    } finally {
      setBusyAction(null);
    }
  }

  const proposedClaimCount = claims.filter((claim) => claim.status === "proposed").length;
  const selectedEvidence = selectedEvidenceId ? evidenceById[selectedEvidenceId] : undefined;

  if (loading && !knowledge) return <div className={`${styles.panel} signal-panel p-7`}><LoadingBlock lines={8} /></div>;
  if (error && !knowledge) return <ErrorState message={error} onRetry={() => { setLoading(true); setReloadToken((value) => value + 1); }} />;
  if (!knowledge) return <EmptyState icon="building" title="还没有公司知识" description="先在业务服务中配置制造商与产品，资料和事实才能在这里共享。" />;
  if (liveBackend && sessionState.session?.role === "owner" && (!knowledge.manufacturer || !knowledge.products.length)) {
    return <WorkspaceOnboarding onPublished={() => { void loadKnowledge(); }} />;
  }
  if (!knowledge.manufacturer || !knowledge.products.length) return <EmptyState icon="building" title="公司知识尚未完成设置" description="工作区还没有可用的制造商或产品。完成初始化后，这里会显示共享资料。" />;

  const manufacturer = knowledge.manufacturer;
  const registrationPlace = company?.jurisdiction ?? manufacturer.jurisdiction ?? "未提供";
  const ready = Boolean(
    selectedProduct &&
    !loading &&
    !sessionState.loading &&
    companySettledFor === manufacturer.id &&
    productDetailsSettledFor === selectedProduct.id,
  );

  return (
    <PageEntrance ready={ready}>
      <div className={styles.page}>
      {toast || error ? <div className={styles.alertStack}>
        {toast ? <div className={styles.notice}><span className={styles.noticeMessage}><Icon name="check" size={15} />{toast}</span><button type="button" onClick={() => setToast(null)} className={styles.noticeClose}>关闭</button></div> : null}
        {error ? <div className={styles.errorNotice}><span className={styles.noticeMessage}><Icon name="warning" size={15} />{error}</span><Button tone="quiet" className="signal-button min-h-8 px-2.5 py-1.5 text-[11px]" onClick={() => setReloadToken((value) => value + 1)}><Icon name="refresh" size={13} />刷新</Button></div> : null}
      </div> : null}

      <section className={`${styles.hero} signal-panel`} aria-labelledby="company-hero-title">
        <div className={styles.heroInfo}>
          <div className={`${styles.facilityIcon} signal-icon`} aria-hidden="true"><Icon name="factory" size={70} /></div>
          <div className={styles.heroCopy}>
            <h2 id="company-hero-title" className={styles.heroName}>{manufacturer.legal_name}</h2>
            <p className={styles.heroDescription}>{company?.description ?? manufacturer.description ?? "公司介绍尚未补充。"}</p>
            <div className={styles.heroMeta}><span className={styles.metaLabel}>注册地</span><span className={styles.metaValue}>{registrationPlace}</span></div>
            {manufacturer.profile_details && Object.keys(manufacturer.profile_details).length ? <details className="mt-3 text-sm">
              <summary>公司档案</summary>
              {Object.entries(manufacturer.profile_details).map(([key, detail]) => <div key={key} className="my-2">
                <p>{{ registration: "注册编号", address: "地址", market: "市场", language: "业务语言" }[key] ?? key} · {detail.value}</p>
                {detail.sources.map((item, index) => <p key={index} className="text-xs text-slate-300">
                  {item.filename} · 第 {item.page} 页 · {item.quote}
                </p>)}
              </div>)}
            </details> : null}
            {companyError ? <p className={styles.companyError}>{companyError}</p> : null}
          </div>
        </div>
      </section>

      <section className={`${styles.sectionPanel} signal-panel`} aria-labelledby="product-section-title">
        <div className={styles.sectionHeadingRow}>
          <h2 id="product-section-title" className={`${styles.sectionHeading} signal-section-heading`}>产品与规格</h2>
          {knowledge.products.length > 1 ? <div className={styles.productSelector} aria-label="选择产品">{knowledge.products.map((product) => <button key={product.id} type="button" aria-pressed={product.id === selectedProductId} onClick={() => { setSelectedProductId(product.id); setCorrectionClaimId(null); setReviewClaimId(null); setEvidenceById({}); setSelectedEvidenceId(null); setEvidenceError(null); }} className={styles.productSelectorButton}><span className={styles.productSelectorSku}>{product.sku}</span><span className={styles.productSelectorName}>{product.name}</span></button>)}</div> : null}
        </div>
        {selectedProduct ? <div className={`signal-card ${styles.productLayout}`}>
          <div className={styles.productIdentity}>
            <p className={styles.productSku}>{selectedProduct.sku}</p>
            <p className={styles.productName}>{selectedProduct.name}</p>
          </div>
          <div className={styles.attributePanel}>
            {selectedProduct.attributes.length ? selectedProduct.attributes.map((attribute) => <div key={`${attribute.name}:${attribute.value}`} className={`signal-inset ${styles.attribute}`}><p className={styles.attributeLabel}>{attributeLabel(attribute.name)}</p><p className={styles.attributeValue}>{attributeValue(attribute.value, attribute.unit)}</p></div>) : <p className={styles.attributeEmpty}>当前产品还没有结构化规格。</p>}
          </div>
        </div> : null}
      </section>

      {jobMessage ? <div className={`${styles.notice} ${styles.jobNotice}`}><span className={styles.noticeMessage}><Icon name={job?.status === "failed" ? "warning" : job?.status === "succeeded" ? "check" : "clock"} size={15} />{jobMessage}</span>{job ? <span>{jobStatusLabel(job.status)}</span> : null}</div> : null}

      <section className={styles.contentGrid}>
        <article className={`${styles.documentsPanel} signal-panel`}>
          <div className={styles.panelHeading}>
            <h2 className={`${styles.panelTitle} signal-section-heading`}>{selectedProduct?.sku ? `${selectedProduct.sku} 资料` : "资料"}</h2>
            <div className={styles.panelAction}><input ref={fileInputRef} type="file" accept="application/pdf,.pdf" className="sr-only" onChange={onFileSelected} /><Button className="signal-button" onClick={() => fileInputRef.current?.click()} disabled={!selectedProduct || !canUpload || busyAction === "upload"}><Icon name="upload" size={14} />{busyAction === "upload" ? "上传中…" : "上传 PDF"}</Button></div>
          </div>
          {!canUpload ? <p className={styles.companyError}>当前角色没有上传权限。</p> : null}
          <div className={styles.panelEmpty}>{detailsLoading ? <LoadingBlock lines={4} /> : detailsError ? <ErrorState message={detailsError} onRetry={reloadDetails} /> : documents.length ? <div className={styles.documentsList}>{documents.map((document) => <DocumentCard key={document.id} document={document} busy={busyAction === `file:${document.latest_version.id}`} onOpen={() => openDocument(document)} />)}</div> : <EmptyState icon="file" title="还没有产品文档" description="上传 PDF 后，这里会显示可追溯的文档版本。" />}</div>
        </article>

        <article className={`${styles.factsPanel} signal-panel`}>
          <div className={styles.panelHeading}><h2 className={`${styles.panelTitle} signal-section-heading`}>可复用事实</h2><div className={styles.factsStatus}><StatusPill tone={proposedClaimCount ? "warn" : "good"} dot>{proposedClaimCount ? `${proposedClaimCount} 条待复核` : "当前无待复核"}</StatusPill></div></div>
          {selectedEvidenceId ? <EvidenceInspector evidence={selectedEvidence} loading={evidenceLoadingId === selectedEvidenceId} error={evidenceError} onClose={() => { setSelectedEvidenceId(null); setEvidenceError(null); }} /> : null}
          <div className={styles.panelEmpty}>{detailsLoading ? <LoadingBlock lines={5} /> : detailsError ? <ErrorState message={detailsError} onRetry={reloadDetails} /> : claims.length ? <div className={styles.claimsList}>{claims.map((claim) => <ClaimCard key={claim.id} claim={claim} canReview={canReview} busy={busyAction === claim.id || busyAction === `correct:${claim.id}`} reviewOpen={reviewClaimId === claim.id} correctionOpen={correctionClaimId === claim.id} reviewReason={reviewReason} correctionDraft={correctionDraft} evidenceById={evidenceById} evidenceLoadingId={evidenceLoadingId} onEvidence={(evidenceId) => { void openEvidence(claim, evidenceId); }} onReviewStart={() => { setReviewClaimId(claim.id); setCorrectionClaimId(null); }} onCorrectionStart={() => { setReviewClaimId(null); startCorrection(claim); }} onReviewReason={setReviewReason} onCorrectionDraft={setCorrectionDraft} onReview={(decision) => reviewClaim(claim, decision)} onSubmitCorrection={() => submitCorrection(claim)} onClose={() => { setReviewClaimId(null); setCorrectionClaimId(null); }} />)}</div> : <EmptyState icon="check" title="还没有结构化事实" description="资料解析出可复用事实后，它们会带着来源出现在这里。" />}</div>
        </article>
      </section>
      </div>
    </PageEntrance>
  );
}

function DocumentCard({ document, busy, onOpen }: { document: DocumentSummary; busy: boolean; onOpen: () => void }) {
  const version = document.latest_version;
  return <article className={`signal-card ${styles.documentCard}`}>
    <div className={`${styles.documentIcon} signal-icon`}><Icon name="file" size={17} /></div>
    <div className={styles.documentBody}>
      <div className={styles.documentTitleRow}><h3 className={styles.documentTitle}>{document.title}</h3><StatusPill tone={parseTone(version.parse_state)}>{parseLabel(version.parse_state)}</StatusPill></div>
      <p className={styles.documentMeta}>{version.file_name} · v{version.version_no}{version.size_bytes === null ? "" : ` · ${Math.max(1, Math.round(version.size_bytes / 1024))} KB`}</p>
      <div className={styles.documentFooter}><span className={styles.documentSource}>{version.provenance.provenance === "synthetic" ? "预设解析结果" : version.provenance.source_system}</span><button type="button" onClick={onOpen} disabled={busy} className={`${styles.documentOpen} signal-button`}><Icon name="external" size={12} />{busy ? "打开中…" : "打开原文件"}</button></div>
    </div>
  </article>;
}

function EvidenceInspector({ evidence, loading, error, onClose }: { evidence: Evidence | undefined; loading: boolean; error: string | null; onClose: () => void }) {
  return <div className={styles.evidenceInspector}>
    <div className={styles.inspectorHeader}><div><h3 className={styles.inspectorTitle}>来源证据</h3><p className={styles.inspectorDescription}>查看原文摘录与中文解释</p></div><button type="button" onClick={onClose} className={styles.inspectorClose} aria-label="关闭来源证据"><Icon name="close" size={16} /></button></div>
    {loading ? <div className={styles.inspectorSection}><LoadingBlock lines={4} /></div> : error ? <p className={styles.inspectorSection}>{error}</p> : evidence ? <div>
      <div className={styles.inspectorSection}><div className={styles.claimHeading}><span className={styles.inspectorLabel}>原文摘录</span><StatusPill tone={evidence.highlight_verified ? "good" : "warn"}>{evidence.highlight_verified ? "定位已验证" : "定位待验证"}</StatusPill></div><blockquote className={styles.inspectorQuote}>{evidence.quote ?? "原文摘录未提供。"}</blockquote>{evidence.page_index !== null && evidence.page_index !== undefined ? <p className={styles.inspectorMeta}>第 {evidence.page_index + 1} 页 · {evidence.locator ?? "位置未提供"}</p> : null}</div>
      <div className={styles.inspectorSection}><p className={styles.inspectorLabel}>中文解释</p><p className={styles.inspectorTranslation}>{evidence.translation_zh ?? evidence.summary ?? "暂无中文解释，保留原文供复核。"}</p></div>
      <div className={styles.inspectorSourceMeta}><span>{evidence.provenance.source_system}</span><span>{formatDate(evidence.provenance.retrieved_at, true)}</span>{evidence.source_url ? <a href={evidence.source_url} target="_blank" rel="noreferrer" className={styles.inspectorLink}>打开来源</a> : null}</div>
    </div> : null}
  </div>;
}

type CorrectionDraft = { attribute: string; value: string; unit: string; evidenceId: string; reason: string };

function ClaimCard({ claim, canReview, busy, reviewOpen, correctionOpen, reviewReason, correctionDraft, evidenceById, evidenceLoadingId, onEvidence, onReviewStart, onCorrectionStart, onReviewReason, onCorrectionDraft, onReview, onSubmitCorrection, onClose }: { claim: Claim; canReview: boolean; busy: boolean; reviewOpen: boolean; correctionOpen: boolean; reviewReason: string; correctionDraft: CorrectionDraft; evidenceById: Record<string, Evidence>; evidenceLoadingId: string | null; onEvidence: (evidenceId: string) => void; onReviewStart: () => void; onCorrectionStart: () => void; onReviewReason: (value: string) => void; onCorrectionDraft: (value: CorrectionDraft) => void; onReview: (decision: "accept" | "reject") => void; onSubmitCorrection: () => void; onClose: () => void }) {
  const proposed = claim.status === "proposed";
  return <article className={`signal-card ${styles.claimCard} ${proposed ? styles.claimCardProposed : ""}`}>
    <div className={styles.claimHeader}><div className={styles.claimBody}><div className={styles.claimHeading}><StatusPill tone={proposed ? "warn" : claim.status === "accepted" ? "good" : "muted"}>{reviewLabel(claim.status)}</StatusPill><span className={styles.claimKind}>{claimLabel(claim)}</span></div><p className={styles.claimSummary}>{claimSummary(claim)}</p></div><span className={styles.claimEvidenceCount}>{claim.evidence_ids.length ? `${claim.evidence_ids.length} 条来源` : "暂无来源"}</span></div>
    {claim.evidence_ids.length ? <div className={styles.evidenceButtons}>{claim.evidence_ids.map((evidenceId, index) => <button key={evidenceId} type="button" onClick={() => onEvidence(evidenceId)} disabled={evidenceLoadingId === evidenceId} className={`${styles.evidenceButton} signal-button`}><Icon name="quote" size={12} />{evidenceLoadingId === evidenceId ? "读取中…" : evidenceLabel(evidenceById[evidenceId], index)}</button>)}</div> : null}
    {claim.reviewed_at ? <p className={styles.claimReviewed}>最近处理：{formatDate(claim.reviewed_at, true)}</p> : null}
    {proposed && canReview ? <div className={styles.claimControls}>{reviewOpen ? <><label className={styles.formLabel}>复核理由<textarea value={reviewReason} onChange={(event) => onReviewReason(event.target.value)} className={`${fieldClass()} mt-2 min-h-20 resize-y`} /></label><Button className="signal-button" disabled={busy} onClick={() => onReview("accept")}><Icon name="check" size={13} />接受</Button><Button tone="danger" className="signal-button" disabled={busy} onClick={() => onReview("reject")}>拒绝</Button><Button tone="quiet" className="signal-button" disabled={busy} onClick={onClose}>取消</Button></> : <Button tone="quiet" className="signal-button min-h-8 px-3 py-1.5 text-[11px]" onClick={onReviewStart}><Icon name="shield" size={13} />打开复核</Button>}</div> : null}
    {!proposed && claim.status === "accepted" && canReview ? <div className={styles.claimControls}>{correctionOpen ? <><div className={styles.formGrid}><label className={styles.formLabel}>规格名称<input value={correctionDraft.attribute} onChange={(event) => onCorrectionDraft({ ...correctionDraft, attribute: event.target.value })} className={`${fieldClass()} mt-2`} /></label><label className={styles.formLabel}>新数值<input value={correctionDraft.value} onChange={(event) => onCorrectionDraft({ ...correctionDraft, value: event.target.value })} className={`${fieldClass()} mt-2`} /></label><label className={styles.formLabel}>单位<input value={correctionDraft.unit} onChange={(event) => onCorrectionDraft({ ...correctionDraft, unit: event.target.value })} className={`${fieldClass()} mt-2`} /></label></div><label className={styles.formLabel}>依据来源<select value={correctionDraft.evidenceId} onChange={(event) => onCorrectionDraft({ ...correctionDraft, evidenceId: event.target.value })} className={`${fieldClass()} mt-2`} aria-label="更正依据来源">{claim.evidence_ids.length ? claim.evidence_ids.map((evidenceId, index) => <option key={evidenceId} value={evidenceId}>{evidenceLabel(evidenceById[evidenceId], index)}</option>) : <option value="">没有可选来源</option>}</select></label><label className={styles.formLabel}>更正理由<textarea value={correctionDraft.reason} onChange={(event) => onCorrectionDraft({ ...correctionDraft, reason: event.target.value })} className={`${fieldClass()} mt-2 min-h-16 resize-y`} /></label><Button className="signal-button" disabled={busy || !claim.evidence_ids.length} onClick={onSubmitCorrection}><Icon name="check" size={13} />提交更正候选</Button><Button tone="quiet" className="signal-button" disabled={busy} onClick={onClose}>取消</Button></> : <Button tone="quiet" className="signal-button min-h-8 px-3 py-1.5 text-[11px]" onClick={onCorrectionStart}><Icon name="edit" size={13} />提交更正</Button>}</div> : null}
    {!canReview ? <p className={styles.claimPermission}>当前角色没有事实复核权限。</p> : null}
  </article>;
}
