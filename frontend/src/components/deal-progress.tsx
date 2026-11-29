"use client";

import { useRef, useState } from "react";

import { Button, ErrorState, Icon, LoadingBlock, formatDate } from "@/components/ui";
import { activityDisplayTitle, displayActionText, displayBusinessText, type DealNextStep } from "@/lib/deal-presentation";
import type { Activity, DealDetail } from "@/lib/product-api/types";

import styles from "./deal-progress.module.css";

type Tone = "recorded" | "issue" | "success" | "lost";
type Milestone = { id: string; title: string; tone: Tone; activity?: Activity; decision?: string; evidenceIds?: string[] };
type Option = { title: string; context?: DealNextStep["context"] };

const milestones: Record<string, [string, Tone]> = {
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
  "delivery.deal_rejected": ["商机已结束", "lost"],
  "delivery.inspector_unavailable": ["验收安排受阻", "issue"],
  "delivery.remote_buyer_declined": ["买方拒绝远程验收", "issue"],
  "delivery.test_rescheduled": ["已重新安排验收", "recorded"],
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
  return { id: activity.id, title, tone: ["unresolved", "not_met", "stale"].includes(String(status)) ? "issue" : tone, activity };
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

function currentMilestone(deal: DealDetail, path: Milestone[]): Milestone | undefined {
  const latest = path.at(-1);
  if (deal.delivery_completed) return latest?.tone === "success" ? undefined : { id: "current", title: "已交付", tone: "success" };
  if (deal.commercial_stage === "lost") return latest?.tone === "lost" ? undefined : { id: "current", title: "商机已结束", tone: "lost" };
  if (deal.status === "archived") return { id: "current", title: "已归档", tone: "recorded" };
  const action = deal.actions.find(item => item.state === "open" && (item.resolution_mode === "evidence" || item.allowed_commands.includes("supply_evidence")));
  const finding = deal.findings.find(item => item.is_current && item.id === action?.finding_id && ["not_met", "unresolved", "stale"].includes(item.status))
    ?? deal.findings.find(item => item.is_current && ["not_met", "stale"].includes(item.status));
  const blocker = displayActionText(finding?.explanation ?? action?.title);
  if (!blocker || latest?.tone === "issue") return undefined;
  return { id: "current", title: "待核验", tone: "issue", decision: blocker, evidenceIds: finding?.evidence_ids };
}

function nextOptions(deal: DealDetail, latest: Milestone | undefined, nextStep: DealNextStep): Option[] {
  if (deal.status === "archived" || deal.commercial_stage === "lost" || deal.delivery_completed) return [];
  const next = { title: nextStep.text, context: nextStep.context };
  if (deal.commercial_stage === "won") return [next];
  if (latest?.tone === "issue") {
    return [next, { title: "停止推进" }];
  }
  return [next];
}

export function DealProgress({
  deal, items, loading, error, hasMore, nextStep, onRetry, onLoadMore, onEvidence, onOpenContext, children,
}: {
  deal: DealDetail;
  items: Activity[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  nextStep: DealNextStep;
  onRetry: () => void;
  onLoadMore: () => void;
  onEvidence: (id: string) => void;
  onOpenContext: (context: NonNullable<DealNextStep["context"]>) => void;
  children?: React.ReactNode;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const detailRef = useRef<HTMLElement>(null);
  const log = [...items].sort(chronological);
  const path = log.map(activity => fromActivity(activity, deal));
  const current = currentMilestone(deal, path);
  if (current) path.push(current);
  const latest = path.at(-1);
  const selected = path.find(node => node.id === selectedId) ?? latest;
  const options = nextOptions(deal, latest, nextStep);
  const refs = selected ? evidenceIds(selected, deal) : [];

  return <section aria-label="商机进展" className={styles.progress}>
    <div className={styles.header}>
      <h2>商机进展</h2>
      <ul className={styles.legend} aria-label="路径图例">
        <li><i className={styles.solid} />已走路径</li>
        <li><i className={styles.dashed} />可选路径</li>
        <li><i className={styles.issue} />问题节点</li>
      </ul>
    </div>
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
    {error ? <ErrorState message={error} onRetry={onRetry} /> : null}
    {loading && items.length === 0 ? <LoadingBlock lines={4} /> : <div className={styles.layout}>
      <div className={styles.route}>
        {hasMore ? <p className={styles.older}>更早进展见完整时间日志</p> : null}
        {path.length > 0 || options.length > 0 ? <ol className={styles.path} aria-label="进展路径" role="list">
          {path.map((node, index) => <li key={node.id} className={styles.step}>
            <button type="button" data-path="actual" data-tone={node.tone} aria-pressed={node.id === selected?.id} className={styles.node} onClick={() => {
              setSelectedId(node.id);
              if (window.matchMedia("(max-width: 720px)").matches) {
                window.requestAnimationFrame(() => detailRef.current?.scrollIntoView({ block: "nearest" }));
              }
            }}>
              <span className={styles.marker} aria-hidden="true" />
              <span>{node.title}</span>
            </button>
            {index === path.length - 1 && options.length ? <Branches options={options} onOpenContext={onOpenContext} /> : null}
          </li>)}
          {path.length === 0 && options.length ? <li><Branches options={options} onOpenContext={onOpenContext} /></li> : null}
        </ol> : <p className={styles.empty}>暂时没有进展记录。</p>}
      </div>
      {selected ? <section ref={detailRef} className={styles.detail} aria-label="节点详情">
        <p className={styles.label}>节点详情</p>
        <h3>{selected.title}</h3>
        <dl>
          <div><dt>时间</dt><dd>{selected.activity
            ? <time dateTime={selected.activity.occurred_at}>{formatDate(selected.activity.occurred_at, true)}</time>
            : "当前状态"}</dd></div>
          <div><dt>决策与说明</dt><dd>{decisionText(selected) ?? selected.title}</dd></div>
          <div><dt>关联证据</dt><dd>{refs.length > 0 ? refs.map((id, index) =>
            <button key={id} type="button" className={styles.evidence} onClick={() => onEvidence(id)}><Icon name="file" size={13} />查看证据 {index + 1}</button>)
            : "暂无关联证据"}</dd></div>
        </dl>
      </section> : null}
    </div>}
    {children}
  </section>;
}

function Branches({ options, onOpenContext }: { options: Option[]; onOpenContext: (context: NonNullable<DealNextStep["context"]>) => void }) {
  return <ul className={styles.branches} aria-label="可选路径" role="list">
    {options.map(({ title, context }) => <li key={title} data-path="possible" className={styles.option}>
      {context ? <button type="button" onClick={() => onOpenContext(context)}>{title}<Icon name="arrow" size={14} /></button> : <span>{title}</span>}
    </li>)}
  </ul>;
}
