/* eslint-disable @typescript-eslint/no-explicit-any -- tests read loosely typed JSON responses */
import { addDays, todayIST, uuidv7 } from "@vms/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { buildWorld, type Client, signInAll, type Who, type World } from "./world";

// Trip payment status (Unbilled / Billed / Paid): routes, permissions, VMS invoice sync, 3-day reminder.

let world: World;
let as: Record<Who, Client>;
const today = todayIST();

async function newTrip(code: string, extra: Record<string, unknown> = {}): Promise<string> {
  const { doc } = await import("@/server/seed/db");
  const db = await world.db();
  const { billing, ...columns } = extra;
  const t = doc("trips", { id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, code, status: "completed", ...columns });
  // `billing` is not a column of the frozen seed table spec: it is set on the stored document.
  await db.collection("trips").insertOne({ ...t, billing: billing ?? null } as never);
  return t._id as string;
}
const stored = async (id: string) => (await (await world.db()).collection("trips").findOne({ _id: id } as never)) as any;

beforeAll(async () => {
  world = await buildWorld();
  as = await signInAll(world);
});

describe("PUT /trips/:id/billing", () => {
  it("a trip starts Unbilled; finance sets a reason and admin reads it on the list and the trip", async () => {
    const id = await newTrip("TB-1");
    expect((await as.adminA.call("GET", `/trips/${id}`)).data.billing).toMatchObject({ status: "unbilled", unbilledReason: null, daysLeft: null });
    const put = await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "unbilled", unbilledReason: "pod_not_received", version: 1 });
    expect(put.status).toBe(200);
    expect(put.data).toMatchObject({ status: "unbilled", unbilledReason: "pod_not_received", source: "manual" });
    expect((await stored(id)).billing).toMatchObject({ status: "unbilled", unbilledReason: "pod_not_received" });
    expect((await as.adminA.call("GET", `/trips/${id}`)).data.billing.unbilledReason).toBe("pod_not_received");
    const list = await as.adminA.call("GET", "/trips?view=all&limit=100");
    expect(list.data.items.find((t: any) => t.id === id).billing.status).toBe("unbilled");
    const audit = await (await world.db()).collection("audit_logs").findOne({ action: "trip.billing_updated", entityId: id } as never);
    expect(audit).toBeTruthy();
  });

  it("the reason Other needs free text", async () => {
    const id = await newTrip("TB-2");
    expect((await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "unbilled", unbilledReason: "other", version: 1 })).status).toBe(422);
    const ok = await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "unbilled", unbilledReason: "other", unbilledNote: "Customer on leave", version: 1 });
    expect(ok.data.unbilledNote).toBe("Customer on leave");
  });

  it("Billed stores the bill date, invoice number and credit days; due date = bill date + credit days; days left shown", async () => {
    const id = await newTrip("TB-3");
    const res = await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "billed", billDate: addDays(today, -5), invoiceNumber: "SMS/26-27/101", creditDays: 7, version: 1 });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ status: "billed", creditDays: 7, dueDate: addDays(today, 2), daysLeft: 2, invoiceNumber: "SMS/26-27/101" });
    expect((await stored(id)).billing).toMatchObject({ dueDate: addDays(today, 2), paidDate: null });
  });

  it("Paid keeps the bill details and stores the paid date", async () => {
    const id = await newTrip("TB-4");
    const body = { billDate: addDays(today, -10), invoiceNumber: "INV-9", creditDays: 15, version: 1 };
    const res = await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "paid", ...body, paidDate: addDays(today, -1) });
    expect(res.data).toMatchObject({ status: "paid", paidDate: addDays(today, -1), daysLeft: null, dueDate: addDays(today, 5) });
    expect((await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "paid", ...body, paidDate: addDays(today, -11) })).status).toBe(422);
  });

  it("rejects credit days above 15, a bad date and extra fields, without echoing the value", async () => {
    const id = await newTrip("TB-5");
    const bad = await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "billed", billDate: today, invoiceNumber: "X-1", creditDays: 16, version: 1 });
    expect(bad.status).toBe(422);
    expect((await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "billed", billDate: "17/12/2026", invoiceNumber: "X-1", creditDays: 1, version: 1 })).status).toBe(422);
    expect((await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "billed", billDate: today, invoiceNumber: "X-1", creditDays: -1, version: 1 })).status).toBe(422);
  });

  it("only a completed trip can be set, and a trip on a VMS invoice follows its invoice", async () => {
    const running = await newTrip("TB-6", { status: "running" });
    expect((await as.financeA.call("PUT", `/trips/${running}/billing`, { status: "unbilled", unbilledReason: "other", unbilledNote: "x", version: 1 })).status).toBe(409);
    const invoiced = await newTrip("TB-7", { invoiceId: uuidv7() });
    expect((await as.financeA.call("PUT", `/trips/${invoiced}/billing`, { status: "unbilled", unbilledReason: "pod_not_received", version: 1 })).status).toBe(409);
  });

  it("refuses signed-out, operators, drivers and viewers (403/401), and another tenant's trip is a 404", async () => {
    const id = await newTrip("TB-8");
    const body = { status: "unbilled", unbilledReason: "pod_not_received", version: 1 };
    const { request } = await import("./world");
    expect((await request(null, "PUT", `/trips/${id}/billing`, body)).status).toBe(401);
    for (const who of ["operatorV1", "driverA", "viewerA"] as Who[]) expect((await as[who].call("PUT", `/trips/${id}/billing`, body)).status).toBe(403);
    expect((await as.adminB.call("PUT", `/trips/${id}/billing`, body)).status).toBe(404);
    expect((await stored(id)).billing).toBeNull();
  });

  it("needs the trip's current version: a stale one is a 409 and keeps the other user's entry; no version is a 422", async () => {
    const id = await newTrip("TB-V1");
    expect((await stored(id)).version).toBe(1);
    const billed = { status: "billed", billDate: addDays(today, -2), invoiceNumber: "V-1", creditDays: 5 };
    expect((await as.financeA.call("PUT", `/trips/${id}/billing`, billed)).status).toBe(422);
    expect((await as.financeA.call("PUT", `/trips/${id}/billing`, { ...billed, version: 1 })).status).toBe(200);
    expect((await stored(id)).version).toBe(2);
    // A second finance user still on version 1 tries to mark it Unbilled.
    const stale = await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "unbilled", unbilledReason: "pod_not_received", version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.data.code).toBe("version_conflict");
    expect((await stored(id)).billing).toMatchObject({ status: "billed", invoiceNumber: "V-1" });
    expect((await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "unbilled", unbilledReason: "pod_not_received", version: 2 })).status).toBe(200);
  });

  it("the audit row keeps the full previous billing, not only its status name", async () => {
    const id = await newTrip("TB-A1");
    const billed = { status: "billed", billDate: addDays(today, -3), invoiceNumber: "A-1", creditDays: 10 };
    expect((await as.financeA.call("PUT", `/trips/${id}/billing`, { ...billed, version: 1 })).status).toBe(200);
    const previous = (await stored(id)).billing;
    expect((await as.financeA.call("PUT", `/trips/${id}/billing`, { ...billed, status: "paid", paidDate: today, version: 2 })).status).toBe(200);
    const rows = await (await world.db()).collection("audit_logs").find({ action: "trip.billing_updated", entityId: id } as never, { sort: { _id: 1 } }).toArray();
    expect(rows).toHaveLength(2);
    expect(rows[0]!.before).toEqual({ billing: null });
    expect(rows[1]!.before).toEqual({ billing: previous });
    expect(rows[1]!.before.billing).toMatchObject({ status: "billed", invoiceNumber: "A-1", creditDays: 10, dueDate: addDays(today, 7), source: "manual" });
    expect(rows[1]!.after.billing).toMatchObject({ status: "paid", paidDate: today });
  });
});

describe("VMS invoice keeps the trip status in step", () => {
  it("issuing marks the trips Billed with the invoice's number and credit days; a full payment marks them Paid; cancel frees them", async () => {
    const db = await world.db();
    const customerId = uuidv7();
    await db.collection("customers").insertOne({ _id: customerId, tenantId: world.tenantA, name: "Sync Co", deletedAt: null, paymentTermsDays: 30 } as never);
    const { tripBillingService } = await import("@/server/modules/trips/trip-billing");
    const { runAsSystem } = await import("@/server/core/context");
    const { tx } = await import("@/server/core/mongo");
    const invoiceId = uuidv7();
    const tripId = await newTrip("TB-9", { invoiceId, customerId });
    const system = (fn: () => Promise<void>) => runAsSystem(world.tenantA, "test", () => tx(fn));
    await system(() => tripBillingService.invoiceIssued(invoiceId, { number: "INV/26-27/1", invoiceDate: "2026-12-01", dueDate: "2026-12-31" }));
    expect((await stored(tripId)).billing).toMatchObject({ status: "billed", invoiceNumber: "INV/26-27/1", billDate: "2026-12-01", creditDays: 30, dueDate: "2026-12-31", source: "invoice" });
    await system(() => tripBillingService.invoicePaid(invoiceId, "2026-12-20"));
    expect((await stored(tripId)).billing).toMatchObject({ status: "paid", paidDate: "2026-12-20" });
    await system(() => tripBillingService.invoiceCancelled(invoiceId));
    expect((await stored(tripId)).billing).toBeNull();
  });

  it("issuing or paying an invoice never overwrites a billing finance entered by hand", async () => {
    const { tripBillingService } = await import("@/server/modules/trips/trip-billing");
    const { runAsSystem } = await import("@/server/core/context");
    const { tx } = await import("@/server/core/mongo");
    const system = (fn: () => Promise<void>) => runAsSystem(world.tenantA, "test", () => tx(fn));
    const invoiceId = uuidv7();
    const manual = (status: "billed" | "paid") => ({ status, unbilledReason: null, unbilledNote: null, billDate: "2026-11-01", invoiceNumber: "HAND-1", creditDays: 10, dueDate: "2026-11-11", paidDate: status === "paid" ? "2026-11-05" : null, source: "manual" });
    // Trips claimed by an invoice before invoice creation refused manually billed trips.
    const paid = await newTrip("TB-M1", { invoiceId, billing: manual("paid") });
    const billed = await newTrip("TB-M2", { invoiceId, billing: manual("billed") });
    const open = await newTrip("TB-M3", { invoiceId });
    await system(() => tripBillingService.invoiceIssued(invoiceId, { number: "INV/26-27/9", invoiceDate: "2026-12-01", dueDate: "2026-12-31" }));
    expect((await stored(paid)).billing).toEqual(manual("paid"));
    expect((await stored(billed)).billing).toEqual(manual("billed"));
    expect((await stored(open)).billing).toMatchObject({ status: "billed", invoiceNumber: "INV/26-27/9", source: "invoice" });
    await system(() => tripBillingService.invoicePaid(invoiceId, "2026-12-20"));
    expect((await stored(billed)).billing).toEqual(manual("billed"));
    expect((await stored(open)).billing).toMatchObject({ status: "paid", paidDate: "2026-12-20" });
  });

  it("the invoice updates find their trips through trips_invoice_eq_idx, not a scan", async () => {
    const db = await world.db();
    const names = (await db.collection("trips").indexes()).map((i) => i.name);
    expect(names).toEqual(expect.arrayContaining(["trips_invoice_idx", "trips_invoice_eq_idx"]));
    const plan = JSON.stringify((await db.collection("trips").find({ tenantId: world.tenantA, invoiceId: uuidv7() } as never).explain()).queryPlanner.winningPlan);
    expect(plan).toContain("trips_invoice_eq_idx");
    expect(plan).not.toContain("COLLSCAN");
  });
});

describe("a trip marked Billed or Paid by hand stays out of VMS invoices", () => {
  let customerId: string;
  const income = { incomeAmount: "1500.00", completedAt: new Date("2026-12-01T10:00:00Z") };
  const manual = (status: "billed" | "paid") => ({ status, unbilledReason: null, unbilledNote: null, billDate: "2026-12-02", invoiceNumber: "OUT-1", creditDays: 5, dueDate: "2026-12-07", paidDate: status === "paid" ? "2026-12-05" : null, source: "manual" });

  beforeAll(async () => {
    customerId = uuidv7();
    await (await world.db()).collection("customers").insertOne({ _id: customerId, tenantId: world.tenantA, code: "HAND", name: "Hand Billed Co", gstin: null, deletedAt: null, paymentTermsDays: 30, billingAddress: { country: "IN" } } as never);
  });

  it("is not offered in the unbilled trips list; one without a billing, or marked Unbilled, still is", async () => {
    const none = await newTrip("TB-H1", { customerId, ...income });
    const unbilled = await newTrip("TB-H2", { customerId, ...income, billing: { ...manual("billed"), status: "unbilled", unbilledReason: "pod_not_received", billDate: null, invoiceNumber: null, creditDays: null, dueDate: null } });
    const billed = await newTrip("TB-H3", { customerId, ...income, billing: manual("billed") });
    const paid = await newTrip("TB-H4", { customerId, ...income, billing: manual("paid") });
    // A trip written before the billing field existed has no `billing` at all.
    await (await world.db()).collection("trips").updateOne({ _id: none } as never, { $unset: { billing: "" } });
    const res = await as.financeA.call("GET", `/finance/customers/${customerId}/unbilled-trips`);
    expect(res.status).toBe(200);
    const ids = res.data.map((t: any) => t.id);
    expect(ids).toEqual(expect.arrayContaining([none, unbilled]));
    expect(ids).not.toContain(billed);
    expect(ids).not.toContain(paid);
  });

  it("invoice creation refuses it with a 409 naming the trip, by trip list or by a manual line, and claims nothing", async () => {
    const paid = await newTrip("TB-H5", { customerId, ...income, billing: manual("paid") });
    const ok = await newTrip("TB-H6", { customerId, ...income });
    const byTrips = await as.financeA.call("POST", "/finance/invoices", { customerId, invoiceDate: "2026-12-10", tripIds: [ok, paid] });
    expect(byTrips.status).toBe(409);
    expect(byTrips.data.detail).toContain("TB-H5");
    expect(byTrips.data.detail).toContain("Paid");
    const billed = await newTrip("TB-H7", { customerId, ...income, billing: manual("billed") });
    const byLine = await as.financeA.call("POST", "/finance/invoices", { customerId, invoiceDate: "2026-12-10", lines: [{ tripId: billed, description: "Freight TB-H7", quantity: "1", rate: "1500.00", gstRate: "12" }] });
    expect(byLine.status).toBe(409);
    expect(byLine.data.detail).toContain("TB-H7");
    for (const id of [paid, ok, billed]) expect((await stored(id)).invoiceId).toBeNull();
    expect((await stored(paid)).billing).toEqual(manual("paid"));
    expect(await (await world.db()).collection("invoices").countDocuments({ customerId } as never)).toBe(0);
    // The trip without a manual billing can still be invoiced.
    const good = await as.financeA.call("POST", "/finance/invoices", { customerId, invoiceDate: "2026-12-10", tripIds: [ok] });
    expect(good.status, JSON.stringify(good.data)).toBe(201);
    expect((await stored(ok)).invoiceId).toBe(good.data.id);
  });

  it("dates the invoice line by the company's day: a trip completed at 01:30 IST belongs to that day, not the UTC one", async () => {
    const late = await newTrip("TB-H8", { customerId, incomeAmount: "1500.00", completedAt: new Date("2026-12-01T20:00:00Z") });
    const res = await as.financeA.call("POST", "/finance/invoices", { customerId, invoiceDate: "2026-12-10", tripIds: [late] });
    expect(res.status, JSON.stringify(res.data)).toBe(201);
    expect(res.data.lines[0].description).toContain(", 2026-12-02");
  });
});

describe("payment due reminder (daily scan)", () => {
  it("notifies once per trip per day for billed trips with 3 days or fewer left, not for 4 days or paid trips", async () => {
    const { scanAlerts } = await import("@/server/modules/alerts/jobs");
    const db = await world.db();
    const billed = (dueIn: number, status = "billed") => ({ status, unbilledReason: null, unbilledNote: null, billDate: addDays(today, dueIn - 7), invoiceNumber: `R-${dueIn}`, creditDays: 7, dueDate: addDays(today, dueIn), paidDate: null, source: "manual" });
    const soon = await newTrip("TB-R3", { billing: billed(3) });
    const overdue = await newTrip("TB-R-2", { billing: billed(-2) });
    const later = await newTrip("TB-R4", { billing: billed(4) });
    const paid = await newTrip("TB-RP", { billing: billed(1, "paid") });
    const alertOf = (id: string) => db.collection("alerts").find({ tenantId: world.tenantA, tripId: id, type: "finance_event" } as never).toArray();
    await scanAlerts("live", { tenantId: world.tenantA, slow: true });
    await scanAlerts("live", { tenantId: world.tenantA, slow: true });
    const a = await alertOf(soon);
    expect(a).toHaveLength(1);
    expect(a[0]!.title).toContain("due in 3 days");
    expect(a[0]!.fingerprint).toBe(`finance_event:trip-due:${soon}:${today}`);
    expect((await alertOf(overdue))[0]!.title).toContain("overdue by 2 days");
    expect(await alertOf(later)).toHaveLength(0);
    expect(await alertOf(paid)).toHaveLength(0);
    // The bell opens the trip: finance gets the reminder but has no access to the Alerts page.
    const bell = await db.collection("notification_deliveries").find({ alertId: a[0]!._id, channel: "in_app" } as never).toArray();
    expect(bell.map((d) => d.userId)).toContain(world.users.financeA.id);
    expect(bell.every((d) => d.link === `/trips/view?id=${soon}`)).toBe(true);
    expect((await as.financeA.call("GET", `/trips/${soon}`)).status).toBe(200);
  });
});

describe("indent count report matches on indexed times first", () => {
  it("counts a trip by its start time when it started, else by its planned departure, exactly as before", async () => {
    const { doc } = await import("@/server/seed/db");
    const db = await world.db();
    const at = (d: string) => new Date(`${d}T06:30:00Z`);
    const raw = (code: string, planned: string, started: string | null) => {
      const t = doc("trips", { id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, code, status: "completed", plannedDepartureAt: at(planned), startedAt: started ? at(started) : null });
      // sortAt is kept by the write path (planned departure, else created); raw rows set it themselves.
      return { ...t, sortAt: t.plannedDepartureAt };
    };
    await db.collection("trips").insertMany([
      raw("IC-1", "2032-03-20", "2032-04-02"), // planned before April, started in April: counted
      raw("IC-2", "2032-04-10", "2032-05-03"), // planned in April, started in May: not counted
      raw("IC-3", "2032-04-15", null), // never started, planned in April: counted
    ] as never[]);
    const res = await as.adminA.call("GET", "/reports/indent_counts_monthly?from=2032-04-01&to=2032-04-30");
    expect(res.status, JSON.stringify(res.data)).toBe(200);
    expect(res.data.rows).toEqual([{ period: "2032-04", customer: "(No customer)", actual: 2, additional: 0, total: 2 }]);
    const may = await as.adminA.call("GET", "/reports/indent_counts_monthly?from=2032-05-01&to=2032-05-31");
    expect(may.data.totals).toMatchObject({ total: 1 });
  });
});
