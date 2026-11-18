import "server-only";

import type { components } from "./generated/api";

export type DealList = components["schemas"]["TwinListResponse"];
export type DealSummary = components["schemas"]["DealListItem"];
export type DealDetail = components["schemas"]["DealDetail"];

export const SEED_DEAL_ID = "10000000-0000-4000-8000-000000000001";

export class ApiUnavailableError extends Error {
  constructor() {
    super("The deal API is unavailable.");
    this.name = "ApiUnavailableError";
  }
}

function apiBaseUrl(): string {
  return (process.env.API_BASE_URL ?? "http://127.0.0.1:8000").replace(/\/$/, "");
}

function isLoopbackApi(url: string): boolean {
  try {
    const hostname = new URL(url).hostname;
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
  } catch {
    return false;
  }
}

function requestHeaders(): HeadersInit {
  const headers: Record<string, string> = { Accept: "application/json" };
  const fixtureAccessRequested = process.env.API_LOCAL_FIXTURE_ACCESS === "true";
  const runningOnVercel = Boolean(process.env.VERCEL);

  // This is a deliberately explicit local-only bypass. It is never used on
  // Vercel and the API still validates the fixed demo principal server-side.
  if (fixtureAccessRequested && !runningOnVercel && isLoopbackApi(apiBaseUrl())) {
    headers["X-Demo-User"] = "demo";
  }

  return headers;
}

async function requestJson<T>(path: string): Promise<T> {
  let response: Response;

  try {
    response = await fetch(`${apiBaseUrl()}${path}`, {
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
      headers: requestHeaders(),
    });
  } catch {
    throw new ApiUnavailableError();
  }

  if (!response.ok) {
    throw new ApiUnavailableError();
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new ApiUnavailableError();
  }
}

export function getDeals(): Promise<DealList> {
  return requestJson<DealList>("/api/v1/deals");
}

export function getDeal(id: string): Promise<DealDetail> {
  return requestJson<DealDetail>(`/api/v1/deals/${encodeURIComponent(id)}`);
}

export async function getFirstDeal(): Promise<DealDetail | null> {
  const list = await getDeals();
  const first = list.items.find((item: DealSummary) => item.id === SEED_DEAL_ID) ?? list.items[0];
  return first ? getDeal(first.id) : null;
}
