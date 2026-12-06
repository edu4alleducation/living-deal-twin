"use client";

import Image from "next/image";
import { useEffect, useId, useState, type ReactNode } from "react";

import { useSession } from "@/components/app-shell";
import { TradeEvidenceForm, useDeliveryCase } from "@/components/delivery-workspace";
import { Button, Icon, fieldClass, formatDate } from "@/components/ui";
import { displayBusinessText, actionSection } from "@/lib/deal-presentation";
import type { components } from "@/lib/generated/api";
import { ApiError, peekApiRead, productApi } from "@/lib/product-api/client";
import type { DealDetail, Evidence, Finding } from "@/lib/product-api/types";
import { complianceTitle, evidenceAreas, findingEvidenceIds, getAssessmentGroups } from "@/lib/twin-overview-assessment";
import { getFindingTitle } from "@/lib/twin-panel-presentation";

import { SourceExcerpt } from "./source-excerpt";
import { documentReviewContext } from "./twin-detail-sections";
import { TwinDocumentReview } from "./twin-document-review";
import { evidenceSources, citedEvidenceIds, type EvidenceSource, type TwinSectionProps } from "./twin-detail-sections";
import detailStyles from "./twin-detail-sections.module.css";
import styles from "./twin-review-preview.module.css";

type SectionProps = Omit<TwinSectionProps, "section">;
type DeliveryCase = NonNullable<ReturnType<typeof useDeliveryCase>["data"]>;
type QuotePacket = components["schemas"]["QuotePacket"];
type QuotePacketItem = components["schemas"]["QuotePacketItem"];
type ReviewKind = "risks" | "compliance" | "evidence";

export type TwinReviewProps = {
  kind: ReviewKind;
  deal: DealDetail;
  data: DeliveryCase | null;
  state: ReturnType<typeof useDeliveryCase>;
  sectionProps: SectionProps;
  evidenceGuidance?: { id: string; content: ReactNode };
};

type Provider = "opensanctions" | "zhihu" | "eu" | "trade" | "clipboard" | "document" | "file";

type SourceAppearance = {
  provider: Provider;
  asset?: string;
  icon?: string;
  light?: boolean;
};

type ReviewEntry = {
  id: string;
  title: string;
  result: string;
  source: string;
  provider: Provider;
  isFile: boolean;
  status?: string;
  sourceKey?: string;
  excerpt?: string;
  sourceIds?: string[];
  finding?: Finding;
  screeningCheck?: components["schemas"]["ScreeningApproval"]["check"];
  tradeCheck?: components["schemas"]["TradeReviewItem"]["key"];
  packetItem?: QuotePacketItem;
  evidenceSource?: EvidenceSource;
};

const findingTitles: Record<string, string> = {
  counterparty_screening: "OpenSanctions 筛查 · 买方企业",
  counterparty_person_screening: "OpenSanctions 筛查 · 买方联系人",
  counterparty_identity: "买方身份核实",
  adverse_news: "知乎负面新闻 · 买方企业",
  people_adverse_news: "知乎负面新闻 · 买方联系人",
  market_product_compliance: "市场产品合规",
  market_import_clearance: "进口申报主体及 EORI",
  market_import_research: "进口要求核查",
  market_import: "进口贸易要求",
  market_export: "出口限制核对",
};

const sourceLabels: Record<string, string> = {
  opensanctions: "OpenSanctions",
  zhihu_global: "知乎全球检索",
  zhihu_global_search: "知乎全球检索",
  zhihu: "知乎记录",
  china_customs: "中国海关",
  product_document: "产品文档",
  product_catalog: "产品目录",
  feishu: "飞书记录",
  eu_trade: "欧盟贸易资料",
  compliance_reference: "合规参考",
};

function normalized(value: string) {
  return value.trim().toLocaleLowerCase();
}

function sourceAppearance(title: string, source: string, kind: ReviewKind, sourceKey?: string): SourceAppearance {
  const key = normalized(sourceKey ?? "");
  if (key === "counterparty_screening" || key === "counterparty_person_screening") {
    return { provider: "opensanctions", asset: "opensanctions.png", light: true };
  }
  if (key === "adverse_news" || key === "people_adverse_news") {
    return { provider: "zhihu", asset: "zhihu.png" };
  }
  if (key === "market_export") return { provider: "clipboard", icon: "clipboard" };
  if (key === "market_import") return { provider: "document", icon: "file" };

  const text = normalized(`${title} ${source}`);
  if (text.includes("opensanctions")) return { provider: "opensanctions", asset: "opensanctions.png", light: true };
  if (text.includes("知乎")) return { provider: "zhihu", asset: "zhihu.png" };
  if (text.includes("eur-lex") || text.includes("eur_lex") || text.includes("eu_trade") || text.includes("欧盟") || text.includes("2014/53") || text.includes("机械指令")) {
    return { provider: "eu", asset: "eu.svg" };
  }
  if (text.includes("china_customs") || text.includes("customs") || text.includes("贸易") || text.includes("海关") || text.includes("进口") || text.includes("出口") || text.includes("申报")) {
    return { provider: "trade", asset: "trade.svg", light: true };
  }
  if (kind === "evidence" || /\.pdf(?:\b|\s|$)/u.test(text)) return { provider: "file" };
  return { provider: "file" };
}

function sourceLabel(source: EvidenceSource | undefined) {
  if (!source) return "核验依据";
  return source.kind && sourceLabels[source.kind] ? sourceLabels[source.kind] : source.kind || "核验依据";
}

const areaLabels: Record<Exclude<ReturnType<typeof evidenceAreas>[number], "evidence">, string> = {
  requirements: "产品适配",
  risks: "风险",
  compliance: "合规",
};

function findingTitle(deal: DealDetail, finding: Finding, packetItem?: QuotePacketItem) {
  const fallback = deal.requirements.find(item => item.id === finding.requirement_id)?.label ??
    findingTitles[finding.check_key] ?? getFindingTitle(finding, "核验记录");
  return packetItem?.label ?? complianceTitle(finding, fallback);
}

function statusLabel(finding: Finding, clean: boolean, state: string, kind: ReviewKind) {
  if (clean) return kind === "risks" ? "未见异常" : "已核对";
  if (state === "not_applicable") return "不适用";
  if (state === "reference") return "参考";
  if (finding.status === "stale" || finding.status === "unresolved" || finding.status === "not_met") return "待处理";
  return "待处理";
}

function useEvidenceIndex(deal: DealDetail) {
  const idsKey = citedEvidenceIds(deal).join(",");
  const metadataKey = `${deal.id}:${deal.revision}:${idsKey}`;
  const [loaded, setLoaded] = useState<{ key: string; resolved: Map<string, { id: string; provenance: Evidence["provenance"]; document_version_id?: string | null }> } | null>(null);
  const indexedIds = new Set(deal.evidence_sources?.map(item => item.id) ?? []);
  const fallbackIdsKey = idsKey.split(",").filter(id => id && !indexedIds.has(id) && !deal.documents.some(document => [document.id, document.latest_version.id, document.latest_version.source_snapshot_id].includes(id))).join(",");

  useEffect(() => {
    if (!fallbackIdsKey) return;
    let active = true;
    const fallbackIds = fallbackIdsKey.split(",");
    void Promise.allSettled(fallbackIds.map(id => productApi.getEvidence(deal.id, id))).then(results => {
      if (!active) return;
      const resolved = new Map<string, { id: string; provenance: Evidence["provenance"]; document_version_id?: string | null }>();
      results.forEach((result, index) => {
        if (result.status === "fulfilled") {
          const evidence = result.value;
          resolved.set(fallbackIds[index], { id: evidence.id, provenance: evidence.provenance, document_version_id: evidence.document_version_id });
        }
      });
      setLoaded({ key: metadataKey, resolved });
    });
    return () => { active = false; };
  }, [deal.id, fallbackIdsKey, metadataKey]);

  const resolved = new Map(deal.evidence_sources?.map(item => [item.id, item]) ?? []);
  if (loaded?.key === metadataKey) for (const [id, item] of loaded.resolved) resolved.set(id, item);
  for (const id of idsKey.split(",").filter(Boolean)) {
    if (resolved.has(id)) continue;
    const cached = peekApiRead("getEvidence", deal.id, id);
    if (cached) resolved.set(id, { id: cached.id, provenance: cached.provenance, document_version_id: cached.document_version_id });
  }
  return evidenceSources(deal, resolved);
}

function SourceMark({ appearance }: { appearance: SourceAppearance }) {
  if (appearance.asset) {
    return <span className={styles.sourceMark} data-light={appearance.light || undefined} aria-hidden="true">
      <Image src={`/artwork/sources/${appearance.asset}`} alt="" width={30} height={30} unoptimized />
    </span>;
  }
  return <span className={styles.sourceMark} data-kind={appearance.icon === "clipboard" ? "clipboard" : "file"} aria-hidden="true">
    <Icon name={appearance.icon ?? "file"} size={20} stroke={1.5} />
  </span>;
}

function evidenceSourceFor(sources: EvidenceSource[], evidenceId: string) {
  return sources.find(source => source.ids.includes(evidenceId));
}

function apiMessage(error: unknown) {
  return error instanceof ApiError ? error.message : "暂时无法更新，请重试。";
}

function InlineEvidenceRecord({
  deal,
  evidenceId,
  source,
  sectionProps,
  showDocumentActions = true,
}: {
  deal: DealDetail;
  evidenceId: string;
  source?: EvidenceSource;
  sectionProps: SectionProps;
  showDocumentActions?: boolean;
}) {
  const document = source?.document;
  const directDocument = document?.id === evidenceId;
  const cached = directDocument ? null : peekApiRead("getEvidence", deal.id, evidenceId);
  const [attempt, setAttempt] = useState(0);
  const resultKey = `${deal.id}:${evidenceId}:${attempt}`;
  const [result, setResult] = useState<{ key: string; record: Evidence | null; error?: string } | null>(() => cached ? { key: resultKey, record: cached } : null);
  const current = result?.key === resultKey ? result : null;
  const record = current?.record ?? null;
  const loading = !directDocument && !current;
  const error = current?.error ?? "";
  const reviewOpen = Boolean(document && sectionProps.reviewDocumentId === document.id);
  const canReview = Boolean(document && document.review_state === "pending" && sectionProps.nativeEvidence &&
    sectionProps.capabilities.includes("fact_review") && deal.allowed_commands.includes("review"));

  useEffect(() => {
    if (directDocument) return;
    let active = true;
    void productApi.getEvidence(deal.id, evidenceId).then(value => {
      if (!active) return;
      setResult({ key: resultKey, record: value });
    }).catch(reason => {
      if (!active) return;
      setResult({ key: resultKey, record: null, error: apiMessage(reason) });
    });
    return () => { active = false; };
  }, [deal.id, evidenceId, directDocument, resultKey]);

  return <article className={styles.verificationRecord}>
    <div className={styles.verificationRecordHead}><strong>{document?.title || source?.title || sourceLabel(source)}</strong>{record?.provenance.retrieved_at ? <time dateTime={record.provenance.retrieved_at}>{formatDate(record.provenance.retrieved_at, true)}</time> : null}</div>
    {loading ? <p role="status">正在读取来源…</p> : error ? <><p role="alert">{error}</p><Button type="button" tone="quiet" onClick={() => setAttempt(value => value + 1)}>重试</Button></> : <>
      {record ? <SourceExcerpt quote={record.quote || record.summary} translation={record.translation_zh} language={record.language} className="m-0 whitespace-pre-wrap" /> : <p>此来源未提供文本摘要，可打开原文件查看。</p>}
      {record && <button type="button" className={detailStyles.panelAction}
        onClick={() => sectionProps.onEvidence(record.id)}>打开证据详情{record.page_index != null ? ` · 第 ${record.page_index + 1} 页` : ""}</button>}
      {record?.source_url?.startsWith("https://") ? <a className={styles.sourceLink} href={record.source_url} target="_blank" rel="noreferrer">查看原始来源 <Icon name="external" size={13} /></a> : null}
    </>}
    {document && showDocumentActions ? <div className={detailStyles.panelSources}>
      {sectionProps.onDocument ? <button type="button" className={detailStyles.panelAction} onClick={() => sectionProps.onDocument?.(document.latest_version.id)}>打开原文件</button> : null}
      {canReview && !reviewOpen ? <button type="button" className={detailStyles.panelAction} disabled={sectionProps.busyAction !== null} onClick={() => sectionProps.onSelectDocumentReview(document.id)}>复核文件</button> : null}
    </div> : null}
    {reviewOpen && document && showDocumentActions ? <TwinDocumentReview title={document.title} busy={sectionProps.busyAction === document.id}
      disabled={sectionProps.busyAction !== null} {...documentReviewContext(deal, source?.ids ?? [evidenceId])}
      onSubmit={(decision, referenceId, units, reason) => sectionProps.onReviewDocument(document.id, decision, referenceId, units, reason)}
      onCancel={() => sectionProps.onSelectDocumentReview(null)} /> : null}
  </article>;
}

function FindingSources({ deal, finding, sources, sectionProps }: { deal: DealDetail; finding: Finding; sources: EvidenceSource[]; sectionProps: SectionProps }) {
  const ids = findingEvidenceIds(finding);
  if (!ids.length) return <span className={detailStyles.panelMeta}>尚未绑定可读取来源</span>;
  const bySource = new Map<EvidenceSource | string, { source?: EvidenceSource; ids: string[] }>();
  for (const id of ids) {
    const source = evidenceSourceFor(sources, id);
    const key = source ?? id;
    const entry = bySource.get(key) ?? { source, ids: [] };
    entry.ids.push(id);
    bySource.set(key, entry);
  }
  return <details className={styles.verificationDetails}>
    <summary>查看核验来源（{bySource.size}）</summary>
    <div className={styles.verificationBody}>
      {[...bySource.values()].flatMap(({ source, ids }) => ids.map((id, index) =>
        <InlineEvidenceRecord key={id} deal={deal} evidenceId={id} source={source} sectionProps={sectionProps}
          showDocumentActions={index === 0} />))}
    </div>
  </details>;
}

function VerificationDisclosure({ deal, finding, sources, sectionProps }: { deal: DealDetail; finding: Finding; sources: EvidenceSource[]; sectionProps: SectionProps }) {
  const ids = findingEvidenceIds(finding);
  return <details className={styles.verificationDetails}>
    <summary>查看核验记录</summary>
    <div className={styles.verificationBody}>
      <div className={styles.riskScope}>
        <strong>检查范围</strong>
        <p>{finding.check_key === "counterparty_identity" ? "核对企业名称、注册地与可用的登记标识。" : finding.check_key.includes("screening") ? "检索名单候选匹配；命中候选后仍需核对主体身份。" : "按当前来源及所列说明核对，不代表覆盖所有风险。"}</p>
        <span>{finding.status === "met" ? "本次检查已有结果；结论限于所列来源。" : finding.status === "not_applicable" ? "此项当前不适用。" : "待核实：可能存在候选记录、资料不足或查询未完成，请查看下方说明。"}</span>
      </div>
      {ids.length ? ids.map(id => <InlineEvidenceRecord key={id} deal={deal} evidenceId={id} source={evidenceSourceFor(sources, id)} sectionProps={sectionProps} />) : <p className={detailStyles.panelMeta}>暂无来源记录，尚不能确认已完成外部核验。</p>}
    </div>
  </details>;
}

function ActionControls({ deal, finding, section, sectionProps }: { deal: DealDetail; finding: Finding; section: "risks" | "compliance"; sectionProps: SectionProps }) {
  const actions = deal.actions.filter(action => action.state === "open" &&
    (action.finding_id === finding.id || (!action.finding_id && actionSection(deal, action) === section)));
  const canUpload = deal.status === "active" && sectionProps.capabilities.includes("evidence_upload") && deal.allowed_commands.includes("upload_evidence");
  const canResolve = deal.status === "active" && sectionProps.capabilities.includes("deal_write") && deal.allowed_commands.includes("edit");
  if (!actions.length) return null;
  return <div className={detailStyles.panelActions}>{actions.flatMap(action => [
    action.allowed_commands.includes("supply_evidence") && canUpload ? <button key={`${action.id}-upload`} type="button" className={detailStyles.panelAction} disabled={sectionProps.busyAction !== null} onClick={() => sectionProps.onUpload(action.id)}>补充资料</button> : null,
    action.allowed_commands.includes("acknowledge") && canResolve ? <button key={`${action.id}-ack`} type="button" className={detailStyles.panelAction} disabled={sectionProps.busyAction !== null} onClick={() => sectionProps.onResolve(action, "acknowledge")}>确认已处理</button> : null,
    action.allowed_commands.includes("dismiss") && canResolve ? <button key={`${action.id}-dismiss`} type="button" className={detailStyles.panelAction} disabled={sectionProps.busyAction !== null} onClick={() => sectionProps.onResolve(action, "dismiss")}>关闭行动</button> : null,
  ])}</div>;
}

function TradeReview({ deal, data, finding, check, state, sectionProps }: { deal: DealDetail; data: DeliveryCase; finding?: Finding; check?: components["schemas"]["TradeReviewItem"]["key"]; state: ReturnType<typeof useDeliveryCase>; sectionProps: SectionProps }) {
  const item = data.trade_reviews?.find(review => review.key === (finding?.check_key ?? check));
  const { session } = useSession();
  if (!item) return null;
  const canWrite = sectionProps.capabilities.includes("deal_write") && deal.allowed_commands.includes("edit");
  const canReview = canWrite && Boolean(session && (session.role === "owner" || session.user.id === data.trade_reviewer_id));
  return <div className={detailStyles.panelReview}><TradeEvidenceForm item={item} dealId={deal.id} revision={data.revision}
    canUpload={canWrite && sectionProps.capabilities.includes("evidence_upload")}
    canReview={canReview} onEvidence={sectionProps.onEvidence} onChange={result => state.setData(result)} inline /></div>;
}

function ScreeningApproval({ deal, data, finding, check: explicitCheck, state, sectionProps }: { deal: DealDetail; data: DeliveryCase; finding?: Finding; check?: components["schemas"]["ScreeningApproval"]["check"]; state: ReturnType<typeof useDeliveryCase>; sectionProps: SectionProps }) {
  const { session } = useSession();
  const entry = Object.entries(data.screening_tasks ?? {}).find(([label, check]) => check === (finding?.check_key ?? explicitCheck) || label === findingTitles[finding?.check_key ?? ""]);
  const alreadyReviewed = entry ? Boolean(data.screening_reviewed?.[entry[0]] ?? data.screening_reviewed?.[entry[1]]) : false;
  const canApprove = Boolean(entry && !alreadyReviewed && sectionProps.capabilities.includes("deal_write") && deal.allowed_commands.includes("edit") && session?.role === "owner");
  const screeningCheck = entry?.[1];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!entry || alreadyReviewed) return null;
  async function approve() {
    if (!canApprove || busy) return;
    setBusy(true);
    setError("");
    try {
      if (!screeningCheck) return;
      state.setData(await productApi.approveScreening(deal.id, { base_revision: data.revision, check: screeningCheck as components["schemas"]["ScreeningApproval"]["check"] }));
    } catch (reason) {
      setError(apiMessage(reason));
    } finally {
      setBusy(false);
    }
  }
  return <div className={detailStyles.panelActions}>
    {canApprove ? <Button type="button" tone="quiet" disabled={busy || sectionProps.busyAction !== null} onClick={() => void approve()}>{busy ? "正在保存…" : "批准继续"}</Button> : <span className={detailStyles.panelMeta}>等待工作区所有者作出筛查决定。</span>}
    {error ? <span className={detailStyles.panelMeta} role="alert">{error}</span> : null}
  </div>;
}

function RiskAcceptance({ deal, data, finding, state, sectionProps }: { deal: DealDetail; data: DeliveryCase; finding: Finding; state: ReturnType<typeof useDeliveryCase>; sectionProps: SectionProps }) {
  const { session } = useSession();
  const accepted = data.record.accepted_risks?.some(item => item.finding_id === finding.id);
  const canAccept = Boolean(data.waivable_risks?.[finding.id] && !accepted && sectionProps.capabilities.includes("deal_write") && deal.allowed_commands.includes("edit") && session?.role === "owner");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!data.waivable_risks?.[finding.id] || accepted) return null;
  async function accept(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get("reason") ?? "").trim();
    if (!canAccept || busy || !reason) return;
    setBusy(true);
    setError("");
    try {
      state.setData(await productApi.acceptDeliveryRisk(deal.id, { base_revision: data.revision, finding_id: finding.id, reason }));
    } catch (failure) {
      setError(apiMessage(failure));
    } finally {
      setBusy(false);
    }
  }
  if (!canAccept) return <p className={detailStyles.panelMeta}>等待工作区所有者记录风险决定。</p>;
  return <form className="grid gap-2" onSubmit={event => void accept(event)}>
    <label>说明批准继续的原因<textarea name="reason" className={fieldClass()} maxLength={500} rows={2} required /></label>
    <div><Button type="submit" disabled={busy || sectionProps.busyAction !== null}>{busy ? "正在保存…" : "接受风险并继续"}</Button></div>
    {error ? <p className={detailStyles.panelMeta} role="alert">{error}</p> : null}
  </form>;
}

function ReviewRow({ kind, entry, deal, data, state, sources, sectionProps, expanded, detailId, onToggle, guidance }: {
  kind: ReviewKind;
  entry: ReviewEntry;
  deal: DealDetail;
  data: DeliveryCase | null;
  state: ReturnType<typeof useDeliveryCase>;
  sources: EvidenceSource[];
  sectionProps: SectionProps;
  expanded: boolean;
  detailId: string;
  onToggle: () => void;
  guidance?: ReactNode;
}) {
  const appearance = sourceAppearance(entry.title, `${entry.source} ${entry.evidenceSource?.kind ?? ""}`, kind, entry.sourceKey);
  const evidence = kind === "evidence";
  const status = statusLabel(entry.finding ?? ({ status: "unresolved" } as Finding), entry.status === "clear", entry.status ?? "", kind);
  const sourceAreas = entry.sourceIds ? evidenceAreas(deal, entry.sourceIds).filter((area): area is keyof typeof areaLabels => area !== "evidence").map(area => areaLabels[area]).join(" · ") : "";
  return <article className={styles.row} data-kind={kind} data-expanded={expanded || undefined} data-provider={entry.provider} data-source-key={entry.evidenceSource?.key && evidence ? entry.evidenceSource.key : undefined} data-finding-id={evidence ? undefined : entry.finding?.id ?? entry.sourceKey} data-state={entry.status}>
    <button type="button" className={`${styles.rowToggle} ${evidence ? styles.evidenceToggle : ""}`} aria-expanded={expanded} aria-controls={detailId} onClick={onToggle}>
      <SourceMark appearance={appearance} />
      <span className={styles.rowLabel}><strong>{entry.title}</strong><small>{evidence ? [entry.evidenceSource?.kind, sourceAreas].filter(Boolean).join(" · ") : entry.source}</small></span>
      {evidence ? null : <span className={styles.rowStatus} data-pending={status === "待处理" || undefined}>{status}</span>}
      <span className={styles.chevron} aria-hidden="true"><Icon name="chevron" size={16} stroke={1.5} /></span>
    </button>
    <div id={detailId} className={styles.detail} hidden={!expanded}>
      {expanded ? <>
        {entry.result ? <p className={styles.result}>{entry.result}</p> : null}
        {guidance}
        {entry.finding?.comparison ? <dl className={styles.facts}><div><dt>要求</dt><dd>{entry.finding.comparison.required}{entry.finding.comparison.unit ? ` ${entry.finding.comparison.unit}` : ""}</dd></div><div><dt>已有结果</dt><dd>{entry.finding.comparison.observed ?? "未提供"}{entry.finding.comparison.unit ? ` ${entry.finding.comparison.unit}` : ""}</dd></div></dl> : null}
        {evidence ? entry.evidenceSource?.ids.map((id, index) => <InlineEvidenceRecord key={id} deal={deal} evidenceId={id} source={entry.evidenceSource} sectionProps={sectionProps} showDocumentActions={index === 0} />) : entry.finding ? kind === "risks" ? <VerificationDisclosure deal={deal} finding={entry.finding} sources={sources} sectionProps={sectionProps} /> : <FindingSources deal={deal} finding={entry.finding} sources={sources} sectionProps={sectionProps} /> : null}
        {data && entry.screeningCheck && !entry.finding ? <ScreeningApproval deal={deal} data={data} check={entry.screeningCheck} state={state} sectionProps={sectionProps} /> : null}
        {data && entry.tradeCheck && !entry.finding ? <TradeReview deal={deal} data={data} check={entry.tradeCheck} state={state} sectionProps={sectionProps} /> : null}
        {entry.finding && kind !== "evidence" ? <>
          <ActionControls deal={deal} finding={entry.finding} section={kind} sectionProps={sectionProps} />
          {data && (entry.finding.check_key === "counterparty_screening" || entry.finding.check_key === "counterparty_person_screening") ? <ScreeningApproval deal={deal} data={data} finding={entry.finding} state={state} sectionProps={sectionProps} /> : null}
          {data && (entry.finding.check_key === "market_export" || entry.finding.check_key === "market_import" || entry.finding.check_key === "counterparty_identity") ? <TradeReview deal={deal} data={data} finding={entry.finding} state={state} sectionProps={sectionProps} /> : null}
          {data && kind === "risks" ? <RiskAcceptance deal={deal} data={data} finding={entry.finding} state={state} sectionProps={sectionProps} /> : null}
        </> : null}
      </> : null}
    </div>
  </article>;
}

function ReviewGroup({ entries, kind, deal, data, state, sources, sectionProps, openIds, idPrefix, onToggle, evidenceGuidance }: {
  entries: ReviewEntry[];
  kind: ReviewKind;
  deal: DealDetail;
  data: DeliveryCase | null;
  state: ReturnType<typeof useDeliveryCase>;
  sources: EvidenceSource[];
  sectionProps: SectionProps;
  openIds: Set<string>;
  idPrefix: string;
  onToggle: (id: string) => void;
  evidenceGuidance?: TwinReviewProps["evidenceGuidance"];
}) {
  if (!entries.length) return <p className={detailStyles.panelMeta}>当前没有可显示的核验记录。</p>;
  return <div className={styles.list} data-panel-list={kind}>{entries.map((entry, index) => {
    const rowId = `${idPrefix}-${kind}-${entry.id}-${index}`;
    return <ReviewRow key={entry.id} kind={kind} entry={entry} deal={deal} data={data} state={state} sources={sources} sectionProps={sectionProps}
      guidance={evidenceGuidance && (entry.id === evidenceGuidance.id || entry.sourceKey === evidenceGuidance.id) ? evidenceGuidance.content : undefined}
      expanded={openIds.has(entry.id)} detailId={`${rowId}-detail`} onToggle={() => onToggle(entry.id)} />;
  })}</div>;
}

function findingEntries(deal: DealDetail, packet: QuotePacket | null | undefined, kind: Exclude<ReviewKind, "evidence">, sources: EvidenceSource[]) {
  return getAssessmentGroups(deal, packet, kind).all
    .filter(({ display }) => display.state !== "not_applicable")
    .map(({ finding, item, display }) => {
      const title = findingTitle(deal, finding, item);
      const source = evidenceSourceFor(sources, findingEvidenceIds(finding)[0] ?? "");
      const appearance = sourceAppearance(title, sourceLabel(source), kind, finding.check_key);
      return {
        id: finding.id,
        title,
        result: displayBusinessText(item?.explanation ?? finding.explanation) ?? "",
        source: sourceLabel(source),
        provider: appearance.provider,
        isFile: false,
        status: display.clean ? "clear" : display.state,
        sourceKey: finding.check_key,
        excerpt: finding.explanation,
        sourceIds: findingEvidenceIds(finding),
        finding,
        packetItem: item,
        evidenceSource: source,
      } satisfies ReviewEntry;
    });
}

function evidenceEntries(deal: DealDetail, sources: EvidenceSource[]) {
  return sources.map(source => {
    const appearance = sourceAppearance(source.title, source.kind, "evidence", source.kind);
    return {
      id: `source:${source.key}`,
      title: source.title,
      result: source.kind,
      source: source.kind,
      provider: appearance.provider,
      isFile: Boolean(source.document),
      status: source.document?.review_state === "pending" ? "pending" : "source",
      sourceKey: source.key,
      sourceIds: source.ids,
      evidenceSource: source,
    } satisfies ReviewEntry;
  });
}

export function TwinReview({ kind, deal, data, state, sectionProps, evidenceGuidance }: TwinReviewProps) {
  const idPrefix = useId().replace(/:/g, "");
  const sources = useEvidenceIndex(deal);
  const entries: ReviewEntry[] = kind === "evidence" ? evidenceEntries(deal, sources) : findingEntries(deal, data?.packet, kind, sources);
  if (kind === "risks" && data) for (const [title, check] of Object.entries(data.screening_tasks ?? {})) {
    if (!deal.findings.some(finding => finding.is_current && finding.check_key === check)) entries.push({ id:`screening:${check}`, title, result:"", source:"OpenSanctions", provider:"opensanctions", isFile:false, status:"needs_info", sourceKey:check, screeningCheck:check });
  }
  for (const [check, label] of [["market_export", "出口合规"], ["market_import", "进口合规"], ["counterparty_identity", "买方身份核实"]] as const) {
    const area = check === "counterparty_identity" ? "risks" : "compliance";
    if (kind === area && data?.blockers.includes(label) && !deal.findings.some(finding => finding.is_current && finding.check_key === check)) {
      entries.push({ id: `trade:${check}`, title: label, result: "等待本商机的核验资料。", source: "",
        provider: "document", isFile: false, status: "needs_info", sourceKey: check, tradeCheck: check });
    }
  }
  const [expanded, setExpanded] = useState<Set<string>>();
  const target = entries.find(entry => entry.id === sectionProps.initialFinding || entry.sourceKey === sectionProps.initialFinding);
  const openIds = expanded ?? new Set(target ? [target.id] : []);
  const ordered = kind === "evidence" ? entries : [...entries].sort((a, b) => Number(b.status === "flagged" || b.status === "needs_info") - Number(a.status === "flagged" || a.status === "needs_info"));
  const label = kind === "risks" ? "风险核验记录" : kind === "compliance" ? "合规核验记录" : "证据来源记录";
  return <div className={styles.preview} data-kind={kind} aria-label={label}>
    <ReviewGroup entries={ordered} kind={kind} deal={deal} data={data} state={state} sources={sources} sectionProps={sectionProps} openIds={openIds} idPrefix={idPrefix}
      evidenceGuidance={evidenceGuidance} onToggle={id => setExpanded(current => {
        const next = new Set(current ?? openIds);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
      })} />
  </div>;
}
