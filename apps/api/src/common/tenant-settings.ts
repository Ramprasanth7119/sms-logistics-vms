import { type Transaction, tenants } from "@vms/db";
import { todayIn } from "@vms/domain";
import { eq } from "drizzle-orm";
import { requestContext } from "./context/request-context";

export interface TenantSettings {
  countryCode: string;
  timezone: string;
  currency: string;
  /** Today's date (YYYY-MM-DD) in the tenant's time zone. */
  today: string;
}

/** Country, time zone and currency of the caller's tenant (read inside the caller's transaction). */
export async function tenantSettings(tx: Transaction): Promise<TenantSettings> {
  const tenantId = requestContext.require().auth?.tenantId;
  if (!tenantId) throw new Error("tenantSettings() requires a tenant context");
  const t = (await tx.select({ countryCode: tenants.countryCode, timezone: tenants.timezone, currency: tenants.currency }).from(tenants).where(eq(tenants.id, tenantId)))[0];
  if (!t) throw new Error("Tenant not visible in this context");
  return { ...t, today: todayIn(t.timezone) };
}

/** YYYY-MM-DD shifted by a number of days. */
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export interface TrackingSettings {
  /** Speeds above this are flagged as overspeed. */
  overspeedKph: number;
  staleAfterMinutes: number;
  offlineAfterMinutes: number;
}

/** GPS thresholds of the caller's tenant (tenants.settings.tracking), with defaults. */
export async function trackingSettings(tx: Transaction): Promise<TrackingSettings> {
  const tenantId = requestContext.require().auth?.tenantId;
  if (!tenantId) throw new Error("trackingSettings() requires a tenant context");
  const t = (await tx.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, tenantId)))[0];
  const s = ((t?.settings as { tracking?: Partial<TrackingSettings> } | undefined)?.tracking ?? {}) as Partial<TrackingSettings>;
  return { overspeedKph: s.overspeedKph ?? 80, staleAfterMinutes: s.staleAfterMinutes ?? 10, offlineAfterMinutes: s.offlineAfterMinutes ?? 60 };
}
