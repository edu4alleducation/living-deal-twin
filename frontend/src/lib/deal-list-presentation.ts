import type { DealListItem, DealListStage } from "@/lib/product-api/types";

export const DEAL_LIST_STAGES = [
  { value: "verification", label: "核验中" },
  { value: "quote_approval", label: "待报价审批" },
  { value: "buyer_confirmation", label: "待买方确认" },
  { value: "fulfillment", label: "履约中" },
  { value: "delivered", label: "已交付" },
  { value: "closed", label: "已关闭" },
] as const satisfies ReadonlyArray<{ value: DealListStage; label: string }>;

export function getDealListStage(deal: DealListItem): DealListStage {
  if (deal.list_stage) return deal.list_stage;
  if (deal.delivery_completed) return "delivered";
  if (deal.status === "archived" || deal.commercial_stage === "lost") return "closed";
  return deal.commercial_stage === "won" ? "fulfillment" : "verification";
}

export function getDealAttentionHref(deal: DealListItem): string {
  const path = `/twins/${deal.id}`;
  if (deal.attention_context === "evidence") return `${path}?view=evidence`;
  if (deal.attention_finding) return `${path}?finding=${encodeURIComponent(deal.attention_finding)}`;
  if (deal.attention_context === "requirements") return `${path}?view=requirements`;
  if (deal.attention_context === "risks" || deal.attention_context === "compliance") {
    return path;
  }
  return `${path}?view=${getDealListStage(deal) === "fulfillment" ? "delivery" : "trade"}`;
}
