import type { FuelEntry, MaintenanceRecord, Route, Trip, Vehicle } from "./types";
import { round } from "./random";
import type { FreightEntry } from "./freight-import";
import type { MilkRates } from "./settings";
import { legKm, vehicleFuelStats, type Window } from "./fuel";

const istDate = (ms: number) => new Date(ms + 5.5 * 3_600_000).toISOString().slice(0, 10);

export interface ProfitLine {
  id: string;
  label: string;
  trips: number;
  loadedKm: number;
  emptyKm: number;
  emptyPct: number;
  /** Uploaded freight for trips that have it; ASSUMED (loaded km × assumed rate) for the rest. */
  revenue: number;
  /** The part of revenue that comes from uploaded freight. */
  freightRevenue: number;
  /** Trips with uploaded freight. */
  freightTrips: number;
  fuelCost: number;
  driverCost: number;
  tollCost: number;
  maintenanceCost: number;
  totalCost: number;
  margin: number;
  marginPct: number;
  costPerKm: number;
  revenuePerKm: number;
}

function rateFor(v: Vehicle, s: MilkRates): number {
  return v.category === "tanker" ? s.assumedRateTankerPerKm : s.assumedRateAcPerKm;
}

export function vehicleProfit(
  v: Vehicle,
  trips: Trip[],
  fuel: FuelEntry[],
  maintenance: MaintenanceRecord[],
  w: Window,
  s: MilkRates,
  /** Uploaded freight by trip id. */
  freight: Record<string, FreightEntry> = {},
): ProfitLine {
  const mine = trips.filter((t) => t.vehicleId === v.id && t.actualReturn && Date.parse(t.actualReturn) >= w.fromMs && Date.parse(t.actualReturn) <= w.toMs);
  const { loadedKm, emptyKm } = legKm(trips, v.id, w);
  const total = loadedKm + emptyKm;
  const fuelCost = vehicleFuelStats(v, fuel, trips, w).cost;
  const fromIso = istDate(w.fromMs);
  const toIso = istDate(w.toMs);
  const tripDays = mine.reduce((sum, t) => sum + Math.max(1, (Date.parse(t.simulated.return) - Date.parse(t.simulated.departure)) / 86_400_000), 0);
  const driverCost = Math.round(tripDays * s.assumedDriverCostPerDay);
  const tollCost = Math.round(total * s.assumedTollPerKm);
  const maintenanceCost = maintenance.filter((m) => m.vehicleId === v.id && m.on >= fromIso && m.on <= toIso).reduce((sum, m) => sum + m.cost, 0);
  const billed = mine.filter((t) => freight[t.id]);
  const billedKm = billed.reduce((sum, t) => sum + t.legs.filter((l) => l.kind === "loaded").reduce((a, l) => a + l.km, 0), 0);
  const freightRevenue = billed.reduce((sum, t) => sum + freight[t.id]!.amount, 0);
  const assumedKm = billed.length === mine.length ? 0 : Math.max(0, loadedKm - billedKm);
  const revenue = freightRevenue + Math.round(assumedKm * rateFor(v, s));
  const totalCost = fuelCost + driverCost + tollCost + maintenanceCost;
  const margin = revenue - totalCost;
  return {
    id: v.id,
    label: v.registration,
    trips: mine.length,
    loadedKm,
    emptyKm,
    emptyPct: total > 0 ? round((emptyKm / total) * 100, 0) : 0,
    revenue,
    freightRevenue,
    freightTrips: billed.length,
    fuelCost,
    driverCost,
    tollCost,
    maintenanceCost,
    totalCost,
    margin,
    marginPct: revenue > 0 ? round((margin / revenue) * 100, 1) : 0,
    costPerKm: total > 0 ? round(totalCost / total, 2) : 0,
    revenuePerKm: total > 0 ? round(revenue / total, 2) : 0,
  };
}

export function sumLines(id: string, label: string, lines: ProfitLine[]): ProfitLine {
  const add = (k: keyof ProfitLine) => lines.reduce((s, l) => s + (l[k] as number), 0);
  const loadedKm = add("loadedKm");
  const emptyKm = add("emptyKm");
  const total = loadedKm + emptyKm;
  const revenue = add("revenue");
  const totalCost = add("totalCost");
  const margin = revenue - totalCost;
  return {
    id,
    label,
    trips: add("trips"),
    loadedKm,
    emptyKm,
    emptyPct: total > 0 ? round((emptyKm / total) * 100, 0) : 0,
    revenue,
    freightRevenue: add("freightRevenue"),
    freightTrips: add("freightTrips"),
    fuelCost: add("fuelCost"),
    driverCost: add("driverCost"),
    tollCost: add("tollCost"),
    maintenanceCost: add("maintenanceCost"),
    totalCost,
    margin,
    marginPct: revenue > 0 ? round((margin / revenue) * 100, 1) : 0,
    costPerKm: total > 0 ? round(totalCost / total, 2) : 0,
    revenuePerKm: total > 0 ? round(revenue / total, 2) : 0,
  };
}

export function routeProfit(routes: Route[], vehicleLines: Map<string, ProfitLine>, vehiclesByRoute: Map<string, Vehicle[]>): ProfitLine[] {
  return routes.map((r) => {
    const lines = (vehiclesByRoute.get(r.id) ?? []).map((v) => vehicleLines.get(v.id)).filter((x): x is ProfitLine => !!x);
    return sumLines(r.id, r.name, lines);
  });
}
