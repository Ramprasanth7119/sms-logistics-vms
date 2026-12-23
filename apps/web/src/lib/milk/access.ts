import type { MeResponse } from "@vms/contracts";
import { sameName } from "@/lib/clients";

/** The customer record the Milk business is booked under (client-fixtures.ts: code MILK, name "Milk"). */
export const MILK_CUSTOMER_NAME = "Milk";

/** Is this customer name the Milk client (any case or spacing)? */
export const isMilkCustomer = (name: string): boolean => sameName(name) === sameName(MILK_CUSTOMER_NAME);

/**
 * Who may open the Milk section (owner, 2026-12-23): the Tenant Admin, and a Trip Desk login with
 * the Milk client ticked on it. Every other login (finance, operations, MRF, Apollo and Apollo DC
 * desks, fleet, vendor, driver, client logins) does not. The Milk pages show demo data built in the
 * browser, so this is the whole guard: no API serves it.
 */
export function canSeeMilk(me: Pick<MeResponse, "membership" | "tenant"> | null | undefined): boolean {
  const m = me?.membership;
  if (!m || !me.tenant) return false;
  if (m.scopeType === "tenant") return m.roleKey === "tenant_admin";
  return isMilkDesk(me);
}

/**
 * A Trip Desk with the Milk client ticked, alone or with others. It lands on the Command Center and
 * keeps the usual desk pages beside the Milk ones.
 */
export function isMilkDesk(me: Pick<MeResponse, "membership"> | null | undefined): boolean {
  const m = me?.membership;
  return !!m && m.scopeType === "desk" && m.customers.some((c) => isMilkCustomer(c.name));
}

export const MILK_HOME = "/milk";
/** Is this address inside the Milk section? */
export const isMilkPath = (pathname: string): boolean => pathname === MILK_HOME || pathname.startsWith(`${MILK_HOME}/`);

/**
 * The Milk money pages (Profitability and Reconciliation) show freight income, cost and billing:
 * the Tenant Admin only, never the Milk desk (a Trip Desk sees no amounts).
 */
export function canSeeMilkMoney(me: Pick<MeResponse, "membership" | "tenant"> | null | undefined): boolean {
  return canSeeMilk(me) && me?.membership?.scopeType === "tenant";
}

/**
 * The Milk pages for the Tenant Admin only: Milk analysis (the admin's one Milk menu entry), the two
 * money pages, the Roadmap (add-on costs) and the Role preview (which pages each login gets). A Milk
 * desk never opens them.
 */
export const MILK_ANALYSIS_PATH = `${MILK_HOME}/analysis`;
export const MILK_MONEY_PATHS = [MILK_ANALYSIS_PATH, `${MILK_HOME}/profitability`, `${MILK_HOME}/reconciliation`, `${MILK_HOME}/roadmap`, `${MILK_HOME}/roles`] as const;
export const isMilkMoneyPath = (pathname: string): boolean => MILK_MONEY_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
