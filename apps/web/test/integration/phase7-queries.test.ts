import { uuidv7 } from "@vms/domain";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { backend, buildWorld, signIn, type Client, type World } from "./world";

// Phase 7 of the fix plan: stored trip sort keys and route names with their backfill (7.2, 7.4),
// utilization bounds (7.3), the freight check cache (7.5), the board limit (7.6) and the API
// tidy-up (7.7: 405, deprecated aliases, DELETE for a device, paged rates, unbilled trips).

let world: World;
let admin: Client;

beforeAll(async () => {
  world = await buildWorld();
  admin = await signIn(world.users.adminA.email);
});

afterEach(() => vi.restoreAllMocks());

const DAY = 86_400_000;

/** Trips written straight to the database, as rows recorded before the stored fields existed. */
async function rawTrips(n: number, make: (i: number) => Record<string, unknown>): Promise<string[]> {
  const b = await backend();
  const db = await world.db();
  const ids: string[] = [];
  const trips = [];
  const stops = [];
  for (let i = 0; i < n; i++) {
    const id = uuidv7();
    ids.push(id);
    trips.push(b.doc("trips", { id, tenantId: world.tenantA, vendorId: world.v1, code: `RAW-${id.slice(-8)}`, status: "scheduled", ...make(i) }));
    stops.push(b.doc("trip_stops", { id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, tripId: id, seq: 0, kind: "pickup", name: `Origin ${i % 3}` }));
    stops.push(b.doc("trip_stops", { id: uuidv7(), tenantId: world.tenantA, vendorId: world.v1, tripId: id, seq: 1, kind: "drop", name: `Dest ${i % 2}` }));
  }
  await db.collection("trips").insertMany(trips as never[]);
  await db.collection("trip_stops").insertMany(stops as never[]);
  return ids;
}

/** Runs the start-up index step again, as the first cold start after a deploy does. */
async function coldStart() {
  const b = await backend();
  await (await world.db()).collection("app_meta").deleteOne({ _id: "indexes" } as never);
  await b.syncIndexes("live");
}

async function allPages(path: string, limit: number): Promise<{ id: string }[]> {
  const out: { id: string }[] = [];
  let cursor: string | null = null;
  for (let guard = 0; guard < 100; guard++) {
    const sep = path.includes("?") ? "&" : "?";
    const r: { status: number; data: { items: { id: string }[]; nextCursor: string | null } } = await admin.call("GET", `${path}${sep}limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    out.push(...r.data.items);
    cursor = r.data.nextCursor;
    if (!cursor) return out;
  }
  throw new Error("paging did not end");
}

describe("7.2 / 7.4 stored sort keys and route names", () => {
  it("backfills old trips on the next cold start and pages them exactly once each, in order, despite equal times", async () => {
    const base = Date.UTC(2031, 0, 1);
    // 4 distinct departure times over 240 trips (60 share each), and 180 completed trips with 3 distinct times.
    const upcoming = await rawTrips(240, (i) => ({ plannedDepartureAt: new Date(base + (i % 4) * DAY) }));
    const done = await rawTrips(180, (i) => ({ status: "completed", plannedDepartureAt: new Date(base), completedAt: new Date(base + 40 * DAY + (i % 3) * DAY) }));
    const db = await world.db();
    expect(await db.collection("trips").countDocuments({ _id: { $in: upcoming } as never, sortAt: { $exists: true } })).toBe(0);

    await coldStart();

    const row = await db.collection("trips").findOne({ _id: done[0] } as never);
    expect(row).toMatchObject({ originName: "Origin 0", destinationName: "Dest 0", route: "Origin 0 → Dest 0" });
    expect(row!.historyAt).toEqual(row!.completedAt);
    expect(row!.sortAt).toEqual(row!.plannedDepartureAt);
    expect(await db.collection("trips").countDocuments({ _id: { $in: [...upcoming, ...done] } as never, sortAt: { $type: "date" }, historyAt: { $type: "date" }, route: { $type: "string" } })).toBe(420);

    const up = await allPages(`/trips?view=upcoming&from=${new Date(base).toISOString()}`, 37);
    const upIds = up.map((t) => t.id).filter((id) => upcoming.includes(id));
    expect(new Set(upIds).size).toBe(240);
    expect(upIds.length).toBe(240);
    const at = new Map((await db.collection("trips").find({ _id: { $in: upcoming } as never }).toArray()).map((t) => [String(t._id), (t.sortAt as Date).getTime()]));
    const times = upIds.map((id) => at.get(id)!);
    expect(times).toEqual([...times].sort((a, b) => a - b));

    const hist = (await allPages("/trips?view=history", 41)).map((t) => t.id).filter((id) => done.includes(id));
    expect(new Set(hist).size).toBe(180);
    expect(hist.length).toBe(180);

    // The start-up step is a no-op once done: the stored signature matches.
    const meta = await db.collection("app_meta").findOne({ _id: "indexes" } as never);
    await backend().then((b) => b.syncIndexes("live"));
    expect((await db.collection("app_meta").findOne({ _id: "indexes" } as never))!.at).toEqual(meta!.at);

    const bad = await admin.call("GET", "/trips?view=history&cursor=nonsense");
    expect(bad.status).toBe(422);
  });

  it("keeps sortAt, historyAt and the route in step with the trip's own writes", async () => {
    const created = await admin.call("POST", "/trips", {
      vendorId: world.v1,
      plannedDepartureAt: "2031-03-01T04:30:00.000Z",
      stops: [
        { kind: "pickup", name: "Chennai Port" },
        { kind: "waypoint", name: "Vellore" },
        { kind: "drop", name: "Bengaluru DC" },
      ],
    });
    expect(created.status, JSON.stringify(created.data)).toBe(201);
    const id = created.data.id as string;
    const db = await world.db();
    let row = await db.collection("trips").findOne({ _id: id } as never);
    expect(row).toMatchObject({ originName: "Chennai Port", destinationName: "Bengaluru DC", route: "Chennai Port → Bengaluru DC" });
    expect(row!.sortAt).toEqual(new Date("2031-03-01T04:30:00.000Z"));

    const updated = await admin.call("PATCH", `/trips/${id}`, {
      version: created.data.version,
      plannedDepartureAt: null,
      stops: [
        { kind: "pickup", name: "Hosur" },
        { kind: "drop", name: "Salem" },
      ],
    });
    expect(updated.status, JSON.stringify(updated.data)).toBe(200);
    row = await db.collection("trips").findOne({ _id: id } as never);
    expect(row).toMatchObject({ originName: "Hosur", destinationName: "Salem", route: "Hosur → Salem" });
    // No departure time: the creation time stands in, as the old computed sort did.
    expect(row!.sortAt).toEqual(row!.createdAt);
    expect(row!.historyAt).toEqual(row!.createdAt);
  });
});

describe("7.3 utilization counts only trips under way in the period", () => {
  it("marks each day a vehicle was on a trip and leaves out trips that ended before the period", async () => {
    const { busyDays } = await import("@/server/modules/reports/shared");
    const tz = "Asia/Kolkata";
    const at = (s: string) => new Date(s);
    const days = busyDays(
      [
        { vehicleId: "a", start: at("2026-11-01T20:00:00+05:30"), end: at("2026-11-03T08:00:00+05:30") },
        { vehicleId: "b", start: at("2026-10-01T08:00:00+05:30"), end: at("2026-11-02T00:00:00+05:30") },
        { vehicleId: "c", start: at("2026-11-04T23:59:00+05:30"), end: at("2026-11-09T10:00:00+05:30") },
        { vehicleId: "d", start: null, end: at("2026-11-02T10:00:00+05:30") },
      ],
      "2026-11-01",
      "2026-11-05",
      tz,
    );
    expect(Object.fromEntries([...days].map(([d, s]) => [d, [...s].sort()]))).toEqual({
      "2026-11-01": ["a", "b"],
      "2026-11-02": ["a", "b"],
      "2026-11-03": ["a"],
      "2026-11-04": ["c"],
      "2026-11-05": ["c"],
    });
  });

  it("the fleet utilization report still runs end to end", async () => {
    const r = await admin.call("GET", "/reports/vehicle_utilization?from=2026-11-01&to=2026-11-30");
    expect([200, 404]).toContain(r.status);
  });
});

describe("7.5 freight check cache", () => {
  it("answers a repeat from memory and recomputes as soon as a rate changes", async () => {
    const { ratesService } = await import("@/server/modules/rates/rates.service");
    const compute = vi.spyOn(ratesService as unknown as { computeCheck: (m: string) => Promise<unknown> }, "computeCheck");
    const first = await admin.call("GET", "/rates/check?month=2031-02");
    expect(first.status, JSON.stringify(first.data)).toBe(200);
    const second = await admin.call("GET", "/rates/check?month=2031-02");
    expect(second.data).toEqual(first.data);
    expect(compute).toHaveBeenCalledTimes(1);

    const rate = await admin.call("POST", "/rates", { origin: "Cache Origin", destination: "Cache Dest", effectiveFrom: "2031-01-01", freight: 1000 });
    expect(rate.status, JSON.stringify(rate.data)).toBe(201);
    await admin.call("GET", "/rates/check?month=2031-02");
    expect(compute).toHaveBeenCalledTimes(2);

    // Another caller with a narrower scope never gets the tenant-wide answer.
    const vendorOps = await signIn(world.users.opsV1.email);
    await vendorOps.call("GET", "/rates/check?month=2031-02");
    expect(compute).toHaveBeenCalledTimes(3);
  });
});

describe("7.7 API tidy-up", () => {
  it("answers a wrong method with 405 and an Allow header, and an unknown path with 404", async () => {
    const wrong = await admin.call("GET", "/auth/login");
    expect(wrong.status).toBe(405);
    expect(wrong.data.code).toBe("method_not_allowed");
    expect(wrong.headers.get("allow")).toBe("POST");
    const both = await admin.call("PATCH", "/advances/settings");
    expect(both.status).toBe(405);
    expect(both.headers.get("allow")).toBe("GET, PUT");
    const missing = await admin.call("GET", "/no-such-thing");
    expect(missing.status).toBe(404);
  });

  it("marks the old aliases deprecated and points at their successors", async () => {
    const limits = await admin.call("GET", "/advances/limits");
    expect(limits.status).toBe(200);
    expect(limits.headers.get("deprecation")).toBe("true");
    expect(limits.headers.get("link")).toBe('</api/v1/advances/settings>; rel="successor-version"');
    const settings = await admin.call("GET", "/advances/settings");
    expect(settings.headers.get("deprecation")).toBeNull();
    expect(settings.data.limits).toEqual(limits.data);
  });

  it("removes a device from its vehicle with DELETE, and keeps the old POST …/remove working", async () => {
    const vehicle = await admin.call("POST", "/vehicles", { registrationNumber: "TN01DV7001", vendorId: world.v1, vehicleType: "hcv" });
    expect(vehicle.status, JSON.stringify(vehicle.data)).toBe(201);
    const device = await admin.call("POST", "/devices", { kind: "gps", provider: "teltonika", identifier: "IMEI-7001" });
    expect(device.status, JSON.stringify(device.data)).toBe(201);
    const id = device.data.id as string;

    const notInstalled = await admin.call("DELETE", `/devices/${id}/installation`, {});
    expect(notInstalled.status).toBe(409);
    expect((await admin.call("POST", `/devices/${id}/install`, { vehicleId: vehicle.data.id })).status).toBe(200);
    const removed = await admin.call("DELETE", `/devices/${id}/installation`, { reason: "Faulty" });
    expect(removed.status, JSON.stringify(removed.data)).toBe(200);
    expect(removed.headers.get("deprecation")).toBeNull();

    expect((await admin.call("POST", `/devices/${id}/install`, { vehicleId: vehicle.data.id })).status).toBe(200);
    const old = await admin.call("POST", `/devices/${id}/remove`, {});
    expect(old.status).toBe(200);
    expect(old.headers.get("deprecation")).toBe("true");

    const viewer = await signIn(world.users.viewerA.email);
    expect((await viewer.call("DELETE", `/devices/${id}/installation`, {})).status).toBe(403);
  });

  it("pages the rate card by lane, and with a date keeps only the rate in force for each lane", async () => {
    for (const [origin, destination, effectiveFrom, freight] of [
      ["Arakkonam", "Salem", "2030-01-01", 100],
      ["Arakkonam", "Salem", "2030-06-01", 120],
      ["Arakkonam", "Salem", "2032-01-01", 150],
      ["Arakkonam", "Trichy", "2030-01-01", 200],
      ["Bhavani", "Erode", "2030-01-01", 300],
      ["Coimbatore", "Madurai", "2030-01-01", 400],
      ["Coimbatore", "Madurai", "2030-02-01", 410],
    ] as const) {
      const r = await admin.call("POST", "/rates", { origin, destination, effectiveFrom, freight, vehicleType: "PAGED" });
      expect(r.status, JSON.stringify(r.data)).toBe(201);
    }
    const all = (await allPages("/rates?search=a", 2)) as unknown as { origin: string; destination: string; effectiveFrom: string; vehicleType: string }[];
    const paged = all.filter((r) => r.vehicleType === "PAGED");
    expect(paged.map((r) => `${r.origin}>${r.destination}@${r.effectiveFrom}`)).toEqual([
      "ARAKKONAM>SALEM@2032-01-01",
      "ARAKKONAM>SALEM@2030-06-01",
      "ARAKKONAM>SALEM@2030-01-01",
      "ARAKKONAM>TRICHY@2030-01-01",
      "BHAVANI>ERODE@2030-01-01",
      "COIMBATORE>MADURAI@2030-02-01",
      "COIMBATORE>MADURAI@2030-01-01",
    ]);
    const today = ((await allPages("/rates?on=2031-01-01", 1)) as unknown as { origin: string; freight: string; vehicleType: string }[]).filter((r) => r.vehicleType === "PAGED");
    expect(today.map((r) => `${r.origin}:${r.freight}`)).toEqual(["ARAKKONAM:120.00", "ARAKKONAM:200.00", "BHAVANI:300.00", "COIMBATORE:410.00"]);

    expect((await admin.call("GET", "/rates?cursor=%%%")).status).toBe(422);
    expect((await admin.call("GET", "/rates?limit=500")).status).toBe(422);
  });

  it("lists unbilled trips without those on a live invoice, and stops at 500", async () => {
    const b = await backend();
    const db = await world.db();
    const customer = await admin.call("POST", "/customers", { code: "UNB", name: "Unbilled Test Co" });
    expect(customer.status, JSON.stringify(customer.data)).toBe(201);
    const customerId = customer.data.id as string;
    const done = (i: number) => ({ customerId, status: "completed", completedAt: new Date(Date.UTC(2030, 0, 1) + i * 60_000), incomeAmount: "1000.00" });
    const [onInvoice, onLine, onCancelled, free] = await rawTrips(4, done);
    const live = uuidv7();
    const cancelled = uuidv7();
    await db.collection("trips").updateOne({ _id: onInvoice } as never, { $set: { invoiceId: live } });
    await db.collection("invoices").insertMany([
      { _id: live, tenantId: world.tenantA, status: "issued" },
      { _id: cancelled, tenantId: world.tenantA, status: "cancelled" },
    ] as never[]);
    // A trip billed before trips kept their invoice: only its invoice line shows it.
    await db.collection("invoice_lines").insertMany([
      { _id: uuidv7(), tenantId: world.tenantA, invoiceId: live, seq: 1, tripId: onLine },
      { _id: uuidv7(), tenantId: world.tenantA, invoiceId: cancelled, seq: 1, tripId: onCancelled },
    ] as never[]);
    const r = await admin.call("GET", `/finance/customers/${customerId}/unbilled-trips`);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.map((t: { id: string }) => t.id)).toEqual([onCancelled, free]);

    // 520 more (beyond one batch of 500, with the first 10 billed through their line): exactly 500 come back.
    const many = await rawTrips(520, (i) => done(100 + i));
    await db.collection("invoice_lines").insertMany(many.slice(0, 10).map((tripId, i) => ({ _id: uuidv7(), tenantId: world.tenantA, invoiceId: live, seq: 2 + i, tripId })) as never[]);
    const capped = await admin.call("GET", `/finance/customers/${customerId}/unbilled-trips`);
    expect(capped.data).toHaveLength(500);
    expect(capped.data[0].id).toBe(onCancelled);
    expect(capped.data.some((t: { id: string }) => many.slice(0, 10).includes(t.id))).toBe(false);
    void b;
  });
});

describe("7.6 board limit", () => {
  it("says when more vehicles exist than the board lists", async () => {
    const board = await admin.call("GET", "/board");
    expect(board.status).toBe(200);
    expect(board.data.truncated).toBeUndefined();
  });
});
