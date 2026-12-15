import { uuidv7 } from "@vms/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { backend, buildWorld, signIn, type Client, type World } from "./world";

// Phase 4 of the fix plan (docs/audit/FIX-PLAN-2026-12-12.md): dates and money arithmetic.

let world: World;
let admin: Client;
let seq = 0;

/** A trip written straight to the database. */
async function trip(values: Record<string, unknown>, stops?: [string, string]): Promise<{ id: string; code: string }> {
  const b = await backend();
  const db = await world.db();
  seq += 1;
  const code = `TRP-T4-${String(seq).padStart(6, "0")}`;
  const d = b.doc("trips" as never, { id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, code, status: "completed", incomeAmount: "1000.00", ...values });
  await db.collection("trips").insertOne(d as never);
  if (stops) {
    const stop = (s: number, kind: string, name: string) => ({ _id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, tripId: d._id, seq: s, kind, name });
    await db.collection("trip_stops").insertMany([stop(0, "pickup", stops[0]), stop(1, "drop", stops[1])] as never[]);
  }
  return { id: d._id as string, code };
}

beforeAll(async () => {
  world = await buildWorld();
  admin = await signIn(world.users.adminA.email);
});

describe("B4.1 month ranges in India time", () => {
  it("puts a trip at 23:00 on 31 October in the October month-end statement", async () => {
    const t = await trip({ driverId: world.drivers.a, plannedDepartureAt: new Date("2026-10-31T23:00:00+05:30"), completedAt: new Date("2026-11-01T06:00:00+05:30") });
    const oct = await admin.call("GET", `/drivers/${world.drivers.a}/statement?month=2026-10`);
    expect(oct.status, JSON.stringify(oct.data)).toBe(200);
    expect(JSON.stringify(oct.data)).toContain(t.code);
    const nov = await admin.call("GET", `/drivers/${world.drivers.a}/statement?month=2026-11`);
    expect(JSON.stringify(nov.data)).not.toContain(t.code);
  });

  it("puts that trip in the October freight check", async () => {
    const t = await trip({ driverId: world.drivers.b, plannedDepartureAt: new Date("2026-10-31T23:30:00+05:30") }, ["Chennai", "Madurai"]);
    const r = await admin.call("GET", "/rates/check?month=2026-10");
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.items.map((i: { code: string }) => i.code)).toContain(t.code);
  });

  it("takes the trip-code year from India time: 00:10 on 1 January is already the new year", async () => {
    const { dayOf } = await import("@vms/domain");
    // The trip code uses the tenant's "today" (tenantSettings), which is computed this way.
    expect(dayOf(new Date("2027-01-01T00:10:00+05:30"), "Asia/Kolkata").slice(0, 4)).toBe("2027");
    expect(new Date("2027-01-01T00:10:00+05:30").getUTCFullYear()).toBe(2026);
  });
});

describe("B4.2 an advance belongs to the month it was paid", () => {
  it("counts an advance requested on 31 October and paid on 1 November in November", async () => {
    const a = await admin.call("POST", "/advances", {
      driverId: world.drivers.b,
      type: "trip",
      amount: 750,
      requestDate: "2026-10-31",
      payment: { paymentReference: "UTR-B42-0001", paymentMode: "bank_transfer", paidOn: "2026-11-01" },
    });
    expect(a.status, JSON.stringify(a.data)).toBe(201);
    const oct = await admin.call("GET", `/drivers/${world.drivers.b}/advances?month=2026-10`);
    const nov = await admin.call("GET", `/drivers/${world.drivers.b}/advances?month=2026-11`);
    expect(oct.data.items.map((i: { code: string }) => i.code)).not.toContain(a.data.code);
    expect(nov.data.items.map((i: { code: string }) => i.code)).toContain(a.data.code);
    expect(nov.data.total).toBe("750.00");
    // The month-end statement agrees.
    const stmt = await admin.call("GET", `/drivers/${world.drivers.b}/statement?month=2026-11`);
    expect(JSON.stringify(stmt.data)).toContain(a.data.code);
    expect(JSON.stringify((await admin.call("GET", `/drivers/${world.drivers.b}/statement?month=2026-10`)).data)).not.toContain(a.data.code);
  });
});

describe("B4.4 strict dates", () => {
  it("refuses 30 February and month 13", async () => {
    expect((await admin.call("GET", "/dashboard/fleet?from=2026-02-30&to=2026-03-05")).status).toBe(422);
    expect((await admin.call("GET", `/drivers/${world.drivers.a}/statement?month=2026-13`)).status).toBe(422);
    expect((await admin.call("GET", "/rates/check?month=2026-00")).status).toBe(422);
    expect((await admin.call("GET", "/dashboard/fleet?from=2028-02-29&to=2028-03-05")).status).toBe(200);
  });

  it("answers 422, not 500, for a departure moved after the stored arrival", async () => {
    const t = await trip({ status: "draft", incomeAmount: null, plannedDepartureAt: new Date("2026-12-20T08:00:00+05:30"), expectedArrivalAt: new Date("2026-12-20T18:00:00+05:30") });
    const r = await admin.call("PATCH", `/trips/${t.id}`, { plannedDepartureAt: "2026-12-20T20:00:00+05:30", version: 1 });
    expect(r.status, JSON.stringify(r.data)).toBe(422);
    expect(r.data.errors?.[0]?.path).toBe("expectedArrivalAt");
  });

  it("compares times as instants, whatever their offset", async () => {
    const t = await trip({ status: "draft", incomeAmount: null });
    // 10:00 India time is 04:30 UTC: the arrival is after the departure although its text sorts first.
    const r = await admin.call("PATCH", `/trips/${t.id}`, { plannedDepartureAt: "2026-12-21T10:00:00+05:30", expectedArrivalAt: "2026-12-21T05:00:00Z", version: 1 });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
  });
});

describe("B4.5 rate card", () => {
  const rateBody = (extra: Record<string, unknown>) => ({ origin: "TCR", destination: "COIMBATORE", effectiveFrom: "2026-09-01", freight: 10000, ...extra });

  it("refuses an edit that would duplicate another rate, and lets an edit clear the vehicle type", async () => {
    const a = await admin.call("POST", "/rates", rateBody({}));
    const b = await admin.call("POST", "/rates", rateBody({ vehicleType: "32 FT MXL", freight: 12000 }));
    expect([a.status, b.status], JSON.stringify([a.data, b.data])).toEqual([201, 201]);
    // Clearing B's type would make it the same lane, date and (no) type as A.
    const clash = await admin.call("PATCH", `/rates/${b.data.id}`, { vehicleType: null, version: b.data.version });
    expect(clash.status, JSON.stringify(clash.data)).toBe(409);
    const moved = await admin.call("PATCH", `/rates/${b.data.id}`, { vehicleType: null, effectiveFrom: "2026-10-01", version: b.data.version });
    expect(moved.status, JSON.stringify(moved.data)).toBe(200);
    expect(moved.data.vehicleType).toBeNull();
  });

  it("gives a truck of unknown type the untyped rate first, and a typed rate when it is the only one", async () => {
    await admin.call("POST", "/rates", rateBody({ destination: "ERODE", freight: 8000 }));
    await admin.call("POST", "/rates", rateBody({ destination: "ERODE", vehicleType: "32ft MA", freight: 9500 }));
    expect((await admin.call("GET", "/rates/lookup?origin=TCR&destination=ERODE")).data?.freight).toBe("8000.00");
    await admin.call("POST", "/rates", rateBody({ destination: "SALEM FDC", vehicleType: "32ft MA", freight: 11000 }));
    expect((await admin.call("GET", "/rates/lookup?origin=PERAMBALUR%20TCR&destination=SALEM%20FDC")).data?.freight).toBe("11000.00");
  });
});
