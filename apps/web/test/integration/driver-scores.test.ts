/* eslint-disable @typescript-eslint/no-explicit-any -- tests read loosely typed worksheet cells */
import ExcelJS from "exceljs";
import { uuidv7 } from "@vms/domain";
import { beforeAll, describe, expect, it } from "vitest";
import type { DriverScoreSheet } from "@/lib/driver-score";
import { backend, buildWorld, signInAll, type Client, type Who, type World } from "./world";

// Client item: weekly and monthly driver score sheet.

let world: World;
let as: Record<Who, Client>;

const at = (s: string) => new Date(`${s}+05:30`);
const MONTH = "/driver-scores?period=month&date=2026-11-15";

beforeAll(async () => {
  world = await buildWorld();
  as = await signInAll(world);
  const db = await world.db();
  const { doc } = await import("@/server/seed/db");
  const put = (table: string, values: Record<string, unknown>) => db.collection(table).insertOne(doc(table as never, values) as never);
  const t = world.tenantA;
  const vehicle = { id: uuidv7(), tenantId: t, vendorId: world.v1, registrationNumber: "TN01AA0001", vehicleType: "hcv" };
  await put("vehicles", vehicle);

  const trip = { id: uuidv7(), tenantId: t, vendorId: world.v1, code: "TR-DS-1", status: "completed", driverId: world.drivers.a, vehicleId: vehicle.id, startedAt: at("2026-11-10T08:00:00"), expectedArrivalAt: at("2026-11-11T08:00:00"), arrivedAt: at("2026-11-11T08:10:00"), completedAt: at("2026-11-11T09:00:00"), actualDistanceKm: "200.0" };
  await put("trips", trip);
  // Another vendor's driver, with no GPS and no planned arrival.
  await put("trips", { id: uuidv7(), tenantId: t, vendorId: world.v2, code: "TR-DS-2", status: "completed", driverId: world.drivers.v2, startedAt: at("2026-11-12T08:00:00"), completedAt: at("2026-11-12T18:00:00"), actualDistanceKm: "100.0" });

  // Idle with the engine on for two 5-minute gaps, then moving.
  for (const [i, speedKph] of [0, 0, 40].entries()) {
    const ts = new Date(at("2026-11-10T09:00:00").getTime() + i * 5 * 60_000);
    await db.collection("telemetry_points").insertOne({ _id: `${vehicle.id}:${ts.toISOString()}`, tenantId: t, vendorId: world.v1, vehicleId: vehicle.id, ts, speedKph, ignition: true, latitude: 11, longitude: 77, quality: "ok" } as never);
  }
  const alert = (type: string, data: Record<string, unknown>, occurrences: number) => ({ id: uuidv7(), tenantId: t, vendorId: world.v1, vehicleId: vehicle.id, driverId: world.drivers.a, tripId: trip.id, type, data, occurrences, severity: "warning", title: type, message: type, status: "resolved", fingerprint: uuidv7(), firstDetectedAt: at("2026-11-10T10:00:00"), lastDetectedAt: at("2026-11-10T10:00:00") });
  await put("alerts", alert("overspeed", {}, 2));
  await put("alerts", alert("driver_event", { event: "harsh_braking" }, 1));
  await put("alerts", alert("driver_event", { event: "sos" }, 1));
  await put("fuel_transactions", { id: uuidv7(), tenantId: t, vendorId: world.v1, vehicleId: vehicle.id, driverId: world.drivers.a, filledAt: at("2026-11-10T12:00:00"), litres: "50.00", totalCost: "4500.00", source: "manual", status: "approved" });
});

const row = (s: DriverScoreSheet, id: string) => s.rows.find((r) => r.id === id);

describe("driver scores", () => {
  it("adds up one driver's month", async () => {
    const r = await as.adminA.call<DriverScoreSheet>("GET", MONTH);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
    expect(row(r.data, world.drivers.a)).toMatchObject({ trips: 1, km: 200, onTimePct: 100, overspeed: 2, harshBraking: 1, idleMinutes: 10, kmPerLitre: 4, daysWorked: 2 });
    expect(row(r.data, world.drivers.a)!.score).toBeGreaterThan(0);
    expect(JSON.stringify(r.data)).not.toContain("4500");
  });

  it("shows no data as null and does not score on attendance alone", async () => {
    const r = await as.adminA.call<DriverScoreSheet>("GET", MONTH);
    expect(row(r.data, world.drivers.v2)).toMatchObject({ trips: 1, onTimePct: null, overspeed: null, harshBraking: null, idleMinutes: null, kmPerLitre: null, score: null });
    expect(row(r.data, world.drivers.b)).toMatchObject({ trips: 0, daysWorked: 0, score: null });
  });

  it("keeps the week to its own trips", async () => {
    const r = await as.adminA.call<DriverScoreSheet>("GET", "/driver-scores?period=week&date=2026-11-20");
    expect(r.data).toMatchObject({ from: "2026-11-16", to: "2026-11-22" });
    expect(row(r.data, world.drivers.a)).toMatchObject({ trips: 0, overspeed: null, score: null });
  });

  it("scopes to the caller's vendor and tenant", async () => {
    const v1 = await as.opsV1.call<DriverScoreSheet>("GET", MONTH);
    expect(v1.status).toBe(200);
    expect(row(v1.data, world.drivers.v2)).toBeUndefined();
    const b = await as.adminB.call<DriverScoreSheet>("GET", MONTH);
    expect(b.data.rows).toEqual([]);
  });

  it("refuses the signed-out, drivers and roles without reports", async () => {
    const { dispatch } = await backend();
    const anonymous = await dispatch(new Request(`http://localhost/api/v1${MONTH}`), ["driver-scores"]);
    expect(anonymous.status).toBe(401);
    expect((await as.driverA.call("GET", MONTH)).status).toBe(403);
    expect((await as.operatorV1.call("GET", MONTH)).status).toBe(403);
  });

  it("downloads the sheet as Excel and audits it", async () => {
    const { dispatch } = await backend();
    const res = await dispatch(new Request("http://localhost/api/v1/driver-scores/export?period=month&date=2026-11-15", { headers: { authorization: `Bearer ${as.adminA.token}` } }), ["driver-scores", "export"]);
    expect(res.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as never);
    const ws = wb.worksheets[0]!;
    const header = ws.getRow(1).values as any[];
    const rows: any[][] = [];
    ws.eachRow((r, i) => i > 1 && rows.push(r.values as any[]));
    const noGps = rows.find((r) => r.includes("Driver 3"))!;
    expect(noGps[header.indexOf("Overspeed")]).toBe("—");
    expect(noGps[header.indexOf("Score (0-100)")]).toBe("—");
    expect(await (await world.db()).collection("audit_logs").countDocuments({ action: "list.exported", "after.list": "driver-scores" })).toBe(1);
  });
});
