import type { AddressInfo } from "node:net";
import { vehicleStates } from "@vms/db";
import { destination } from "@vms/domain";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LiveBus } from "../src/modules/tracking/live-bus.service";
import { drainTelemetry, fleetApi } from "./fleet-helpers";
import { API, bearer, createTestApp, createUser, login, seededEmail, seeds, type Session, type TestApp } from "./helpers";

let t: TestApp;
let admin: Session;
let ops: Session;
let mrfAdmin: Session;
let fleet: ReturnType<typeof fleetApi>;
let token: string;

beforeAll(async () => {
  t = await createTestApp();
  admin = await login(t, seededEmail("b", "admin"));
  ops = await login(t, seededEmail("b", "ops"));
  mrfAdmin = await login(t, seededEmail("b", "mrf.admin"));
  fleet = fleetApi(t, "b");
  const account = await post(admin, "/gps/accounts", { provider: "generic", name: "Test provider" });
  expect(account.status).toBe(201);
  token = account.body.token;
});
afterAll(() => t.close());

const get = (s: Session, path: string) => t.http().get(`${API}${path}`).set(bearer(s));
const post = (s: Session, path: string, body: object = {}) => t.http().post(`${API}${path}`).set(bearer(s)).send(body);
const webhook = (body: object, provider = "generic", tok: string | null = token) => {
  const req = t.http().post(`${API}/gps/providers/${provider}/webhook`);
  return (tok ? req.set("x-vms-token", tok) : req).send(body);
};

const START = { lat: 18.6, lng: 73.75 };
let clock = Date.now() - 50 * 60_000;
/** Positions a minute apart (device time), oldest first. */
function at(deviceId: string, p: { lat: number; lng: number }, over: Record<string, unknown> = {}) {
  clock += 60_000;
  return { deviceId, timestamp: new Date(clock).toISOString(), latitude: p.lat, longitude: p.lng, speedKph: 40, heading: 90, ignition: true, ...over };
}

async function send(positions: object[]) {
  const res = await webhook({ positions });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  await drainTelemetry(t);
  return res.body as { accepted: number; rejected: number; unknownDevices: string[] };
}

describe("provider webhook", () => {
  it("authenticates by the account token", async () => {
    const body = { positions: [at("356938035643809", START)] };
    expect((await webhook(body, "generic", null)).status).toBe(401);
    expect((await webhook(body, "generic", "not-a-token")).status).toBe(401);
    expect((await webhook(body, "traccar")).status).toBe(401); // token of another provider
    expect((await webhook(body, "nonsense")).status).toBe(404);
  });

  it("shows the token once and refuses a disabled account", async () => {
    const created = await post(admin, "/gps/accounts", { provider: "generic", name: "Temporary" });
    expect(created.body.token).toHaveLength(43);
    const list = await get(admin, "/gps/accounts");
    expect(JSON.stringify(list.body)).not.toContain(created.body.token);
    const disabled = await t.http().patch(`${API}/gps/accounts/${created.body.id}`).set(bearer(admin)).send({ status: "disabled", version: created.body.version });
    expect(disabled.status).toBe(200);
    expect((await webhook({ positions: [at("356938035643809", START)] }, "generic", created.body.token)).status).toBe(403);
    expect((await post(ops, "/gps/accounts", { provider: "generic", name: "x" })).status).toBe(403);
  });

  it("reports unknown devices and validates the body", async () => {
    const res = await webhook({ positions: [at("000000000000000", START)] });
    expect(res.body).toEqual({ accepted: 0, rejected: 1, unknownDevices: ["000000000000000"] });
    expect((await webhook({ positions: [{ deviceId: "x" }] })).status).toBe(422);
  });

  it("normalizes positions and updates the vehicle's live state, once per position", async () => {
    const { vehicle } = await fleet.crewed(admin);
    const imei = await fleet.gps(admin, vehicle.id);
    const p1 = at(imei, START, { odometerKm: 10500.4, fuelLevelPct: 62 });
    const p2 = at(imei, destination(START, 90, 0.7), { speedKph: 42 });
    const res = await send([p1, p2, p2]);
    expect(res.accepted).toBe(3);
    const live = await get(ops, `/gps/vehicles/${vehicle.id}/current`);
    expect(live.status).toBe(200);
    expect(live.body).toMatchObject({ connectivity: "online", motion: "moving", speedKph: 42, fuelLevelPct: 62, odometerKm: "10500.4", driver: { name: expect.any(String) } });
    const history = await get(ops, `/gps/vehicles/${vehicle.id}/history?from=${new Date(Date.now() - 3600_000).toISOString()}&to=${new Date().toISOString()}`);
    expect(history.body.points).toHaveLength(2); // the duplicate was ignored
    expect(history.body.distanceKm).toBeCloseTo(0.7, 1);
  });

  it("drops invalid positions and flags GPS jumps", async () => {
    const { vehicle } = await fleet.crewed(admin);
    const imei = await fleet.gps(admin, vehicle.id);
    await send([at(imei, START)]);
    await send([at(imei, { lat: 0, lng: 0 })]);
    await send([at(imei, { lat: 28.6, lng: 77.2 })]); // Delhi a minute later
    const live = (await get(ops, `/gps/vehicles/${vehicle.id}/current`)).body;
    expect(live.latitude).toBeCloseTo(START.lat, 3); // state not moved by either
    const health = await get(ops, "/gps/health");
    const row = health.body.vehicles.find((v: { vehicleId: string }) => v.vehicleId === vehicle.id);
    expect(row).toMatchObject({ connectivity: "online", lastInvalidReason: "jump" });
    expect(health.body.invalidLast24h).toBeGreaterThan(0);
  });

  it("reads Traccar's position forwarding format (knots, metres)", async () => {
    const account = await post(admin, "/gps/accounts", { provider: "traccar", name: "Traccar" });
    const { vehicle } = await fleet.crewed(admin);
    const imei = await fleet.gps(admin, vehicle.id);
    clock += 60_000;
    const res = await webhook(
      { position: { fixTime: new Date(clock).toISOString(), latitude: 18.61, longitude: 73.76, speed: 27, course: 180, attributes: { ignition: true, totalDistance: 12345678 } }, device: { uniqueId: imei } },
      "traccar",
      account.body.token,
    );
    expect(res.status).toBe(202);
    await drainTelemetry(t);
    const live = (await get(ops, `/gps/vehicles/${vehicle.id}/current`)).body;
    expect(live.speedKph).toBeCloseTo(50, 0);
    expect(live.odometerKm).toBe("12345.7");
  });
});

describe("geofences", () => {
  it("records enter, dwell and exit with the time spent inside", async () => {
    const center = destination(START, 0, 5);
    const fence = await post(admin, "/geofences", { name: `Test yard ${Date.now()}`, kind: "depot", shape: "circle", center, radiusM: 300, dwellMinutes: 2 });
    expect(fence.status, JSON.stringify(fence.body)).toBe(201);
    const { vehicle } = await fleet.crewed(admin);
    const imei = await fleet.gps(admin, vehicle.id);
    await send([at(imei, destination(center, 180, 2))]);
    await send([at(imei, center, { speedKph: 3 }), at(imei, center, { speedKph: 0 }), at(imei, center, { speedKph: 0 })]);
    expect((await get(ops, `/geofences/${fence.body.id}`)).body.vehiclesInside).toBe(1);
    await send([at(imei, destination(center, 0, 2))]);
    const events = await get(ops, `/geofence-events?geofenceId=${fence.body.id}`);
    expect(events.body.items.map((e: { type: string }) => e.type)).toEqual(["exit", "dwell", "enter"]);
    expect(events.body.items[0].durationS).toBe(180);
    expect(events.body.items[0].vehicle.id).toBe(vehicle.id);
  });

  it("flags entry into a restricted polygon", async () => {
    const c = destination(START, 45, 12);
    const ring = [0, 90, 180, 270].map((b) => destination(c, b + 45, 0.5)).map((p) => [p.lng, p.lat]);
    const zone = await post(admin, "/geofences", { name: `No entry ${Date.now()}`, kind: "restricted", shape: "polygon", polygon: ring });
    expect(zone.status, JSON.stringify(zone.body)).toBe(201);
    expect(zone.body.restricted).toBe(true);
    const { vehicle } = await fleet.crewed(admin);
    const imei = await fleet.gps(admin, vehicle.id);
    await send([at(imei, destination(c, 0, 3)), at(imei, c)]);
    const events = await get(ops, `/geofence-events?vehicleId=${vehicle.id}`);
    expect(events.body.items.map((e: { type: string }) => e.type).sort()).toEqual(["enter", "unauthorized_entry"]);
  });

  it("rejects self-intersecting polygons and keeps vendor geofences to their vendor", async () => {
    const bowtie = await post(admin, "/geofences", { name: "Bow tie", kind: "other", shape: "polygon", polygon: [[73, 18], [73.1, 18.1], [73.1, 18], [73, 18.1]] });
    expect(bowtie.status).toBe(422);
    const own = await post(mrfAdmin, "/geofences", { name: `MRF yard ${Date.now()}`, kind: "depot", shape: "circle", center: START, radiusM: 200 });
    expect(own.status).toBe(201);
    expect(own.body.vendor.id).toBe(seeds().b.vendorIds.MRF);
    const milkAdmin = await login(t, seededEmail("b", "milk.admin"));
    expect((await get(milkAdmin, `/geofences/${own.body.id}`)).status).toBe(404);
  });
});

describe("trip engine", () => {
  it("starts a dispatched trip when the vehicle leaves the pickup and arrives it at the drop", async () => {
    const { vehicle } = await fleet.crewed(admin);
    const imei = await fleet.gps(admin, vehicle.id);
    const pickup = destination(START, 200, 20);
    const drop = destination(pickup, 90, 6);
    const created = await post(ops, "/trips", {
      vendorId: fleet.vendorId("MRF"),
      plannedDepartureAt: new Date(Date.now() + 600_000).toISOString(),
      stops: [
        { kind: "pickup", name: "Yard", latitude: pickup.lat, longitude: pickup.lng, radiusM: 300 },
        { kind: "drop", name: "Customer", latitude: drop.lat, longitude: drop.lng, radiusM: 300 },
      ],
    });
    const assigned = await post(ops, `/trips/${created.body.id}/assign`, { vehicleId: vehicle.id, version: created.body.version });
    const dispatched = await post(ops, `/trips/${created.body.id}/dispatch`, { version: assigned.body.version });
    expect(dispatched.body.status).toBe("dispatched");

    await send([at(imei, pickup, { speedKph: 0 }), at(imei, destination(pickup, 90, 1), { speedKph: 35 })]);
    let trip = (await get(ops, `/trips/${created.body.id}`)).body;
    expect(trip.status).toBe("running");
    expect(trip.events.find((e: { type: string }) => e.type === "start")).toMatchObject({ source: "gps" });

    await send([at(imei, destination(pickup, 90, 3)), at(imei, destination(drop, 270, 0.1), { speedKph: 8 })]);
    trip = (await get(ops, `/trips/${created.body.id}`)).body;
    expect(trip.status).toBe("arrived");
    expect(trip.stops[1]).toMatchObject({ arrivalSource: "gps" });

    const done = await post(ops, `/trips/${trip.id}/complete`, { version: trip.version });
    expect(done.body).toMatchObject({ status: "completed", distanceSource: "gps" });
    expect(Number(done.body.actualDistanceKm)).toBeGreaterThan(4);
    const track = await get(ops, `/trips/${trip.id}/track`);
    expect(track.body.points.length).toBeGreaterThanOrEqual(3);
  });
});

describe("live view", () => {
  it("lists positions with status, limited to the user's vendors", async () => {
    const all = await get(ops, "/gps/live");
    expect(all.status).toBe(200);
    expect(all.body.items.length).toBeGreaterThan(10);
    expect(all.body.items[0]).toMatchObject({ registrationNumber: expect.any(String), displayStatus: expect.any(String), connectivity: expect.any(String) });
    const mine = await get(mrfAdmin, "/gps/live");
    expect(mine.body.items.every((v: { vendor: { id: string } }) => v.vendor.id === seeds().b.vendorIds.MRF)).toBe(true);
    expect(mine.body.items.length).toBeLessThan(all.body.items.length);
  });

  it("marks silent vehicles stale then offline, and shows them as offline in the fleet list", async () => {
    const { vehicle } = await fleet.crewed(admin);
    const imei = await fleet.gps(admin, vehicle.id);
    await send([at(imei, START)]);
    await t.owner.update(vehicleStates).set({ receivedAt: new Date(Date.now() - 20 * 60_000) }).where(eq(vehicleStates.vehicleId, vehicle.id));
    await t.owner.execute(sql`select * from gps_update_connectivity()`);
    expect((await get(ops, `/gps/vehicles/${vehicle.id}/current`)).body.connectivity).toBe("stale");
    await t.owner.update(vehicleStates).set({ receivedAt: new Date(Date.now() - 2 * 3600_000) }).where(eq(vehicleStates.vehicleId, vehicle.id));
    await t.owner.execute(sql`select * from gps_update_connectivity()`);
    const fleetList = await get(ops, `/vehicles?status=offline&limit=200`);
    expect(fleetList.body.items.map((v: { id: string }) => v.id)).toContain(vehicle.id);
    expect(fleetList.body.items.find((v: { id: string }) => v.id === vehicle.id).displayStatus).toBe("offline");
    // A new position brings it back.
    clock = Date.now() - 30_000;
    await send([at(imei, START)]);
    expect((await get(ops, `/gps/vehicles/${vehicle.id}/current`)).body.connectivity).toBe("online");
  });

  it("streams live updates to users who may see them", async () => {
    const server = t.app.getHttpServer();
    if (!server.listening) await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as AddressInfo).port;
    const open = async (s: Session) => {
      const controller = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}${API}/gps/stream`, { headers: { authorization: `Bearer ${s.accessToken}` }, signal: controller.signal });
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      let text = "";
      const read = async (ms: number) => {
        const deadline = Date.now() + ms;
        while (Date.now() < deadline) {
          const chunk = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), deadline - Date.now()))]);
          if (!chunk || chunk.done) break;
          text += new TextDecoder().decode(chunk.value);
          if (text.includes("connectivity")) break;
        }
        return text;
      };
      return { read, close: () => controller.abort() };
    };
    const opsStream = await open(ops);
    const milkStream = await open(await login(t, seededEmail("b", "milk.admin")));
    await new Promise((r) => setTimeout(r, 300)); // subscription is ready
    const bus = t.app.get(LiveBus);
    const vehicleId = "01a00000-0000-7000-8000-00000000abcd";
    await bus.publish({ tenantId: seeds().b.tenantId, vendorId: seeds().b.vendorIds.MRF!, message: { type: "connectivity", vehicleId, connectivity: "offline" } });
    await bus.publish({ tenantId: seeds().a.tenantId, vendorId: null, message: { type: "connectivity", vehicleId: "other-tenant", connectivity: "offline" } as never });
    const received = await opsStream.read(3000);
    expect(received).toContain(vehicleId);
    expect(received).not.toContain("other-tenant");
    expect(await milkStream.read(500)).not.toContain(vehicleId);
    opsStream.close();
    milkStream.close();
  });

  it("requires tracking permission", async () => {
    // Its own driver account: other test files sign in the seeded driver in parallel.
    const phone = `+91977${String(Date.now()).slice(-7)}`;
    await createUser(t.owner, { tenantId: seeds().b.tenantId, roleKey: "driver", scope: "self", vendorIds: [seeds().b.vendorIds.MRF!], phone });
    await t.http().post(`${API}/auth/otp/request`).send({ phone });
    const code = t.sms.sent.filter((m) => m.to === phone).at(-1)!.text.match(/^(\d{6})/)![1];
    const verified = await t.http().post(`${API}/auth/otp/verify`).send({ phone, code });
    expect((await t.http().get(`${API}/gps/live`).set(bearer(verified.body.accessToken))).status).toBe(403);
  });
});
