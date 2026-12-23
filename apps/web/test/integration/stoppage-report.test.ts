/* eslint-disable @typescript-eslint/no-explicit-any -- tests read loosely typed JSON responses */
import { uuidv7 } from "@vms/domain";
import ExcelJS from "exceljs";
import { beforeAll, describe, expect, it } from "vitest";
import { buildWorld, request, signInAll, type Client, type Who, type World } from "./world";

// The stoppage and distance report: stops with their zone, the summary, export, access and scope.

let world: World;
let c: Record<Who, Client>;
let vehicleId: string;

const T0 = Date.parse("2026-12-10T04:00:00Z");
const query = () => `vehicleId=${vehicleId}&from=2026-12-10&to=2026-12-10`;

beforeAll(async () => {
  world = await buildWorld();
  c = await signInAll(world);
  const r = await c.adminA.call("POST", "/vehicles", { registrationNumber: "TN01ST1001", vendorId: world.v1, vehicleType: "hcv" });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  vehicleId = r.data.id as string;
  const db = await world.db();
  // [minute, km north, speed]: drive, stand 20 min in the yard, drive on
  const track: [number, number, number][] = [[0, 0, 40], [5, 3, 0], [15, 3, 0], [25, 4, 30], [30, 7, 40]];
  await db.collection("telemetry_points").insertMany(
    track.map(([min, km, speedKph]) => {
      const ts = new Date(T0 + min * 60_000);
      return { _id: `${vehicleId}:${ts.toISOString()}`, tenantId: world.tenantA, vendorId: world.v1, vehicleId, deviceId: null, ts, latitude: 11 + km / 111.195, longitude: 78, speedKph, ignition: true, quality: "ok" };
    }) as never[],
  );
  await db.collection("geofences").insertOne({ _id: uuidv7(), tenantId: world.tenantA, vendorId: null, name: "Karur yard", shape: "circle", centerLat: 11 + 3 / 111.195, centerLng: 78, radiusM: 300, status: "active", deletedAt: null } as never);
});

describe("stoppage and distance report", () => {
  it("lists the stops with their zone under the summary", async () => {
    const r = await c.adminA.call("GET", `/reports/stoppage?${query()}`);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const value = (label: string) => r.data.rows.find((x: any) => x.label === label);
    expect(value("Number of stops").duration).toBe("1");
    expect(value("Total stopped time").duration).toBe("20 min");
    expect(value("Longest stop")).toMatchObject({ duration: "20 min", place: "Karur yard" });
    expect(value("Distance driven").duration).toBe("7.0 km");
    expect(value("Running time").duration).toBe("10 min");
    expect(value("Idle time (engine on)").duration).toBe("20 min");
    expect(value("1")).toMatchObject({ from: "2026-12-10T04:05:00.000Z", to: "2026-12-10T04:25:00.000Z", duration: "20 min", place: "Karur yard" });
  });

  it("downloads as Excel", async () => {
    const { dispatch } = await import("@/server/core/router");
    const url = new URL(`http://localhost/api/v1/reports/stoppage/export?${query()}&format=xlsx`);
    const res = await dispatch(new Request(url, { headers: { authorization: `Bearer ${c.adminA.token}`, "x-forwarded-for": "10.0.0.1" } }), ["reports", "stoppage", "export"]);
    expect(res.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    const text = JSON.stringify(wb.worksheets[0]!.getSheetValues());
    expect(text).toContain("TN01ST1001");
    expect(text).toContain("Karur yard");
  });

  it("is empty for dates without GPS points", async () => {
    const r = await c.adminA.call("GET", `/reports/stoppage?vehicleId=${vehicleId}&from=2026-11-01&to=2026-11-02`);
    expect(r.status).toBe(200);
    expect(r.data.rows).toEqual([]);
  });

  it("needs a vehicle, a period of at most 31 days, a session and the permissions, within the tenant", async () => {
    expect((await c.adminA.call("GET", "/reports/stoppage")).status).toBe(422);
    expect((await c.adminA.call("GET", `/reports/stoppage?vehicleId=${vehicleId}&from=2026-11-01&to=2026-12-10`)).status).toBe(422);
    expect((await request(null, "GET", `/reports/stoppage?${query()}`)).status).toBe(401);
    expect((await c.driverA.call("GET", `/reports/stoppage?${query()}`)).status).toBe(403);
    expect((await c.adminB.call("GET", `/reports/stoppage?${query()}`)).status).toBe(404);
  });
});
