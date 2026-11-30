"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";

import { Button, ErrorState, Icon, LoadingBlock, formatDate } from "@/components/ui";
import { activityDisplayTitle, displayBusinessText, type DealNextStep } from "@/lib/deal-presentation";
import { buildProgressTree, type ProgressNode, type ProgressTone } from "@/lib/deal-progress-tree";
import type { components } from "@/lib/generated/api";
import type { Activity, DealDetail } from "@/lib/product-api/types";

import styles from "./deal-progress.module.css";

type Schemas = components["schemas"];
type Milestone = ProgressNode;
type Edge = { from: string; to: string; branch: boolean; recorded?: boolean };

function branchEdges(node: ProgressNode): Edge[] {
  return (node.branches ?? []).flatMap(child => [
    { from: node.id, to: child.id, branch: true, recorded: child.recorded },
    ...branchEdges(child),
  ]);
}

function ProgressConnections({ path }: { path: ProgressNode[] }) {
  const svg = useRef<SVGSVGElement>(null);
  const edges = path.flatMap<Edge>((node, index) => {
    const prev = path[index - 1];
    const chosen = prev?.continuation ? prev.branches?.find(child => child.id === prev.continuation) : undefined;
    const nextAt = node.activity?.occurred_at ?? node.at;
    const continuesChoice = chosen && (!nextAt || !chosen.at || Date.parse(chosen.at) <= Date.parse(nextAt));
    return [
      ...(prev ? [{ from: continuesChoice ? chosen.id : prev.id, to: node.id, branch: Boolean(continuesChoice), recorded: node.recorded }] : []),
      ...branchEdges(node),
    ];
  });

  useLayoutEffect(() => {
    const layer = svg.current;
    const root = layer?.parentElement;
    if (!layer || !root) return;
    const buttons = new Map(Array.from(root.querySelectorAll<HTMLElement>("[data-progress-id]"))
      .map(button => [button.dataset.progressId, button]));
    const lines = root.querySelectorAll<SVGPathElement>("[data-progress-edge]");
    const measure = () => {
      const bounds = layer.getBoundingClientRect();
      const positions = new Map(Array.from(buttons, ([id, button]) => {
        const marker = button.querySelector("[data-progress-dot]")!.getBoundingClientRect();
        return [id, { x: marker.x + marker.width / 2 - bounds.x, y: marker.y + marker.height / 2 - bounds.y,
          bottom: button.getBoundingClientRect().bottom - bounds.y }];
      }));
      lines.forEach((line, index) => {
        const edge = edges[index];
        const start = positions.get(edge.from);
        const end = positions.get(edge.to);
        if (!start || !end) return;
        if (!edge.branch) {
          line.setAttribute("d", `M ${start.x} ${start.bottom} L ${end.x} ${end.y}`);
          return;
        }
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        line.setAttribute("d", `M ${start.x} ${start.y} C ${start.x + dx * .52} ${start.y + dy * .16}, ${end.x} ${start.y + dy * .52}, ${end.x} ${end.y}`);
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    buttons.forEach(button => observer.observe(button));
    return () => observer.disconnect();
  });

  return <svg ref={svg} className={styles.connections} aria-hidden="true">
    {edges.map(({ from, to, branch, recorded }) => <path key={JSON.stringify([from, to])}
      className={!recorded && (branch || to === "next") ? styles.forkLine : styles.trunkLine} data-progress-edge
      data-from={from} data-to={to} data-branch={branch} data-recorded={recorded || undefined} />)}
  </svg>;
}

const milestones: Record<string, [string, ProgressTone]> = {
  "deal.opened": ["创建商机", "recorded"],
  "deal.enquiry_assessed": ["记录询盘评估", "recorded"],
  "fixture.case_created": ["创建商机", "recorded"],
  "enquiry.purchase_schedule": ["采购明细已记录", "recorded"],
  "evidence.uploaded": ["已添加资料", "recorded"],
  "evidence.needs_review": ["证据待复核", "issue"],
  "evidence.accepted": ["采纳证据", "recorded"],
  "evidence.rejected": ["拒绝证据", "issue"],
  "evidence.expired": ["证据已过期", "issue"],
  "source.changed": ["来源更新", "issue"],
  "requirement.proposed": ["买方要求待复核", "issue"],
  "requirement.accept": ["接受买方要求", "recorded"],
  "requirement.correct": ["修订并接受买方要求", "recorded"],
  "requirement.reject": ["拒绝买方要求提案", "issue"],
  "requirement.retire": ["停用买方要求", "recorded"],
  "requirement.revised": ["修订买方要求", "recorded"],
  "trade.accepted": ["采纳贸易合规凭证", "recorded"],
  "trade.rejected": ["退回贸易合规凭证", "issue"],
  "delivery.risk_accepted": ["接受风险", "recorded"],
  "delivery.screening_approved": ["批准继续处理", "recorded"],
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

const logOnly = new Set(["deal.enquiry_assessed"]);

const actorLabels = { human: "工作区成员", agent: "商机助手", system: "系统" };

function chronological(left: Activity, right: Activity) {
  return Date.parse(left.occurred_at) - Date.parse(right.occurred_at) ||
    left.revision - right.revision || left.sequence - right.sequence || left.id.localeCompare(right.id);
}

function fromActivity(activity: Activity, deal: DealDetail): Milestone {
  const [title, tone] = milestones[activity.kind] ?? [activityDisplayTitle(activity), "recorded"];
  const status = activity.payload?.finding_status ?? activity.payload?.status;
  const file = deal.documents.find(document => document.id === activity.payload?.evidence_id || document.id === activity.payload?.document_id);
  const label = typeof activity.payload?.filename === "string" ? activity.payload.filename : file?.title;
  const documentStep = label && ["evidence.uploaded", "evidence.needs_review", "evidence.accepted", "evidence.rejected", "trade.accepted", "trade.rejected"].includes(activity.kind);
  return { id: activity.id, title: documentStep ? `${title} · ${label}` : title, recorded: true,
    tone: ["unresolved", "not_met", "stale"].includes(String(status)) ? "issue" : tone, activity };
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
  const path = buildProgressTree(deal, log.filter(activity => Object.hasOwn(milestones, activity.kind) && !logOnly.has(activity.kind))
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
      <li><i className={styles.dashed} />备选行动</li>
      <li><i className={styles.issue} />问题节点</li>
    </ul>
    {error ? <ErrorState message={error} onRetry={onRetry} /> : null}
    {loading && items.length === 0 ? <LoadingBlock lines={4} /> : <div className={styles.route}>
      <ProgressConnections path={path} />
      {path.length > 0 ? <ol className={styles.path} aria-label="进展路径" role="list">
        {path.map(node => {
          const expanded = node.id === selectedId;
          const selectedInRow = selected && flatten(node).includes(selected);
          return <li key={node.id} className={styles.step}>
            <button type="button" data-path={node.recorded ? "actual" : "possible"} data-tone={node.tone} data-progress-id={node.id}
              aria-label={node.title} aria-describedby={`${detailId}-hint-${node.id}`}
              aria-expanded={expanded} aria-controls={expanded ? detailId : undefined}
              className={styles.node} onClick={event => select(node.id, event.currentTarget)}>
              <span className={styles.marker} data-progress-dot aria-hidden="true" />
              <NodeLabel node={node} hintId={`${detailId}-hint-${node.id}`} />
            </button>
            {node.branches?.length ? <Branches options={node.branches} selectedId={selectedId} detailId={detailId} onSelect={select} /> : null}
            {selectedInRow ? <NodeDetails
              node={selected} deal={deal} id={detailId} onEvidence={onEvidence} onOpenContext={onOpenContext}
              onClose={() => { setSelectedId(null); selectedButton.current?.focus(); }}
            /> : null}
          </li>;
        })}
      </ol> : <p className={styles.empty}>暂时没有进展记录。</p>}
    </div>}
    {hasMore ? <div className={styles.loadMore}><Button tone="quiet" disabled={loading} onClick={onLoadMore}>{loading ? "正在读取…" : "加载更早记录"}</Button></div> : null}
    <details className={styles.log}>
      <summary>完整时间日志</summary>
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
      {node.historical ? <div><dt>类型</dt><dd>备选行动，仅供回顾</dd></div>
      : <div><dt>时间</dt><dd>{node.activity
        ? <time dateTime={node.activity.occurred_at}>{formatDate(node.activity.occurred_at, true)}</time>
        : node.at ? <time dateTime={node.at}>{formatDate(node.at, true)}</time> : "当前状态"}</dd></div>}
      <div><dt>决策与说明</dt><dd>{decisionText(node) ?? node.title}</dd></div>
      {refs.length > 0 ? <div><dt>关联证据</dt><dd>{refs.map((evidenceId, index) =>
        <button key={evidenceId} type="button" className={styles.evidence} onClick={() => onEvidence(evidenceId)}><Icon name="file" size={13} />查看证据 {index + 1}</button>)}</dd></div> : null}
    </dl>
    {node.context ? <Button tone="quiet" onClick={() => { if (node.context) onOpenContext(node.context); }}>打开相关页面</Button> : null}
  </section>;
}

function NodeLabel({ node, hintId }: { node: Milestone; hintId: string }) {
  const detail = decisionText(node) ?? (node.recorded ? "已记录。" : "等待确认。");
  return <>
    <span className={styles.nodeLabel}>{node.title}</span>
    <span id={hintId} role="tooltip" className={styles.nodeHint}>{detail === node.title && node.recorded ? "已记录。" : detail}</span>
  </>;
}

function Branches({ options, selectedId, detailId, onSelect, nested = false }: {
  options: ProgressNode[];
  selectedId: string | null;
  detailId: string;
  onSelect: (id: string, button: HTMLButtonElement) => void;
  nested?: boolean;
}) {
  const renderNode = (node: ProgressNode) => <li key={node.id} className={styles.option}>
    <button type="button" data-path={node.recorded ? "observed" : node.historical ? "historical" : "possible"} data-tone={node.tone}
      data-progress-id={node.id} aria-label={node.title}
      aria-describedby={`${detailId}-hint-${node.id}`} aria-expanded={node.id === selectedId} aria-controls={node.id === selectedId ? detailId : undefined}
      onClick={event => onSelect(node.id, event.currentTarget)}>
      <i className={styles.marker} data-progress-dot aria-hidden="true" />
      <NodeLabel node={node} hintId={`${detailId}-hint-${node.id}`} />
    </button>
    {node.branches?.length ? <Branches options={node.branches} selectedId={selectedId} detailId={detailId}
      onSelect={onSelect} nested /> : null}
  </li>;

  if (nested) return <ul className={styles.subbranches} aria-label="下级分支" role="list">
    {options.map(renderNode)}
  </ul>;

  const middle = Math.floor(options.length / 2);
  return <div className={styles.fork}>
    <ul className={styles.branches} aria-label="左侧分支" role="list">{options.slice(0, middle).map(renderNode)}</ul>
    <ul className={styles.branches} aria-label="右侧分支" role="list">{options.slice(middle).map(renderNode)}</ul>
  </div>;
}
