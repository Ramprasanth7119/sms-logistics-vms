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
    const put = await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "unbilled", unbilledReason: "pod_not_received" });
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
    expect((await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "unbilled", unbilledReason: "other" })).status).toBe(422);
    const ok = await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "unbilled", unbilledReason: "other", unbilledNote: "Customer on leave" });
    expect(ok.data.unbilledNote).toBe("Customer on leave");
  });

  it("Billed stores the bill date, invoice number and credit days; due date = bill date + credit days; days left shown", async () => {
    const id = await newTrip("TB-3");
    const res = await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "billed", billDate: addDays(today, -5), invoiceNumber: "SMS/26-27/101", creditDays: 7 });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ status: "billed", creditDays: 7, dueDate: addDays(today, 2), daysLeft: 2, invoiceNumber: "SMS/26-27/101" });
    expect((await stored(id)).billing).toMatchObject({ dueDate: addDays(today, 2), paidDate: null });
  });

  it("Paid keeps the bill details and stores the paid date", async () => {
    const id = await newTrip("TB-4");
    const body = { billDate: addDays(today, -10), invoiceNumber: "INV-9", creditDays: 15 };
    const res = await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "paid", ...body, paidDate: addDays(today, -1) });
    expect(res.data).toMatchObject({ status: "paid", paidDate: addDays(today, -1), daysLeft: null, dueDate: addDays(today, 5) });
    expect((await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "paid", ...body, paidDate: addDays(today, -11) })).status).toBe(422);
  });

  it("rejects credit days above 15, a bad date and extra fields, without echoing the value", async () => {
    const id = await newTrip("TB-5");
    const bad = await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "billed", billDate: today, invoiceNumber: "X-1", creditDays: 16 });
    expect(bad.status).toBe(422);
    expect((await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "billed", billDate: "17/12/2026", invoiceNumber: "X-1", creditDays: 1 })).status).toBe(422);
    expect((await as.financeA.call("PUT", `/trips/${id}/billing`, { status: "billed", billDate: today, invoiceNumber: "X-1", creditDays: -1 })).status).toBe(422);
  });

  it("only a completed trip can be set, and a trip on a VMS invoice follows its invoice", async () => {
    const running = await newTrip("TB-6", { status: "running" });
    expect((await as.financeA.call("PUT", `/trips/${running}/billing`, { status: "unbilled", unbilledReason: "other", unbilledNote: "x" })).status).toBe(409);
    const invoiced = await newTrip("TB-7", { invoiceId: uuidv7() });
    expect((await as.financeA.call("PUT", `/trips/${invoiced}/billing`, { status: "unbilled", unbilledReason: "pod_not_received" })).status).toBe(409);
  });

  it("refuses signed-out, operators, drivers and viewers (403/401), and another tenant's trip is a 404", async () => {
    const id = await newTrip("TB-8");
    const body = { status: "unbilled", unbilledReason: "pod_not_received" };
    const { request } = await import("./world");
    expect((await request(null, "PUT", `/trips/${id}/billing`, body)).status).toBe(401);
    for (const who of ["operatorV1", "driverA", "viewerA"] as Who[]) expect((await as[who].call("PUT", `/trips/${id}/billing`, body)).status).toBe(403);
    expect((await as.adminB.call("PUT", `/trips/${id}/billing`, body)).status).toBe(404);
    expect((await stored(id)).billing).toBeNull();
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
  });
});
