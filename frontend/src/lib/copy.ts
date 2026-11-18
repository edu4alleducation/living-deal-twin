export const brand = {
  name: "商机分身",
  englishName: "Living Deal Twin",
  tagline: "知己知彼，出海有底",
} as const;

export const copy = {
  phaseLabel: "Phase A · 只读案例",
  localMode: "本地 FastAPI · 合成演示",
  revisionLabel: "案例修订",
  recommendationLabel: "下一步建议",
  findingsLabel: "后端判定",
  boundariesLabel: "数据边界",
  unavailableTitle: "案例服务暂时不可用",
  unavailableBody: "请确认本地 FastAPI 已启动，再重新加载此页面。页面不会展示未从后端取得的案例结论。",
  emptyTitle: "还没有可展示的案例",
  emptyBody: "当前工作区没有返回只读案例；可以稍后重新加载。",
  reload: "重新加载",
  syntheticProvenance: "合成演示数据",
  noFindings: "后端尚未返回判定。",
  noBlocker: "当前没有记录的主要阻塞项。",
  noOpportunity: "未提供机会摘要",
  noParty: "未提供交易方",
} as const;

export type FindingStatus = components["schemas"]["FindingStatus"];

export const findingStatusCopy: Record<FindingStatus, { label: string; tone: "good" | "warn" | "muted" | "bad" }> = {
  met: { label: "已满足", tone: "good" },
  not_met: { label: "未满足", tone: "bad" },
  unresolved: { label: "待确认", tone: "warn" },
  stale: { label: "需要复核", tone: "warn" },
  not_applicable: { label: "不适用", tone: "muted" },
};

export const recommendationCopy: Record<
  string,
  { label: string; tone: "good" | "warn" | "muted" | "bad" }
> = {
  investigate: { label: "继续调查", tone: "warn" },
  clarify_and_prepare: { label: "澄清后准备", tone: "warn" },
  ready_for_next_step: { label: "可以进入下一步", tone: "good" },
  deprioritise: { label: "暂缓推进", tone: "muted" },
};
import type { components } from "./generated/api";
