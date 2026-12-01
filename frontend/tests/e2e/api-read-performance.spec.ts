import { expect, test } from "@playwright/test";
import { productApi } from "../../src/lib/product-api/client";

function response(data: unknown, source = "backend") {
  return Response.json(data, { headers: { "X-Data-Source": source } });
}

test.describe.configure({ mode: "serial" });

test("reads do not wait for session, share only in-flight work, and retain mutation CSRF", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let releaseSession!: (value: Response) => void;
  let releaseCompanies!: (value: Response) => void;
  let companyReads = 0;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === "/api/v1/session") return new Promise(resolve => { releaseSession = resolve; });
    if (url === "/api/v1/companies?limit=12") {
      companyReads++;
      if (companyReads === 1) return new Promise(resolve => { releaseCompanies = resolve; });
      return response({ items: [], next_cursor: null, total: 0 });
    }
    if (url === "/api/v1/members/member") return response({ id: "member", role: "editor" });
    throw new Error(`Unexpected test URL ${url}`);
  };
  try {
    const session = productApi.getSession();
    const first = productApi.listCompanies({ limit: 12 });
    const duplicate = productApi.listCompanies({ limit: 12 });
    await Promise.resolve();
    expect(calls.map(call => call.url)).toEqual(["/api/v1/session", "/api/v1/companies?limit=12"]);
    releaseCompanies(response({ items: [{ id: "company", legal_name: "Buyer", jurisdiction: "DE" }], next_cursor: null, total: 1 }));
    const [a, b] = await Promise.all([first, duplicate]);
    expect(a).toEqual(b);
    expect(a.items[0].legal_name).toBe("Buyer");
    expect(a.total).toBe(1);
    await productApi.listCompanies({ limit: 12 });
    expect(companyReads).toBe(2);
    releaseSession(response({ csrf_token: "test-csrf-token" }));
    await session;
    await productApi.updateMember("member", 1, { role: "editor" });
    const mutation = calls.find(call => call.url.endsWith("/members/member"))!;
    expect(new Headers(mutation.init?.headers).get("X-CSRF-Token")).toBe("test-csrf-token");
    expect(new Headers(mutation.init?.headers).get("Idempotency-Key")).toBeTruthy();
    expect(calls.every(call => call.init?.credentials === "same-origin")).toBe(true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a failed shared read is released so retry performs a fresh request", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) throw new Error("temporary transport failure");
    return response({ items: [] });
  };
  try {
    const results = await Promise.allSettled([productApi.getConnections(), productApi.getConnections()]);
    expect(results.map(result => result.status)).toEqual(["rejected", "rejected"]);
    expect(calls).toBe(1);
    expect(await productApi.getConnections()).toEqual({ items: [] });
    expect(calls).toBe(2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("a successful mutation releases older reads without cancelling newer deduplication", async () => {
  const originalFetch = globalThis.fetch;
  const releases: Array<(value: Response) => void> = [];
  let reads = 0;
  globalThis.fetch = async input => {
    const url = String(input);
    if (url === "/api/v1/session") return response({ csrf_token: "test-csrf-token" });
    if (url.endsWith("/members/member")) return response({ id: "member", role: "editor" });
    reads++;
    return new Promise(resolve => { releases.push(resolve); });
  };
  try {
    const older = productApi.getConnections();
    await productApi.updateMember("member", 1, { role: "editor" });
    const newer = productApi.getConnections();
    expect(reads).toBe(2);
    releases[0](response({ items: [] }));
    await older;
    const sharedNewer = productApi.getConnections();
    expect(reads).toBe(2);
    releases[1](response({ items: [] }));
    await Promise.all([newer, sharedNewer]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("list totals are mapped in both backend and fixture modes", async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const source of ["backend", "fixtures"]) {
      const emptyPage = { items: [], next_cursor: "next-page", total: 43 };
      globalThis.fetch = async () => response(emptyPage, source);
      expect(await productApi.listDeals({ limit: 10 })).toEqual(emptyPage);

      const companyPage = {
        ...emptyPage,
        items: [{
          id: "company-1", legal_name: "Partner", jurisdiction: "DE", description: null,
          knowledge_revision: 1, linked_deal_count: 2, active_deal_count: 1,
          linked_products: [{ id: "product-1", name: "Industrial pump", sku: "P100" }],
        }],
        countries: ["DE", "SE"],
      };
      globalThis.fetch = async () => response(companyPage, source);
      expect(await productApi.listCompanies({ limit: 10, includeCountries: true })).toEqual(companyPage);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
