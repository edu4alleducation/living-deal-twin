"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { useSession } from "@/components/app-shell";
import { QuoteApprovalHistory } from "@/components/quote-approval-history";
import { Button, ErrorState, Icon, LoadingBlock, formatDate } from "@/components/ui";
import { activityDisplayTitle, displayBusinessText, type DealNextStep } from "@/lib/deal-presentation";
import { buildProgressTree, currentTimelineStage, type ProgressNode, type ProgressTone } from "@/lib/deal-progress-tree";
import type { components } from "@/lib/generated/api";
import type { Activity, DealDetail } from "@/lib/product-api/types";
import { productApi } from "@/lib/product-api/client";

import styles from "./deal-progress.module.css";
import frameStyles from "./twin-card-frame.module.css";

type Schemas = components["schemas"];
type Milestone = ProgressNode & { groupedActivities?: Activity[]; fullTitle?: string };
type Edge = { from: string; to: string; branch: boolean; recorded?: boolean };
type TimelineGroup = { id: string; nodes: Milestone[]; at?: string; minute?: string };
type AuditGroup = { id: string; items: Activity[]; at: string; minute: string };

function branchEdges(node: ProgressNode): Edge[] {
  return (node.branches ?? []).flatMap(child => [
    { from: node.id, to: child.id, branch: true, recorded: child.recorded },
    ...branchEdges(child),
  ]);
}

function ProgressConnections({ path, groups }: { path: ProgressNode[]; groups: TimelineGroup[] }) {
  const svg = useRef<SVGSVGElement>(null);
  const groupByNodeId = new Map(groups.flatMap(group => group.nodes.map(node => [node.id, group.id] as const)));
  const groupFirstId = new Map(groups.map(group => [group.id, group.nodes[0].id] as const));
  const edges = path.flatMap<Edge>((node, index) => {
    const next = path[index + 1];
    const trunk = next && groupByNodeId.get(node.id) !== groupByNodeId.get(next.id)
      ? [{
        from: groupFirstId.get(groupByNodeId.get(node.id) ?? "") ?? node.id,
        to: groupFirstId.get(groupByNodeId.get(next.id) ?? "") ?? next.id,
        branch: false,
        recorded: next.recorded,
      }]
      : [];
    return [...trunk, ...branchEdges(node)];
  });

  useLayoutEffect(() => {
    const layer = svg.current;
    const root = layer?.parentElement;
    if (!layer || !root) return;
    const buttons = new Map(Array.from(root.querySelectorAll<HTMLElement>("[data-progress-id]")).map(button => [button.dataset.progressId, button]));
    const lines = root.querySelectorAll<SVGPathElement>("[data-progress-edge]");
    const measure = () => {
      // Marker rectangles include CSS zoom; SVG paths use their local coordinates.
      const transform = layer.getScreenCTM()?.inverse();
      if (!transform) return;
      const positions = new Map(Array.from(buttons, ([id, button]) => {
        const marker = button.querySelector<HTMLElement>("[data-progress-dot]");
        if (!marker) return [id, null] as const;
        const markerBounds = marker.getBoundingClientRect();
        const parentBounds = button.closest<HTMLElement>("[data-progress-body]")?.getBoundingClientRect()
          ?? button.getBoundingClientRect();
        const center = new DOMPoint(markerBounds.x + markerBounds.width / 2, markerBounds.y + markerBounds.height / 2).matrixTransform(transform);
        const bottom = new DOMPoint(0, parentBounds.bottom).matrixTransform(transform);
        return [id, { x: center.x, y: center.y, bottom: bottom.y }] as const;
      }).filter((entry): entry is [string | undefined, { x: number; y: number; bottom: number }] => Boolean(entry[0] && entry[1])));
      lines.forEach((line, index) => {
        const edge = edges[index];
        const start = positions.get(edge.from);
        const end = positions.get(edge.to);
        if (!start || !end) return;
        if (!edge.branch) {
          line.setAttribute("d", `M ${start.x} ${start.y} L ${end.x} ${end.y}`);
          return;
        }
        const railY = Math.max(start.bottom + 16, end.y - 46);
        line.setAttribute("d", `M ${start.x} ${start.y} V ${railY} H ${end.x} V ${end.y}`);
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    buttons.forEach(button => observer.observe(button));
    return () => observer.disconnect();
  });

  return <svg ref={svg} className={styles.connections} aria-hidden="true">
    {edges.map(({ from, to, branch, recorded }, index) => <path key={`${from}:${to}:${index}`}
      className={branch || !recorded ? styles.forkLine : styles.trunkLine} data-progress-edge
      data-from={from} data-to={to} data-branch={branch || undefined} data-recorded={recorded || undefined} />)}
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
  "trade.identity_verified": ["已核实交易方身份", "recorded"],
  "delivery.risk_accepted": ["接受风险", "recorded"],
  "delivery.screening_approved": ["批准继续处理", "recorded"],
  "delivery.quotation_checks_verified": ["已确认核验结果", "recorded"],
  "delivery.sales_quote_drafted": ["已保存报价草稿", "recorded"],
  "delivery.sales_quote_issued": ["已批准报价版本", "recorded"],
  "delivery.quote_approved": ["报价已批准", "recorded"],
  "delivery.buyer_confirmed": ["买方确认订单", "recorded"],
  "delivery.inputs_updated": ["确认交付条件", "recorded"],
  "delivery.actual_recorded": ["实际进度已记录", "recorded"],
  "delivery.deal_rejected": ["商机已结束", "lost"],
  "delivery.inspector_unavailable": ["买方验收员无法到场", "issue"],
  "delivery.remote_buyer_declined": ["买方拒绝视频验收", "issue"],
  "delivery.test_rescheduled": ["已重新安排验收", "recorded"],
  "delivery.remote_buyer_confirmed": ["买方同意视频验收", "recorded"],
  "delivery.remote_qa_confirmed": ["质检确认视频与档期", "recorded"],
  "delivery.onsite_restored": ["恢复现场验收", "recorded"],
  "delivery.completed": ["已交付", "success"],
  "delivery.delivery_completed": ["已交付", "success"],
};

const genericActorNames = new Set(["商机助手", "系统", "工作区成员", "智能助手", "团队成员", "知球演示"]);
const timelineDateFormat = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  timeZone: "Asia/Shanghai",
});
const timelineMinuteFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  timeZone: "Asia/Shanghai",
});
function timelineDate(value: string) {
  const parts = Object.fromEntries(timelineDateFormat.formatToParts(new Date(value)).map(part => [part.type, part.value]));
  return `${parts.month}月${parts.day}日 ${parts.hour}:${parts.minute}`;
}

function timelineMinute(value: string) {
  const parts = Object.fromEntries(timelineMinuteFormat.formatToParts(new Date(value)).map(part => [part.type, part.value]));
  if (!parts.year || !parts.month || !parts.day || !parts.hour || !parts.minute) return null;
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

function nodeTimestamp(node: ProgressNode) {
  return node.activity?.occurred_at ?? node.at;
}

function groupProgressPath(path: ProgressNode[]): TimelineGroup[] {
  const groups: TimelineGroup[] = [];
  path.forEach(node => {
    const at = nodeTimestamp(node);
    const minute = node.recorded && !node.isNextStep && at ? timelineMinute(at) : null;
    const previous = groups.at(-1);
    if (minute && previous?.minute === minute) {
      previous.nodes.push(node);
      return;
    }
    groups.push({ id: `group:${node.id}`, nodes: [node], at, minute: minute ?? undefined });
  });
  return groups;
}

function groupAuditLog(items: Activity[]): AuditGroup[] {
  const groups: AuditGroup[] = [];
  items.forEach(activity => {
    const minute = timelineMinute(activity.occurred_at);
    const previous = groups.at(-1);
    if (minute && previous?.minute === minute) {
      previous.items.push(activity);
      return;
    }
    groups.push({ id: `audit:${activity.id}`, items: [activity], at: activity.occurred_at, minute: minute ?? "" });
  });
  return groups;
}

function uniqueActivities(items: Activity[]) {
  const seen = new Set<string>();
  return items.filter(activity => {
    if (seen.has(activity.id)) return false;
    seen.add(activity.id);
    return true;
  });
}

const tradeCheckLabels: Record<string, string> = {
  market_export: "出口市场",
  market_import: "进口市场",
  counterparty_identity: "交易方身份",
  identity_verified: "交易方身份",
};

function activityTitle(activity: Activity, deal: DealDetail, fallback: string) {
  const payload = activity.payload ?? {};
  if (["requirement.accept", "requirement.correct", "requirement.reject"].includes(activity.kind)) {
    const requirementId = typeof payload.requirement_id === "string" ? payload.requirement_id : null;
    const requirement = requirementId ? deal.requirements.find(item => item.id === requirementId) : undefined;
    const storedSummary = typeof payload.summary === "string" ? displayBusinessText(payload.summary) : null;
    const subject = requirement?.label ?? storedSummary;
    if (subject && subject !== fallback && subject !== activity.kind && !subject.includes(fallback)) return `${fallback} · ${subject}`;
  }
  if (["trade.accepted", "trade.rejected", "trade.identity_verified"].includes(activity.kind)) {
    const checkKey = typeof payload.check_key === "string" ? payload.check_key.trim() : "";
    const label = tradeCheckLabels[checkKey] ?? checkKey;
    if (activity.kind === "trade.identity_verified") return label ? `已核实${label}` : fallback;
    if (label) {
      return activity.kind === "trade.accepted" ? `采纳${label}合规凭证` : `退回${label}合规凭证`;
    }
  }
  return fallback;
}

function chronological(left: Activity, right: Activity) {
  return Date.parse(left.occurred_at) - Date.parse(right.occurred_at) ||
    left.revision - right.revision || left.sequence - right.sequence || left.id.localeCompare(right.id);
}

function displayActor(activity: Activity | undefined, actorName?: string) {
  const name = activity?.actor_display_name?.trim() || actorName?.trim();
  return name && !genericActorNames.has(name) ? name : null;
}

function compactTimelineTitle(title: string) {
  return title
    .replace(/^修订并接受买方要求/, "修订要求")
    .replace(/^接受买方要求/, "确认要求")
    .replace(/^采纳(出口|进口)市场合规凭证/, "采纳$1凭证")
    .replace(/^退回(出口|进口)市场合规凭证/, "退回$1凭证")
    .replace(/^采纳贸易合规凭证/, "采纳合规凭证")
    .replace(/^提交(出口|进口)合规资料/, "上传$1资料")
    .replace(/^提交买方身份核实资料/, "上传身份资料")
    .replace(/^采购明细已记录$/, "记录采购明细")
    .replace(/^商机记录已更新$/, "更新商机")
    .replace(/\s*·\s*[^·\n]+\.pdf$/i, "");
}

function fromActivity(activity: Activity, deal: DealDetail): Milestone {
  const [baseTitle, tone] = milestones[activity.kind] ?? [activityDisplayTitle(activity), "recorded"];
  const title = activityTitle(activity, deal, baseTitle);
  const status = activity.payload?.finding_status ?? activity.payload?.status;
  const file = deal.documents.find(document => document.id === activity.payload?.evidence_id || document.id === activity.payload?.document_id);
  const label = typeof activity.payload?.filename === "string" ? activity.payload.filename : file?.title;
  const documentStep = label && ["evidence.uploaded", "evidence.needs_review", "evidence.accepted", "evidence.rejected", "trade.accepted", "trade.rejected"].includes(activity.kind);
  const fullTitle = documentStep ? `${title} · ${label}` : title;
  return { id: activity.id, title: compactTimelineTitle(fullTitle), fullTitle, recorded: true,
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
  const genericTitle = milestones[activity.kind]?.[0] ?? activityDisplayTitle(activity);
  const normalize = (value: string) => value.replace(/[\s。！？!?,，、·]/g, "");
  for (const value of [activity.payload?.reason, activity.payload?.review_reason, activity.payload?.summary, activity.summary]) {
    if (typeof value !== "string" || value === activity.kind || value === node.title) continue;
    const text = displayBusinessText(value);
    if (text && normalize(text) !== normalize(genericTitle) && normalize(text) !== normalize(node.title)) return text;
  }
  return node.title;
}

function compactDecisionText(node: Milestone) {
  const original = decisionText(node);
  if (!original) return original;
  const text = original
    .replace(/^人工复核通过\s*·\s*/, "复核通过 · ")
    .replace(/^团队已记录买方接受\s*·\s*/, "")
    .replace(/^记录 (\d+) 项采购明细[。]?$/, "$1 项采购明细")
    .replace("已核对买方询盘中与供货型号、工况或随附资料相关的原文。", "已核对询盘原文")
    .replace("已收到买方要求的安装或操作手册", "已收到操作手册")
    .replace(/^按已确认时段完成现场验收/, "现场验收")
    .replace(/[。]$/, "");
  if (["已批准报价", "已更新交付条件", "已记录"].includes(text)) return null;
  // Keep the outcome and identifier here; the expanded record retains the full reason.
  if (text.startsWith("复核通过 · ")) return text.split(/\s*·\s*/).slice(0, 2).join(" · ");
  return text.split("。")[0];
}

export function DealProgress({
  deal, items, loading, error, hasMore, nextStep, delivery, order, onRetry, onLoadMore, onEvidence, onOpenContext,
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
  const { session } = useSession();
  const canInvestigate = session?.capabilities.includes("evidence_investigation");
  const [investigations, setInvestigations] = useState<Schemas["InvestigationRun"][]>([]);
  useEffect(() => {
    if (!canInvestigate) return;
    let active = true;
    const refresh = () => void productApi.getInvestigations(deal.id).then(result => {
      if (active) setInvestigations(result.enabled ? result.items : []);
    }).catch(() => undefined);
    refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [canInvestigate, deal.id]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const detailId = useId();
  const log = uniqueActivities(items).sort(chronological);
  const actorNames = Object.fromEntries(log.filter(item => item.actor_id && item.actor_display_name)
    .map(item => [item.actor_id!, item.actor_display_name!]));
  if (session) actorNames[session.user.id] = session.user.display_name;
  const path = buildProgressTree(deal, log.map(activity => fromActivity(activity, deal)), delivery, order, nextStep).map(node => ({ ...node, actorName: node.actorName ?? (session && node.actorId === session.user.id ? session.user.display_name : undefined) }));
  const groups = groupProgressPath(path);
  const currentStage = currentTimelineStage(path, deal, delivery, order);
  const visibleGroups = groups;
  const flatten = (node: Milestone): Milestone[] => [node, ...(node.branches ?? []).flatMap(flatten)];
  const selected = visibleGroups.flatMap(group => group.nodes.flatMap(flatten)).find(node => node.id === selectedId);
  const select = (id: string, button: HTMLButtonElement) => {
    selectedButton.current = button;
    setSelectedId(current => current === id ? null : id);
  };
  const renderNode = (node: Milestone, group: TimelineGroup, primary: boolean) => {
    const expanded = node.id === selectedId;
    const selectedInNode = selected && flatten(node).includes(selected);
    const currentGroup = primary && group.nodes.some(item => item.id === currentStage?.nodeId);
    const interactive = node.activity?.kind === "delivery.quote_approved" || node.id === "quote"
      || evidenceIds(node, deal).length > 1 || Boolean(node.fullTitle && node.fullTitle !== node.title)
      || compactDecisionText(node) !== decisionText(node);
    const NodeTag = interactive ? "button" : "div";
    return <div key={node.id} className={styles.timelineEvent} data-activity-id={node.activity?.id} data-activity-kind={node.activity?.kind} data-tone={node.tone}>
      <div className={styles.timelineBody} data-progress-body>
        <NodeTag type={interactive ? "button" : undefined} data-path={node.isNextStep ? "next" : node.recorded ? "actual" : "possible"}
          data-tone={node.tone}
          aria-current={currentGroup ? "step" : undefined}
          data-current-stage={currentGroup ? currentStage?.hasIssue ? "issue" : "healthy" : undefined}
          data-progress-id={node.id} data-progress-group={group.id} aria-label={node.title}
          title={interactive ? "展开完整记录" : undefined}
          aria-expanded={interactive ? expanded : undefined} aria-controls={expanded ? detailId : undefined}
          className={`${styles.node} ${primary ? "" : styles.groupedNode}`} onClick={interactive ? event => select(node.id, event.currentTarget as HTMLButtonElement) : undefined}>
          <span className={styles.marker} data-progress-dot aria-hidden="true" />
          <NodeLabel node={node} expandable={interactive} expanded={expanded} />
        </NodeTag>
        <NodeSource node={node} deal={deal} onEvidence={onEvidence} />
      </div>
      {node.branches?.length ? <Branches options={node.branches} selectedId={selectedId} detailId={detailId} onSelect={select} /> : null}
      {selectedInNode ? <NodeDetails
        node={selected} deal={deal} delivery={delivery} record={order?.record} actorNames={actorNames} id={detailId} onEvidence={onEvidence} onOpenContext={onOpenContext}
        onClose={() => { setSelectedId(null); selectedButton.current?.focus(); }}
      /> : null}
    </div>;
  };

  return <section aria-label="商机进展" className={styles.progress}>
    {canInvestigate && investigations.length > 0 && <section aria-label="证据核查" className="space-y-2 rounded-lg border border-white/15 p-4">
      <h3 className="font-semibold">证据核查</h3>
      {investigations.map(run => <div key={run.id}>
        <strong>{run.goal}</strong> · {run.status === "waiting" ? "待补充" : run.status === "succeeded" ? "已完成" :
          run.status === "cancelled" ? "已取消" : run.status === "needs_review" ? "待复核" : "核查中"}
        {(run.question || run.outcome) && <p>{run.question || run.outcome}</p>}
      </div>)}
    </section>}
    {error ? <ErrorState message={error} onRetry={onRetry} /> : null}
    {loading && items.length === 0 ? <LoadingBlock lines={4} /> : <div className={frameStyles.frame}><div className={styles.route}>
      <ProgressConnections path={path} groups={groups} />
      {groups.length > 0 ? <ol className={styles.path} aria-label="时间日志" role="list">
        {visibleGroups.map(group => {
          const first = group.nodes[0];
          const at = group.at ?? (!first.isNextStep ? deal.updated_at : undefined);
          return <li key={group.id} className={styles.step} data-progress-group={group.id} data-timeline-group={group.id}>
            {first.isNextStep || !at ? <span className={styles.date} aria-hidden="true" /> : <time className={styles.date} dateTime={at}>
              {timelineDate(at)}
            </time>}
            <div className={styles.nodeArea}>
              {group.nodes.map((node, index) => renderNode(node, group, index === 0))}
            </div>
          </li>;
        })}
      </ol> : <p className={styles.empty}>暂时没有进展记录。</p>}
      {hasMore ? <div className={styles.loadMore}><Button tone="quiet" disabled={loading} onClick={onLoadMore}>{loading ? "正在读取…" : "加载更早记录"}</Button></div> : null}
    </div></div>}
  </section>;
}

function NodeDetails({ node, deal, delivery, record, actorNames, id, onEvidence, onClose }: {
  node: Milestone;
  deal: DealDetail;
  delivery: Schemas["DeliveryCase"] | null;
  record?: Schemas["DeliveryRecord"];
  actorNames: Record<string, string>;
  id: string;
  onEvidence: (id: string) => void;
  onOpenContext: (context: NonNullable<DealNextStep["context"]>) => void;
  onClose: () => void;
}) {
  const refs = evidenceIds(node, deal);
  const fullText = decisionText(node);
  return <section id={id} className={styles.detail} aria-label="节点详情">
    <div className={styles.detailHeader}>
      <h3>{node.title}</h3>
      <button type="button" aria-label="关闭节点详情" onClick={onClose}><Icon name="close" size={16} /></button>
    </div>
    <dl>
      {node.fullTitle && node.fullTitle !== node.title ? <div><dt>记录</dt><dd>{node.fullTitle}</dd></div> : null}
      {fullText && fullText !== node.title && fullText !== node.fullTitle ? <div><dt>说明</dt><dd>{fullText}</dd></div> : null}
      <div><dt>时间</dt><dd>{node.activity
        ? <time dateTime={node.activity.occurred_at}>{formatDate(node.activity.occurred_at, true)}</time>
        : node.at ? <time dateTime={node.at}>{formatDate(node.at, true)}</time> : "当前状态"}</dd></div>
      {refs.length > 0 ? <div><dt>关联证据</dt><dd>{refs.map((evidenceId, index) =>
        <button key={evidenceId} type="button" className={styles.evidence} onClick={() => onEvidence(evidenceId)}><Icon name="file" size={13} />查看证据 {index + 1}</button>)}</dd></div> : null}
    </dl>
    {node.activity?.kind === "delivery.quote_approved" || node.id === "quote" ? <QuoteApprovalHistory delivery={delivery} record={record} actorNames={actorNames} onEvidence={onEvidence} /> : null}
  </section>;
}

function NodeLabel({ node, expandable = false, expanded = false }: { node: Milestone; expandable?: boolean; expanded?: boolean }) {
  const detail = compactDecisionText(node);
  const normalize = (value: string) => value.replace(/[\s。！？!?,，、·]/g, "");
  const showDetail = Boolean(detail && normalize(detail) !== normalize(node.title) && detail !== "已记录。");
  const stateLabel = node.state === "pending" ? "待决策" : node.state === "resolved" ? "已解决" : null;
  const actor = displayActor(node.activity, node.actorName);
  return <span className={styles.nodeCopy} role={node.isNextStep ? "region" : undefined} aria-label={node.isNextStep ? "下一步" : undefined}>
    <span className={styles.nodeTitleLine}>
      <span className={styles.nodeLabel}>{node.title}</span>
      {stateLabel ? <span className={styles.stateLabel} data-state={node.state}>{stateLabel}</span> : null}
      {expandable ? <span className={styles.nodeChevron} data-expanded={expanded} aria-hidden="true"><Icon name="chevron" size={13} /></span> : null}
    </span>
    {showDetail ? <span className={styles.nodeMeta}>{detail}</span> : null}
    {node.attention ? <span className={styles.optionAttention}>{node.attention}</span> : null}
    {actor ? <span className={styles.nodeMeta}>{actor}</span> : null}
  </span>;
}

function NodeSource({ node, deal, onEvidence }: { node: Milestone; deal: DealDetail; onEvidence: (id: string) => void }) {
  const refs = evidenceIds(node, deal);
  const messageId = node.activity?.payload?.message_id;
  const source = node.activity?.payload?.source;
  const sourceType = messageId || source === "飞书" || source === "飞书消息" ? "飞书消息" : null;
  if (!sourceType && !refs.length && !node.sourceLabel) return null;
  return <div className={styles.source}>
    {sourceType ? <span>{sourceType}</span> : null}
    {refs.length ? <button type="button" onClick={() => onEvidence(refs[0])}>{node.sourceLabel ?? "查看原文"}</button> : node.sourceLabel ? <span>{node.sourceLabel}</span> : null}
  </div>;
}

function Branches({ options, selectedId, detailId, onSelect, nested = false }: {
  options: ProgressNode[];
  selectedId: string | null;
  detailId: string;
  onSelect: (id: string, button: HTMLButtonElement) => void;
  nested?: boolean;
}) {
  const renderNode = (node: ProgressNode) => <li key={node.id} className={styles.option}>
    <button type="button" data-path={node.recorded ? "observed" : "possible"} data-tone={node.tone}
      data-progress-id={node.id} aria-label={node.title}
      aria-expanded={node.id === selectedId} aria-controls={node.id === selectedId ? detailId : undefined}
      onClick={event => onSelect(node.id, event.currentTarget)} className={styles.optionButton}>
      <span className={styles.optionMarker} data-progress-dot aria-hidden="true" />
      <NodeLabel node={node} />
      {node.actionLabel ? <span className={styles.optionLink}>{node.actionLabel}</span> : null}
    </button>
    {node.branches?.length ? <Branches options={node.branches} selectedId={selectedId} detailId={detailId} onSelect={onSelect} nested /> : null}
  </li>;

  return <>
    {!nested ? <div className={styles.branchLegend}>实线：已发生&nbsp;&nbsp;·&nbsp;&nbsp;虚线：备选方案</div> : null}
    <div className={`${styles.fork} ${nested ? styles.nestedFork : ""}`}>
    {!nested ? <div className={styles.branchHeader}><span>可选下一步（待确认）</span></div> : null}
    <ul className={styles.branches} aria-label="备选行动" role="list">{options.map(renderNode)}</ul>
    </div>
  </>;
}

export function dedupeAndSortActivities(items: Activity[]) { return uniqueActivities(items).sort(chronological); }
export const groupActivitiesByMinute = (items: Activity[]) => groupAuditLog(dedupeAndSortActivities(items));
export const buildTimelineGroups = groupProgressPath;
export const displayTimelineActor = displayActor;
