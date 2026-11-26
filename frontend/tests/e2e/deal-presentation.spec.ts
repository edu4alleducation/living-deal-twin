import { expect, test } from "@playwright/test";
import { actionSection, displayBusinessText, getDetailNextStep, getListNextStep, sortOpenActions } from "../../src/lib/deal-presentation";
import type { Action, DealDetail, DealListItem } from "../../src/lib/product-api/types";

function deal(overrides: Partial<DealDetail> = {}): DealDetail {
  return { status: "active", commercial_stage: "evaluating", actions: [], findings: [], requirements: [], recommendation: { state: "investigate" }, ...overrides } as DealDetail;
}
function action(id: string, type: string): Action {
  return { id, action_type: type, title: `处理 ${type}`, state: "open", finding_id: null, allowed_commands: [] } as unknown as Action;
}
test("all tasks have a context and evidence blockers outrank routine acknowledgements", () => {
  const routine = action("1", "acknowledge"); const evidence = action("9", "provide_performance_report");
  const value = deal({ actions: [routine, evidence] });
  expect(actionSection(value, evidence)).toBe("requirements");
  expect(actionSection(value, routine)).toBe("evidence");
  expect(sortOpenActions(value)[0].id).toBe("9");
  expect(getDetailNextStep(value).actionId).toBe("9");
});
test("waiting and closed deals have meaningful next steps without invented tasks", () => {
  const waiting = { phase: "awaiting_buyer", blockers: [] } as never;
  expect(getDetailNextStep(deal(), waiting).text).toBe("等待买方确认报价");
  expect(getDetailNextStep(deal({ status: "archived" })).context).toBeNull();
  expect(getDetailNextStep(deal({ commercial_stage: "won" })).context).toBe("commercial");
  expect(getListNextStep({ status: "active", commercial_stage: "won", next_action: null, active_jobs: [] } as unknown as DealListItem)).toBe("查看验收与发运安排");
});
test("test commentary is hidden without rewriting real business content", () => {
  expect(displayBusinessText("团队已记录买方接受 · Synthetic end-to-end validation. Simulated buyer acceptance recorded by the test operator.")).toBe("团队已记录买方接受");
  expect(displayBusinessText("Synthetic end-to-end validation.")).toBeNull();
  expect(displayBusinessText("Synthetic Materials Ltd. provides synthetic rubber.")).toBe("Synthetic Materials Ltd. provides synthetic rubber.");
  expect(displayBusinessText("买方要求 12/05 前到货，验收后 30 分钟可交运。")).toBe("买方要求 12/05 前到货，验收后 30 分钟可交运。");
});


test("pending extraction review points to evidence rather than a generic waiting message", () => {
  const value = deal({ active_jobs: [{ id: "job", kind: "evidence_ingestion", status: "needs_review" }] });
  expect(getDetailNextStep(value)).toEqual(expect.objectContaining({ text: "复核新提取的事实", context: "evidence" }));
  expect(getListNextStep({ status: "active", commercial_stage: "evaluating", next_action: null, active_jobs: value.active_jobs } as DealListItem)).toBe("复核新提取的事实");
});
