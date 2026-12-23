/**
 * Deterministic demo dataset. Same scenario + same day = same data, so every
 * screen, test and demo run agrees. ALL OF IT IS SIMULATED.
 */
import type {
  Client,
  ClientId,
  DocKind,
  Driver,
  FleetDataset,
  FuelEntry,
  GpsProvider,
  LoadEvidence,
  MaintenanceKind,
  MaintenanceRecord,
  Route,
  Stoppage,
  TempExcursion,
  Trip,
  TripEvent,
  TripLeg,
  Vehicle,
  VehicleCategory,
  VehicleDocument,
} from "./types";
import { GEOFENCES, geofence, pointAlong } from "./geo";
import { Rng, round } from "./random";
import { ROUTES, routeById } from "./routes";
import { scenarioById, type Scenario, type ScenarioId } from "./scenarios";

export const DAY_MS = 86_400_000;
export const MIN_MS = 60_000;
export const HISTORY_DAYS = 30;

export const CLIENTS: Client[] = [
  { id: "hatsun", name: "Hatsun Agro Product", shortName: "Hatsun", categories: ["ac_container"], phase: 1, color: "#2563eb" },
  { id: "elanadu", name: "Elanadu Milk", shortName: "Elanadu", categories: ["ac_container", "tanker"], phase: 1, color: "#7c3aed" },
  { id: "shreeja", name: "Shreeja Mahila Milk Producer Co.", shortName: "Shreeja", categories: ["tanker"], phase: 2, color: "#c2410c" },
];

/** Vehicle plan: [routeId, count, provider]. Counts follow the client's requirement sheet. */
const FLEET_PLAN: { routeId: string; count: number; provider: GpsProvider; category: VehicleCategory }[] = [
  // Hatsun: 34 A/C containers (current system: KT Telematics)
  { routeId: "R-UTH-CHN", count: 4, provider: "KT Telematics", category: "ac_container" },
  { routeId: "R-UTH-CBE", count: 4, provider: "KT Telematics", category: "ac_container" },
  { routeId: "R-UTH-MDU", count: 6, provider: "KT Telematics", category: "ac_container" },
  { routeId: "R-VEL-CHN", count: 4, provider: "KT Telematics", category: "ac_container" },
  { routeId: "R-VEL-TRY", count: 6, provider: "KT Telematics", category: "ac_container" },
  { routeId: "R-SLM-BLR", count: 5, provider: "KT Telematics", category: "ac_container" },
  { routeId: "R-SLM-CBE", count: 5, provider: "KT Telematics", category: "ac_container" },
  // Elanadu: 4 A/C containers
  { routeId: "R-ELN-CBE", count: 2, provider: "Asset Tracker", category: "ac_container" },
  { routeId: "R-ELN-KCH", count: 2, provider: "Asset Tracker", category: "ac_container" },
  // Shreeja: 9 milk tankers (WheelsEye + TigerJump)
  { routeId: "R-SHR-TPT-BTP", count: 2, provider: "WheelsEye", category: "tanker" },
  { routeId: "R-SHR-TPT-SKA", count: 3, provider: "WheelsEye", category: "tanker" },
  { routeId: "R-SHR-PUN-KMF", count: 2, provider: "TigerJump", category: "tanker" },
  { routeId: "R-SHR-KUP-SKA", count: 2, provider: "WheelsEye", category: "tanker" },
];

const FIRST_NAMES = [
  "Murugan", "Senthil", "Karthik", "Ravi", "Suresh", "Ganesh", "Prakash", "Rajesh", "Mani", "Selvam",
  "Arun", "Vijay", "Kumar", "Balaji", "Saravanan", "Dinesh", "Anand", "Mohan", "Siva", "Ramesh",
  "Venkatesh", "Naveen", "Srinivas", "Lokesh", "Manjunath", "Basavaraj", "Shiju", "Anil", "Rajan",
  "Gopal", "Ilango", "Pandian", "Velu", "Kannan", "Raghu", "Satish", "Harish", "Yusuf", "Imran",
  "Joseph", "Thomas", "Nagaraj", "Shankar", "Babu", "Elango", "Muthu", "Sekar", "Jagan", "Naresh", "Ajith",
];
const INITIALS = ["K", "S", "M", "R", "P", "V", "A", "N", "T", "G", "B", "D"];

const AC_MODELS = ["Tata Signa 3518 Reefer", "Ashok Leyland 3120 Reefer", "BharatBenz 2823R Reefer", "Eicher Pro 6028 Reefer"];
const TANKER_MODELS = ["Tata LPT 3118 Milk Tanker", "Ashok Leyland 2820 Milk Tanker", "BharatBenz 2823 Milk Tanker"];

const REG_SERIES: Record<ClientId, string[]> = {
  hatsun: ["TN 36", "TN 39", "TN 47", "TN 30", "AP 03", "KA 50"],
  elanadu: ["KL 08", "KL 47", "TN 36"],
  shreeja: ["AP 03", "AP 39", "AP 26", "KA 50"],
};

function registration(rng: Rng, client: ClientId, used: Set<string>): string {
  for (;;) {
    const letters = String.fromCharCode(65 + rng.int(0, 25)) + String.fromCharCode(65 + rng.int(0, 25));
    const reg = `${rng.pick(REG_SERIES[client])} ${letters} ${rng.int(1000, 9999)}`;
    if (!used.has(reg)) {
      used.add(reg);
      return reg;
    }
  }
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function dateOnly(ms: number): string {
  return new Date(ms + 5.5 * 3_600_000).toISOString().slice(0, 10);
}

/** 10:30 IST on the given calendar day (IST), as epoch ms. */
export function snapshotFor(day: Date): number {
  const ist = new Date(day.getTime() + 5.5 * 3_600_000);
  return Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), 5, 0, 0);
}

/** Midnight IST of the day containing `ms`. */
export function istMidnight(ms: number): number {
  const ist = ms + 5.5 * 3_600_000;
  return ist - (ist % DAY_MS) - 5.5 * 3_600_000;
}

function documents(rng: Rng, reg: string, forcedExpiredKind: DocKind | null, forcedDueKind: DocKind | null, nowMs: number): VehicleDocument[] {
  const kinds: DocKind[] = ["FC", "Insurance", "Permit", "PUC", "Road tax"];
  return kinds.map((kind) => {
    let days = rng.int(45, 420);
    if (kind === forcedExpiredKind) days = -rng.int(3, 21);
    else if (kind === forcedDueKind) days = rng.int(2, 28);
    const prefix = { FC: "FC", Insurance: "POL", Permit: "NP", PUC: "PUC", "Road tax": "TAX" }[kind];
    return {
      kind,
      number: `${prefix}-${reg.replace(/\s/g, "").slice(-6)}-${rng.int(100, 999)}`,
      expiresOn: dateOnly(nowMs + days * DAY_MS),
    };
  });
}

interface VehicleSeed {
  vehicle: Vehicle;
  route: Route;
  /** Hour of day (IST) the vehicle normally leaves its origin. */
  departHour: number;
  /** Actual km per litre relative to target. */
  kmplFactor: number;
  /** Odometer reading vs GPS distance (1.0 = perfect). */
  odoFactor: number;
}

function buildFleet(rng: Rng, nowMs: number): { seeds: VehicleSeed[]; drivers: Driver[] } {
  const used = new Set<string>();
  const seeds: VehicleSeed[] = [];
  const drivers: Driver[] = [];
  let n = 0;
  const lowMileage = new Set([6, 21, 31, 42]);
  const odoMismatch = new Set([40, 44]);
  const expired: Record<number, DocKind> = { 5: "Insurance", 22: "PUC", 38: "FC" };
  const due: Record<number, DocKind> = { 1: "PUC", 9: "Permit", 14: "FC", 26: "Insurance", 33: "Road tax", 43: "PUC" };

  const driverFor = (vehicleId: string): Driver => {
    const id = `D-${String(drivers.length + 1).padStart(3, "0")}`;
    const name = `${rng.pick(FIRST_NAMES)} ${rng.pick(INITIALS)}`;
    const d: Driver = {
      id,
      name,
      phoneMasked: `9${rng.int(4, 9)}xxx xx${rng.int(100, 999)}`,
      licenceExpiresOn: dateOnly(nowMs + (drivers.length === 12 ? 18 : rng.int(60, 1500)) * DAY_MS),
      joinedOn: dateOnly(nowMs - rng.int(90, 2400) * DAY_MS),
      vehicleId,
      attendanceDays: rng.int(23, 30),
    };
    drivers.push(d);
    return d;
  };

  for (const plan of FLEET_PLAN) {
    const route = routeById(plan.routeId);
    for (let i = 0; i < plan.count; i++) {
      n += 1;
      const id = `V-${String(n).padStart(3, "0")}`;
      const reg = registration(rng, route.clientId, used);
      const tanker = plan.category === "tanker";
      const wheels = tanker ? rng.pick([12, 14]) : rng.pick([10, 12, 14]);
      const driver = driverFor(id);
      const vehicle: Vehicle = {
        id,
        registration: reg,
        category: plan.category,
        clientId: route.clientId,
        homeGeofenceId: route.originId,
        gpsProvider: plan.provider,
        wheels,
        bodyLabel: tanker ? `${wheels} W · ${wheels === 14 ? rng.pick([28, 30]) : rng.pick([20, 22, 24])} KL` : `${wheels} W · ${wheels === 10 ? 24 : 32} ft reefer`,
        tankLitres: tanker ? 400 : wheels === 10 ? 300 : 375,
        driverId: driver.id,
        confirmed: true,
        hasTemperatureSensor: !tanker,
        documents: documents(rng, reg, expired[n] ?? null, due[n] ?? null, nowMs),
        lastServiceOn: dateOnly(nowMs - rng.int(8, 95) * DAY_MS),
        nextServiceKm: 0,
        odometerKm: rng.int(180_000, 420_000),
        targetKmpl: route.targetKmpl,
        model: rng.pick(tanker ? TANKER_MODELS : AC_MODELS),
      };
      seeds.push({
        vehicle,
        route,
        departHour: route.standardHours > 8 ? rng.range(17, 22) : rng.range(2.5, 9.5),
        kmplFactor: lowMileage.has(n) ? rng.range(0.72, 0.79) : rng.range(0.92, 1.05),
        odoFactor: odoMismatch.has(n) ? rng.range(1.11, 1.14) : rng.range(0.995, 1.02),
      });
    }
  }

  return { seeds, drivers };
}

function delayFor(rng: Rng, scenario: Scenario, route: Route, isRecent: boolean): number {
  let d: number;
  const r = rng.float();
  if (r < 0.86) d = rng.range(-25, 12);
  else if (r < 0.97) d = rng.range(30, 95);
  else d = rng.range(120, 200);
  if (d > 0) d *= scenario.delayFactor;
  if (isRecent && scenario.slowCorridors.includes(route.corridor)) d += rng.range(60, 170);
  return Math.round(d);
}

interface TripBuild {
  trip: Trip;
  /** GPS km of the whole round trip. */
  km: number;
}

function buildTrip(
  rng: Rng,
  seed: VehicleSeed,
  seq: number,
  departMs: number,
  scenario: Scenario,
  nowMs: number,
): TripBuild {
  const { vehicle, route } = seed;
  const isRecent = departMs > nowMs - 1.5 * DAY_MS;
  const plannedDep = departMs;
  const plannedArr = plannedDep + route.standardHours * 3_600_000;
  const unloadPlanMin = vehicle.category === "tanker" ? 60 : 75;
  const plannedReturn = plannedArr + unloadPlanMin * MIN_MS + route.standardHours * 0.9 * 3_600_000;

  // Plant-side waiting before departure.
  const loadingWait = Math.round(rng.range(25, 70) + (rng.chance(0.08) ? rng.range(60, 120) : 0));
  const lateLoading = loadingWait > 100;
  const depLate = lateLoading ? Math.round(loadingWait - 60) : Math.round(rng.range(-10, 15));
  const actualDep = plannedDep + depLate * MIN_MS;

  // Stoppages along the outward leg.
  const stoppages: Stoppage[] = [];
  const fuelGf = route.clientId === "shreeja" ? geofence("GF-FUEL-KGI") : geofence("GF-FUEL-KRR");
  if (route.standardHours > 3 && rng.chance(0.55)) {
    const at = actualDep + route.standardHours * 0.45 * 3_600_000;
    stoppages.push({ at: iso(at), minutes: rng.int(15, 35), lat: fuelGf.lat, lng: fuelGf.lng, explained: true, label: "Fuel / meal stop (geofenced)" });
  }
  let unexplainedMin = 0;
  if (rng.chance(0.13)) {
    const f = rng.range(0.25, 0.8);
    const p = pointAlong(route.path, f);
    unexplainedMin = rng.int(35, 110);
    stoppages.push({ at: iso(actualDep + route.standardHours * f * 3_600_000), minutes: unexplainedMin, lat: p.lat, lng: p.lng, explained: false, label: "Unscheduled halt, outside any geofence" });
  }

  const deviationKm = rng.chance(0.05) ? round(rng.range(8, 26), 1) : 0;
  let delay = delayFor(rng, scenario, route, isRecent) + Math.round(unexplainedMin * 0.6) + Math.round(deviationKm * 1.4) + Math.max(0, depLate - 10);
  delay = Math.max(-25, delay);
  const actualArr = plannedArr + delay * MIN_MS;
  const unloadingWait = Math.round(rng.range(35, 80) + (rng.chance(0.07) ? rng.range(50, 100) : 0));
  const returnStart = actualArr + unloadingWait * MIN_MS;
  const actualReturn = returnStart + route.standardHours * 0.9 * 3_600_000 * rng.range(0.95, 1.1);

  let delayReason: string | undefined;
  let delayReasonConfirmed = false;
  if (delay >= 30) {
    if (lateLoading) {
      delayReason = `Loading took ${loadingWait} min at ${geofence(route.originId).town} (plant geofence times)`;
      delayReasonConfirmed = true;
    } else if (unexplainedMin > 0) {
      delayReason = `Unscheduled halt of ${unexplainedMin} min outside any geofence`;
      delayReasonConfirmed = true;
    } else if (deviationKm > 0) {
      delayReason = `Left the planned route for ${deviationKm} km`;
      delayReasonConfirmed = true;
    } else if (isRecent && scenario.slowCorridors.includes(route.corridor)) {
      delayReason = `Rain and slow traffic on the ${route.corridor} corridor (suspected)`;
    } else {
      delayReason = `Slow average speed; likely traffic near ${route.name.split(" → ")[1]} (suspected)`;
    }
  }

  // Load evidence: plant confirmation most of the time, never GPS alone as proof.
  const ev = rng.float();
  const evidence: LoadEvidence = ev < 0.86 ? "plant_confirmation" : ev < 0.95 ? "driver_confirmation" : ev < 0.98 ? "trip_assignment" : "gps_only";
  const returnLoaded = vehicle.category === "ac_container" && rng.chance(0.15);

  const outKm = route.distanceKm + deviationKm;
  const backKm = round(route.distanceKm * rng.range(0.98, 1.03), 0);
  const legs: TripLeg[] = [
    { kind: "loaded", fromId: route.originId, toId: route.destinationId, km: outKm, evidence },
    { kind: returnLoaded ? "loaded" : "empty", fromId: route.destinationId, toId: route.originId, km: backKm, evidence: returnLoaded ? "plant_confirmation" : "trip_assignment" },
  ];

  const events: TripEvent[] = [];
  const t0 = actualDep - loadingWait * MIN_MS;
  events.push({ at: iso(t0), kind: "geofence_enter", geofenceId: route.originId, source: "gps" });
  events.push({ at: iso(t0 + 10 * MIN_MS), kind: "loading_start", geofenceId: route.originId, source: "plant" });
  if (evidence === "plant_confirmation") events.push({ at: iso(actualDep - 8 * MIN_MS), kind: "loading_confirmed", geofenceId: route.originId, source: "plant", note: "Gate pass / dispatch note confirmed by plant" });
  if (evidence === "driver_confirmation") events.push({ at: iso(actualDep - 5 * MIN_MS), kind: "loading_confirmed", geofenceId: route.originId, source: "driver", note: "Driver confirmed loading in app" });
  events.push({ at: iso(actualDep), kind: "geofence_exit", geofenceId: route.originId, source: "gps" });
  for (const s of stoppages) events.push({ at: s.at, kind: "stoppage", source: "gps", minutes: s.minutes, note: s.label });
  if (deviationKm > 0) events.push({ at: iso(actualDep + route.standardHours * 0.5 * 3_600_000), kind: "route_deviation", source: "gps", note: `${deviationKm} km off the planned corridor` });

  const stops = route.stopIds;
  stops.forEach((sid, i) => {
    const at = actualDep + ((i + 1) / (stops.length + 2)) * (actualArr - actualDep);
    events.push({ at: iso(at), kind: "geofence_enter", geofenceId: sid, source: "gps", note: "Pickup point" });
    events.push({ at: iso(at + 35 * MIN_MS), kind: "loading_confirmed", geofenceId: sid, source: "driver", note: "Milk collected (driver entry)" });
    events.push({ at: iso(at + 41 * MIN_MS), kind: "geofence_exit", geofenceId: sid, source: "gps" });
  });
  events.push({ at: iso(actualArr), kind: "geofence_enter", geofenceId: route.destinationId, source: "gps" });
  events.push({ at: iso(actualArr + (unloadingWait - 10) * MIN_MS), kind: "unloading_confirmed", geofenceId: route.destinationId, source: route.clientId === "shreeja" ? "driver" : "plant" });
  events.push({ at: iso(returnStart), kind: "geofence_exit", geofenceId: route.destinationId, source: "gps" });
  events.sort((a, b) => a.at.localeCompare(b.at));

  const km = outKm + backKm;
  const trip: Trip = {
    id: `T-${vehicle.id.slice(2)}-${String(seq).padStart(3, "0")}`,
    vehicleId: vehicle.id,
    driverId: vehicle.driverId,
    routeId: route.id,
    clientId: route.clientId,
    status: "completed",
    plannedDeparture: iso(plannedDep),
    plannedArrival: iso(plannedArr),
    plannedReturn: iso(plannedReturn),
    simulated: { departure: iso(actualDep), arrival: iso(actualArr), returnStart: iso(returnStart), return: iso(actualReturn) },
    legs,
    events,
    stoppages,
    deviationKm,
    gpsKm: km,
    delayMinutes: delay,
    delayReason,
    delayReasonConfirmed,
    returnLoaded,
    loadingWaitMinutes: loadingWait,
    unloadingWaitMinutes: unloadingWait,
  };
  if (vehicle.category === "tanker") {
    trip.litresLoaded = Math.min(rng.int(15_000, 21_500), Number(/(\d+) KL/.exec(vehicle.bodyLabel)?.[1] ?? 22) * 1000);
  }
  return { trip, km };
}

/** Fill the time-dependent fields of a trip for a given moment. */
export function tripAt(trip: Trip, nowMs: number): Trip {
  const dep = Date.parse(trip.simulated.departure);
  const arr = Date.parse(trip.simulated.arrival);
  const ret = Date.parse(trip.simulated.return);
  const plannedDep = Date.parse(trip.plannedDeparture);
  const t: Trip = { ...trip, events: trip.events.filter((e) => Date.parse(e.at) <= nowMs), stoppages: trip.stoppages.filter((s) => Date.parse(s.at) <= nowMs) };
  if (nowMs < Math.min(dep, plannedDep) - 90 * MIN_MS) {
    t.status = "planned";
    t.actualDeparture = undefined;
    t.actualArrival = undefined;
    t.actualReturn = undefined;
    t.delayReason = undefined;
    t.eta = undefined;
    return t;
  }
  t.actualDeparture = dep <= nowMs ? trip.simulated.departure : undefined;
  t.actualArrival = arr <= nowMs ? trip.simulated.arrival : undefined;
  t.actualReturn = ret <= nowMs ? trip.simulated.return : undefined;
  if (ret <= nowMs) {
    t.status = "completed";
    return t;
  }
  // Running (or loading at origin).
  if (arr > nowMs) {
    t.eta = trip.simulated.arrival;
    const plannedArr = Date.parse(trip.plannedArrival);
    const projected = Math.round((arr - plannedArr) / MIN_MS);
    t.delayMinutes = projected;
    t.status = projected >= 30 && nowMs > dep ? "delayed" : "in_transit";
    if (!(projected >= 30)) t.delayReason = undefined;
  } else {
    t.status = "in_transit";
  }
  return t;
}

export function generateDataset(scenarioId: ScenarioId, nowMs: number): FleetDataset {
  const scenario = scenarioById(scenarioId);
  // Fleet master data does not depend on the scenario, only trip outcomes do.
  const fleetRng = new Rng(`fleet-v1`);
  const { seeds, drivers } = buildFleet(fleetRng, nowMs);

  const today0 = istMidnight(nowMs);
  const trips: Trip[] = [];
  const fuel: FuelEntry[] = [];
  const excursions: TempExcursion[] = [];

  for (const seed of seeds) {
    const { vehicle, route } = seed;
    const cycleDays = route.standardHours > 8 ? 2 : 1;
    let odometer = vehicle.odometerKm;
    let kmSinceFill = 0;
    let seq = 0;
    let fuelSeq = 0;
    const vRng = new Rng(`${vehicle.id}-${scenario.id}`);
    const offset = vRng.int(0, cycleDays - 1);
    for (let d = HISTORY_DAYS; d >= -1; d--) {
      if ((d + offset) % cycleDays !== 0) continue;
      // Some days off (maintenance, driver leave).
      if (d > 1 && vRng.chance(0.06)) continue;
      const departMs = today0 - d * DAY_MS + seed.departHour * 3_600_000;
      if (departMs > nowMs + 18 * 3_600_000) continue;
      seq += 1;
      const { trip, km } = buildTrip(vRng, seed, seq, departMs, scenario, nowMs);
      const tanker = vehicle.category === "tanker";
      if (tanker) {
        trip.odometerOpen = Math.round(odometer);
        trip.odometerClose = Math.round(odometer + km * seed.odoFactor);
      }
      trips.push(trip);
      const returnMs = Date.parse(trip.simulated.return);
      if (returnMs <= nowMs) {
        odometer += km * seed.odoFactor;
        kmSinceFill += km;
        // Full-to-full fill after enough running.
        const fillAfter = vehicle.tankLitres * vehicle.targetKmpl * 0.55;
        if (kmSinceFill >= fillAfter) {
          const needed = kmSinceFill / (vehicle.targetKmpl * seed.kmplFactor);
          // A long round trip needs a fill on the way: split it so no fill exceeds the tank.
          const parts = needed > vehicle.tankLitres * 0.85 ? 2 : 1;
          for (let part = 0; part < parts; part++) {
          fuelSeq += 1;
          const litres = round(needed / parts, 1);
          const rate = round(vRng.range(91.9, 94.2), 2);
          const midway = parts === 2 && part === 0;
          fuel.push({
            id: `F-${vehicle.id.slice(2)}-${String(fuelSeq).padStart(3, "0")}`,
            vehicleId: vehicle.id,
            driverId: vehicle.driverId,
            at: iso(midway ? Date.parse(trip.simulated.returnStart) + 30 * MIN_MS : returnMs + vRng.int(20, 90) * MIN_MS),
            litres,
            rate,
            amount: round(litres * rate, 0),
            odometerKm: Math.round(midway ? odometer - (km * seed.odoFactor) / 2 : odometer),
            location: tanker ? vRng.pick(["Krishnagiri Fuel Point", "Palamaner HPCL", "Tirupati IOCL"]) : vRng.pick(["Karur Fuel Point", "Salem BPCL", "Uthiyur IOCL", "Ariyalur HPCL"]),
            fullTank: true,
            source: vRng.chance(0.4) ? "excel" : "manual",
          });
          }
          kmSinceFill = 0;
        }
      }
    }
    vehicle.odometerKm = Math.round(odometer);
    vehicle.nextServiceKm = Math.round((Math.floor(odometer / 20_000) + 1) * 20_000);
  }

  // A driver can only be absent on a day without a trip.
  for (const d of drivers) {
    const mine = trips.filter((t) => t.driverId === d.id);
    if (!mine.length) continue;
    const dayIndex = (isoTime: string) => 29 - Math.round((today0 - istMidnight(Date.parse(isoTime))) / DAY_MS);
    const worked = new Set<number>();
    for (const t of mine) for (let i = dayIndex(t.simulated.departure); i <= dayIndex(t.simulated.return); i++) worked.add(i);
    const free = Array.from({ length: 30 }, (_, i) => i).filter((i) => !worked.has(i));
    d.absent = free.slice(0, Math.max(0, 30 - d.attendanceDays));
    d.attendanceDays = 30 - d.absent.length;
  }

  injectFuelAnomalies(fuel, seeds);

  // Historical reefer excursions (on loaded A/C legs in the past 30 days).
  const acTrips = trips.filter((t) => {
    const v = seeds.find((s) => s.vehicle.id === t.vehicleId)!.vehicle;
    return v.hasTemperatureSensor && Date.parse(t.simulated.arrival) < nowMs - 3 * 3_600_000;
  });
  const exRng = new Rng(`excursions-${scenario.id}`);
  const historyCount = scenario.id === "cold_chain" ? 26 : 16;
  for (let i = 0; i < historyCount; i++) {
    const t = exRng.pick(acTrips);
    const dep = Date.parse(t.simulated.departure);
    const arr = Date.parse(t.simulated.arrival);
    const start = dep + (arr - dep) * exRng.range(0.15, 0.7);
    const long = exRng.chance(0.55);
    excursions.push({
      vehicleId: t.vehicleId,
      tripId: t.id,
      start: iso(start),
      minutes: long ? exRng.int(27, 70) : exRng.int(8, 22),
      peakC: round(long ? exRng.range(6.4, 9.5) : exRng.range(5.3, 6.6), 1),
      compressorFault: long && exRng.chance(0.6),
    });
  }
  // Yesterday: one excursion just under the 25-min rule, one just over (demo of the rule).
  const yesterdayAc = acTrips.filter((t) => Date.parse(t.simulated.departure) > today0 - DAY_MS && Date.parse(t.simulated.departure) < today0);
  if (yesterdayAc.length >= 2) {
    const [a, b] = [yesterdayAc[0]!, yesterdayAc[1]!];
    excursions.push({ vehicleId: a.vehicleId, tripId: a.id, start: iso(Date.parse(a.simulated.departure) + 2 * 3_600_000), minutes: 18, peakC: 6.1, compressorFault: false });
    excursions.push({ vehicleId: b.vehicleId, tripId: b.id, start: iso(Date.parse(b.simulated.departure) + 40 * MIN_MS), minutes: 46, peakC: 7.6, compressorFault: true });
  }
  // Live breaches: A/C vehicles on a loaded outward leg right now.
  const running = trips.filter((t) => {
    const v = seeds.find((s) => s.vehicle.id === t.vehicleId)!.vehicle;
    return v.hasTemperatureSensor && Date.parse(t.simulated.departure) < nowMs - 75 * MIN_MS && Date.parse(t.simulated.arrival) > nowMs + 60 * MIN_MS;
  });
  const liveDurations = [42, 31, 14, 57];
  for (let i = 0; i < Math.min(scenario.liveBreaches, running.length); i++) {
    const t = running[(i * 5) % running.length]!;
    const mins = liveDurations[i] ?? 30;
    excursions.push({ vehicleId: t.vehicleId, tripId: t.id, start: iso(nowMs - mins * MIN_MS), minutes: 240, peakC: round(7.2 + i * 0.6, 1), compressorFault: true });
  }

  const maintenance = buildMaintenance(new Rng("maint-v1"), seeds.map((s) => s.vehicle), nowMs);

  return {
    generatedFor: scenario.id,
    now: iso(nowMs),
    clients: CLIENTS,
    geofences: GEOFENCES,
    routes: ROUTES,
    vehicles: seeds.map((s) => s.vehicle),
    drivers,
    trips: trips.sort((a, b) => a.plannedDeparture.localeCompare(b.plannedDeparture)),
    fuel: fuel.sort((a, b) => a.at.localeCompare(b.at)),
    maintenance,
    excursions,
  };
}

function injectFuelAnomalies(fuel: FuelEntry[], seeds: VehicleSeed[]): void {
  const byVehicle = (id: string) => fuel.filter((f) => f.vehicleId === id);
  // 1. Duplicate entry: same vehicle, same litres, 35 minutes apart.
  const v1 = byVehicle(seeds[7]!.vehicle.id);
  const src = v1[v1.length - 2];
  if (src) {
    fuel.push({ ...src, id: `${src.id}-D`, at: new Date(Date.parse(src.at) + 35 * MIN_MS).toISOString(), source: "excel" });
  }
  // 2. Litres above tank capacity.
  const v2 = byVehicle(seeds[12]!.vehicle.id);
  const big = v2[v2.length - 3];
  if (big) {
    big.litres = round(seeds[12]!.vehicle.tankLitres * 1.18, 1);
    big.amount = round(big.litres * big.rate, 0);
  }
  // 3. Odometer lower than the previous fill.
  const v3 = byVehicle(seeds[20]!.vehicle.id);
  const back = v3[v3.length - 2];
  const prev = v3[v3.length - 3];
  if (back && prev) back.odometerKm = prev.odometerKm - 180;
}

function buildMaintenance(rng: Rng, vehicles: Vehicle[], nowMs: number): MaintenanceRecord[] {
  const out: MaintenanceRecord[] = [];
  const kinds: { kind: MaintenanceKind; cost: [number, number] }[] = [
    { kind: "Engine oil", cost: [6_500, 9_500] },
    { kind: "General service", cost: [14_000, 26_000] },
    { kind: "Tyre", cost: [18_000, 42_000] },
    { kind: "Battery", cost: [9_000, 14_000] },
    { kind: "A/C & reefer", cost: [8_000, 35_000] },
  ];
  const repeatBreakdown = new Set([vehicles[10]?.id, vehicles[24]?.id, vehicles[39]?.id]);
  let n = 0;
  for (const v of vehicles) {
    const count = rng.int(3, 6);
    for (let i = 0; i < count; i++) {
      const k = rng.pick(kinds.filter((x) => v.category === "ac_container" || x.kind !== "A/C & reefer"));
      const daysAgo = rng.int(5, 180);
      n += 1;
      out.push({
        id: `M-${String(n).padStart(4, "0")}`,
        vehicleId: v.id,
        on: dateOnly(nowMs - daysAgo * DAY_MS),
        kind: k.kind,
        odometerKm: Math.round(v.odometerKm - daysAgo * rng.range(250, 420)),
        cost: Math.round(rng.range(k.cost[0], k.cost[1]) / 50) * 50,
        workshop: rng.pick(["Salem Workshop", "Authorised dealer, Coimbatore", "Roadside mechanic", "Authorised dealer, Chennai", "Krishnagiri Truck Care"]),
        note: k.kind === "A/C & reefer" ? "Reefer gas top-up and condenser clean" : k.kind === "Tyre" ? "Rear axle tyre replacement" : "Scheduled",
      });
    }
    const breakdowns = repeatBreakdown.has(v.id) ? 3 : rng.chance(0.12) ? 1 : 0;
    for (let b = 0; b < breakdowns; b++) {
      const daysAgo = rng.int(4, 120);
      n += 1;
      out.push({
        id: `M-${String(n).padStart(4, "0")}`,
        vehicleId: v.id,
        on: dateOnly(nowMs - daysAgo * DAY_MS),
        kind: "Breakdown",
        odometerKm: Math.round(v.odometerKm - daysAgo * 330),
        cost: Math.round(rng.range(7_000, 48_000) / 50) * 50,
        workshop: "Roadside mechanic",
        note: rng.pick(["Clutch plate failure", "Air pressure leak", "Alternator failure", "Radiator hose burst", "Reefer compressor tripped"]),
      });
    }
  }
  return out.sort((a, b) => b.on.localeCompare(a.on));
}
