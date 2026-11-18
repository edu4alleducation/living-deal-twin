import Link from "next/link";

import type { DealDetail, Finding, Requirement } from "@/lib/product-api/types";

import styles from "./twin-overview.module.css";

type OverviewSection = "requirements" | "risks" | "evidence" | "actions";

type TwinOverviewProps = {
  deal: DealDetail;
  onSelect: (section: OverviewSection) => void;
  onNextAction: () => void;
};

type NodeTone = "teal" | "amber" | "muted" | "cyan";
type NodeIcon = "factory" | "building" | "target" | "requirements" | "evidence" | "risk";

const relationshipLabels: Record<string, string> = {
  manufacturer: "制造商",
  buyer: "买方",
  distributor: "经销伙伴",
  partner: "合作伙伴",
};

const recommendationTitles: Record<DealDetail["recommendation"]["state"], string> = {
  investigate: "先调查",
  clarify_and_prepare: "澄清后准备",
  ready_for_next_step: "准备下一步",
  deprioritise: "暂缓推进",
};

function isCurrentFinding(finding: Finding) {
  return finding.is_current;
}

function isSupportedFinding(finding: Finding) {
  return finding.status === "met" && finding.freshness === "current";
}

function isScreeningFinding(finding: Finding) {
  return finding.kind === "screening" || finding.check_key.toLowerCase().includes("screen");
}

function isProductFinding(finding: Finding) {
  const kind = finding.kind.toLowerCase();
  const checkKey = finding.check_key.toLowerCase();
  return !isScreeningFinding(finding)
    && (Boolean(finding.requirement_id) || kind === "fit" || kind === "product" || checkKey.includes("product") || checkKey.includes("model"));
}

function findingStatusLabel(finding: Finding | undefined) {
  if (!finding) return "未生成结论";
  if (finding.freshness !== "current") return "状态待更新";
  if (finding.status === "met") return "已满足";
  if (finding.status === "not_met") return "未满足";
  if (finding.status === "stale") return "状态已过期";
  if (finding.status === "not_applicable") return "不适用";
  return "待确认";
}

function requirementUnresolved(requirement: Requirement, findings: Finding[]) {
  if (requirement.applicability === "unresolved" || requirement.review_status !== "accepted") return true;
  const linkedFindings = findings.filter((finding) => finding.requirement_id === requirement.id);
  return linkedFindings.length === 0 || linkedFindings.some((finding) => !isSupportedFinding(finding));
}

function formatDeadline(value: string | null | undefined) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" }).format(date);
}

function NodeGlyph({ icon }: { icon: NodeIcon }) {
  if (icon === "factory") {
    return <svg viewBox="0 0 28 28" aria-hidden="true" className={styles.nodeGlyph}><path d="M4 23.5h20M6.5 23.5V11l6 3.2V10l6.3 3.2V7.5H22v16" /><path d="M9.5 18h1.5M15 18h1.5M20.5 18H22" /></svg>;
  }
  if (icon === "building") {
    return <svg viewBox="0 0 28 28" aria-hidden="true" className={styles.nodeGlyph}><path d="M6 24V5.5l9-2v20.5M15 24V9l7-1.5V24M9.5 9h1M9.5 13h1M9.5 17h1M18.5 13h1M18.5 17h1M4 24h20" /></svg>;
  }
  if (icon === "target") {
    return <svg viewBox="0 0 28 28" aria-hidden="true" className={styles.nodeGlyph}><circle cx="13" cy="15" r="8" /><circle cx="13" cy="15" r="3" /><path d="m18.5 9.5 5-5M18.5 4.5h5v5" /><path d="m13 15 5.5-5.5" /></svg>;
  }
  if (icon === "requirements") {
    return <svg viewBox="0 0 28 28" aria-hidden="true" className={styles.nodeGlyph}><path d="M7 3.5h10l4 4V24H7z" /><path d="M17 3.5v5h4M10 13h8M10 17h6M10 21h4" /></svg>;
  }
  if (icon === "evidence") {
    return <svg viewBox="0 0 28 28" aria-hidden="true" className={styles.nodeGlyph}><path d="m14 3 10 5-10 5L4 8zM4 13l10 5 10-5M4 18l10 5 10-5" /></svg>;
  }
  return <svg viewBox="0 0 28 28" aria-hidden="true" className={styles.nodeGlyph}><path d="M14 3.5 23 7v6.2c0 5.1-3.5 9.4-9 11.3-5.5-1.9-9-6.2-9-11.3V7z" /><path d="M14 9v5.5M14 18.2v.1" /></svg>;
}

function NodeContent({
  icon,
  label,
  value,
  tone,
}: {
  icon: NodeIcon;
  label: string;
  value: string;
  tone: NodeTone;
}) {
  return <>
    <span className={`${styles.nodeIcon} ${styles[`tone${tone[0].toUpperCase()}${tone.slice(1)}`]}`}><NodeGlyph icon={icon} /></span>
    <span className={styles.nodeLabel}>{label}</span>
    <span className={`${styles.nodeValue} ${styles[`tone${tone[0].toUpperCase()}${tone.slice(1)}`]}`}>{value}</span>
  </>;
}

function GraphNode({
  icon,
  label,
  value,
  tone,
  className,
  href,
  onClick,
  actionLabel,
}: {
  icon: NodeIcon;
  label: string;
  value: string;
  tone: NodeTone;
  className: string;
  href?: string;
  onClick?: () => void;
  actionLabel?: string;
}) {
  const content = <NodeContent icon={icon} label={label} value={value} tone={tone} />;
  if (href) {
    return <Link href={href} className={`${styles.graphNode} ${styles[className]}`} aria-label={actionLabel ?? `${label}：${value}`}>{content}</Link>;
  }
  return <button type="button" className={`${styles.graphNode} ${styles[className]}`} onClick={onClick} aria-label={actionLabel ?? `${label}：${value}`}>{content}</button>;
}

function HandshakeGlyph() {
  return <svg viewBox="0 0 72 54" aria-hidden="true" className={styles.handshakeGlyph}>
    <path d="m9 22 11-8 12 4 8-4 13 8-6 7-8-4-7 8-8-7-7 4z" />
    <path d="m31 18 8 8 7-6M23 26l6 6M17 30l6 4M42 26l7 4" />
    <path d="m52 22 7-4 5 8-7 5z" />
  </svg>;
}

function CenterNode() {
  return <div className={styles.centerNode} aria-label="商机分身中心连接">
    <div className={styles.centerHalo} />
    <div className={styles.centerInner}>
      <HandshakeGlyph />
      <span className={styles.centerLabel}>商机分身</span>
      <span className={styles.centerEnglish}>DEAL TWIN</span>
    </div>
  </div>;
}

function EvidenceRow({
  label,
  value,
  tone,
  onClick,
  actionLabel,
}: {
  label: string;
  value: string;
  tone: NodeTone;
  onClick: () => void;
  actionLabel: string;
}) {
  return <button type="button" className={styles.evidenceRow} onClick={onClick} aria-label={actionLabel}>
    <span className={`${styles.rowMarker} ${styles[`tone${tone[0].toUpperCase()}${tone.slice(1)}`]}`} />
    <span className={styles.rowLabel}>{label}</span>
    <span className={styles.rowValue}>{value}</span>
    <span className={styles.rowArrow} aria-hidden="true">↗</span>
  </button>;
}

export function TwinOverview({ deal, onSelect, onNextAction }: TwinOverviewProps) {
  const currentFindings = deal.findings.filter(isCurrentFinding);
  const productFindings = currentFindings.filter(isProductFinding);
  const supportedProductFindings = productFindings.filter(isSupportedFinding);
  const productPendingCount = productFindings.filter((finding) => !isSupportedFinding(finding)).length;
  const screeningFinding = currentFindings.find(isScreeningFinding);
  const activeRequirements = deal.requirements.filter(requirement => requirement.applicability !== "not_applicable" && !["rejected", "superseded"].includes(requirement.review_status));
  const supportedRequirementCount = activeRequirements.filter((requirement) => !requirementUnresolved(requirement, currentFindings)).length;
  const unresolvedRequirementCount = activeRequirements.filter((requirement) => requirementUnresolved(requirement, currentFindings)).length;
  const unresolvedFindingCount = currentFindings.filter((finding) => !isSupportedFinding(finding) && finding.status !== "not_applicable").length;
  const evidenceIds = new Set(currentFindings.flatMap((finding) => finding.evidence_ids ?? []));
  const openActions = deal.actions.filter((action) => action.state === "open");
  const nextAction = openActions[0];
  const counterparty = deal.parties.find((party) => party.role === "buyer") ?? deal.parties.find((party) => party.role !== "manufacturer");
  const counterpartyName = counterparty?.company_name ?? deal.opportunity?.buyer_label ?? "交易方待确认";
  const counterpartyRole = counterparty ? relationshipLabels[counterparty.role] ?? counterparty.role : "交易方";
  const marketCode = deal.opportunity?.market;
  const marketName = marketCode ? ({ DE: "德国", SE: "瑞典", FR: "法国", CN: "中国", GB: "英国", US: "美国" } as Record<string, string>)[marketCode] ?? marketCode : null;
  const marketDisplay = marketName ? `${marketName}市场` : null;
  const deadline = formatDeadline(deal.opportunity?.deadline_at);
  const recommendationTitle = recommendationTitles[deal.recommendation.state];
  const productValue = productFindings.length === 0 ? "待评估" : `${supportedProductFindings.length} 项已支持`;
  const screeningValue = findingStatusLabel(screeningFinding);
  const requirementValue = activeRequirements.length === 0
    ? "暂无适用要求"
    : unresolvedRequirementCount > 0
      ? `${unresolvedRequirementCount} 项待确认`
      : `${supportedRequirementCount} 项已满足`;

  return <section className={styles.twinOverview} aria-label="商机分身总览">
    <div className={styles.scene}>
      <aside className={`signal-panel ${styles.leftRail}`} aria-label="交易对手与机会">
        <div className={styles.partyHeader}>
          <h2 className={styles.partyName}>{counterpartyName}</h2>
          <p className={styles.partyMeta}>{counterpartyRole}{marketDisplay ? <><span aria-hidden="true"> · </span>{marketDisplay}</> : null}</p>
          {counterparty ? <Link href={`/companies/${counterparty.company_id}`} className={styles.textLink}>查看交易方资料 <span aria-hidden="true">↗</span></Link> : null}
        </div>
        <div className={styles.opportunityBlock}>
          <div className={styles.opportunityMark} aria-hidden="true"><NodeGlyph icon="target" /></div>
          <div>
            <h3 className={styles.opportunityEyebrow}>商机</h3>
            <p className={styles.opportunityTitle}>{deal.opportunity?.title ?? deal.title}</p>
            {deadline ? <p className={styles.opportunityMeta}>截止 {deadline}</p> : null}
          </div>
        </div>
      </aside>

      <div className={styles.graphStage} role="group" aria-labelledby="twin-graph-title">
        <h2 id="twin-graph-title" className={styles.visuallyHidden}>商机分身关联图</h2>
        <div className={styles.graphViewport}>
          <div className={styles.graphAtmosphere} aria-hidden="true" />
          <svg className={styles.graphLines} viewBox="0 0 660 560" preserveAspectRatio="none" role="presentation">
            <defs><linearGradient id="connectionTeal" x1="0" x2="1"><stop offset="0" stopColor="#3de4c8" stopOpacity=".18" /><stop offset=".5" stopColor="#8cf8ec" stopOpacity=".78" /><stop offset="1" stopColor="#3de4c8" stopOpacity=".18" /></linearGradient></defs>
            <circle className={styles.orbitOuter} cx="330" cy="280" r="220" />
            <circle className={styles.orbitInner} cx="330" cy="280" r="147" />
            <path className={styles.connectionLine} d="M330 280 144 95M330 280 516 95M330 280 572 280M330 280 468 458M330 280 192 458M330 280 88 280" />
            <path className={styles.connectionLineFine} d="M144 95C218 49 442 49 516 95M88 280C72 368 120 436 192 458M468 458C540 436 588 368 572 280" />
            <circle className={styles.signalDot} cx="224" cy="174" r="3" />
            <circle className={styles.signalDot} cx="436" cy="174" r="3" />
            <circle className={styles.signalDot} cx="460" cy="280" r="3" />
            <circle className={styles.signalDot} cx="410" cy="380" r="3" />
            <circle className={styles.signalDot} cx="250" cy="380" r="3" />
            <circle className={styles.signalDot} cx="200" cy="280" r="3" />
          </svg>
          <GraphNode icon="factory" label="我方公司" value="产品与能力" tone="cyan" className="nodeCompany" href="/knowledge" actionLabel="查看我方公司资料" />
          <GraphNode icon="building" label="交易对手" value={counterpartyRole} tone="muted" className="nodeCounterparty" href={counterparty ? `/companies/${counterparty.company_id}` : undefined} onClick={counterparty ? undefined : () => onSelect("risks")} actionLabel="查看交易对手资料" />
          <GraphNode icon="requirements" label="要求" value={requirementValue} tone={unresolvedRequirementCount > 0 ? "amber" : "teal"} className="nodeRequirements" onClick={() => onSelect("requirements")} actionLabel="查看要求" />
          <GraphNode icon="evidence" label="证据" value={`${evidenceIds.size} 个来源`} tone="teal" className="nodeEvidence" onClick={() => onSelect("evidence")} actionLabel="查看证据" />
          <GraphNode icon="risk" label="风险与判断" value={unresolvedFindingCount > 0 ? `${unresolvedFindingCount} 项待确认` : "暂无待确认"} tone={unresolvedFindingCount > 0 ? "amber" : "teal"} className="nodeRisks" onClick={() => onSelect("risks")} actionLabel="查看风险与判断" />
          <GraphNode icon="target" label="产品适配" value={productValue} tone={productPendingCount > 0 ? "amber" : "teal"} className="nodeProduct" onClick={() => onSelect("requirements")} actionLabel="查看产品适配判断" />
          <CenterNode />
        </div>
      </div>

      <aside className={`signal-panel ${styles.rightRail}`} aria-label="AI 建议">
        <div className={styles.recommendationHeader}>
          <span className={styles.recommendationSpark} aria-hidden="true">✦</span>
          <span>AI 建议</span>
        </div>
        <h2 className={styles.recommendationTitle}>{recommendationTitle}</h2>
        <p className={styles.recommendationSummary}>{deal.recommendation.summary}</p>
        <div className={styles.evidenceRows} aria-label="依据状态">
          <EvidenceRow label="产品适配" value={productValue} tone={productPendingCount > 0 ? "amber" : "teal"} onClick={() => onSelect("requirements")} actionLabel="查看产品适配依据" />
          <EvidenceRow label="交易方筛查" value={screeningValue} tone={screeningFinding && isSupportedFinding(screeningFinding) ? "teal" : "amber"} onClick={() => onSelect("risks")} actionLabel="查看交易方筛查依据" />
          <EvidenceRow label="要求状态" value={requirementValue} tone={unresolvedRequirementCount > 0 ? "amber" : "teal"} onClick={() => onSelect("requirements")} actionLabel="查看要求依据" />
        </div>
        <div className={styles.nextActionBlock}>
          <div className={styles.nextActionIcon} aria-hidden="true"><NodeGlyph icon="requirements" /></div>
          <div className={styles.nextActionCopy}>
            <span className={styles.nextActionEyebrow}>下一步</span>
            <strong>{nextAction?.title ?? "暂无开放行动"}</strong>
          </div>
          <button type="button" className={styles.nextActionArrow} onClick={onNextAction} disabled={!nextAction} aria-label={nextAction ? `查看行动：${nextAction.title}` : "暂无开放行动"}>→</button>
        </div>
      </aside>
    </div>
  </section>;
}
