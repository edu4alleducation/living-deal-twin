"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";

import { useSession } from "@/components/app-shell";
import { Icon } from "@/components/ui";
import { DeliveryStageEditor } from "@/components/delivery-stage-editor";
import { PlanEditor } from "@/components/delivery-workspace";
import { displayBusinessText } from "@/lib/deal-presentation";
import type { components } from "@/lib/generated/api";

import styles from "./delivery-stage.module.css";
import frameStyles from "./twin-card-frame.module.css";
import { actualLabel, DeliveryActualForm } from "./delivery-actual";
import { InfeasibleInputs, SavedScheduleImpact } from "./delivery-plan-save";

type Schemas = components["schemas"];
type Order = Schemas["ScheduledOrder"];
type Case = Schemas["DeliveryCase"];
type DeliveryRecord = Schemas["DeliveryRecord"];
type TestSlot = Schemas["TestSlot"];

const beijingDate = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const beijingDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function dateLabel(value?: string | null) {
  if (!value) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  const parts = Object.fromEntries(beijingDate.formatToParts(new Date(parsed)).map(part => [part.type, part.value]));
  return `${parts.month}月${parts.day}日 ${parts.hour}:${parts.minute}`;
}

function timeWindowLabel(slot?: TestSlot | null) {
  if (!slot) return null;
  const start = dateLabel(slot.start);
  const end = dateLabel(slot.end);
  if (!start || !end) return null;
  if (dayKey(slot.start) === dayKey(slot.end)) {
    return `${start}–${end.slice(end.indexOf(" ") + 1)}`;
  }
  return `${start}–${end}`;
}

function dayKey(value?: string | null) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return undefined;
  return beijingDay.format(new Date(parsed));
}

function durationLabel(seconds: number) {
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder ? `${hours} 小时 ${remainder} 分钟` : `${hours} 小时`;
}

type StageState = "past" | "current" | "future";
type StageTone = "normal" | "attention";
type StageKey = "inspection" | "dispatch" | "arrival";

function Milestone({ stage, title, value, meta, state, tone = "normal", action, expanded, controls, onToggle }: {
  stage: StageKey;
  title: string;
  value: string;
  meta?: string;
  state: StageState;
  tone?: StageTone;
  action?: ReactNode;
  expanded: boolean;
  controls: string;
  onToggle: () => void;
}) {
  const current = state === "current";
  const visualState = current && tone === "attention" ? "attention" : state;
  return <div
    className={`${styles.milestone} ${state === "future" ? styles.milestoneFuture : ""}`}
    role="listitem"
    aria-current={current ? "step" : undefined}
    data-state={state}
    data-stage-state={visualState}
    data-current-stage={current ? (tone === "attention" ? "issue" : "healthy") : undefined}
    data-tone={tone}
    data-stage={stage}
  >
    <button type="button" className={styles.milestoneButton} aria-label={`查看${title}详情`} aria-expanded={expanded} aria-controls={controls} onClick={onToggle}>
      <span
        aria-hidden="true"
        data-progress-dot
        className={`${styles.milestoneDot} ${state === "past" ? styles.milestoneDotPast : ""} ${state === "future" ? styles.milestoneDotFuture : ""} ${current ? styles.milestoneDotCurrent : ""} ${current && tone === "attention" ? styles.milestoneDotAttention : ""}`}
      />
      <strong>{title}</strong>
      <span className={styles.milestoneValue}>{value}</span>
      {meta ? <span className={styles.milestoneMeta}>{meta}</span> : null}
    </button>
    {action ? <div className={styles.milestoneAction}>{action}</div> : null}
  </div>;
}

type IssueAction = "edit" | "manage" | null;
type DeliveryIssue = {
  label: string;
  reason: string;
  action: IssueAction;
  actionLabel?: string;
  date?: string;
};

function deliveryIssue({ order, record, completed, canWrite }: {
  order: Order;
  record: DeliveryRecord;
  completed: boolean;
  canWrite: boolean;
}): DeliveryIssue | null {
  if (completed) return null;

  const inputs = record.inputs;
  const assignment = order.assignment;
  const awaitingReplacement = assignment?.mode === "remote_pending" || assignment?.mode === "remote_declined";
  const inspectionDate = assignment?.slot.start ?? order.infeasible_slot?.start ?? record.disruption?.slot.start;

  if (!inputs) {
    return {
      label: "验收安排",
      reason: canWrite
        ? "尚未填写验收、到货期限和运输时间。"
        : "交付条件尚未填写，需有权限的成员补充。",
      action: canWrite ? "edit" : null,
      actionLabel: canWrite ? "填写交付条件" : undefined,
      date: inspectionDate,
    };
  }

  if (order.infeasible_slot || awaitingReplacement || (record.disruption && assignment?.mode !== "remote")) {
    let reason = "原验收时段暂留，需确认替代验收安排。";
    if (order.infeasible_slot && !record.disruption) {
      reason = "原验收时段不满足当前交付条件，需重新确认验收时段。";
    } else if (assignment?.mode === "remote_declined") {
      reason = "买方未接受视频验收，需重新确认验收安排。";
    } else if (displayBusinessText(record.disruption?.reported.text)) {
      reason = "买方验收员无法按原计划到场，需确认替代验收安排。";
    }
    return {
      label: "验收安排",
      reason,
      action: "manage",
      actionLabel: "处理验收安排",
      date: inspectionDate,
    };
  }

  if (!assignment) {
    return {
      label: "验收安排",
      reason: "当前还没有可确认的验收时段。",
      action: "manage",
      actionLabel: "安排验收",
      date: inspectionDate,
    };
  }

  if (assignment.lateness_seconds > 0) {
    return {
      label: "到货约束",
      reason: `预计到货晚于买方期限 ${durationLabel(assignment.lateness_seconds)}，需确认是否改期或接受。`,
      action: "manage",
      actionLabel: "处理到货约束",
      date: assignment.freight.arrival,
    };
  }

  return null;
}

function inspectionMeta(assignment: Order["assignment"], held: boolean) {
  if (held) return "原时段暂留 · 待重新确认";
  if (assignment?.mode === "remote") return "视频验收已确认";
  if (assignment) return "现场验收已确认";
  return undefined;
}

function plannedValue(value: string | null, fallback: string) {
  return value ? `预计 ${value}` : fallback;
}

type CalendarMode = "day" | "manage";

export function DeliveryStage({ order, error, refresh, onShowCalendar, onInspectionReport, readOnly = false, delivery, actorNames }: {
  order?: Order;
  error: string;
  refresh: () => Promise<void>;
  onShowCalendar?: (mode?: CalendarMode, date?: string) => void;
  onInspectionReport?: () => void;
  readOnly?: boolean;
  delivery?: Case | null;
  onEvidence?: (id: string) => void;
  actorNames?: Record<string, string>;
}) {
  const { session } = useSession();
  const [editingStage, setEditingStage] = useState<StageKey | null>(null);
  const [editingPlan, setEditingPlan] = useState<boolean | null>(null);
  const [expandedStage, setExpandedStage] = useState<StageKey | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const canWrite = !readOnly && Boolean(session?.capabilities.includes("deal_write"));
  const record = order?.record ?? delivery?.record;
  const completed = Boolean(record?.completion || delivery?.phase === "completed");
  const assignment = order?.assignment;
  const inspectionSlot = assignment?.slot ?? order?.infeasible_slot ?? record?.disruption?.slot;
  const inspectionDate = inspectionSlot?.start;
  const detailId = "delivery-stage-detail";
  const issue = order && record ? deliveryIssue({ order, record, completed, canWrite }) : null;
  const currentTone: StageTone = issue ? "attention" : "normal";
  const canReportInspection = Boolean(
    canWrite && order?.assignment?.mode === "onsite" && !record?.disruption && !record?.completion && !order?.release_number,
  );

  const stageFooter = <footer className={styles.stageFooter}>
    <span className={styles.stageBadge}>交付阶段</span>
  </footer>;

  if (!order || !record) {
    return <div className={styles.stage}>
      <div className={frameStyles.frame}><section className={styles.panel} aria-labelledby="delivery-timeline-heading">
        <h2 id="delivery-timeline-heading" className={styles.panelTitle}>验收与交付安排</h2>
        <p className={error ? styles.error : styles.emptyState} role={error ? "alert" : undefined}>{error || "正在读取交付安排…"}</p>
      </section></div>
      {stageFooter}
    </div>;
  }

  const inputs = record.inputs;
  const canEditStage = canWrite && Boolean(inputs);
  const editPlan = canWrite && !completed && !inputs && (editingPlan ?? true);
  const held = Boolean(order.infeasible_slot || assignment?.mode === "remote_pending" || assignment?.mode === "remote_declined" || (record.disruption && assignment?.mode !== "remote"));
  const departure = held ? null : assignment?.freight.departure;
  const arrival = held ? null : assignment?.freight.arrival;
  const inspectionValue = held
    ? "待重新确认"
    : dateLabel(inspectionDate) ?? (inputs ? "待安排" : "待填写");
  const departureFallback = held ? "待重新确认" : inputs ? "待安排" : "待填写";
  const arrivalFallback = held ? "待重新确认" : inputs ? "待安排" : "待填写";
  const inspectionDay = dayKey(inspectionDate);
  const hasInspectionDayAction = Boolean(onShowCalendar && inspectionDay);
  const inspectionAction = issue?.label === "验收安排" ? issue : null;
  const constraintIssue = issue?.label === "到货约束" ? issue : null;
  const actual = record.actual ?? {};
  const inspectionPassed = actual.inspection?.outcome === "passed";
  const inspectionState: StageState = inspectionPassed ? "past" : "current";
  const dispatchState: StageState = actual.dispatch ? "past" : inspectionPassed ? "current" : "future";
  const arrivalState: StageState = actual.arrival ? "past" : actual.dispatch ? "current" : "future";
  const status = (value: string | null | undefined, stage: StageKey) =>
    actualLabel(actual[stage]) ?? (value && Date.parse(value) <= now ? "待确认" : "计划");
  const inspectionMode = held
    ? "待重新确认"
    : assignment?.mode === "remote"
      ? "视频验收已确认"
      : assignment?.mode === "onsite"
        ? "现场验收已确认"
        : "待安排";
  const transportLabel = held ? "待重新确认" : assignment?.freight.label ?? (inputs ? "待安排" : "待填写");
  const cutoffValue = held ? "待重新确认" : dateLabel(assignment?.freight.cutoff) ?? (inputs ? "待安排" : "待填写");
  const departureValue = held ? "待重新确认" : plannedValue(dateLabel(departure), departureFallback);
  const arrivalValue = held ? "待重新确认" : plannedValue(dateLabel(arrival), arrivalFallback);
  const departureDetailValue = held ? "待重新确认" : dateLabel(departure) ?? (inputs ? "待安排" : "待填写");
  const arrivalDetailValue = held ? "待重新确认" : dateLabel(arrival) ?? (inputs ? "待安排" : "待填写");
  const deadlineValue = dateLabel(inputs?.due_at) ?? "待填写";
  const arrivalStatus = held
    ? "待重新确认"
    : assignment?.lateness_seconds
      ? `预计晚到 ${durationLabel(assignment.lateness_seconds)}`
      : assignment
        ? "预计按时"
        : "待安排";
  const toggleStage = (stage: StageKey) => {
    setExpandedStage(current => current === stage ? null : stage);
    setEditingStage(null);
  };

  return <div className={styles.stage}>
    <div className={frameStyles.frame}><section className={styles.panel} aria-labelledby="delivery-timeline-heading">
      <header className={styles.panelHeader}>
        <div>
          <h2 id="delivery-timeline-heading" className={styles.panelTitle}>验收与交付安排</h2>
          {completed ? <p className={styles.panelStatus}>交付已完成 · 以最终回执为准</p> : null}
        </div>
        <div className={styles.panelMeta}><span>北京时间</span></div>
      </header>

      {error ? <p className={styles.error} role="alert">{error}</p> : null}

      <div className={styles.milestoneScroll}>
        <div className={styles.milestones} role="list" aria-label="验收与交付里程碑">
          <Milestone
            stage="inspection"
            title="验收"
            value={inspectionValue}
            meta={actual.inspection || (assignment?.test_end && Date.parse(assignment.test_end) <= now)
              ? status(assignment?.test_end, "inspection") : inspectionMeta(assignment, held)}
            state={inspectionState}
            tone={actual.inspection?.outcome === "failed" ? "attention" : currentTone}
            expanded={expandedStage === "inspection"}
            controls={detailId}
            onToggle={() => toggleStage("inspection")}
            action={hasInspectionDayAction ? <button type="button" className={styles.dayLink} onClick={() => onShowCalendar?.("day", inspectionDay)}>当天安排</button> : null}
          />
          <Milestone
            stage="dispatch"
            title="发运"
            value={departureValue}
            meta={status(departure, "dispatch")}
            state={dispatchState}
            expanded={expandedStage === "dispatch"}
            controls={detailId}
            onToggle={() => toggleStage("dispatch")}
          />
          <Milestone
            stage="arrival"
            title="到货"
            value={arrivalValue}
            meta={status(arrival, "arrival")}
            state={arrivalState}
            expanded={expandedStage === "arrival"}
            controls={detailId}
            onToggle={() => toggleStage("arrival")}
          />
        </div>
      </div>

      <div className={styles.constraintRow}>
        <span className={styles.constraintLabel}>到货期限</span>
        <span className={styles.constraintValue}>{deadlineValue}</span>
        {constraintIssue ? <span className={styles.constraintIssue}>需确认</span> : null}
      </div>

      {issue ? <p className={styles.issueSummary} data-tone="attention">
        <span className={styles.issueCaution} aria-hidden="true">!</span>
        <strong>{issue.label}</strong>
        <span>{issue.reason}</span>
      </p> : null}
      {inputs && !assignment && <InfeasibleInputs inputs={inputs} />}
      <SavedScheduleImpact change={record.schedule_change} actorNames={actorNames} />

      {editPlan ? <PlanEditor order={order} close={() => setEditingPlan(false)} refresh={refresh} /> : null}
      {!inputs && canWrite && !completed && !editPlan ? <div className={styles.detailActions}>
        <button type="button" className={styles.detailLink} onClick={() => setEditingPlan(true)}>填写交付条件</button>
      </div> : null}

      {expandedStage === "inspection" ? <section id={detailId} className={styles.stageDetail} aria-label="验收详情">
        <div className={styles.detailHeadingRow}>
          <h3 className={styles.detailHeading}>验收详情</h3>
          {canEditStage ? <button type="button" className={styles.editButton} aria-label="编辑验收详情" title="编辑验收详情"
            onClick={event => { event.stopPropagation(); setEditingStage(current => current === "inspection" ? null : "inspection"); }}><Icon name="edit" size={14} /></button> : null}
        </div>
        <dl className={styles.detailFacts}>
          <div className={styles.detailFact}><dt>时间窗口</dt><dd>{held ? `原时段暂留 · ${timeWindowLabel(inspectionSlot) ?? "待重新确认"}` : timeWindowLabel(inspectionSlot) ?? (inputs ? "待安排" : "待填写")}</dd></div>
          <div className={styles.detailFact}><dt>验收方式</dt><dd>{inspectionMode}</dd></div>
        </dl>
        {actual.inspection && <p>{actualLabel(actual.inspection)} · {actual.inspection.receipt.text}</p>}
        {canWrite && !completed && <DeliveryActualForm dealId={order.deal_id} revision={order.revision}
          release={order.release_number} stage="inspection" refresh={refresh} />}
        {editingStage === "inspection" && canEditStage ? <DeliveryStageEditor key={`inspection-${order.revision}`} scope="inspection" order={order}
          close={() => setEditingStage(null)} refresh={refresh} /> : null}
        {editingStage === "inspection" && canEditStage ? <div className={styles.detailActions}>
          {inspectionAction?.action === "manage" && onShowCalendar ? <button type="button" className={styles.detailLink} onClick={() => onShowCalendar("manage", dayKey(inspectionAction.date) ?? inspectionDay)}>{inspectionAction.actionLabel}</button> : null}
          {!inspectionAction && onShowCalendar && inspectionDay ? <button type="button" className={styles.detailLink} onClick={() => onShowCalendar("manage", inspectionDay)}>编辑验收安排</button> : null}
          {canReportInspection ? <Link className={styles.detailLink} href={`/?deal=${order.deal_id}&inspection_report=1`} prefetch={false} onClick={onInspectionReport}>报告验收员无法到场 · 交给知球</Link> : null}
        </div> : !canWrite && onShowCalendar && inspectionDay ? <div className={styles.detailActions}>
          <button type="button" className={styles.detailLink} onClick={() => onShowCalendar("day", inspectionDay)}>查看验收安排</button>
        </div> : null}
      </section> : null}

      {expandedStage === "dispatch" ? <section id={detailId} className={styles.stageDetail} aria-label="发运详情">
        <div className={styles.detailHeadingRow}>
          <h3 className={styles.detailHeading}>发运详情</h3>
          {canEditStage ? <button type="button" className={styles.editButton} aria-label="编辑发运详情" title="编辑发运详情"
            onClick={event => { event.stopPropagation(); setEditingStage(current => current === "dispatch" ? null : "dispatch"); }}><Icon name="edit" size={14} /></button> : null}
        </div>
        <dl className={styles.detailFacts}>
          <div className={styles.detailFact}><dt>运输方式</dt><dd>{transportLabel}</dd></div>
          <div className={styles.detailFact}><dt>截货</dt><dd>{cutoffValue}</dd></div>
          <div className={styles.detailFact}><dt>计划发运</dt><dd>{departureDetailValue}</dd></div>
        </dl>
        {actual.dispatch && <p>{actualLabel(actual.dispatch)} · {actual.dispatch.receipt.text}</p>}
        {canWrite && !completed && <DeliveryActualForm dealId={order.deal_id} revision={order.revision}
          release={order.release_number} stage="dispatch" refresh={refresh} />}
        {editingStage === "dispatch" && canEditStage ? <DeliveryStageEditor key={`dispatch-${order.revision}`} scope="dispatch" order={order}
          close={() => setEditingStage(null)} refresh={refresh} /> : null}
      </section> : null}

      {expandedStage === "arrival" ? <section id={detailId} className={styles.stageDetail} aria-label="到货详情">
        <div className={styles.detailHeadingRow}>
          <h3 className={styles.detailHeading}>到货详情</h3>
          {canEditStage && <button type="button" className={styles.editButton} aria-label="编辑到货期限" title="编辑到货期限"
            onClick={() => setEditingStage(current => current === "arrival" ? null : "arrival")}><Icon name="edit" size={14} /></button>}
        </div>
        <dl className={styles.detailFacts}>
          <div className={styles.detailFact}><dt>预计到货</dt><dd>{arrivalDetailValue}</dd></div>
          <div className={styles.detailFact}><dt>买方到货期限</dt><dd>{deadlineValue}</dd></div>
          <div className={styles.detailFact}><dt>时效</dt><dd className={assignment?.lateness_seconds && !held ? styles.detailAttention : undefined}>{arrivalStatus}</dd></div>
        </dl>
        {editingStage === "arrival" && canEditStage && <DeliveryStageEditor key={`arrival-${order.revision}`} scope="arrival" order={order}
          close={() => setEditingStage(null)} refresh={refresh} />}
        {constraintIssue?.action === "manage" && onShowCalendar ? <div className={styles.detailActions}><button type="button" className={styles.detailLink} onClick={() => onShowCalendar("manage", dayKey(constraintIssue.date))}>{constraintIssue.actionLabel}</button></div> : null}
      </section> : null}
    </section></div>
    {stageFooter}
  </div>;
}
