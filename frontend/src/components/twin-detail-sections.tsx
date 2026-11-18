"use client";

import { Button, Icon, StatusPill, findingLabel, findingTone, formatDate } from "@/components/ui";
import type { Action, Capability, DealDetail, Finding, Requirement } from "@/lib/product-api/types";

import styles from "./twin-detail-sections.module.css";

type TwinSectionName = "requirements" | "risks" | "evidence" | "actions" | "activity";

export type TwinSectionProps = {
  section: TwinSectionName;
  deal: DealDetail;
  busyAction: string | null;
  capabilities: Capability[];
  onEvidence: (id: string) => void;
  onDocument: (versionId: string) => void;
  onUpload: (actionId: string) => void;
  onResolve: (action: Action, command: "acknowledge" | "dismiss") => void;
  onReviewRequirement: (requirement: Requirement, decision: "accept" | "reject") => void;
  onRefresh: () => void;
  onShowReviews: () => void;
};

const sectionCopy: Record<TwinSectionName, { title: string }> = {
  requirements: { title: "要求与标准" },
  risks: { title: "风险与判断" },
  evidence: { title: "证据档案" },
  actions: { title: "下一步行动" },
  activity: { title: "活动记录" },
};

const findingKindLabels: Record<string, string> = {
  requirement: "要求核验",
  screening: "交易方筛查",
  identity: "身份核实",
  fit: "商业匹配",
  commercial: "商业条款",
};

const parseStateLabels: Record<string, string> = {
  pending: "等待解析",
  processing: "解析中",
  ready: "可引用",
  needs_review: "待复核",
  failed: "解析失败",
};

const actorLabels: Record<string, string> = {
  human: "成员",
  agent: "商机助手",
  system: "系统",
};

function applicabilityLabel(value: Requirement["applicability"]) {
  if (value === "applicable") return "适用";
  if (value === "unresolved") return "适用性待确认";
  return "不适用";
}

function applicabilityTone(value: Requirement["applicability"]) {
  if (value === "applicable") return "good" as const;
  if (value === "unresolved") return "warn" as const;
  return "muted" as const;
}

function reviewLabel(value: Requirement["review_status"]) {
  if (value === "accepted") return "已接受";
  if (value === "proposed") return "待复核";
  if (value === "rejected") return "已拒绝";
  return "已被替代";
}

function freshnessLabel(value: Finding["freshness"]) {
  if (value === "current") return "当前";
  if (value === "reassessment_pending") return "待重新评估";
  return "已过期";
}

function FindingPill({ finding }: { finding: Finding }) {
  const pending = finding.freshness !== "current" && finding.status !== "not_applicable";
  return <StatusPill tone={pending ? "warn" : findingTone(finding.status)}>{pending ? freshnessLabel(finding.freshness) : findingLabel(finding.status)}</StatusPill>;
}

function sourceLabel(index: number, total: number) {
  return total === 1 ? "查看来源" : `来源 ${index + 1}`;
}

function findingForRequirement(deal: DealDetail, requirementId: string) {
  return deal.findings.find((finding) => finding.requirement_id === requirementId);
}

function SourceButton({ id, label = "查看来源", onClick }: { id: string; label?: string; onClick: (id: string) => void }) {
  return <button type="button" className={styles.sourceButton} onClick={() => onClick(id)}><Icon name="quote" size={13} />{label}</button>;
}

function EmptySection({ icon, children }: { icon: string; children: string }) {
  return <div className={styles.empty}><Icon name={icon} size={19} /><p>{children}</p></div>;
}

export function TwinSection({ section, deal, busyAction, capabilities, onEvidence, onDocument, onUpload, onResolve, onReviewRequirement, onRefresh, onShowReviews }: TwinSectionProps) {
  const copy = sectionCopy[section];
  const claimsReady = deal.active_jobs.some((job) => job.status === "needs_review");
  const canReview = capabilities.includes("fact_review") && deal.allowed_commands.includes("review");
  const canRefresh = capabilities.includes("refresh") && deal.allowed_commands.includes("refresh");

  return <section className={`signal-panel motion-section ${styles.section}`} aria-labelledby={`${section}-heading`}>
    <div className={styles.heading}>
      <div className={styles.headingText}>
        <h2 id={`${section}-heading`} className={styles.title}>{copy.title}</h2>
      </div>
      {section === "risks" && canRefresh ? <button type="button" className={styles.headingAction} onClick={onRefresh}><Icon name="refresh" size={14} />请求重新评估</button> : null}
      {section === "actions" && claimsReady && canReview ? <button type="button" className={styles.headingAction} onClick={onShowReviews}><Icon name="shield" size={14} />打开事实复核</button> : null}
    </div>
    <div className={styles.divider} />
    <div className={styles.content}>
      {section === "requirements" ? <RequirementsSection deal={deal} busyAction={busyAction} capabilities={capabilities} onEvidence={onEvidence} onReview={onReviewRequirement} /> : null}
      {section === "risks" ? <RisksSection deal={deal} onEvidence={onEvidence} /> : null}
      {section === "evidence" ? <EvidenceSection deal={deal} onEvidence={onEvidence} onDocument={onDocument} /> : null}
      {section === "actions" ? <ActionsSection deal={deal} busyAction={busyAction} capabilities={capabilities} onUpload={onUpload} onResolve={onResolve} /> : null}
      {section === "activity" ? <ActivitySection deal={deal} /> : null}
    </div>
  </section>;
}

function RequirementsSection({ deal, busyAction, capabilities, onEvidence, onReview }: { deal: DealDetail; busyAction: string | null; capabilities: Capability[]; onEvidence: (id: string) => void; onReview: (requirement: Requirement, decision: "accept" | "reject") => void }) {
  const canReview = capabilities.includes("fact_review") && deal.allowed_commands.includes("review");

  if (!deal.requirements.length) return <EmptySection icon="quote">还没有结构化要求，识别到要求后会出现在这里。</EmptySection>;

  return <ol className={styles.list}>
    {deal.requirements.map((requirement, index) => {
      const finding = findingForRequirement(deal, requirement.id);
      const comparison = finding?.comparison;
      const isReviewable = canReview && requirement.review_status === "proposed";
      return <li key={requirement.id} className={styles.requirementRow}>
        <span className={styles.index} aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
        <div className={styles.rowBody}>
          <div className={styles.rowHeader}>
            <div className={styles.rowTitleGroup}>
              <h3 className={styles.rowTitle}>{requirement.label}</h3>
            </div>
            <div className={styles.statuses}>
              {requirement.applicability !== "applicable" ? <StatusPill tone={applicabilityTone(requirement.applicability)}>{applicabilityLabel(requirement.applicability)}</StatusPill> : null}
              {finding ? <FindingPill finding={finding} /> : null}
            </div>
          </div>
          <div className={styles.metaLine}>
            {requirement.jurisdiction ? <span>辖区 {requirement.jurisdiction}</span> : null}
            {requirement.review_status !== "accepted" ? <span>{reviewLabel(requirement.review_status)}</span> : null}
          </div>
          {comparison ? <div className={styles.measurement}><span>观测 {comparison.observed ?? "未提供"}{comparison.unit ? ` ${comparison.unit}` : ""}</span><span className={styles.measurementDivider}>/</span><span>要求 {comparison.required}{comparison.unit ? ` ${comparison.unit}` : ""}</span></div> : null}
          <div className={styles.rowFooter}>
            {requirement.clause_evidence_id ? <SourceButton id={requirement.clause_evidence_id} onClick={onEvidence} /> : <span className={styles.mutedNote}>暂未绑定来源</span>}
            {isReviewable ? <div className={styles.reviewControls}><Button className={styles.reviewButton} disabled={busyAction === requirement.id} onClick={() => onReview(requirement, "accept")}><Icon name="check" size={13} />接受要求</Button><Button tone="quiet" className={styles.reviewButton} disabled={busyAction === requirement.id} onClick={() => onReview(requirement, "reject")}>暂不接受</Button></div> : null}
          </div>
        </div>
      </li>;
    })}
  </ol>;
}

function RisksSection({ deal, onEvidence }: { deal: DealDetail; onEvidence: (id: string) => void }) {
  if (!deal.findings.length) return <EmptySection icon="warning">当前没有可展示的判断。</EmptySection>;

  return <div className={styles.list}>
    {deal.findings.map((finding) => {
      const label = finding.requirement_id ? deal.requirements.find((requirement) => requirement.id === finding.requirement_id)?.label : undefined;
      const evidenceIds = finding.evidence_ids ?? [];
      return <article key={finding.id} className={styles.riskRow}>
        <div className={styles.rowHeader}>
          <div className={styles.rowTitleGroup}><h3 className={styles.rowTitle}>{label ?? findingKindLabels[finding.kind] ?? "当前判断"}</h3></div>
          <div className={styles.statuses}><FindingPill finding={finding} /></div>
        </div>
        <p className={styles.explanation}>{finding.explanation}</p>
        {finding.comparison ? <div className={styles.measurement}><span>观测 {finding.comparison.observed ?? "未提供"}{finding.comparison.unit ? ` ${finding.comparison.unit}` : ""}</span><span className={styles.measurementDivider}>/</span><span>要求 {finding.comparison.required}{finding.comparison.unit ? ` ${finding.comparison.unit}` : ""}</span></div> : null}
        <div className={styles.rowFooter}><span className={styles.mutedNote}>{finding.valid_until ? `有效至 ${formatDate(finding.valid_until)}` : `评估于 ${formatDate(finding.evaluated_at)}`}</span><div className={styles.sourceList}>{evidenceIds.map((id, index) => <SourceButton key={id} id={id} label={sourceLabel(index, evidenceIds.length)} onClick={onEvidence} />)}</div></div>
      </article>;
    })}
  </div>;
}

function EvidenceSection({ deal, onEvidence, onDocument }: { deal: DealDetail; onEvidence: (id: string) => void; onDocument: (versionId: string) => void }) {
  const evidenceIds = Array.from(new Set(deal.findings.flatMap((finding) => finding.evidence_ids ?? [])));

  return <div className={styles.evidenceContent}>
    <div>
      <div className={styles.subheading}><h3>已连接文档</h3><span>{deal.documents.length}</span></div>
      {deal.documents.length ? <div className={styles.list}>{deal.documents.map((document) => {
        const version = document.latest_version;
        return <article key={document.id} className={styles.documentRow}>
          <div className={styles.documentIcon}><Icon name="file" size={17} /></div>
          <div className={styles.rowBody}>
            <div className={styles.rowHeader}><div className={styles.rowTitleGroup}><h4 className={styles.rowTitle}>{document.title}</h4><p className={styles.fileMeta}>{version.file_name} · v{version.version_no} · {parseStateLabels[version.parse_state] ?? version.parse_state}</p></div><button type="button" className={styles.openButton} onClick={() => onDocument(version.id)}><Icon name="external" size={13} />打开原文件</button></div>
          </div>
        </article>;
      })}</div> : <EmptySection icon="file">还没有文档，上传相关 PDF 后解析出的证据会进入这里。</EmptySection>}
    </div>
    <div>
      <div className={styles.subheading}><h3>当前被引用的来源</h3><span>{evidenceIds.length}</span></div>
      {evidenceIds.length ? <div className={styles.sourceArchive}>{evidenceIds.map((id, index) => <SourceButton key={id} id={id} label={sourceLabel(index, evidenceIds.length)} onClick={onEvidence} />)}</div> : <p className={styles.emptyInline}>当前判断没有绑定可见来源。</p>}
    </div>
  </div>;
}

function ActionsSection({ deal, busyAction, capabilities, onUpload, onResolve }: { deal: DealDetail; busyAction: string | null; capabilities: Capability[]; onUpload: (id: string) => void; onResolve: (action: Action, command: "acknowledge" | "dismiss") => void }) {
  const canUpload = capabilities.includes("evidence_upload") && deal.allowed_commands.includes("upload_evidence");
  const canResolve = capabilities.includes("deal_write");
  const openActions = deal.actions.filter((action) => action.state === "open");
  const completedActions = deal.actions.filter((action) => action.state !== "open");

  return <div className={styles.actionContent}>
    {openActions.length ? <div className={styles.list}>{openActions.map((action) => {
      const busy = busyAction === action.id;
      const hasUpload = action.allowed_commands.includes("supply_evidence");
      const hasAcknowledge = action.allowed_commands.includes("acknowledge");
      const hasDismiss = action.allowed_commands.includes("dismiss");
      return <article key={action.id} className={styles.actionRow}>
        <div className={`${styles.actionSignal} ${action.resolution_mode === "evidence" ? styles.actionSignalTeal : styles.actionSignalAmber}`}><Icon name={action.resolution_mode === "evidence" ? "upload" : "shield"} size={17} /></div>
        <div className={styles.rowBody}>
          <div className={styles.rowHeader}><div className={styles.rowTitleGroup}><span className={styles.typeLabel}>{action.resolution_mode === "evidence" ? "需要证据" : "需要确认"}</span><h3 className={styles.rowTitle}>{action.title}</h3></div><span className={styles.actionState}>待处理</span></div>
          <p className={styles.explanation}>{action.resolution_mode === "evidence" ? "上传后会生成一条待复核事实。" : "确认行动不会改变仍待确认的风险。"}</p>
          <div className={styles.actionControls}>
            {hasUpload && canUpload ? <button type="button" className={`${styles.actionButton} ${styles.primaryButton}`} disabled={busy} onClick={() => onUpload(action.id)}><Icon name="upload" size={14} />上传 PDF 证据</button> : null}
            {hasAcknowledge && canResolve ? <button type="button" className={styles.actionButton} disabled={busy} onClick={() => onResolve(action, "acknowledge")}><Icon name="check" size={14} />确认已处理</button> : null}
            {hasDismiss && canResolve ? <button type="button" className={styles.actionButton} disabled={busy} onClick={() => onResolve(action, "dismiss")}>关闭行动</button> : null}
            {hasUpload && !canUpload ? <span className={styles.permissionNote}>当前工作区没有上传权限</span> : null}
            {!hasUpload && !hasAcknowledge && !hasDismiss ? <span className={styles.permissionNote}>当前没有可执行命令</span> : null}
          </div>
        </div>
      </article>;
    })}</div> : <EmptySection icon="check">当前没有需要人工推进的开放行动。</EmptySection>}
    {completedActions.length ? <details className={styles.completedDetails}><summary><span>已处理行动</span><span className={styles.summaryCount}>{completedActions.length}</span></summary><div className={styles.completedList}>{completedActions.map((action) => <div key={action.id} className={styles.completedRow}><span>{action.title}</span><StatusPill tone={action.state === "completed" ? "good" : "muted"}>{action.state === "completed" ? "已完成" : "已关闭"}</StatusPill></div>)}</div></details> : null}
  </div>;
}

function ActivitySection({ deal }: { deal: DealDetail }) {
  if (!deal.activity.length) return <EmptySection icon="activity">还没有活动记录，Twin 的创建、证据和复核变化会显示在这里。</EmptySection>;

  return <div className={styles.timeline}>
    {deal.activity.map((activity) => <article key={activity.id} className={styles.activityRow}>
      <span className={styles.activityMarker} aria-hidden="true" />
      <div className={styles.activityBody}>
        <div className={styles.activityMeta}><span>版本 {activity.revision}</span><span>{formatDate(activity.occurred_at, true)}</span><span>{activity.actor_display_name ?? actorLabels[activity.actor_kind] ?? "记录者"}</span></div>
        <h3 className={styles.activityTitle}>{activity.summary}</h3>
      </div>
    </article>)}
  </div>;
}
