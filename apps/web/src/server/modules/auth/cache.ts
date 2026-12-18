import "server-only";
import { requestContext } from "@/server/core/context";
import { dbNameFor } from "@/server/core/mongo";

/**
 * Replacement for the short-lived Redis caches of the old API: an in-memory Map with a TTL, per
 * process. Keys are namespaced by database (live / demo), so the two data modes never mix.
 * Kept on globalThis so every bundle of the server shares one instance (invalidation works).
 */
export class TtlCache<T> {
  private readonly map: Map<string, { value: T; expiresAt: number }>;

  constructor(
    name: string,
    private readonly ttlMs: number,
    private readonly maxEntries = 20_000,
  ) {
    const g = globalThis as unknown as { _vmsAuthCaches?: Map<string, Map<string, { value: unknown; expiresAt: number }>> };
    g._vmsAuthCaches ??= new Map();
    if (!g._vmsAuthCaches.has(name)) g._vmsAuthCaches.set(name, new Map());
    this.map = g._vmsAuthCaches.get(name) as Map<string, { value: T; expiresAt: number }>;
  }

  private key(key: string): string {
    return `${dbNameFor(requestContext.get()?.dataMode ?? "live")}|${key}`;
  }

  get(key: string): T | undefined {
    const k = this.key(key);
    const hit = this.map.get(k);
    if (!hit) return undefined;
    if (hit.expiresAt <= Date.now()) {
      this.map.delete(k);
      return undefined;
    }
    return hit.value;
  }

  set(key: string, value: T): void {
    if (this.map.size >= this.maxEntries) this.prune();
    this.map.set(this.key(key), { value, expiresAt: Date.now() + this.ttlMs });
  }

  /** SET NX EX: stores and returns true only when no live entry exists. */
  setIfAbsent(key: string, value: T): boolean {
    if (this.get(key) !== undefined) return false;
    this.set(key, value);
    return true;
  }

  delete(...keys: string[]): void {
    for (const key of keys) this.map.delete(this.key(key));
  }

  private prune(): void {
    const now = Date.now();
    for (const [k, v] of this.map) if (v.expiresAt <= now) this.map.delete(k);
    // Still full: drop the oldest entries (Map iterates in insertion order).
    for (const k of this.map.keys()) {
      if (this.map.size < this.maxEntries) break;
      this.map.delete(k);
    }
  }
}

/** The caller's data scope as part of a cache key: callers with the same key see the same rows through col(). */
export function scopeKey(): string {
  const a = requestContext.get()?.auth;
  return a ? `${a.tenantId ?? "-"}|${a.scope}|${[...(a.vendorIds ?? [])].sort().join(",")}|${[...(a.customerIds ?? [])].sort().join(",")}` : "anonymous";
}
