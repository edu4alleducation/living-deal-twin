import { expect, test } from "@playwright/test";
import { ApiError, peekApiRead, productApi } from "../../src/lib/product-api/client";
import { readCache } from "../../src/lib/product-api/read-cache";

test("compliance search passes combined filters and pagination without dropping Unicode", async () => {
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = async input => {
    urls.push(String(input));
    return Response.json({ items: [], total: 23, page: 2, page_size: 10 });
  };
  try {
    const result = await productApi.searchCompliance({ q: "包装 & CE", company_id: "company-one", product_id: "product-one", twin_id: "twin-one", country: "DE", document_type: "uploaded_pdf", page: 2, page_size: 10 });
    const url = new URL(urls[0], "http://localhost");
    expect(url.pathname).toBe("/api/v1/compliance/library/search");
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: "包装 & CE", company_id: "company-one", product_id: "product-one", twin_id: "twin-one", country: "DE", document_type: "uploaded_pdf", page: "2", page_size: "10" });
    expect(result).toEqual({ items: [], total: 23, page: 2, page_size: 10 });
  } finally { globalThis.fetch = originalFetch; }
});

test("compliance result cache separates pages and filters and clears at workspace changes", async () => {
  const originalFetch = globalThis.fetch;
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: {}, configurable: true });
  let reads = 0;
  globalThis.fetch = async () => Response.json({ items: [], total: ++reads, page: 1, page_size: 10 });
  readCache.setScope("compliance:workspace-a");
  try {
    expect((await productApi.searchCompliance({ page: 1, country: "DE" })).total).toBe(1);
    expect((await productApi.searchCompliance({ country: "DE", page: 1 })).total).toBe(1);
    expect((await productApi.searchCompliance({ country: "DE", page: 2 })).total).toBe(2);
    expect((await productApi.searchCompliance({ country: "CN", page: 1 })).total).toBe(3);
    readCache.setScope("compliance:workspace-b");
    expect((await productApi.searchCompliance({ country: "DE", page: 1 })).total).toBe(4);
  } finally {
    readCache.setScope(null);
    globalThis.fetch = originalFetch;
    if (windowDescriptor) Object.defineProperty(globalThis, "window", windowDescriptor);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("compliance reference search rejects legacy catalog payloads before caching", async () => {
  const originalFetch = globalThis.fetch;
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: {}, configurable: true });
  const params = { q: "CE", country: "DE", industry: "machinery" as const, page: 1, page_size: 10 };
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json(calls === 1
      ? { entries: [], reviewedOn: "2026-11-27" }
      : { items: [], total: 0, page: 1, page_size: 10 });
  };
  readCache.setScope("compliance:legacy-response");
  try {
    const error = await productApi.searchComplianceReferences(params).then(() => null, reason => reason);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 502,
      code: "invalid_response",
      message: "合规资料服务返回的数据格式不正确，请重试。",
    });
    expect(peekApiRead("searchComplianceReferences", params)).toBeUndefined();
    await expect(productApi.searchComplianceReferences(params)).resolves.toEqual({ items: [], total: 0, page: 1, page_size: 10 });
    expect(calls).toBe(2);
  } finally {
    readCache.setScope(null);
    globalThis.fetch = originalFetch;
    if (windowDescriptor) Object.defineProperty(globalThis, "window", windowDescriptor);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("compliance reference search forwards filters and pagination", async () => {
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  const result = { items: [], total: 0, page: 2, page_size: 10 };
  globalThis.fetch = async input => {
    urls.push(String(input));
    return Response.json(result);
  };
  try {
    await expect(productApi.searchComplianceReferences({ q: "包装 & CE", country: "DE", industry: "machinery", page: 2, page_size: 10 })).resolves.toEqual(result);
    const url = new URL(urls[0], "http://localhost");
    expect(url.pathname).toBe("/api/v1/compliance/library/references");
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: "包装 & CE", country: "DE", industry: "machinery", page: "2", page_size: "10" });
  } finally { globalThis.fetch = originalFetch; }
});


test("saving and editing document links sends the selected Twins, including an empty general reference", async () => {
  const originalFetch = globalThis.fetch;
  const writes: Array<{ path: string; method: string; body: unknown }> = [];
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    if (path.endsWith("/session")) return Response.json({ csrf_token: "local-test-csrf" });
    writes.push({ path, method: init?.method ?? "GET", body: JSON.parse(String(init?.body)) });
    return Response.json({ item: { id: "url:example", title: "Reference", countries: [], twins: [], products: [], companies: [], sources: [], in_workspace: true }, already_added: false });
  };
  try {
    await productApi.addComplianceReference("url:example", ["twin-a", "twin-b"]);
    await productApi.updateComplianceLinks("url:example", []);
    expect(writes).toEqual([
      { path: "/api/v1/compliance/library/references", method: "POST", body: { reference_id: "url:example", twin_ids: ["twin-a", "twin-b"] } },
      { path: "/api/v1/compliance/library/references/links", method: "PUT", body: { reference_id: "url:example", twin_ids: [] } },
    ]);
  } finally { globalThis.fetch = originalFetch; }
});
