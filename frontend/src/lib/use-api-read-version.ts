"use client";

import { useCallback, useSyncExternalStore } from "react";
import { type CachedReadName, apiReadKey } from "@/lib/product-api/client";
import { readCache } from "@/lib/product-api/read-cache";

const serverVersion = () => 0;
/** Subscribe only to the exact page/filter/resource currently on screen. */
export function useApiReadVersion(name: CachedReadName, args: readonly unknown[]): number {
  const key = apiReadKey(name, args);
  const subscribe = useCallback((listener: () => void) => readCache.subscribe(key, listener), [key]);
  const snapshot = useCallback(() => readCache.getVersion(key), [key]);
  return useSyncExternalStore(subscribe, snapshot, serverVersion);
}
