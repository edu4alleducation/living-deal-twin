import { expect, test } from "@playwright/test";
import { getTimelinePreviewFixture } from "../../src/lib/timeline-preview-fixtures";
import { buildProgressTree, currentTimelineStage, type ProgressNode } from "../../src/lib/deal-progress-tree";
import { getDetailNextStep } from "../../src/lib/deal-presentation";

import { dedupeAndSortActivities, groupActivitiesByMinute } from "../../src/components/deal-progress";
import type { Activity } from "../../src/lib/product-api/types";

function activity(id: string, occurredAt: string, sequence: number, kind = id, summary = kind): Activity {
  return {
    id,
    revision: sequence,
    sequence,
    kind,
    occurred_at: occurredAt,
    actor_id: null,
    actor_kind: "system",
    actor_display_name: null,
    summary,
    payload: {},
    changed_action_ids: [],
    changed_finding_ids: [],
  };
}

test("sorts actual events chronologically and keeps sequence order stable", () => {
  const items = [
    activity("accepted", "2026-12-02T08:11:00Z", 5),
    activity("created", "2026-12-02T08:10:59Z", 3),
    activity("purchase", "2026-12-02T08:10:45Z", 2),
    activity("assessed", "2026-12-02T08:11:00Z", 4),
  ];

  expect(dedupeAndSortActivities(items).map(item => item.id)).toEqual([
    "purchase", "created", "assessed", "accepted",
  ]);
});

test("groups only the same Shanghai minute, including a UTC/Shanghai-equivalent pair", () => {
  const groups = groupActivitiesByMinute([
    activity("same-minute-utc", "2026-12-01T08:10:05Z", 1),
    activity("same-minute-shanghai", "2026-12-01T16:10:45+08:00", 2),
    activity("next-minute", "2026-12-01T08:11:00Z", 3),
  ]);

  expect(groups).toHaveLength(2);
  expect(groups[0].items.map(item => item.id)).toEqual(["same-minute-utc", "same-minute-shanghai"]);
  expect(groups[0].minute).toBe("2026-12-01T16:10");
  expect(groups[1].minute).toBe("2026-12-01T16:11");
});

test("does not merge matching clock minutes on different Shanghai dates", () => {
  const groups = groupActivitiesByMinute([
    activity("day-one", "2026-12-01T15:59:30Z", 1),
    activity("day-two", "2026-12-01T16:00:10Z", 2),
    activity("another-day", "2026-12-02T15:59:30Z", 3),
  ]);

  expect(groups).toHaveLength(3);
  expect(groups.map(group => group.minute)).toEqual([
    "2026-12-01T23:59", "2026-12-02T00:00", "2026-12-02T23:59",
  ]);
});

test("deduplicates repeated IDs across activity pages without dropping neighboring events", () => {
  const firstPage = [
    activity("created", "2026-12-02T08:10:00Z", 1),
    activity("accepted", "2026-12-02T08:11:00Z", 2),
  ];
  const earlierPage = [
    activity("older", "2026-12-01T08:00:00Z", 1),
    activity("created", "2026-12-02T08:10:00Z", 1, "deal.opened", "duplicate page copy"),
  ];

  const merged = groupActivitiesByMinute([...firstPage, ...earlierPage]);

  expect(merged.flatMap(group => group.items).map(item => item.id)).toEqual(["older", "created", "accepted"]);
  expect(merged.flatMap(group => group.items).filter(item => item.id === "created")).toHaveLength(1);
  expect(merged.flatMap(group => group.items).find(item => item.id === "created")?.summary).toBe("created");
});

test("keeps grouped actual stages separate from the undated dotted next step", async () => {
  const { buildTimelineGroups } = await import("../../src/components/deal-progress");
  const groups = buildTimelineGroups([
    { id: "opened", title: "创建商机", tone: "recorded", recorded: true, at: "2026-12-01T08:10:00Z" },
    { id: "purchase", title: "采购明细已记录", tone: "recorded", recorded: true, at: "2026-12-01T08:10:30Z" },
    { id: "next", title: "下一步 · 待执行", tone: "recorded", isNextStep: true },
  ]);
  expect(groups).toHaveLength(2);
  expect(groups[0].nodes.map(node => node.id)).toEqual(["opened", "purchase"]);
  expect(groups[1].minute).toBeUndefined();
  expect(groups[1].nodes[0].isNextStep).toBe(true);
});

test("hides demo and generic attribution while retaining real actor names", async () => {
  const { displayTimelineActor } = await import("../../src/components/deal-progress");
  const base = activity("created", "2026-12-01T08:10:00Z", 1, "deal.opened", "创建商机");
  expect(displayTimelineActor({ ...base, actor_display_name: "知球演示" })).toBeNull();
  expect(displayTimelineActor({ ...base, actor_display_name: "工作区成员" })).toBeNull();
  expect(displayTimelineActor({ ...base, actor_display_name: "林岚" })).toBe("林岚");
});

for (const scenario of ["single", "branches"] as const) test(`local ${scenario} fixture exposes the correct continuation topology`, async () => {
  const fixture = getTimelinePreviewFixture(scenario);
  const path = buildProgressTree(fixture.deal, fixture.items.map(event => ({
    id: event.id, title: event.kind, tone: "recorded", recorded: true, activity: event,
  })), fixture.delivery, fixture.order, getDetailNextStep(fixture.deal, fixture.delivery, fixture.order));
  if (scenario === "single") {
    expect(path.at(-1)?.isNextStep).toBe(true);
    expect(path.flatMap(node => node.branches ?? [])).toHaveLength(0);
  } else {
    const issue = path.find(node => node.state === "pending");
    expect(issue?.branches?.map(node => node.title)).toEqual(["视频验收", "改期现场验收", "委托现场代表"]);
    expect(issue?.branches?.every(node => node.recorded === false)).toBe(true);
    expect(path.some(node => node.isNextStep)).toBe(false);
  }
});

test("current stage follows quote approval while awaiting the buyer, not a later unrelated audit entry", () => {
  const fixture = getTimelinePreviewFixture("single");
  fixture.delivery.phase = "awaiting_buyer";
  fixture.deal.commercial_stage = "preparing_quote";
  const nodes: ProgressNode[] = [
    { id: "quote", title: "报价已批准", tone: "recorded", recorded: true },
    { id: "later-file", title: "已添加资料", tone: "recorded", recorded: true,
      activity: activity("later-file", "2026-12-03T00:00:00Z", 3, "evidence.uploaded") },
  ];
  expect(currentTimelineStage(nodes, fixture.deal, fixture.delivery)).toEqual({ nodeId: "quote", hasIssue: false });
  fixture.delivery.phase = "review";
  expect(currentTimelineStage(nodes, fixture.deal, fixture.delivery)).toEqual({ nodeId: "later-file", hasIssue: false });
});

test("an unresolved inspection is current amber even after an unrelated later record", () => {
  const fixture = getTimelinePreviewFixture("branches");
  const nodes: ProgressNode[] = [
    { id: "disruption", title: "验收待重新安排", tone: "issue", recorded: true, state: "pending" },
    { id: "later-file", title: "已添加资料", tone: "recorded", recorded: true,
      activity: activity("later-file", "2026-12-03T00:00:00Z", 3, "evidence.uploaded") },
  ];
  expect(currentTimelineStage(nodes, fixture.deal, fixture.delivery, fixture.order)).toEqual({ nodeId: "disruption", hasIssue: true });
  fixture.order!.assignment!.mode = "remote";
  fixture.order!.infeasible_slot = null;
  nodes[0].state = "resolved";
  expect(currentTimelineStage(nodes, fixture.deal, fixture.delivery, fixture.order)).toEqual({ nodeId: "disruption", hasIssue: false });
});

test("completed and closed workflows have no glowing current stage", () => {
  const fixture = getTimelinePreviewFixture("single");
  const nodes: ProgressNode[] = [{ id: "quote", title: "报价已批准", tone: "recorded", recorded: true }];
  fixture.delivery.phase = "completed";
  expect(currentTimelineStage(nodes, fixture.deal, fixture.delivery)).toBeNull();
  fixture.delivery.phase = "rejected";
  expect(currentTimelineStage(nodes, fixture.deal, fixture.delivery)).toBeNull();
});
