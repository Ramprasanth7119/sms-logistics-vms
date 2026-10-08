import { uuidv7 } from "@vms/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drainTelemetry, fleetApi } from "./fleet-helpers";
import { API, bearer, createTestApp, login, seededEmail, seeds, type Session, type TestApp } from "./helpers";

let t: TestApp;
let admin: Session;
let ops: Session;
let recorder: Session;
let fleet: ReturnType<typeof fleetApi>;
let gpsToken: string;

beforeAll(async () => {
  t = await createTestApp();
  admin = await login(t, seededEmail("b", "admin"));
  ops = await login(t, seededEmail("b", "ops")); // runs trips
  recorder = await login(t, seededEmail("b", "mrf.admin")); // records fuel, cannot approve
  fleet = fleetApi(t, "b");
  gpsToken = (await post(admin, "/gps/accounts", { provider: "generic", name: "Fuel tests" })).body.token;
});
afterAll(() => t.close());

const get = (s: Session, path: string) => t.http().get(`${API}${path}`).set(bearer(s));
const post = (s: Session, path: string, body: object = {}) => t.http().post(`${API}${path}`).set(bearer(s)).send(body);

async function fill(s: Session, vehicleId: string, over: Record<string, unknown> = {}) {
  return post(s, "/fuel/transactions", { vehicleId, filledAt: new Date(Date.now() - 10 * 60_000).toISOString(), litres: "100.00", pricePerLitre: "92.50", stationName: "IOCL Test", ...over });
}

/** A crewed vehicle with GPS and a 300 L fuel sensor. */
async function sensorVehicle() {
  const crew = await fleet.crewed(admin);
  const imei = await fleet.gps(admin, crew.vehicle.id);
  const sensor = await post(admin, "/devices", { kind: "fuel_sensor", provider: "testfuel", identifier: `FS-T-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, sensorType: "capacitive", tankCapacityLitres: "300.0" });
  expect(sensor.status, JSON.stringify(sensor.body)).toBe(201);
  expect((await post(admin, `/devices/${sensor.body.id}/install`, { vehicleId: crew.vehicle.id })).status).toBe(200);
  return { ...crew, imei };
}

let clock = Date.now() - 40 * 60_000;
async function levels(imei: string, pcts: number[], speedKph = 0) {
  const positions = pcts.map((p) => {
    clock += 60_000;
    return { deviceId: imei, timestamp: new Date(clock).toISOString(), latitude: 13.0, longitude: 80.2, speedKph, ignition: speedKph > 0, fuelLevelPct: p };
  });
  const res = await t.http().post(`${API}/gps/providers/generic/webhook`).set("x-vms-token", gpsToken).send({ positions });
  expect(res.status).toBe(202);
  await drainTelemetry(t);
}

describe("fuel records", () => {
  it("calculates the total and approves a clean fill entered by an approver", async () => {
    const { vehicle } = await fleet.crewed(admin);
    const res = await fill(admin, vehicle.id);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ litres: "100.00", totalCost: "9250.00", status: "approved", flags: [], source: "manual", driver: { id: expect.any(String) } });
  });

  it("leaves other fills for approval and flags implausible ones", async () => {
    const { vehicle } = await fleet.crewed(admin);
    const first = await fill(recorder, vehicle.id, { odometerKm: "12000.0" });
    expect(first.body.status).toBe("pending");
    await post(admin, `/fuel/transactions/${first.body.id}/approve`, { version: first.body.version });
    const behind = await fill(recorder, vehicle.id, { odometerKm: "11500.0", filledAt: new Date().toISOString() });
    expect(behind.body.flags).toContain("odometer_behind");
    expect((await post(recorder, `/fuel/transactions/${behind.body.id}/approve`, { version: behind.body.version })).status).toBe(403);
    const rejected = await post(admin, `/fuel/transactions/${behind.body.id}/reject`, { reason: "Odometer misread, re-enter", version: behind.body.version });
    expect(rejected.body).toMatchObject({ status: "rejected", rejectReason: "Odometer misread, re-enter" });
    expect((await post(admin, `/fuel/transactions/${behind.body.id}/approve`, { version: rejected.body.version })).status).toBe(409);
  });

  it("refuses fills the tank cannot hold and fills in the future", async () => {
    const { vehicle } = await sensorVehicle();
    expect((await fill(admin, vehicle.id, { litres: "500.00" })).status).toBe(422);
    const over = await fill(admin, vehicle.id, { litres: "330.00" });
    expect(over.body.flags).toContain("over_capacity");
    expect((await fill(admin, vehicle.id, { filledAt: new Date(Date.now() + 3600_000).toISOString() })).status).toBe(422);
  });

  it("lets a driver record fuel only for the vehicle they drive, also offline", async () => {
    const phone = `${seeds().b.phonePrefix}00001`;
    await t.http().post(`${API}/auth/otp/request`).send({ phone });
    const code = t.sms.sent.filter((m) => m.to === phone).at(-1)!.text.match(/^(\d{6})/)![1];
    const verified = await t.http().post(`${API}/auth/otp/verify`).send({ phone, code });
    const driver = { accessToken: verified.body.accessToken, refreshCookie: null, me: verified.body.me } as Session;
    const mine = (await get(admin, "/drivers?search=MRF-D001")).body.items[0];
    const other = await fleet.vehicle(admin);
    expect((await fill(driver, other.id)).status).toBe(403);
    if (!mine.vehicle) return;
    const id = uuidv7();
    const res = await post(driver, "/sync/push", {
      mutations: [{ mutationId: uuidv7(), command: "fuel.create", entityId: id, payload: { vehicleId: mine.vehicle.id, filledAt: new Date(Date.now() - 3600_000).toISOString(), litres: "80.00", pricePerLitre: "93.00" }, occurredAt: new Date().toISOString() }],
    });
    expect(res.body.results[0]).toMatchObject({ status: "accepted", record: { id, status: "pending", driver: { id: mine.id } } });
  });
});

describe("fuel sensor", () => {
  it("detects a refill and matches the bill entered afterwards", async () => {
    const { vehicle, imei } = await sensorVehicle();
    await levels(imei, [20, 20, 85]);
    let events = await get(admin, `/fuel/events?vehicleId=${vehicle.id}`);
    expect(events.body.items[0]).toMatchObject({ type: "refill", status: "open", deltaLitres: "195.0" });
    const res = await fill(admin, vehicle.id, { litres: "190.00", filledAt: new Date(clock).toISOString() });
    expect(res.body.sensorVerified).toBe(true);
    events = await get(admin, `/fuel/events?vehicleId=${vehicle.id}`);
    expect(events.body.items[0]).toMatchObject({ status: "matched", transactionId: res.body.id });
  });

  it("matches a bill entered before the sensor reports the refill", async () => {
    const { vehicle, imei } = await sensorVehicle();
    await levels(imei, [30]);
    const res = await fill(admin, vehicle.id, { litres: "150.00", filledAt: new Date(clock + 60_000).toISOString() });
    expect(res.body.sensorVerified).toBe(false);
    await levels(imei, [80]);
    expect((await get(admin, `/fuel/transactions/${res.body.id}`)).body.sensorVerified).toBe(true);
  });

  it("flags a sudden drop while parked and records how it was resolved", async () => {
    const { vehicle, imei } = await sensorVehicle();
    await levels(imei, [70, 70, 48]);
    const events = await get(admin, `/fuel/events?vehicleId=${vehicle.id}&open=true`);
    const drop = events.body.items[0];
    expect(drop).toMatchObject({ type: "drop", stationary: true, deltaLitres: "-66.0" });
    const resolved = await post(admin, `/fuel/events/${drop.id}/resolve`, { outcome: "confirmed", resolution: "Theft confirmed with driver; police complaint filed" });
    expect(resolved.body).toMatchObject({ status: "confirmed" });
    expect((await post(admin, `/fuel/events/${drop.id}/resolve`, { outcome: "explained", resolution: "again" })).status).toBe(409);
  });

  it("ignores normal consumption while driving", async () => {
    const { vehicle, imei } = await sensorVehicle();
    await levels(imei, [60, 59, 59, 58], 45);
    expect((await get(admin, `/fuel/events?vehicleId=${vehicle.id}`)).body.items).toHaveLength(0);
  });
});

describe("efficiency", () => {
  it("reports km/l and cost per km from completed trips and approved fuel", async () => {
    const { vehicle } = await fleet.crewed(admin);
    const created = await post(ops, "/trips", {
      vendorId: fleet.vendorId("MRF"),
      plannedDepartureAt: new Date(Date.now() + 600_000).toISOString(),
      stops: [{ kind: "pickup", name: "Yard A", latitude: 13.0, longitude: 80.0 }, { kind: "drop", name: "Site B", latitude: 13.5, longitude: 80.0 }],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    let trip = (await post(ops, `/trips/${created.body.id}/assign`, { vehicleId: vehicle.id, version: created.body.version })).body;
    expect(trip.status, JSON.stringify(trip)).toBe("assigned");
    trip = (await post(ops, `/trips/${trip.id}/start`, { version: trip.version, odometerKm: "10000.0" })).body;
    trip = (await post(ops, `/trips/${trip.id}/arrive`, { version: trip.version })).body;
    trip = (await post(ops, `/trips/${trip.id}/complete`, { version: trip.version, odometerKm: "10100.0" })).body;
    expect(trip.actualDistanceKm).toBe("100.0");
    await fill(admin, vehicle.id, { litres: "25.00", pricePerLitre: "90.00" });

    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 60_000).toISOString();
    const report = await get(admin, `/fuel/efficiency?from=${from}&to=${to}&vehicleId=${vehicle.id}`);
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    expect(report.body.totals).toMatchObject({ distanceKm: 100, litres: 25, cost: 2250, kmPerLitre: 4, costPerKm: 22.5 });
    expect(report.body.vehicles[0]).toMatchObject({ vehicle: { id: vehicle.id }, trips: 1, abnormal: false });
    expect(report.body.trend.length).toBeGreaterThanOrEqual(1);

    const fleetWide = await get(admin, `/fuel/efficiency?from=${new Date(Date.now() - 14 * 86_400_000).toISOString()}&to=${to}`);
    expect(fleetWide.body.vehicles.length).toBeGreaterThan(10);
    expect(fleetWide.body.drivers.length).toBeGreaterThan(10);
    expect(fleetWide.body.openAnomalies).toBeGreaterThan(0);
  });

  it("limits vendor users to their vendor", async () => {
    const mrfAdmin = await login(t, seededEmail("b", "mrf.admin"));
    const list = await get(mrfAdmin, "/fuel/transactions?limit=100");
    expect(list.body.items.every((x: { vendor: { id: string } }) => x.vendor.id === seeds().b.vendorIds.MRF)).toBe(true);
    const milk = await fleet.vehicle(admin, "MILK");
    expect((await fill(mrfAdmin, milk.id)).status).toBe(404);
  });
});
