import "server-only";
import { todayIn } from "@vms/domain";
import { requestContext } from "./context";
import { sys } from "./mongo";

// Port of apps/api/src/common/tenant-settings.ts.

export interface TenantSettings {
  countryCode: string;
  timezone: string;
  currency: string;
  /** Today's date (YYYY-MM-DD) in the tenant's time zone. */
  today: string;
}

function tenantIdOrThrow(fn: string): string {
  const tenantId = requestContext.require().auth?.tenantId;
  if (!tenantId) throw new Error(`${fn}() requires a tenant context`);
  return tenantId;
}

/** Country, time zone and currency of the caller's tenant. */
export async function tenantSettings(): Promise<TenantSettings> {
  const t = await sys("tenants").findOne({ _id: tenantIdOrThrow("tenantSettings") });
  if (!t) throw new Error("Tenant not visible in this context");
  return { countryCode: t.countryCode, timezone: t.timezone, currency: t.currency, today: todayIn(t.timezone) };
}

/** YYYY-MM-DD shifted by a number of days. */
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export interface TrackingSettings {
  overspeedKph: number;
  staleAfterMinutes: number;
  offlineAfterMinutes: number;
}

/** GPS thresholds of the caller's tenant (tenants.settings.tracking), with defaults. */
export async function trackingSettings(): Promise<TrackingSettings> {
  const t = await sys("tenants").findOne({ _id: tenantIdOrThrow("trackingSettings") });
  const s = ((t?.settings as { tracking?: Partial<TrackingSettings> } | undefined)?.tracking ?? {}) as Partial<TrackingSettings>;
  return { overspeedKph: s.overspeedKph ?? 80, staleAfterMinutes: s.staleAfterMinutes ?? 10, offlineAfterMinutes: s.offlineAfterMinutes ?? 60 };
}
