import { invoiceNumber, invoiceTotals, lineTotals, todayIn, uuidv7 } from "@vms/domain";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../client";
import {
  bills,
  branches,
  customers,
  financeCategories,
  financeEntries,
  fuelTransactions,
  invoiceLines,
  invoices,
  paymentAllocations,
  payments,
  suppliers,
  tenantCounters,
  tenants,
  trips,
  tripStops,
  vehicles,
  vendors,
} from "../schema";

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (min: number, max: number) => Math.floor(next() * (max - min + 1)) + min, pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!, chance: (p: number) => next() < p };
}

/** Same list as the API's defaults (apps/api/src/modules/finance/postings.ts). */
const CATEGORIES = [
  ["income", "freight", "Freight / trip revenue", "12", false],
  ["income", "extra_km", "Extra km", "12", false],
  ["income", "waiting", "Waiting / detention", "12", false],
  ["income", "loading", "Loading / unloading", "18", false],
  ["income", "other_income", "Other income", "18", false],
  ["expense", "fuel", "Fuel", null, false],
  ["expense", "toll", "Toll / FASTag", null, false],
  ["expense", "driver", "Driver salary & allowance", null, false],
  ["expense", "maintenance", "Maintenance & service", "18", false],
  ["expense", "tyre", "Tyres", "28", false],
  ["expense", "repair", "Repairs", "18", false],
  ["expense", "insurance", "Insurance", "18", true],
  ["expense", "permit_tax", "Permits & road tax", null, true],
  ["expense", "parking", "Parking", "18", false],
  ["expense", "misc", "Miscellaneous", null, false],
] as const;

const BRANCH_GSTIN: Record<string, string> = { MUM: "27AAKCV1234M1Z2", CHN: "33AAKCV1234M1Z6", PNQ: "27AAKCV1234M2Z1", BLR: "29AAKCV1234M1Z8", COK: "32AAKCV1234M1Z0" };

const day = (d: Date, tz: string) => todayIn(tz, d);
const money = (n: number) => n.toFixed(2);

export interface FinanceSeedResult {
  created: boolean;
  entries: number;
  invoices: number;
  bills: number;
}

/** Finance history consistent with the seeded trips and fuel. Idempotent. */
export async function seedFinance(db: Database, tenantId: string, now = new Date()): Promise<FinanceSeedResult> {
  const existing = (await db.select({ n: sql<number>`count(*)::int` }).from(financeEntries).where(eq(financeEntries.tenantId, tenantId)))[0];
  if ((existing?.n ?? 0) > 0) return { created: false, entries: existing!.n, invoices: 0, bills: 0 };
  const r = rng([...tenantId].reduce((h, c) => (Math.imul(h, 41) + c.charCodeAt(0)) >>> 0, 6060));

  return db.transaction(async (tx) => {
    const [tenant] = await tx.select({ tz: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId));
    const tz = tenant?.tz ?? "Asia/Kolkata";
    for (const [code, gstin] of Object.entries(BRANCH_GSTIN)) {
      await tx.update(branches).set({ gstin }).where(and(eq(branches.tenantId, tenantId), eq(branches.code, code), isNull(branches.gstin)));
    }
    const cat: Record<string, string> = {};
    for (const [i, [kind, code, name, gst, allocate]] of CATEGORIES.entries()) {
      const id = uuidv7();
      await tx.insert(financeCategories).values({ id, tenantId, kind, code, name, gstRate: gst, allocate, system: true, sortOrder: i }).onConflictDoNothing();
      cat[code] = (await tx.select({ id: financeCategories.id }).from(financeCategories).where(and(eq(financeCategories.tenantId, tenantId), eq(financeCategories.code, code))))[0]!.id;
    }

    const entries: (typeof financeEntries.$inferInsert)[] = [];
    const posted = (e: Omit<typeof financeEntries.$inferInsert, "id" | "tenantId" | "status" | "total"> & { taxAmount?: string }) => {
      const tax = e.taxAmount ?? "0.00";
      entries.push({ id: uuidv7(), tenantId, status: "posted", ...e, taxAmount: tax, total: money(Number(e.amount) + Number(tax)), approvedAt: now, postedAt: now });
    };

    // Freight income from completed trips; toll and driver allowance per trip.
    const done = await tx.select().from(trips).where(and(eq(trips.tenantId, tenantId), eq(trips.status, "completed"))).orderBy(asc(trips.completedAt));
    for (const t of done) {
      const d = day(t.completedAt!, tz);
      if (t.incomeAmount && Number(t.incomeAmount) > 0) {
        posted({ vendorId: t.vendorId, vehicleId: t.vehicleId, tripId: t.id, driverId: t.driverId, customerId: t.customerId, categoryId: cat.freight!, kind: "income", entryDate: d, amount: t.incomeAmount, source: "trip", sourceId: t.id, reference: t.lrNumber ?? t.code, description: `Freight ${t.code}` });
      }
      const km = Number(t.actualDistanceKm ?? 0);
      if (km > 40) posted({ vendorId: t.vendorId, vehicleId: t.vehicleId, tripId: t.id, categoryId: cat.toll!, kind: "expense", entryDate: d, amount: money(Math.round(km * (2 + r.next() * 2.5))), description: `FASTag ${t.code}` });
      posted({ vendorId: t.vendorId, vehicleId: t.vehicleId, tripId: t.id, driverId: t.driverId, categoryId: cat.driver!, kind: "expense", entryDate: d, amount: money(r.int(3, 7) * 100), description: `Trip allowance ${t.code}` });
      if (r.chance(0.04)) {
        posted({ vendorId: t.vendorId, vehicleId: t.vehicleId, tripId: t.id, customerId: t.customerId, categoryId: cat.waiting!, kind: "income", entryDate: d, amount: money(r.int(8, 25) * 100), description: `Detention charges ${t.code}` });
      }
    }

    // Fuel expenses from approved fills.
    const fills = await tx.select().from(fuelTransactions).where(and(eq(fuelTransactions.tenantId, tenantId), eq(fuelTransactions.status, "approved")));
    for (const f of fills) {
      posted({ vendorId: f.vendorId, vehicleId: f.vehicleId, tripId: f.tripId, driverId: f.driverId, supplierId: f.supplierId, categoryId: cat.fuel!, kind: "expense", entryDate: day(f.filledAt, tz), amount: f.totalCost, source: "fuel", sourceId: f.id, reference: f.billNumber, description: `Fuel ${f.litres} L` });
    }

    // Vendor-level costs (allocated to vehicles in the vehicle P&L) and occasional repairs.
    const vendorRows = await tx.select({ id: vendors.id, code: vendors.code }).from(vendors).where(eq(vendors.tenantId, tenantId));
    const fleet = await tx.select({ id: vehicles.id, vendorId: vehicles.vendorId }).from(vehicles).where(eq(vehicles.tenantId, tenantId));
    const monthStart = `${day(now, tz).slice(0, 7)}-01`;
    for (const v of vendorRows) {
      const count = fleet.filter((x) => x.vendorId === v.id).length;
      if (!count) continue;
      posted({ vendorId: v.id, categoryId: cat.insurance!, kind: "expense", entryDate: monthStart, amount: money(count * 4200), taxAmount: money(count * 756), reference: `INS-${v.code}-${monthStart.slice(0, 7)}`, description: "Fleet insurance premium (monthly)" });
      posted({ vendorId: v.id, categoryId: cat.permit_tax!, kind: "expense", entryDate: monthStart, amount: money(count * 1500), reference: `PRM-${v.code}`, description: "National permit & road tax (monthly share)" });
    }

    // Supplier bills: services and tyres, mostly approved (posting their expense), some paid.
    const supplierRows = await tx.select().from(suppliers).where(eq(suppliers.tenantId, tenantId));
    const billRows: (typeof bills.$inferInsert)[] = [];
    const billPayments: { billId: string; supplierId: string; amount: string; date: string }[] = [];
    if (supplierRows.length) {
      for (let i = 0; i < Math.min(14, fleet.length); i++) {
        const v = r.pick(fleet);
        const s = r.pick(supplierRows);
        const tyre = (s.types as string[]).includes("tyre");
        const code = tyre ? "tyre" : r.chance(0.6) ? "maintenance" : "repair";
        const amount = tyre ? r.int(18, 60) * 1000 : r.int(4, 28) * 1000;
        const tax = Math.round(amount * (tyre ? 0.28 : 0.18));
        const billDate = day(new Date(now.getTime() - r.int(1, 40) * 86_400_000), tz);
        const id = uuidv7();
        const status = i < 3 ? "draft" : "approved";
        billRows.push({ id, tenantId, vendorId: v.vendorId, supplierId: s.id, vehicleId: v.id, categoryId: cat[code]!, billNumber: `${s.code}-${r.int(1000, 9999)}`, billDate, dueDate: day(new Date(Date.parse(billDate) + 30 * 86_400_000), tz), amount: money(amount), taxAmount: money(tax), total: money(amount + tax), status, description: tyre ? "Tyre replacement (2 nos)" : code === "maintenance" ? "Periodic service" : "Brake and clutch repair", approvedAt: status === "approved" ? now : null });
        if (status === "approved") {
          posted({ vendorId: v.vendorId, vehicleId: v.id, supplierId: s.id, categoryId: cat[code]!, kind: "expense", entryDate: billDate, amount: money(amount), taxAmount: money(tax), source: "bill", sourceId: id, reference: billRows.at(-1)!.billNumber, description: billRows.at(-1)!.description });
          if (r.chance(0.5)) billPayments.push({ billId: id, supplierId: s.id, amount: money(amount + tax), date: day(new Date(Date.parse(billDate) + r.int(5, 20) * 86_400_000), tz) });
        }
      }
    }

    // A few manual entries waiting for approval.
    const someTrips = done.slice(-5);
    for (const t of someTrips.slice(0, 3)) {
      entries.push({ id: uuidv7(), tenantId, vendorId: t.vendorId, vehicleId: t.vehicleId, tripId: t.id, categoryId: cat.parking!, kind: "expense", entryDate: day(t.completedAt!, tz), amount: "350.00", taxAmount: "0.00", total: "350.00", status: "submitted", submittedAt: now, description: "Overnight parking at depot", reference: `PK-${r.int(100, 999)}` });
    }

    // Invoices: completed trips per customer, billed every three days; older ones paid or partly paid, one overdue.
    const custRows = await tx.select().from(customers).where(eq(customers.tenantId, tenantId));
    const branchRows = await tx.select().from(branches).where(eq(branches.tenantId, tenantId));
    const stops = await tx.select({ tripId: tripStops.tripId, seq: tripStops.seq, name: tripStops.name }).from(tripStops).where(eq(tripStops.tenantId, tenantId));
    const fyCounters = new Map<string, number>();
    const invoiceRows: (typeof invoices.$inferInsert)[] = [];
    const lineRows: (typeof invoiceLines.$inferInsert)[] = [];
    const receipts: { invoiceId: string; customerId: string; amount: string; date: string }[] = [];
    const cutoff = now.getTime() - 3 * 86_400_000;
    for (const c of custRows) {
      const mine = done.filter((t) => t.customerId === c.id && t.incomeAmount && t.completedAt!.getTime() < cutoff);
      if (!mine.length) continue;
      const branch = branchRows.find((b) => b.gstin && b.gstin.slice(0, 2) === (c.gstin ?? "").slice(0, 2)) ?? branchRows.find((b) => b.gstin);
      const taxType = branch?.gstin && c.gstin && branch.gstin.slice(0, 2) === c.gstin.slice(0, 2) ? "intra" : "inter";
      const weeks = new Map<number, typeof mine>();
      for (const t of mine) {
        const w = Math.floor((now.getTime() - t.completedAt!.getTime()) / (3 * 86_400_000));
        weeks.set(w, [...(weeks.get(w) ?? []), t]);
      }
      for (const [w, group] of weeks) {
        const invoiceDate = day(new Date(now.getTime() - w * 3 * 86_400_000), tz);
        const lines = group.map((t) => {
          const s = stops.filter((x) => x.tripId === t.id).sort((a, b) => a.seq - b.seq);
          return { tripId: t.id, description: `Freight ${t.code} (LR ${t.lrNumber}): ${s[0]?.name} → ${s.at(-1)?.name}`, hsnSac: "9965", quantity: "1", unit: "trip", rate: t.incomeAmount!, discount: "0.00", gstRate: "12" };
        });
        const totals = invoiceTotals(lines, taxType);
        const fy = invoiceNumber(invoiceDate, 0).split("/")[1]!;
        const seq = (fyCounters.get(fy) ?? 0) + 1;
        fyCounters.set(fy, seq);
        const id = uuidv7();
        const dueDate = day(new Date(Date.parse(invoiceDate) + c.paymentTermsDays * 86_400_000), tz);
        const paidShare = w >= 3 ? (r.chance(0.75) ? 1 : 0.5) : 0;
        const paid = money(Math.round(Number(totals.total) * paidShare * 100) / 100);
        invoiceRows.push({
          id,
          tenantId,
          branchId: branch?.id ?? null,
          customerId: c.id,
          number: invoiceNumber(invoiceDate, seq),
          invoiceDate,
          dueDate: w >= 2 && paidShare === 0 && r.chance(0.5) ? day(new Date(now.getTime() - r.int(5, 45) * 86_400_000), tz) : dueDate,
          supplierGstin: branch?.gstin ?? null,
          customerGstin: c.gstin,
          placeOfSupply: c.gstin?.slice(0, 2) ?? null,
          taxType,
          ...totals,
          paid,
          status: paidShare === 1 ? "paid" : paidShare > 0 ? "partially_paid" : "issued",
          issuedAt: new Date(`${invoiceDate}T06:00:00Z`),
        });
        lines.forEach((l, i) => {
          const lt = lineTotals(l);
          lineRows.push({ id: uuidv7(), tenantId, invoiceId: id, seq: i, ...l, amount: lt.amount, taxAmount: lt.taxAmount });
        });
        if (paidShare > 0) receipts.push({ invoiceId: id, customerId: c.id, amount: paid, date: day(new Date(Date.parse(invoiceDate) + r.int(3, 12) * 86_400_000), tz) });
      }
    }

    const chunks = async <T>(rows: T[], insert: (b: T[]) => Promise<unknown>) => {
      for (let i = 0; i < rows.length; i += 400) await insert(rows.slice(i, i + 400));
    };
    await chunks(entries, (b) => tx.insert(financeEntries).values(b));
    await chunks(billRows, (b) => tx.insert(bills).values(b));
    await chunks(invoiceRows, (b) => tx.insert(invoices).values(b));
    await chunks(lineRows, (b) => tx.insert(invoiceLines).values(b));
    for (const p of receipts) {
      const id = uuidv7();
      await tx.insert(payments).values({ id, tenantId, direction: "received", customerId: p.customerId, paymentDate: p.date, amount: p.amount, mode: r.pick(["bank_transfer", "bank_transfer", "upi", "cheque"] as const), reference: `UTR${r.int(10000000, 99999999)}`, unallocated: "0.00" });
      await tx.insert(paymentAllocations).values({ id: uuidv7(), tenantId, paymentId: id, invoiceId: p.invoiceId, amount: p.amount });
    }
    for (const p of billPayments) {
      const id = uuidv7();
      await tx.insert(payments).values({ id, tenantId, direction: "paid", supplierId: p.supplierId, paymentDate: p.date, amount: p.amount, mode: "bank_transfer", reference: `NEFT${r.int(10000000, 99999999)}`, unallocated: "0.00" });
      await tx.insert(paymentAllocations).values({ id: uuidv7(), tenantId, paymentId: id, billId: p.billId, amount: p.amount });
      await tx.update(bills).set({ paid: p.amount, status: "paid" }).where(eq(bills.id, p.billId));
    }
    for (const [fy, n] of fyCounters) {
      await tx.insert(tenantCounters).values({ tenantId, key: `invoice:${fy}`, value: n }).onConflictDoUpdate({ target: [tenantCounters.tenantId, tenantCounters.key], set: { value: n } });
    }
    return { created: true, entries: entries.length, invoices: invoiceRows.length, bills: billRows.length };
  });
}
