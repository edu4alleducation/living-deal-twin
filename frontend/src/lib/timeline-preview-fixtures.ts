import type { components } from "@/lib/generated/api";
import { backendDeal } from "@/lib/product-api/backend";
import type { Activity, DealDetail } from "@/lib/product-api/types";
import backendTwin from "../../../contracts/fixtures/twin-detail.json";

type Schemas = components["schemas"];

export type TimelinePreviewScenario = "single" | "branches";

export type TimelinePreviewFixture = {
  deal: DealDetail;
  items: Activity[];
  delivery: Schemas["DeliveryCase"];
  order?: Schemas["ScheduledOrder"];
};

const previewActor = "00000000-0000-4000-8000-000000000001";
const baseDeal = backendDeal(backendTwin as Schemas["DealDetail"]);

function activity(
  id: string,
  kind: string,
  occurredAt: string,
  sequence: number,
  summary: string,
  payload: Record<string, unknown> = {},
): Activity {
  return {
    id,
    kind,
    occurred_at: occurredAt,
    revision: 1,
    sequence,
    actor_id: null,
    actor_kind: "system",
    actor_display_name: null,
    summary,
    payload,
    changed_action_ids: [],
    changed_finding_ids: [],
  };
}

function receipt(at: string, text: string): Schemas["Receipt"] {
  return { actor: previewActor, at, text };
}

function previewDeal(id: string, title: string, commercialStage: DealDetail["commercial_stage"]): DealDetail {
  return {
    ...baseDeal,
    id,
    title,
    commercial_stage: commercialStage,
    delivery_completed: false,
    revision: 4,
    requirements: baseDeal.requirements.map(requirement => ({
      ...requirement,
      applicability: "applicable",
      review_status: "accepted",
      supersedes_id: null,
    })),
    findings: baseDeal.findings,
    actions: [],
    activity: [],
    activity_next_cursor: null,
    active_jobs: [],
    opportunity: baseDeal.opportunity ? {
      ...baseDeal.opportunity,
      buyer_label: "华东设备采购方",
      title: "HL-F160 工业泵采购询盘",
      source_system: "采购询盘",
      provenance: "provided",
    } : null,
    manufacturer: {
      ...baseDeal.manufacturer,
      legal_name: "华岭流体设备",
    },
  };
}

const purchaseItems = [
  { model: "HL-F160", quantity: 120, unit: "台", description: "工业泵" },
];

function singleFixture(): TimelinePreviewFixture {
  const deal = previewDeal("10000000-0000-4000-8000-000000000002", "HL-F160 · 华东设备采购询盘", "preparing_quote");
  const items = [
    activity("preview-single-opened", "deal.opened", "2026-12-02T08:10:00+08:00", 1, "采购询盘已创建"),
    activity("preview-single-purchase", "enquiry.purchase_schedule", "2026-12-02T08:10:34+08:00", 2, "采购明细已记录", { items: purchaseItems }),
    activity("preview-single-evidence", "evidence.accepted", "2026-12-02T08:11:08+08:00", 3, "采购规格证据已接受", {
      review_reason: "型号、数量与交期条件已核对",
    }),
  ];
  const delivery: Schemas["DeliveryCase"] = {
    phase: "review",
    blockers: [],
    revision: 4,
    screening_hold: false,
    record: {},
  };
  return { deal, items, delivery };
}

const originalSlot: Schemas["TestSlot"] = {
  label: "原定现场验收",
  start: "2026-12-05T09:00:00+08:00",
  end: "2026-12-05T11:00:00+08:00",
};

const recoverySlot: Schemas["TestSlot"] = {
  label: "可改期现场验收",
  start: "2026-12-05T15:00:00+08:00",
  end: "2026-12-05T17:00:00+08:00",
};

const freight: Schemas["Freight"] = {
  label: "优先空运",
  departure: "2026-12-05T12:00:00+08:00",
  arrival: "2026-12-06T13:00:00+08:00",
  cutoff: "2026-12-05T11:30:00+08:00",
  cost: 180,
};

function branchesFixture(): TimelinePreviewFixture {
  const deal = previewDeal("10000000-0000-4000-8000-000000000003", "HL-F160 · 验收安排出现变更", "won");
  const quoteAt = "2026-12-02T08:12:00+08:00";
  const orderAt = "2026-12-02T08:13:00+08:00";
  const unavailableAt = "2026-12-02T08:14:12+08:00";
  const record: Schemas["DeliveryRecord"] = {
    inputs: {
      ready_at: "2026-12-04T08:00:00+08:00",
      due_at: "2026-12-06T18:00:00+08:00",
      release_minutes: 30,
      test_minutes: 120,
      freight: [freight],
      buyer_timezone: "Asia/Shanghai",
    },
    quote: receipt(quoteAt, "报价已批准"),
    order: receipt(orderAt, "买方确认订单"),
    disruption: {
      slot: originalSlot,
      reported: receipt(unavailableAt, "买方验收员临时无法到场"),
      research_status: "unavailable",
      buyer: null,
      qa: null,
      qa_time: null,
      qa_video: null,
      buyer_video_declined: null,
      qa_blocked: {},
      leads: [
        {
          technique: "video",
          title: "视频验收协调",
          action: "联系买方与质检确认视频条件。",
          url: "https://example.invalid/local-fixture/video",
        },
        {
          technique: "local_representative",
          title: "委托现场代表",
          action: "核对当地现场代表的资质与费用。",
          url: "https://example.invalid/local-fixture/delegate",
        },
      ],
    },
  };
  const order: Schemas["ScheduledOrder"] = {
    deal_id: deal.id,
    title: "HL-F160 验收安排",
    revision: 4,
    record,
    assignment: {
      mode: "remote_pending",
      lateness_seconds: 0,
      test_end: originalSlot.end,
      slot: originalSlot,
      freight,
    },
    recovery_windows: [
      {
        slot: recoverySlot,
        occupied_by: null,
        assignment: {
          mode: "onsite",
          lateness_seconds: 3 * 60 * 60,
          test_end: recoverySlot.end,
          slot: recoverySlot,
          freight: { ...freight, cutoff: "2026-12-05T17:30:00+08:00", departure: "2026-12-05T18:00:00+08:00", arrival: "2026-12-06T21:00:00+08:00" },
        },
      },
    ],
    infeasible_slot: originalSlot,
    latest_on_time_slot: null,
    recommended_recovery: null,
  };
  const items = [
    activity("preview-branches-quote", "delivery.quote_approved", quoteAt, 3, "报价已批准"),
    activity("preview-branches-order", "delivery.buyer_confirmed", orderAt, 4, "买方确认订单"),
    activity("preview-branches-inspector", "delivery.inspector_unavailable", unavailableAt, 5, "买方验收员临时无法到场", {
      reason: "原定现场验收人无法按时到场",
    }),
  ];
  const delivery: Schemas["DeliveryCase"] = {
    phase: "ongoing",
    blockers: [],
    revision: 4,
    screening_hold: false,
    record,
  };
  return { deal, items, delivery, order };
}

export function getTimelinePreviewFixture(scenario: TimelinePreviewScenario): TimelinePreviewFixture {
  return scenario === "branches" ? branchesFixture() : singleFixture();
}
