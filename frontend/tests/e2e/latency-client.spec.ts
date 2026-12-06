import { expect, test } from "@playwright/test";
import { productApi } from "../../src/lib/product-api/client";
import { readCache } from "../../src/lib/product-api/read-cache";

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
