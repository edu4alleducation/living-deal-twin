import { createHash } from "node:crypto";

import { markets } from "@/app/compliance/markets";
import type { Entry, Industry } from "@/app/compliance/catalog";
import type {
  ComplianceDocumentType,
  ComplianceFilters,
  ComplianceLibraryItem,
  ComplianceOption,
  ComplianceReferenceSearchParams,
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
  review_state?: "pending" | "accepted" | "rejected" | null;
  updated_at?: string | null;
  /** Fixture-only identity metadata; production document fields stay unchanged. */
  pdf_digest?: string | null;
  digest?: string | null;
  latest_version: {
    id: string;
    file_name?: string | null;
    parse_state?: string | null;
    /** Fixture-only identity metadata for cross-Twin PDF copies. */
    pdf_digest?: string | null;
    digest?: string | null;
    content_sha256?: string | null;
    source_snapshot_id?: string | null;
    provenance?: ComplianceEvidenceProvenance | null;
  };
};

export type ComplianceEvidenceProvenance = {
  source_url?: string | null;
  source_system?: string | null;
  external_id?: string | null;
  source_snapshot_id?: string | null;
  content_sha256?: string | null;
  digest?: string | null;
  provenance?: string | null;
};

export type ComplianceEvidenceInput = {
  id: string;
  quote?: string | null;
  summary?: string | null;
  page_index?: number | null;
  locator?: string | null;
  source_url?: string | null;
  document_version_id?: string | null;
  provenance?: ComplianceEvidenceProvenance | null;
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

export type ComplianceDocumentLinks = Readonly<Record<string, readonly string[]>> | ReadonlyMap<string, readonly string[]>;

export type ComplianceFixtureParams = ComplianceSearchParams & Pick<ComplianceReferenceSearchParams, "official">;

export type ComplianceFixtureSearchInput = {
  deals: readonly ComplianceDealInput[];
  baselineEntries?: Readonly<Record<string, readonly Entry[]>>;
  learnedReferences?: readonly ComplianceLearnedReference[];
  resolveEvidence?: ComplianceEvidenceResolver;
  params?: ComplianceFixtureParams;
  savedReferenceIds?: readonly string[];
  documentLinks?: ComplianceDocumentLinks;
};

export type ComplianceReferenceSearchInput = ComplianceFixtureSearchInput;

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
  SINGAPORE: "SG", 新加坡: "SG",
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

const TRADE_CHECK_KEYS = new Set(["market_export", "market_import"]);
const NON_COMPLIANCE_KINDS = new Set(["context", "screening", "screening.checked", "research.evidence_added"]);
const GENERIC_TRADE_KINDS = new Set(["export", "import", "seller_import_clearance", "trade", "trade_check", "trade_review"]);
const API_RESPONSE_LOCATOR = "provider_api_response";

type RelatedSource = {
  evidence: ComplianceEvidenceInput;
  source: ComplianceSource;
  document?: ComplianceDocumentInput;
  document_type: ComplianceDocumentType;
  country: string | null;
};

type TwinContext = {
  twin: ComplianceOption;
  product: ComplianceOption | null;
  companies: ComplianceOption[];
  country: string | null;
};

type Candidate = {
  id: string;
  aliases: Set<string>;
  title: string;
  description: string;
  documentType: ComplianceDocumentType;
  countries: Set<string>;
  industries: Set<Industry>;
  twins: Map<string, TwinContext>;
  sources: ComplianceSource[];
  reference: Entry | null;
  officialVariants?: Array<{ country: string; industry: Industry; entry: Entry }>;
  inWorkspace: boolean;
  richness: number;
};

type CandidateCollection = {
  candidates: Map<string, Candidate>;
  byAlias: Map<string, Candidate>;
  knownTwins: Map<string, TwinContext>;
};

export function normalizeComplianceCountry(value: string | null | undefined): string | null {
  const normalized = value?.trim().toUpperCase();
  if (!normalized) return null;
  return ISO_3166_ALPHA3[normalized] ?? COUNTRY_ALIASES[normalized] ?? normalized;
}

export function isComplianceFinding(finding: Pick<ComplianceFindingInput, "check_key" | "kind">): boolean {
  const checkKey = finding.check_key.trim().toLowerCase();
  const kind = finding.kind.trim().toLowerCase();
  const explicitKey = EXPLICIT_COMPLIANCE_KEYS.has(checkKey);
  const explicit = explicitKey || EXPLICIT_COMPLIANCE_KINDS.has(kind) || /compliance|certif/.test(checkKey);
  if (!explicit || TRADE_CHECK_KEYS.has(checkKey) || NON_COMPLIANCE_KINDS.has(kind)) return false;
  return explicitKey || !GENERIC_TRADE_KINDS.has(kind);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function option(id: string, label: string): ComplianceOption {
  return { id, label };
}

function dedupeOptions(values: readonly ComplianceOption[]): ComplianceOption[] {
  const result = new Map<string, ComplianceOption>();
  for (const value of values) {
    if (!value.id) continue;
    const prior = result.get(value.id);
    result.set(value.id, prior && prior.label !== prior.id ? prior : { id: value.id, label: value.label || value.id });
  }
  return [...result.values()].sort((left, right) => left.label.localeCompare(right.label, "zh-CN") || left.id.localeCompare(right.id));
}

function dealCompanies(deal: ComplianceDealInput): ComplianceOption[] {
  const companies = new Map<string, ComplianceOption>();
  if (deal.manufacturer?.id) companies.set(deal.manufacturer.id, option(deal.manufacturer.id, text(deal.manufacturer.legal_name) || deal.manufacturer.id));
  for (const party of deal.parties ?? []) {
    if (!party.company_id) continue;
    const label = text(party.company_name) || companies.get(party.company_id)?.label || party.company_id;
    companies.set(party.company_id, option(party.company_id, label));
  }
  return [...companies.values()];
}

function dealCountry(deal: ComplianceDealInput, requirement?: ComplianceRequirementInput): string | null {
  return normalizeComplianceCountry(requirement?.jurisdiction) ?? normalizeComplianceCountry(deal.opportunity?.market);
}

function dealContext(deal: ComplianceDealInput, requirement?: ComplianceRequirementInput): TwinContext {
  return {
    twin: option(deal.id, text(deal.title) || deal.id),
    product: deal.product?.id ? option(deal.product.id, text(deal.product.name) || deal.product.id) : null,
    companies: dealCompanies(deal),
    country: dealCountry(deal, requirement),
  };
}

function isExcludedEvidence(evidence: ComplianceEvidenceInput): boolean {
  return evidence.locator === API_RESPONSE_LOCATOR;
}

function sourceUrl(evidence: ComplianceEvidenceInput): string | null {
  const raw = text(evidence.source_url) || text(evidence.provenance?.source_url);
  if (!/^https?:\/\//i.test(raw)) return null;
  const withoutFragment = raw.split("#", 1)[0];
  try {
    new URL(withoutFragment);
    return withoutFragment;
  } catch {
    return null;
  }
}

function sourceLabel(evidence: ComplianceEvidenceInput): string {
  return text(evidence.summary) || text(evidence.quote).replace(/\s+/g, " ").slice(0, 96) || `来源 ${evidence.id}`;
}

function sourceFor(evidence: ComplianceEvidenceInput, documentId: string | null, twinId: string): ComplianceSource {
  return {
    id: evidence.id,
    label: sourceLabel(evidence),
    url: sourceUrl(evidence),
    quote: text(evidence.quote) || null,
    page_index: typeof evidence.page_index === "number" ? evidence.page_index : null,
    document_id: documentId,
    twin_id: twinId,
  };
}

function sourceTypeFor(evidence: ComplianceEvidenceInput, document?: ComplianceDocumentInput): ComplianceDocumentType {
  if (document) return "uploaded_pdf";
  return sourceUrl(evidence) ? "external_reference" : "source_excerpt";
}

function referenceSources(alias: string, entry: Entry): ComplianceSource[] {
  const pairs: readonly (readonly [string, string])[] = [
    entry.source,
    ...(entry.alternate ? [entry.alternate] : []),
    ...(entry.discoveredBy ? [entry.discoveredBy] : []),
  ];
  return pairs.map(([label, value], index) => {
    const rawUrl = text(value);
    const url = /^https?:\/\//i.test(rawUrl) ? rawUrl.split("#", 1)[0] : null;
    return {
      id: `${alias}:source:${index}`,
      label: text(label),
      url,
      quote: null,
      page_index: null,
      document_id: null,
    };
  });
}

function sourcesForFinding(
  finding: ComplianceFindingInput,
  deal: ComplianceDealInput,
  documentsByVersion: ReadonlyMap<string, ComplianceDocumentInput>,
  resolveEvidence?: ComplianceEvidenceResolver,
): RelatedSource[] {
  const sources: RelatedSource[] = [];
  const seenEvidence = new Set<string>();
  const blockedEvidence = new Set([finding.provider_response_evidence_id].filter((value): value is string => Boolean(value)));
  const requirement = (deal.requirements ?? []).find(item => item.id === finding.requirement_id);
  for (const evidenceId of finding.evidence_ids ?? []) {
    if (seenEvidence.has(evidenceId) || blockedEvidence.has(evidenceId)) continue;
    seenEvidence.add(evidenceId);
    const evidence = resolveEvidence?.(evidenceId, deal);
    if (!evidence || evidence.id !== evidenceId || isExcludedEvidence(evidence)) continue;
    const document = evidence.document_version_id ? documentsByVersion.get(evidence.document_version_id) : undefined;
    if (TRADE_CHECK_KEYS.has(finding.check_key) && document?.review_state !== "accepted") continue;
    sources.push({
      evidence,
      source: sourceFor(evidence, document?.id ?? null, deal.id),
      document,
      document_type: sourceTypeFor(evidence, document),
      country: dealCountry(deal, requirement),
    });
  }
  return sources;
}

function latestVersionMetadata(document?: ComplianceDocumentInput): {
  pdfDigest: string;
  sourceSystem: string;
  externalId: string;
  sourceSnapshotId: string;
  contentSha256: string;
} {
  const version = document?.latest_version;
  const provenance = version?.provenance;
  return {
    pdfDigest: text(document?.pdf_digest) || text(document?.digest) || text(version?.pdf_digest) || text(version?.digest),
    sourceSystem: text(provenance?.source_system),
    externalId: text(provenance?.external_id),
    sourceSnapshotId: text(version?.source_snapshot_id) || text(provenance?.source_snapshot_id),
    contentSha256: text(version?.content_sha256) || text(provenance?.content_sha256) || text(provenance?.digest),
  };
}

function evidenceIdentity(related: RelatedSource): string {
  const url = sourceUrl(related.evidence);
  const metadata = latestVersionMetadata(related.document);
  if (metadata.pdfDigest || (related.document && metadata.contentSha256)) return `pdf:${metadata.pdfDigest || metadata.contentSha256}`;
  if (url) return `url:${sha256(url)}`;
  const provenance = related.evidence.provenance;
  const sourceSystem = text(provenance?.source_system) || metadata.sourceSystem;
  const externalId = text(provenance?.external_id) || metadata.externalId || text(provenance?.source_snapshot_id) || metadata.sourceSnapshotId;
  const contentSha256 = text(provenance?.content_sha256) || text(provenance?.digest) || metadata.contentSha256;
  if (sourceSystem || externalId || contentSha256) return `source:${sha256(`${sourceSystem}:${externalId}:${contentSha256}`)}`;
  return `source:${sha256(`evidence:${related.evidence.id}`)}`;
}

function referenceIdentity(country: string | null, entry: Entry): string {
  const url = [entry.source, entry.alternate, entry.discoveredBy]
    .map(source => source?.[1])
    .map(value => text(value))
    .find(value => /^https?:\/\//i.test(value));
  if (url) return `url:${sha256(url.split("#", 1)[0])}`;
  return `reference:${sha256(JSON.stringify([entry.title, entry.scope, entry.responsibility, entry.detail, entry.documents, entry.source, entry.alternate, entry.discoveredBy, entry.kind]))}`;
}

function baselineAlias(country: string, industry: string, index: number): string {
  return `baseline:v1:${country}:${industry.toLowerCase()}:${index}`;
}

function addAlias(candidate: Candidate, alias: string, byAlias: Map<string, Candidate>): void {
  if (!alias) return;
  candidate.aliases.add(alias);
  byAlias.set(alias, candidate);
}

function candidateFor(candidates: Map<string, Candidate>, byAlias: Map<string, Candidate>, id: string, defaults: Omit<Candidate, "id" | "aliases">): Candidate {
  const existing = candidates.get(id);
  if (existing) return existing;
  const candidate: Candidate = { id, aliases: new Set([id]), ...defaults };
  candidates.set(id, candidate);
  byAlias.set(id, candidate);
  return candidate;
}

function addReference(
  collection: CandidateCollection,
  entry: Entry,
  country: string,
  industry: Industry,
  alias: string,
): void {
  const id = referenceIdentity(country, entry);
  const candidate = candidateFor(collection.candidates, collection.byAlias, id, {
    title: entry.title,
    description: text(entry.detail) || text(entry.scope),
    documentType: referenceSources(alias, entry).some(source => source.url) ? "external_reference" : "source_excerpt",
    countries: new Set<string>(),
    industries: new Set<Industry>(),
    twins: new Map<string, TwinContext>(),
    sources: [],
    reference: null,
    inWorkspace: false,
    richness: 0,
  });
  addAlias(candidate, alias, collection.byAlias);
  candidate.countries.add(country);
  const incomingSources = referenceSources(alias, entry);
  for (const source of incomingSources) {
    if (!candidate.sources.some(existing => existing.id === source.id)) candidate.sources.push(source);
  }
  candidate.industries.add(industry);
  if (alias.startsWith("baseline:")) (candidate.officialVariants ??= []).push({ country, industry, entry });
  const richness = text(entry.detail).length + text(entry.scope).length + entry.documents.length * 8 + 32;
  if (!candidate.reference || richness > candidate.richness) {
    candidate.reference = { ...entry };
    candidate.title = entry.title;
    candidate.description = text(entry.detail) || text(entry.scope);
    candidate.richness = richness;
  }
}

function addSource(collection: CandidateCollection, related: RelatedSource, context: TwinContext): void {
  const id = evidenceIdentity(related);
  const candidate = candidateFor(collection.candidates, collection.byAlias, id, {
    title: text(related.document?.latest_version.file_name) || text(related.document?.title) || related.source.label,
    description: text(related.evidence.summary) || text(related.evidence.quote),
    documentType: related.document_type,
    countries: new Set<string>(),
    industries: new Set<Industry>(),
    twins: new Map<string, TwinContext>(),
    sources: [],
    reference: null,
    inWorkspace: true,
    richness: 0,
  });
  addAlias(candidate, related.evidence.id, collection.byAlias);
  const sourceSnapshotId = text(related.evidence.provenance?.source_snapshot_id) || text(related.document?.latest_version.source_snapshot_id);
  if (sourceSnapshotId) addAlias(candidate, sourceSnapshotId, collection.byAlias);
  candidate.inWorkspace = true;
  candidate.countries.add(related.country ?? "");
  const priorTypeRank = { source_excerpt: 0, external_reference: 1, uploaded_pdf: 2 } as const;
  if (priorTypeRank[related.document_type] > priorTypeRank[candidate.documentType]) candidate.documentType = related.document_type;
  candidate.twins.set(context.twin.id, context);
  const sourceKey = `${related.source.id}:${related.source.twin_id ?? ""}`;
  if (!candidate.sources.some(source => `${source.id}:${source.twin_id ?? ""}` === sourceKey)) candidate.sources.push(related.source);
}

function addSavedAliases(collection: CandidateCollection, savedReferenceIds: readonly string[]): void {
  for (const savedId of savedReferenceIds) {
    const candidate = collection.byAlias.get(savedId) ?? collection.candidates.get(savedId);
    if (candidate) candidate.inWorkspace = true;
  }
}

function collectCandidates(input: ComplianceFixtureSearchInput): CandidateCollection {
  const collection: CandidateCollection = { candidates: new Map(), byAlias: new Map(), knownTwins: new Map() };
  for (const deal of input.deals) {
    const requirementsById = new Map((deal.requirements ?? []).map(requirement => [requirement.id, requirement]));
    const documentsByVersion = new Map((deal.documents ?? []).map(document => [document.latest_version.id, document]));
    collection.knownTwins.set(deal.id, dealContext(deal));
    for (const finding of deal.findings ?? []) {
      const acceptedTrade = TRADE_CHECK_KEYS.has(finding.check_key) && finding.status === "met" && finding.is_current !== false;
      if (!acceptedTrade && !isComplianceFinding(finding)) continue;
      const requirement = finding.requirement_id ? requirementsById.get(finding.requirement_id) : undefined;
      const context = dealContext(deal, requirement);
      for (const related of sourcesForFinding(finding, deal, documentsByVersion, input.resolveEvidence)) addSource(collection, related, context);
    }
  }
  for (const [key, entries] of Object.entries(input.baselineEntries ?? {})) {
    const [rawCountry, rawIndustry] = key.split(":", 2);
    const country = normalizeComplianceCountry(rawCountry);
    const industry = rawIndustry?.toLowerCase() as Industry | undefined;
    if (!country || !industry) continue;
    entries.forEach((entry, index) => addReference(collection, entry, country, industry, baselineAlias(country, industry, index)));
  }
  for (const learned of input.learnedReferences ?? []) {
    const country = normalizeComplianceCountry(learned.country);
    if (!country) continue;
    addReference(collection, learned.entry, country, learned.industry.toLowerCase() as Industry, `learned:${learned.id}`);
    const candidate = collection.byAlias.get(`learned:${learned.id}`);
    if (candidate) candidate.inWorkspace = true;
  }
  addSavedAliases(collection, input.savedReferenceIds ?? []);
  return collection;
}

function mapLinkOverride(documentLinks: ComplianceDocumentLinks | undefined, candidate: Candidate): readonly string[] | undefined {
  if (!documentLinks) return undefined;
  if (typeof (documentLinks as ReadonlyMap<string, readonly string[]>).get === "function") {
    const links = documentLinks as ReadonlyMap<string, readonly string[]>;
    if (links.has(candidate.id)) return links.get(candidate.id) ?? [];
    for (const alias of candidate.aliases) if (links.has(alias)) return links.get(alias) ?? [];
    return undefined;
  }
  const links = documentLinks as Readonly<Record<string, readonly string[]>>;
  if (Object.prototype.hasOwnProperty.call(links, candidate.id)) return links[candidate.id] ?? [];
  for (const alias of candidate.aliases) if (Object.prototype.hasOwnProperty.call(links, alias)) return links[alias] ?? [];
  return undefined;
}

function effectiveTwinIds(candidate: Candidate, documentLinks: ComplianceDocumentLinks | undefined): string[] {
  const override = mapLinkOverride(documentLinks, candidate);
  return [...new Set(override ?? [...candidate.twins.keys()])];
}

function projectCandidate(candidate: Candidate, documentLinks?: ComplianceDocumentLinks, knownTwins: ReadonlyMap<string, TwinContext> = new Map()): ComplianceLibraryItem {
  const twinIds = effectiveTwinIds(candidate, documentLinks);
  const linkedContexts = twinIds.map(id => candidate.twins.get(id) ?? knownTwins.get(id)).filter((value): value is TwinContext => Boolean(value));
  const twins = dedupeOptions(linkedContexts.map(context => context.twin).concat(twinIds.filter(id => !candidate.twins.has(id) && !knownTwins.has(id)).map(id => option(id, id))));
  const products = dedupeOptions(linkedContexts.flatMap(context => context.product ? [context.product] : []));
  const companies = dedupeOptions(linkedContexts.flatMap(context => context.companies));
  const countries = [...candidate.countries].filter(Boolean).sort();
  return {
    id: candidate.id,
    title: candidate.title,
    description: candidate.description,
    document_type: candidate.documentType,
    countries,
    twins,
    products,
    companies,
    sources: candidate.sources.map(source => ({ ...source })).sort((left, right) => left.id.localeCompare(right.id)),
    reference: candidate.reference ? { ...candidate.reference } : null,
    in_workspace: candidate.inWorkspace,
  };
}

function searchable(item: ComplianceLibraryItem): string {
  return [
    item.title,
    item.description,
    ...item.countries,
    ...item.twins.map(twin => twin.label),
    ...item.products.map(product => product.label),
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

function countryMatches(item: ComplianceLibraryItem, country: string | null): boolean {
  if (!country) return true;
  return item.countries.some(value => value === country || (value === "EU" && euMarkets.has(country)));
}

function matches(item: ComplianceLibraryItem, params: ComplianceSearchParams): boolean {
  const query = text(params.q).toLocaleLowerCase();
  if (query && !searchable(item).includes(query)) return false;
  if (!countryMatches(item, normalizeComplianceCountry(params.country))) return false;
  if (params.company_id && !item.companies.some(company => company.id === params.company_id)) return false;
  if (params.product_id && !item.products.some(product => product.id === params.product_id)) return false;
  if (params.twin_id && !item.twins.some(twin => twin.id === params.twin_id)) return false;
  if (params.document_type && item.document_type !== params.document_type) return false;
  return true;
}

function pagination(params: ComplianceSearchParams): { page: number; pageSize: number } {
  const page = Number.isInteger(params.page) && (params.page ?? 0) >= 1 ? params.page as number : 1;
  const pageSize = Number.isInteger(params.page_size) && (params.page_size ?? 0) >= 1 ? Math.min(params.page_size as number, 50) : 10;
  return { page, pageSize };
}

function stableItemOrder(left: ComplianceLibraryItem, right: ComplianceLibraryItem): number {
  return left.title.toLocaleLowerCase().localeCompare(right.title.toLocaleLowerCase()) || left.id.localeCompare(right.id);
}

function itemList(collection: CandidateCollection, input: ComplianceFixtureSearchInput, predicate: (candidate: Candidate, item: ComplianceLibraryItem) => boolean): ComplianceLibraryItem[] {
  return [...collection.candidates.values()]
    .map(candidate => ({ candidate, item: projectCandidate(candidate, input.documentLinks, collection.knownTwins) }))
    .filter(({ candidate, item }) => predicate(candidate, item))
    .map(({ item }) => item)
    .sort(stableItemOrder);
}

function paged(items: ComplianceLibraryItem[], params: ComplianceSearchParams): ComplianceSearchResult {
  const { page, pageSize } = pagination(params);
  const start = (page - 1) * pageSize;
  return { items: items.slice(start, start + pageSize), total: items.length, page, page_size: pageSize };
}

export function searchComplianceFixtures(input: ComplianceFixtureSearchInput): ComplianceSearchResult {
  const params = input.params ?? {};
  const collection = collectCandidates(input);
  const items = itemList(collection, input, (candidate, item) => item.in_workspace
    && (params.industry === "unclassified" ? candidate.industries.size === 0
      : !params.industry || candidate.industries.has(params.industry))
    && matches(item, params));
  return paged(items, params);
}

function libraryReference(entry: Entry) {
  if (entry.kind === "pdf") return true;
  const pathname = entry.source[1]?.split(/[?#]/, 1)[0].toLowerCase() ?? "";
  return !entry.title.endsWith("准入查询") && !entry.title.includes("常见问题")
    && !pathname.includes("/access-to-markets/") && !pathname.split("/").some(part => part.startsWith("faq"));
}

export function searchComplianceReferences(input: ComplianceReferenceSearchInput): ComplianceSearchResult {
  const params = input.params ?? {};
  if (!params.official && !text(params.q) && !text(params.country) && !params.industry) return paged([], params);
  const collection = collectCandidates(input);
  const industry = params.industry?.toLowerCase() as Industry | undefined;
  if (params.official) {
    const country = normalizeComplianceCountry(params.country);
    const items = [...collection.candidates.values()].flatMap(candidate => {
      const variants = candidate.officialVariants?.filter(item =>
        libraryReference(item.entry) && (!industry || item.industry === industry) && (!country || item.country === country ||
          (item.country === "EU" && euMarkets.has(country)))) ?? [];
      const selected = variants.find(item => item.country === country) ?? variants[0];
      if (!selected) return [];
      const item = projectCandidate(candidate, input.documentLinks, collection.knownTwins);
      item.reference = selected.entry;
      item.title = selected.entry.title;
      item.description = selected.entry.detail || selected.entry.scope;
      return matches(item, { q: params.q }) ? [item] : [];
    });
    items.sort((left, right) =>
      Number(right.reference?.kind === "pdf") - Number(left.reference?.kind === "pdf") || stableItemOrder(left, right));
    return paged(items, params);
  }
  const items = itemList(collection, input, (candidate, item) => {
    if (industry && !candidate.industries.has(industry)) return false;
    return matches(item, { ...params, company_id: undefined, product_id: undefined, twin_id: undefined, document_type: undefined });
  });
  return paged(items, params);
}

export function complianceFilters(
  deals: readonly ComplianceDealInput[],
  countryLabels: Readonly<Record<string, string>> = {},
  options: Omit<ComplianceFixtureSearchInput, "deals" | "params"> = {},
): ComplianceFilters {
  const input: ComplianceFixtureSearchInput = { ...options, deals, params: {} };
  const collection = collectCandidates(input);
  const items = itemList(collection, input, (_candidate, item) => item.in_workspace);
  const companies = new Map<string, ComplianceOption>();
  const products = new Map<string, ComplianceOption>();
  const twins = new Map<string, ComplianceOption>();
  const countries = new Map<string, ComplianceOption>();
  for (const item of items) {
    for (const company of item.companies) companies.set(company.id, company);
    for (const product of item.products) products.set(product.id, product);
    for (const twin of item.twins) twins.set(twin.id, twin);
    for (const country of item.countries) countries.set(country, option(country, countryLabels[country] ?? country));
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
  const collection = collectCandidates(input);
  const candidate = collection.byAlias.get(referenceId) ?? collection.candidates.get(referenceId);
  return candidate ? projectCandidate(candidate, input.documentLinks, collection.knownTwins) : undefined;
}
