"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from "react";

import { createPortal } from "react-dom";

import { Button, Icon } from "./ui";
import { InspectionScheduleDrawer } from "./inspection-schedule-drawer";
import { ScheduleImpact, useDeliveryPlanSave } from "./delivery-plan-save";
import { SharedBenchCalendar, useDeliveryCase } from "./delivery-workspace";
import { InspectionDayCalendar } from "./inspection-day-calendar";
import { issuedShipmentMatches, TwinDeliveryPreparation } from "./twin-delivery-preparation";
import { DeliveryActionSources, type DeliveryResearchTopic } from "./delivery-action-sources";
import { DeliveryReceiptPicker } from "./twin-stage-delivery-receipt-picker";
import handoverStyles from "./twin-stage-handover.module.css";
import styles from "./twin-stage-delivery-preview.module.css";
import type { components } from "@/lib/generated/api";
import { ApiError, invalidateApiRead, productApi } from "@/lib/product-api/client";
import type { DealDetail } from "@/lib/product-api/types";

type Schemas = components["schemas"];
type Schedule = Schemas["SharedSchedule"];
type ScheduledOrder = Schemas["ScheduledOrder"];
type ActualMilestone = Schemas["ActualMilestone"];
type PlanBody = Schemas["DeliveryPlanEdit"];
type Milestone = "inspection" | "dispatch" | "arrival";
type MilestoneState = "done" | "current" | "future";
type PreparationMode = "inspection" | "dispatch";

type PlanValues = {
  readyAt: string;
  dueAt: string;
  testMinutes: string;
  releaseMinutes: string;
  buyerAvailableFrom: string;
  buyerAvailableUntil: string;
  buyerBackupFrom?: string | null;
  buyerBackupUntil?: string | null;
  backupCutoff?: string;
  backupDeparture?: string;
  transitHours: string;
  cargoCutoff: string;
  departureAt: string;
};

type PlanPreview = {
  body: PlanBody;
  schedule: Schedule;
  order: ScheduledOrder | null;
};

type ActualFieldErrors = Partial<Record<"date" | "outcome" | "verification", string>>;

export type TwinDeliveryStageProps = {
  onWorkflowPending?: (pending: boolean) => void;
  deal: DealDetail;
  state: ReturnType<typeof useDeliveryCase>;
  schedule: Schedule | null;
  setSchedule: (value: Schedule | null) => void;
  scheduleError: string | null;
  retrySchedule: () => void;
  canEdit: boolean;
  canManageLifecycle?: boolean;
  initialRelease?: number;
  initialChecklist?: boolean;
  navigation?: { section?: "delivery" | "inspection"; sequence: number };
  inDrawer?: boolean;
  onChanged: () => void;
  onSelectRelease?: (number: number) => void;
};

const EMPTY_VALUES: PlanValues = {
  readyAt: "",
  dueAt: "",
  testMinutes: "60",
  releaseMinutes: "0",
  buyerAvailableFrom: "",
  buyerAvailableUntil: "",
  transitHours: "",
  cargoCutoff: "",
  departureAt: "",
};

const MS_PER_MINUTE = 60 * 1000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const DEFAULT_PREPARATION_MINUTES = 30;
const DEFAULT_TRANSIT_HOURS = 24;
const MAX_TRANSIT_HOURS = 7 * 24;

const dateParts = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const dateLabel = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function parseLocal(value: string) {
  if (!value) return Number.NaN;
  const normalized = value.length === 16 ? `${value}:00` : value;
  const timestamp = /(?:Z|[+-]\d\d:\d\d)$/.test(normalized)
    ? Date.parse(normalized)
    : Date.parse(`${normalized}+08:00`);
  return Number.isFinite(timestamp) ? timestamp : Number.NaN;
}

function toIso(value: string) {
  const timestamp = parseLocal(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined;
}

function localInput(value?: string | null) {
  if (!value) return "";
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? dateParts.format(new Date(timestamp)).replace(" ", "T") : "";
}

function displayTime(value?: string | null) {
  if (!value) return "—";
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? dateLabel.format(new Date(timestamp)) : "—";
}

function displayInspectionWindow(start: string, end: string) {
  const localStart = localInput(start);
  const localEnd = localInput(end);
  const sameDay = localStart && localEnd && localStart.slice(0, 10) === localEnd.slice(0, 10);
  return `${displayTime(start)}–${sameDay ? localEnd.slice(11) : displayTime(end)}`;
}

function durationLabel(minutes: number) {
  if (!Number.isFinite(minutes)) return "—";
  const absolute = Math.abs(Math.round(minutes));
  if (absolute < 60) return `${absolute} 分钟`;
  const hours = Math.floor(absolute / 60);
  const rest = absolute % 60;
  return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
}

function marginLabel(minutes: number) {
  if (!Number.isFinite(minutes)) return "到货影响待确认";
  if (minutes === 0) return "预计按时";
  return minutes >= 0 ? `提前 ${durationLabel(minutes)}` : `晚到 ${durationLabel(minutes)}`;
}

function milestoneTitle(milestone: Milestone) {
  return milestone === "inspection" ? "验收" : milestone === "dispatch" ? "发运" : "到货";
}

function milestoneOutcomeLabel(milestone: Milestone, outcome: ActualMilestone["outcome"]) {
  if (milestone === "inspection") return outcome === "passed" ? "通过" : "未通过";
  if (milestone === "dispatch") return outcome === "dispatched" ? "已发运" : "未能发运";
  return outcome === "received" ? "完整签收" : "存在问题";
}

function isSuccessful(milestone: Milestone, actual?: ActualMilestone) {
  if (!actual) return false;
  return milestone === "inspection" ? actual.outcome === "passed"
    : milestone === "dispatch" ? actual.outcome === "dispatched"
      : actual.outcome === "received" && actual.receipt_confirmed;
}

function planValuesFromInputs(inputs?: Schemas["DeliveryInputs"] | null, selectedFreight?: Schemas["Freight"] | null): PlanValues {
  if (!inputs) return EMPTY_VALUES;
  const freight = selectedFreight ?? inputs.freight[0];
  const backup = inputs.freight.find(option => option.label === "备选承运班次" && option.departure !== freight?.departure);
  return {
    readyAt: localInput(inputs.ready_at),
    dueAt: localInput(inputs.due_at),
    testMinutes: String(inputs.test_minutes),
    releaseMinutes: String(inputs.release_minutes ?? 0),
    buyerAvailableFrom: localInput(inputs.buyer_available_from),
    buyerAvailableUntil: localInput(inputs.buyer_available_until),
    buyerBackupFrom: inputs.buyer_backup_from,
    buyerBackupUntil: inputs.buyer_backup_until,
    backupCutoff: localInput(backup?.cutoff),
    backupDeparture: localInput(backup?.departure),
    transitHours: freight ? String((Date.parse(freight.arrival) - Date.parse(freight.departure)) / 3600000) : inputs.transit_minutes == null ? "" : String(inputs.transit_minutes / 60),
    cargoCutoff: localInput(freight?.cutoff ?? inputs.cargo_cutoff),
    departureAt: localInput(freight?.departure ?? inputs.departure_at),
  };
}

function planValuesFromDefaults(data: Schemas["DeliveryCase"]): PlanValues {
  const defaults = data.plan_defaults;
  const acceptedDocument = data.record.order?.quotation_document_id;
  const offers = data.record.sales_offers ?? [];
  const acceptedOffer = acceptedDocument
    ? offers.find(offer => Object.values(offer.documents).includes(acceptedDocument))
    : offers.at(-1);
  const freight = acceptedOffer?.terms.freight;
  const transitDays = freight?.selected == null ? undefined : freight.options?.[freight.selected]?.transit_days;
  const transitHours = transitDays == null ? DEFAULT_TRANSIT_HOURS : transitDays * 24;
  const testMinutes = defaults?.test_minutes ?? Number(EMPTY_VALUES.testMinutes);
  const dueAt = localInput(defaults?.due_at);
  const buyerAvailableFrom = localInput(defaults?.buyer_available_from);
  const buyerAvailableUntil = localInput(defaults?.buyer_available_until);
  const buyerStart = parseLocal(buyerAvailableFrom);
  const buyerEnd = parseLocal(buyerAvailableUntil);
  const now = Math.ceil(Date.now() / MS_PER_MINUTE) * MS_PER_MINUTE;
  const readyAt = Number.isFinite(buyerStart) ? Math.max(now, buyerStart) : now;
  const cutoff = defaults?.cargo_cutoff ? Date.parse(defaults.cargo_cutoff)
    : Math.ceil((buyerEnd + DEFAULT_PREPARATION_MINUTES * MS_PER_MINUTE) / MS_PER_HOUR) * MS_PER_HOUR;
  const departure = defaults?.fixed_departure ? Date.parse(defaults.fixed_departure) : cutoff + MS_PER_HOUR;
  const suggestDispatch = readyAt + testMinutes * MS_PER_MINUTE <= buyerEnd
    && transitHours <= MAX_TRANSIT_HOURS
    && departure + transitHours * MS_PER_HOUR <= parseLocal(dueAt);

  return {
    readyAt: localInput(new Date(readyAt).toISOString()),
    dueAt,
    testMinutes: String(testMinutes),
    releaseMinutes: String(DEFAULT_PREPARATION_MINUTES),
    buyerAvailableFrom,
    buyerAvailableUntil,
    buyerBackupFrom: defaults?.buyer_backup_from,
    buyerBackupUntil: defaults?.buyer_backup_until,
    transitHours: transitHours <= MAX_TRANSIT_HOURS ? String(transitHours) : "",
    cargoCutoff: suggestDispatch ? localInput(new Date(cutoff).toISOString()) : "",
    departureAt: suggestDispatch ? localInput(new Date(departure).toISOString()) : "",
  };
}

function orderForRelease(schedule: Schedule | null, dealId: string, releaseNumber?: number) {
  return schedule?.orders.find(order => order.deal_id === dealId && (order.release_number ?? undefined) === releaseNumber) ?? null;
}

function planForRelease(record: Schemas["DeliveryRecord"] | undefined, releaseNumber?: number) {
  if (!record || releaseNumber === undefined) return record;
  return record.releases?.find(release => release.number === releaseNumber) ?? record;
}

function historyFor(record: Schemas["DeliveryRecord"] | undefined, milestone: Milestone): ActualMilestone[] {
  if (!record) return [];
  const history = record.actual_history?.[milestone] ?? [];
  if (history.length) return history;
  const latest = record.actual?.[milestone];
  return latest ? [latest] : [];
}

function latestActual(record: Schemas["DeliveryRecord"] | undefined, milestone: Milestone) {
  return record?.actual?.[milestone] ?? historyFor(record, milestone).at(-1);
}

function planBodyFromValues(
  values: PlanValues,
  baseRevision: number,
  releaseNumber: number | undefined,
  existingInputs?: Schemas["DeliveryInputs"] | null,
  selectedFreight?: Schemas["Freight"] | null,
): { body?: PlanBody; error?: string } {
  const readyAt = toIso(values.readyAt);
  const dueAt = toIso(values.dueAt);
  const buyerAvailableFrom = values.buyerAvailableFrom ? toIso(values.buyerAvailableFrom) : undefined;
  const buyerAvailableUntil = values.buyerAvailableUntil ? toIso(values.buyerAvailableUntil) : undefined;
  const cargoCutoff = values.cargoCutoff ? toIso(values.cargoCutoff) : undefined;
  const departureAt = values.departureAt ? toIso(values.departureAt) : undefined;
  if (!readyAt || !dueAt) return { error: "请填写有效的备货时间和买方到货期限。" };
  const readyTimestamp = Date.parse(readyAt);
  const dueTimestamp = Date.parse(dueAt);
  if (dueTimestamp <= readyTimestamp) return { error: "买方到货期限必须晚于备货时间。" };
  if (values.buyerAvailableFrom && !buyerAvailableFrom || values.buyerAvailableUntil && !buyerAvailableUntil) {
    return { error: "买方可验收时间必须是有效的日期和时间。" };
  }
  if (buyerAvailableFrom && buyerAvailableUntil && Date.parse(buyerAvailableUntil) <= Date.parse(buyerAvailableFrom)) {
    return { error: "买方可验收结束时间必须晚于开始时间。" };
  }
  if (values.cargoCutoff && !cargoCutoff || values.departureAt && !departureAt) {
    return { error: "截货和发运时间必须是有效的日期和时间。" };
  }
  if (cargoCutoff && departureAt && Date.parse(cargoCutoff) > Date.parse(departureAt)) {
    return { error: "截货时间不能晚于固定发运时间。" };
  }
  const testMinutes = Number(values.testMinutes);
  const releaseMinutes = Number(values.releaseMinutes || 0);
  const transitMinutes = values.transitHours ? Math.round(Number(values.transitHours) * 60) : undefined;
  if (!Number.isInteger(testMinutes) || testMinutes <= 0) return { error: "验收时长必须大于 0 分钟。" };
  if (!Number.isInteger(releaseMinutes) || releaseMinutes < 0) return { error: "验收后释放间隔不能小于 0 分钟。" };
  if (transitMinutes !== undefined && (!Number.isInteger(transitMinutes) || transitMinutes <= 0)) {
    return { error: "预计运输时长必须大于 0 分钟。" };
  }
  const savedFreight = existingInputs?.freight ?? [];
  const selected = selectedFreight ?? savedFreight[0];
  const freight = savedFreight.map(option => {
    if (!selected || option.label !== selected.label || Date.parse(option.departure) !== Date.parse(selected.departure) || Date.parse(option.cutoff) !== Date.parse(selected.cutoff) || Date.parse(option.arrival) !== Date.parse(selected.arrival) || option.cost !== selected.cost) return option;
    const departure = departureAt ?? option.departure;
    return { ...option, cutoff: cargoCutoff ?? option.cutoff, departure,
      arrival: transitMinutes == null ? option.arrival : new Date(Date.parse(departure) + transitMinutes * MS_PER_MINUTE).toISOString() };
  });
  if (values.backupCutoff || values.backupDeparture) {
    const cutoff = toIso(values.backupCutoff ?? "");
    const departure = toIso(values.backupDeparture ?? "");
    if (!cutoff || !departure || !departureAt || !cargoCutoff || !transitMinutes
        || Date.parse(cutoff) > Date.parse(departure) || Date.parse(departure) <= Date.parse(departureAt)) {
      return { error: "请填写主班次、备选班次的截货和发运时间，以及预计运输时长。备选发运应晚于主班次。" };
    }
    if (!freight.length) {
      freight.push({ label: "主承运班次", cutoff: cargoCutoff, departure: departureAt,
        arrival: new Date(Date.parse(departureAt) + transitMinutes * MS_PER_MINUTE).toISOString(), cost: 0 });
    }
    const option = { label: "备选承运班次", cutoff, departure,
      arrival: new Date(Date.parse(departure) + transitMinutes * MS_PER_MINUTE).toISOString(),
      cost: freight.find(row => row.label === "备选承运班次")?.cost ?? 0 };
    const index = freight.findIndex(row => row.label === option.label);
    if (index < 0) freight.push(option);
    else freight[index] = option;
  }
  if (!freight.length && transitMinutes === undefined) {
    return { error: "请填写预计运输时长，或保留已有的固定运输选项。" };
  }
  const inputs: Schemas["DeliveryInputs"] = {
    ready_at: readyAt,
    due_at: dueAt,
    test_minutes: testMinutes,
    release_minutes: releaseMinutes,
    freight,
    transit_minutes: transitMinutes,
    cargo_cutoff: cargoCutoff,
    departure_at: departureAt,
    buyer_available_from: buyerAvailableFrom,
    buyer_available_until: buyerAvailableUntil,
    ...(values.buyerBackupFrom && values.buyerBackupUntil ? {
      buyer_backup_from: values.buyerBackupFrom, buyer_backup_until: values.buyerBackupUntil,
    } : {}),
    buyer_timezone: existingInputs?.buyer_timezone ?? undefined,
  };
  return {
    body: {
      base_revision: baseRevision,
      inputs,
      release_number: releaseNumber,
      preview_at: new Date().toISOString(),
    },
  };
}

function DeliveryDateTime({ value = "", onChange, disabled, ...input }: ComponentProps<"input">) {
  const current = String(value);
  const validShape = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(current);
  return <div className={styles.deliveryDateTime}>
    <input {...input} type="text" autoComplete="off" maxLength={16} pattern="[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}"
      placeholder="YYYY-MM-DDTHH:MM" value={current} onChange={onChange} disabled={disabled} />
    <span className={styles.deliveryDatePicker}>
      <Icon name="calendar" size={16} />
      <input type="datetime-local" value={validShape ? current : ""} disabled={disabled}
        onChange={onChange} aria-label="选择日期及时间" />
    </span>
  </div>;
}

function InputField({ label, required = false, error, errorId, children }: {
  label: string;
  required?: boolean;
  error?: string;
  errorId?: string;
  children: ReactNode;
}) {
  return <label className={styles.field}>
    <span>{label}{required ? <span className={styles.requiredMark} aria-hidden="true">*</span> : null}</span>
    {children}
    {error ? <span id={errorId} className={styles.fieldError} role="alert">{error}</span> : null}
  </label>;
}

function Modal({ title, children, close, wide = false }: { title: string; children: ReactNode; close: () => void; wide?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = dialog.current;
    element?.showModal();
    return () => {
      element?.close();
      previous?.focus();
    };
  }, []);
  return createPortal(<dialog
    ref={dialog}
    className={wide ? `${styles.modal} ${styles.preparationModal}` : styles.modal}
    aria-label={title}
    onCancel={event => {
      event.preventDefault();
      close();
    }}
  >
    <header className={styles.modalHeader}>
      <h3>{title}</h3>
      <button type="button" className={styles.closeButton} aria-label="关闭" onClick={close}><Icon name="close" size={16} /></button>
    </header>
    <div className={styles.modalBody}>{children}</div>
  </dialog>, document.body);
}

export function TwinDeliveryStage({
  deal,
  state,
  schedule,
  setSchedule,
  scheduleError,
  retrySchedule,
  canEdit,
  canManageLifecycle = canEdit,
  initialRelease,
  initialChecklist,
  navigation,
  onChanged, onSelectRelease, onWorkflowPending,
  inDrawer,
}: TwinDeliveryStageProps) {
  const data = state.data;
  const formId = useId();
  const planSave = useDeliveryPlanSave(deal.id);
  const [selectedRelease, setSelectedRelease] = useState<number | undefined>(initialRelease);
  const [drafts, setDrafts] = useState<Record<string, PlanValues>>({});
  const [previewPlan, setPreviewPlan] = useState<PlanPreview | null>(null);
  const [calendarPreview, setCalendarPreview] = useState<{ base: PlanPreview; plan: PlanPreview; busy?: boolean }>();
  const [adjustingConditions, setAdjustingConditions] = useState(false);
  const [automaticPreview, setAutomaticPreview] = useState<{ request: string; plan?: PlanPreview; error?: string }>();
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [planningError, setPlanningError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [planningBusy, setPlanningBusy] = useState(false);
  const [milestoneOverride, setMilestoneOverride] = useState<{ context: string; stage: Milestone }>();
  const [showMilestoneDetails, setShowMilestoneDetails] = useState(false);
  const [preparation, setPreparation] = useState<PreparationMode | null>(initialChecklist && !inDrawer ? "inspection" : null);
  const checklistRef = useRef<HTMLElement>(null);
  const handledInspection = useRef<number | undefined>(undefined);
  const [actualModal, setActualModal] = useState<Milestone | null>(null);
  const [actualDate, setActualDate] = useState("");
  const [unsavedChecks, setUnsavedChecks] = useState({ inspection: false, dispatch: false });
  const updateUnsavedChecks = useCallback((mode: PreparationMode, dirty: boolean) => {
    setUnsavedChecks(current => current[mode] === dirty ? current : { ...current, [mode]: dirty });
  }, []);
  const [actualError, setActualError] = useState("");
  const [actualFieldErrors, setActualFieldErrors] = useState<ActualFieldErrors>({});
  const [inspectionOutcome, setInspectionOutcome] = useState<"passed" | "failed">("passed");
  const [inspectionReason, setInspectionReason] = useState("");
  const [dispatchOutcome, setDispatchOutcome] = useState<"dispatched" | "failed">("dispatched");
  const [dispatchReason, setDispatchReason] = useState("");
  const [arrivalOutcome, setArrivalOutcome] = useState<"received" | "issue">("received");
  const [arrivalReason, setArrivalReason] = useState("");
  const [receiptChoice, setReceiptChoice] = useState("");
  const [receiptFile, setReceiptFile] = useState("");
  const [receiptDocumentId, setReceiptDocumentId] = useState("");
  const [receiptVerified, setReceiptVerified] = useState(false);
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [actionPanel, setActionPanel] = useState<"options" | "eta" | null>(null);
  const [topic, setTopic] = useState<DeliveryResearchTopic | null>(null);
  const [carrierEta, setCarrierEta] = useState("");
  const [reportThread, setReportThread] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [etaSaved, setEtaSaved] = useState(false);
  const [calendarMode, setCalendarMode] = useState<"day" | "manage">("day");
  const [editingMilestone, setEditingMilestone] = useState<Milestone | null>(null);
  const [editDraft, setEditDraft] = useState<PlanValues | null>(null);
  const [editPreview, setEditPreview] = useState<PlanPreview | null>(null);
  const [archived, setArchived] = useState(deal.status === "archived");
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveError, setArchiveError] = useState("");
  const actualFieldId = useId();
  const editable = canEdit && deal.status !== "archived";

  const releaseRows = useMemo(() => {
    const rows = (schedule?.orders ?? [])
      .filter(order => order.deal_id === deal.id && order.release_number !== null && order.release_number !== undefined)
      .map(order => ({ number: order.release_number!, items: order.release_items ?? {} }));
    if (rows.length) return rows;
    return (data?.record.releases ?? []).map(release => ({ number: release.number, items: release.items }));
  }, [data?.record.releases, deal.id, schedule?.orders]);

  const requestedRelease = selectedRelease;
  const activeRelease = requestedRelease !== undefined && releaseRows.some(row => row.number === requestedRelease)
    ? requestedRelease
    : initialRelease !== undefined && releaseRows.some(row => row.number === initialRelease)
      ? initialRelease
      : releaseRows[0]?.number;
  const currentOrder = orderForRelease(schedule, deal.id, activeRelease);
  const currentPlan = planForRelease(data?.record, activeRelease);
  const savedInputs = currentOrder?.record.inputs ?? currentPlan?.inputs ?? null;
  const releaseKey = activeRelease === undefined ? "single" : String(activeRelease);
  const newPlanValues = useMemo(() => data?.plan_defaults ? planValuesFromDefaults(data) : EMPTY_VALUES, [data]);
  const values = drafts[releaseKey] ?? (savedInputs ? planValuesFromInputs(savedInputs, currentOrder?.assignment?.freight) : newPlanValues);
  const hasSavedInputs = Boolean(savedInputs);
  const completed = Boolean(data?.phase === "completed" || deal.delivery_completed);
  const hasExecution = Boolean(currentPlan && (currentPlan.disruption
    || (["inspection", "dispatch", "arrival"] as Milestone[]).some(stage => latestActual(currentPlan, stage) || currentPlan.actual_proposals?.[stage]?.length)));
  const showPlanning = !completed && !hasExecution && (!hasSavedInputs || !currentOrder?.assignment);
  const prepared = inDrawer && showPlanning && editable && data && (!hasSavedInputs || schedule || scheduleError)
    && values.buyerAvailableFrom && values.buyerAvailableUntil
    ? planBodyFromValues(values, data.revision, activeRelease, savedInputs, currentOrder?.assignment?.freight)
    : null;
  const previewRequest = prepared?.body && !adjustingConditions
    ? JSON.stringify({ ...prepared.body, preview_at: undefined }) : "";
  const currentPreview = previewRequest && automaticPreview?.request === previewRequest ? automaticPreview : undefined;
  const automaticPreviewBusy = Boolean(previewRequest && !currentPreview);
  const basePreview = inDrawer ? currentPreview?.plan : previewPlan;
  const calendarState = basePreview && calendarPreview?.base === basePreview ? calendarPreview : undefined;
  const visiblePreview = calendarState?.plan ?? basePreview;
  const calendarBusy = Boolean(calendarState?.busy);
  const previewOrder = visiblePreview?.order ?? null;
  const previewAssignment = previewOrder?.assignment ?? null;
  const assignment = currentOrder?.assignment ?? (completed ? currentPlan?.last_assignment : null) ?? null;
  const actualRecord = currentPlan;
  const awaitingRecovery = Boolean((currentOrder ? currentOrder.record.disruption : actualRecord?.disruption) && !completed
    && (!assignment || ["remote_pending", "remote_declined"].includes(assignment.mode) || currentOrder?.infeasible_slot));
  const actualInspection = latestActual(actualRecord, "inspection");
  const actualDispatch = latestActual(actualRecord, "dispatch");
  const actualArrival = latestActual(actualRecord, "arrival");
  const actualByMilestone: Record<Milestone, ActualMilestone | undefined> = {
    inspection: actualInspection,
    dispatch: actualDispatch,
    arrival: actualArrival,
  };
  const nextMilestone = (["inspection", "dispatch", "arrival"] as const).find(stage => !isSuccessful(stage, actualByMilestone[stage]));
  const milestoneContext = `${releaseKey}:${nextMilestone ?? "completed"}`;
  const selectedMilestone = milestoneOverride?.context === milestoneContext
    ? milestoneOverride.stage : nextMilestone ?? "arrival";
  const setSelectedMilestone = useCallback((stage: Milestone) => {
    setMilestoneOverride({ context: milestoneContext, stage });
  }, [milestoneContext]);
  const lastIssue = currentPlan?.dispatch_issues?.at(-1);
  const inspectionChecklist = currentPlan?.inspection_checklist;
  const inspectionItems = inspectionChecklist?.items ?? [];
  const inspectionBlocked = Boolean(unsavedChecks.inspection ||
    (currentPlan?.dispatch_documents_required || inspectionChecklist?.reviewed) &&
    (!inspectionChecklist?.reviewed || !inspectionItems.length ||
      inspectionItems.some(item => item.result !== "passed" && item.result !== "not_applicable")));
  const currentDocuments = issuedShipmentMatches(lastIssue, currentPlan?.dispatch_draft);
  const shipmentPackages = currentPlan?.dispatch_draft?.packages ?? [];
  const packingVerified = shipmentPackages.length > 0 && shipmentPackages.every(item => item.checked);
  const dispatchBlocked = Boolean(unsavedChecks.dispatch ||
    currentPlan?.dispatch_documents_required && (!currentDocuments || !packingVerified));
  const allReleasesSuccessful = useMemo(() => {
    if (!data) return false;
    const plans = data.record.releases?.length ? data.record.releases : [data.record];
    return plans.length > 0 && plans.every(plan => (['inspection', 'dispatch', 'arrival'] as Milestone[]).every(stage => isSuccessful(stage, plan.actual?.[stage])));
  }, [data]);

  useEffect(() => {
    if (!previewRequest) return;
    let active = true;
    const body: PlanBody = { ...JSON.parse(previewRequest), preview_at: new Date().toISOString() };
    void productApi.previewDelivery(deal.id, body).then(proposed => {
      if (active) setAutomaticPreview({ request: previewRequest,
        plan: { body, schedule: proposed, order: orderForRelease(proposed, deal.id, body.release_number ?? undefined) } });
    }).catch(reason => {
      if (active) setAutomaticPreview({ request: previewRequest,
        error: reason instanceof ApiError ? reason.message : "暂时无法生成安排预览，请重试。" });
    });
    return () => { active = false; };
  }, [deal.id, previewAttempt, previewRequest]);
  function updateValue<K extends keyof PlanValues>(key: K, value: PlanValues[K]) {
    if (inDrawer) setAdjustingConditions(true);
    setDrafts(current => ({ ...current, [releaseKey]: { ...values, [key]: value } }));
    setPreviewPlan(null);
    setPlanningError("");
    setSaveError("");
  }

  function previewBodyFromValues(nextValues: PlanValues) {
    if (!data) return { error: "交付信息仍在读取，请稍候。" };
    return planBodyFromValues(nextValues, data.revision, activeRelease, savedInputs, currentOrder?.assignment?.freight);
  }

  async function previewPlanFor(nextValues: PlanValues, setResult: (result: PlanPreview | null) => void, setError: (message: string) => void) {
    const prepared = previewBodyFromValues(nextValues);
    if (!prepared.body) {
      setResult(null);
      setError(prepared.error ?? "请补全交付条件后再试。");
      return;
    }
    setPlanningBusy(true);
    setError("");
    try {
      const proposed = await productApi.previewDelivery(deal.id, prepared.body);
      setResult({ body: prepared.body, schedule: proposed, order: orderForRelease(proposed, deal.id, activeRelease) });

    } catch (reason) {
      setResult(null);
      setError(reason instanceof ApiError ? reason.message : "暂时无法生成安排预览，请重试。");
    } finally {
      setPlanningBusy(false);
    }
  }

  function handlePreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inDrawer) {
      const result = previewBodyFromValues(values);
      if (!result.body) {
        setPlanningError(result.error ?? "请补全交付条件后再试。");
        return;
      }
      setPlanningError("");
      setAutomaticPreview(undefined);
      setAdjustingConditions(false);
      return;
    }
    void previewPlanFor(values, setPreviewPlan, setPlanningError);
  }

  async function applySavedPlan(updated: Schemas["DeliveryCase"], afterSave?: () => void) {
    state.setData(updated);
    setDrafts(current => {
      const next = { ...current };
      delete next[releaseKey];
      return next;
    });
    setPreviewPlan(null);
    setSaveError("");
    try {
      setSchedule(await productApi.getSchedule());
    } catch {
      invalidateApiRead("getSchedule");
    }
    onChanged();
    afterSave?.();
  }

  async function savePlan(body: PlanBody, afterSave?: () => void) {
    if (!editable || planningBusy) return;
    setPlanningBusy(true);
    onWorkflowPending?.(true);
    setSaveError("");
    try {
      const updated = await planSave.submit(body);
      if (updated) await applySavedPlan(updated, afterSave);
    } catch (reason) {
      setSaveError(reason instanceof ApiError ? reason.message : "暂时无法保存交付安排，请重试。");
      if (reason instanceof ApiError && reason.code === "stale_revision") state.retry();
    } finally {
      setPlanningBusy(false);
      onWorkflowPending?.(false);
    }
  }

  async function previewInspection(day: string, start?: string) {
    if (!basePreview || !visiblePreview || calendarBusy || planningBusy) return;
    setSaveError("");
    setCalendarPreview({ base: basePreview, plan: visiblePreview, busy: true });
    const body = { ...visiblePreview.body, inspection_day: day,
      inspection_start: start ?? visiblePreview.body.inspection_start };
    try {
      const proposed = await productApi.previewDelivery(deal.id, body);
      setCalendarPreview({ base: basePreview, plan: {
        body, schedule: proposed, order: orderForRelease(proposed, deal.id, activeRelease),
      } });
    } catch (reason) {
      setCalendarPreview({ base: basePreview, plan: visiblePreview });
      setSaveError(reason instanceof ApiError ? reason.message : "暂时无法更新验收预览，请重试。");
    }
  }

  function confirmPlan() {
    if (!visiblePreview?.order?.assignment || calendarBusy) return;
    const body = visiblePreview.body;
    const inspectionStart = visiblePreview.schedule.inspection_days?.length
      ? visiblePreview.order.assignment.slot.start : body.inspection_start;
    void savePlan({ ...body, inspection_day: undefined, inspection_start: inspectionStart });
  }

  function confirmImpact() {
    if (!editable || !planSave.pending || planningBusy) return;
    setPlanningBusy(true);
    setSaveError("");
    const confirmation = planSave.confirm();
    if (!confirmation) {
      setPlanningBusy(false);
      return;
    }
    void confirmation.then(updated => {
      if (updated) void applySavedPlan(updated, () => {
        if (editingMilestone) {
          setEditingMilestone(null);
          setEditDraft(null);
          setEditPreview(null);
        }
      });
    }).catch(reason => {
      setSaveError(reason instanceof ApiError ? reason.message : "排程变更未能保存，请重试。");
    }).finally(() => setPlanningBusy(false));
  }

  function beginEdit(milestone: Milestone) {
    if (!editable || !hasSavedInputs) return;
    setEditingMilestone(milestone);
    setEditDraft({ ...values });
    setEditPreview(null);
    setSaveError("");
  }

  function updateEdit<K extends keyof PlanValues>(key: K, value: PlanValues[K]) {
    setEditDraft(current => current ? { ...current, [key]: value } : current);
    setEditPreview(null);
  }

  function previewEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editDraft) return;
    void previewPlanFor(editDraft, setEditPreview, setSaveError);
  }

  function confirmEdit() {
    if (!editPreview?.order?.assignment) return;
    void savePlan(editPreview.body, closeEdit);
  }

  useEffect(() => {
    if (!reportThread) return;
    let active = true;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const feed = await productApi.getConversation(reportThread!);
        if (!active) return;
        const working = feed.items.some(item => item.pending && item.details?.action === "report_delay");
        invalidateApiRead("getSchedule");
        const updated = await productApi.getSchedule();
        if (!active) return;
        setSchedule(updated);
        if (!working) {
          state.retry();
          const order = updated.orders.find(item => item.deal_id === deal.id && !item.release_number);
          if (!order?.record.disruption) setActionError("无法登记此次变更，请刷新排程后重试。");
          setReportThread(null);
          return;
        }
      } catch {
        if (!active) return;
      }
      if (++attempts < 40) timer = setTimeout(check, 1500);
      else {
        setActionError("变更仍在登记，可重新打开排程查看。");
        setReportThread(null);
      }
    }
    timer = setTimeout(check, 700);
    return () => { active = false; clearTimeout(timer); };
    // Only restart polling when the report changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deal.id, reportThread]);

  async function reportInspector() {
    if (actionBusy || reportThread || !editable || activeRelease !== undefined) return;
    setActionPanel("options");
    setActionError("");
    if (actualRecord?.disruption) return;
    setActionBusy(true);
    try {
      const conversation = await productApi.openConversation(deal.id);
      await productApi.sendConversationMessage(conversation.id, crypto.randomUUID(),
        "买方验收员无法按原定时间到场。到货期限不变。", null, "report_delay");
      setReportThread(conversation.id);
    } catch (reason) {
      setActionError(reason instanceof ApiError ? reason.message : "暂时无法提交，请重试。");
    } finally {
      setActionBusy(false);
    }
  }

  async function saveCarrierEta(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const expected = toIso(carrierEta);
    if (!expected || !data || actionBusy) return;
    setActionBusy(true);
    setActionError("");
    try {
      state.setData(await productApi.updateCarrierEta(deal.id, {
        base_revision: data.revision, expected_arrival: expected, release_number: activeRelease,
      }));
      setEtaSaved(true);
      onChanged();
    } catch (reason) {
      setActionError(reason instanceof ApiError ? reason.message : "暂时无法保存，请重试。");
    } finally {
      setActionBusy(false);
    }
  }

  function startAction(panel: "options" | "eta" | null, nextTopic: DeliveryResearchTopic | null = null) {
    setActionPanel(panel);
    setTopic(nextTopic);
    setActionError("");
    setEtaSaved(false);
  }

  function openActual(milestone: Milestone, proposal?: ActualMilestone) {
    if (!editable || !currentPlan) return;
    const actual = proposal ?? actualByMilestone[milestone];
    setActualModal(milestone);

    setActualError("");
    setActualFieldErrors({});
    setActualDate(localInput(proposal?.actual_at ?? (actual && isSuccessful(milestone, actual) ? actual.actual_at : new Date().toISOString())));
    if (milestone === "inspection") {
      setInspectionOutcome(inspectionBlocked || proposal?.outcome === "failed" ? "failed" : "passed");
      setInspectionReason("");
    } else if (milestone === "dispatch") {
      setDispatchOutcome(dispatchBlocked || proposal?.outcome === "failed" ? "failed" : "dispatched");
      setDispatchReason("");
    } else {
      setArrivalOutcome(proposal?.outcome === "issue" ? "issue" : "received");
      setArrivalReason("");
      const documentId = actual?.document_id ?? "";
      const document = deal.documents.find(item => item.id === documentId);
      setReceiptChoice(documentId ? "deal-receipt" : "");
      setReceiptDocumentId(documentId);
      setReceiptFile(document ? document.title || document.latest_version.file_name : documentId ? "已关联签收单" : "");
      setReceiptVerified(!proposal && Boolean(actual?.receipt_confirmed));
    }
  }

  function closeActual() {
    setActualModal(null);
    setTopic(null);
    setActualError("");
    setActualFieldErrors({});
  }

  async function submitActual(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!actualModal || !data || !editable || !currentPlan) return;
    const errors: ActualFieldErrors = {};
    const actualAt = toIso(actualDate);
    if (!actualAt) errors.date = "请填写有效时间。";
    const outcome = actualModal === "inspection" ? inspectionOutcome : actualModal === "dispatch" ? dispatchOutcome : arrivalOutcome;
    if (!outcome) errors.outcome = "请选择结果。";
    if (actualModal === "arrival" && arrivalOutcome === "received" && !receiptVerified) {
      errors.verification = "请确认已核对签收信息。";
    }
    setActualFieldErrors(errors);
    if (Object.keys(errors).length || !actualAt) return;
    const previousStage = actualModal === "dispatch" ? "inspection" : actualModal === "arrival" ? "dispatch" : null;
    const previous = previousStage ? latestActual(currentPlan, previousStage) : undefined;
    if (previous?.actual_at && Date.parse(actualAt) < Date.parse(previous.actual_at)) {
      setActualError("实际时间不能早于上一节点的完成时间。");
      return;
    }
    const currentHistory = historyFor(currentPlan, actualModal);
    const last = currentHistory.at(-1);
    if (last?.actual_at && Date.parse(actualAt) < Date.parse(last.actual_at)) {
      setActualError("同一阶段的新记录不能早于上一次记录。");
      return;
    }
    setPlanningBusy(true);
    onWorkflowPending?.(true);
    setActualError("");
    try {
      const updated = await productApi.recordDeliveryActual(deal.id, {
        base_revision: data.revision,
        stage: actualModal,
        outcome,
        actual_at: actualAt,
        release_number: activeRelease,
        reason: actualModal === "inspection" ? inspectionReason.trim() : actualModal === "dispatch" ? dispatchReason.trim() : arrivalReason.trim(),
        document_id: actualModal === "arrival" ? receiptDocumentId || undefined : undefined,
        receipt_confirmed: actualModal === "arrival" && arrivalOutcome === "received" ? receiptVerified : false,
      });
      state.setData(updated);
      onChanged();
      try {
        setSchedule(await productApi.getSchedule());
      } catch {
        invalidateApiRead("getSchedule");
      }
      if (isSuccessful(actualModal, updated.record.releases?.find(release => release.number === activeRelease)?.actual?.[actualModal] ?? updated.record.actual?.[actualModal])) {
        setMilestoneOverride(undefined);
        setShowMilestoneDetails(false);
      }
      closeActual();

    } catch (reason) {
      setActualError(reason instanceof ApiError ? reason.message : "实际结果未能保存，请重试。");
      if (reason instanceof ApiError && reason.code === "stale_revision") state.retry();
    } finally {
      setPlanningBusy(false);
      onWorkflowPending?.(false);
    }
  }

  async function toggleArchive() {
    if (!completed || !canManageLifecycle || archiveBusy) return;
    setArchiveBusy(true);
    setArchiveError("");
    try {
      await productApi.updateDeal(deal.id, {
        base_revision: Math.max(deal.revision, data?.revision ?? 0),
        status: archived ? "active" : "archived",
      });
      setArchived(!archived);
      onChanged();
    } catch (reason) {
      setArchiveError(reason instanceof ApiError ? reason.message : "商机状态未能更新，请重试。");
    } finally {
      setArchiveBusy(false);
    }
  }

  const milestoneState = (milestone: Milestone): MilestoneState => {
    const actual = actualByMilestone[milestone];
    if (isSuccessful(milestone, actual)) return "done";
    if (milestone === "inspection") return "current";
    if (milestone === "dispatch") return isSuccessful("inspection", actualInspection) ? "current" : "future";
    return isSuccessful("dispatch", actualDispatch) ? "current" : "future";
  };

  function renderPlanning() {
    const activeFreight = savedInputs?.freight ?? [];
    const proposalAssignment = previewAssignment;

    const proposalError = currentPreview?.error || (visiblePreview && !proposalAssignment ? "请调整验收窗口、运输时长或买方期限。" : "");
    const showConditions = !inDrawer || adjustingConditions || (!prepared?.body && editable);
    const arrival = proposalAssignment?.freight.arrival;
    const margin = arrival && values.dueAt ? (parseLocal(values.dueAt) - parseLocal(arrival)) / MS_PER_MINUTE : Number.NaN;
    return <div className={styles.layout}>
      {showConditions && <section className={styles.card} aria-labelledby={`${formId}-planning-heading`}>
        <form id={`${formId}-planning-form`} className={styles.plannerForm} onSubmit={handlePreview}>
          <div className={styles.cardScroll}>
            <header className={styles.cardHeader}><h3 id={`${formId}-planning-heading`}>交付条件</h3><span className={styles.localTag}>北京时间</span></header>
            <div className={styles.planningFields}>
              <InputField label="买方到货期限" required><DeliveryDateTime required value={values.dueAt} disabled={!editable || planningBusy} onChange={event => updateValue("dueAt", event.target.value)} /></InputField>
              <InputField label="预计运输时长" required={!activeFreight.length}><div className={styles.inputWithUnit}><input type="number" min="0.0166666667" step="any" required={!activeFreight.length} value={values.transitHours} disabled={!editable || planningBusy} onChange={event => updateValue("transitHours", event.target.value)} /><span>小时</span></div></InputField>
              <InputField label="我方最早可验收" required><DeliveryDateTime required value={values.readyAt} disabled={!editable || planningBusy} onChange={event => updateValue("readyAt", event.target.value)} /></InputField>
              <InputField label="验收时长" required><div className={styles.inputWithUnit}><input type="number" min="1" max="1440" step="1" required value={values.testMinutes} disabled={!editable || planningBusy} onChange={event => updateValue("testMinutes", event.target.value)} /><span>分钟</span></div></InputField>
              <InputField label="买方可验收开始" required><DeliveryDateTime required value={values.buyerAvailableFrom} disabled={!editable || planningBusy} onChange={event => updateValue("buyerAvailableFrom", event.target.value)} /></InputField>
              <InputField label="买方可验收结束" required><DeliveryDateTime required value={values.buyerAvailableUntil} disabled={!editable || planningBusy} onChange={event => updateValue("buyerAvailableUntil", event.target.value)} /></InputField>
            </div>
            <section className={styles.transportTiming} aria-labelledby={`${formId}-transport-heading`}>
              <h4 id={`${formId}-transport-heading`}>交运时间</h4>
              <div className={styles.contextFields}>
                <InputField label="验收后准备"><div className={styles.inputWithUnit}><input type="number" min="0" step="1" value={values.releaseMinutes} disabled={!editable || planningBusy} onChange={event => updateValue("releaseMinutes", event.target.value)} /><span>分钟</span></div></InputField>
                <InputField label="截货时间"><DeliveryDateTime value={values.cargoCutoff} disabled={!editable || planningBusy} onChange={event => updateValue("cargoCutoff", event.target.value)} /></InputField>
                <InputField label="固定发运时间"><DeliveryDateTime value={values.departureAt} disabled={!editable || planningBusy} onChange={event => updateValue("departureAt", event.target.value)} /></InputField>
                {values.buyerBackupFrom && values.buyerBackupUntil && <>
                  <small>RFQ 备选验收窗口 {displayTime(values.buyerBackupFrom)}–{displayTime(values.buyerBackupUntil)}</small>
                  <InputField label="备选班次截货"><DeliveryDateTime value={values.backupCutoff ?? ""} disabled={!editable || planningBusy} onChange={event => updateValue("backupCutoff", event.target.value)} /></InputField>
                  <InputField label="备选班次发运"><DeliveryDateTime value={values.backupDeparture ?? ""} disabled={!editable || planningBusy} onChange={event => updateValue("backupDeparture", event.target.value)} /></InputField>
                </>}
              </div>
              {activeFreight.length ? <details className={styles.contextDisclosure}>
                <summary>保留已保存的固定运输选项</summary>
                <div className={styles.contextGrid}>{activeFreight.map((freight, index) => <div key={`${freight.label}-${index}`}><span>{freight.label}</span><strong>{displayTime(freight.cutoff)} 截货 · {displayTime(freight.departure)} 发运 · {displayTime(freight.arrival)} 到货</strong></div>)}</div>
                <p>时间字段对应当前所选运输安排，其他运输选项保留。</p>
              </details> : null}
            </section>
            {scheduleError ? <p className={styles.inlineError} role="alert"><Icon name="warning" size={14} />{scheduleError}<button type="button" className={styles.contextLink} onClick={retrySchedule}>重试</button></p> : null}
            {saveError ? <p className={styles.inlineError} role="alert"><Icon name="warning" size={14} />{saveError}</p> : null}
            {planningError ? <p className={styles.inlineError} role="alert">{planningError}</p> : null}
          </div>
          {!inDrawer && <footer className={styles.formActions}><Button type="submit" className={handoverStyles.handover} disabled={!editable || planningBusy}>{planningBusy ? "正在预览…" : "预览安排"}</Button></footer>}
        </form>
      </section>}
      {(!inDrawer || !showConditions) && <section className={styles.card} aria-labelledby={`${formId}-proposal-heading`}>
        <div className={styles.cardScroll}>
          <header className={styles.cardHeader}><h3 id={`${formId}-proposal-heading`}>安排预览</h3></header>
          {proposalAssignment && <p className={styles.arrivalMargin} data-late={margin < 0 || undefined}>
            到货期限 {displayTime(values.dueAt)} · {marginLabel(margin)}
          </p>}
          {visiblePreview && <InspectionDayCalendar schedule={visiblePreview.schedule} assignment={proposalAssignment}
            duration={visiblePreview.body.inputs.test_minutes} pickedStart={visiblePreview.body.inspection_start} busy={calendarBusy || planningBusy || !editable || Boolean(planSave.pending)}
            onDay={day => void previewInspection(day)}
            onStart={start => { if (visiblePreview.schedule.inspection_day) void previewInspection(visiblePreview.schedule.inspection_day, start); }} />}
          {calendarBusy && <p role="status" className={styles.calendarGap}>正在更新验收安排…</p>}
          {!inDrawer && saveError && <p className={styles.inlineError} role="alert">{saveError}</p>}
          {proposalAssignment ? null : proposalError ? <div className={styles.emptyProposal} data-error="true"><Icon name="warning" size={24} /><strong>{currentPreview?.error ? "未能生成交付安排" : "暂无可用的交付安排"}</strong><p>{proposalError}</p></div>
            : <div className={styles.emptyProposal} role="status"><Icon name="calendar" size={24} /><strong>{automaticPreviewBusy ? "正在计算交付安排…" : hasSavedInputs ? "当前安排尚未生成" : "填写时间后预览安排"}</strong></div>}
          {inDrawer && saveError && <p className={styles.inlineError} role="alert">{saveError}</p>}
          {planSave.pending ? <ScheduleImpact preview={planSave.pending.preview} busy={planningBusy} onConfirm={confirmImpact} onCancel={planSave.cancel} /> : null}
        </div>
        {!inDrawer && <footer className={styles.formActions}><Button type="button" className={handoverStyles.handover} disabled={!previewAssignment || !editable || planningBusy || calendarBusy} onClick={confirmPlan}>确认安排</Button></footer>}
      </section>}
    </div>;
  }

  function selectedPlannedTimes() {
    if (!assignment) return null;
    return {
      inspectionStart: assignment.slot.start,
      inspectionEnd: assignment.test_end,
      departure: assignment.freight.departure,
      arrival: currentPlan?.carrier_eta ?? assignment.freight.arrival,
    };
  }

  function selectedDetail() {
    const planned = selectedPlannedTimes();
    const actual = actualByMilestone[selectedMilestone];
    const proposalHistory = (actualRecord?.actual_proposals?.[selectedMilestone] ?? []).filter(proposal => !historyFor(actualRecord, selectedMilestone).some(record => record.actual_at && proposal.actual_at && Date.parse(record.actual_at) === Date.parse(proposal.actual_at) && record.outcome === proposal.outcome && record.document_id === proposal.document_id));
    const plannedTime = selectedMilestone === "inspection" && planned
      ? displayInspectionWindow(planned.inspectionStart, planned.inspectionEnd)
      : displayTime(selectedMilestone === "dispatch" ? planned?.departure : planned?.arrival);
    const blocked = selectedMilestone === "inspection" ? inspectionBlocked
      : selectedMilestone === "dispatch" ? !isSuccessful("inspection", actualInspection) || dispatchBlocked
      : !isSuccessful("dispatch", actualDispatch);
    return <section className={styles.detailCard} id={`${formId}-milestone-detail`} aria-labelledby={`${formId}-milestone-heading`}>
      <div className={styles.detailCopy}>
        <div className={styles.detailTitleRow}>
          <h2 id={`${formId}-milestone-heading`}>{milestoneTitle(selectedMilestone)}</h2>
          <button type="button" className={styles.editButton} disabled={!editable || planningBusy || !hasSavedInputs} onClick={() => beginEdit(selectedMilestone)}><Icon name="edit" size={13} />编辑</button>
        </div>
        {selectedMilestone === "arrival" ? <p className={styles.timingSummary}>
          {!inDrawer && <><span>预计到货 {plannedTime}</span><span aria-hidden="true">·</span></>}
          <span>买方期限 {displayTime(actualRecord?.inputs?.due_at)}</span>
        </p> : !inDrawer && <p>计划时间 {plannedTime}</p>}
        {actual ? <p className={styles.actualLine}><Icon name={isSuccessful(selectedMilestone, actual) ? "check" : "warning"} size={13} />实际{milestoneTitle(selectedMilestone)} {milestoneOutcomeLabel(selectedMilestone, actual.outcome)} · {displayTime(actual.actual_at ?? actual.actual_date)}</p> : null}
        {actual?.document_id ? <p className={styles.recordAttachment}><Icon name="file" size={14} />已关联签收文件</p> : null}
        {proposalHistory.map((proposal,index) => <p className={styles.blockedNote} key={`${proposal.receipt.at}-${index}`}>
          待确认 · {displayTime(proposal.actual_at ?? proposal.actual_date)} · {milestoneOutcomeLabel(selectedMilestone,proposal.outcome)}
          {proposal.document_id && <a className={styles.contextLink} href={`/api/v1/deals/${deal.id}/documents/${proposal.document_id}/file`} target="_blank" rel="noreferrer">查看依据</a>}
          <button type="button" className={styles.contextLink} disabled={!editable || planningBusy || blocked} onClick={() => openActual(selectedMilestone,proposal)}>核对并记录</button>
        </p>)}
        {blocked && (!inDrawer || (selectedMilestone === "dispatch" && !isSuccessful("inspection", actualInspection))
          || (selectedMilestone === "arrival" && !isSuccessful("dispatch", actualDispatch))) ? <p className={styles.blockedNote}>{selectedMilestone === "inspection" ? "请完成并保存验收清单。"
          : selectedMilestone === "arrival" ? "确认发运后才能确认到货。"
          : !isSuccessful("inspection", actualInspection) ? "验收通过后才能确认发运。"
          : "请生成发运单据并核对全部包装。"}</p> : null}
      </div>
      <div className={styles.detailActions}>
        {!inDrawer && data?.record.order && selectedMilestone !== "arrival" && <Button type="button" className={styles.secondaryButton}
          onClick={() => setPreparation(selectedMilestone)}>{selectedMilestone === "inspection" ? "验收清单" : "发运单据"}</Button>}
        {!inDrawer && selectedMilestone === "inspection" && awaitingRecovery ? <Button type="button" className={styles.secondaryButton} disabled={!editable || !schedule} onClick={() => { setCalendarMode("manage"); setCalendarOpen(true); }}>处理验收安排</Button> : null}
        {!inDrawer && !isSuccessful(selectedMilestone, actual) ? <Button type="button" className={styles.secondaryButton} disabled={!editable || planningBusy || blocked} onClick={() => openActual(selectedMilestone)}>记录{milestoneTitle(selectedMilestone)}结果</Button> : null}
      </div>
    </section>;
  }

  function renderHistorySection(milestone: Milestone) {
    const records = historyFor(actualRecord, milestone);
    return <section className={styles.inspectionHistory} aria-labelledby={`${formId}-${milestone}-records-heading`}>
      <h3 id={`${formId}-${milestone}-records-heading`}>{milestoneTitle(milestone)}</h3>
      {records.length ? <ol>{records.map((record, index) => <li key={`${milestone}-${index}-${record.actual_at ?? record.actual_date ?? "record"}`}>
        <div><time dateTime={record.actual_at ?? record.actual_date ?? undefined}>{displayTime(record.actual_at ?? record.actual_date)}</time><strong data-passed={isSuccessful(milestone, record)}>{milestoneOutcomeLabel(milestone, record.outcome)}</strong></div>
        {record.document_id ? <p className={styles.recordAttachment}><Icon name="file" size={14} />已关联签收文件</p> : null}
        {record.receipt.text ? <p>{record.receipt.text}</p> : null}
      </li>)}</ol> : <p className={styles.recordEmpty}>暂无记录</p>}
      {actualRecord?.actual_proposals?.[milestone]?.length ? <p className={styles.recordEmpty}>另有 {actualRecord.actual_proposals[milestone].length} 条候选记录待核验。</p> : null}
    </section>;
  }

  function renderReleaseSwitch() {
    if (releaseRows.length <= 1) return null;
    return <div className={styles.timelineTools} role="group" aria-label="交付批次">
      {releaseRows.map(row => <button key={row.number} type="button" className={styles.headerTool} aria-pressed={activeRelease === row.number} disabled={planningBusy || actionBusy} onClick={() => {
        if (row.number === activeRelease) return;
        setSelectedRelease(row.number);
        onSelectRelease?.(row.number);
        setPreviewPlan(null);
        setAdjustingConditions(false);
        closeEdit();
        closeActual();
        startAction(null);
        setMilestoneOverride(undefined);
        setShowMilestoneDetails(false);
      }}>
        第 {row.number} 批{Object.entries(row.items).map(([model, count]) => ` · ${model} × ${count}`)}
      </button>)}
    </div>;
  }

  function renderMilestones(readOnly = false) {
    const proposed = showPlanning ? previewAssignment : null;
    const planned = proposed ? {
      inspectionStart: proposed.slot.start, inspectionEnd: proposed.test_end,
      departure: proposed.freight.departure, arrival: proposed.freight.arrival,
    } : selectedPlannedTimes();
    const stageTimes: Record<Milestone, string> = {
      inspection: actualInspection?.actual_at ? displayTime(actualInspection.actual_at) : planned ? displayInspectionWindow(planned.inspectionStart, planned.inspectionEnd) : "—",
      dispatch: displayTime(actualDispatch?.actual_at ?? planned?.departure),
      arrival: displayTime(actualArrival?.actual_at ?? planned?.arrival),
    };
    return <div className={styles.timeline} role={inDrawer || readOnly ? "group" : "tablist"} aria-label="交付里程碑">
      {(["inspection", "dispatch", "arrival"] as Milestone[]).map((milestone, index) => {
        const stateValue = milestoneState(milestone);
        const status = stateValue === "done" ? "已完成" : stateValue === "current" ? "进行中" : "待处理";
        const timeLabel = stageTimes[milestone];
        const dateAndTime = /^(\S+)\s+(.+)$/.exec(timeLabel);
        const content = <>
          <span className={styles.milestoneDot}>{stateValue === "done" ? <Icon name="check" size={11} /> : null}</span>
          <strong>{milestoneTitle(milestone)}</strong>
          <small className={styles.milestoneTime}>{dateAndTime
            ? <>{dateAndTime[1]}{" "}<span>{dateAndTime[2]}</span></> : timeLabel}</small>
        </>;
        return <span className={styles.timelineItem} key={milestone}>
          {readOnly ? <span className={styles.milestone} data-state={stateValue}>{content}</span> : <button type="button" className={styles.milestone} data-state={stateValue} aria-label={`${milestoneTitle(milestone)}，${stageTimes[milestone]}，${status}`} aria-selected={inDrawer ? undefined : selectedMilestone === milestone} role={inDrawer ? undefined : "tab"}
            aria-expanded={inDrawer ? showMilestoneDetails && selectedMilestone === milestone : undefined}
            aria-controls={inDrawer && showMilestoneDetails && selectedMilestone === milestone ? `${formId}-milestone-detail` : undefined}
            onClick={() => {
              setShowMilestoneDetails(!showMilestoneDetails || selectedMilestone !== milestone);
              setSelectedMilestone(milestone);
            }}>
            {content}
          </button>}
          {index < 2 ? <span className={styles.connector} aria-hidden="true" data-state={stateValue} /> : null}
        </span>;
      })}
    </div>;
  }

  function renderTimeline() {
    return <div className={styles.confirmedView}>
      <section className={styles.timelineCard} aria-labelledby={`${formId}-timeline-heading`}>
        <header className={styles.timelineHeader} data-tools-only={inDrawer || undefined}>
          <h2 id={`${formId}-timeline-heading`} className={inDrawer ? "sr-only" : undefined}>交付进度</h2>
          <div className={styles.timelineTools}>
            <button type="button" className={styles.headerTool} disabled={!schedule} onClick={() => { setCalendarMode("day"); setCalendarOpen(true); }}><Icon name="calendar" size={13} />当天安排</button>
            <button type="button" className={styles.headerTool} onClick={() => setRecordsOpen(true)}><Icon name="clock" size={13} />交付记录</button>
          </div>
        </header>
        {renderMilestones()}
        {inDrawer && nextMilestone !== "dispatch" && currentStep}
        {inDrawer && optionsPanel}
        {(!inDrawer || showMilestoneDetails) && selectedDetail()}
        {inDrawer && data?.record.order && selectedMilestone !== "arrival" &&
          (selectedMilestone === "inspection" || isSuccessful("inspection", actualInspection)) &&
          renderPreparation(selectedMilestone)}
        {inDrawer && nextMilestone === "dispatch" && currentStep}
        {(!inDrawer || completed) && <footer className={styles.completionFooter}>
          <div>{completed ? <><strong>交付已完成</strong>{!inDrawer && <small>实际到货 {displayTime(actualArrival?.actual_at ?? actualArrival?.actual_date)}</small>}</> : null}{archiveError ? <small role="alert">{archiveError}</small> : null}</div>
          <div className={styles.completionActions}>
            {completed && canManageLifecycle ? <Button type="button" className={styles.archiveButton} disabled={archiveBusy} onClick={() => void toggleArchive()}>{archived ? "恢复商机" : "归档商机"}</Button> : null}
            {(!completed || !inDrawer) && completionButton}
          </div>
        </footer>}
        {saveError ? <p className={styles.inlineError} role="alert"><Icon name="warning" size={14} />{saveError}</p> : null}
      </section>
    </div>;
  }

  const completionButton = <Button type="button" className={handoverStyles.handover} disabled={!editable || planningBusy || completed || !allReleasesSuccessful} onClick={() => {
              if (!data || !allReleasesSuccessful) return;
              setPlanningBusy(true);
              onWorkflowPending?.(true);
              setSaveError("");
              void productApi.completeDelivery(deal.id, { base_revision: data.revision, reason: "团队已确认全部实际交付里程碑" }).then(updated => {
                state.setData(updated);
                onChanged();
              }).catch(reason => {
                setSaveError(reason instanceof ApiError ? reason.message : "交付未能完成，请重试。");
              }).finally(() => {
                setPlanningBusy(false);
                onWorkflowPending?.(false);
              });
            }}>{completed ? "交付已完成" : "完成交付"}</Button>;
  const failed = nextMilestone && actualByMilestone[nextMilestone];
  const recoveryOpen = nextMilestone === "inspection" && (awaitingRecovery || Boolean(reportThread || (actionBusy && actionPanel === "options")));
  const nextAction = nextMilestone === "dispatch" ? "记录发运" : nextMilestone === "arrival" ? "确认到货"
    : failed ? "记录复验结果" : "记录验收结果";
  const planningActions = adjustingConditions || (!prepared?.body && editable)
    ? <Button key="update-preview" type="submit" form={`${formId}-planning-form`} className={handoverStyles.handover} disabled={planningBusy}>更新交付预览</Button>
    : <>
      {editable && <Button key="adjust-conditions" type="button" tone="quiet" className={styles.adjustConditions} disabled={planningBusy} onClick={event => {
        event.preventDefault();
        setAdjustingConditions(true);
        setSaveError("");
        planSave.cancel();
      }}>调整条件</Button>}
      {currentPreview?.error && <Button type="button" tone="quiet" disabled={!editable || planningBusy} onClick={() => {
        setAutomaticPreview(undefined);
        setPreviewAttempt(count => count + 1);
        state.retry();
      }}>重试预览</Button>}
      {previewAssignment && !planSave.pending && <Button type="button" className={handoverStyles.handover} disabled={!editable || planningBusy || calendarBusy}
        onClick={confirmPlan}>确认交付安排</Button>}
  </>;

  const actualForm = actualModal && <form className={styles.modalForm} onSubmit={event => void submitActual(event)} noValidate>
        <InputField label="实际时间" required error={actualFieldErrors.date || actualError} errorId={`${actualFieldId}-date-error`}>
          <DeliveryDateTime required aria-label="实际时间" aria-invalid={Boolean(actualFieldErrors.date || actualError) || undefined} aria-describedby={actualFieldErrors.date || actualError ? `${actualFieldId}-date-error` : undefined} value={actualDate} onChange={event => { setActualDate(event.target.value); setActualError(""); setActualFieldErrors(current => ({ ...current, date: undefined })); }} />
        </InputField>
        {actualModal === "inspection" ? <>
          <InputField label="验收结果" required error={actualFieldErrors.outcome} errorId={`${actualFieldId}-outcome-error`}><select required aria-label="验收结果" value={inspectionOutcome} onChange={event => { setInspectionOutcome(event.target.value as "passed" | "failed"); setActualFieldErrors(current => ({ ...current, outcome: undefined })); }}><option value="passed" disabled={inspectionBlocked}>通过</option><option value="failed">未通过</option></select></InputField>
          {inspectionOutcome === "failed" ? <InputField label="未通过原因"><textarea rows={3} value={inspectionReason} onChange={event => setInspectionReason(event.target.value)} placeholder="记录发现的问题，便于后续复验" /></InputField> : null}
        </> : null}
        {actualModal === "dispatch" ? <>
          <InputField label="发运结果" required error={actualFieldErrors.outcome} errorId={`${actualFieldId}-outcome-error`}><select required aria-label="发运结果" value={dispatchOutcome} onChange={event => { setDispatchOutcome(event.target.value as "dispatched" | "failed"); setActualFieldErrors(current => ({ ...current, outcome: undefined })); }}><option value="dispatched" disabled={dispatchBlocked}>已发运</option><option value="failed">未能发运</option></select></InputField>
          {dispatchOutcome === "failed" ? <InputField label="未能发运原因"><textarea rows={3} value={dispatchReason} onChange={event => setDispatchReason(event.target.value)} placeholder="例如：承运人未提货" /></InputField> : null}
        </> : null}
        {actualModal === "arrival" ? <>
          <InputField label="到货结果" required error={actualFieldErrors.outcome} errorId={`${actualFieldId}-outcome-error`}><select required aria-label="到货结果" value={arrivalOutcome} onChange={event => { setArrivalOutcome(event.target.value as "received" | "issue"); setActualFieldErrors(current => ({ ...current, outcome: undefined, verification: undefined })); }}><option value="received">完整签收</option><option value="issue">存在问题</option></select></InputField>
          {arrivalOutcome === "issue" ? <InputField label="问题说明"><textarea rows={3} value={arrivalReason} onChange={event => setArrivalReason(event.target.value)} placeholder="例如：缺货、损坏或拒收" /></InputField> : null}
          <DeliveryReceiptPicker
            dealId={deal.id}
            baseRevision={data?.revision ?? deal.revision}
            documents={deal.documents}
            choice={receiptChoice}
            fileName={receiptFile}
            documentId={receiptDocumentId}
            canEdit={editable && !planningBusy}
            optional
            onChange={(choice, name, documentId) => { setReceiptChoice(choice); setReceiptFile(name); setReceiptDocumentId(documentId); setReceiptVerified(false); }}
            onUploaded={async () => {
              const updated = await productApi.getDelivery(deal.id);
              state.setData(updated);
              onChanged();
            }}
          />
          {arrivalOutcome === "received" ? <>
            <fieldset className={styles.verificationList}>
              <label><input type="checkbox" required aria-required="true" aria-invalid={Boolean(actualFieldErrors.verification) || undefined} aria-describedby={actualFieldErrors.verification ? `${actualFieldId}-verification-error` : undefined} checked={receiptVerified} onChange={event => { setReceiptVerified(event.target.checked); setActualFieldErrors(current => ({ ...current, verification: undefined })); }} /><span>已确认买方完整收货，型号、数量及到货日期无误<span className={styles.requiredMark} aria-hidden="true">*</span></span></label>
              {actualFieldErrors.verification ? <p className={styles.fieldError} id={`${actualFieldId}-verification-error`} role="alert">{actualFieldErrors.verification}</p> : null}
            </fieldset>
            <InputField label="备注"><textarea rows={2} value={arrivalReason} onChange={event => setArrivalReason(event.target.value)} placeholder="可留空" /></InputField>
          </> : null}
        </> : null}
        <div className={styles.modalActions}><Button type="submit" className={`${handoverStyles.handover} ${styles.confirmButton}`} disabled={planningBusy || (actualModal === "inspection" ? inspectionOutcome === "passed" && inspectionBlocked
          : actualModal === "dispatch" ? !isSuccessful("inspection", actualInspection) || (dispatchOutcome === "dispatched" && dispatchBlocked)
          : !isSuccessful("dispatch", actualDispatch))}>{actualModal === "inspection" && inspectionOutcome === "passed" && (currentPlan?.dispatch_documents_required || inspectionChecklist?.reviewed) ? "确认验收并交接" : `保存${milestoneTitle(actualModal)}结果`}</Button><Button type="button" className={styles.secondaryButton} onClick={closeActual}>取消</Button></div>
      </form>;
  function preparationForm(mode: PreparationMode) {
    return <TwinDeliveryPreparation key={releaseKey} dealId={deal.id} releaseNumber={activeRelease} mode={mode}
      editable={editable && !completed && (mode === "inspection"
        ? !showPlanning && !isSuccessful("inspection", actualInspection)
        : !isSuccessful("dispatch", actualDispatch))}
      deliveryRevision={data?.revision} useChat={Boolean(inDrawer)} onChecksChanged={updateUnsavedChecks} onSave={updated => {
        state.setData(updated);
        onChanged();
      }} />;
  }

  function renderPreparation(mode: PreparationMode) {
    const title = mode === "inspection" ? "验收清单" : "发运单据";
    const heading = `${formId}-${mode}-preparation`;
    return <section className={styles.milestonePreparation} aria-labelledby={heading}
      ref={mode === "inspection" ? checklistRef : undefined}>
      <h3 id={heading}>{title}</h3>
      {preparationForm(mode)}
    </section>;
  }

  useEffect(() => {
    if (navigation?.section !== "inspection" || showPlanning || handledInspection.current === navigation.sequence) return;
    const frame = requestAnimationFrame(() => {
      handledInspection.current = navigation.sequence;
      setSelectedMilestone("inspection");
      setActualModal(null);
      requestAnimationFrame(() => checklistRef.current?.scrollIntoView({ block: "nearest" }));
    });
    return () => cancelAnimationFrame(frame);
  }, [navigation, showPlanning, setSelectedMilestone]);

  function closeEdit() {
    setEditingMilestone(null);
    setEditDraft(null);
    setEditPreview(null);
    setTopic(null);
    planSave.cancel();
  }

  const editPanel = editingMilestone && editDraft && <form className={styles.modalForm} onSubmit={previewEdit}>
        {editingMilestone === "inspection" ? <div className={styles.modalGrid}>
          <InputField label="备货就绪" required><DeliveryDateTime required value={editDraft.readyAt} onChange={event => updateEdit("readyAt", event.target.value)} /></InputField>
          <InputField label="验收时长" required><div className={styles.inputWithUnit}><input type="number" min="1" required value={editDraft.testMinutes} onChange={event => updateEdit("testMinutes", event.target.value)} /><span>分钟</span></div></InputField>
        </div> : null}
        {editingMilestone === "dispatch" && topic === "not_ready" &&
          <InputField label="新的备货就绪时间" required><DeliveryDateTime required value={editDraft.readyAt}
            onChange={event => updateEdit("readyAt", event.target.value)} /></InputField>}
        {editingMilestone === "dispatch" ? <div className={styles.modalGrid}>
          <InputField label="固定发运"><DeliveryDateTime value={editDraft.departureAt} onChange={event => updateEdit("departureAt", event.target.value)} /></InputField>
          <InputField label="预计运输时长"><div className={styles.inputWithUnit}><input type="number" min="0.0166666667" step="any" value={editDraft.transitHours} onChange={event => updateEdit("transitHours", event.target.value)} /><span>小时</span></div></InputField>
          <InputField label="截货时间"><DeliveryDateTime value={editDraft.cargoCutoff} onChange={event => updateEdit("cargoCutoff", event.target.value)} /></InputField>
        </div> : null}
        {editingMilestone === "arrival" ? <InputField label="买方到货期限" required><DeliveryDateTime required value={editDraft.dueAt} onChange={event => updateEdit("dueAt", event.target.value)} /></InputField> : null}
        <div className={styles.modalActions}><Button type="submit" className={styles.previewButton} disabled={planningBusy}>预览修订安排</Button><Button type="button" className={styles.secondaryButton} onClick={closeEdit}>取消</Button></div>
        {editPreview ? <div className={styles.revisionPreview} data-error={!editPreview.order?.assignment || undefined}>{editPreview.order?.assignment ? <><strong>调整后安排</strong><p>{displayTime(editPreview.order.assignment.slot.start)}–{displayTime(editPreview.order.assignment.test_end)} 验收 · {displayTime(editPreview.order.assignment.freight.departure)} 发运 · {displayTime(editPreview.order.assignment.freight.arrival)} 到货</p><Button type="button" className={`${handoverStyles.handover} ${styles.confirmButton}`} disabled={planningBusy} onClick={confirmEdit}>确认修改</Button></> : <p role="alert"><Icon name="warning" size={14} />当前条件无法满足，请调整时间后重试。</p>}</div> : null}
        {planSave.pending ? <ScheduleImpact preview={planSave.pending.preview} busy={planningBusy} onConfirm={confirmImpact} onCancel={planSave.cancel} /> : null}
        {saveError ? <p className={styles.inlineError} role="alert"><Icon name="warning" size={14} />{saveError}</p> : null}
      </form>;

  const canShowChanges = !showPlanning && !completed && !actualModal && !editingMilestone && !actionPanel
    && editable && nextMilestone && !recoveryOpen && !failed;
  const deliveryPrompts = <div className={styles.deliveryPromptList} id={`${formId}-delivery-changes`}>
      {nextMilestone === "inspection" && <>
        {activeRelease === undefined && assignment && <Button tone="quiet" disabled={!!reportThread || actionBusy}
          onClick={() => { startAction("options"); void reportInspector(); }}>买方验收员无法按原定时间到场</Button>}
        {schedule && assignment && <Button tone="quiet" onClick={() => startAction("options")}>需要改期现场验收</Button>}
        {!awaitingRecovery && <Button tone="quiet" onClick={() => {
          startAction(null, "inspection_failed"); openActual("inspection"); setInspectionOutcome("failed");
        }}>验收未通过</Button>}
      </>}
      {nextMilestone === "dispatch" && hasSavedInputs && <>
        {dispatchBlocked && <Button tone="quiet" onClick={() => { openActual("dispatch"); }}>记录未能发运</Button>}
        <Button tone="quiet" onClick={() => { startAction(null, "carrier_changed"); beginEdit("dispatch"); }}>承运班次有变</Button>
        <Button tone="quiet" onClick={() => { startAction(null, "not_ready"); beginEdit("dispatch"); }}>货物未按时备妥</Button>
      </>}
      {nextMilestone === "arrival" && <>
        {!actualArrival && <Button tone="quiet" onClick={() => {
          startAction("eta", "arrival_delayed");
          setCarrierEta(localInput(currentPlan?.carrier_eta ?? assignment?.freight.arrival));
        }}>预计无法按时到货</Button>}
        <Button tone="quiet" onClick={() => {
          startAction(null, "receipt_issue"); openActual("arrival"); setArrivalOutcome("issue");
        }}>签收有异常</Button>
      </>}
  </div>;
  const choosingOptions = actionPanel === "options";
  const issueLabel = currentOrder?.infeasible_slot ? "原验收时段无法安排" : "买方验收员无法按原定时间到场";
  const stepIssue = recoveryOpen || choosingOptions || Boolean(failed);
  const showStepActions = !editingMilestone && actionPanel !== "eta" &&
    (recoveryOpen || choosingOptions || (nextMilestone === "inspection" ? !inspectionBlocked : Boolean(nextMilestone || allReleasesSuccessful)));
  const dispatchBlockNote = showStepActions && nextMilestone === "dispatch" && dispatchBlocked
    ? !currentDocuments ? "待生成发运单据" : unsavedChecks.dispatch ? "包装核对有未保存的更改" : "包装核对未完成"
    : null;
  const dispatchBlockId = `${formId}-dispatch-block`;
  const currentStep = !completed && (stepIssue || showStepActions) && <div
    className={styles.currentStep} data-issue={stepIssue || undefined}>
    <div className={styles.currentStepRow}>
      {stepIssue && <div className={styles.currentStepCopy}>
        {recoveryOpen || choosingOptions
          ? <><strong>验收待调整</strong><span>{recoveryOpen ? issueLabel : "需要改期现场验收"}</span></>
          : failed && nextMilestone && <strong>{milestoneOutcomeLabel(nextMilestone, failed.outcome)}</strong>}
      </div>}
      {showStepActions && <div className={styles.currentStepActions}>
        {dispatchBlockNote && <small id={dispatchBlockId} className={styles.stepActionNote}>{dispatchBlockNote}</small>}
        {recoveryOpen || choosingOptions ? <Button type="button" tone={choosingOptions ? "quiet" : "default"}
          aria-expanded={choosingOptions} aria-controls={choosingOptions ? `${formId}-delivery-options` : undefined}
          disabled={!choosingOptions && !schedule}
          onClick={() => startAction(choosingOptions ? null : "options")}>{choosingOptions ? "收起方案" : "查看并选择方案"}</Button>
          : nextMilestone ? <Button type="button" aria-describedby={dispatchBlockNote ? dispatchBlockId : undefined}
            disabled={!editable || planningBusy || (nextMilestone === "dispatch" && dispatchBlocked)} onClick={() => {
            setSelectedMilestone(nextMilestone);
            openActual(nextMilestone);
          }}>{nextAction}</Button> : allReleasesSuccessful ? completionButton : null}
      </div>}
    </div>
  </div>;

  const optionsPanel = choosingOptions && <section id={`${formId}-delivery-options`} className={styles.deliveryOptions}>
    {!inDrawer && <button type="button" className={styles.contextLink} onClick={() => startAction(null)}>‹ 返回交付</button>}
    {(actionBusy || reportThread) && <p role="status">正在登记验收变更…</p>}
    {schedule && !actionBusy && <SharedBenchCalendar compact allowReschedule schedule={schedule} dealId={deal.id}
      releaseNumber={activeRelease} onUpdate={updated => {
        setSchedule(updated);
        state.retry();
        onChanged();
        const revised = orderForRelease(updated, deal.id, activeRelease);
        if (revised?.assignment && !revised.infeasible_slot
          && !["remote_pending", "remote_declined"].includes(revised.assignment.mode)
          && (recoveryOpen || assignment?.slot.start !== revised.assignment.slot.start)) startAction(null);
      }}
      readOnly={!editable || Boolean(reportThread)}
      onSelectCurrent={() => startAction(null)} />}
  </section>;

  const screen = <div className={styles.preview} data-drawer={Boolean(inDrawer) || undefined}>
    {renderReleaseSwitch()}
    {scheduleError && !schedule && !showPlanning ? <p className={styles.inlineError} role="alert"><Icon name="warning" size={14} />{scheduleError}<button type="button" className={styles.contextLink} onClick={retrySchedule}>重试</button></p> : null}
    {!inDrawer && showPlanning && data?.record.order && <div className={styles.timelineTools}>
      <Button type="button" className={styles.secondaryButton} onClick={() => setPreparation("inspection")}>验收清单</Button>
      <Button type="button" className={styles.secondaryButton} onClick={() => setPreparation("dispatch")}>发运单据</Button>
    </div>}
    {(showPlanning || (inDrawer && actualModal)) && <div className={styles.planningTimeline}>
      {renderMilestones(true)}
    </div>}
    {inDrawer && actualModal ? actualForm : showPlanning ? renderPlanning() : renderTimeline()}
    {inDrawer && showPlanning && !actualModal && <>
      <div className={styles.guidedActionRow}>{planningActions}</div>
    </>}
    {!inDrawer && canShowChanges && <details className={styles.deliveryActionBox}><summary>处理变更</summary>{deliveryPrompts}</details>}
    {!inDrawer && optionsPanel}
    {actionPanel === "eta" && <form className={styles.deliveryActionBox} onSubmit={saveCarrierEta}>
      <button type="button" className={styles.contextLink} onClick={() => startAction(null)}>‹ 返回交付</button>
      <InputField label="承运方最新预计到货时间（北京时间）" required>
        <DeliveryDateTime required value={carrierEta} onChange={event => { setCarrierEta(event.target.value); setEtaSaved(false); }} />
      </InputField>
      {carrierEta && currentPlan?.inputs && <p>{marginLabel((Date.parse(currentPlan.inputs.due_at) - Date.parse(toIso(carrierEta) ?? "")) / MS_PER_MINUTE)}</p>}
      {etaSaved ? <p role="status">已保存，可在商机对话查看更新。</p> : <Button type="submit" disabled={actionBusy}>确认预计到货时间</Button>}
    </form>}
    {actionError && <p role="alert" className={styles.inlineError}>{actionError}</p>}
    {topic && (actionPanel || actualModal || editingMilestone) && <DeliveryActionSources key={`${deal.id}:${topic}`} dealId={deal.id} topic={topic} />}
    {!inDrawer && preparation && <Modal wide title={preparation === "inspection" ? "验收清单" : "发运单据"} close={() => setPreparation(null)}>
      {preparationForm(preparation)}
    </Modal>}
    {recordsOpen ? <Modal title="交付记录" close={() => setRecordsOpen(false)}>
      {renderHistorySection("inspection")}
      {renderHistorySection("dispatch")}
      {renderHistorySection("arrival")}
    </Modal> : null}
    {calendarOpen && schedule ? <InspectionScheduleDrawer
      schedule={schedule}
      dealId={deal.id}
      releaseNumber={activeRelease}
      date={assignment?.slot.start}
      mode={calendarMode}
      onUpdate={setSchedule}
      readOnly={!editable}
      onClose={() => setCalendarOpen(false)}
    /> : null}
    {editPanel && (inDrawer ? <section className={styles.deliveryActionBox}>{editPanel}</section>
      : <Modal title={`编辑${milestoneTitle(editingMilestone!)}安排`} close={closeEdit}>{editPanel}</Modal>)}
    {!inDrawer && actualModal && <Modal title={`记录${milestoneTitle(actualModal)}结果`} close={closeActual}>{actualForm}</Modal>}
  </div>;
  if (!inDrawer) return screen;
  return <section aria-label="交付工作区">
    {actualModal && <header className={styles.header}>
      <h2>记录{milestoneTitle(actualModal)}结果</h2>
    </header>}
    {screen}
  </section>;
}
