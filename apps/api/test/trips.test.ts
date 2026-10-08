import { uuidv7 } from "@vms/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fleetApi } from "./fleet-helpers";
import { API, bearer, createTestApp, login, seededEmail, seeds, type Session, type TestApp } from "./helpers";

// Trips run in tenant B: tenant A's fleet counts are asserted elsewhere.
let t: TestApp;
let ops: Session;
let admin: Session;
let mrfAdmin: Session;
let viewer: Session;
let fleet: ReturnType<typeof fleetApi>;

beforeAll(async () => {
  t = await createTestApp();
  ops = await login(t, seededEmail("b", "ops"));
  admin = await login(t, seededEmail("b", "admin"));
  mrfAdmin = await login(t, seededEmail("b", "mrf.admin"));
  viewer = await login(t, seededEmail("b", "viewer"));
  fleet = fleetApi(t, "b");
});
afterAll(() => t.close());

const get = (s: Session, path: string) => t.http().get(`${API}${path}`).set(bearer(s));
const post = (s: Session, path: string, body: object = {}) => t.http().post(`${API}${path}`).set(bearer(s)).send(body);
const patch = (s: Session, path: string, body: object) => t.http().patch(`${API}${path}`).set(bearer(s)).send(body);

const CHAKAN = { lat: 18.7606, lng: 73.8636 };
const HADAPSAR = { lat: 18.5089, lng: 73.926 };

function tripBody(over: Record<string, unknown> = {}) {
  const departure = new Date(Date.now() + 2 * 3600_000);
  return {
    vendorId: fleet.vendorId("MRF"),
    plannedDepartureAt: departure.toISOString(),
    expectedArrivalAt: new Date(departure.getTime() + 3 * 3600_000).toISOString(),
    stops: [
      { kind: "pickup", name: "Chakan", latitude: CHAKAN.lat, longitude: CHAKAN.lng },
      { kind: "drop", name: "Hadapsar", latitude: HADAPSAR.lat, longitude: HADAPSAR.lng },
    ],
    cargoDescription: "Test cargo",
    cargoWeightTonnes: "10.00",
    rateType: "per_km",
    rateAmount: "50.00",
    ...over,
  };
}

async function createTrip(s: Session, over: Record<string, unknown> = {}) {
  const res = await post(s, "/trips", tripBody(over));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; code: string; status: string; version: number; estimatedDistanceKm: string; incomeAmount: string };
}

async function act(s: Session, id: string, action: string, body: Record<string, unknown> = {}) {
  const current = await get(s, `/trips/${id}`);
  return post(s, `/trips/${id}/${action}`, { version: current.body.version, ...body });
}

/** A trip with a fresh crewed vehicle, assigned and ready to dispatch. */
async function assignedTrip(vendor: "MRF" | "MILK" = "MRF") {
  const crew = await fleet.crewed(admin, vendor);
  const trip = await createTrip(ops, { vendorId: fleet.vendorId(vendor) });
  const assigned = await post(ops, `/trips/${trip.id}/assign`, { vehicleId: crew.vehicle.id, version: trip.version });
  expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
  return { ...crew, trip: assigned.body as { id: string; version: number; status: string; driver: { id: string } } };
}

describe("planning", () => {
  it("creates a scheduled trip with a code, an estimated distance and the income from the rate", async () => {
    const trip = await createTrip(ops);
    expect(trip.code).toMatch(/^TRP-\d{4}-\d{6}$/);
    expect(trip.status).toBe("scheduled");
    // ~29 km straight × road factor 1.25
    expect(Number(trip.estimatedDistanceKm)).toBeGreaterThan(30);
    expect(Number(trip.estimatedDistanceKm)).toBeLessThan(45);
    expect(Number(trip.incomeAmount)).toBeCloseTo(Number(trip.estimatedDistanceKm) * 50, 0);
    const detail = await get(ops, `/trips/${trip.id}`);
    expect(detail.body.stops.map((s: { kind: string }) => s.kind)).toEqual(["pickup", "drop"]);
    expect(detail.body.events[0]).toMatchObject({ type: "created", source: "user" });
  });

  it("keeps a trip without a departure time as a draft", async () => {
    const trip = await createTrip(ops, { plannedDepartureAt: null, expectedArrivalAt: null });
    expect(trip.status).toBe("draft");
    expect((await act(ops, trip.id, "schedule")).status).toBe(422);
  });

  it("validates the route and the times", async () => {
    const wrongOrder = await post(ops, "/trips", tripBody({ stops: [{ kind: "drop", name: "A" }, { kind: "pickup", name: "B" }] }));
    expect(wrongOrder.status).toBe(422);
    const backwards = await post(ops, "/trips", tripBody({ expectedArrivalAt: new Date(Date.now()).toISOString() }));
    expect(backwards.status).toBe(422);
    const halfCoordinate = await post(ops, "/trips", tripBody({ stops: [{ kind: "pickup", name: "A", latitude: 18.5 }, { kind: "drop", name: "B" }] }));
    expect(halfCoordinate.status).toBe(422);
  });

  it("fills a stop from a customer site", async () => {
    const customers = await get(ops, "/customers?limit=50");
    const ddc = customers.body.items.find((c: { code: string }) => c.code === "DDC");
    const detail = await get(ops, `/customers/${ddc.id}`);
    const site = detail.body.sites[0];
    const trip = await createTrip(ops, {
      customerId: ddc.id,
      stops: [{ kind: "pickup", name: "Plant", latitude: 18.6, longitude: 73.8 }, { kind: "drop", name: "Site", customerSiteId: site.id }],
    });
    const stops = (await get(ops, `/trips/${trip.id}`)).body.stops;
    expect(stops[1]).toMatchObject({ customerSiteId: site.id, latitude: site.latitude, longitude: site.longitude });
  });

  it("lets the plan change until dispatch, then only the paperwork", async () => {
    const { trip } = await assignedTrip();
    const moved = await patch(ops, `/trips/${trip.id}`, { notes: "Gate 3", lrNumber: `LR-T-${Date.now()}`, version: trip.version });
    expect(moved.status).toBe(200);
    const dispatched = await act(ops, trip.id, "dispatch");
    expect(dispatched.status).toBe(200);
    const late = await patch(ops, `/trips/${trip.id}`, { plannedDepartureAt: new Date().toISOString(), version: dispatched.body.version });
    expect(late.status).toBe(409);
    expect((await patch(ops, `/trips/${trip.id}`, { notes: "Gate 4", version: dispatched.body.version })).status).toBe(200);
  });
});

describe("lifecycle", () => {
  it("runs the full lifecycle and keeps the vehicle's status in step", async () => {
    const { trip, vehicle } = await assignedTrip();
    expect(trip.status).toBe("assigned");
    expect((await act(ops, trip.id, "dispatch")).body.status).toBe("dispatched");

    const started = await act(ops, trip.id, "start", { odometerKm: "10010.0" });
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({ status: "running", startOdometerKm: "10010.0" });
    expect(started.body.segments).toHaveLength(1);
    expect(started.body.stops[0].departedAt).not.toBeNull();
    expect((await get(ops, `/vehicles/${vehicle.id}`)).body.operationalStatus).toBe("on_trip");

    expect((await act(ops, trip.id, "complete")).status).toBe(409); // must arrive first
    expect((await act(ops, trip.id, "arrive")).body.status).toBe("arrived");
    const done = await act(ops, trip.id, "complete", { odometerKm: "10046.5" });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: "completed", actualDistanceKm: "36.5", distanceSource: "odometer" });
    // Income recalculated on the actual distance (per km).
    expect(done.body.incomeAmount).toBe("1825.00");
    expect((await get(ops, `/vehicles/${vehicle.id}`)).body.operationalStatus).toBe("assigned");

    const types = done.body.events.map((e: { type: string }) => e.type);
    expect(types).toEqual(["created", "assign", "dispatch", "start", "arrive", "complete"]);
    expect((await act(ops, trip.id, "cancel", { reason: "too late" })).status).toBe(409);
  });

  it("explains refused transitions", async () => {
    const { trip } = await assignedTrip();
    await act(ops, trip.id, "start");
    const res = await act(ops, trip.id, "cancel", { reason: "No longer needed" });
    expect(res.status).toBe(409);
    expect(res.body.detail).toBe("A running trip cannot be cancelled.");
    expect((await act(ops, trip.id, "abort")).status).toBe(422); // a reason is required
    const aborted = await act(ops, trip.id, "abort", { reason: "Accident, cargo transferred" });
    expect(aborted.body).toMatchObject({ status: "aborted", closeReason: "Accident, cargo transferred" });
  });

  it("holds and resumes where it was", async () => {
    const { trip } = await assignedTrip();
    await act(ops, trip.id, "start");
    const held = await act(ops, trip.id, "hold", { reason: "Road blocked" });
    expect(held.body).toMatchObject({ status: "on_hold", heldFromStatus: "running" });
    expect((await act(ops, trip.id, "resume")).body).toMatchObject({ status: "running", heldFromStatus: null });
  });

  it("does not put a vehicle or driver on two trips at once", async () => {
    const first = await assignedTrip();
    const second = await createTrip(ops);
    const assigned = await post(ops, `/trips/${second.id}/assign`, { vehicleId: first.vehicle.id, version: second.version });
    expect(assigned.status).toBe(200); // planning ahead is fine
    await act(ops, first.trip.id, "dispatch");
    const clash = await act(ops, second.id, "dispatch");
    expect(clash.status).toBe(409);
    expect(clash.body.detail).toMatch(/already on trip TRP-/);
  });

  it("checks the vehicle and driver when assigning", async () => {
    const trip = await createTrip(ops);
    const milkVehicle = await fleet.vehicle(admin, "MILK");
    const wrongVendor = await post(ops, `/trips/${trip.id}/assign`, { vehicleId: milkVehicle.id, version: trip.version });
    expect(wrongVendor.status).toBe(422);
    const noDriver = await fleet.vehicle(admin, "MRF");
    const res = await post(ops, `/trips/${trip.id}/assign`, { vehicleId: noDriver.id, version: trip.version });
    expect(res.status).toBe(422);
    expect(res.body.errors[0]).toMatchObject({ path: "driverId" });
  });

  it("uses optimistic concurrency", async () => {
    const trip = await createTrip(ops);
    expect((await patch(ops, `/trips/${trip.id}`, { notes: "a", version: trip.version })).status).toBe(200);
    const stale = await patch(ops, `/trips/${trip.id}`, { notes: "b", version: trip.version });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("version_conflict");
  });
});

describe("vehicle swap", () => {
  it("replaces the vehicle of a running trip and keeps the history", async () => {
    const { trip, vehicle } = await assignedTrip();
    await act(ops, trip.id, "start", { odometerKm: "10000.0" });
    const replacement = await fleet.vehicle(admin, "MRF");
    const swapped = await act(ops, trip.id, "swap-vehicle", { vehicleId: replacement.id, reason: "Clutch failure near Talegaon", odometerKm: "10020.0", sendToMaintenance: true });
    expect(swapped.status, JSON.stringify(swapped.body)).toBe(200);
    expect(swapped.body.vehicle.id).toBe(replacement.id);
    expect(swapped.body.swapped).toBe(true);
    expect(swapped.body.segments).toHaveLength(2);
    expect(swapped.body.segments[0]).toMatchObject({ vehicle: { id: vehicle.id }, endOdometerKm: "10020.0", endReason: "Clutch failure near Talegaon" });
    expect(swapped.body.events.at(-1)).toMatchObject({ type: "vehicle_swapped", payload: { fromVehicleId: vehicle.id, toVehicleId: replacement.id } });
    expect((await get(ops, `/vehicles/${vehicle.id}`)).body.operationalStatus).toBe("maintenance");
    expect((await get(ops, `/vehicles/${replacement.id}`)).body.operationalStatus).toBe("on_trip");
    // The trip still shows on the old vehicle's history.
    const history = await get(ops, `/vehicles/${vehicle.id}/trips`);
    expect(history.body.items.map((x: { id: string }) => x.id)).toContain(trip.id);

    await act(ops, trip.id, "arrive");
    const done = await act(ops, trip.id, "complete", { odometerKm: "10030.0" });
    expect(done.body.segments[1].endOdometerKm).toBe("10030.0");
  });

  it("only swaps dispatched or running trips, to a different vehicle", async () => {
    const { trip, vehicle } = await assignedTrip();
    expect((await act(ops, trip.id, "swap-vehicle", { vehicleId: (await fleet.vehicle(admin)).id, reason: "test" })).status).toBe(409);
    await act(ops, trip.id, "dispatch");
    expect((await act(ops, trip.id, "swap-vehicle", { vehicleId: vehicle.id, reason: "same" })).status).toBe(422);
  });
});

describe("access", () => {
  it("limits vendor users to their vendor's trips", async () => {
    const milkTrip = await createTrip(ops, { vendorId: fleet.vendorId("MILK") });
    expect((await get(mrfAdmin, `/trips/${milkTrip.id}`)).status).toBe(404);
    const list = await get(mrfAdmin, "/trips?view=all&limit=200");
    expect(list.body.items.every((x: { vendor: { id: string } }) => x.vendor.id === fleet.vendorId("MRF"))).toBe(true);
    expect((await post(mrfAdmin, "/trips", tripBody({ vendorId: fleet.vendorId("MILK") }))).status).toBe(422);
  });

  it("lets viewers read but not change trips", async () => {
    expect((await get(viewer, "/trips?view=upcoming")).status).toBe(200);
    expect((await post(viewer, "/trips", tripBody())).status).toBe(403);
  });

  it("lets a driver see and run only their own trips", async () => {
    const phone = `${seeds().b.phonePrefix}00001`;
    await t.http().post(`${API}/auth/otp/request`).send({ phone });
    const code = t.sms.sent.filter((m) => m.to === phone).at(-1)!.text.match(/^(\d{6})/)![1];
    const verified = await t.http().post(`${API}/auth/otp/verify`).send({ phone, code });
    const driver = { accessToken: verified.body.accessToken, refreshCookie: null, me: verified.body.me } as Session;

    const me = (await get(ops, "/drivers?search=MRF-D001")).body.items[0];
    // Free the driver from seeded trips under way, then plan theirs on a fresh vehicle.
    for (const busy of (await get(ops, `/trips?view=active&driverId=${me.id}`)).body.items as { id: string; status: string }[]) {
      if (busy.status === "on_hold") await act(ops, busy.id, "resume");
      const res = await act(ops, busy.id, busy.status === "dispatched" ? "cancel" : "abort", { reason: "Test setup" });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
    const vehicle = await fleet.vehicle(admin, "MRF");
    const trip = await createTrip(ops);
    const assigned = await post(ops, `/trips/${trip.id}/assign`, { vehicleId: vehicle.id, driverId: me.id, version: trip.version });
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);

    const mine = await get(driver, "/trips?view=all&limit=200");
    expect(mine.status).toBe(200);
    expect(mine.body.items.map((x: { id: string }) => x.id)).toContain(trip.id);
    expect(mine.body.items.every((x: { driver: { id: string } | null }) => x.driver?.id === me.id)).toBe(true);

    expect((await act(driver, trip.id, "start")).status).toBe(200);
    expect((await act(driver, trip.id, "hold", { reason: "tea" })).status).toBe(403);
    const other = await createTrip(ops);
    expect((await get(driver, `/trips/${other.id}`)).status).toBe(404);
    await act(ops, trip.id, "abort", { reason: "test cleanup" });
  });
});

describe("board and statistics", () => {
  it("shows running trips with progress and counts by status", async () => {
    const stats = await get(ops, "/trips/stats");
    expect(stats.status).toBe(200);
    expect(stats.body.running).toBeGreaterThan(0);
    const active = await get(ops, "/trips?view=active&limit=100");
    const running = active.body.items.filter((x: { status: string }) => x.status === "running");
    expect(running.length).toBeGreaterThan(0);
    const withGps = running.find((x: { progressPct: number | null }) => x.progressPct !== null);
    expect(withGps).toMatchObject({ etaAt: expect.any(String), remainingKm: expect.any(Number) });
    const history = await get(ops, "/trips?view=history&limit=5");
    expect(history.body.items[0].status).toMatch(/completed|cancelled|aborted/);
    const next = await get(ops, `/trips?view=history&limit=5&cursor=${encodeURIComponent(history.body.nextCursor)}`);
    expect(next.status).toBe(200);
    expect(new Set([...history.body.items, ...next.body.items].map((x: { id: string }) => x.id)).size).toBe(10);
  });
});

describe("offline trip actions", () => {
  it("starts a trip at the time it happened on the device", async () => {
    const { trip } = await assignedTrip();
    const occurredAt = new Date(Date.now() - 15 * 60_000).toISOString();
    const res = await post(ops, "/sync/push", {
      mutations: [{ mutationId: uuidv7(), command: "trip.action", entityId: trip.id, payload: { action: "start", version: trip.version }, occurredAt }],
    });
    expect(res.body.results[0]).toMatchObject({ status: "accepted", entity: "trip", record: { status: "running", startedAt: occurredAt } });
  });

  it("creates a trip with the device's id and syncs it to other devices", async () => {
    const status = await get(ops, "/sync/status");
    const id = uuidv7();
    const res = await post(ops, "/sync/push", { mutations: [{ mutationId: uuidv7(), command: "trip.create", entityId: id, payload: tripBody(), occurredAt: new Date().toISOString() }] });
    expect(res.body.results[0]).toMatchObject({ status: "accepted", record: { id, status: "scheduled" } });
    const pulled = await get(ops, `/sync/pull?cursor=${status.body.cursor}&limit=500`);
    expect(pulled.body.changes.find((c: { id: string }) => c.id === id)).toMatchObject({ entity: "trip", op: "upsert" });
  });
});
