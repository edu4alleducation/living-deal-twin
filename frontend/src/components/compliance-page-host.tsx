"use client";

import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";

import { getReadCacheScope, subscribeReadCacheScope } from "@/lib/product-api/read-cache";

const ComplianceRetainedSurface = dynamic(
  () => import("@/app/compliance/retained-surface").then((module) => module.ComplianceRetainedSurface),
  { ssr: false },
);

let visited = false;
const visitedListeners = new Set<() => void>();
function subscribeVisited(listener: () => void) {
  visitedListeners.add(listener);
  return () => visitedListeners.delete(listener);
}
function getVisited() {
  return visited;
}
function markVisited() {
  if (visited) return;
  visited = true;
  visitedListeners.forEach((listener) => listener());
}

let visitedScope: string | null = null;
const visitedScopeListeners = new Set<() => void>();
function subscribeVisitedScope(listener: () => void) {
  visitedScopeListeners.add(listener);
  return () => visitedScopeListeners.delete(listener);
}
function getVisitedScope() {
  return visitedScope;
}
function setVisitedScope(scope: string | null) {
  if (scope === visitedScope) return;
  visitedScope = scope;
  visitedScopeListeners.forEach((listener) => listener());
}

/**
 * Keep the compliance surface in the root layout after its first visit. The
 * route's page can therefore unmount without disposing the WebGL controller.
 */
export function CompliancePageHost() {
  const pathname = usePathname();
  const visible = pathname === "/compliance" || pathname === "/preview/compliance";
  const hasVisited = useSyncExternalStore(subscribeVisited, getVisited, () => false);
  const complianceScope = useSyncExternalStore(subscribeVisitedScope, getVisitedScope, () => null);
  const [scope, setScope] = useState<string | null>(() => getReadCacheScope());

  useEffect(() => {
    if (visible) {
      markVisited();
      if (scope) setVisitedScope(scope);
    }
  }, [scope, visible]);

  useEffect(() => subscribeReadCacheScope(() => {
    const nextScope = getReadCacheScope();
    setScope(nextScope);
    if (nextScope !== getVisitedScope()) setVisitedScope(null);
  }), []);

  if (!hasVisited) return null;
  const retainSurface = visible || (scope !== null && complianceScope === scope);
  if (!retainSurface) return null;

  return (
    <div
      data-compliance-host
      data-visible={visible}
      aria-hidden={!visible}
      hidden={!visible}
      inert={!visible}
    >
      <ComplianceRetainedSurface
        key={scope ?? "pending"}
        scope={scope}
        visible={visible}
        mountWorkspace={scope !== null && complianceScope === scope}
      />
    </div>
  );
}
