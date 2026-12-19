import { uuidv7 } from "@vms/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { buildWorld, request, signInAll, type Client, type Who, type World } from "./world";

// Trips sheet edits (docs/specs/fix-lead-review-pr3-10.md, check 1): the sheet sends only the
// kind and name of each stop, so the server must keep what it does not send.

interface StoredStop {
  seq: number;
  kind: string;
  name: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  customerSiteId: string | null;
  geofenceId: string | null;
  radiusM: number;
  plannedAt: Date | null;
}

let world: World;
let as: Record<Who, Client>;
let siteId: string;

async function createTrip(stops: Record<string, unknown>[]) {
  const res = await as.opsA.call("POST", "/trips", { vendorId: world.v1, plannedDepartureAt: "2031-05-05T04:30:00.000Z", stops });
  expect(res.status, JSON.stringify(res.data)).toBe(201);
  return res.data as { id: string; version: number };
}

async function storedStops(tripId: string): Promise<StoredStop[]> {
  const db = await world.db();
  return (await db.collection("trip_stops").find({ tripId } as never, { sort: { seq: 1 } }).toArray()) as unknown as StoredStop[];
}

const sheetStops = (from: string, to: string) => [
  { kind: "pickup", name: from },
  { kind: "drop", name: to },
];

beforeAll(async () => {
  world = await buildWorld();
  as = await signInAll(world);
  const db = await world.db();
  const { doc } = await import("@/server/seed/db");
  const customer = doc("customers", { id: uuidv7(), tenantId: world.tenantA, code: "MRF", name: "MRF" });
  const site = doc("customer_sites", { id: uuidv7(), tenantId: world.tenantA, customerId: customer._id, name: "MRF Gate 3", address: { line1: "Gate 3", city: "Chennai" }, latitude: 13.08, longitude: 80.27 });
  await db.collection("customers").insertOne(customer as never);
  await db.collection("customer_sites").insertOne(site as never);
  siteId = site._id as string;
});

describe("editing From or To from the sheet", () => {
  it("keeps the other stop's site, coordinates, address, radius and planned time", async () => {
    const t = await createTrip([
      { kind: "pickup", name: "Chennai Port", customerSiteId: siteId },
      { kind: "drop", name: "Bengaluru DC", latitude: 12.97, longitude: 77.59, address: "Hosur Road", radiusM: 800, plannedAt: "2031-05-05T12:00:00.000Z" },
    ]);
    const before = await storedStops(t.id);
    expect(before[0]).toMatchObject({ customerSiteId: siteId, latitude: 13.08, longitude: 80.27, address: "Gate 3, Chennai" });

    // Change To: From comes back as just its name (in other case and spacing, as typed).
    const toChanged = await as.opsA.call("PATCH", `/trips/${t.id}`, { version: t.version, stops: sheetStops(" chennai PORT ", "Madurai Hub") });
    expect(toChanged.status, JSON.stringify(toChanged.data)).toBe(200);
    expect(toChanged.data.version).toBe(t.version + 1);
    let after = await storedStops(t.id);
    expect(after).toHaveLength(2);
    expect(after[0]).toMatchObject({ kind: "pickup", customerSiteId: siteId, latitude: 13.08, longitude: 80.27, address: "Gate 3, Chennai" });
    expect(after[1]).toMatchObject({ kind: "drop", name: "Madurai Hub", customerSiteId: null, latitude: null, longitude: null, address: null });

    // Change From: the untouched To keeps its coordinates, radius and planned time.
    const t2 = await createTrip([
      { kind: "pickup", name: "Chennai Port" },
      { kind: "drop", name: "Bengaluru DC", latitude: 12.97, longitude: 77.59, address: "Hosur Road", radiusM: 800, plannedAt: "2031-05-05T12:00:00.000Z" },
    ]);
    const fromChanged = await as.opsA.call("PATCH", `/trips/${t2.id}`, { version: t2.version, stops: sheetStops("Ennore", "Bengaluru DC") });
    expect(fromChanged.status, JSON.stringify(fromChanged.data)).toBe(200);
    after = await storedStops(t2.id);
    expect(after[0]).toMatchObject({ name: "Ennore", latitude: null });
    expect(after[1]).toMatchObject({ name: "Bengaluru DC", latitude: 12.97, longitude: 77.59, address: "Hosur Road", radiusM: 800 });
    expect(after[1]!.plannedAt?.toISOString()).toBe("2031-05-05T12:00:00.000Z");

    const db = await world.db();
    expect(await db.collection("trips").findOne({ _id: t2.id } as never)).toMatchObject({ originName: "Ennore", destinationName: "Bengaluru DC", version: t2.version + 1 });
    expect(await db.collection("audit_logs").countDocuments({ entityType: "trip", entityId: t2.id, action: "trip.updated" } as never)).toBe(1);
  });

  it("still lets the trip form clear a place with explicit nulls", async () => {
    const t = await createTrip([
      { kind: "pickup", name: "Chennai Port", customerSiteId: siteId },
      { kind: "drop", name: "Bengaluru DC" },
    ]);
    const res = await as.opsA.call("PATCH", `/trips/${t.id}`, {
      version: t.version,
      stops: [
        { kind: "pickup", name: "Chennai Port", customerSiteId: null, geofenceId: null, latitude: null, longitude: null },
        { kind: "drop", name: "Bengaluru DC" },
      ],
    });
    expect(res.status, JSON.stringify(res.data)).toBe(200);
    expect((await storedStops(t.id))[0]).toMatchObject({ customerSiteId: null, latitude: null, longitude: null });
  });

  it("refuses a new route once the trip is under way, or once a stop has been reached, and changes nothing", async () => {
    const db = await world.db();
    const running = await createTrip([
      { kind: "pickup", name: "Chennai Port", customerSiteId: siteId },
      { kind: "drop", name: "Bengaluru DC" },
    ]);
    await db.collection("trips").updateOne({ _id: running.id } as never, { $set: { status: "running", startedAt: new Date() } });
    const refused = await as.opsA.call("PATCH", `/trips/${running.id}`, { version: running.version, stops: sheetStops("Chennai Port", "Madurai Hub") });
    expect(refused.status).toBe(409);
    expect((await storedStops(running.id)).map((s) => s.name)).toEqual(["Chennai Port", "Bengaluru DC"]);

    const reached = await createTrip(sheetStops("Chennai Port", "Bengaluru DC"));
    const arrivedAt = new Date("2031-05-05T05:00:00.000Z");
    await db.collection("trip_stops").updateOne({ tripId: reached.id, seq: 0 } as never, { $set: { arrivedAt } });
    const refused2 = await as.opsA.call("PATCH", `/trips/${reached.id}`, { version: reached.version, stops: sheetStops("Chennai Port", "Madurai Hub") });
    expect(refused2.status).toBe(409);
    expect(refused2.data.detail).toMatch(/Change the route from the trip page/);
    const kept = await storedStops(reached.id);
    expect(kept.map((s) => s.name)).toEqual(["Chennai Port", "Bengaluru DC"]);
    expect((kept[0] as unknown as { arrivedAt: Date }).arrivedAt.toISOString()).toBe(arrivedAt.toISOString());
  });

  it("refuses no session, a role without trip.update, invalid stops, a stale version and another tenant", async () => {
    const t = await createTrip(sheetStops("Chennai Port", "Bengaluru DC"));
    const body = { version: t.version, stops: sheetStops("Chennai Port", "Madurai Hub") };
    expect((await request(null, "PATCH", `/trips/${t.id}`, body)).status).toBe(401);
    expect((await as.viewerA.call("PATCH", `/trips/${t.id}`, body)).status).toBe(403);
    expect((await as.driverA.call("PATCH", `/trips/${t.id}`, body)).status).toBe(403);
    const bad = await as.opsA.call("PATCH", `/trips/${t.id}`, { version: t.version, stops: [{ kind: "pickup", name: "Zq-only-stop" }] });
    expect(bad.status).toBe(422);
    expect(JSON.stringify(bad.data)).not.toContain("Zq-only-stop");
    expect((await as.adminB.call("PATCH", `/trips/${t.id}`, body)).status).toBe(404);
    const ok = await as.opsA.call("PATCH", `/trips/${t.id}`, body);
    expect(ok.status).toBe(200);
    // A second edit that still carries the old version is a conflict: the sheet must send the new one.
    expect((await as.opsA.call("PATCH", `/trips/${t.id}`, { version: t.version, lrNumber: "LR-1" })).status).toBe(409);
    expect((await as.opsA.call("PATCH", `/trips/${t.id}`, { version: ok.data.version, lrNumber: "LR-1" })).status).toBe(200);
  });
});

describe("adding a trip from the sheet's top row", () => {
  it("a repeat with the same Idempotency-Key creates the trip once", async () => {
    const body = { vendorId: world.v1, plannedDepartureAt: "2031-05-06T03:30:00.000Z", lrNumber: "SHEET-DUP-1", stops: sheetStops("Chennai Port", "Pune") };
    const key = uuidv7();
    const first = await as.opsA.call("POST", "/trips", body, { "idempotency-key": key });
    expect(first.status, JSON.stringify(first.data)).toBe(201);
    const again = await as.opsA.call("POST", "/trips", body, { "idempotency-key": key });
    expect(again.status).toBe(201);
    expect(again.data.id).toBe(first.data.id);
    const db = await world.db();
    expect(await db.collection("trips").countDocuments({ lrNumber: "SHEET-DUP-1" } as never)).toBe(1);
  });
});
