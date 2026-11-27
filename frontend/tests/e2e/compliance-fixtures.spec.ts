import { expect, test } from "@playwright/test";

import {
  complianceFilters,
  complianceReferenceFixture,
  normalizeComplianceCountry,
  searchComplianceFixtures,
  searchComplianceReferences,
  type ComplianceDealInput,
  type ComplianceEvidenceInput,
} from "../../src/lib/product-api/compliance-fixtures";
import type { Entry } from "../../src/app/compliance/catalog";

const twinA = "00000000-0000-4000-8000-000000000001";
const twinB = "00000000-0000-4000-8000-000000000002";
const companyA = "00000000-0000-4000-8000-000000000010";
const companyB = "00000000-0000-4000-8000-000000000011";
const productA = "00000000-0000-4000-8000-000000000012";
const productB = "00000000-0000-4000-8000-000000000013";
const versionA = "00000000-0000-4000-8000-000000000110";
const versionB = "00000000-0000-4000-8000-000000000111";
const pdfDigest = "abcdef1234567890";
const sharedUrl = "https://example.test/shared.pdf";
const sharedUrlId = "url:6bf86b7b24f0914baf25745975e6f43cf60f92b8dd6e129a2bee38a1525a5bc2";
const pdfId = `pdf:${pdfDigest}`;

const evidenceByDeal: Record<string, ComplianceEvidenceInput> = {
  [`${twinA}:external-a`]: {
    id: "external-a",
    summary: "Twin A external copy",
    quote: "Shared source passage from Twin A.",
    source_url: `${sharedUrl}#page=2`,
  },
  [`${twinB}:external-b`]: {
    id: "external-b",
    summary: "Twin B external copy",
    quote: "Shared source passage from Twin B.",
    source_url: sharedUrl,
  },
  [`${twinA}:pdf-a`]: {
    id: "pdf-a",
    summary: "Twin A PDF copy",
    quote: "Certificate passage from Twin A.",
    document_version_id: versionA,
  },
  [`${twinB}:pdf-b`]: {
    id: "pdf-b",
    summary: "Twin B PDF copy",
    quote: "Certificate passage from Twin B.",
    document_version_id: versionB,
  },
};

function deal(id: string, title: string, companyId: string, productId: string, versionId: string, evidenceIds: string[]): ComplianceDealInput {
  return {
    id,
    title,
    opportunity: { market: "DEU" },
    manufacturer: { id: companyId, legal_name: `${title} Manufacturer` },
    parties: [{ company_id: companyId, company_name: `${title} Manufacturer` }],
    product: { id: productId, name: `${title} Product` },
    findings: [{
      id: `${id}:finding`,
      kind: "certification",
      check_key: "product_certification",
      status: "met",
      evidence_ids: evidenceIds,
      is_current: true,
    }],
    documents: [{
      id: `${id}:document`,
      title: `${title} certificate`,
      subject: { type: "deal", id },
      latest_version: {
        id: versionId,
        file_name: `${title}.pdf`,
        parse_state: "ready",
        pdf_digest: pdfDigest,
      },
    }],
  };
}

const deals = [
  deal(twinA, "Twin A", companyA, productA, versionA, ["external-a", "pdf-a"]),
  deal(twinB, "Twin B", companyB, productB, versionB, ["external-b", "pdf-b"]),
];

const resolveEvidence = (id: string, currentDeal: ComplianceDealInput) => evidenceByDeal[`${currentDeal.id}:${id}`];

const baselineEntry = (title: string, url = "https://example.test/catalogue"): Entry => ({
  title,
  scope: "德国工业泵",
  responsibility: "制造商",
  detail: "按官方要求核对资料。",
  documents: ["符合性声明"],
  source: ["Authority", url],
});
test("projects actual evidence into deduplicated document items with complete associations", () => {
  const result = searchComplianceFixtures({
    deals,
    resolveEvidence,
    params: { page: 1, page_size: 10 },
  });

  expect(result.total).toBe(2);
  expect(result.items.map(item => item.id)).toEqual([sharedUrlId, pdfId]);

  const shared = result.items.find(item => item.id === sharedUrlId)!;
  expect(shared).toMatchObject({
    id: sharedUrlId,
    document_type: "external_reference",
    countries: ["DE"],
    twins: [{ id: twinA, label: "Twin A" }, { id: twinB, label: "Twin B" }],
    products: [{ id: productA, label: "Twin A Product" }, { id: productB, label: "Twin B Product" }],
    in_workspace: true,
  });
  expect(shared.sources.map(source => ({ id: source.id, twin_id: source.twin_id }))).toEqual([
    { id: "external-a", twin_id: twinA },
    { id: "external-b", twin_id: twinB },
  ]);
  expect(shared.sources[0].url).toBe(sharedUrl);
  expect(shared).not.toHaveProperty("kind");
  expect(shared).not.toHaveProperty("status");
  expect(shared).not.toHaveProperty("review_status");
  expect(shared).not.toHaveProperty("finding_key");

  const uploaded = result.items.find(item => item.id === pdfId)!;
  expect(uploaded.twins.map(item => item.id)).toEqual([twinA, twinB]);
  expect(uploaded.sources.map(source => ({ id: source.id, document_id: source.document_id, twin_id: source.twin_id }))).toEqual([
    { id: "pdf-a", document_id: "00000000-0000-4000-8000-000000000001:document", twin_id: twinA },
    { id: "pdf-b", document_id: "00000000-0000-4000-8000-000000000002:document", twin_id: twinB },
  ]);
});

test("explicit document-link overrides replace effective Twins without forging source ownership", () => {
  const result = searchComplianceFixtures({
    deals,
    resolveEvidence,
    documentLinks: { [sharedUrlId]: [twinB] },
    params: { twin_id: twinB, q: "Shared source" },
  });
  expect(result.total).toBe(1);
  expect(result.items[0].twins.map(item => item.id)).toEqual([twinB]);
  expect(result.items[0].sources.map(source => source.twin_id)).toEqual([twinA, twinB]);

  const general = searchComplianceFixtures({
    deals,
    resolveEvidence,
    documentLinks: { [sharedUrlId]: [] },
    params: {},
  });
  const shared = general.items.find(item => item.id === sharedUrlId)!;
  expect(shared.twins).toEqual([]);
  expect(shared.products).toEqual([]);
  expect(shared.companies).toEqual([]);
});

test("manual relinks can target a different Twin and retain historical source evidence", () => {
  const historicalOwner = {
    ...deals[0],
    findings: deals[0].findings!.map(finding => ({ ...finding, is_current: false })),
  };
  const destination = { ...deals[1], findings: [] };
  const result = searchComplianceFixtures({
    deals: [historicalOwner, destination],
    resolveEvidence,
    documentLinks: { [sharedUrlId]: [twinB] },
    params: { product_id: productB },
  });
  expect(result.total).toBe(1);
  expect(result.items[0].twins.map(item => item.id)).toEqual([twinB]);
  expect(result.items[0].products.map(item => item.id)).toEqual([productB]);
  expect(result.items[0].sources.map(source => source.twin_id)).toEqual([twinA]);
});

test("facets are derived from team documents and ignore unrelated findings", () => {
  const unrelated: ComplianceDealInput = {
    id: "00000000-0000-4000-8000-000000000099",
    title: "Unrelated draft",
    opportunity: { market: "CN" },
    product: { id: "00000000-0000-4000-8000-000000000099", name: "Unrelated product" },
    parties: [{ company_id: "00000000-0000-4000-8000-000000000099", company_name: "Unrelated company" }],
    findings: [{ id: "fit", kind: "fit", check_key: "technical_fit", status: "met" }],
  };
  const filters = complianceFilters([...deals, unrelated], { DE: "德国" }, { resolveEvidence });
  expect(filters.companies.map(item => item.id)).toEqual([companyA, companyB]);
  expect(filters.products.map(item => item.id)).toEqual([productA, productB]);
  expect(filters.twins.map(item => item.id)).toEqual([twinA, twinB]);
  expect(filters.countries).toEqual([{ id: "DE", label: "德国" }]);
  expect(normalizeComplianceCountry("德国")).toBe("DE");
  expect(normalizeComplianceCountry("DEU")).toBe("DE");
});

test("corpus search requires an explicit q, country, or industry and preserves old saved ids", () => {
  const baselineEntries = {
    "DE:machinery": [baselineEntry("Selected rule")],
    "CA:machinery": [baselineEntry("Other rule", "https://example.test/other")],
  };
  const input = {
    deals: [],
    baselineEntries,
    savedReferenceIds: ["baseline:v1:DE:machinery:0"],
  };
  expect(searchComplianceReferences({ ...input, params: {} })).toMatchObject({ items: [], total: 0, page: 1, page_size: 10 });

  const searched = searchComplianceReferences({ ...input, params: { q: "Selected" } });
  expect(searched.total).toBe(1);
  expect(searched.items[0]).toMatchObject({
    id: "url:fda8f73d3fa193cd31114b7e4284159b17e42a98b5593051461ffdd5e29acfea",
    in_workspace: true,
    reference: baselineEntries["DE:machinery"][0],
  });
  expect(complianceReferenceFixture(input, "baseline:v1:DE:machinery:0")?.id).toBe(searched.items[0].id);
  expect(searchComplianceReferences({ ...input, params: { country: "CA" } }).total).toBe(1);
  expect(searchComplianceReferences({ ...input, params: { industry: "machinery" } }).total).toBe(2);
});
