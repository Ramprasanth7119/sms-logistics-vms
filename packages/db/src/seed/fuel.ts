import { uuidv7 } from "@vms/domain";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Database } from "../client";
import { deviceAssignments, fuelEvents, fuelTransactions, suppliers, trips, vehicles } from "../schema";

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (min: number, max: number) => Math.floor(next() * (max - min + 1)) + min, pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!, chance: (p: number) => next() < p };
}

const KMPL: Record<string, number> = { lcv: 10, icv: 6.5, hcv: 4, trailer: 3.2, container: 3.5, tanker: 3.5, reefer: 3.5, tipper: 3.5, car: 14, bus: 5, other: 5 };
const STATIONS = ["IOCL Poonamallee", "BPCL Sriperumbudur", "HPCL Chakan", "IOCL Hadapsar", "Shell Peenya", "BPCL Hosur Road", "HPCL Edappally", "Reliance Vashi"];

export interface FuelSeedResult {
  created: boolean;
  transactions: number;
  events: number;
}

/**
 * Fuel fills that follow each vehicle's completed trips (a fill every 350–650 km at the vehicle
 * type's mileage, a few poor performers), sensor refills matched to most fills, and some open
 * anomalies: night-time drops, refills without a bill, a bill without a refill. Idempotent.
 */
export async function seedFuel(db: Database, tenantId: string, now = new Date()): Promise<FuelSeedResult> {
  const existing = (await db.select({ n: sql<number>`count(*)::int` }).from(fuelTransactions).where(eq(fuelTransactions.tenantId, tenantId)))[0];
  if ((existing?.n ?? 0) > 0) return { created: false, transactions: existing!.n, events: 0 };
  const r = rng([...tenantId].reduce((h, c) => (Math.imul(h, 37) + c.charCodeAt(0)) >>> 0, 5050));

  return db.transaction(async (tx) => {
    const fleet = await tx.select({ id: vehicles.id, vendorId: vehicles.vendorId, type: vehicles.vehicleType, tank: vehicles.tankCapacityLitres }).from(vehicles).where(eq(vehicles.tenantId, tenantId));
    const sensors = new Set(
      (await tx.select({ vehicleId: deviceAssignments.vehicleId }).from(deviceAssignments).where(and(eq(deviceAssignments.tenantId, tenantId), eq(deviceAssignments.deviceKind, "fuel_sensor"), sql`${deviceAssignments.endsAt} is null`))).map((d) => d.vehicleId),
    );
    const station = (await tx.select({ id: suppliers.id }).from(suppliers).where(and(eq(suppliers.tenantId, tenantId), sql`'fuel_station' = any(${suppliers.types})`)).limit(1))[0]?.id ?? null;
    const done = await tx
      .select({ id: trips.id, vehicleId: trips.vehicleId, driverId: trips.driverId, vendorId: trips.vendorId, km: trips.actualDistanceKm, end: trips.completedAt, odo: trips.endOdometerKm })
      .from(trips)
      .where(and(eq(trips.tenantId, tenantId), eq(trips.status, "completed")))
      .orderBy(asc(trips.completedAt));

    const txRows: (typeof fuelTransactions.$inferInsert)[] = [];
    const eventRows: (typeof fuelEvents.$inferInsert)[] = [];
    const poor = new Set(fleet.filter(() => r.chance(0.06)).map((v) => v.id));
    for (const v of fleet) {
      const mine = done.filter((t) => t.vehicleId === v.id && t.km && t.end);
      const kmpl = (KMPL[v.type] ?? 4) * (poor.has(v.id) ? 0.62 : 0.9 + r.next() * 0.2);
      const tank = Number(v.tank ?? 300);
      let since = 0;
      let threshold = r.int(350, 650);
      for (const t of mine) {
        since += Number(t.km);
        if (since < threshold) continue;
        const litres = Math.min(tank * 0.95, since / kmpl);
        const price = 89 + r.next() * 6;
        const at = new Date(t.end!.getTime() + r.int(10, 50) * 60_000);
        const recent = now.getTime() - at.getTime() < 12 * 3600_000;
        const id = uuidv7();
        let eventId: string | null = null;
        if (sensors.has(v.id) && r.chance(0.9)) {
          eventId = uuidv7();
          const before = r.int(25, 70);
          eventRows.push({
            id: eventId,
            tenantId,
            vendorId: v.vendorId,
            vehicleId: v.id,
            type: "refill",
            detectedAt: new Date(at.getTime() - r.int(2, 15) * 60_000),
            litresBefore: before.toFixed(1),
            litresAfter: (before + litres * (0.95 + r.next() * 0.08)).toFixed(1),
            deltaLitres: (litres * (0.95 + r.next() * 0.08)).toFixed(1),
            stationary: true,
            transactionId: id,
            status: "matched",
          });
        }
        txRows.push({
          id,
          tenantId,
          vendorId: v.vendorId,
          vehicleId: v.id,
          driverId: t.driverId,
          tripId: t.id,
          filledAt: at,
          litres: litres.toFixed(2),
          pricePerLitre: price.toFixed(2),
          totalCost: (litres * price).toFixed(2),
          stationName: r.pick(STATIONS),
          supplierId: station,
          odometerKm: t.odo,
          fullTank: true,
          paymentMode: r.pick(["fleet_card", "fleet_card", "fleet_card", "cash", "upi"] as const),
          billNumber: `B${r.int(100000, 999999)}`,
          source: r.chance(0.6) ? "bill" : "manual",
          status: recent && r.chance(0.35) ? "pending" : "approved",
          approvedAt: recent ? null : at,
          flags: [],
          fuelEventId: eventId,
        });
        since = 0;
        threshold = r.int(350, 650);
      }
    }

    // Open anomalies to investigate.
    const sensorFleet = fleet.filter((v) => sensors.has(v.id));
    const anomaly = (type: "drop" | "refill_without_bill" | "bill_without_refill", hoursAgo: number, litres: number) => {
      const v = r.pick(sensorFleet.length ? sensorFleet : fleet);
      const before = type === "drop" ? r.int(150, 260) : r.int(30, 80);
      eventRows.push({
        id: uuidv7(),
        tenantId,
        vendorId: v.vendorId,
        vehicleId: v.id,
        type,
        detectedAt: new Date(now.getTime() - hoursAgo * 3600_000),
        litresBefore: type === "bill_without_refill" ? null : before.toFixed(1),
        litresAfter: type === "bill_without_refill" ? null : (type === "drop" ? before - litres : before + litres).toFixed(1),
        deltaLitres: (type === "drop" ? -litres : litres).toFixed(1),
        stationary: type === "drop" ? true : null,
        latitude: 13.05 + r.next() * 0.2,
        longitude: 80.1 + r.next() * 0.2,
        status: "open",
        details: type === "drop" ? { note: "Drop while parked overnight" } : {},
      });
    };
    anomaly("drop", 9, 48);
    anomaly("drop", 30, 62);
    anomaly("drop", 75, 35);
    anomaly("refill_without_bill", 14, 120);
    anomaly("refill_without_bill", 50, 95);
    anomaly("bill_without_refill", 20, 140);

    for (let i = 0; i < txRows.length; i += 400) await tx.insert(fuelTransactions).values(txRows.slice(i, i + 400));
    for (let i = 0; i < eventRows.length; i += 400) await tx.insert(fuelEvents).values(eventRows.slice(i, i + 400));
    await tx.execute(sql`select sync_compact(interval '90 days')`);
    return { created: true, transactions: txRows.length, events: eventRows.length };
  });
}
