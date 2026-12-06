import { createServer, type Server } from "node:http";
import { expect, test } from "@playwright/test";
import { NextRequest } from "next/server";
import { proxy } from "../../src/proxy";

const validToken = "v".repeat(43);
const routerStateTree = encodeURIComponent(JSON.stringify(["", { children: ["__PAGE__", {}, null, null, 512] }, null, null, 528]));
const rscHash = "Kj5MPPJ2XCusE5Hx";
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
let sessionMethods: string[] = [];
let unavailableValidSession = false;
let validSessionDelayMs = 0;

test.beforeAll(async () => {
  backend = createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (request.url === "/api/v1/auth/feishu/start") {
      response.writeHead(404).end();
      return;
    }
    if (request.url === "/api/v1/session") {
      const cookie = request.headers.cookie ?? "";
      sessionReads.push(cookie);
      sessionMethods.push(request.method ?? "GET");
      if (cookie.includes("ldt_session=" + validToken) && validSessionDelayMs) {
        setTimeout(() => {
          response.writeHead(200, { "Content-Type": "application/json", "X-Session-Status": "valid" });
          response.end(JSON.stringify(session));
        }, validSessionDelayMs);
        return;
      }
      if (cookie.includes("ldt_session=" + "t".repeat(43))) return;
      if (cookie.includes("ldt_session=" + "x".repeat(43))) {
        request.socket.destroy();
        return;
      }
      if (cookie.includes("ldt_session=" + validToken) && unavailableValidSession) {
        response.writeHead(503, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: { code: "session_unavailable", message: "Session check unavailable" } }));
        return;
      }
      const malformed = cookie.includes("ldt_session=" + "m".repeat(43));
      const malformedNested = cookie.includes("ldt_session=" + "n".repeat(43));
      const status = cookie.includes("ldt_session=" + validToken) || malformed || malformedNested ? 200
        : cookie.includes("ldt_session=" + "u".repeat(43)) ? 503
        : cookie.includes("ldt_session=" + "r".repeat(43)) ? 302
        : cookie.includes("ldt_session=" + "b".repeat(43)) ? 403 : 401;
      response.writeHead(status, { "Content-Type": "application/json", ...(status === 200 && !malformed && !malformedNested ? { "X-Session-Status": "valid" } : {}), ...(status === 302 ? { Location: "/api/v1/auth/feishu/start" } : {}) });
      response.end(JSON.stringify(malformed ? {} : malformedNested ? { user: [], workspace: [] }
        : status === 200 ? session : { error: { code: "session_unavailable", message: "Sign in required" } }));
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

test.beforeEach(() => {
  sessionReads = [];
  sessionMethods = [];
  unavailableValidSession = false;
  validSessionDelayMs = 0;
});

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
    await expect(page.locator('input[name="return_to"]')).toHaveValue(target);
    await expect(page.getByRole("link", { name: "使用飞书继续" })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

for (const [name, token] of [
  ["forged or expired", "e"], ["revoked membership", "b"],
]) {
  test(`${name} sessions remain on the signed-out gate`, async ({ request }) => {
    const response = await request.get("/", {
      headers: { Cookie: `ldt_session=${token.repeat(43)}` }, maxRedirects: 0,
    });
    expect(response.status()).toBe(307);
    expect(new URL(response.headers().location, "http://127.0.0.1:3108").pathname).toBe("/sign-in");
    expect(new URL(response.headers().location, "http://127.0.0.1:3108").searchParams.get("return_to")).toBe("/");
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(await response.text()).not.toContain("workspace-rail");
    expect(sessionReads.length).toBeGreaterThan(0);
  });
}

test("malformed session cookies remain on the signed-out gate without a backend check", async ({ request }) => {
  const response = await request.get("/", {
    headers: { Cookie: "ldt_session=not-a-session-token" }, maxRedirects: 0,
  });
  expect(response.status()).toBe(307);
  const location = new URL(response.headers().location, "http://127.0.0.1:3108");
  expect(location.pathname).toBe("/sign-in");
  expect(location.searchParams.get("return_to")).toBe("/");
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(await response.text()).not.toContain("workspace-rail");
  expect(sessionReads).toEqual([]);
});

const unavailableSessionCases = [
  ["backend error", "u"], ["backend redirect", "r"], ["unreachable backend", "x"],
  ["malformed backend response", "m"], ["malformed nested backend response", "n"], ["backend timeout", "t"],
] as const;

for (const [name, token] of unavailableSessionCases) {
  test(`${name} session checks show the retry screen without private content`, async ({ request }) => {
    const returnTo = "/twins/10000000-0000-4000-8000-000000000001?view=evidence";
    const response = await request.get(returnTo, {
      headers: { Cookie: `ldt_session=${token.repeat(43)}` }, maxRedirects: 0,
    });
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toContain("no-store");
    const body = await response.text();
    expect(body).toContain("暂时无法确认登录状态");
    expect(body).toContain(`href="${returnTo}"`);
    expect(body).not.toContain("workspace-rail");
    expect(body).not.toContain("Private workspace");
    expect(sessionReads).toEqual([`ldt_session=${token.repeat(43)}`]);
  });
}

test("a valid-cookie RSC navigation skips an unavailable backend and returns only the client bootstrap", async ({ request }) => {
  unavailableValidSession = true;
  const response = await request.get(`/twins/10000000-0000-4000-8000-000000000001?view=evidence&_rsc=${rscHash}`, {
    headers: { RSC: "1", "Next-URL": "/", "Next-Router-State-Tree": routerStateTree, Cookie: `ldt_session=${validToken}` }, maxRedirects: 0,
  });
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toContain("no-store");
  const body = await response.text();
  expect(body).not.toContain("暂时无法确认登录状态");
  expect(body).not.toContain("workspace-rail");
  expect(body).not.toContain("Private workspace");
  expect(sessionReads).toEqual([]);
});

test("a valid-cookie RSC navigation does not wait for a delayed backend session check", async ({ request }) => {
  validSessionDelayMs = 15_000;
  const response = await request.get(`/twins?_rsc=${rscHash}`, {
    headers: { RSC: "1", "Next-URL": "/", "Next-Router-State-Tree": routerStateTree, Cookie: `ldt_session=${validToken}` }, maxRedirects: 0, timeout: 2_000,
  });
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(sessionReads).toEqual([]);
});

test("RSC navigation redirects without a valid-format cookie and never checks the backend", async ({ request }) => {
  for (const cookie of [undefined, "ldt_session=not-a-session-token"]) {
    const response = await request.get("/twins?_rsc=auth-test", {
      headers: { RSC: "1", ...(cookie ? { Cookie: cookie } : {}) }, maxRedirects: 0,
    });
    expect(response.status()).toBe(307);
    const location = new URL(response.headers().location, "http://127.0.0.1:3108");
    expect(location.pathname).toBe("/sign-in");
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(await response.text()).not.toContain("workspace-rail");
    expect(sessionReads).toEqual([]);
  }
});

test("authenticated requests are verified by the backend and cannot be publicly cached", async ({ request }) => {
  const response = await request.get("/", { headers: { Cookie: `ldt_session=${validToken}` } });
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(sessionReads).toEqual([`ldt_session=${validToken}`]);
  expect(sessionMethods).toEqual(["HEAD"]);
});

test("a slow valid session opens its page instead of repeating the retry gate", async ({ request }) => {
  validSessionDelayMs = 6_000;
  const response = await request.get("/twins", {
    headers: { Cookie: `ldt_session=${validToken}` }, maxRedirects: 0,
  });
  expect(response.status()).toBe(200);
  const body = await response.text();
  expect(body).not.toContain("暂时无法确认登录状态");
  expect(body).toContain("正在确认登录状态");
  expect(sessionReads).toEqual([`ldt_session=${validToken}`]);
});

test("RSC prefetch still redirects without a session cookie", async ({ request }) => {
  const response = await request.get("/twins?_rsc=auth-test", {
    headers: { RSC: "1", "Next-Router-Prefetch": "1" }, maxRedirects: 0,
  });
  expect(response.status()).toBe(307);
  expect(await response.text()).not.toContain("workspace-rail");
  expect(sessionReads).toEqual([]);
});

test("a real navbar click changes routes without waiting for another session HEAD", async ({ page, context }) => {
  await context.addCookies([{ name: "ldt_session", value: validToken, url: "http://127.0.0.1:3108" }]);
  await page.goto("/twins");
  await expect(page.getByRole("heading", { name: "商机分身", exact: true })).toBeVisible();
  sessionReads = [];
  sessionMethods = [];
  validSessionDelayMs = 6_000;
  await page.getByRole("link", { name: "业务伙伴", exact: true }).click();
  await expect(page).toHaveURL(/\/companies$/, { timeout: 2_000 });
  expect(sessionMethods).not.toContain("HEAD");
});

test("password login, recovery and public assets stay reachable", async ({ request }) => {
  for (const path of ["/sign-in", "/sign-in/recover", "/artwork/feishu-logo.svg", "/compliance/countries.json"]) {
    expect((await request.get(path, { maxRedirects: 0 })).status()).toBe(200);
  }
  const oauth = await request.get("/api/v1/auth/feishu/start", { maxRedirects: 0 });
  expect(oauth.status()).toBe(404);
  expect((await request.get("/api/v1/session")).status()).toBe(401);
});

test("password login keeps the button busy after a successful response", async ({ page }) => {
  await page.route("**/api/v1/auth/password", async route => {
    expect(route.request().method()).toBe("POST");
    // Same-document navigation leaves the form mounted so the success handler's
    // final state is observable. A real redirect replaces the whole document.
    await route.fulfill({ json: { return_to: "/sign-in#login-succeeded" } });
  });

  await page.goto("/sign-in");
  await page.getByLabel("工作邮箱").fill("buyer@example.org");
  await page.getByLabel("密码").fill("member-pass");
  await page.getByRole("button", { name: "登录知球", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in#login-succeeded$/);
  await expect(page.getByRole("button", { name: "登录中…", exact: true })).toBeDisabled();
  await page.reload();
  await expect(page.getByRole("button", { name: "登录知球", exact: true })).toBeEnabled();
});

for (const [name, mode, message] of [
  ["an HTTP error", "http", "邮箱或密码有误。"],
  ["a transport error", "transport", "登录暂时不可用，请稍后再试。"],
] as const) {
  test(`password login restores the form after ${name}`, async ({ page }) => {
    await page.route("**/api/v1/auth/password", async route => {
      if (mode === "http") {
        await route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ error: { message } }),
        });
        return;
      }
      await route.abort();
    });
    await page.goto("/sign-in?return_to=%2Ftwins");
    const email = page.getByLabel("工作邮箱");
    const password = page.getByLabel("密码");
    await email.fill("buyer@example.org");
    await password.fill("member-pass");
    const submit = page.getByRole("button", { name: "登录知球", exact: true });

    await submit.click();

    await expect(submit).toBeEnabled();
    await expect(submit).toHaveText("登录知球");
    await expect(page.getByRole("alert").filter({ hasText: message })).toHaveText(message);
    await expect(email).toHaveValue("buyer@example.org");
    await expect(password).toHaveValue("member-pass");
    await expect(page).toHaveURL(/\/sign-in\?/);
  });
}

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

test("an unavailable session check rewrites to a safe retry screen and recovers at the original deep link", async ({ context, page }) => {
  const target = "/twins/10000000-0000-4000-8000-000000000001?view=evidence";
  await context.addCookies([{ name: "ldt_session", value: validToken, url: "http://127.0.0.1:3108" }]);
  await page.route("**/twins**", async route => {
    if (route.request().headers()["next-router-prefetch"] === "1") {
      await route.abort();
      return;
    }
    await route.continue();
  });
  unavailableValidSession = true;
  try {
    const response = await page.goto(target);
    expect(response?.status()).toBe(200);
    await expect(page).toHaveURL(`http://127.0.0.1:3108${target}`);
    await expect(page.getByRole("heading", { name: "暂时无法确认登录状态" })).toBeVisible();
    await expect(page.getByRole("link", { name: "重试", exact: true })).toHaveAttribute("href", target);
    await expect(page.locator(".workspace-rail, [data-page], .signal-main")).toHaveCount(0);
    expect(await page.locator("body").textContent()).not.toContain("Private workspace");
    expect((await context.cookies("http://127.0.0.1:3108")).find(cookie => cookie.name === "ldt_session")?.value).toBe(validToken);

    unavailableValidSession = false;
    await page.getByRole("link", { name: "重试", exact: true }).click();
    await expect(page).toHaveURL(`http://127.0.0.1:3108${target}`);
    await expect(page.locator(".workspace-rail")).toBeVisible();
    await expect(page.locator('[data-page="/twins"]')).toBeVisible();
    expect((await context.cookies("http://127.0.0.1:3108")).find(cookie => cookie.name === "ldt_session")?.value).toBe(validToken);

    unavailableValidSession = true;
    await page.getByRole("link", { name: "商机分身", exact: true }).click();
    await expect(page).toHaveURL("http://127.0.0.1:3108/twins");
    await expect(page.getByRole("heading", { name: "暂时无法确认登录状态" })).toBeVisible();
    await expect(page.locator(".workspace-rail, [data-page], .signal-main")).toHaveCount(0);
    expect(await page.locator("body").textContent()).not.toContain("Private workspace");
    expect((await context.cookies("http://127.0.0.1:3108")).find(cookie => cookie.name === "ldt_session")?.value).toBe(validToken);

    unavailableValidSession = false;
    await page.getByRole("link", { name: "重试", exact: true }).click();
    await expect(page).toHaveURL("http://127.0.0.1:3108/twins");
    await expect(page.locator(".workspace-rail")).toBeVisible();
  } finally {
    unavailableValidSession = false;
  }
});

for (const [name, returnTo] of [
  ["an external URL", "https://evil.example/private"],
  ["a protocol-relative URL", "//evil.example/private"],
  ["the retry page itself", "/session-unavailable?return_to=%2F"],
] as const) {
  test(`the retry screen sanitizes ${name}`, async ({ request }) => {
    const response = await request.get(`/session-unavailable?return_to=${encodeURIComponent(returnTo)}`, { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    const body = await response.text();
    expect(body).toContain('href="/"');
    expect(body).not.toMatch(/href="(?:https?:)?\/\/evil\.example/);
    expect(body).not.toContain('href="/session-unavailable');
    expect(body).not.toContain("workspace-rail");
  });
}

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
