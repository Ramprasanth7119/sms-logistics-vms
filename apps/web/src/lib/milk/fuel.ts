import type { FuelEntry, Trip, Vehicle } from "./types";
import { round } from "./random";

export type FuelAnomalyKind = "duplicate" | "over_capacity" | "odometer_backwards" | "low_mileage" | "odo_gps_mismatch";

export interface FuelAnomaly {
  kind: FuelAnomalyKind;
  vehicleId: string;
  entryId?: string;
  at: string;
  detail: string;
}

export interface VehicleFuelStats {
  vehicleId: string;
  litres: number;
  cost: number;
  fills: number;
  gpsKm: number;
  loadedKm: number;
  emptyKm: number;
  /** Full-to-full mileage, km per litre (GPS km / litres between first and last full fill). */
  kmpl: number | null;
  targetKmpl: number;
  achievementPct: number | null;
  costPerKm: number | null;
  avgRate: number | null;
  /** Part refills after the last full tank: carried forward until the next full tank settles them. */
  litresSinceFull: number;
}

export interface Window {
  fromMs: number;
  toMs: number;
}

const inWindow = (iso: string, w: Window) => {
  const t = Date.parse(iso);
  return t >= w.fromMs && t <= w.toMs;
};

/** Loaded / empty km of completed legs in the window, by leg kind from trip records. */
export function legKm(trips: Trip[], vehicleId: string, w: Window): { loadedKm: number; emptyKm: number } {
  let loadedKm = 0;
  let emptyKm = 0;
  for (const t of trips) {
    if (t.vehicleId !== vehicleId || !t.actualReturn || !inWindow(t.actualReturn, w)) continue;
    for (const l of t.legs) {
      if (l.kind === "loaded") loadedKm += l.km;
      else emptyKm += l.km;
    }
  }
  return { loadedKm: round(loadedKm, 0), emptyKm: round(emptyKm, 0) };
}

export function vehicleFuelStats(vehicle: Vehicle, fuel: FuelEntry[], trips: Trip[], w: Window): VehicleFuelStats {
  const entries = fuel.filter((f) => f.vehicleId === vehicle.id && inWindow(f.at, w)).sort((a, b) => a.at.localeCompare(b.at));
  const clean = dedupe(entries);
  const litres = round(clean.reduce((s, f) => s + f.litres, 0), 1);
  const cost = Math.round(clean.reduce((s, f) => s + f.amount, 0));
  const { loadedKm, emptyKm } = legKm(trips, vehicle.id, w);
  const gpsKm = loadedKm + emptyKm;

  // Full-to-full: GPS km driven between the first and last full fills ÷ litres of every fill after the first,
  // including part refills in between. Part refills after the last full tank are carried forward.
  let kmpl: number | null = null;
  const possible = clean.filter((f) => f.litres <= vehicle.tankLitres);
  const fulls = possible.filter((f) => f.fullTank);
  const lastFull = fulls[fulls.length - 1];
  const litresSinceFull = round(possible.filter((f) => !f.fullTank && (!lastFull || f.at > lastFull.at)).reduce((s, f) => s + f.litres, 0), 1);
  if (fulls.length >= 2) {
    const first = fulls[0]!;
    const last = fulls[fulls.length - 1]!;
    const span: Window = { fromMs: Date.parse(first.at), toMs: Date.parse(last.at) };
    const km = legKm(trips, vehicle.id, span);
    const l = possible.filter((f) => f.at > first.at && f.at <= last.at).reduce((s, f) => s + f.litres, 0);
    if (l > 0) kmpl = round((km.loadedKm + km.emptyKm) / l, 2);
  }
  return {
    vehicleId: vehicle.id,
    litres,
    cost,
    fills: clean.length,
    gpsKm,
    loadedKm,
    emptyKm,
    kmpl,
    targetKmpl: vehicle.targetKmpl,
    achievementPct: kmpl === null ? null : round((kmpl / vehicle.targetKmpl) * 100, 0),
    costPerKm: gpsKm > 0 ? round(cost / gpsKm, 2) : null,
    avgRate: litres > 0 ? round(cost / litres, 2) : null,
    litresSinceFull,
  };
}

/** Drop exact duplicates (same vehicle + litres within 2 hours); they are reported as anomalies instead. */
function dedupe(entries: FuelEntry[]): FuelEntry[] {
  return entries.filter((f, i) => !entries.slice(0, i).some((p) => isDuplicate(p, f)));
}

function isDuplicate(a: FuelEntry, b: FuelEntry): boolean {
  return a.vehicleId === b.vehicleId && a.litres === b.litres && Math.abs(Date.parse(a.at) - Date.parse(b.at)) < 2 * 3_600_000;
}

export function fuelAnomalies(
  vehicles: Vehicle[],
  fuel: FuelEntry[],
  trips: Trip[],
  w: Window,
  opts: { lowMileagePct: number; odoMismatchPct: number },
): FuelAnomaly[] {
  const out: FuelAnomaly[] = [];
  for (const v of vehicles) {
    const entries = fuel.filter((f) => f.vehicleId === v.id).sort((a, b) => a.at.localeCompare(b.at));
    entries.forEach((f, i) => {
      if (!inWindow(f.at, w)) return;
      const dup = entries.slice(0, i).find((p) => isDuplicate(p, f));
      if (dup) out.push({ kind: "duplicate", vehicleId: v.id, entryId: f.id, at: f.at, detail: `Same ${f.litres} L entered twice within 2 hours (${dup.id} and ${f.id}).` });
      if (f.litres > v.tankLitres) out.push({ kind: "over_capacity", vehicleId: v.id, entryId: f.id, at: f.at, detail: `${f.litres} L is more than the ${v.tankLitres} L tank.` });
      const prev = entries[i - 1];
      if (prev && !isDuplicate(prev, f) && f.odometerKm < prev.odometerKm) out.push({ kind: "odometer_backwards", vehicleId: v.id, entryId: f.id, at: f.at, detail: `Odometer ${f.odometerKm.toLocaleString("en-IN")} km is lower than the previous fill (${prev.odometerKm.toLocaleString("en-IN")} km).` });
    });
    const stats = vehicleFuelStats(v, fuel, trips, w);
    if (stats.achievementPct !== null && stats.achievementPct < opts.lowMileagePct) {
      out.push({ kind: "low_mileage", vehicleId: v.id, at: new Date(w.toMs).toISOString(), detail: `${stats.kmpl} km/L against a ${v.targetKmpl} km/L target (${stats.achievementPct}%).` });
    }
    // Odometer distance vs GPS distance, using consecutive valid fills.
    const valid = entries.filter((f) => inWindow(f.at, w) && f.litres <= v.tankLitres);
    const a = valid[0];
    const b = valid[valid.length - 1];
    if (a && b && b.odometerKm > a.odometerKm) {
      const odoKm = b.odometerKm - a.odometerKm;
      const km = legKm(trips, v.id, { fromMs: Date.parse(a.at), toMs: Date.parse(b.at) });
      const gps = km.loadedKm + km.emptyKm;
      if (gps > 0) {
        const diff = ((odoKm - gps) / gps) * 100;
        if (Math.abs(diff) > opts.odoMismatchPct) {
          out.push({ kind: "odo_gps_mismatch", vehicleId: v.id, at: b.at, detail: `Odometer shows ${odoKm.toLocaleString("en-IN")} km but GPS recorded ${gps.toLocaleString("en-IN")} km (${diff > 0 ? "+" : ""}${round(diff, 1)}%).` });
        }
      }
    }
  }
  return out.sort((x, y) => y.at.localeCompare(x.at));
}
