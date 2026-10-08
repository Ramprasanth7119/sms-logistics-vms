import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { expect } from "vitest";
import { TELEMETRY_QUEUE, type TelemetryJob, TelemetryProcessor } from "../src/modules/tracking/telemetry.service";
import { API, bearer, seeds, type Session, type TestApp } from "./helpers";

let serial = 0;
const letters = () => String.fromCharCode(65 + Math.floor(Math.random() * 26), 65 + Math.floor(Math.random() * 26));
const unique = () => `${Date.now()}`.slice(-6) + String(serial++).padStart(2, "0");

/** A valid 15-digit IMEI (Luhn check digit). */
export function imei(): string {
  const body = `35${unique()}${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`.slice(0, 14);
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    let d = Number(body[13 - i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return body + String((10 - (sum % 10)) % 10);
}

export function fleetApi(t: TestApp, tenant: "a" | "b") {
  const post = (s: Session, path: string, body: object = {}) => t.http().post(`${API}${path}`).set(bearer(s)).send(body);
  const vendorId = (key: "MRF" | "MILK" | "APOLLO") => seeds()[tenant].vendorIds[key]!;
  return {
    vendorId,
    async vehicle(s: Session, vendor: "MRF" | "MILK" | "APOLLO" = "MRF") {
      const u = unique();
      const res = await post(s, "/vehicles", { registrationNumber: `KA05${letters()}${u.slice(-4)}`, vendorId: vendorId(vendor), vehicleType: "hcv", odometerKm: "10000.0" });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body as { id: string; registrationNumber: string; version: number };
    },
    async driver(s: Session, vendor: "MRF" | "MILK" | "APOLLO" = "MRF") {
      const u = unique();
      const res = await post(s, "/drivers", {
        vendorId: vendorId(vendor),
        code: `T-${u}`,
        name: `Trip Driver ${u}`,
        phone: `+9197${u.padStart(8, "3").slice(-8)}`,
        licenseNumber: `KA01${u}0001`,
        licenseExpiry: "2031-01-01",
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body as { id: string; name: string };
    },
    /** A vehicle with its own driver assigned. */
    async crewed(s: Session, vendor: "MRF" | "MILK" | "APOLLO" = "MRF") {
      const vehicle = await this.vehicle(s, vendor);
      const driver = await this.driver(s, vendor);
      const assigned = await post(s, `/vehicles/${vehicle.id}/driver`, { driverId: driver.id });
      expect(assigned.status).toBe(200);
      return { vehicle, driver };
    },
    /** Install a new GPS device; returns its IMEI. */
    async gps(s: Session, vehicleId: string) {
      const identifier = imei();
      const device = await post(s, "/devices", { kind: "gps", provider: "testgps", identifier });
      expect(device.status, JSON.stringify(device.body)).toBe(201);
      expect((await post(s, `/devices/${device.body.id}/install`, { vehicleId })).status).toBe(200);
      return identifier;
    },
  };
}

/**
 * Process every queued telemetry batch now (tests run without the worker's consumer).
 * Test files share the queue: a lock makes a drain wait while another file is still
 * processing a batch it took, which may be this file's.
 */
export async function drainTelemetry(t: TestApp): Promise<void> {
  const connection = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
  const queue = new Queue<TelemetryJob>(TELEMETRY_QUEUE, { connection, prefix: "vms:bull" });
  const lock = "vms:test:telemetry-drain";
  while ((await connection.set(lock, "1", "PX", 30_000, "NX")) !== "OK") await new Promise((r) => setTimeout(r, 20));
  try {
    const processor = t.app.get(TelemetryProcessor);
    for (;;) {
      const jobs = await queue.getJobs(["waiting", "prioritized", "delayed"]);
      if (!jobs.length) break;
      for (const job of jobs) {
        await job.remove().catch(() => undefined);
        await processor.process(job.data);
      }
    }
  } finally {
    await connection.del(lock);
    await queue.close();
    connection.disconnect();
  }
}
