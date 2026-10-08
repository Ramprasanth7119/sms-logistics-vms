import { createHash } from "node:crypto";
import { alongPath, haversineKm, type LatLng, ROAD_FACTOR, tripIncome, uuidv7 } from "@vms/domain";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "../client";
import {
  branches,
  customerSites,
  customers,
  deviceAssignments,
  devices,
  geofenceEvents,
  geofences,
  gpsAccounts,
  telemetryPoints,
  tenantCounters,
  tripEvents,
  tripSegments,
  tripStops,
  trips,
  vehicleDriverAssignments,
  vehicleStates,
  vehicles,
  vendors,
} from "../schema";

/** Deterministic PRNG (mulberry32), seeded per tenant. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => Math.floor(next() * (max - min + 1)) + min,
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    chance: (p: number) => next() < p,
  };
}

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** India Standard Time: trips are planned in local working hours. */
const IST_OFFSET = 5.5 * HOUR;

interface Place {
  name: string;
  lat: number;
  lng: number;
  /** Matches a seeded customer site (stop linked to the site). */
  site?: string;
}

const P = {
  sriperumbudur: { name: "MRF Plant, Sriperumbudur", lat: 12.9675, lng: 79.942 },
  ennore: { name: "Ennore Port Gate", lat: 13.2335, lng: 80.3255, site: "Ennore Port Gate" },
  ambattur: { name: "Ambattur Plant", lat: 13.1143, lng: 80.1548, site: "Ambattur Plant" },
  vellore: { name: "Vellore DC", lat: 12.9165, lng: 79.1325 },
  kanchipuram: { name: "Kanchipuram Depot", lat: 12.8342, lng: 79.7036 },
  tiruppur: { name: "Tiruppur Unit", lat: 11.1085, lng: 77.3411, site: "Tiruppur Unit" },
  chakan: { name: "Chakan Chilling Centre", lat: 18.7606, lng: 73.8636, site: "Chakan Chilling Centre" },
  hadapsar: { name: "Hadapsar Depot", lat: 18.5089, lng: 73.926, site: "Hadapsar Depot" },
  vashi: { name: "Vashi APMC Market", lat: 19.0771, lng: 73.001 },
  nashik: { name: "Nashik Dairy Hub", lat: 19.9975, lng: 73.7898 },
  peenya: { name: "Peenya Pharma Warehouse", lat: 13.0285, lng: 77.5197 },
  ecity: { name: "Electronic City", lat: 12.8399, lng: 77.677, site: "Electronic City" },
  hosurRoad: { name: "Hosur Road DC", lat: 12.9081, lng: 77.6476, site: "Hosur Road DC" },
  mysuru: { name: "Mysuru Distribution Centre", lat: 12.2958, lng: 76.6394 },
  willingdon: { name: "Willingdon Island", lat: 9.9658, lng: 76.2649, site: "Willingdon Island" },
  thrissur: { name: "Thrissur Market Yard", lat: 10.5276, lng: 76.2144 },
  coimbatore: { name: "Coimbatore Spice Hub", lat: 11.0168, lng: 76.9558 },
} satisfies Record<string, Place>;

interface Lane {
  from: Place;
  to: Place;
  via?: Place;
  customer: string;
  cargo: string;
  /** per_km rate (INR) or fixed amount. */
  rate: { type: "per_km" | "fixed" | "per_tonne"; amount: number };
  weight: [number, number];
}

interface VendorPlan {
  code: string;
  branch: string;
  /** Trips per vehicle per working day (specification 18). */
  tripsPerDay: [number, number];
  /** Share of days the vehicle works at all. */
  activeShare: number;
  depot: Place;
  lanes: Lane[];
}

const PLANS: VendorPlan[] = [
  {
    code: "MRF",
    branch: "CHN",
    tripsPerDay: [2, 3],
    activeShare: 0.92,
    depot: { name: "Chennai Depot", lat: 13.0827, lng: 80.2707 },
    lanes: [
      { from: P.sriperumbudur, to: P.ennore, customer: "CAF", cargo: "Export tyres (radial)", rate: { type: "per_km", amount: 46 }, weight: [18, 26] },
      { from: P.sriperumbudur, to: P.ambattur, customer: "CAF", cargo: "Truck tyres", rate: { type: "fixed", amount: 4800 }, weight: [12, 20] },
      { from: P.sriperumbudur, to: P.vellore, customer: "CAF", cargo: "Tyres and tubes", rate: { type: "per_km", amount: 44 }, weight: [14, 22] },
      { from: P.sriperumbudur, to: P.kanchipuram, customer: "CAF", cargo: "Two-wheeler tyres", rate: { type: "fixed", amount: 3900 }, weight: [6, 12] },
    ],
  },
  {
    code: "MILK",
    branch: "PNQ",
    tripsPerDay: [1, 2],
    activeShare: 0.95,
    depot: { name: "Pune Depot", lat: 18.5204, lng: 73.8567 },
    lanes: [
      { from: P.chakan, to: P.hadapsar, customer: "DDC", cargo: "Chilled milk (bulk)", rate: { type: "per_km", amount: 52 }, weight: [8, 12] },
      { from: P.chakan, to: P.vashi, customer: "DDC", cargo: "Milk and curd", rate: { type: "per_km", amount: 49 }, weight: [8, 12] },
      { from: P.chakan, to: P.nashik, via: P.hadapsar, customer: "DDC", cargo: "Milk powder", rate: { type: "per_tonne", amount: 1650 }, weight: [9, 14] },
    ],
  },
  {
    code: "APOLLO",
    branch: "BLR",
    tripsPerDay: [0, 2],
    activeShare: 0.85,
    depot: { name: "Bengaluru Depot", lat: 12.9716, lng: 77.5946 },
    lanes: [
      { from: P.peenya, to: P.ecity, customer: "GCE", cargo: "Pharma cartons (cold chain)", rate: { type: "fixed", amount: 5200 }, weight: [3, 8] },
      { from: P.peenya, to: P.hosurRoad, customer: "GCE", cargo: "Medical supplies", rate: { type: "fixed", amount: 4300 }, weight: [3, 7] },
      { from: P.peenya, to: P.mysuru, customer: "GCE", cargo: "Pharma stock transfer", rate: { type: "per_km", amount: 41 }, weight: [5, 10] },
    ],
  },
  {
    code: "STOBIN",
    branch: "COK",
    tripsPerDay: [0, 1],
    activeShare: 0.35,
    depot: { name: "Kochi Depot", lat: 9.9312, lng: 76.2673 },
    lanes: [
      { from: P.willingdon, to: P.thrissur, customer: "MSE", cargo: "Pepper and cardamom", rate: { type: "per_km", amount: 39 }, weight: [6, 12] },
      { from: P.willingdon, to: P.coimbatore, customer: "MSE", cargo: "Spice exports", rate: { type: "per_km", amount: 43 }, weight: [8, 14] },
    ],
  },
];

const BRANCH_DEPOTS: Record<string, LatLng> = {
  MUM: { lat: 19.076, lng: 72.8777 },
  CHN: { lat: 13.0827, lng: 80.2707 },
  PNQ: { lat: 18.5204, lng: 73.8567 },
  BLR: { lat: 12.9716, lng: 77.5946 },
  COK: { lat: 9.9312, lng: 76.2673 },
};

/** Road distance estimate in km (straight line × road factor), one decimal. */
function roadKm(points: LatLng[]): number {
  let km = 0;
  for (let i = 1; i < points.length; i++) km += haversineKm(points[i - 1]!, points[i]!);
  return Math.round(km * ROAD_FACTOR * 10) / 10;
}

/** A plausible road path: straight legs with gentle bends every few kilometres. */
function roadPath(points: LatLng[], r: ReturnType<typeof rng>): LatLng[] {
  const out: LatLng[] = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const steps = Math.max(2, Math.round(haversineKm(a, b) / 4));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const bend = Math.sin(t * Math.PI) * 0.012 * (r.next() - 0.5);
      out.push({ lat: a.lat + (b.lat - a.lat) * t + bend, lng: a.lng + (b.lng - a.lng) * t - bend });
    }
    out.push(b);
  }
  return out;
}

export interface TrackingSeedOptions {
  now?: Date;
  /** Days of trip history before today. */
  historyDays?: number;
  /** Token of the simulator's GPS account (the webhook authenticates with it). */
  simulatorToken: string;
}

export interface TrackingSeedResult {
  created: boolean;
  trips: number;
  running: number;
  geofences: number;
  positions: number;
}

/** Trips, geofences, GPS account, live positions and recent tracks for the demo tenant. Idempotent. */
export async function seedTracking(db: Database, tenantId: string, options: TrackingSeedOptions): Promise<TrackingSeedResult> {
  const now = options.now ?? new Date();
  const historyDays = options.historyDays ?? 14;
  const existing = (await db.select({ n: sql<number>`count(*)::int` }).from(trips).where(eq(trips.tenantId, tenantId)))[0];
  if ((existing?.n ?? 0) > 0) return { created: false, trips: existing!.n, running: 0, geofences: 0, positions: 0 };

  const r = rng([...tenantId].reduce((h, c) => (Math.imul(h, 33) + c.charCodeAt(0)) >>> 0, 4040));
  const result: TrackingSeedResult = { created: true, trips: 0, running: 0, geofences: 0, positions: 0 };

  return db.transaction(async (tx) => {
    // ── GPS account for the simulator ──
    await tx.insert(gpsAccounts).values({
      id: uuidv7(),
      tenantId,
      provider: "mockgps",
      name: "VMS simulator",
      tokenHash: createHash("sha256").update(options.simulatorToken).digest("hex"),
      tokenHint: options.simulatorToken.slice(-4),
      lastSeenAt: now,
    });

    // ── Geofences ──
    const vendorRows = await tx.select({ id: vendors.id, code: vendors.code }).from(vendors).where(eq(vendors.tenantId, tenantId));
    const vendorOf = (code: string) => vendorRows.find((v) => v.code === code)?.id ?? null;
    const branchRows = await tx.select({ id: branches.id, code: branches.code, name: branches.name }).from(branches).where(eq(branches.tenantId, tenantId));
    const siteRows = await tx
      .select({ id: customerSites.id, name: customerSites.name, lat: customerSites.latitude, lng: customerSites.longitude })
      .from(customerSites)
      .where(eq(customerSites.tenantId, tenantId));
    const customerRows = await tx.select({ id: customers.id, code: customers.code }).from(customers).where(eq(customers.tenantId, tenantId));

    const fences: { id: string; lat: number; lng: number; radius: number; vendorId: string | null; kind: string }[] = [];
    const circle = async (f: { name: string; kind: string; lat: number; lng: number; radius: number; vendorId?: string | null; siteId?: string | null; branchId?: string | null; dwell?: number | null }) => {
      const id = uuidv7();
      await tx.insert(geofences).values({
        id,
        tenantId,
        vendorId: f.vendorId ?? null,
        name: f.name,
        kind: f.kind,
        shape: "circle",
        centerLat: f.lat,
        centerLng: f.lng,
        radiusM: f.radius,
        area: sql`ST_Buffer(ST_SetSRID(ST_MakePoint(${f.lng}, ${f.lat}), 4326)::geography, ${f.radius}, 'quad_segs=16')` as unknown as string,
        customerSiteId: f.siteId ?? null,
        branchId: f.branchId ?? null,
        dwellMinutes: f.dwell ?? null,
        restricted: false,
      });
      fences.push({ id, lat: f.lat, lng: f.lng, radius: f.radius, vendorId: f.vendorId ?? null, kind: f.kind });
      result.geofences++;
      return id;
    };
    for (const b of branchRows) {
      const at = BRANCH_DEPOTS[b.code];
      if (at) await circle({ name: `${b.name} depot`, kind: "depot", lat: at.lat, lng: at.lng, radius: 600, branchId: b.id, dwell: 240 });
    }
    for (const s of siteRows) if (s.lat !== null && s.lng !== null) await circle({ name: s.name, kind: "customer_site", lat: s.lat, lng: s.lng, radius: 400, siteId: s.id, dwell: 120 });
    await circle({ name: P.sriperumbudur.name, kind: "pickup", lat: P.sriperumbudur.lat, lng: P.sriperumbudur.lng, radius: 700, vendorId: vendorOf("MRF") });
    await circle({ name: P.peenya.name, kind: "pickup", lat: P.peenya.lat, lng: P.peenya.lng, radius: 500, vendorId: vendorOf("APOLLO") });
    await circle({ name: "IOCL Fuel Station, Poonamallee", kind: "fuel_station", lat: 13.0473, lng: 80.0945, radius: 150 });
    // A tenant-wide restricted zone (e.g. heavy vehicles barred from the city centre in daytime).
    const ring: [number, number][] = [
      [80.268, 13.08],
      [80.292, 13.08],
      [80.292, 13.105],
      [80.268, 13.105],
      [80.268, 13.08],
    ];
    await tx.insert(geofences).values({
      id: uuidv7(),
      tenantId,
      name: "George Town no-entry zone",
      kind: "restricted",
      shape: "polygon",
      centerLat: 13.0925,
      centerLng: 80.28,
      polygon: ring,
      area: sql`ST_GeogFromText(${`POLYGON((${ring.map(([x, y]) => `${x} ${y}`).join(", ")}))`})` as unknown as string,
      restricted: true,
      notes: "Heavy vehicles not permitted 08:00–22:00.",
    });
    result.geofences++;

    // ── Vehicles that can run trips: active, with a driver ──
    const fleet = await tx
      .select({ id: vehicles.id, vendorId: vehicles.vendorId, branchId: vehicles.branchId, odometer: vehicles.odometerKm, driverId: vehicleDriverAssignments.driverId })
      .from(vehicles)
      .innerJoin(vehicleDriverAssignments, and(eq(vehicleDriverAssignments.vehicleId, vehicles.id), isNull(vehicleDriverAssignments.endsAt)))
      .where(and(eq(vehicles.tenantId, tenantId), eq(vehicles.lifecycleStatus, "active"), inArray(vehicles.operationalStatus, ["available", "assigned"])))
      .orderBy(vehicles.registrationNumber);
    const gpsDevices = await tx
      .select({ vehicleId: deviceAssignments.vehicleId, deviceId: devices.id })
      .from(deviceAssignments)
      .innerJoin(devices, eq(devices.id, deviceAssignments.deviceId))
      .where(and(eq(deviceAssignments.tenantId, tenantId), eq(deviceAssignments.deviceKind, "gps"), isNull(deviceAssignments.endsAt)));
    const deviceOf = (vehicleId: string) => gpsDevices.find((d) => d.vehicleId === vehicleId)?.deviceId ?? null;

    // ── Trips ──
    const todayIst = Math.floor((now.getTime() + IST_OFFSET) / DAY) * DAY - IST_OFFSET; // local midnight, as UTC
    const tripRows: (typeof trips.$inferInsert)[] = [];
    const stopRows: (typeof tripStops.$inferInsert)[] = [];
    const segmentRows: (typeof tripSegments.$inferInsert)[] = [];
    const eventRows: (typeof tripEvents.$inferInsert)[] = [];
    const fenceEventRows: (typeof geofenceEvents.$inferInsert)[] = [];
    const points: (typeof telemetryPoints.$inferInsert)[] = [];
    const states = new Map<string, typeof vehicleStates.$inferInsert>();
    const onTrip = new Set<string>();
    let seq = 0;
    const year = now.getUTCFullYear();

    for (const plan of PLANS) {
      const vendorId = vendorOf(plan.code);
      if (!vendorId) continue;
      const branchId = branchRows.find((b) => b.code === plan.branch)?.id ?? null;
      const mine = fleet.filter((v) => v.vendorId === vendorId);
      for (const vehicle of mine) {
        let lastPlace: Place = plan.depot;
        for (let day = -historyDays; day <= 1; day++) {
          if (!r.chance(plan.activeShare)) continue;
          const count = r.int(plan.tripsPerDay[0], plan.tripsPerDay[1]);
          let clock = todayIst + day * DAY + (6 + r.next() * 2) * HOUR; // first departure 06:00–08:00
          // Today, part of the fleet is already out whatever the time, so the live view has traffic.
          if (day === 0 && r.chance(0.45)) clock = now.getTime() - r.int(20, 200) * MIN;
          for (let k = 0; k < count; k++) {
            const lane = r.pick(plan.lanes);
            const path = [lane.from, ...(lane.via ? [lane.via] : []), lane.to];
            const km = roadKm(path);
            const plannedDep = new Date(clock);
            const plannedMinutes = (km / 38) * 60 + 45; // average speed plus loading
            const plannedArr = new Date(clock + plannedMinutes * MIN);
            const actualDep = new Date(plannedDep.getTime() + r.int(-10, 40) * MIN);
            const lateness = r.chance(0.22) ? r.int(35, 140) : r.int(-25, 25);
            const actualArr = new Date(actualDep.getTime() + (plannedMinutes + lateness) * MIN);
            clock = actualArr.getTime() + (60 + r.int(0, 60)) * MIN; // unload, then the next trip
            if (clock > todayIst + (day + 1) * DAY - 2 * HOUR && k < count - 1) break;

            const id = uuidv7();
            seq++;
            const weight = (lane.weight[0] + r.next() * (lane.weight[1] - lane.weight[0])).toFixed(2);
            const customerId = customerRows.find((c) => c.code === lane.customer)?.id ?? null;
            const rateAmount = lane.rate.amount.toFixed(2);
            const estimated = km.toFixed(1);
            const base = {
              id,
              tenantId,
              vendorId,
              branchId,
              code: `TRP-${year}-${String(seq).padStart(6, "0")}`,
              lrNumber: `LR-${plan.branch}-${String(100000 + seq)}`,
              ewayBillNumber: km > 50 ? String(r.int(100000, 999999)) + String(r.int(100000, 999999)) : null,
              customerId,
              vehicleId: vehicle.id,
              driverId: vehicle.driverId,
              plannedDepartureAt: plannedDep,
              expectedArrivalAt: plannedArr,
              cargoDescription: lane.cargo,
              cargoWeightTonnes: weight,
              packages: r.int(20, 400),
              estimatedDistanceKm: estimated,
              rateType: lane.rate.type,
              rateAmount,
              currency: "INR",
              createdAt: new Date(plannedDep.getTime() - r.int(6, 48) * HOUR),
            };
            const event = (type: string, at: Date, payload: Record<string, unknown> = {}, source: "user" | "gps" | "system" = "user") =>
              eventRows.push({ id: uuidv7(), tenantId, vendorId, tripId: id, type, at, source, actorName: source === "user" ? "Operations desk" : null, payload: { code: base.code, ...payload } });
            const stops = path.map((p, i) => ({
              id: uuidv7(),
              tenantId,
              vendorId,
              tripId: id,
              seq: i,
              kind: i === 0 ? "pickup" : i === path.length - 1 ? "drop" : "waypoint",
              name: p.name,
              latitude: p.lat,
              longitude: p.lng,
              customerSiteId: "site" in p && p.site ? (siteRows.find((s) => s.name === p.site)?.id ?? null) : null,
              radiusM: 500,
              plannedAt: i === 0 ? plannedDep : i === path.length - 1 ? plannedArr : null,
            }));
            event("created", base.createdAt, { status: "scheduled" });
            event("assign", new Date(base.createdAt.getTime() + 20 * MIN), { vehicleId: vehicle.id, driverId: vehicle.driverId });

            const nowMs = now.getTime();
            if (actualArr.getTime() <= nowMs - 30 * MIN && r.chance(0.97)) {
              // Done: completed (rarely aborted).
              const aborted = r.chance(0.01);
              const distance = (km * (0.97 + r.next() * 0.1)).toFixed(1);
              const startOdo = Number(vehicle.odometer ?? 50000);
              tripRows.push({
                ...base,
                status: aborted ? "aborted" : "completed",
                dispatchedAt: new Date(actualDep.getTime() - 15 * MIN),
                startedAt: actualDep,
                arrivedAt: aborted ? null : actualArr,
                completedAt: aborted ? null : new Date(actualArr.getTime() + r.int(20, 50) * MIN),
                cancelledAt: aborted ? actualArr : null,
                closeReason: aborted ? "Vehicle breakdown, cargo transferred" : null,
                actualDistanceKm: distance,
                distanceSource: "odometer",
                startOdometerKm: startOdo.toFixed(1),
                endOdometerKm: (startOdo + Number(distance)).toFixed(1),
                incomeAmount: tripIncome(lane.rate.type, rateAmount, distance, weight),
              });
              stopRows.push(
                ...stops.map((s, i) => ({
                  ...s,
                  arrivedAt: i === 0 ? new Date(actualDep.getTime() - 40 * MIN) : aborted ? null : new Date(actualDep.getTime() + ((actualArr.getTime() - actualDep.getTime()) * i) / (stops.length - 1)),
                  departedAt: i === stops.length - 1 ? (aborted ? null : new Date(actualArr.getTime() + 30 * MIN)) : new Date(actualDep.getTime() + ((actualArr.getTime() - actualDep.getTime()) * i) / (stops.length - 1)),
                  arrivalSource: i === 0 ? "manual" : "gps",
                })),
              );
              segmentRows.push({
                id: uuidv7(),
                tenantId,
                vendorId,
                tripId: id,
                vehicleId: vehicle.id,
                driverId: vehicle.driverId,
                startsAt: actualDep,
                endsAt: aborted ? actualArr : new Date(actualArr.getTime() + 30 * MIN),
                startOdometerKm: startOdo.toFixed(1),
                endOdometerKm: (startOdo + Number(distance)).toFixed(1),
                endReason: aborted ? "Trip aborted" : "Trip completed",
              });
              event("dispatch", new Date(actualDep.getTime() - 15 * MIN));
              event("start", actualDep, { from: "dispatched", to: "running" });
              if (aborted) event("abort", actualArr, { reason: "Vehicle breakdown, cargo transferred" });
              else {
                event("arrive", actualArr, { detectedBy: "reached drop", stop: lane.to.name }, "gps");
                event("complete", new Date(actualArr.getTime() + 35 * MIN), { from: "arrived", to: "completed" });
              }
              if (day === 0) {
                const fence = fences.find((f) => haversineKm(f, lane.to) * 1000 < f.radius);
                if (fence) fenceEventRows.push({ id: uuidv7(), tenantId, vendorId, geofenceId: fence.id, vehicleId: vehicle.id, tripId: id, type: "enter", at: actualArr, latitude: lane.to.lat, longitude: lane.to.lng });
              }
              lastPlace = aborted ? lastPlace : lane.to;
            } else if (actualArr.getTime() <= nowMs - 30 * MIN) {
              tripRows.push({ ...base, status: "cancelled", cancelledAt: new Date(plannedDep.getTime() - 2 * HOUR), closeReason: "Customer postponed the load", incomeAmount: null });
              stopRows.push(...stops);
              event("cancel", new Date(plannedDep.getTime() - 2 * HOUR), { reason: "Customer postponed the load" });
            } else if (actualDep.getTime() <= nowMs && !onTrip.has(vehicle.id)) {
              // Under way now.
              onTrip.add(vehicle.id);
              result.running++;
              const route = roadPath(
                path.map((p) => ({ lat: p.lat, lng: p.lng })),
                r,
              );
              const totalKm = roadKm(path) / ROAD_FACTOR;
              const elapsedH = (nowMs - actualDep.getTime()) / HOUR;
              const speed = 34 + r.next() * 14;
              const travelled = Math.min(totalKm * 0.95, elapsedH * speed * 0.8);
              const startOdo = Number(vehicle.odometer ?? 50000);
              const held = r.chance(0.04);
              tripRows.push({
                ...base,
                status: held ? "on_hold" : "running",
                heldFromStatus: held ? "running" : null,
                closeReason: held ? "Waiting at weighbridge" : null,
                dispatchedAt: new Date(actualDep.getTime() - 15 * MIN),
                startedAt: actualDep,
                startOdometerKm: startOdo.toFixed(1),
                incomeAmount: tripIncome(lane.rate.type, rateAmount, estimated, weight),
              });
              stopRows.push(...stops.map((s, i) => (i === 0 ? { ...s, arrivedAt: new Date(actualDep.getTime() - 40 * MIN), departedAt: actualDep, arrivalSource: "manual" } : s)));
              segmentRows.push({ id: uuidv7(), tenantId, vendorId, tripId: id, vehicleId: vehicle.id, driverId: vehicle.driverId, startsAt: actualDep, startOdometerKm: startOdo.toFixed(1) });
              event("dispatch", new Date(actualDep.getTime() - 15 * MIN));
              event("start", actualDep, { detectedBy: "left pickup" }, "gps");
              if (held) event("hold", new Date(nowMs - 20 * MIN), { reason: "Waiting at weighbridge" });

              // GPS track so far: one position a minute.
              const deviceId = deviceOf(vehicle.id);
              if (deviceId) {
                const minutes = Math.floor((nowMs - actualDep.getTime()) / MIN);
                let last: { point: LatLng; bearing: number } = { point: route[0]!, bearing: 0 };
                for (let m = 0; m <= minutes; m++) {
                  const at = new Date(actualDep.getTime() + m * MIN);
                  const progress = travelled * (m / Math.max(1, minutes));
                  last = alongPath(route, progress);
                  const moving = !held || m < minutes - 20;
                  points.push({
                    tenantId,
                    vendorId,
                    vehicleId: vehicle.id,
                    deviceId,
                    ts: at,
                    receivedAt: new Date(at.getTime() + 2000),
                    latitude: last.point.lat,
                    longitude: last.point.lng,
                    speedKph: moving ? Math.round(speed + (r.next() - 0.5) * 12) : 0,
                    heading: Math.round(last.bearing),
                    ignition: true,
                    odometerKm: (startOdo + progress * ROAD_FACTOR).toFixed(1),
                    fuelLevelPct: Math.round(78 - progress * 0.12),
                    provider: "mockgps",
                    quality: "ok",
                  });
                }
                const overspeed = r.chance(0.08);
                const lastPoint = points[points.length - 1]!;
                states.set(vehicle.id, {
                  vehicleId: vehicle.id,
                  tenantId,
                  vendorId,
                  deviceId,
                  provider: "mockgps",
                  lastAt: lastPoint.ts,
                  receivedAt: lastPoint.receivedAt!,
                  latitude: lastPoint.latitude,
                  longitude: lastPoint.longitude,
                  speedKph: held ? 0 : overspeed ? 92 : lastPoint.speedKph,
                  heading: lastPoint.heading,
                  ignition: true,
                  odometerKm: lastPoint.odometerKm,
                  fuelLevelPct: lastPoint.fuelLevelPct,
                  motion: held ? "idle" : "moving",
                  motionSince: held ? new Date(nowMs - 20 * MIN) : actualDep,
                  connectivity: "online",
                  insideGeofences: {},
                });
              }
              lastPlace = lane.to;
            } else {
              // Upcoming: dispatched (leaving soon), assigned, or scheduled / draft for later.
              const soon = plannedDep.getTime() - nowMs < 2 * HOUR;
              const status = onTrip.has(vehicle.id) ? "assigned" : soon ? r.pick(["dispatched", "assigned"] as const) : day >= 1 && r.chance(0.3) ? "scheduled" : "assigned";
              const unassigned = status === "scheduled";
              tripRows.push({
                ...base,
                status: status === "scheduled" && r.chance(0.15) ? "draft" : status,
                vehicleId: unassigned ? null : vehicle.id,
                driverId: unassigned ? null : vehicle.driverId,
                dispatchedAt: status === "dispatched" ? new Date(nowMs - r.int(5, 40) * MIN) : null,
                incomeAmount: tripIncome(lane.rate.type, rateAmount, estimated, weight),
              });
              stopRows.push(...stops);
              if (status === "dispatched") event("dispatch", new Date(nowMs - 10 * MIN));
              if (status === "dispatched") onTrip.add(vehicle.id);
            }
          }
        }
        // Parked vehicles report from where their last trip ended.
        const deviceId = deviceOf(vehicle.id);
        if (deviceId && !states.has(vehicle.id)) {
          const roll = r.next();
          // Scenarios: most report regularly; some went quiet (stale) or offline.
          const ageMin = roll < 0.05 ? r.int(180, 1800) : roll < 0.1 ? r.int(15, 50) : r.int(0, 4);
          const at = new Date(now.getTime() - ageMin * MIN);
          const jitter = () => (r.next() - 0.5) * 0.002;
          const inside: Record<string, { enteredAt: string }> = {};
          const fence = fences.find((f) => (f.vendorId === null || f.vendorId === vendorId) && haversineKm(f, lastPlace) * 1000 < f.radius);
          if (fence) inside[fence.id] = { enteredAt: new Date(at.getTime() - r.int(30, 600) * MIN).toISOString() };
          states.set(vehicle.id, {
            vehicleId: vehicle.id,
            tenantId,
            vendorId,
            deviceId,
            provider: "mockgps",
            lastAt: at,
            receivedAt: at,
            latitude: lastPlace.lat + jitter(),
            longitude: lastPlace.lng + jitter(),
            speedKph: 0,
            heading: r.int(0, 359),
            ignition: r.chance(0.15),
            odometerKm: vehicle.odometer,
            fuelLevelPct: r.int(18, 95),
            motion: "stopped",
            motionSince: new Date(at.getTime() - r.int(20, 600) * MIN),
            connectivity: ageMin >= 60 ? "offline" : ageMin >= 10 ? "stale" : "online",
            insideGeofences: inside,
          });
          points.push({
            tenantId,
            vendorId,
            vehicleId: vehicle.id,
            deviceId,
            ts: at,
            receivedAt: at,
            latitude: lastPlace.lat,
            longitude: lastPlace.lng,
            speedKph: 0,
            heading: 0,
            ignition: false,
            odometerKm: vehicle.odometer,
            provider: "mockgps",
            quality: "ok",
          });
        }
      }
    }

    // Two trips in the history had a vehicle swap (breakdown on the way).
    const swappable = tripRows.filter((t) => t.status === "completed").slice(0, 400);
    for (const t of [swappable[37], swappable[211]].filter(Boolean) as (typeof trips.$inferInsert)[]) {
      const replacement = fleet.find((v) => v.vendorId === t.vendorId && v.id !== t.vehicleId);
      const segment = segmentRows.find((s) => s.tripId === t.id);
      if (!replacement || !segment || !t.startedAt || !t.arrivedAt) continue;
      const swapAt = new Date((t.startedAt.getTime() + t.arrivedAt.getTime()) / 2);
      const half = (Number(t.actualDistanceKm) / 2).toFixed(1);
      segment.endsAt = swapAt;
      segment.endReason = "Breakdown: clutch failure";
      segment.endOdometerKm = (Number(segment.startOdometerKm) + Number(half)).toFixed(1);
      segmentRows.push({
        id: uuidv7(),
        tenantId,
        vendorId: t.vendorId,
        tripId: t.id!,
        vehicleId: replacement.id,
        driverId: t.driverId,
        startsAt: swapAt,
        endsAt: t.completedAt ?? t.arrivedAt,
        startOdometerKm: Number(replacement.odometer ?? 40000).toFixed(1),
        endOdometerKm: (Number(replacement.odometer ?? 40000) + Number(half)).toFixed(1),
        endReason: "Trip completed",
      });
      t.vehicleId = replacement.id;
      eventRows.push({
        id: uuidv7(),
        tenantId,
        vendorId: t.vendorId,
        tripId: t.id!,
        type: "vehicle_swapped",
        at: swapAt,
        source: "user",
        actorName: "Operations desk",
        payload: { code: t.code, fromVehicleId: segment.vehicleId, toVehicleId: replacement.id, reason: "Breakdown: clutch failure", sentToMaintenance: true },
      });
    }

    const chunks = async <T>(rows: T[], insert: (batch: T[]) => Promise<unknown>) => {
      for (let i = 0; i < rows.length; i += 400) await insert(rows.slice(i, i + 400));
    };
    await chunks(tripRows, (b) => tx.insert(trips).values(b));
    await chunks(stopRows, (b) => tx.insert(tripStops).values(b));
    await chunks(segmentRows, (b) => tx.insert(tripSegments).values(b));
    await chunks(eventRows, (b) => tx.insert(tripEvents).values(b));
    await chunks(fenceEventRows, (b) => tx.insert(geofenceEvents).values(b));
    await chunks(points, (b) => tx.insert(telemetryPoints).values(b).onConflictDoNothing());
    await chunks([...states.values()], (b) => tx.insert(vehicleStates).values(b));
    if (onTrip.size) {
      const running = tripRows.filter((t) => t.status === "running" || t.status === "on_hold").map((t) => t.vehicleId!);
      if (running.length) await tx.update(vehicles).set({ operationalStatus: "on_trip" }).where(inArray(vehicles.id, running));
    }
    await tx
      .insert(tenantCounters)
      .values({ tenantId, key: `trip:${year}`, value: seq })
      .onConflictDoUpdate({ target: [tenantCounters.tenantId, tenantCounters.key], set: { value: seq } });

    // One change-log row per record: new devices download the seeded state once.
    await tx.execute(sql`select sync_compact(interval '90 days')`);

    result.trips = tripRows.length;
    result.positions = points.length;
    return result;
  });
}
