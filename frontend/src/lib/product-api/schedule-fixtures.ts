import type { components } from "@/lib/generated/api";

type Schemas = components["schemas"];

export type ScheduleFixtureState = {
    slots: Schemas["TestSlot"][];
    record: Schemas["DeliveryRecord"];
    unavailableDays: string[];
};

const clone = <T,>(value: T): T => structuredClone(value);
const factoryDay = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
});

function receipt(actor: string, at: string, text: string): Schemas["Receipt"] {
    return { actor, at, message_id: null, text };
}

function slot(label: string, start: string, end: string): Schemas["TestSlot"] {
    return { label, start, end };
}

function sameWindow(left: Schemas["TestSlot"], right: Schemas["TestSlot"]): boolean {
    return left.start === right.start && left.end === right.end;
}

export function sameSlotList(left: Schemas["TestSlot"][], right: Schemas["TestSlot"][]): boolean {
    if (left.length !== right.length) return false;
    return left.every((item, index) => item.label === right[index].label && sameWindow(item, right[index]));
}

export function orderedSlots(slots: Schemas["TestSlot"][]): Schemas["TestSlot"][] {
    return clone(slots).sort((left, right) => Date.parse(left.start) - Date.parse(right.start));
}

export function fixedSlot(record: Schemas["DeliveryRecord"]): Schemas["TestSlot"] | null {
    const rescheduled = record.reschedules?.at(-1)?.confirmed;
    if (rescheduled) return clone(rescheduled);
    if (record.disruption) return clone(record.disruption.slot);
    const restored = record.onsite_restorations?.at(-1)?.disruption.slot;
    return restored ? clone(restored) : null;
}

function candidate(
    record: Schemas["DeliveryRecord"],
    testSlot: Schemas["TestSlot"],
    ignoreDisruption = false,
): Schemas["Assignment"] | null {
    const inputs = record.inputs;
    if (!inputs) return null;
    const start = Date.parse(testSlot.start);
    const end = Date.parse(testSlot.end);
    const ready = Date.parse(inputs.ready_at);
    if (![start, end, ready].every(Number.isFinite) || start < ready) return null;
    const testEnd = start + inputs.test_minutes * 60_000;
    if (testEnd > end) return null;
    const available = testEnd + inputs.release_minutes * 60_000;
    const freight = inputs.freight
        .filter(option => available <= Date.parse(option.cutoff))
        .sort((left, right) => Date.parse(left.arrival) - Date.parse(right.arrival) || left.cost - right.cost)[0];
    if (!freight) return null;
    let mode: Schemas["Assignment"]["mode"] = "onsite";
    if (!ignoreDisruption && record.disruption) {
        if (!sameWindow(record.disruption.slot, testSlot)) return null;
        if (record.disruption.buyer_video_declined) mode = "remote_declined";
        else if (record.disruption.buyer && (record.disruption.qa_time || record.disruption.qa)
            && (record.disruption.qa_video || record.disruption.qa)) mode = "remote";
        else mode = "remote_pending";
    }
    return {
        slot: clone(testSlot),
        test_end: new Date(testEnd).toISOString(),
        freight: clone(freight),
        mode,
        lateness_seconds: Math.max(0, Math.floor((Date.parse(freight.arrival) - Date.parse(inputs.due_at)) / 1000)),
    };
}

function recoveryWindows(
    state: ScheduleFixtureState,
    current: Schemas["Assignment"] | null,
): Schemas["RecoveryWindow"][] {
    const currentSlot = current?.slot ?? fixedSlot(state.record);
    if (!currentSlot) return [];
    return availableFixtureSlots(state).filter(testSlot => !sameWindow(testSlot, currentSlot)).map(testSlot => ({
        slot: clone(testSlot),
        occupied_by: null,
        assignment: candidate(state.record, testSlot, true),
    }));
}

function currentAssignment(state: ScheduleFixtureState): {
    assignment: Schemas["Assignment"] | null;
    infeasibleSlot: Schemas["TestSlot"] | null;
} {
    const fixed = fixedSlot(state.record);
    if (fixed) {
        const assignment = state.slots.map(testSlot => sameWindow(testSlot, fixed) ? candidate(state.record, testSlot) : null)
            .find(Boolean) ?? null;
        return { assignment, infeasibleSlot: assignment ? null : fixed };
    }
    const options = availableFixtureSlots(state).map(testSlot => candidate(state.record, testSlot)).filter(
        (value): value is Schemas["Assignment"] => value !== null,
    );
    options.sort((left, right) => left.lateness_seconds - right.lateness_seconds
        || Date.parse(left.freight.arrival) - Date.parse(right.freight.arrival)
        || left.freight.cost - right.freight.cost);
    return { assignment: options[0] ?? null, infeasibleSlot: null };
}

function recoveryRecommendation(
    state: ScheduleFixtureState,
    assignment: Schemas["Assignment"] | null,
): Schemas["ScheduledOrder"]["recommended_recovery"] {
    const disruption = state.record.disruption;
    if (!disruption || !assignment) return null;
    const alternatives = recoveryWindows(state, assignment)
        .map(window => window.assignment)
        .filter((value): value is Schemas["Assignment"] => value !== null);
    if (assignment.mode === "remote_declined" || Object.keys(disruption.qa_blocked ?? {}).length > 0) {
        return alternatives.length ? "onsite" : null;
    }
    const best = alternatives.sort((left, right) => Date.parse(left.freight.arrival) - Date.parse(right.freight.arrival)
        || Date.parse(left.test_end) - Date.parse(right.test_end)
        || left.freight.cost - right.freight.cost)[0];
    if (!best) return "video";
    return Date.parse(best.freight.arrival) < Date.parse(assignment.freight.arrival) ? "onsite" : "video";
}

export function scheduleView(
    state: ScheduleFixtureState,
    dealId: string,
    title: string,
    revision: number,
): Schemas["SharedSchedule"] {
    const { assignment, infeasibleSlot } = currentAssignment(state);
    const windows = recoveryWindows(state, assignment);
    const fixed = fixedSlot(state.record);
    const available = availableFixtureSlots(state);
    const onTime = available.map(testSlot => candidate(state.record, testSlot, Boolean(state.record.disruption)))
        .filter((value): value is Schemas["Assignment"] => value !== null && value.lateness_seconds === 0);
    const latestOnTime = fixed
        ? assignment && assignment.mode !== "remote_declined" && assignment.lateness_seconds === 0 ? assignment.slot : null
        : onTime.at(-1)?.slot ?? null;
    return {
        slots: orderedSlots(state.slots),
        available_slots: orderedSlots(available),
        unavailable_days: [...state.unavailableDays],
        working_hours_configured: false,
        orders: [{
            deal_id: dealId,
            title,
            revision,
            record: clone(state.record),
            assignment: assignment ? clone(assignment) : null,
            latest_on_time_slot: latestOnTime,
            recovery_windows: windows,
            recommended_recovery: recoveryRecommendation(state, assignment),
            infeasible_slot: infeasibleSlot,
        }],
    };
}

function availableFixtureSlots(state: ScheduleFixtureState) {
    return state.slots.filter(slot => !state.unavailableDays.includes(factoryDay.format(new Date(slot.start))));
}

export function deliveryView(
    state: ScheduleFixtureState,
    revision: number,
): Schemas["DeliveryCase"] {
    return {
        revision,
        phase: state.record.rejected ? "rejected" : "ongoing",
        blockers: [],
        screening_hold: false,
        record: clone(state.record),
        packet: null,
        exceptions: [],
        waivable_risk: null,
        trade_reviews: [],
        trade_reviewer_id: null,
        qa_owner: null,
    };
}

export function createScheduleFixture(actor: string): ScheduleFixtureState {
    const slots = [
        slot("周一 · 共享验收台", "2027-01-04T09:00:00+08:00", "2027-01-04T11:00:00+08:00"),
        slot("周二 · 共享验收台", "2027-01-05T09:00:00+08:00", "2027-01-05T11:00:00+08:00"),
        slot("周二 11:00 · 共享验收台", "2027-01-05T11:00:00+08:00", "2027-01-05T13:00:00+08:00"),
    ];
    const orderAt = "2026-12-31T09:00:00+08:00";
    const inputs: Schemas["DeliveryInputs"] = {
        ready_at: "2027-01-01T09:00:00+08:00",
        due_at: "2027-01-06T17:00:00+08:00",
        test_minutes: 60,
        release_minutes: 120,
        buyer_timezone: "Europe/Berlin",
        freight: [
            {
                label: "常规海运",
                cutoff: "2027-01-05T14:00:00+08:00",
                departure: "2027-01-05T17:00:00+08:00",
                arrival: "2027-01-07T12:00:00+08:00",
                cost: 0,
            },
            {
                label: "优先航班",
                cutoff: "2027-01-05T12:00:00+08:00",
                departure: "2027-01-05T14:00:00+08:00",
                arrival: "2027-01-06T11:00:00+08:00",
                cost: 3200,
            },
        ],
    };
    const disruption: Schemas["Disruption"] = {
        slot: slots[0],
        reported: receipt(actor, orderAt, "买方验收员无法按原计划到场，正在确认替代验收方案。"),
        buyer: null,
        qa: null,
        qa_time: null,
        qa_video: null,
        qa_blocked: {},
        buyer_video_declined: null,
        leads: [
            {
                title: "远程视频见证（合成建议）",
                url: "https://local-fixture.invalid/recovery/video",
                action: "双方确认后可尝试实时视频见证。",
                technique: "video",
            },
            {
                title: "委托现场代表（合成建议）",
                url: "https://local-fixture.invalid/recovery/local-representative",
                action: "如需保留现场验收，可另行委托当地代表。",
                technique: "local_representative",
            },
        ],
        research_status: "ready",
    };
    return {
        slots,
        unavailableDays: [],
        record: {
            quote: receipt(actor, orderAt, "已批准报价"),
            approved_findings: [],
            quote_history: [],
            accepted_risks: [],
            order: receipt(actor, orderAt, "买方已接受订单"),
            rejected: null,
            inputs,
            disruption,
            reschedules: [],
            onsite_restorations: [],
            latest_update: null,
        },
    };
}

export function addRecoveryReceipt(
    state: ScheduleFixtureState,
    actor: string,
    decision: Schemas["RecoveryDecision"]["decision"],
    at: string,
): { changed: boolean; text: string } {
    const current = fixedSlot(state.record);
    if (!current) return { changed: false, text: "" };
    const textByDecision: Record<Schemas["RecoveryDecision"]["decision"], string> = {
        buyer: "已记录买方同意视频验收",
        qa: "已记录我方质检确认视频验收",
        qa_time: "质检档期已确认",
        qa_video: "质检视频见证已确认",
        decline_qa_time: "质检档期暂时无法配合",
        decline_qa_video: "质检无法安排视频见证",
        reschedule: "已记录买方和我方质检同意改期现场验收",
        restore_onsite: "已确认验收员可到场，恢复原时段现场验收",
        decline_video: "已记录买方拒绝视频验收",
        reopen_video: "已重新开启视频验收确认",
    };
    const next = receipt(actor, at, textByDecision[decision]);
    const disruption = state.record.disruption;
    if (decision === "reschedule" || decision === "restore_onsite" || decision === "decline_video" || decision === "reopen_video" || decision === "buyer" || decision === "qa" || decision === "qa_time" || decision === "qa_video" || decision === "decline_qa_time" || decision === "decline_qa_video") {
        if (!disruption && !["reschedule", "restore_onsite"].includes(decision)) return { changed: false, text: "" };
    }
    if (decision === "buyer") {
        if (!disruption || disruption.buyer) return { changed: false, text: textByDecision[decision] };
        disruption.buyer = next;
    } else if (decision === "qa") {
        if (!disruption) return { changed: false, text: textByDecision[decision] };
        if (disruption.qa_time && disruption.qa_video) return { changed: false, text: textByDecision[decision] };
        disruption.qa = null;
        if (!disruption.qa_time) disruption.qa_time = next;
        if (!disruption.qa_video) disruption.qa_video = next;
        disruption.qa_blocked = { ...disruption.qa_blocked };
        delete disruption.qa_blocked.time;
        delete disruption.qa_blocked.video;
    } else if (decision === "qa_time") {
        if (!disruption || disruption.qa_time) return { changed: false, text: textByDecision[decision] };
        disruption.qa_blocked = { ...disruption.qa_blocked };
        delete disruption.qa_blocked.time;
        disruption.qa_time = next;
    } else if (decision === "qa_video") {
        if (!disruption || disruption.qa_video) return { changed: false, text: textByDecision[decision] };
        disruption.qa_blocked = { ...disruption.qa_blocked };
        delete disruption.qa_blocked.video;
        disruption.qa_video = next;
    } else if (decision === "decline_qa_time") {
        if (!disruption || disruption.qa_blocked?.time) return { changed: false, text: textByDecision[decision] };
        disruption.qa_time = null;
        disruption.qa_blocked = { ...disruption.qa_blocked, time: next };
    } else if (decision === "decline_qa_video") {
        if (!disruption || disruption.qa_blocked?.video) return { changed: false, text: textByDecision[decision] };
        disruption.qa_video = null;
        disruption.qa_blocked = { ...disruption.qa_blocked, video: next };
    } else if (decision === "decline_video") {
        if (!disruption || disruption.buyer_video_declined) return { changed: false, text: textByDecision[decision] };
        disruption.buyer = null;
        disruption.buyer_video_declined = next;
    } else if (decision === "reopen_video") {
        if (!disruption?.buyer_video_declined) return { changed: false, text: textByDecision[decision] };
        disruption.buyer_video_declined = null;
        disruption.buyer = next;
    } else if (decision === "restore_onsite") {
        if (!disruption) return { changed: false, text: textByDecision[decision] };
        state.record.onsite_restorations = [...(state.record.onsite_restorations ?? []), { disruption: clone(disruption), receipt: next }];
        state.record.disruption = null;
    }
    state.record.latest_update = next;
    return { changed: true, text: textByDecision[decision] };
}

export function reschedule(
    state: ScheduleFixtureState,
    actor: string,
    target: Schemas["TestSlot"],
    at: string,
): void {
    const previous = fixedSlot(state.record) ?? currentAssignment(state).assignment?.slot ?? null;
    if (!previous || sameWindow(previous, target)) return;
    const assignment = candidate({ ...state.record, disruption: null }, target, true);
    if (!assignment) return;
    const receiptValue = receipt(actor, at, "已记录买方和我方质检同意改期现场验收");
    state.record.reschedules = [...(state.record.reschedules ?? []), {
        previous,
        confirmed: clone(target),
        receipt: receiptValue,
        disruption: state.record.disruption ? clone(state.record.disruption) : null,
    }];
    state.record.disruption = null;
    state.record.latest_update = receiptValue;
}
