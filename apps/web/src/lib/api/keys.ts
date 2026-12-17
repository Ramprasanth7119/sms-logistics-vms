import type { SyncEntity } from "@vms/contracts";

/**
 * Shared query keys: data fetched from more than one place uses one key, so a change refreshes
 * every view of it and the cache holds it once. Keys start with the tenant (see useTenantKey).
 */
export const keys = {
  /** GET /board (the daily board; also the create-trip dialog's vehicle list). */
  board: (tenant: string, vendorId?: string | null) => [tenant, "board", vendorId ?? "all"] as const,
};

/**
 * The query key families (second key element) that show each synced record type. A sync that
 * changes only drivers refreshes driver lists and the board, not reports or dashboards (those
 * are slow queries kept 5 minutes; see SLOW_QUERY). `search` shows every type.
 */
export const KEYS_FOR_ENTITY: Record<SyncEntity, readonly string[]> = {
  vendor: ["vendors", "board", "search"],
  branch: ["branches"],
  customer: ["customers", "trips", "trip", "search"],
  supplier: ["suppliers", "search"],
  vehicle: ["vehicles", "vehicle", "board", "devices", "search"],
  driver: ["drivers", "driver", "board", "account", "advances", "search"],
  device: ["devices", "vehicle", "vehicles"],
  document: ["documents", "compliance", "vehicle", "vehicles", "drivers"],
  trip: ["trips", "trip", "board", "vehicle", "drivers", "search"],
  fuel: ["fuel", "vehicle", "trip"],
};

/** The key families to refresh after changes to these record types (each family once). */
export function familiesFor(entities: Iterable<SyncEntity>): string[] {
  const out = new Set<string>();
  for (const e of entities) for (const k of KEYS_FOR_ENTITY[e] ?? []) out.add(k);
  return [...out];
}
