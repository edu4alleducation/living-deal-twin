import { expect, test } from "@playwright/test";
import { productApi } from "../../src/lib/product-api/client";
import { readCache } from "../../src/lib/product-api/read-cache";

test("compliance search passes combined filters and pagination without dropping Unicode", async () => {
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = async input => {
    urls.push(String(input));
    return Response.json({ items: [], total: 23, page: 2, page_size: 10 });
  };
  try {
    const result = await productApi.searchCompliance({ scope: "deals", kind: "documents", q: "包装 & CE", company_id: "company-one", product_id: "product-one", twin_id: "twin-one", country: "DE", document_type: "uploaded_pdf", review_status: "accepted", page: 2, page_size: 10 });
    const url = new URL(urls[0], "http://localhost");
    expect(url.pathname).toBe("/api/v1/compliance/library/search");
    expect(Object.fromEntries(url.searchParams)).toEqual({ scope: "deals", kind: "documents", q: "包装 & CE", company_id: "company-one", product_id: "product-one", twin_id: "twin-one", country: "DE", document_type: "uploaded_pdf", review_status: "accepted", page: "2", page_size: "10" });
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
