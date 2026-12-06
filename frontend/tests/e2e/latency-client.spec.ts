import { expect, test } from "@playwright/test";
import { productApi } from "../../src/lib/product-api/client";
import { readCache } from "../../src/lib/product-api/read-cache";

test("conditional chat polling carries revisions, skips unchanged bodies, and supports older servers", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; tag: string | null }> = [];
  let step = 0;
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), tag: new Headers(init?.headers).get("If-None-Match") });
    step++;
    if (step === 2) return new Response(null, { status: 304, headers: {
      ETag: '"one"', "X-Deal-Revision": "1",
    } });
    const headers = step === 1 ? { ETag: '"one"', "X-Deal-Revision": "1" }
      : step === 3 ? { ETag: '"two"', "X-Deal-Revision": "2" } : undefined;
    return Response.json({ id: "poll-chat", items: [{ content: `turn-${step}` }] }, { headers });
  };
  try {
    await productApi.getConversation("poll-chat");
    expect(await productApi.pollConversation("poll-chat", "deal")).toEqual({ feed: undefined, revision: 1 });
    const changed = await productApi.pollConversation("poll-chat", "deal");
    expect(changed.revision).toBe(2);
    expect(changed.feed?.items[0].content).toBe("turn-3");
    expect((await productApi.pollConversation("poll-chat")).feed?.id).toBe("poll-chat");
    await productApi.pollConversation("poll-chat");
    expect(requests.map(request => request.tag)).toEqual([null, '"one"', '"one"', '"two"', null]);
    expect(requests.every(request => request.url === "/api/v1/chat/conversations/poll-chat")).toBe(true);
  } finally { globalThis.fetch = originalFetch; }
});

test("a rejected conditional poll clears the saved validator", async () => {
  const originalFetch = globalThis.fetch;
  const tags: Array<string | null> = [];
  globalThis.fetch = async (_input, init) => {
    tags.push(new Headers(init?.headers).get("If-None-Match"));
    if (tags.length === 2) return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
    return Response.json({ id: "expired-chat", items: [] }, { headers: { ETag: '"private"' } });
  };
  try {
    await productApi.getConversation("expired-chat");
    await expect(productApi.pollConversation("expired-chat")).rejects.toMatchObject({ status: 401 });
    await productApi.pollConversation("expired-chat");
    expect(tags).toEqual([null, '"private"', null]);
  } finally { globalThis.fetch = originalFetch; }
});

test("older backend revision probes preserve delivery refreshes and tolerate a failed probe", async () => {
  const originalFetch = globalThis.fetch;
  let probes = 0;
  globalThis.fetch = async input => {
    if (String(input).endsWith("/revision")) {
      probes++;
      return probes === 1 ? Response.json({ revision: 7 }) : new Response(null, { status: 503 });
    }
    return Response.json({ id: "older-chat", items: [] });
  };
  try {
    expect((await productApi.pollConversation("older-chat", "deal")).revision).toBe(7);
    expect((await productApi.pollConversation("older-chat", "deal")).feed?.id).toBe("older-chat");
    expect(probes).toBe(2);
  } finally { globalThis.fetch = originalFetch; }
});

test("an older conditional poll cannot replace a newer full refresh or its validator", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  let release!: (response: Response) => void;
  let finalTag: string | null = null;
  globalThis.fetch = async (_input, init) => {
    calls++;
    if (calls === 2) return new Promise(resolve => { release = resolve; });
    if (calls === 4) finalTag = new Headers(init?.headers).get("If-None-Match");
    return Response.json({ id: "overlap-chat", items: [] }, { headers: {
      ETag: calls === 1 ? '"old"' : '"new"', "X-Deal-Revision": calls === 1 ? "1" : "2",
    } });
  };
  try {
    await productApi.getConversation("overlap-chat");
    const stale = productApi.pollConversation("overlap-chat");
    await productApi.getConversation("overlap-chat");
    release(Response.json({ id: "overlap-chat", items: [] }, { headers: {
      ETag: '"old"', "X-Deal-Revision": "1",
    } }));
    expect(await stale).toEqual({ feed: undefined, revision: 2 });
    await productApi.pollConversation("overlap-chat");
    expect(finalTag).toBe('"new"');
  } finally { globalThis.fetch = originalFetch; }
});

test("chat opening and source translation preserve unrelated reads; business writes invalidate them", async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: {}, configurable: true });
  let knowledgeReads = 0;
  const headers = { "X-Data-Source": "fixtures" };
  globalThis.fetch = async input => {
    const url = String(input);
    if (url.endsWith("/session")) return Response.json({
      user: { id: "latency-user" }, workspace: { id: "latency-workspace" },
      role: "owner", capabilities: [], csrf_token: "csrf",
    }, { headers });
    if (url.endsWith("/knowledge")) return Response.json({ products: [], marker: ++knowledgeReads }, { headers });
    if (url.endsWith("/source-translations")) return Response.json({ translation_zh: "译文" }, { headers });
    return Response.json({ id: "existing-chat", items: [], next_cursor: null }, { headers });
  };
  try {
    await productApi.getSession();
    await productApi.getKnowledge();
    await productApi.openConversation("deal");
    await productApi.getKnowledge();
    await productApi.reopenChat("existing-chat");
    await productApi.getKnowledge();
    await productApi.translateSource("An excerpt");
    await productApi.getKnowledge();
    expect(knowledgeReads).toBe(1);

    await productApi.updateMember("member", 1, { role: "editor" });
    await productApi.getKnowledge();
    expect(knowledgeReads).toBe(2);
  } finally {
    globalThis.fetch = originalFetch;
    readCache.setScope(null);
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
