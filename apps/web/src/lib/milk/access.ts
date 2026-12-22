import type { MeResponse } from "@vms/contracts";
import { sameName } from "@/lib/clients";

/** The customer record the Milk business is booked under (client-fixtures.ts: code MILK, name "Milk"). */
export const MILK_CUSTOMER_NAME = "Milk";

/** Is this customer name the Milk client (any case or spacing)? */
export const isMilkCustomer = (name: string): boolean => sameName(name) === sameName(MILK_CUSTOMER_NAME);

/**
 * Who may open the Milk section. Admin and Finance see everything, Milk included: they are the
 * tenant-wide logins that hold `finance.read` (Tenant Admin and Finance Manager). A Trip Desk login
 * sees it only when the Milk client is ticked on it, like a client it works for. Every other login
 * (MRF, Apollo and Apollo DC desks, operations, fleet, vendor, driver, client logins) does not.
 * The Milk pages show sample data in the browser only, so this is the whole guard: no API serves it.
 */
export function canSeeMilk(me: Pick<MeResponse, "membership" | "permissions" | "tenant"> | null | undefined): boolean {
  const m = me?.membership;
  if (!me || !m || !me.tenant) return false;
  if (m.scopeType === "tenant") return me.permissions.includes("finance.read");
  if (m.scopeType === "desk") return m.customers.some((c) => isMilkCustomer(c.name));
  return false;
}

/**
 * A Trip Desk whose ticked clients are all Milk. MRF, Apollo and Apollo DC share the trip pages;
 * Milk has its own pages instead (owner, 2026-12-22), so such a login gets the Milk section in
 * place of Trips and Sheet and lands on the Milk overview. A desk with Milk and another client
 * keeps both.
 */
export function isMilkOnlyDesk(me: Pick<MeResponse, "membership"> | null | undefined): boolean {
  const m = me?.membership;
  return !!m && m.scopeType === "desk" && m.customers.length > 0 && m.customers.every((c) => isMilkCustomer(c.name));
}

export const MILK_HOME = "/milk";
/** Is this address inside the Milk section? */
export const isMilkPath = (pathname: string): boolean => pathname === MILK_HOME || pathname.startsWith(`${MILK_HOME}/`);
