import { financeCategories, financeEntries, type Transaction, tenants } from "@vms/db";
import { todayIn, uuidv7 } from "@vms/domain";
import { and, eq } from "drizzle-orm";
import { requestContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";

/** Default categories (specification 09); tenants can add their own and deactivate these. */
export const DEFAULT_CATEGORIES: { kind: "income" | "expense"; code: string; name: string; gstRate?: string; allocate?: boolean }[] = [
  { kind: "income", code: "freight", name: "Freight / trip revenue", gstRate: "12" },
  { kind: "income", code: "extra_km", name: "Extra km", gstRate: "12" },
  { kind: "income", code: "waiting", name: "Waiting / detention", gstRate: "12" },
  { kind: "income", code: "loading", name: "Loading / unloading", gstRate: "18" },
  { kind: "income", code: "other_income", name: "Other income", gstRate: "18" },
  { kind: "expense", code: "fuel", name: "Fuel" },
  { kind: "expense", code: "toll", name: "Toll / FASTag" },
  { kind: "expense", code: "driver", name: "Driver salary & allowance" },
  { kind: "expense", code: "maintenance", name: "Maintenance & service", gstRate: "18" },
  { kind: "expense", code: "tyre", name: "Tyres", gstRate: "28" },
  { kind: "expense", code: "repair", name: "Repairs", gstRate: "18" },
  { kind: "expense", code: "insurance", name: "Insurance", gstRate: "18", allocate: true },
  { kind: "expense", code: "permit_tax", name: "Permits & road tax", allocate: true },
  { kind: "expense", code: "parking", name: "Parking", gstRate: "18" },
  { kind: "expense", code: "misc", name: "Miscellaneous" },
];

/** Make sure the tenant has the default categories (new tenants get them on first use). */
export async function ensureCategories(tx: Transaction, tenantId: string): Promise<void> {
  const existing = await tx.select({ code: financeCategories.code }).from(financeCategories).where(eq(financeCategories.tenantId, tenantId));
  const have = new Set(existing.map((c) => c.code));
  const missing = DEFAULT_CATEGORIES.filter((c) => !have.has(c.code));
  if (!missing.length) return;
  await tx
    .insert(financeCategories)
    .values(missing.map((c, i) => ({ id: uuidv7(), tenantId, kind: c.kind, code: c.code, name: c.name, gstRate: c.gstRate ?? null, allocate: c.allocate ?? false, system: true, sortOrder: i })))
    .onConflictDoNothing();
}

export async function categoryId(tx: Transaction, tenantId: string, code: string): Promise<string> {
  await ensureCategories(tx, tenantId);
  const [c] = await tx.select({ id: financeCategories.id }).from(financeCategories).where(and(eq(financeCategories.tenantId, tenantId), eq(financeCategories.code, code)));
  return c!.id;
}

/** Financial period lock: nothing may be posted on or before this date. */
export async function closedUntil(tx: Transaction, tenantId: string): Promise<string | null> {
  const [t] = await tx.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, tenantId));
  return ((t?.settings as { finance?: { closedUntil?: string | null } } | undefined)?.finance?.closedUntil ?? null) || null;
}

export async function assertOpenPeriod(tx: Transaction, tenantId: string, day: string): Promise<void> {
  const until = await closedUntil(tx, tenantId);
  if (until && day <= until) throw Errors.conflict(`The books are closed up to ${until}. Use a date after it.`);
}

function actorId(): string | null {
  const auth = requestContext.get()?.auth;
  return auth && !auth.system ? auth.userId : null;
}

async function dayOf(tx: Transaction, tenantId: string, at: Date): Promise<string> {
  const [t] = await tx.select({ tz: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId));
  return todayIn(t?.tz ?? "Asia/Kolkata", at);
}

/**
 * Post an automatic entry once per source record (a completed trip's freight, an approved fuel
 * fill, an approved bill). Posted straight away: the source was already approved. If the date
 * falls in a closed period, it is posted on the first open day.
 */
export async function postAutomatic(
  tx: Transaction,
  e: {
    tenantId: string;
    vendorId: string;
    kind: "income" | "expense";
    categoryCode: string;
    source: "trip" | "fuel" | "bill" | "maintenance";
    sourceId: string;
    at: Date;
    amount: string;
    taxAmount?: string;
    total: string;
    vehicleId?: string | null;
    tripId?: string | null;
    driverId?: string | null;
    customerId?: string | null;
    supplierId?: string | null;
    reference?: string | null;
    description?: string | null;
  },
): Promise<void> {
  if (Number(e.total) === 0) return;
  let day = await dayOf(tx, e.tenantId, e.at);
  const until = await closedUntil(tx, e.tenantId);
  if (until && day <= until) day = new Date(Date.parse(`${until}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const now = new Date();
  await tx
    .insert(financeEntries)
    .values({
      id: uuidv7(),
      tenantId: e.tenantId,
      vendorId: e.vendorId,
      vehicleId: e.vehicleId ?? null,
      tripId: e.tripId ?? null,
      driverId: e.driverId ?? null,
      categoryId: await categoryId(tx, e.tenantId, e.categoryCode),
      kind: e.kind,
      entryDate: day,
      amount: e.amount,
      taxAmount: e.taxAmount ?? "0.00",
      total: e.total,
      reference: e.reference ?? null,
      description: e.description ?? null,
      customerId: e.customerId ?? null,
      supplierId: e.supplierId ?? null,
      status: "posted",
      source: e.source,
      sourceId: e.sourceId,
      approvedAt: now,
      postedAt: now,
      createdBy: actorId(),
      postedBy: actorId(),
    })
    .onConflictDoNothing();
}
