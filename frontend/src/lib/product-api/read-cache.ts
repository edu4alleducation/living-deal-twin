/** Browser-session memory only. Entries never persist to storage or cross identities. */
export type ReadEntry<T = unknown> = { data: T; updatedAt: number; invalidated: boolean; forceRefresh?: boolean; version: number };
type Listener = () => void;
export type ReadPolicy = { freshFor: number; retainFor: number };
export const defaultReadPolicy: ReadPolicy = { freshFor: 30_000, retainFor: 10 * 60_000 };

export class ReadCache {
  private entries = new Map<string, ReadEntry>();
  private pending = new Map<string, Promise<unknown>>();
  private listeners = new Map<string, Set<Listener>>();
  private scopeListeners = new Set<Listener>();
  private scope: string | null = null;
  private generation = 0;
  private version = 0;
  constructor(private now: () => number = Date.now, private capacity = 100) {}

  getScope = () => this.scope;
  subscribeScope = (listener: Listener) => {
    this.scopeListeners.add(listener);
    return () => { this.scopeListeners.delete(listener); };
  };
  setScope(scope: string | null) {
    if (scope === this.scope && scope !== null) return;
    // The first verified session adopts only reads from this initial cookie session.
    // Subsequent identity changes, logout, and 401 responses discard every older result.
    if (this.scope !== null || scope === null) this.clear();
    this.scope = scope;
    this.scopeListeners.forEach(listener => listener());
  }
  private notify(key: string) { this.listeners.get(key)?.forEach(listener => listener()); }
  subscribe(key: string, listener: Listener) {
    const listeners = this.listeners.get(key) ?? new Set<Listener>();
    listeners.add(listener);
    this.listeners.set(key, listeners);
    return () => { listeners.delete(listener); if (!listeners.size) this.listeners.delete(key); };
  }
  peek<T>(key: string, policy = defaultReadPolicy): T | undefined {
    if (!this.scope) return undefined;
    const entry = this.entries.get(key);
    return entry && this.now() - entry.updatedAt < policy.retainFor ? entry.data as T : undefined;
  }
  getVersion(key: string) { return this.entries.get(key)?.version ?? 0; }
  put<T>(key: string, data: T) {
    if (!this.scope) return;
    this.entries.delete(key);
    this.entries.set(key, { data, updatedAt: this.now(), invalidated: false, version: ++this.version });
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
      this.notify(oldest);
    }
    this.notify(key);
  }
  read<T>(key: string, loader: () => Promise<T>, policy = defaultReadPolicy): Promise<T> {
    const entry = this.entries.get(key);
    const cached = this.peek<T>(key, policy);
    if (cached !== undefined && entry && !entry.invalidated && this.now() - entry.updatedAt < policy.freshFor) return Promise.resolve(cached);
    const pending = this.pending.get(key) as Promise<T> | undefined;
    const request = pending ?? this.load(key, loader);
    if (cached !== undefined && !entry?.forceRefresh) {
      // Existing content remains available on transient refresh failures. Initial
      // loads still reject normally so the established error/retry UI can run.
      void request.catch(() => undefined);
      return Promise.resolve(cached);
    }
    return request;
  }
  private load<T>(key: string, loader: () => Promise<T>): Promise<T> {
    const generation = this.generation;
    const pending = loader().then(data => {
      if (generation === this.generation && this.pending.get(key) === pending) this.put(key, data);
      return data;
    }).finally(() => { if (this.pending.get(key) === pending) this.pending.delete(key); });
    this.pending.set(key, pending);
    return pending;
  }
  invalidate(onlyKey?: string, forceRefresh = false) {
    if (onlyKey) this.pending.delete(onlyKey);
    else { this.generation++; this.pending.clear(); }
    for (const [key, entry] of this.entries) {
      if (onlyKey && key !== onlyKey) continue;
      this.entries.set(key, { ...entry, invalidated: true, forceRefresh, version: ++this.version });
      this.notify(key);
    }
  }
  clear() {
    this.generation++;
    this.pending.clear();
    const keys = [...this.entries.keys()];
    this.entries.clear();
    keys.forEach(key => this.notify(key));
  }
}

export function readKey(name: string, args: readonly unknown[]) {
  return JSON.stringify([name, args], (_key, value) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)));
    }
    return value;
  });
}
export const readCache = new ReadCache();
export const getReadCacheScope = readCache.getScope;
export const subscribeReadCacheScope = readCache.subscribeScope;
