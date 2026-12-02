import { expect, test } from "@playwright/test";

import type { components } from "../../src/lib/generated/api";
import type { Finding } from "../../src/lib/product-api/types";
import { getFindingPresentation, getFindingTitle } from "../../src/lib/twin-panel-presentation";

type QuotePacketItem = components["schemas"]["QuotePacketItem"];

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "finding-1",
    check_key: "counterparty_screening",
    created_revision: 1,
    evaluated_at: "2026-12-01T00:00:00Z",
    evidence_ids: [],
    explanation: "",
    is_current: true,
    kind: "screening",
    provider_response_evidence_id: null,
    requirement_id: null,
    status: "unresolved",
    zhihu_discovery_evidence_id: null,
    zhihu_search_evidence_id: null,
    valid_until: null,
    freshness: "current",
    comparison: null,
    ...overrides,
  } as Finding;
}

function packetItem(overrides: Partial<QuotePacketItem> = {}): QuotePacketItem {
  return {
    label: "买方企业名单筛查",
    status: "unresolved",
    finding_id: "finding-1",
    explanation: "",
    evidence_ids: [],
    pending_evidence_review: false,
    ...overrides,
  } as QuotePacketItem;
}

test("current screening with an explicit no-match result is clean", () => {
  expect(getFindingPresentation(finding({
    status: "met",
    explanation: "按询盘名称筛查，未发现匹配。",
  }), packetItem({ checklist_status: "verified" }))).toEqual({
    state: "clear",
    label: "未发现匹配",
    icon: null,
    clean: true,
  });
});

test("approval does not hide a screening candidate or a failed requirement", () => {
  expect(getFindingPresentation(finding({
    status: "unresolved",
    explanation: "发现候选匹配：Example Entity。请核对身份和名单记录。",
  }), packetItem({ checklist_status: "approved_to_proceed" }))).toEqual({
    state: "flagged",
    label: "核对匹配",
    icon: "flag",
    clean: false,
  });

  expect(getFindingPresentation(finding({
    status: "not_met",
    explanation: "当前资料未满足要求。",
  }), packetItem({ checklist_status: "approved_to_proceed" }))).toEqual({
    state: "flagged",
    label: "需处理",
    icon: "flag",
    clean: false,
  });
});

test("stale results require re-verification even when the old result met", () => {
  expect(getFindingPresentation(finding({ status: "met", freshness: "stale" }))).toEqual({
    state: "stale",
    label: "需重新核验",
    icon: null,
    clean: false,
  });
});

test("not-applicable and reference rows stay distinct from a clean result", () => {
  expect(getFindingPresentation(finding({ status: "not_applicable" }))).toEqual({
    state: "not_applicable",
    label: "不适用",
    icon: null,
    clean: false,
  });

  expect(getFindingPresentation(finding({ status: "met" }), packetItem({ checklist_status: "reference" }))).toEqual({
    state: "reference",
    label: "参考资料",
    icon: "file",
    clean: false,
  });

  expect(getFindingPresentation(finding({ status: "unresolved" }), packetItem({ checklist_status: "reference" }))).toEqual({
    state: "reference",
    label: "参考资料",
    icon: "file",
    clean: false,
  });
});

test("identity gaps use a document affordance while generic unassessed rows do not", () => {
  expect(getFindingPresentation(finding({
    check_key: "counterparty_identity",
    kind: "identity",
    explanation: "主体待核实，请补充注册地、注册编号或 LEI。",
  }))).toEqual({
    state: "needs_info",
    label: "缺登记号",
    icon: "file",
    clean: false,
  });

  expect(getFindingPresentation(finding({
    explanation: "筛查来源尚未连接，暂无筛查结论。",
  }))).toEqual({
    state: "not_checked",
    label: "未检查",
    icon: null,
    clean: false,
  });

  expect(getFindingPresentation(finding({
    check_key: "counterparty_identity",
    kind: "identity",
    status: "met",
    explanation: "已提供登记号并完成身份核实。",
  }))).toMatchObject({ state: "clear", label: "已确认", icon: null, clean: true });

  expect(getFindingPresentation(finding({
    check_key: "counterparty_identity",
    kind: "identity",
    status: "met",
    explanation: "登记号无误，已完成身份核实。",
  }))).toMatchObject({ state: "clear", label: "已确认", icon: null, clean: true });

  expect(getFindingPresentation(finding({
    check_key: "counterparty_identity",
    kind: "identity",
    explanation: "买方主体待核实，请补充资料。",
  }))).toMatchObject({ state: "needs_info", label: "需补资料", icon: "file", clean: false });

  expect(getFindingPresentation(finding({
    check_key: "counterparty_identity",
    kind: "identity",
    explanation: "买方主体待核实，请补充注册编号或 LEI。",
  }))).toMatchObject({ state: "needs_info", label: "缺登记号", icon: "file", clean: false });

  expect(getFindingPresentation(finding({ status: "met" }), packetItem({ pending_evidence_review: true })))
    .toMatchObject({ state: "needs_info", label: "待复核", icon: "file", clean: false });

  expect(getFindingPresentation(finding({
    check_key: "market_import_clearance",
    kind: "seller_import_clearance",
    explanation: "请我方补充进口申报主体及 EORI。",
  }))).toMatchObject({ state: "needs_info", label: "需补资料", icon: "file", clean: false });
});

test("provider failure is explicit and negative result wording is not a candidate", () => {
  expect(getFindingPresentation(finding({
    explanation: "筛查服务未返回结果，待重试。",
  }))).toEqual({
    state: "failed",
    label: "检查失败",
    icon: null,
    clean: false,
  });

  for (const explanation of [
    "未发现候选匹配。",
    "没有候选。",
    "返回 0 个候选匹配。",
    "No company leads.",
  ]) {
    expect(getFindingPresentation(finding({
      check_key: "adverse_news",
      kind: "adverse_news",
      status: "met",
      explanation,
    }))).toMatchObject({ state: "clear", icon: null, clean: true });
  }

  expect(getFindingPresentation(finding({
    check_key: "adverse_news",
    kind: "adverse_news",
    status: "met",
    explanation: "未发现可归属记录，检索范围有限。",
  }))).toMatchObject({ state: "clear", label: "未发现记录", icon: null, clean: true });

  expect(getFindingPresentation(finding({
    check_key: "adverse_news",
    kind: "adverse_news",
    status: "met",
    explanation: "未发现可归属记录。",
  }), packetItem({
    news_search: { subject: "Example Holdings", completed_queries: 2, total_queries: 2, leads: [{ evidence_id: "evidence-1", title: "Example Holdings record" }] },
  }))).toMatchObject({ state: "flagged", label: "核对匹配", icon: "flag", clean: false });

  expect(getFindingPresentation(finding({
    check_key: "adverse_news",
    kind: "adverse_news",
    status: "unresolved",
    explanation: "未发现候选匹配。",
  }), packetItem({ explanation: "后来发现候选匹配：Example Holdings。" }))).toMatchObject({
    state: "flagged", label: "核对匹配", icon: "flag", clean: false,
  });
});

test("known findings use semantic subject titles and unknown findings keep their fallback", () => {
  expect(getFindingTitle(finding({ check_key: "counterparty_person_screening" }), "OpenSanctions provider document"))
    .toBe("联系人名单筛查");
  expect(getFindingTitle(finding({ check_key: "market_import" }), "provider document"))
    .toBe("目的市场适用要求");
  expect(getFindingTitle(finding({ check_key: "other_check" }), "provider document"))
    .toBe("provider document");
});
