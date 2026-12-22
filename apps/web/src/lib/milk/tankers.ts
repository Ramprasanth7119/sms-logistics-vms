/** Milk tanker analysis: loading points, odometer against GPS, road sections, corridors and low-mileage reasons. */
import type { Route, Trip, Vehicle } from "./types";
import { geofence } from "./geo";
import { Rng, round } from "./random";
import type { FleetView } from "./engine";
import type { Window } from "./fuel";

export interface TripPoint {
  id: string;
  name: string;
  role: "Loading" | "Unloading";
  arrivedAt?: string;
  leftAt?: string;
  waitMin?: number;
  litres?: number;
}

/** Every loading point and the unloading place of a trip, with times from the trip events. */
export function tripPoints(t: Trip, route: Route): TripPoint[] {
  const ids = [route.originId, ...route.stopIds];
  const rng = new Rng(`milk-${t.id}`);
  const shares = ids.map(() => rng.range(0.7, 1.3));
  const total = shares.reduce((a, b) => a + b, 0);
  let given = 0;
  const point = (id: string, role: TripPoint["role"]): TripPoint => {
    const enter = t.events.find((e) => e.kind === "geofence_enter" && e.geofenceId === id);
    const exit = t.events.find((e) => e.kind === "geofence_exit" && e.geofenceId === id && (!enter || e.at >= enter.at));
    return {
      id,
      name: geofence(id).name,
      role,
      arrivedAt: enter?.at,
      leftAt: exit?.at,
      waitMin: enter && exit ? Math.round((Date.parse(exit.at) - Date.parse(enter.at)) / 60_000) : undefined,
    };
  };
  const loading = ids.map((id, i) => {
    const p = point(id, "Loading");
    if (t.litresLoaded === undefined) return p;
    const litres = i === ids.length - 1 ? t.litresLoaded - given : Math.round((t.litresLoaded * shares[i]!) / total / 10) * 10;
    given += litres;
    return p.leftAt ? { ...p, litres } : p;
  });
  return [...loading, point(route.destinationId, "Unloading")];
}

export const milkCapacity = (v: Vehicle) => Number(/(\d+) KL/.exec(v.bodyLabel)?.[1] ?? 22) * 1000;

export interface OdoCheck {
  odoKm?: number;
  gpsKm: number;
  diffPct?: number;
  status: "ok" | "check" | "open" | "missing";
}
export function odometerCheck(t: Trip, allowedPct: number): OdoCheck {
  if (t.odometerOpen === undefined) return { gpsKm: t.gpsKm, status: "missing" };
  if (t.odometerClose === undefined) return { gpsKm: t.gpsKm, status: t.actualReturn ? "missing" : "open" };
  const odoKm = t.odometerClose - t.odometerOpen;
  if (!t.actualReturn) return { odoKm, gpsKm: t.gpsKm, status: "open" };
  const diffPct = t.gpsKm > 0 ? round(((odoKm - t.gpsKm) / t.gpsKm) * 100, 1) : 0;
  return { odoKm, gpsKm: t.gpsKm, diffPct, status: Math.abs(diffPct) > allowedPct ? "check" : "ok" };
}

export type RoadKind = "Normal" | "Bad road" | "Uphill" | "Downhill";
export interface RoadSection {
  fromKm: number;
  toKm: number;
  kind: RoadKind;
}
/** SIMULATED road sections. With real GPS these would come from speed, vibration and height data. */
export function roadSections(route: Route): RoadSection[] {
  const rng = new Rng(`road-${route.id}`);
  const n = Math.max(5, Math.round(route.distanceKm / 35));
  const hilly = route.corridor === "Tirupati";
  const out: RoadSection[] = [];
  let at = 0;
  for (let i = 0; i < n; i++) {
    const to = i === n - 1 ? route.distanceKm : Math.round(((i + 1) / n) * route.distanceKm + rng.range(-5, 5));
    const r = rng.float();
    const kind: RoadKind = hilly
      ? r < 0.5 ? "Normal" : r < 0.65 ? "Bad road" : r < 0.85 ? "Uphill" : "Downhill"
      : r < 0.62 ? "Normal" : r < 0.76 ? "Bad road" : r < 0.88 ? "Uphill" : "Downhill";
    const last = out[out.length - 1];
    if (last?.kind === kind) last.toKm = to;
    else out.push({ fromKm: at, toKm: to, kind });
    at = to;
  }
  return out;
}
export const hardRoadPct = (route: Route) =>
  Math.round((roadSections(route).filter((s) => s.kind === "Bad road" || s.kind === "Uphill").reduce((a, s) => a + s.toKm - s.fromKm, 0) / route.distanceKm) * 100);

export interface MileageReason {
  text: string;
  /** True when records prove it; false = a likely cause. */
  confirmed: boolean;
}
export interface TankerMileage {
  vehicle: Vehicle;
  route?: Route;
  kmpl: number | null;
  vehicleTarget: number;
  routeTarget: number | null;
  pct: number | null;
  low: boolean;
  loadedPct: number;
  reasons: MileageReason[];
}

const inW = (iso: string | undefined, w: Window) => !!iso && Date.parse(iso) >= w.fromMs && Date.parse(iso) <= w.toMs;

export function tankerMileage(view: FleetView): TankerMileage[] {
  const w = view.windows.last30;
  return view.vehicles
    .filter((v) => v.category === "tanker")
    .map((v) => {
      const st = view.fuelStats30.get(v.id)!;
      const mine = view.trips.filter((t) => t.vehicleId === v.id && inW(t.actualReturn, w));
      const route = view.ds.routes.find((r) => r.id === (mine[0] ?? view.trips.find((t) => t.vehicleId === v.id))?.routeId);
      const low = st.achievementPct !== null && st.achievementPct < view.settings.lowMileagePct;
      const loadedPct = st.gpsKm > 0 ? Math.round((st.loadedKm / st.gpsKm) * 100) : 0;
      const reasons: MileageReason[] = [];
      if (low) {
        const halts = mine.flatMap((t) => t.stoppages.filter((s) => !s.explained));
        if (halts.length) reasons.push({ text: `${halts.length} unplanned ${halts.length === 1 ? "halt" : "halts"}, ${halts.reduce((a, s) => a + s.minutes, 0)} min in total, with load on board`, confirmed: true });
        const score = view.driverScores.find((d) => d.driverId === v.driverId);
        if (score && score.idlingHours >= 4) reasons.push({ text: `Engine idling for ${score.idlingHours} h in 30 days`, confirmed: true });
        if (st.litresSinceFull > 0) reasons.push({ text: `${st.litresSinceFull} L of part refills are not settled by a full tank yet`, confirmed: true });
        const slow = mine.filter((t) => t.delayMinutes >= view.settings.delayThresholdMin && !t.delayReasonConfirmed).length;
        if (slow) reasons.push({ text: `${slow} ${slow === 1 ? "trip" : "trips"} ran slowly, likely traffic`, confirmed: false });
        if (route && hardRoadPct(route) >= 25) reasons.push({ text: `${hardRoadPct(route)}% of the route is bad road or uphill (simulated)`, confirmed: false });
        reasons.push({ text: "Tyre pressure, injectors or a dragging brake: check at the next service", confirmed: false });
      }
      return { vehicle: v, route, kmpl: st.kmpl, vehicleTarget: v.targetKmpl, routeTarget: route?.targetKmpl ?? null, pct: st.achievementPct, low, loadedPct, reasons };
    })
    .sort((a, b) => (a.pct ?? 999) - (b.pct ?? 999));
}

export interface CorridorStats {
  corridor: string;
  vehicles: number;
  trips: number;
  km: number;
  kmpl: number | null;
  target: number;
  onTimePct: number;
  loadingWait: number;
  unloadingWait: number;
  avgLitres: number;
  haltsPer10Trips: number;
  hardRoadPct: number;
}
export const CORRIDORS = ["Tirupati", "Bangalore–Krishnagiri"];
/** Tirupati routes and Bangalore–Krishnagiri routes, side by side. */
export function corridorStats(view: FleetView, w: Window): CorridorStats[] {
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  return CORRIDORS.map((corridor) => {
    const routes = view.ds.routes.filter((r) => r.clientId === "shreeja" && r.corridor === corridor);
    const trips = view.trips.filter((t) => routes.some((r) => r.id === t.routeId) && inW(t.actualReturn, w));
    const ids = [...new Set(trips.map((t) => t.vehicleId))];
    const kmpl = ids.flatMap((id) => view.fuelStats30.get(id)?.kmpl ?? []);
    return {
      corridor,
      vehicles: ids.length,
      trips: trips.length,
      km: Math.round(trips.reduce((a, t) => a + t.gpsKm, 0)),
      kmpl: kmpl.length ? round(avg(kmpl), 2) : null,
      target: round(avg(routes.map((r) => r.targetKmpl)), 2),
      onTimePct: trips.length ? Math.round((trips.filter((t) => t.delayMinutes < view.settings.delayThresholdMin).length / trips.length) * 100) : 100,
      loadingWait: Math.round(avg(trips.map((t) => t.loadingWaitMinutes))),
      unloadingWait: Math.round(avg(trips.map((t) => t.unloadingWaitMinutes))),
      avgLitres: Math.round(avg(trips.map((t) => t.litresLoaded ?? 0))),
      haltsPer10Trips: trips.length ? round((trips.reduce((a, t) => a + t.stoppages.filter((s) => !s.explained).length, 0) / trips.length) * 10, 1) : 0,
      hardRoadPct: Math.round(avg(routes.map(hardRoadPct))),
    };
  });
}
