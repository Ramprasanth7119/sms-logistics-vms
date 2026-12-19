import "server-only";
import { todayIn, uuidv7, fixed, isZero } from "@vms/domain";
import type { Document } from "mongodb";
import { requestContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";
import { col, type Doc, type ScopedCollection, sys } from "@/server/core/mongo";

// Port of apps/api/src/modules/finance/postings.ts. Same exports, minus the tx argument
// (the transaction is ambient: call these inside the caller's tx()).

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

/**
 * The old functions ran in the caller's transaction: under RLS for API requests, as the worker
 * role (no RLS) for background consumers. Without an authenticated caller we are in the latter.
 */
function table(name: string): ScopedCollection<Doc> {
  const auth = requestContext.get()?.auth;
  // The automatic posting of a completed trip's freight is done by the system, also when a Trip Desk completes the trip.
  return auth && auth.scope !== "desk" ? col(name) : sys(name);
}

/** Make sure the tenant has the default categories (new tenants get them on first use). */
export async function ensureCategories(tenantId: string): Promise<void> {
  const existing = await table("finance_categories").find({ tenantId }, { projection: { code: 1 } }).toArray();
  const have = new Set(existing.map((c) => c.code as string));
  const missing = DEFAULT_CATEGORIES.filter((c) => !have.has(c.code));
  if (!missing.length) return;
  // ON CONFLICT DO NOTHING: only the missing codes are inserted; a concurrent insert of the same
  // code conflicts on finance_categories_code_uq and the transaction retries (then finds them).
  await table("finance_categories").insertMany(
    missing.map((c, i) => ({
      id: uuidv7(),
      tenantId,
      kind: c.kind,
      code: c.code,
      name: c.name,
      gstRate: c.gstRate ? fixed(c.gstRate) : null,
      allocate: c.allocate ?? false,
      system: true,
      sortOrder: i,
    })),
  );
}

export async function categoryId(tenantId: string, code: string): Promise<string> {
  await ensureCategories(tenantId);
  const c = await table("finance_categories").findOne({ tenantId, code }, { projection: { _id: 1 } });
  return c!._id;
}

/** Financial period lock: nothing may be posted on or before this date. */
export async function closedUntil(tenantId: string): Promise<string | null> {
  const t = await sys("tenants").findOne({ _id: tenantId }, { projection: { settings: 1 } });
  return ((t?.settings as { finance?: { closedUntil?: string | null } } | undefined)?.finance?.closedUntil ?? null) || null;
}

export async function assertOpenPeriod(tenantId: string, day: string): Promise<void> {
  const until = await closedUntil(tenantId);
  if (until && day <= until) throw Errors.conflict(`The books are closed up to ${until}. Use a date after it.`);
}

function actorId(): string | null {
  const auth = requestContext.get()?.auth;
  return auth && !auth.system ? auth.userId : null;
}

async function dayOf(tenantId: string, at: Date): Promise<string> {
  const t = await sys("tenants").findOne({ _id: tenantId }, { projection: { timezone: 1 } });
  return todayIn((t?.timezone as string | undefined) ?? "Asia/Kolkata", at);
}

export interface AutomaticPosting {
  tenantId: string;
  vendorId: string;
  kind: "income" | "expense";
  categoryCode: string;
  source: "trip" | "fuel" | "bill" | "maintenance" | "advance";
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
}

/**
 * Post an automatic entry once per source record (a completed trip's freight, an approved fuel
 * fill, an approved bill). Posted straight away: the source was already approved. If the date
 * falls in a closed period, it is posted on the first open day.
 */
export async function postAutomatic(e: AutomaticPosting): Promise<void> {
  if (isZero(e.total)) return;
  // ON CONFLICT DO NOTHING on fe_source_uq. A duplicate-key error would abort the MongoDB
  // transaction, so look first (the unique index ignores RLS, hence sys()); a concurrent
  // duplicate still conflicts on the index and the transaction retries.
  const existing = await sys("finance_entries").findOne(
    { tenantId: e.tenantId, source: e.source, sourceId: e.sourceId, reversesId: null },
    { projection: { _id: 1 } },
  );
  if (existing) return;
  let day = await dayOf(e.tenantId, e.at);
  const until = await closedUntil(e.tenantId);
  if (until && day <= until) day = new Date(Date.parse(`${until}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const now = new Date();
  const doc: Document = {
    id: uuidv7(),
    tenantId: e.tenantId,
    vendorId: e.vendorId,
    vehicleId: e.vehicleId ?? null,
    tripId: e.tripId ?? null,
    driverId: e.driverId ?? null,
    categoryId: await categoryId(e.tenantId, e.categoryCode),
    kind: e.kind,
    entryDate: day,
    amount: fixed(e.amount),
    taxAmount: fixed(e.taxAmount ?? "0.00"),
    total: fixed(e.total),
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
  };
  await table("finance_entries").insertOne(doc);
}
