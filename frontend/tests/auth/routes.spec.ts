import { createServer, type Server } from "node:http";
import { expect, test } from "@playwright/test";
import { NextRequest } from "next/server";
import { proxy } from "../../src/proxy";

const validToken = "v".repeat(43);
const session = {
  user: { id: "00000000-0000-4000-8000-000000000001", display_name: "Auth test" },
  workspace: { id: "00000000-0000-4000-8000-000000000002", name: "Private workspace", primary_company_id: null },
  role: "owner",
  mode: "team",
  capabilities: [],
  csrf_token: "test-csrf",
  expires_at: "2099-01-01T00:00:00Z",
};
let backend: Server;
let sessionReads: string[] = [];

test.beforeAll(async () => {
  backend = createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (request.url === "/api/v1/auth/feishu/start") {
      response.writeHead(302, { Location: "/sign-in?callback_test=1" }).end();
      return;
    }
    if (request.url === "/api/v1/session") {
      const cookie = request.headers.cookie ?? "";
      sessionReads.push(cookie);
      if (cookie.includes("ldt_session=" + "t".repeat(43))) return;
      if (cookie.includes("ldt_session=" + "x".repeat(43))) {
        request.socket.destroy();
        return;
      }
      const malformed = cookie.includes("ldt_session=" + "m".repeat(43));
      const status = cookie.includes("ldt_session=" + validToken) || malformed ? 200
        : cookie.includes("ldt_session=" + "u".repeat(43)) ? 503
        : cookie.includes("ldt_session=" + "r".repeat(43)) ? 302
        : cookie.includes("ldt_session=" + "b".repeat(43)) ? 403 : 401;
      response.writeHead(status, { "Content-Type": "application/json", ...(status === 302 ? { Location: "/api/v1/auth/feishu/start" } : {}) });
      response.end(JSON.stringify(malformed ? {} : status === 200 ? session : { error: { code: "session_unavailable", message: "Sign in required" } }));
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(request.url === "/api/v1/delivery/schedule" ? { orders: [], assignments: [] }
      : request.url?.includes("conversations") ? [] : { items: [], next_cursor: null, total: 0 }));
  });
  await new Promise<void>((resolve, reject) => {
    backend.once("error", reject);
    backend.listen(4319, "127.0.0.1", resolve);
  });
});

test.afterAll(async () => {
  backend.closeAllConnections();
  await new Promise<void>((resolve, reject) => backend.close(error => error ? reject(error) : resolve()));
});

test.beforeEach(() => { sessionReads = []; });

const protectedPaths = [
  "/", "/twins", "/twins/10000000-0000-4000-8000-000000000001?view=evidence",
  "/companies", "/companies/00000000-0000-4000-8000-000000000011",
  "/knowledge", "/knowledge/products/00000000-0000-4000-8000-000000000012",
  "/schedule", "/compliance", "/files", "/settings", "/settings/team", "/settings/connections",
  "/future-private-route", "/twins/example.pdf", "/sign-in/private-route",
];

for (const path of protectedPaths) {
  test(`signed-out requests cannot receive page content: ${path}`, async ({ request }) => {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status()).toBe(307);
    const location = new URL(response.headers().location, "http://127.0.0.1:3108");
    expect(location.pathname).toBe("/sign-in");
    expect(location.searchParams.get("return_to")).toBe(path);
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(await response.text()).not.toContain("workspace-rail");
    expect(sessionReads).toEqual([]);
  });
}

test("root redirect works without JavaScript and keeps a chat deep link", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  const target = "/?chat=00000000-0000-4000-8000-000000000003";
  try {
    await page.goto("http://127.0.0.1:3108" + target);
    expect(new URL(page.url()).pathname).toBe("/sign-in");
    await expect(page.locator(".workspace-rail")).toHaveCount(0);
    const href = await page.locator('a[href^="/api/v1/auth/feishu/start"]').getAttribute("href");
    expect(new URL(href!, page.url()).searchParams.get("return_to")).toBe(target);
  } finally {
    await context.close();
  }
});

for (const [name, token] of [
  ["forged or expired", "e"], ["revoked membership", "b"], ["backend error", "u"],
  ["backend redirect", "r"], ["unreachable backend", "x"],
  ["malformed backend response", "m"], ["backend timeout", "t"],
]) {
  test(`${name} sessions do not unlock protected pages`, async ({ request }) => {
    const response = await request.get("/", {
      headers: { Cookie: `ldt_session=${token.repeat(43)}` }, maxRedirects: 0,
    });
    expect(response.status()).toBe(307);
    expect(new URL(response.headers().location, "http://127.0.0.1:3108").pathname).toBe("/sign-in");
    expect(await response.text()).not.toContain("workspace-rail");
    expect(sessionReads.length).toBeGreaterThan(0);
  });
}

test("authenticated requests are verified by the backend and cannot be publicly cached", async ({ request }) => {
  const response = await request.get("/", { headers: { Cookie: `ldt_session=${validToken}` } });
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(sessionReads).toEqual([`ldt_session=${validToken}`]);
});

test("RSC navigation and prefetch require the same session", async ({ request }) => {
  const requests: Record<string, string>[] = [{ RSC: "1" }, { RSC: "1", "Next-Router-Prefetch": "1" }];
  for (const extraHeaders of requests) {
    const response = await request.get("/twins?_rsc=auth-test", { headers: extraHeaders, maxRedirects: 0 });
    expect(response.status()).toBe(307);
    expect(await response.text()).not.toContain("workspace-rail");
  }
});

test("login, recovery, OAuth, and public assets remain reachable", async ({ request }) => {
  for (const path of ["/sign-in", "/sign-in/recover", "/artwork/feishu-logo.svg", "/compliance/countries.json"]) {
    expect((await request.get(path, { maxRedirects: 0 })).status()).toBe(200);
  }
  const oauth = await request.get("/api/v1/auth/feishu/start", { maxRedirects: 0 });
  expect(oauth.status()).toBe(302);
  expect(oauth.headers().location).toBe("/sign-in?callback_test=1");
  expect((await request.get("/api/v1/session")).status()).toBe(401);
});

test("workspace stays hidden while the browser rechecks the session, including a rejected check", async ({ context, page }) => {
  await context.addCookies([{ name: "ldt_session", value: validToken, url: "http://127.0.0.1:3108" }]);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let requested = false;
  await page.route("**/api/v1/session", async route => {
    requested = true;
    await pending;
    await route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: { code: "unauthorised", message: "Session expired" } }) });
  });
  try {
    await page.goto("/");
    await expect.poll(() => requested).toBe(true);
    await expect(page.locator(".workspace-rail, [data-page], .signal-main")).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page).toHaveURL(/\/sign-in\?return_to=/);
  await expect(page.locator(".workspace-rail, [data-page]")).toHaveCount(0);
});

test("a valid browser session opens the workspace and losing it closes access", async ({ context, page }) => {
  await context.addCookies([{ name: "ldt_session", value: validToken, url: "http://127.0.0.1:3108" }]);
  await page.goto("/");
  await expect(page.locator(".workspace-rail")).toBeVisible();
  await context.clearCookies();
  await page.locator('a[href="/twins"]').click();
  await expect(page).toHaveURL(/\/sign-in\?return_to=/);
  await expect(page.locator(".workspace-rail, [data-page]")).toHaveCount(0);
});

test("an unavailable browser session check hides the workspace and can be retried", async ({ context, page }) => {
  await context.addCookies([{ name: "ldt_session", value: validToken, url: "http://127.0.0.1:3108" }]);
  let fail = true;
  await page.route("**/api/v1/session", async route => {
    if (!fail) return route.continue();
    await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "unavailable", message: "Session check unavailable" } }) });
  });
  await page.goto("/");
  await expect(page.getByRole("alert").filter({ hasText: "Session check unavailable" })).toBeVisible();
  await expect(page.locator(".workspace-rail, [data-page]")).toHaveCount(0);
  fail = false;
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.locator(".workspace-rail")).toBeVisible();
});

test("retained compliance content is removed when a later navigation requires login", async ({ context, page }) => {
  await context.addCookies([{ name: "ldt_session", value: validToken, url: "http://127.0.0.1:3108" }]);
  await page.goto("/compliance");
  await expect(page.locator(".workspace-rail:visible")).toBeVisible();
  await page.locator('.workspace-rail:visible a[href="/"]').click();
  await expect(page.locator('[data-page="/"]')).toBeVisible();
  await context.clearCookies();
  await page.locator('.workspace-rail:visible a[href="/twins"]').click();
  await expect(page).toHaveURL(/\/sign-in\?return_to=/);
  await expect(page.locator(".workspace-rail, [data-page]")).toHaveCount(0);
});

test("fixture previews bypass auth only outside deployed environments", async () => {
  const previousMode = process.env.PRODUCT_API_MODE;
  const previousVercel = process.env.VERCEL;
  try {
    process.env.PRODUCT_API_MODE = "fixtures";
    delete process.env.VERCEL;
    expect((await proxy(new NextRequest("http://localhost/"))).headers.get("x-middleware-next")).toBe("1");
    process.env.VERCEL = "1";
    const deployed = await proxy(new NextRequest("http://localhost/"));
    expect(deployed.status).toBe(307);
    expect(new URL(deployed.headers.get("location")!).pathname).toBe("/sign-in");
  } finally {
    if (previousMode === undefined) delete process.env.PRODUCT_API_MODE;
    else process.env.PRODUCT_API_MODE = previousMode;
    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previousVercel;
  }
});
