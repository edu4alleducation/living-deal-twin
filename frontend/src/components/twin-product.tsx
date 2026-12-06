"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";

import { Button, Icon } from "./ui";
import { RequirementReviewForm, type TwinSectionProps } from "./twin-detail-sections";
import { SourceExcerpt } from "./source-excerpt";
import { documentReviewContext } from "./twin-detail-sections";
import { TwinDocumentReview } from "./twin-document-review";
import type { DealDetail, Evidence, Finding, Requirement } from "@/lib/product-api/types";
import { ApiError, peekApiRead, productApi } from "@/lib/product-api/client";
import { displayBusinessText } from "@/lib/deal-presentation";
import { findingEvidenceIds, requirementVerdict } from "@/lib/twin-overview-assessment";
import { evidenceSources, type EvidenceSource } from "./twin-detail-sections";

import styles from "./twin-product-preview.module.css";

type SectionProps = Omit<TwinSectionProps, "section">;

export type TwinProductProps = {
  deal: DealDetail;
  sectionProps: SectionProps;
  evidenceGuidance?: { id: string; content: ReactNode };
};

function apiMessage(error: unknown) {
  return error instanceof ApiError ? error.message : "来源暂时无法读取。";
}

function requirementFinding(deal: DealDetail, requirement: Requirement) {
  return deal.findings.find(item => item.is_current && item.requirement_id === requirement.id);
}

function packetExplanation(sectionProps: SectionProps, finding: Finding | undefined) {
  if (!finding) return undefined;
  return sectionProps.packet?.items.find(item => item.finding_id === finding.id)?.explanation ?? finding.explanation;
}

function SourceEvidence({
  deal,
  evidenceId,
  source,
  sectionProps,
}: {
  deal: DealDetail;
  evidenceId: string;
  source?: EvidenceSource;
  sectionProps: SectionProps;
}) {
  const document = source?.document;
  const documentId = document?.id;
  const directDocumentId = documentId && evidenceId === documentId;
  const cached = directDocumentId ? null : peekApiRead("getEvidence", deal.id, evidenceId);
  const [attempt, setAttempt] = useState(0);
  const resultKey = `${deal.id}:${evidenceId}:${attempt}`;
  const [result, setResult] = useState<{ key: string; record: Evidence | null; error?: string } | null>(() => cached ? { key: resultKey, record: cached } : null);
  const current = result?.key === resultKey ? result : null;
  const record = current?.record ?? null;
  const loading = !directDocumentId && !current;
  const error = current?.error ?? "";
  const reviewOpen = Boolean(document && sectionProps.reviewDocumentId === document.id);
  const canReview = Boolean(document && document.review_state === "pending" && sectionProps.nativeEvidence &&
    sectionProps.capabilities.includes("fact_review") && deal.allowed_commands.includes("review"));

  useEffect(() => {
    if (directDocumentId) return;
    let active = true;
    void productApi.getEvidence(deal.id, evidenceId).then(value => {
      if (!active) return;
      setResult({ key: resultKey, record: value });
    }).catch(reason => {
      if (!active) return;
      setResult({ key: resultKey, record: null, error: apiMessage(reason) });
    });
    return () => { active = false; };
  }, [deal.id, evidenceId, directDocumentId, resultKey]);

  const retry = error ? <><p role="alert">{error}</p><Button type="button" tone="quiet" onClick={() => setAttempt(value => value + 1)}>重试</Button></> : null;
  return <>
    {document ? <div className={styles.sourceExcerpt}>
      <span>{document.title || document.latest_version.file_name}</span>
      {retry ?? (loading ? <p role="status">正在读取来源…</p> : record ? <SourceExcerpt quote={record.quote || record.summary} translation={record.translation_zh} language={record.language} className="m-0 whitespace-pre-wrap" /> : <p>{document.latest_version.parse_state === "failed" ? "文件解析失败，暂不能读取摘录。" : "已关联文件，可打开原文件查看。"}</p>)}
      {document.latest_version.version_no > 1 ? <span>版本 {document.latest_version.version_no}</span> : null}
      {record?.page_index != null ? <span>第 {record.page_index + 1} 页</span> : null}
      {sectionProps.onDocument ? <Button type="button" tone="quiet" onClick={() => sectionProps.onDocument?.(document.latest_version.id)}><Icon name="external" size={13} />打开原文件</Button> : null}
      {canReview && !reviewOpen ? <Button type="button" tone="quiet" disabled={sectionProps.busyAction !== null}
        onClick={() => sectionProps.onSelectDocumentReview(document.id)}>复核文件</Button> : null}
      {reviewOpen ? <TwinDocumentReview title={document.title} busy={sectionProps.busyAction === document.id}
        disabled={sectionProps.busyAction !== null} {...documentReviewContext(deal, source?.ids ?? [evidenceId])}
        onSubmit={(decision, referenceId, units, reason) => sectionProps.onReviewDocument(document.id, decision, referenceId, units, reason)}
        onCancel={() => sectionProps.onSelectDocumentReview(null)} /> : null}
    </div> : loading ? <p className={styles.sourceExcerpt} role="status">正在读取来源…</p>
      : retry ? <div className={styles.sourceExcerpt}>{retry}</div>
        : <div className={styles.sourceExcerpt}>
          {record?.page_index != null ? <span>第 {record.page_index + 1} 页</span> : null}
          {record ? <SourceExcerpt quote={record.quote || record.summary} translation={record.translation_zh} language={record.language} className="m-0 whitespace-pre-wrap" /> : <p>此来源未提供文本摘要，可打开原文查看。</p>}
          {record?.source_url?.startsWith("https://") ? <a className={styles.sourceLink} href={record.source_url} target="_blank" rel="noreferrer">查看原始来源 <Icon name="external" size={13} /></a> : null}
        </div>}
  </>;
}

function sourceForId(deal: DealDetail, evidenceId: string) {
  const metadata = new Map(deal.evidence_sources?.map(item => [item.id, item]) ?? []);
  return evidenceSources(deal, metadata).find(source => source.ids.includes(evidenceId));
}

function sourceTitle(deal: DealDetail, evidenceId: string, requirement: Requirement) {
  if (evidenceId === requirement.clause_evidence_id) return "买方要求原文";
  return sourceForId(deal, evidenceId)?.title ?? "核验依据";
}

function RequirementSource({ label, children }: { label: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{label}</summary>{open ? children : null}
  </details>;
}

export function TwinProduct({ deal, sectionProps, evidenceGuidance }: TwinProductProps) {
  const [openIds, setOpenIds] = useState(() => {
    const target = deal.requirements.find(requirement => requirement.id === sectionProps.initialFinding)?.id ??
      deal.findings.find(finding => finding.is_current && (finding.id === sectionProps.initialFinding || finding.check_key === sectionProps.initialFinding))?.requirement_id;
    return new Set(target ? [target] : []);
  });
  const history = deal.requirements.filter(item => ["rejected", "retired", "superseded"].includes(item.review_status) || item.applicability === "not_applicable");
  const requirements = deal.requirements.filter(item => !history.includes(item));
  const canReview = deal.status === "active" && sectionProps.capabilities.includes("fact_review") && deal.allowed_commands.includes("review");
  const sourceIndex = useMemo(() => new Map(
    evidenceSources(deal, new Map(deal.evidence_sources?.map(item => [item.id, item]) ?? []))
      .map(source => [source.key, source] as const),
  ), [deal]);

  function sourceFor(evidenceId: string) {
    return Array.from(sourceIndex.values()).find(source => source.ids.includes(evidenceId));
  }
  function toggle(id: string) {
    setOpenIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  return <div data-panel-list="requirements">
    {deal.purchase_schedule?.length ? <div className={styles.purchase}>{deal.purchase_schedule.map(item => {
      const purchaseId = `purchase:${item.evidence_id}`;
      const source = sourceFor(item.evidence_id);
      return <div key={item.evidence_id}>
        <div className={styles.purchaseRow}><strong>{item.model} × {item.quantity} {/^units?$/i.test(item.unit) ? "件" : item.unit}</strong><span>{deal.product?.sku === item.model ? deal.product.name : item.description}</span><button type="button" onClick={() => toggle(purchaseId)} aria-expanded={openIds.has(purchaseId)}>采购原文 <Icon name="arrow" size={14} /></button></div>
        {openIds.has(purchaseId) ? <SourceEvidence deal={deal} evidenceId={item.evidence_id} source={source} sectionProps={sectionProps} /> : null}
      </div>;
    })}</div> : null}
    {requirements.length > 0 && <div className={styles.columnHeaders} aria-hidden="true"><span /><div className={styles.summaryCopy}><span>我方可提供</span><span>买方要求</span></div><span /></div>}
    {requirements.map(requirement => {
      const finding = requirementFinding(deal, requirement);
      const supported = requirementVerdict(requirement, finding) === "met";
      const label = requirement.label.replace(deal.product?.sku ? deal.product.sku + " · " : "\u0000", "").replace(/water flow/ig, "流量");
      const expanded = openIds.has(requirement.id);
      const sources = Array.from(new Set([requirement.clause_evidence_id, ...(finding ? findingEvidenceIds(finding) : [])].filter((id): id is string => Boolean(id))));
      return <article className={styles.requirement} key={requirement.id} data-requirement-id={requirement.id}>
        <button type="button" className={styles.row} aria-label={`我方可提供：${supported ? "已有证据支持" : "待核验"}；买方要求：${label}`} aria-expanded={expanded} aria-controls={`verification-requirement-${requirement.id}`} onClick={() => toggle(requirement.id)}>
          <span className={styles.circleTick}>{supported ? <Icon name="check" size={15} /> : <Icon name="clock" size={15} />}</span>
          <span className={styles.summaryCopy}><span className={styles.summaryField}><strong>{supported ? "已有证据支持" : "待核验"}</strong></span><span className={styles.summaryField}><strong>{label}</strong></span></span>
          <span className={styles.chevron}><Icon name="chevron" size={15} /></span>
        </button>
        <div className={styles.detail} id={`verification-requirement-${requirement.id}`} hidden={!expanded}>
          {expanded ? <>
          <dl><dt>核验说明</dt><dd>{displayBusinessText(packetExplanation(sectionProps, finding)) ?? "尚无核验结果"}</dd>{requirement.test_conditions?.length ? <><dt>测试条件</dt><dd>{requirement.test_conditions.join("、")}</dd></> : null}</dl>
          {evidenceGuidance?.id === requirement.id && evidenceGuidance.content}
          <div className={styles.sources}><span>来源</span>{sources.map(evidenceId => <RequirementSource key={evidenceId} label={<><Icon name="quote" size={13} />{sourceTitle(deal, evidenceId, requirement)}</>}><SourceEvidence deal={deal} evidenceId={evidenceId} source={sourceFor(evidenceId)} sectionProps={sectionProps} /></RequirementSource>)}</div>
          {sectionProps.nativeEvidence && deal.status === "active" && sectionProps.capabilities.includes("evidence_upload") && deal.allowed_commands.includes("upload_evidence") && requirement.review_status !== "proposed" && ["buyer_document", "documented_minimum_performance"].includes(requirement.rule_type ?? "") ? <Button type="button" tone="quiet" disabled={sectionProps.busyAction !== null} onClick={() => sectionProps.onEvaluateRequirement(requirement.id)}>上传核验资料</Button> : null}
          {canReview ? <div className={styles.review}><RequirementReviewForm requirement={requirement} busy={sectionProps.busyAction !== null} onReview={sectionProps.onReviewRequirement} /></div> : null}
          </> : null}
        </div>
      </article>;
    })}
    {history.length ? <details className={styles.detail}><summary>要求历史</summary>{history.map(requirement => <div key={requirement.id}><strong>{requirement.label}</strong><p>{requirement.applicability === "not_applicable" ? "不适用" : requirement.review_status === "retired" ? "已停用" : requirement.review_status === "rejected" ? "已拒绝" : "已被替代"}</p>{requirement.clause_evidence_id ? <RequirementSource label="买方要求原文"><SourceEvidence deal={deal} evidenceId={requirement.clause_evidence_id} source={sourceFor(requirement.clause_evidence_id)} sectionProps={sectionProps} /></RequirementSource> : null}</div>)}</details> : null}
  </div>;
}
