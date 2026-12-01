import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// Cold database connections can take longer than five seconds even for a valid
// session. Keep this bounded without turning normal latency into a retry loop.
const sessionTimeoutMs = 15_000;
type SessionCheck = "valid" | "signed_out" | "unavailable";
const publicComplianceFiles = new Set([
  "/compliance/blue-marble.jpg",
  "/compliance/countries.json",
  "/compliance/world-atlas-license.txt",
]);

function next() {
  return NextResponse.next();
}

function redirectToSignIn(request: NextRequest) {
  const signInUrl = request.nextUrl.clone();
  signInUrl.pathname = "/sign-in";
  signInUrl.search = "";
  signInUrl.searchParams.set("return_to", `${request.nextUrl.pathname}${request.nextUrl.search}`);

  const response = NextResponse.redirect(signInUrl);
  response.headers.set("Cache-Control", "no-store");
  return response;
}

function sessionUnavailable(request: NextRequest) {
  const originalUrl = request.nextUrl.clone();
  originalUrl.searchParams.delete("_rsc");
  const retryUrl = request.nextUrl.clone();
  retryUrl.pathname = "/session-unavailable";
  retryUrl.search = "";
  retryUrl.searchParams.set("return_to", `${originalUrl.pathname}${originalUrl.search}`);
  const response = NextResponse.rewrite(retryUrl);
  response.headers.set("Cache-Control", "no-store");
  return response;
}

async function checkSession(request: NextRequest): Promise<SessionCheck> {
  const token = request.cookies.get("ldt_session")?.value;
  if (!token || !/^[a-zA-Z0-9_-]{43}$/.test(token)) return "signed_out";

  try {
    // On Vercel the API service binding is available to route handlers. The
    // request proxy reaches the same validation through the first-party route.
    const baseUrl = process.env.VERCEL
      ? process.env.WEB_BASE_URL ||
        `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL ?? ""}`
      : process.env.API_BASE_URL ?? "http://127.0.0.1:8000";
    const endpoint = new URL("/api/v1/session", baseUrl);
    if (process.env.VERCEL && endpoint.protocol !== "https:") return "unavailable";
    const response = await fetch(endpoint, {
      headers: { Accept: "application/json", Cookie: `ldt_session=${token}` },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(sessionTimeoutMs),
    });
    if (response.status === 401 || response.status === 403) return "signed_out";
    if (response.status !== 200) return "unavailable";

    const payload: unknown = await response.json().catch(() => null);
    if (!payload || typeof payload !== "object") return "unavailable";
    const session = payload as { user?: unknown; workspace?: unknown };
    return session.user && typeof session.user === "object" && !Array.isArray(session.user)
      && session.workspace && typeof session.workspace === "object" && !Array.isArray(session.workspace)
      ? "valid" : "unavailable";
  } catch {
    return "unavailable";
  }
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // These request classes are intentionally handled by their own route/static
  // handlers and must not be redirected by page authentication.
  if (
    pathname === "/api" || pathname.startsWith("/api/")
    || pathname === "/_next" || pathname.startsWith("/_next/")
    || pathname.startsWith("/artwork/") || pathname.startsWith("/images/")
    || publicComplianceFiles.has(pathname)
    || pathname === "/sign-in" || pathname === "/sign-in/recover"
    || pathname === "/session-unavailable"
  ) return next();

  // Fixture mode is an explicit local-only development bypass. Vercel must
  // still validate the session even if an unsafe fixture flag is present.
  if (process.env.PRODUCT_API_MODE === "fixtures" && !process.env.VERCEL) return next();

  const session = await checkSession(request);
  if (session === "signed_out") return redirectToSignIn(request);
  if (session === "unavailable") return sessionUnavailable(request);

  const response = next();
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export const config = {
  matcher: [
    "/((?!api(?:/|$)|_next(?:/|$)|artwork(?:/|$)|images(?:/|$)|compliance/(?:blue-marble\\.jpg|countries\\.json|world-atlas-license\\.txt)$).*)",
  ],
};
