/**
 * One computed view of the fleet for a moment in time. Every page reads from
 * this, so numbers agree across modules.
 */
import type { Alert, FleetDataset, LivePosition, Severity, Trip, Vehicle } from "./types";
import { DAY_MS, generateDataset, HISTORY_DAYS, istMidnight, tripAt } from "./generate";
import { round } from "./random";
import { routeById } from "./routes";
import { livePosition, temperatureSeries } from "./telemetry";
import { driverScores, type DriverScore } from "./drivers";
import { fuelAnomalies, vehicleFuelStats, type FuelAnomaly, type VehicleFuelStats, type Window } from "./fuel";
import { documentItems, licenceItems, maintenanceSummary, serviceDue, type DocItem } from "./maintenance";
import type { MilkSettings } from "./settings";
import { currentTempStatus, findExcursions, type TempExcursionResult, type TempStatus } from "./temperature";

export interface TempIncident extends TempExcursionResult {
  vehicleId: string;
  tripId?: string;
}

export interface FleetView {
  ds: FleetDataset;
  settings: MilkSettings;
  nowMs: number;
  today0: number;
  /** Vehicles in scope. */
  vehicles: Vehicle[];
  vehicleById: Map<string, Vehicle>;
  /** Trips with time-dependent fields resolved at `nowMs`. */
  trips: Trip[];
  windows: { last30: Window; yesterday: Window; today: Window; last24h: Window };
  fuelStats30: Map<string, VehicleFuelStats>;
  fuelAnomalies: FuelAnomaly[];
  tempIncidents: TempIncident[];
  tempStatus: Map<string, TempStatus>;
  docs: DocItem[];
  driverScores: DriverScore[];
  alerts: Alert[];
}

const cache = new Map<string, FleetDataset>();

export function datasetFor(settings: MilkSettings, snapshotMs: number): FleetDataset {
  const key = `${settings.scenario}|${snapshotMs}`;
  let ds = cache.get(key);
  if (!ds) {
    ds = generateDataset(settings.scenario, snapshotMs);
    cache.clear();
    cache.set(key, ds);
  }
  return ds;
}

/**
 * One computed view of the sample fleet at `nowMs`. `snapshotMs` fixes the generated data (one
 * day = one dataset); `nowMs` is the clock inside it.
 */
export function buildView(settings: MilkSettings, snapshotMs: number, nowMs: number): FleetView {
  const ds = datasetFor(settings, snapshotMs);
  const vehicles = ds.vehicles;
  const vehicleById = new Map(ds.vehicles.map((v) => [v.id, v]));
  const today0 = istMidnight(nowMs);
  const windows = {
    last30: { fromMs: today0 - HISTORY_DAYS * DAY_MS, toMs: nowMs },
    yesterday: { fromMs: today0 - DAY_MS, toMs: today0 - 1 },
    today: { fromMs: today0, toMs: nowMs },
    last24h: { fromMs: nowMs - DAY_MS, toMs: nowMs },
  };
  const trips = ds.trips.filter((t) => Date.parse(t.plannedDeparture) <= nowMs + 18 * 3_600_000).map((t) => {
    const at = tripAt(t, nowMs);
    // A running trip has no closing odometer reading yet.
    return !at.actualReturn && at.odometerClose !== undefined ? { ...at, odometerClose: undefined } : at;
  });

  const fuelStats30 = new Map(vehicles.map((v) => [v.id, vehicleFuelStats(v, ds.fuel, trips, windows.last30)]));
  const anomalies = fuelAnomalies(vehicles, ds.fuel, trips, windows.last30, settings);

  const rule = { thresholdC: settings.tempThresholdC, sustainMin: settings.tempSustainMin, monitorEmptyLegs: settings.monitorEmptyLegs };
  const tempIncidents: TempIncident[] = [];
  const tempStatus = new Map<string, TempStatus>();
  for (const v of vehicles) {
    if (!v.hasTemperatureSensor) {
      tempStatus.set(v.id, "no_sensor");
      continue;
    }
    // Last 48 h for alerts and status; history from planted excursions for older days.
    const readings = temperatureSeries(ds, v, nowMs - 2 * DAY_MS, nowMs);
    tempStatus.set(v.id, currentTempStatus(readings.slice(-24), rule));
    for (const ex of findExcursions(readings, rule)) {
      tempIncidents.push({ ...ex, vehicleId: v.id, tripId: tripAtTime(trips, v.id, Date.parse(ex.start))?.id });
    }
  }
  // Older incidents (3–30 days) from sampled windows around known excursions.
  for (const e of ds.excursions) {
    const s = Date.parse(e.start);
    if (s >= nowMs - 2 * DAY_MS || s > nowMs) continue;
    const v = vehicleById.get(e.vehicleId);
    if (!v) continue;
    const readings = temperatureSeries(ds, v, s - 30 * 60_000, s + (e.minutes + 30) * 60_000);
    for (const ex of findExcursions(readings, rule)) tempIncidents.push({ ...ex, vehicleId: v.id, tripId: e.tripId });
  }
  tempIncidents.sort((a, b) => b.start.localeCompare(a.start));

  const docs = documentItems(vehicles, nowMs, settings.docWarnDays);
  const scores = driverScores(
    ds.drivers.filter((d) => vehicles.some((v) => v.driverId === d.id)),
    trips.filter((t) => Date.parse(t.plannedDeparture) >= windows.last30.fromMs),
    fuelStats30,
    settings.delayThresholdMin,
  );

  const view: FleetView = {
    ds,
    settings,
    nowMs,
    today0,
    vehicles,
    vehicleById,
    trips,
    windows,
    fuelStats30,
    fuelAnomalies: anomalies,
    tempIncidents,
    tempStatus,
    docs,
    driverScores: scores,
    alerts: [],
  };
  view.alerts = buildAlerts(view);
  return view;
}

function tripAtTime(trips: Trip[], vehicleId: string, ms: number): Trip | undefined {
  return trips.find((t) => t.vehicleId === vehicleId && Date.parse(t.simulated.departure) - t.loadingWaitMinutes * 60_000 <= ms && Date.parse(t.simulated.return) >= ms);
}

export function positions(view: FleetView, atMs: number): LivePosition[] {
  return view.vehicles.map((v) => livePosition(view.ds, v, atMs));
}

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });

function buildAlerts(view: FleetView): Alert[] {
  const { settings: s, nowMs, vehicles, trips } = view;
  const out: Alert[] = [];
  const reg = (id: string) => view.vehicleById.get(id)?.registration ?? id;
  const push = (a: Omit<Alert, "id">) => out.push({ ...a, id: `${a.type}-${a.vehicleId}-${a.at}-${a.sourceId ?? ""}` });

  for (const inc of view.tempIncidents) {
    if (Date.parse(inc.start) < nowMs - DAY_MS) continue;
    if (!inc.isIncident && !inc.ongoing) continue;
    const sev: Severity = inc.isIncident ? (inc.loaded ? "critical" : "warning") : "info";
    push({
      type: "temperature",
      severity: sev,
      vehicleId: inc.vehicleId,
      at: inc.start,
      title: inc.ongoing
        ? `${inc.isIncident ? "Cold-chain breach" : "Temperature rising"}: ${inc.maxC} °C for ${inc.minutesAbove} min`
        : `Cold-chain breach: ${inc.minutesAbove} min above ${s.tempThresholdC} °C`,
      detail: `${reg(inc.vehicleId)} ${inc.loaded ? "loaded" : "empty"}, peak ${inc.maxC} °C since ${fmtTime(inc.start)}${inc.compressorOffSamples > 0 ? ", reefer compressor reported OFF" : ""}. Rule: above ${s.tempThresholdC} °C for ${s.tempSustainMin} min.`,
      sourceId: inc.tripId,
    });
  }
  for (const t of trips) {
    const dep = Date.parse(t.plannedDeparture);
    if (dep < nowMs - DAY_MS * 1.5) continue;
    if ((t.status === "delayed" || (t.actualArrival && Date.parse(t.actualArrival) > nowMs - DAY_MS)) && t.delayMinutes >= s.delayThresholdMin) {
      push({
        type: "delay",
        severity: t.delayMinutes >= 120 ? "critical" : "warning",
        vehicleId: t.vehicleId,
        at: t.actualArrival ?? new Date(Math.min(nowMs, dep + t.delayMinutes * 60_000)).toISOString(),
        title: `${t.actualArrival ? "Arrived" : "Running"} ${t.delayMinutes} min late`,
        detail: `${routeById(t.routeId).name}. ${t.delayReason ?? "Cause not yet known."}`,
        sourceId: t.id,
      });
    }
    for (const st of t.stoppages) {
      if (st.explained || st.minutes < s.stoppageThresholdMin || Date.parse(st.at) < nowMs - DAY_MS) continue;
      push({ type: "stoppage", severity: "warning", vehicleId: t.vehicleId, at: st.at, title: `Unscheduled halt: ${st.minutes} min`, detail: `${st.label} on ${routeById(t.routeId).name}.`, sourceId: t.id });
    }
    if (t.deviationKm > 0 && t.actualDeparture && Date.parse(t.actualDeparture) > nowMs - DAY_MS) {
      push({ type: "deviation", severity: "warning", vehicleId: t.vehicleId, at: t.actualDeparture, title: `Route deviation: ${t.deviationKm} km`, detail: `Left the ${routeById(t.routeId).corridor} corridor.`, sourceId: t.id });
    }
  }
  for (const a of view.fuelAnomalies) {
    push({
      type: a.kind === "low_mileage" ? "low_mileage" : "fuel_anomaly",
      severity: a.kind === "over_capacity" || a.kind === "odometer_backwards" ? "warning" : "info",
      vehicleId: a.vehicleId,
      at: a.at,
      title: { duplicate: "Duplicate fuel entry", over_capacity: "Fuel above tank capacity", odometer_backwards: "Odometer went backwards", low_mileage: "Low mileage", odo_gps_mismatch: "Odometer vs GPS mismatch" }[a.kind],
      detail: a.detail,
      sourceId: a.entryId,
    });
  }
  for (const d of view.docs) {
    if (d.status === "valid") continue;
    push({
      type: "document",
      severity: d.status === "expired" ? "critical" : "info",
      vehicleId: d.vehicleId,
      at: new Date(view.today0).toISOString(),
      title: d.status === "expired" ? `${d.kind} expired ${Math.abs(d.daysLeft)} days ago` : `${d.kind} expires in ${d.daysLeft} days`,
      detail: `${d.kind} ${d.number}, valid till ${d.expiresOn}.`,
    });
  }
  for (const v of vehicles) {
    const sd = serviceDue(v);
    if (sd.status !== "ok") push({ type: "maintenance", severity: sd.status === "overdue" ? "warning" : "info", vehicleId: v.id, at: new Date(view.today0).toISOString(), title: sd.status === "overdue" ? `Service overdue by ${Math.abs(sd.kmLeft).toLocaleString("en-IN")} km` : `Service due in ${sd.kmLeft.toLocaleString("en-IN")} km`, detail: `Odometer ${v.odometerKm.toLocaleString("en-IN")} km; next service at ${v.nextServiceKm.toLocaleString("en-IN")} km.` });
  }
  const since = new Date(nowMs - 120 * DAY_MS).toISOString().slice(0, 10);
  for (const m of maintenanceSummary(vehicles, view.ds.maintenance, since)) {
    if (m.breakdowns >= 2) push({ type: "maintenance", severity: "warning", vehicleId: m.vehicleId, at: new Date(view.today0).toISOString(), title: `${m.breakdowns} breakdowns in 120 days`, detail: `Maintenance spend ₹${m.totalCost.toLocaleString("en-IN")} in the period. Inspect before the next long trip.` });
  }
  for (const v of vehicles) {
    const p = livePosition(view.ds, v, nowMs);
    if (p.state === "offline") push({ type: "gps_offline", severity: "warning", vehicleId: v.id, at: p.updatedAt, title: "GPS not reporting", detail: `Last ${v.gpsProvider} ping at ${fmtTime(p.updatedAt)}. Check the device or the provider feed.` });
  }
  for (const l of licenceItems(view.ds.drivers.filter((d) => vehicles.some((v) => v.driverId === d.id)), nowMs, s.docWarnDays)) {
    push({ type: "document", severity: l.status === "expired" ? "critical" : "info", vehicleId: l.driver.vehicleId, at: new Date(view.today0).toISOString(), title: `Driver licence ${l.status === "expired" ? "expired" : `expires in ${l.daysLeft} days`}`, detail: `${l.driver.name}, licence valid till ${l.driver.licenceExpiresOn}.` });
  }
  const rank: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || b.at.localeCompare(a.at));
}

/** Headline counts for the Command Center. */
export function fleetCounts(view: FleetView, pos: LivePosition[]) {
  const active = pos.filter((p) => p.state === "moving" || p.state === "idle" || p.state === "loading");
  const todays = view.trips.filter((t) => Date.parse(t.plannedDeparture) >= view.today0 - 12 * 3_600_000 && t.status !== "planned" && !t.actualReturn);
  const delayed = view.trips.filter((t) => t.status === "delayed");
  const today = view.windows.today;
  const completedToday = view.trips.filter((t) => t.actualArrival && Date.parse(t.actualArrival) >= today.fromMs);
  const kmToday = view.trips.reduce((s, t) => s + kmInWindow(t, today.fromMs, today.toMs), 0);
  const fuelToday = view.ds.fuel.filter((f) => Date.parse(f.at) >= today.fromMs && Date.parse(f.at) <= today.toMs);
  const tempAlerts = view.alerts.filter((a) => a.type === "temperature" && a.severity !== "info").length;
  const maintAlerts = view.alerts.filter((a) => a.type === "maintenance" || (a.type === "document" && a.severity === "critical")).length;
  const onTime = view.trips.filter((t) => t.actualArrival && Date.parse(t.actualArrival) >= view.windows.last30.fromMs);
  const onTimePct = onTime.length ? round((onTime.filter((t) => t.delayMinutes < view.settings.delayThresholdMin).length / onTime.length) * 100, 1) : 0;
  let loaded = 0;
  let total = 0;
  for (const st of view.fuelStats30.values()) {
    loaded += st.loadedKm;
    total += st.loadedKm + st.emptyKm;
  }
  return {
    registered: view.vehicles.length,
    active: active.length,
    inTransit: pos.filter((p) => p.state === "moving").length,
    idle: pos.filter((p) => p.state === "idle" || p.state === "stopped").length,
    loading: pos.filter((p) => p.state === "loading").length,
    offline: pos.filter((p) => p.state === "offline").length,
    delayed: delayed.length,
    tripsRunning: todays.length,
    completedToday: completedToday.length,
    tempAlerts,
    maintAlerts,
    kmToday: Math.round(kmToday),
    fuelLitresToday: round(fuelToday.reduce((s, f) => s + f.litres, 0), 0),
    onTimePct,
    loadedSharePct: total ? round((loaded / total) * 100, 0) : 0,
  };
}

/** Km driven by a trip inside a time window, assuming even speed per leg. */
export function kmInWindow(t: Trip, fromMs: number, toMs: number): number {
  const dep = Date.parse(t.simulated.departure);
  const arr = Date.parse(t.simulated.arrival);
  const rs = Date.parse(t.simulated.returnStart);
  const ret = Date.parse(t.simulated.return);
  const overlap = (a: number, b: number) => Math.max(0, Math.min(b, toMs) - Math.max(a, fromMs)) / (b - a);
  return (t.legs[0]?.km ?? 0) * overlap(dep, arr) + (t.legs[1]?.km ?? 0) * overlap(rs, ret);
}

/** Daily km series for charts (last N days). */
export function dailySeries(view: FleetView, days: number) {
  const out: { date: string; label: string; km: number; trips: number; delayed: number; litres: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const from = view.today0 - i * DAY_MS;
    const to = Math.min(from + DAY_MS - 1, view.nowMs);
    const km = view.trips.reduce((s, t) => s + kmInWindow(t, from, to), 0);
    const arrived = view.trips.filter((t) => t.actualArrival && Date.parse(t.actualArrival) >= from && Date.parse(t.actualArrival) <= to);
    const litres = view.ds.fuel.filter((f) => Date.parse(f.at) >= from && Date.parse(f.at) <= to).reduce((s, f) => s + f.litres, 0);
    const d = new Date(from + 5.5 * 3_600_000);
    out.push({
      date: d.toISOString().slice(0, 10),
      label: d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" }),
      km: Math.round(km),
      trips: arrived.length,
      delayed: arrived.filter((t) => t.delayMinutes >= view.settings.delayThresholdMin).length,
      litres: Math.round(litres),
    });
  }
  return out;
}
