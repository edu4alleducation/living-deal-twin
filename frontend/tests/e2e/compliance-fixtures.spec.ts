import { expect, test } from "@playwright/test";

import {
  complianceFilters,
  normalizeComplianceCountry,
  searchComplianceFixtures,
  type ComplianceDealInput,
  type ComplianceEvidenceInput,
} from "../../src/lib/product-api/compliance-fixtures";
import type { Entry } from "../../src/app/compliance/catalog";

const twinId = "00000000-0000-4000-8000-000000000001";
const companyId = "00000000-0000-4000-8000-000000000010";
const buyerId = "00000000-0000-4000-8000-000000000011";
const productId = "00000000-0000-4000-8000-000000000012";
const requirementId = "00000000-0000-4000-8000-000000000300";
const pdfDocumentId = "00000000-0000-4000-8000-000000000100";

const evidence: Record<string, ComplianceEvidenceInput> = {
  excerpt: {
    id: "00000000-0000-4000-8000-000000000201",
    summary: "包装单元资料摘录",
    quote: "ISPM 15 mark observed on the packing unit.",
    page_index: 2,
  },
  uploaded: {
    id: "00000000-0000-4000-8000-000000000202",
    summary: "供应商合规 PDF",
    quote: "Certificate of conformity for P100.",
    document_version_id: "00000000-0000-4000-8000-000000000110",
  },
  official: {
    id: "00000000-0000-4000-8000-000000000203",
    summary: "EUR-Lex 官方来源",
    quote: "Official machinery reference.",
    source_url: "https://eur-lex.europa.eu/eli/dir/2006/42/oj",
  },
  spoofed: {
    id: "00000000-0000-4000-8000-000000000204",
    summary: "未知网址摘录",
    quote: "Unverified source excerpt.",
    source_url: "https://example.invalid/not-an-official-source",
  },
  providerReceipt: {
    id: "00000000-0000-4000-8000-000000000205",
    summary: "provider response receipt",
    locator: "provider_api_response",
    quote: "raw provider payload",
  },
};

const deal: ComplianceDealInput = {
  id: twinId,
  title: "P100 德国供货合作",
  opportunity: { market: "DEU" },
  manufacturer: { id: companyId, legal_name: "华源流体设备" },
  parties: [
    { company_id: companyId, company_name: "华源流体设备" },
    { company_id: buyerId, company_name: "Müller Industrial GmbH" },
  ],
  product: { id: productId, name: "P100 工业离心泵" },
  requirements: [
    { id: requirementId, label: "欧盟产品合规资料", jurisdiction: null, review_status: "accepted" },
    { id: "00000000-0000-4000-8000-000000000301", label: "进口清关资料", jurisdiction: "DE", review_status: "accepted" },
  ],
  findings: [
    {
      id: "00000000-0000-4000-8000-000000000401",
      requirement_id: requirementId,
      kind: "requirement",
      check_key: "market_product_compliance",
      status: "unresolved",
      explanation: "欧盟产品合规资料待补。",
      evidence_ids: [evidence.excerpt.id, evidence.providerReceipt.id],
      is_current: true,
    },
    {
      id: "00000000-0000-4000-8000-000000000402",
      requirement_id: "00000000-0000-4000-8000-000000000301",
      kind: "buyer_import_clearance",
      check_key: "market_import_clearance",
      status: "met",
      explanation: "进口清关资料已上传。",
      evidence_ids: [evidence.uploaded.id],
      is_current: true,
    },
    {
      id: "00000000-0000-4000-8000-000000000403",
      kind: "certification",
      check_key: "p100_certification",
      status: "met",
      explanation: "认证来源已核对。",
      evidence_ids: [evidence.official.id, evidence.spoofed.id],
      is_current: true,
    },
    {
      id: "00000000-0000-4000-8000-000000000404",
      kind: "fit",
      check_key: "p100_specification",
      status: "met",
      explanation: "技术规格匹配。",
      is_current: true,
    },
    {
      id: "00000000-0000-4000-8000-000000000405",
      kind: "context",
      check_key: "market_compliance_context",
      status: "unresolved",
      explanation: "市场调研上下文。",
      is_current: true,
    },
    {
      id: "00000000-0000-4000-8000-000000000406",
      kind: "import",
      check_key: "market_import",
      status: "unresolved",
      explanation: "通用贸易检查。",
      is_current: true,
    },
  ],
  documents: [{
    id: pdfDocumentId,
    title: "P100 合规证书",
    subject: { type: "deal", id: twinId },
    review_state: "accepted",
    latest_version: {
      id: "00000000-0000-4000-8000-000000000110",
      file_name: "P100-compliance.pdf",
      parse_state: "ready",
    },
  }],
};

const resolveEvidence = (id: string) => evidence[id === evidence.excerpt.id ? "excerpt" : id === evidence.uploaded.id ? "uploaded" : id === evidence.official.id ? "official" : id === evidence.spoofed.id ? "spoofed" : "providerReceipt"];

const baselineEntry = (title: string): Entry => ({
  title,
  scope: "德国工业泵",
  responsibility: "制造商",
  detail: "按官方要求核对资料。",
  documents: ["符合性声明"],
  source: ["EUR-Lex", "https://eur-lex.europa.eu/eli/dir/2006/42/oj"],
});

test("fixture search classifies findings and maps exact evidence/document ids", () => {
  const result = searchComplianceFixtures({
    deals: [deal],
    resolveEvidence: (id) => resolveEvidence(id),
    params: { scope: "deals", kind: "requirements" },
  });

  expect(result.total).toBe(3);
  expect(new Set(result.items.map(item => item.finding_key))).toEqual(new Set([
    "market_product_compliance",
    "market_import_clearance",
    "p100_certification",
  ]));
  const marketRequirement = result.items.find(item => item.finding_key === "market_product_compliance")!;
  expect(marketRequirement).toMatchObject({
    id: "00000000-0000-4000-8000-000000000401",
    kind: "requirement",
    status: "unresolved",
    review_status: null,
    document_type: null,
    country: "DE",
  });
  expect(marketRequirement.sources.map(source => source.id)).toEqual([evidence.excerpt.id]);
  expect(marketRequirement.sources.some(source => source.id === evidence.providerReceipt.id)).toBe(false);
});

test("fixture document search includes excerpts and official references while preserving review state", () => {
  const result = searchComplianceFixtures({
    deals: [deal],
    resolveEvidence: (id) => resolveEvidence(id),
    params: { scope: "deals", kind: "documents" },
  });

  expect(result.total).toBe(4);
  const excerpt = result.items.find(item => item.id === evidence.excerpt.id)!;
  const uploaded = result.items.find(item => item.id === evidence.uploaded.id)!;
  const official = result.items.find(item => item.id === evidence.official.id)!;
  const spoofed = result.items.find(item => item.id === evidence.spoofed.id)!;
  expect(excerpt).toMatchObject({ kind: "document", document_type: "source_excerpt", review_status: null });
  expect(uploaded).toMatchObject({ document_type: "uploaded_pdf", review_status: "accepted", status: "met" });
  expect(uploaded.sources[0].document_id).toBe(pdfDocumentId);
  expect(official.document_type).toBe("external_reference");
  expect(spoofed.document_type).toBe("external_reference");
});

test("fixture filters combine source and linked-object filters with stable counted pages", () => {
  const base = { deals: [deal], resolveEvidence: (id: string) => resolveEvidence(id) };
  const pageOne = searchComplianceFixtures({ ...base, params: { kind: "documents", page: 1, page_size: 2 } });
  const pageTwo = searchComplianceFixtures({ ...base, params: { kind: "documents", page: 2, page_size: 2 } });
  expect(pageOne.total).toBe(4);
  expect(pageOne.items.map(item => item.id)).toEqual([evidence.official.id, evidence.uploaded.id]);
  expect(pageTwo.items.map(item => item.id)).toEqual([evidence.excerpt.id, evidence.spoofed.id]);

  const filtered = searchComplianceFixtures({
    ...base,
    params: {
      kind: "requirements",
      country: "DE",
      company_id: companyId,
      product_id: productId,
      twin_id: twinId,
      document_type: "uploaded_pdf",
      review_status: "accepted",
    },
  });
  expect(filtered.total).toBe(1);
  expect(filtered.items[0]).toMatchObject({ finding_key: "market_import_clearance", review_status: null });
});

test("scope all adds baseline references only when no explicit deal link filter is used", () => {
  const baselineEntries = {
    "DE:machinery": [baselineEntry("机械产品符合性"), baselineEntry("进口申报与 EORI")],
    "CN:machinery": [baselineEntry("中国机械要求")],
  };
  const all = searchComplianceFixtures({
    deals: [deal],
    baselineEntries,
    resolveEvidence: (id) => resolveEvidence(id),
    params: { scope: "all", kind: "requirements", country: "DEU", industry: "machinery" },
  });
  expect(all.total).toBe(5);
  expect(all.items.filter(item => item.kind === "reference").map(item => item.id)).toEqual([
    "baseline:v1:DE:machinery:0",
    "baseline:v1:DE:machinery:1",
  ]);

  const linked = searchComplianceFixtures({
    deals: [deal],
    baselineEntries,
    resolveEvidence: (id) => resolveEvidence(id),
    params: { scope: "all", kind: "requirements", twin_id: twinId },
  });
  expect(linked.total).toBe(3);
  expect(linked.items.every(item => item.kind === "requirement")).toBe(true);

  const official = searchComplianceFixtures({
    deals: [deal],
    baselineEntries,
    resolveEvidence: (id) => resolveEvidence(id),
    params: { scope: "all", kind: "requirements", document_type: "external_reference" },
  });
  expect(official.items.some(item => item.kind === "reference")).toBe(true);
  expect(official.items.every(item => item.document_type === null || item.document_type === "external_reference")).toBe(true);
});

test("fixture filters only expose current compliance-linked workspace objects", () => {
  const unrelated: ComplianceDealInput = {
    id: "00000000-0000-4000-8000-000000000099",
    title: "技术适配草稿",
    opportunity: { market: "CN" },
    product: { id: "00000000-0000-4000-8000-000000000099", name: "未关联产品" },
    parties: [{ company_id: "00000000-0000-4000-8000-000000000099", company_name: "不应出现的公司" }],
    findings: [{ id: "fit", kind: "fit", check_key: "technical_fit", status: "met" }],
  };
  const filters = complianceFilters([deal, unrelated], { DE: "德国" });
  expect(filters.companies.map(item => item.id)).toEqual([companyId, buyerId]);
  expect(filters.products.map(item => item.id)).toEqual([productId]);
  expect(filters.twins.map(item => item.id)).toEqual([twinId]);
  expect(filters.countries).toEqual([{ id: "DE", label: "德国" }]);
  expect(normalizeComplianceCountry("德国")).toBe("DE");
  expect(normalizeComplianceCountry("DEU")).toBe("DE");
});


test("EU-wide learned references remain discoverable in member markets", () => {
  const input = {
    deals: [],
    learnedReferences: [{ id: "packaging", country: "EU", industry: "machinery" as const, entry: baselineEntry("ISPM 15") }],
  };
  const germany = searchComplianceFixtures({ ...input, params: { scope: "all", country: "DE" } });
  expect(germany.items.map(item => item.id)).toEqual(["learned:packaging"]);
  expect(germany.items[0].country).toBe("EU");
  expect(searchComplianceFixtures({ ...input, params: { scope: "all", country: "US" } }).total).toBe(0);
});


test("country filters retain evidence when jurisdiction and Twin market differ", () => {
  const regionalDeal = {
    ...deal,
    requirements: [{ ...deal.requirements![0], jurisdiction: "EU" }],
    findings: [deal.findings![0]],
  };
  for (const kind of ["requirements", "documents"] as const) {
    const result = searchComplianceFixtures({ deals: [regionalDeal], resolveEvidence,
      params: { kind, country: "DE" } });
    expect(result.total).toBe(1);
    expect(result.items[0].country).toBe("EU");
  }
});


test("explicit jurisdictions take precedence over the Twin market and unrelated requirements do not add facets", () => {
  const input = { ...deal, requirements: [
    { ...deal.requirements![0], jurisdiction: "CN" },
    { id: "unlinked", label: "Unrelated", jurisdiction: "US" },
  ], findings: [deal.findings![0]] };
  for (const kind of ["requirements", "documents"] as const) {
    expect(searchComplianceFixtures({ deals: [input], resolveEvidence, params: { kind, country: "DE" } }).total).toBe(0);
    expect(searchComplianceFixtures({ deals: [input], resolveEvidence, params: { kind, country: "CN" } }).total).toBe(1);
  }
  expect(complianceFilters([input]).countries).toEqual([{ id: "CN", label: "CN" }]);
});


test("workspace fixture references include saved selections and agent references without the global catalogue", () => {
  const saved = "baseline:v1:DE:machinery:0";
  const baselineEntries = { "DE:machinery": [{ title: "Selected rule", scope: "EU", responsibility: "Supplier", detail: "Read the source", documents: [], source: ["Source", "https://example.test/selected"] as const }],
    "CA:machinery": [{ title: "Unselected rule", scope: "Canada", responsibility: "Supplier", detail: "Other reference", documents: [], source: ["Source", "https://example.test/other"] as const }] };
  const result = searchComplianceFixtures({ deals: [], baselineEntries, savedReferenceIds: [saved], params: { scope: "deals" } });
  expect(result.items.map(item => item.id)).toEqual([saved]);
  expect(result.items[0].in_workspace).toBe(true);
  expect(result.items[0].status).toBeNull();
  const explore = searchComplianceFixtures({ deals: [], baselineEntries, savedReferenceIds: [saved], params: { scope: "all" } });
  expect(explore.total).toBe(2);
  expect(explore.items.find(item => item.id === "baseline:v1:CA:machinery:0")?.in_workspace).toBe(false);
  expect(searchComplianceFixtures({ deals: [], baselineEntries, savedReferenceIds: [saved], params: { twin_id: "unlinked-twin" } }).total).toBe(0);
});


test("identical cross-industry fixture references share a workspace save", () => {
  const entry = { title: "Common import reference", scope: "Importers", responsibility: "Importer", detail: "Import guidance", documents: [], source: ["Authority", "https://example.test/import"] as const };
  const input = { deals: [], baselineEntries: { "DE:machinery": [entry], "DE:electrical": [entry] }, savedReferenceIds: ["baseline:v1:DE:machinery:0"] };
  expect(searchComplianceFixtures({ ...input, params: { scope: "all" } }).total).toBe(1);
  expect(searchComplianceFixtures(input).total).toBe(1);
  const electrical = searchComplianceFixtures({ ...input, params: { scope: "all", industry: "electrical" } });
  expect(electrical.total).toBe(1);
  expect(electrical.items[0].in_workspace).toBe(true);
});
