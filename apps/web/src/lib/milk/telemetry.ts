/**
 * Simulated telemetry: GPS positions from trip schedules and reefer
 * temperature from a separate simulated sensor feed. GPS does NOT carry
 * temperature; the two are generated independently and labelled as such.
 */
import type { FleetDataset, LivePosition, TempExcursion, TempReading, Trip, Vehicle } from "./types";
import { geofence, pointAlong } from "./geo";
import { hashString, mulberry32, round } from "./random";
import { routeById } from "./routes";
import { MIN_MS } from "./generate";

export const TEMP_SAMPLE_MIN = 5;

const timeCache = new WeakMap<Trip["simulated"], { dep: number; loadStart: number; arr: number; rs: number; ret: number }>();

/** Parsed simulated times of a trip, cached (keyed by the shared `simulated` object). */
export function times(t: Trip) {
  let c = timeCache.get(t.simulated);
  if (!c) {
    const dep = Date.parse(t.simulated.departure);
    c = { dep, loadStart: dep - t.loadingWaitMinutes * MIN_MS, arr: Date.parse(t.simulated.arrival), rs: Date.parse(t.simulated.returnStart), ret: Date.parse(t.simulated.return) };
    timeCache.set(t.simulated, c);
  }
  return c;
}

/** Which trip (if any) a vehicle is on at a moment, and where in it. */
export function tripPhase(
  trips: Trip[],
  vehicleId: string,
  atMs: number,
): { trip?: Trip; phase: "at_origin" | "loading" | "outward" | "unloading" | "return" | "idle"; progress: number } {
  let last: Trip | undefined;
  for (const t of trips) {
    if (t.vehicleId !== vehicleId) continue;
    const { dep, loadStart, arr, rs, ret } = times(t);
    if (atMs >= loadStart && atMs < dep) return { trip: t, phase: "loading", progress: 0 };
    if (atMs >= dep && atMs < arr) return { trip: t, phase: "outward", progress: (atMs - dep) / (arr - dep) };
    if (atMs >= arr && atMs < rs) return { trip: t, phase: "unloading", progress: 1 };
    if (atMs >= rs && atMs < ret) return { trip: t, phase: "return", progress: (atMs - rs) / (ret - rs) };
    if (ret <= atMs) last = t;
  }
  return { trip: last, phase: last ? "idle" : "at_origin", progress: 0 };
}

/** Vehicles whose GPS unit is simulated as not reporting. */
export const OFFLINE_VEHICLES = new Set(["V-016", "V-046"]);

const byVehicle = new WeakMap<Trip[], Map<string, Trip[]>>();

/** Trips of one vehicle, indexed once per dataset. */
export function tripsOf(ds: FleetDataset, vehicleId: string): Trip[] {
  let idx = byVehicle.get(ds.trips);
  if (!idx) {
    idx = new Map();
    for (const t of ds.trips) {
      const list = idx.get(t.vehicleId);
      if (list) list.push(t);
      else idx.set(t.vehicleId, [t]);
    }
    byVehicle.set(ds.trips, idx);
  }
  return idx.get(vehicleId) ?? [];
}

export function livePosition(ds: FleetDataset, vehicle: Vehicle, atMs: number): LivePosition {
  const { trip, phase, progress } = tripPhase(tripsOf(ds, vehicle.id), vehicle.id, atMs);
  const rnd = mulberry32(hashString(vehicle.id) ^ Math.floor(atMs / 60_000));
  const home = geofence(vehicle.homeGeofenceId);
  const offline = OFFLINE_VEHICLES.has(vehicle.id);
  const staleMs = offline ? atMs - (95 + (hashString(vehicle.id) % 120)) * MIN_MS : atMs - Math.floor(rnd() * 50) * 1000;
  const base = { vehicleId: vehicle.id, updatedAt: new Date(staleMs).toISOString(), tripId: trip?.id };

  if (!trip || phase === "idle" || phase === "at_origin") {
    const g = trip ? geofence(routeById(trip.routeId).originId) : home;
    return { ...base, lat: g.lat + 0.0012, lng: g.lng - 0.0009, speedKmh: 0, heading: 0, ignition: false, state: offline ? "offline" : "stopped" };
  }
  const route = routeById(trip.routeId);
  if (phase === "loading" || phase === "unloading") {
    const g = geofence(phase === "loading" ? route.originId : route.destinationId);
    return { ...base, lat: g.lat, lng: g.lng, speedKmh: 0, heading: 0, ignition: true, state: offline ? "offline" : "loading", progress: phase === "loading" ? 0 : 0.5 };
  }
  const path = phase === "outward" ? route.path : [...route.path].reverse();
  // Active unexplained stoppage → stationary with ignition on (idling).
  const halted = trip.stoppages.find((s) => {
    const st = Date.parse(s.at);
    return atMs >= st && atMs < st + s.minutes * MIN_MS;
  });
  const p = pointAlong(path, progress);
  const speed = halted ? 0 : Math.round(38 + rnd() * 26);
  return {
    ...base,
    lat: halted ? halted.lat : p.lat,
    lng: halted ? halted.lng : p.lng,
    speedKmh: offline ? 0 : speed,
    heading: p.heading,
    ignition: true,
    state: offline ? "offline" : halted ? "idle" : "moving",
    progress: phase === "outward" ? progress / 2 : 0.5 + progress / 2,
  };
}

/** Is the cargo space loaded at this moment, by trip records (not GPS)? */
function loadedAt(trip: Trip | undefined, phase: string): boolean {
  if (!trip) return false;
  if (phase === "loading" || phase === "outward") return true;
  if (phase === "unloading") return true;
  if (phase === "return") return trip.returnLoaded;
  return false;
}

/**
 * Reefer temperature series for one vehicle between two moments, sampled
 * every 5 minutes. Deterministic per vehicle + timestamp.
 */
export function temperatureSeries(ds: FleetDataset, vehicle: Vehicle, fromMs: number, toMs: number): TempReading[] {
  if (!vehicle.hasTemperatureSensor) return [];
  const out: TempReading[] = [];
  const step = TEMP_SAMPLE_MIN * MIN_MS;
  const start = Math.ceil(fromMs / step) * step;
  const vehicleExcursions = ds.excursions.filter((e) => e.vehicleId === vehicle.id).map((e) => ({ s: Date.parse(e.start), e }));
  const seed = hashString(vehicle.id);
  const mine = tripsOf(ds, vehicle.id);
  for (let t = start; t <= toMs; t += step) {
    const { trip, phase } = tripPhase(mine, vehicle.id, t);
    const loaded = loadedAt(trip, phase);
    const rnd = mulberry32(seed ^ Math.floor(t / step));
    const noise = (rnd() - 0.5) * 0.5;
    const wave = Math.sin((t / 3_600_000) * 0.9 + (seed % 7)) * 0.45;
    let c: number;
    let compressorOn = true;
    if (loaded) {
      c = 2.9 + wave + noise;
    } else {
      // Empty: pre-cool before loading, otherwise reefer off and box near ambient.
      const dep = trip ? times(trip).dep : 0;
      const minutesToLoad = trip ? (dep - t) / MIN_MS : Infinity;
      if (minutesToLoad > 0 && minutesToLoad < 90) {
        c = 4 + minutesToLoad / 12 + noise;
      } else {
        compressorOn = false;
        c = 16 + wave * 3 + noise * 2;
      }
    }
    const ex = activeExcursion(vehicleExcursions, t);
    if (ex && loaded) {
      const into = (t - Date.parse(ex.start)) / MIN_MS;
      const ramp = Math.min(1, into / 15);
      const recover = ex.minutes - into < 10 ? (ex.minutes - into) / 10 : 1;
      c = 3 + (ex.peakC - 3) * ramp * Math.max(0, recover) + noise * 0.6;
      // During the final cool-down the compressor is running again.
      if (ex.compressorFault && recover >= 1) compressorOn = false;
    }
    out.push({ at: new Date(t).toISOString(), celsius: round(c, 1), compressorOn, loaded });
  }
  return out;
}

function activeExcursion(list: { s: number; e: TempExcursion }[], t: number): TempExcursion | undefined {
  return list.find((x) => t >= x.s && t < x.s + x.e.minutes * MIN_MS)?.e;
}
