import type { components } from "@/lib/generated/api";
import type { Finding } from "@/lib/product-api/types";

type QuotePacketItem = components["schemas"]["QuotePacketItem"];

export type FindingPresentationState =
  | "flagged"
  | "needs_info"
  | "not_checked"
  | "clear"
  | "not_applicable"
  | "reference"
  | "stale"
  | "failed";

export type FindingPresentation = {
  state: FindingPresentationState;
  label: string;
  icon: "flag" | "file" | null;
  clean: boolean;
};

const screeningKeys = new Set(["counterparty_screening", "counterparty_person_screening"]);
const newsKeys = new Set(["adverse_news", "people_adverse_news"]);

const findingTitles: Record<string, string> = {
  counterparty_person_screening: "联系人名单筛查",
  counterparty_screening: "买方企业名单筛查",
  counterparty_identity: "买方身份核实",
  people_adverse_news: "联系人负面新闻",
  adverse_news: "买方企业负面新闻",
  market_export: "出口合规",
  market_import: "目的市场适用要求",
  market_import_research: "目的市场适用要求",
};

const providerFailurePattern = new RegExp([
  "筛查服务未返回结果", "来源(?:不可用|未配置)", "服务(?:不可用|未配置)", "检索(?:未完成|失败)",
  "查询(?:未完成|失败)", "检查失败", "无法(?:完成|访问)", "未配置", "超时",
  "provider\\s+(?:failed|unavailable|error)",
  "(?:search|query|screening|check|request)\\s+(?:failed|unavailable|error|timed?\\s*out)",
  "(?:timed?\\s*out|not\\s+configured|unavailable|failed)\\b",
].join("|"), "iu");

const missingInfoPattern = new RegExp([
  "(?:请(?:买方|我方|卖方)?(?:补充|提供|确认)|需要|需|待|尚需|缺少|缺乏|未提供|没有(?:提供)?|待补|待提供).{0,40}(?:资料|信息|编号|登记号|注册编号|注册标识|注册号|LEI|EORI|HS(?:\\s*(?:code|编码))?|用途|identifier|registration\\s+number|product\\s+(?:details|information))",
  "(?:资料|信息|编号|登记号|注册编号|注册标识|注册号|LEI|EORI|HS(?:\\s*(?:code|编码))?|用途|identifier|registration\\s+number|product\\s+(?:details|information)).{0,40}(?:缺少|缺乏|未提供|没有(?:提供|收到|可用)?|待补|请补充|需要|missing|required|not\\s+provided)",
].join("|"), "iu");

const missingIdentifierPattern = new RegExp([
  "(?:请(?:买方|我方|卖方)?(?:补充|提供|确认)|需要|需|待|尚需|缺少|缺乏|未提供|没有(?:提供)?|待补|待提供).{0,40}(?:登记号|注册编号|注册标识|注册号|LEI|identifier|registration\\s+number)",
  "(?:登记号|注册编号|注册标识|注册号|LEI|identifier|registration\\s+number).{0,40}(?:缺少|缺乏|未提供|没有(?:提供|收到|可用)?|待补|请补充|需要|missing|required|not\\s+provided)",
].join("|"), "iu");

const negativeResultPattern = new RegExp([
  "未发现[^。；，,]{0,24}(?:候选匹配|候选|同名线索|可归属记录|匹配|记录|线索)",
  "没有[^。；，,]{0,24}(?:候选|匹配|同名线索|记录|线索)",
  "无[^。；，,]{0,16}(?:候选|匹配|记录|线索)",
  "(?:返回|找到)\\s*0\\s*(?:个|条)?\\s*(?:候选|匹配|记录|线索)",
  "\\bno\\s+(?:candidate(?:s)?|match(?:es)?|lead(?:s)?|record(?:s)?)\\b",
  "\\bzero\\s+(?:candidate(?:s)?|match(?:es)?|lead(?:s)?|record(?:s)?)\\b",
  "\\b(?:no|zero)\\b(?:\\s+[a-z]+){0,3}\\s+(?:candidate(?:s)?|match(?:es)?|lead(?:s)?|record(?:s)?)\\b",
].join("|"), "iu");

const candidatePattern = new RegExp([
  "发现候选匹配", "候选匹配", "发现候选(?:记录|名单)", "发现需核对的(?:监管)?记录线索", "发现同名线索",
  "同名报道\\s*[·:：]?\\s*\\d+\\s*条待核对",
  "\\b(?:candidate\\s+match(?:es)?|matching\\s+candidate(?:s)?|returned\\s+candidate(?:s)?|screening\\s+candidate(?:s)?)\\b",
].join("|"), "iu");

function findingText(finding: Finding, item?: QuotePacketItem | null) {
  return [finding.explanation, item?.explanation].filter((value): value is string => Boolean(value?.trim())).join(" · ");
}

function hasNewsLeads(finding: Finding, item?: QuotePacketItem | null) {
  return newsKeys.has(finding.check_key) && Boolean(item?.news_search?.leads.length);
}

function hasExplicitCandidate(finding: Finding, item?: QuotePacketItem | null) {
  if (hasNewsLeads(finding, item)) return true;
  if (!screeningKeys.has(finding.check_key) && !newsKeys.has(finding.check_key)) return false;
  return [finding.explanation, item?.explanation]
    .filter((value): value is string => Boolean(value?.trim()))
    .some(text => text.split(/[。！？!?；;\n]+/).some(clause => candidatePattern.test(clause) && !negativeResultPattern.test(clause)));
}

function hasProviderFailure(finding: Finding, item?: QuotePacketItem | null) {
  return providerFailurePattern.test(findingText(finding, item));
}

function hasMissingInfo(finding: Finding, item?: QuotePacketItem | null) {
  return missingInfoPattern.test(findingText(finding, item));
}

function hasMissingIdentifier(finding: Finding, item?: QuotePacketItem | null) {
  return finding.check_key === "counterparty_identity" && missingIdentifierPattern.test(findingText(finding, item));
}

function notCheckedLabel(finding: Finding) {
  const hasEvidence = Boolean(
    finding.evidence_ids?.length
      || finding.provider_response_evidence_id
      || finding.zhihu_discovery_evidence_id
      || finding.zhihu_search_evidence_id,
  );
  return hasEvidence ? "未确认" : "未检查";
}

function clearLabel(finding: Finding) {
  if (screeningKeys.has(finding.check_key)) return "未发现匹配";
  if (newsKeys.has(finding.check_key)) return "未发现记录";
  return "已确认";
}

export function getFindingTitle(finding: Finding, fallback: string): string {
  return findingTitles[finding.check_key] ?? fallback;
}

export function getFindingPresentation(
  finding: Finding,
  item?: QuotePacketItem | null,
): FindingPresentation {
  if (finding.status === "not_applicable") {
    return { state: "not_applicable", label: "不适用", icon: null, clean: false };
  }

  if (finding.status === "stale" || !finding.is_current || finding.freshness !== "current") {
    return { state: "stale", label: "需重新核验", icon: null, clean: false };
  }

  if (finding.status === "not_met") {
    return { state: "flagged", label: "需处理", icon: "flag", clean: false };
  }

  if (item?.checklist_status === "reference" && !item.pending_evidence_review && !hasExplicitCandidate(finding, item)) {
    return { state: "reference", label: "参考资料", icon: "file", clean: false };
  }

  if (hasProviderFailure(finding, item)) {
    return { state: "failed", label: "检查失败", icon: null, clean: false };
  }

  if (hasExplicitCandidate(finding, item)) {
    return { state: "flagged", label: "核对匹配", icon: "flag", clean: false };
  }

  if (item?.pending_evidence_review) {
    return { state: "needs_info", label: "待复核", icon: "file", clean: false };
  }

  if (hasMissingInfo(finding, item)) {
    return {
      state: "needs_info",
      label: hasMissingIdentifier(finding, item) ? "缺登记号" : "需补资料",
      icon: "file",
      clean: false,
    };
  }

  if (finding.status === "unresolved") {
    return { state: "not_checked", label: notCheckedLabel(finding), icon: null, clean: false };
  }

  if (finding.status === "met") {
    return { state: "clear", label: clearLabel(finding), icon: null, clean: true };
  }

  return { state: "not_checked", label: "未确认", icon: null, clean: false };
}
