import { markets } from "@/app/compliance/markets";
import type { Entry, Industry } from "@/app/compliance/catalog";
import type {
  ComplianceDocumentType,
  ComplianceFilters,
  ComplianceLibraryItem,
  ComplianceOption,
  ComplianceReviewStatus,
  ComplianceSearchParams,
  ComplianceSearchResult,
  ComplianceSource,
} from "./compliance-types";

export type ComplianceDealInput = {
  id: string;
  title: string;
  status?: string | null;
  opportunity?: { market?: string | null } | null;
  manufacturer?: { id: string; legal_name: string } | null;
  parties?: readonly { company_id: string; company_name: string }[];
  product?: { id: string; name: string } | null;
  requirements?: readonly ComplianceRequirementInput[];
  findings?: readonly ComplianceFindingInput[];
  documents?: readonly ComplianceDocumentInput[];
};

export type ComplianceRequirementInput = {
  id: string;
  label: string;
  jurisdiction?: string | null;
  review_status?: string | null;
};

export type ComplianceFindingInput = {
  id: string;
  kind: string;
  check_key: string;
  status: string;
  explanation?: string | null;
  requirement_id?: string | null;
  evidence_ids?: readonly string[];
  is_current?: boolean;
  provider_response_evidence_id?: string | null;
  zhihu_discovery_evidence_id?: string | null;
  zhihu_search_evidence_id?: string | null;
};

export type ComplianceDocumentInput = {
  id: string;
  title: string;
  subject?: { type: string; id: string } | null;
  review_state?: ComplianceReviewStatus | null;
  updated_at?: string | null;
  latest_version: {
    id: string;
    file_name?: string | null;
    parse_state?: string | null;
  };
};

export type ComplianceEvidenceInput = {
  id: string;
  quote?: string | null;
  summary?: string | null;
  page_index?: number | null;
  locator?: string | null;
  source_url?: string | null;
  document_version_id?: string | null;
  provenance?: {
    source_url?: string | null;
    source_system?: string | null;
    external_id?: string | null;
    provenance?: string | null;
  } | null;
};

type RelatedSource = {
  evidence: ComplianceEvidenceInput;
  source: ComplianceSource;
  document?: ComplianceDocumentInput;
  document_type: ComplianceDocumentType;
};

export type ComplianceEvidenceResolver = (
  evidenceId: string,
  deal: ComplianceDealInput,
) => ComplianceEvidenceInput | undefined;

export type ComplianceLearnedReference = {
  id: string;
  entry: Entry;
  country: string;
  industry: Industry;
};

export type ComplianceFixtureSearchInput = {
  deals: readonly ComplianceDealInput[];
  baselineEntries?: Readonly<Record<string, readonly Entry[]>>;
  learnedReferences?: readonly ComplianceLearnedReference[];
  resolveEvidence?: ComplianceEvidenceResolver;
  params?: ComplianceSearchParams;
  savedReferenceIds?: readonly string[];
};

type FixtureLibraryItem = ComplianceLibraryItem & { finding_key: string | null };

const euMarkets = new Set(markets.filter(market => market.group === "eu").map(market => market.code));

const ISO_3166_ALPHA3: Record<string, string> = {
  AUT: "AT", BEL: "BE", BGR: "BG", HRV: "HR", CYP: "CY", CZE: "CZ", DNK: "DK", EST: "EE",
  FIN: "FI", FRA: "FR", DEU: "DE", GRC: "GR", HUN: "HU", IRL: "IE", ITA: "IT", LVA: "LV",
  LTU: "LT", LUX: "LU", MLT: "MT", NLD: "NL", POL: "PL", PRT: "PT", ROU: "RO", SVK: "SK",
  SVN: "SI", ESP: "ES", SWE: "SE", ISL: "IS", LIE: "LI", NOR: "NO", ALB: "AL", BIH: "BA",
  MDA: "MD", MNE: "ME", MKD: "MK", SRB: "RS", AND: "AD", ARM: "AM", AZE: "AZ", BLR: "BY",
  GEO: "GE", KAZ: "KZ", MCO: "MC", RUS: "RU", SMR: "SM", CHE: "CH", TUR: "TR", UKR: "UA",
  GBR: "GB", VAT: "VA", BRN: "BN", KHM: "KH", IDN: "ID", LAO: "LA", MYS: "MY", MMR: "MM",
  PHL: "PH", SGP: "SG", THA: "TH", TLS: "TL", VNM: "VN", CHN: "CN", HKG: "HK", MAC: "MO",
  USA: "US", CAN: "CA",
};

const COUNTRY_ALIASES: Record<string, string> = {
  GERMANY: "DE", DEUTSCHLAND: "DE", 德国: "DE",
  "UNITED STATES": "US", "UNITED STATES OF AMERICA": "US", AMERICA: "US", 美国: "US",
  CANADA: "CA", 加拿大: "CA",
};

const EXPLICIT_COMPLIANCE_KEYS = new Set([
  "market_product_compliance",
  "market_compliance_review",
  "market_compliance_gap_scan",
  "market_import_clearance",
  "buyer_import_clearance",
]);

const EXPLICIT_COMPLIANCE_KINDS = new Set([
  "supplier_compliance_evidence",
  "market_compliance_review",
  "buyer_import_clearance",
  "compliance",
  "certificate",
  "certification",
]);

const NON_COMPLIANCE_KEYS = new Set([
  "market_export",
  "market_import",
]);

const NON_COMPLIANCE_KINDS = new Set([
  "context",
  "screening",
  "screening.checked",
  "research.evidence_added",
]);

const GENERIC_TRADE_KINDS = new Set([
  "export",
  "import",
  "seller_import_clearance",
  "trade",
  "trade_check",
  "trade_review",
]);

const API_RESPONSE_LOCATOR = "provider_api_response";

export function normalizeComplianceCountry(value: string | null | undefined): string | null {
  const normalized = value?.trim().toUpperCase();
  if (!normalized) return null;
  return ISO_3166_ALPHA3[normalized] ?? COUNTRY_ALIASES[normalized] ?? normalized;
}

export function isComplianceFinding(finding: Pick<ComplianceFindingInput, "check_key" | "kind">): boolean {
  const checkKey = finding.check_key.trim().toLowerCase();
  const kind = finding.kind.trim().toLowerCase();
  const explicitKey = EXPLICIT_COMPLIANCE_KEYS.has(checkKey);
  const explicit = explicitKey
    || EXPLICIT_COMPLIANCE_KINDS.has(kind)
    || /compliance|certif/.test(checkKey);
  if (!explicit || NON_COMPLIANCE_KEYS.has(checkKey) || NON_COMPLIANCE_KINDS.has(kind)) return false;
  return explicitKey || !GENERIC_TRADE_KINDS.has(kind);
}

function isCurrentFinding(finding: ComplianceFindingInput): boolean {
  return finding.is_current !== false;
}

function option(id: string, label: string): ComplianceOption {
  return { id, label };
}

function dealCompanies(deal: ComplianceDealInput): ComplianceOption[] {
  const companies = new Map<string, ComplianceOption>();
  if (deal.manufacturer?.id) companies.set(deal.manufacturer.id, option(deal.manufacturer.id, deal.manufacturer.legal_name));
  for (const party of deal.parties ?? []) {
    if (!party.company_id) continue;
    const label = party.company_name?.trim() || companies.get(party.company_id)?.label || party.company_id;
    companies.set(party.company_id, option(party.company_id, label));
  }
  return [...companies.values()];
}

function dealCountry(deal: ComplianceDealInput, requirement?: ComplianceRequirementInput): string | null {
  const jurisdiction = normalizeComplianceCountry(requirement?.jurisdiction);
  return jurisdiction ?? normalizeComplianceCountry(deal.opportunity?.market);
}

function dealTwin(deal: ComplianceDealInput): ComplianceOption {
  return option(deal.id, deal.title);
}

function dealProduct(deal: ComplianceDealInput): ComplianceOption | null {
  return deal.product?.id ? option(deal.product.id, deal.product.name) : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isExcludedEvidence(evidence: ComplianceEvidenceInput): boolean {
  return evidence.locator === API_RESPONSE_LOCATOR;
}

function sourceUrl(evidence: ComplianceEvidenceInput): string | null {
  const url = text(evidence.source_url) || text(evidence.provenance?.source_url);
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    new URL(url);
    return url;
  } catch {
    return null;
  }
}

function sourceLabel(evidence: ComplianceEvidenceInput): string {
  return text(evidence.summary) || text(evidence.quote).replace(/\s+/g, " ").slice(0, 96) || `来源 ${evidence.id}`;
}

function sourceFor(evidence: ComplianceEvidenceInput, documentId: string | null): ComplianceSource {
  return {
    id: evidence.id,
    label: sourceLabel(evidence),
    url: sourceUrl(evidence),
    quote: text(evidence.quote) || null,
    page_index: typeof evidence.page_index === "number" ? evidence.page_index : null,
    document_id: documentId,
  };
}

function sourceTypeFor(evidence: ComplianceEvidenceInput, document?: ComplianceDocumentInput): ComplianceDocumentType {
  if (document) return "uploaded_pdf";
  return sourceUrl(evidence) ? "external_reference" : "source_excerpt";
}

function titleForFinding(finding: ComplianceFindingInput, requirement?: ComplianceRequirementInput): string {
  if (text(requirement?.label)) return text(requirement?.label);
  const known: Record<string, string> = {
    market_product_compliance: "产品市场合规",
    market_import_clearance: "进口清关资料",
    buyer_import_clearance: "买方进口清关资料",
    market_compliance_review: "市场合规审核",
    market_compliance_gap_scan: "包装合规",
    supplier_compliance_evidence: "供应商合规资料",
  };
  return known[finding.check_key] ?? (text(finding.explanation).split("｜", 1)[0] || finding.check_key);
}

function sourcesForFinding(
  finding: ComplianceFindingInput,
  deal: ComplianceDealInput,
  documentsByVersion: ReadonlyMap<string, ComplianceDocumentInput>,
  resolveEvidence?: ComplianceEvidenceResolver,
): { sources: RelatedSource[] } {
  const sources: RelatedSource[] = [];
  const seenEvidence = new Set<string>();
  const blockedEvidence = new Set([
    finding.provider_response_evidence_id,
  ].filter((value): value is string => Boolean(value)));
  for (const evidenceId of finding.evidence_ids ?? []) {
    if (seenEvidence.has(evidenceId) || blockedEvidence.has(evidenceId)) continue;
    seenEvidence.add(evidenceId);
    const evidence = resolveEvidence?.(evidenceId, deal);
    if (!evidence || evidence.id !== evidenceId || isExcludedEvidence(evidence)) continue;
    const document = evidence.document_version_id ? documentsByVersion.get(evidence.document_version_id) : undefined;
    const documentId = document?.id ?? null;
    sources.push({
      evidence,
      source: sourceFor(evidence, documentId),
      document,
      document_type: sourceTypeFor(evidence, document),
    });
  }
  return { sources };
}

function reviewStatus(value: string | null | undefined): ComplianceReviewStatus | null {
  return value === "pending" || value === "accepted" || value === "rejected" ? value : null;
}

function requirementItem(
  deal: ComplianceDealInput,
  finding: ComplianceFindingInput,
  requirement: ComplianceRequirementInput | undefined,
  sources: readonly RelatedSource[],
): FixtureLibraryItem {
  return {
    id: finding.id,
    finding_key: finding.check_key,
    kind: "requirement",
    title: titleForFinding(finding, requirement),
    description: text(finding.explanation) || text(requirement?.label),
    status: text(finding.status) || null,
    // Requirement evaluation status and document review state are separate concepts.
    review_status: null,
    country: dealCountry(deal, requirement),
    document_type: null,
    twin: dealTwin(deal),
    product: dealProduct(deal),
    companies: dealCompanies(deal),
    sources: sources.map(item => item.source),
    reference: null,
  };
}

function documentItem(
  deal: ComplianceDealInput,
  finding: ComplianceFindingInput,
  related: RelatedSource,
  requirement?: ComplianceRequirementInput,
): FixtureLibraryItem {
  const document = related.document;
  return {
    id: related.evidence.id,
    finding_key: null,
    kind: "document",
    title: text(document?.latest_version.file_name) || text(document?.title) || related.source.label,
    description: text(related.evidence.summary) || text(related.evidence.quote),
    status: text(finding.status) || null,
    review_status: reviewStatus(document?.review_state),
    country: dealCountry(deal, requirement),
    document_type: related.document_type,
    twin: dealTwin(deal),
    product: dealProduct(deal),
    companies: dealCompanies(deal),
    sources: [related.source],
    reference: null,
  };
}

function referenceSources(id: string, entry: Entry): ComplianceSource[] {
  const pairs: readonly (readonly [string, string])[] = [
    entry.source,
    ...(entry.alternate ? [entry.alternate] : []),
    ...(entry.discoveredBy ? [entry.discoveredBy] : []),
  ];
  return pairs.map(([label, url], index) => ({
    id: `${id}:source:${index}`,
    label,
    url: /^https?:\/\//i.test(url) ? url : null,
    quote: null,
    page_index: null,
    document_id: null,
  }));
}

function referenceItem(id: string, country: string, entry: Entry): FixtureLibraryItem {
  return {
    id,
    finding_key: null,
    kind: "reference",
    title: entry.title,
    description: entry.detail || entry.scope,
    status: null,
    review_status: null,
    country,
    document_type: "external_reference",
    twin: null,
    product: null,
    companies: [],
    sources: referenceSources(id, entry),
    reference: { ...entry },
    in_workspace: !id.startsWith("baseline:"),
  };
}

function searchable(item: ComplianceLibraryItem): string {
  return [
    item.title,
    item.description,
    item.finding_key,
    item.country,
    item.twin?.label,
    item.product?.label,
    ...item.companies.map(company => company.label),
    ...item.sources.flatMap(source => [source.label, source.quote ?? "", source.url ?? ""]),
    item.reference?.scope,
    item.reference?.responsibility,
    ...(item.reference?.documents ?? []),
    item.reference?.source?.[0],
    item.reference?.source?.[1],
    item.reference?.alternate?.[0],
    item.reference?.alternate?.[1],
    item.reference?.discoveredBy?.[0],
    item.reference?.discoveredBy?.[1],
  ].filter(Boolean).join(" ").toLocaleLowerCase();
}

function matches(item: ComplianceLibraryItem, params: ComplianceSearchParams, related: readonly RelatedSource[] = []): boolean {
  const query = text(params.q).toLocaleLowerCase();
  if (query && !searchable(item).includes(query)) return false;
  const country = normalizeComplianceCountry(params.country);
  if (country && item.country !== country
    && !(item.country === "EU" && euMarkets.has(country))) return false;
  if (params.company_id && !item.companies.some(company => company.id === params.company_id)) return false;
  if (params.product_id && item.product?.id !== params.product_id) return false;
  if (params.twin_id && item.twin?.id !== params.twin_id) return false;
  if (params.document_type || params.review_status) {
    const matchesSource = item.kind === "requirement"
      ? related.some(source =>
        (!params.document_type || source.document_type === params.document_type)
        && (!params.review_status || reviewStatus(source.document?.review_state) === params.review_status))
      : (!params.document_type || item.document_type === params.document_type)
        && (!params.review_status || item.review_status === params.review_status);
    if (!matchesSource) return false;
  }
  return true;
}

function pagination(params: ComplianceSearchParams): { page: number; pageSize: number } {
  const page = Number.isInteger(params.page) && (params.page ?? 0) >= 1 ? params.page as number : 1;
  const pageSize = Number.isInteger(params.page_size) && (params.page_size ?? 0) >= 1
    ? Math.min(params.page_size as number, 50)
    : 10;
  return { page, pageSize };
}

function linkedFilterPresent(params: ComplianceSearchParams): boolean {
  return Boolean(
    params.company_id
    || params.product_id
    || params.twin_id
    || params.review_status
    || (params.document_type && params.document_type !== "external_reference"),
  );
}

function stableItemOrder(left: ComplianceLibraryItem, right: ComplianceLibraryItem): number {
  return left.title.toLocaleLowerCase().localeCompare(right.title.toLocaleLowerCase()) || left.id.localeCompare(right.id);
}

function referenceIdentity(country: string | null, entry: Entry): string {
  return JSON.stringify([country, entry.title, entry.scope, entry.responsibility, entry.detail,
    entry.documents, entry.source, entry.alternate, entry.discoveredBy, entry.kind]);
}

function baselineItems(
  entries: Readonly<Record<string, readonly Entry[]>> | undefined,
  learnedReferences: readonly ComplianceLearnedReference[] | undefined,
  params: ComplianceSearchParams,
  savedReferenceIds: readonly string[] = [],
): FixtureLibraryItem[] {
  if ((params.kind ?? "requirements") !== "requirements" || linkedFilterPresent(params)) return [];
  const countryFilter = normalizeComplianceCountry(params.country);
  const industryFilter = params.industry?.toLowerCase();
  const items: FixtureLibraryItem[] = [];
  const savedKeys = new Set<string>();
  for (const [key, values] of Object.entries(entries ?? {})) {
    const [rawCountry, rawIndustry] = key.split(":", 2);
    const country = normalizeComplianceCountry(rawCountry);
    values.forEach((entry, index) => {
      if (country && savedReferenceIds.includes(`baseline:v1:${country}:${rawIndustry?.toLowerCase()}:${index}`)) savedKeys.add(referenceIdentity(country, entry));
    });
  }
  for (const [key, values] of Object.entries(entries ?? {})) {
    const [rawCountry, rawIndustry] = key.split(":", 2);
    const country = normalizeComplianceCountry(rawCountry);
    const industry = rawIndustry?.toLowerCase();
    if (!country || !industry || (countryFilter && country !== countryFilter) || (industryFilter && industry !== industryFilter)) continue;
    values.forEach((entry, index) => {
      const item = referenceItem(`baseline:v1:${country}:${industry}:${index}`, country, entry);
      item.in_workspace = savedKeys.has(referenceIdentity(country, entry));
      if (params.scope === "all" || item.in_workspace) items.push(item);
    });
  }
  for (const learned of learnedReferences ?? []) {
    const country = normalizeComplianceCountry(learned.country);
    const industry = learned.industry.toLowerCase();
    if (!country || (countryFilter && country !== countryFilter && !(country === "EU" && euMarkets.has(countryFilter))) || (industryFilter && industry !== industryFilter)) continue;
    items.push(referenceItem(`learned:${learned.id}`, country, learned.entry));
  }
  return items;
}

export function searchComplianceFixtures(input: ComplianceFixtureSearchInput): ComplianceSearchResult {
  const params = input.params ?? {};
  const kind = params.kind ?? "requirements";
  const items: FixtureLibraryItem[] = [];
  const seen = new Set<string>();
  const add = (item: FixtureLibraryItem, related: readonly RelatedSource[] = []) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    if (matches(item, params, related)) items.push(item);
  };

  for (const deal of input.deals) {
    const requirements = deal.requirements ?? [];
    const requirementsById = new Map(requirements.map(requirement => [requirement.id, requirement]));
    const documentsByVersion = new Map((deal.documents ?? []).map(document => [document.latest_version.id, document]));
    for (const finding of deal.findings ?? []) {
      if (!isCurrentFinding(finding) || !isComplianceFinding(finding)) continue;
      const requirement = finding.requirement_id ? requirementsById.get(finding.requirement_id) : undefined;
      const related = sourcesForFinding(finding, deal, documentsByVersion, input.resolveEvidence);
      if (kind === "requirements") add(requirementItem(deal, finding, requirement, related.sources), related.sources);
      if (kind === "documents") {
        for (const source of related.sources) {
          add(documentItem(deal, finding, source, requirement), [source]);
        }
      }
    }
  }

  if (kind === "requirements") {
    for (const item of baselineItems(input.baselineEntries, input.learnedReferences, { ...params, kind }, input.savedReferenceIds)) add(item);
  }
  const { page, pageSize } = pagination(params);
  const uniqueReferences = new Map<string, FixtureLibraryItem>();
  for (const item of items.filter(item => item.kind === "reference").sort(stableItemOrder)) {
    const key = referenceIdentity(item.country, item.reference!);
    const previous = uniqueReferences.get(key);
    if (!previous || (item.in_workspace && !previous.in_workspace)) uniqueReferences.set(key, item);
  }
  const ordered = [
    ...items.filter(item => item.kind !== "reference").sort(stableItemOrder),
    ...uniqueReferences.values(),
  ];
  const total = ordered.length;
  const start = (page - 1) * pageSize;
  return { items: ordered.slice(start, start + pageSize), total, page, page_size: pageSize };
}

export function complianceFilters(deals: readonly ComplianceDealInput[], countryLabels: Readonly<Record<string, string>> = {}): ComplianceFilters {
  const companies = new Map<string, ComplianceOption>();
  const products = new Map<string, ComplianceOption>();
  const twins = new Map<string, ComplianceOption>();
  const countries = new Map<string, ComplianceOption>();
  for (const deal of deals.filter(item => (item.findings ?? []).some(finding => isCurrentFinding(finding) && isComplianceFinding(finding)))) {
    for (const company of dealCompanies(deal)) companies.set(company.id, company);
    if (deal.product?.id) products.set(deal.product.id, option(deal.product.id, deal.product.name));
    if (deal.id) twins.set(deal.id, option(deal.id, deal.title));
    for (const finding of (deal.findings ?? []).filter(item => isCurrentFinding(item) && isComplianceFinding(item))) {
      const requirement = deal.requirements?.find(item => item.id === finding.requirement_id);
      const country = dealCountry(deal, requirement);
      if (country) countries.set(country, option(country, countryLabels[country] ?? country));
    }
  }
  const sort = (left: ComplianceOption, right: ComplianceOption) => left.label.localeCompare(right.label, "zh-CN") || left.id.localeCompare(right.id);
  return {
    companies: [...companies.values()].sort(sort),
    products: [...products.values()].sort(sort),
    twins: [...twins.values()].sort(sort),
    countries: [...countries.values()].sort(sort),
  };
}

export function complianceReferenceFixture(input: ComplianceFixtureSearchInput, referenceId: string): ComplianceLibraryItem | undefined {
  return baselineItems(input.baselineEntries, input.learnedReferences, { scope: "all", kind: "requirements" }, input.savedReferenceIds).find(item => item.id === referenceId);
}
