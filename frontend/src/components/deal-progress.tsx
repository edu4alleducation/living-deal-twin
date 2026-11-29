"use client";

import { useId, useRef, useState } from "react";

import { Button, ErrorState, Icon, LoadingBlock, formatDate } from "@/components/ui";
import { activityDisplayTitle, displayBusinessText, type DealNextStep } from "@/lib/deal-presentation";
import { buildProgressTree, type ProgressNode, type ProgressTone } from "@/lib/deal-progress-tree";
import type { components } from "@/lib/generated/api";
import type { Activity, DealDetail } from "@/lib/product-api/types";

import styles from "./deal-progress.module.css";

type Schemas = components["schemas"];
type Milestone = ProgressNode;

const milestones: Record<string, [string, ProgressTone]> = {
  "deal.opened": ["创建商机", "recorded"],
  "deal.enquiry_assessed": ["记录询盘评估", "recorded"],
  "fixture.case_created": ["创建商机", "recorded"],
  "evidence.uploaded": ["上传证据", "recorded"],
  "evidence.needs_review": ["证据待复核", "issue"],
  "evidence.accepted": ["采纳证据", "recorded"],
  "evidence.rejected": ["拒绝证据", "issue"],
  "evidence.expired": ["证据已过期", "issue"],
  "source.changed": ["来源更新", "issue"],
  "requirement.proposed": ["买方要求待复核", "issue"],
  "requirement.revised": ["修订买方要求", "recorded"],
  "delivery.risk_accepted": ["接受风险", "recorded"],
  "delivery.quote_approved": ["批准报价", "recorded"],
  "delivery.buyer_confirmed": ["买方确认订单", "recorded"],
  "delivery.inputs_updated": ["确认交付条件", "recorded"],
  "delivery.deal_rejected": ["商机已结束", "lost"],
  "delivery.inspector_unavailable": ["验收安排受阻", "issue"],
  "delivery.remote_buyer_declined": ["买方拒绝远程验收", "issue"],
  "delivery.test_rescheduled": ["已重新安排验收", "recorded"],
  "delivery.remote_buyer_confirmed": ["买方接受远程验收", "recorded"],
  "delivery.remote_qa_confirmed": ["确认远程验收", "recorded"],
  "delivery.onsite_restored": ["恢复现场验收", "recorded"],
  "delivery.completed": ["已交付", "success"],
  "delivery.delivery_completed": ["已交付", "success"],
};

const actorLabels = { human: "工作区成员", agent: "商机助手", system: "系统" };

function chronological(left: Activity, right: Activity) {
  return Date.parse(left.occurred_at) - Date.parse(right.occurred_at) ||
    left.revision - right.revision || left.sequence - right.sequence || left.id.localeCompare(right.id);
}

function fromActivity(activity: Activity, deal: DealDetail): Milestone {
  const [title, tone] = milestones[activity.kind] ?? [activityDisplayTitle(activity), "recorded"];
  const status = activity.payload?.finding_status ?? activity.payload?.status ??
    deal.findings.find(row => row.id === activity.payload?.finding_id)?.status;
  return { id: activity.id, title, recorded: true, tone: ["unresolved", "not_met", "stale"].includes(String(status)) ? "issue" : tone, activity };
}

function evidenceIds(node: Milestone, deal: DealDetail) {
  const activity = node.activity;
  if (!activity) return node.evidenceIds ?? [];
  const payload = activity.payload ?? {};
  const findingIds = new Set([...(activity.changed_finding_ids ?? []), payload.finding_id]);
  const actionIds = new Set([...(activity.changed_action_ids ?? []), payload.action_id]);
  return Array.from(new Set([
    payload.evidence_id, payload.document_id, payload.clause_evidence_id, payload.source_evidence_id,
    ...(Array.isArray(payload.evidence_ids) ? payload.evidence_ids : []),
    ...deal.findings.filter(row => findingIds.has(row.id)).flatMap(row => row.evidence_ids),
    ...deal.actions.filter(row => actionIds.has(row.id)).map(row => row.completion_evidence_id),
  ].filter((value): value is string => typeof value === "string" && value.length > 0)));
}

function decisionText(node: Milestone) {
  if (!node.activity) return node.decision;
  const activity = node.activity;
  for (const value of [activity.payload?.reason, activity.payload?.review_reason, activity.payload?.summary, activity.summary]) {
    if (typeof value !== "string" || value === activity.kind || value === node.title) continue;
    const text = displayBusinessText(value);
    if (text) return text;
  }
  return node.title;
}

export function DealProgress({
  deal, items, loading, error, hasMore, nextStep, delivery, order, onRetry, onLoadMore, onEvidence, onOpenContext, children,
}: {
  deal: DealDetail;
  items: Activity[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  nextStep: DealNextStep;
  delivery: Schemas["DeliveryCase"] | null;
  order?: Schemas["ScheduledOrder"];
  onRetry: () => void;
  onLoadMore: () => void;
  onEvidence: (id: string) => void;
  onOpenContext: (context: NonNullable<DealNextStep["context"]>) => void;
  children?: React.ReactNode;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const detailId = useId();
  const log = [...items].sort(chronological);
  const path = buildProgressTree(deal, log.filter(activity => Object.hasOwn(milestones, activity.kind))
    .map(activity => fromActivity(activity, deal)), delivery, order, nextStep);
  const flatten = (node: ProgressNode): ProgressNode[] => [node, ...(node.branches ?? []).flatMap(flatten)];
  const selected = path.flatMap(flatten).find(node => node.id === selectedId);
  const select = (id: string, button: HTMLButtonElement) => {
    selectedButton.current = button;
    setSelectedId(current => current === id ? null : id);
  };

  return <section aria-label="商机进展" className={styles.progress}>
    <ul className={styles.legend} aria-label="路径图例">
      <li><i className={styles.solid} />已走路径</li>
      <li><i className={styles.dashed} />核验与备选分支</li>
      <li><i className={styles.issue} />问题节点</li>
    </ul>
    {error ? <ErrorState message={error} onRetry={onRetry} /> : null}
    {loading && items.length === 0 ? <LoadingBlock lines={4} /> : <div className={styles.route}>
      {path.length > 0 ? <ol className={styles.path} aria-label="进展路径" role="list">
        {path.map(node => {
          const expanded = node.id === selectedId;
          const selectedInRow = selected && flatten(node).includes(selected);
          return <li key={node.id} className={styles.step}>
            <button type="button" data-path="actual" data-tone={node.tone}
              aria-expanded={expanded} aria-controls={expanded ? detailId : undefined}
              className={styles.node} onClick={event => select(node.id, event.currentTarget)}>
              <span className={styles.marker} aria-hidden="true" />
              <span className={styles.nodeLabel}>{node.title}</span>
            </button>
            {node.branches?.length ? <Branches options={node.branches} selectedId={selectedId} onSelect={select} /> : null}
            {selectedInRow ? <NodeDetails
              node={selected} deal={deal} id={detailId} onEvidence={onEvidence} onOpenContext={onOpenContext}
              onClose={() => { setSelectedId(null); selectedButton.current?.focus(); }}
            /> : null}
          </li>;
        })}
      </ol> : <p className={styles.empty}>暂时没有进展记录。</p>}
    </div>}
    <details className={styles.log}>
      <summary>完整时间日志</summary>
      {hasMore ? <Button tone="quiet" disabled={loading} onClick={onLoadMore}>{loading ? "正在读取…" : "加载更早记录"}</Button> : null}
      {log.length > 0 ? <ol className={styles.logList} aria-label="时间日志" role="list">
        {log.map(activity => {
          const node = fromActivity(activity, deal);
          return <li key={activity.id}>
            <div><time dateTime={activity.occurred_at}>{formatDate(activity.occurred_at, true)}</time><span>版本 {activity.revision}</span><span>{activity.actor_display_name?.trim() || actorLabels[activity.actor_kind]}</span></div>
            <p>{decisionText(node)}</p>
          </li>;
        })}
      </ol> : <p className={styles.empty}>暂时没有时间日志。</p>}
    </details>
    {children}
  </section>;
}

function NodeDetails({ node, deal, id, onEvidence, onOpenContext, onClose }: {
  node: Milestone;
  deal: DealDetail;
  id: string;
  onEvidence: (id: string) => void;
  onOpenContext: (context: NonNullable<DealNextStep["context"]>) => void;
  onClose: () => void;
}) {
  const refs = evidenceIds(node, deal);
  return <section id={id} className={styles.detail} aria-label="节点详情">
    <div className={styles.detailHeader}>
      <h3>{node.title}</h3>
      <button type="button" aria-label="关闭节点详情" onClick={onClose}><Icon name="close" size={16} /></button>
    </div>
    <dl>
      <div><dt>时间</dt><dd>{node.activity
        ? <time dateTime={node.activity.occurred_at}>{formatDate(node.activity.occurred_at, true)}</time>
        : node.at ? <time dateTime={node.at}>{formatDate(node.at, true)}</time> : "当前状态"}</dd></div>
      <div><dt>决策与说明</dt><dd>{decisionText(node) ?? node.title}</dd></div>
      <div><dt>关联证据</dt><dd>{refs.length > 0 ? refs.map((evidenceId, index) =>
        <button key={evidenceId} type="button" className={styles.evidence} onClick={() => onEvidence(evidenceId)}><Icon name="file" size={13} />查看证据 {index + 1}</button>)
        : "暂无关联证据"}</dd></div>
    </dl>
    {node.context ? <Button tone="quiet" onClick={() => { if (node.context) onOpenContext(node.context); }}>打开相关页面</Button> : null}
  </section>;
}

function Branches({ options, selectedId, onSelect, nested = false }: {
  options: ProgressNode[];
  selectedId: string | null;
  onSelect: (id: string, button: HTMLButtonElement) => void;
  nested?: boolean;
}) {
  return <ul className={nested ? styles.subbranches : styles.branches} aria-label="可选路径与核验结果" role="list">
    {options.map(node => <li key={node.id} className={styles.option}>
      <button type="button" data-path={node.recorded ? "observed" : "possible"} data-tone={node.tone}
        aria-expanded={node.id === selectedId} onClick={event => onSelect(node.id, event.currentTarget)}>
        <i aria-hidden="true" />{node.title}
      </button>
      {node.branches?.length ? <Branches options={node.branches} selectedId={selectedId} onSelect={onSelect} nested /> : null}
    </li>)}
  </ul>;
}
