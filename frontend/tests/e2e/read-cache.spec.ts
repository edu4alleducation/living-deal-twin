import { expect, test } from "@playwright/test";
import { ReadCache, readKey } from "../../src/lib/product-api/read-cache";
import { peekApiRead, productApi } from "../../src/lib/product-api/client";
import { readCache } from "../../src/lib/product-api/read-cache";

function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((a,b) => { resolve=a; reject=b; }); return { promise, resolve, reject }; }
async function settled() { for (let i = 0; i < 5; i++) await Promise.resolve(); }
const policy = { freshFor: 30, retainFor: 100 };

test("warm reads reuse data and stale reads refresh once without replacing visible content", async () => {
  let now = 0; let calls = 0;
  const cache = new ReadCache(() => now); cache.setScope("workspace:one");
  const pending = deferred<string>();
  const loader = () => { calls++; return calls === 1 ? Promise.resolve("first") : pending.promise; };
  expect(await cache.read("page", loader, policy)).toBe("first");
  expect(await cache.read("page", loader, policy)).toBe("first"); expect(calls).toBe(1);
  now = 40;
  expect(await cache.read("page", loader, policy)).toBe("first");
  expect(await cache.read("page", loader, policy)).toBe("first"); expect(calls).toBe(2);
  pending.resolve("updated"); await settled();
  expect(cache.peek("page", policy)).toBe("updated");
});

test("failed refresh retains content, failed initial load remains retryable, and expired entries block for fresh data", async () => {
  let now = 0; const cache = new ReadCache(() => now); cache.setScope("one");
  cache.put("page", "saved"); now = 40;
  expect(await cache.read<string>("page", async () => { throw new Error("offline"); }, policy)).toBe("saved"); await settled();
  expect(cache.peek("page", policy)).toBe("saved");
  await expect(cache.read("empty", async () => { throw new Error("offline"); }, policy)).rejects.toThrow("offline");
  expect(await cache.read("empty", async () => "retried", policy)).toBe("retried");
  now = 120; expect(cache.peek("page", policy)).toBeUndefined();
  const pending = deferred<string>(); let completed = false;
  const result = cache.read("page", () => pending.promise, policy).then(value => { completed = true; return value; });
  await settled(); expect(completed).toBe(false); pending.resolve("fresh"); expect(await result).toBe("fresh");
});

test("writes invalidate in-flight reads so an older result cannot overwrite a newer response", async () => {
  let now = 0; const cache = new ReadCache(() => now); cache.setScope("one"); cache.put("page", "saved");
  now = 40; const older = deferred<string>(); const newer = deferred<string>();
  await cache.read("page", () => older.promise, policy);
  cache.invalidate();
  await cache.read("page", () => newer.promise, policy);
  newer.resolve("newest"); await settled(); older.resolve("obsolete"); await settled();
  expect(cache.peek("page", policy)).toBe("newest");
});

test("identity changes and logout clear cached content and reject late writes from the previous identity", async () => {
  const cache = new ReadCache(); cache.setScope("user:a:workspace:a"); cache.put("page", "private-a");
  const pending = deferred<string>(); const request = cache.read("pending", () => pending.promise);
  cache.setScope("user:b:workspace:b"); expect(cache.peek("page")).toBeUndefined();
  pending.resolve("private-a-late"); await request; expect(cache.peek("pending")).toBeUndefined();
  cache.put("page", "private-b"); cache.setScope(null); expect(cache.peek("page")).toBeUndefined();
});

test("keys isolate filters and pagination, normalize object ordering, and cache size is bounded", () => {
  expect(readKey("listDeals", [{ q: "pump", cursor: "next" }])).toBe(readKey("listDeals", [{ cursor: "next", q: "pump", status: undefined }]));
  expect(readKey("listDeals", [{ cursor: "next" }])).not.toBe(readKey("listDeals", [{}]));
  const cache = new ReadCache(Date.now, 2); cache.setScope("one"); cache.put("one", 1); cache.put("two", 2); cache.put("three", 3);
  expect(cache.peek("one")).toBeUndefined(); expect(cache.peek("three")).toBe(3);
});

test("client cache is scoped by verified session and successful edits invalidate warm reads", async () => {
  const originalFetch = globalThis.fetch; const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: {}, configurable: true });
  let workspace = "one"; let reads = 0;
  globalThis.fetch = async input => {
    const url = String(input); const headers = { "X-Data-Source": "fixtures" };
    if (url.endsWith("/session")) return Response.json({ user: { id: "user" }, workspace: { id: workspace }, role: "owner", capabilities: [], csrf_token: "csrf", expires_at: "2099-01-01T00:00:00Z" }, { headers });
    if (url.endsWith("/knowledge")) return Response.json({ products: [], marker: ++reads }, { headers });
    return Response.json({}, { headers });
  };
  try {
    await productApi.getSession();
    await productApi.getKnowledge(); await productApi.getKnowledge(); expect(reads).toBe(1);
    expect(peekApiRead("getKnowledge")).toBeTruthy();
    await productApi.updateMember("member", 1, { role: "editor" }); await productApi.getKnowledge(); await settled(); expect(reads).toBe(2);
    workspace = "two"; await productApi.getSession(); expect(peekApiRead("getKnowledge")).toBeUndefined();
    await productApi.getKnowledge(); expect(reads).toBe(3);
    await productApi.logout(); expect(peekApiRead("getKnowledge")).toBeUndefined();
  } finally {
    globalThis.fetch = originalFetch; readCache.setScope(null);
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow); else Reflect.deleteProperty(globalThis, "window");
  }
});

test("a session response finishing after logout cannot restore the previous cache scope", async () => {
  const originalFetch = globalThis.fetch; const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: {}, configurable: true });
  const pending = deferred<Response>();
  globalThis.fetch = async (input, init) => String(input).endsWith("/session") && init?.method === "DELETE"
    ? new Response(null, { status: 204 }) : pending.promise;
  try {
    const previousSession = productApi.getSession();
    await productApi.logout();
    pending.resolve(Response.json({ user: { id: "old-user" }, workspace: { id: "old-workspace" }, role: "owner", capabilities: [], csrf_token: "old-token" }, { headers: { "X-Data-Source": "fixtures" } }));
    await expect(previousSession).rejects.toMatchObject({ status: 401, code: "session_changed" });
    expect(readCache.getScope()).toBeNull();
  } finally {
    globalThis.fetch = originalFetch; readCache.setScope(null);
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow); else Reflect.deleteProperty(globalThis, "window");
  }
});

test("live revision and completed jobs refresh reads, and unauthorized responses clear private cache", async () => {
  const originalFetch = globalThis.fetch; const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: {}, configurable: true });
  let revision = 1; let knowledgeReads = 0;
  globalThis.fetch = async input => {
    const url = String(input); const headers = { "X-Data-Source": "fixtures" };
    if (url.endsWith("/session")) return Response.json({ user: { id: "user" }, workspace: { id: "workspace" }, role: "owner", capabilities: [], csrf_token: "csrf" }, { headers });
    if (url.includes("/deals/cache-deal")) return Response.json({ revision }, { headers });
    if (url.includes("/jobs/")) return Response.json({ id: "cache-job", status: "succeeded" }, { headers });
    if (url.endsWith("/knowledge")) return Response.json({ products: [], marker: ++knowledgeReads }, { headers });
    return Response.json({ error: { code: "unauthorized", message: "expired" } }, { status: 401, headers });
  };
  try {
    await productApi.getSession(); await productApi.getDeal("cache-deal");
    revision = 2; await productApi.getDealRevision("cache-deal"); await productApi.getDeal("cache-deal");
    await expect.poll(() => peekApiRead("getDeal", "cache-deal")?.revision, { intervals: [5] }).toBe(2);
    await productApi.getKnowledge(); expect(knowledgeReads).toBe(1);
    await productApi.getJob("cache-job"); await productApi.getKnowledge(); expect(knowledgeReads).toBe(2);
    await expect(productApi.getConnections()).rejects.toMatchObject({ status: 401 });
    expect(peekApiRead("getDeal", "cache-deal")).toBeUndefined(); expect(peekApiRead("getKnowledge")).toBeUndefined();
  } finally {
    globalThis.fetch = originalFetch; readCache.setScope(null);
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow); else Reflect.deleteProperty(globalThis, "window");
  }
});

test("an explicit retry waits for fresh data and reports refresh failures", async () => {
  const cache = new ReadCache(); cache.setScope("one"); cache.put("page", "old");
  cache.invalidate("page", true);
  await expect(cache.read<string>("page", async () => { throw new Error("refresh failed"); })).rejects.toThrow("refresh failed");
  expect(cache.peek("page")).toBe("old");
  expect(await cache.read("page", async () => "fresh")).toBe("fresh");
});

test("a late unauthorized response from the previous login does not invalidate a newer session", async () => {
  const originalFetch = globalThis.fetch; const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: {}, configurable: true });
  const oldRead = deferred<Response>(); const newSession = deferred<Response>(); let sessions = 0;
  const session = (workspace: string) => Response.json({ user: { id: "user" }, workspace: { id: workspace }, role: "owner", capabilities: [], csrf_token: "csrf" }, { headers: { "X-Data-Source": "fixtures" } });
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/session") && init?.method === "DELETE") return new Response(null, { status: 204 });
    if (url.endsWith("/session")) return ++sessions === 1 ? session("old-workspace") : newSession.promise;
    return oldRead.promise;
  };
  try {
    await productApi.getSession();
    const older = productApi.getConnections().catch(error => error);
    await productApi.logout();
    const newer = productApi.getSession();
    oldRead.resolve(Response.json({ error: { code: "unauthorized" } }, { status: 401 }));
    expect((await older).status).toBe(401);
    newSession.resolve(session("new-workspace"));
    await expect(newer).resolves.toMatchObject({ workspace: { id: "new-workspace" } });
    expect(readCache.getScope()).toContain("new-workspace");
  } finally {
    globalThis.fetch = originalFetch; readCache.setScope(null);
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow); else Reflect.deleteProperty(globalThis, "window");
  }
});

test("failed logout still clears private cached data", async () => {
  const originalFetch = globalThis.fetch; const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: {}, configurable: true });
  globalThis.fetch = async (input, init) => {
    if (init?.method === "DELETE") throw new Error("offline");
    return Response.json(String(input).endsWith("/session")
      ? { user: { id: "user" }, workspace: { id: "one" }, role: "owner", capabilities: [], csrf_token: "csrf" }
      : { products: [] }, { headers: { "X-Data-Source": "fixtures" } });
  };
  try {
    await productApi.getSession(); await productApi.getKnowledge(); expect(peekApiRead("getKnowledge")).toBeTruthy();
    await expect(productApi.logout()).rejects.toMatchObject({ status: 0 });
    expect(readCache.getScope()).toBeNull(); expect(peekApiRead("getKnowledge")).toBeUndefined();
  } finally {
    globalThis.fetch = originalFetch; readCache.setScope(null);
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow); else Reflect.deleteProperty(globalThis, "window");
  }
});
