import { uuidv7 } from "@vms/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { backend, buildWorld, request, signIn, type Client, type World } from "./world";

// Phase 3 of the fix plan (docs/audit/FIX-PLAN-2026-12-12.md): money and race conditions.

let world: World;
let admin: Client;
let customerId: string;
let seq = 0;

const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

async function vehicle(): Promise<string> {
  seq += 1;
  const r = await admin.call("POST", "/vehicles", { registrationNumber: `TN01AB${String(1000 + seq)}`, vendorId: world.v1, vehicleType: "hcv" });
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  return r.data.id;
}

/** A free driver of vendor V1. */
async function driver(): Promise<string> {
  const b = await backend();
  seq += 1;
  const d = b.doc("drivers" as never, { id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, code: `D${seq}`, name: `Driver T${seq}`, phone: `+9191${String(seq).padStart(8, "0")}`, licenseNumber: `TNT${seq}`, licenseExpiry: "2030-01-01", userId: null });
  await (await world.db()).collection("drivers").insertOne(d as never);
  return d._id as string;
}

/** A trip written straight to the database in the given state. */
async function trip(values: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<string> {
  const b = await backend();
  const db = await world.db();
  seq += 1;
  const d = b.doc("trips" as never, {
    id: uuidv7(),
    tenantId: world.tenantA,
    vendorId: world.v1,
    code: `TRP-T-${String(seq).padStart(6, "0")}`,
    status: "completed",
    customerId,
    incomeAmount: "1000.00",
    plannedDepartureAt: new Date(Date.now() - 2 * 86_400_000),
    completedAt: new Date(Date.now() - 86_400_000),
    ...values,
  });
  await db.collection("trips").insertOne({ ...d, ...extra } as never);
  return d._id as string;
}

const invoiceBody = (tripIds: string[]) => ({ customerId, invoiceDate: today(), gstRate: "12", tripIds });

beforeAll(async () => {
  world = await buildWorld();
  admin = await signIn(world.users.adminA.email);
  const c = await admin.call("POST", "/customers", { code: "CUS1", name: "Customer One" });
  expect(c.status, JSON.stringify(c.data)).toBeLessThan(300);
  customerId = c.data.id;
});

describe("B3.1 a trip is billed once", () => {
  it("lets only one of two parallel invoices take the same trip", async () => {
    for (let round = 0; round < 20; round++) {
      const t = await trip({});
      const [a, b] = await Promise.all([admin.call("POST", "/finance/invoices", invoiceBody([t])), admin.call("POST", "/finance/invoices", invoiceBody([t]))]);
      expect([a.status, b.status].sort()).toEqual([201, 409]);
      const db = await world.db();
      const row = await db.collection("trips").findOne({ _id: t as never });
      const winner = a.status === 201 ? a.data : b.data;
      expect(row?.invoiceId).toBe(winner.id);
      expect(await db.collection("invoice_lines").countDocuments({ tripId: t })).toBe(1);
    }
  });

  it("refuses a hand-written line for a trip that is already billed", async () => {
    const t = await trip({});
    expect((await admin.call("POST", "/finance/invoices", invoiceBody([t]))).status).toBe(201);
    const r = await admin.call("POST", "/finance/invoices", {
      customerId,
      invoiceDate: today(),
      lines: [{ tripId: t, description: "Freight again", quantity: "1", rate: "1000.00", gstRate: "12" }],
    });
    expect(r.status).toBe(409);
    expect(r.data.detail).toMatch(/already on invoice|already on another invoice/);
  });

  it("refuses the same trip twice in one invoice", async () => {
    const t = await trip({});
    const r = await admin.call("POST", "/finance/invoices", {
      customerId,
      invoiceDate: today(),
      tripIds: [t],
      lines: [{ tripId: t, description: "Again", quantity: "1", rate: "10.00", gstRate: "12" }],
    });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(await (await world.db()).collection("invoices").countDocuments({ "lines.tripId": t })).toBe(0);
  });
});

describe("B3.2 idempotency lease", () => {
  it("lets a retry take over a key whose first attempt died", async () => {
    const db = await world.db();
    const key = uuidv7();
    const body = { code: "CUS-LEASE", name: "Lease customer" };
    const hash = (await import("node:crypto")).createHash("sha256").update(`POST /api/v1/customers\n${JSON.stringify(body)}`).digest("hex");
    await db.collection("idempotency_keys").insertOne({
      _id: `${world.users.adminA.id}:${key}`,
      userId: world.users.adminA.id,
      key,
      tenantId: world.tenantA,
      method: "POST",
      path: "/api/v1/customers",
      requestHash: hash,
      status: "processing",
      lockedUntil: new Date(Date.now() - 1000),
      responseStatus: null,
      responseBody: null,
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: new Date(Date.now() - 120_000),
    } as never);
    const r = await request(admin.token, "POST", "/customers", body, { "idempotency-key": key });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const replay = await request(admin.token, "POST", "/customers", body, { "idempotency-key": key });
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(replay.data.id).toBe(r.data.id);
  });

  it("still answers 409 while a live first attempt holds the key", async () => {
    const db = await world.db();
    const key = uuidv7();
    const body = { code: "CUS-LIVE", name: "Live lease" };
    const hash = (await import("node:crypto")).createHash("sha256").update(`POST /api/v1/customers\n${JSON.stringify(body)}`).digest("hex");
    await db.collection("idempotency_keys").insertOne({
      _id: `${world.users.adminA.id}:${key}`,
      userId: world.users.adminA.id,
      key,
      tenantId: world.tenantA,
      method: "POST",
      path: "/api/v1/customers",
      requestHash: hash,
      status: "processing",
      lockedUntil: new Date(Date.now() + 60_000),
      responseStatus: null,
      responseBody: null,
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: new Date(),
    } as never);
    const r = await request(admin.token, "POST", "/customers", body, { "idempotency-key": key });
    expect(r.status).toBe(409);
    expect(await db.collection("customers").countDocuments({ code: "CUS-LIVE" })).toBe(0);
  });
});

describe("B3.3 fuel fills join the right trip", () => {
  it("refuses another truck's trip", async () => {
    const truckA = await vehicle();
    const truckB = await vehicle();
    const tripB = await trip({ vehicleId: truckB, status: "running", completedAt: null, startedAt: new Date(Date.now() - 3_600_000) }, { underway: true });
    const r = await admin.call("POST", "/fuel/transactions", { vehicleId: truckA, filledAt: new Date().toISOString(), litres: "50.00", pricePerLitre: "90.00", tripId: tripB });
    expect(r.status, JSON.stringify(r.data)).toBe(422);
  });

  it("does not attach a fill to an aborted trip", async () => {
    const truck = await vehicle();
    await trip({
      vehicleId: truck,
      status: "aborted",
      plannedDepartureAt: new Date(Date.now() - 5 * 3_600_000),
      startedAt: new Date(Date.now() - 5 * 3_600_000),
      completedAt: null,
    });
    const r = await admin.call("POST", "/fuel/transactions", { vehicleId: truck, filledAt: new Date(Date.now() - 3_600_000).toISOString(), litres: "40.00", pricePerLitre: "90.00" });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.trip ?? r.data.tripId ?? null).toBeNull();
  });
});

describe("B3.4 a truck gets one trip at a time", () => {
  it("lets only one of two parallel loads create a trip", async () => {
    for (let round = 0; round < 20; round++) {
      const truck = await vehicle();
      const [d1, d2] = [await driver(), await driver()];
      const load = (to: string, driverId: string) => admin.call("POST", "/board/load", { vehicleId: truck, driverId, origin: "Chennai", destination: to });
      const [a, b] = await Promise.all([load("Madurai", d1), load("Trichy", d2)]);
      expect([a.status, b.status].sort(), JSON.stringify([a.data, b.data])).toEqual([201, 409]);
      expect(await (await world.db()).collection("trips").countDocuments({ vehicleId: truck, deletedAt: null })).toBe(1);
    }
  });
});

describe("B3.5 duplicate references", () => {
  it("answers 409 for a second approved fill with the same bill number", async () => {
    const truck = await vehicle();
    const fill = (litres: string) =>
      admin.call("POST", "/fuel/transactions", { vehicleId: truck, filledAt: new Date().toISOString(), litres, pricePerLitre: "90.00", billNumber: "BILL-77" });
    const [a, b] = await Promise.all([fill("30.00"), fill("31.00")]);
    expect([a.status, b.status].filter((s) => s === 201)).toHaveLength(1);
    expect([409, 422]).toContain([a.status, b.status].find((s) => s !== 201));
    expect(await (await world.db()).collection("fuel_transactions").countDocuments({ vehicleId: truck, billNumber: "BILL-77" })).toBe(1);
  });

  it("answers 409 for a second advance paid with the same UTR", async () => {
    const pay = (amount: number) =>
      admin.call("POST", "/advances", {
        driverId: world.drivers.a,
        type: "trip",
        amount,
        requestDate: today(),
        payment: { paymentReference: "UTR123456789", paymentMode: "bank_transfer", paidOn: today() },
      });
    const [a, b] = await Promise.all([pay(500), pay(600)]);
    expect([a.status, b.status].filter((s) => s === 201)).toHaveLength(1);
    expect([409, 422]).toContain([a.status, b.status].find((s) => s !== 201));
    expect(await (await world.db()).collection("driver_advances").countDocuments({ paymentReference: "UTR123456789" })).toBe(1);
  });
});

describe("B3.5 unique indexes", () => {
  it("stop a duplicate UTR that slips past the service check, and answer 409", async () => {
    const b = await backend();
    const db = await world.db();
    // Only the indexed fields matter here: the service's own check is bypassed on purpose.
    const row = (code: string) => ({ _id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, code, status: "paid", paymentReference: "UTR-INDEX-1", importKey: null, deletedAt: null });
    await db.collection("driver_advances").insertOne(row("ADV-T-1") as never);
    const err = await db.collection("driver_advances").insertOne(row("ADV-T-2") as never).catch((e: unknown) => e);
    expect(b.toProblem(err)).toMatchObject({ status: 409 });
  });

  it("stop a duplicate fuel bill for the same truck, and answer 409", async () => {
    const b = await backend();
    const db = await world.db();
    const truck = await vehicle();
    const row = () => ({ _id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, vehicleId: truck, status: "approved", billNumber: "BILL-INDEX-1" });
    await db.collection("fuel_transactions").insertOne(row() as never);
    const err = await db.collection("fuel_transactions").insertOne(row() as never).catch((e: unknown) => e);
    expect(b.toProblem(err)).toMatchObject({ status: 409 });
  });
});

describe("B3.6 scoped writes", () => {
  it("refuses to unset or rename the tenant of a row", async () => {
    const b = await backend();
    const { runAsSystem } = await import("@/server/core/context");
    const t = await trip({});
    await expect(runAsSystem(world.tenantA, "test", () => b.col("trips").updateOne({ _id: t }, { $unset: { tenantId: "" } } as never))).rejects.toThrow();
    await expect(runAsSystem(world.tenantA, "test", () => b.col("trips").updateOne({ _id: t }, { $rename: { vendorId: "oldVendor" } } as never))).rejects.toThrow();
    const row = await (await world.db()).collection("trips").findOne({ _id: t as never });
    expect(row?.tenantId).toBe(world.tenantA);
    expect(row?.vendorId).toBe(world.v1);
  });

  it("does not write when the caller's filter no longer matches", async () => {
    const b = await backend();
    const { runAsSystem } = await import("@/server/core/context");
    const t = await trip({ status: "cancelled", completedAt: null });
    const r = await runAsSystem(world.tenantA, "test", () => b.col("trips").updateOne({ _id: t, status: "completed" }, { $set: { notes: "should not land" } }));
    expect(r.matchedCount).toBe(0);
    const row = await (await world.db()).collection("trips").findOne({ _id: t as never });
    expect(row?.notes ?? null).toBeNull();
  });

  it("refuses another tenant's row", async () => {
    const b = await backend();
    const { runAsSystem } = await import("@/server/core/context");
    const t = await trip({});
    const r = await runAsSystem(world.tenantB, "test", () => b.col("trips").updateOne({ _id: t }, { $set: { notes: "cross-tenant" } }));
    expect(r.matchedCount).toBe(0);
  });
});
