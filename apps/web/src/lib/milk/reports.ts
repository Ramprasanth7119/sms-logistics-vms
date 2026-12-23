/** Ready-made reports for a day, week or month, split by vehicle type and company. Same numbers as the screens. */
import type { ClientId, VehicleCategory } from "./types";
import { DAY_MS } from "./generate";
import { attendanceMarks } from "./driver-periods";
import { kmInWindow, type FleetView } from "./engine";
import { vehicleFuelStats, type Window } from "./fuel";
import { sumLines, vehicleProfit } from "./profit";
import type { MilkRates } from "./settings";
import { odometerCheck, tripPoints } from "./tankers";

export type ReportPeriod = "day" | "week" | "month";
export interface ReportFilter {
  period: ReportPeriod;
  category: "all" | VehicleCategory;
  clientId: "all" | ClientId;
}
export type Cell = string | number;
export interface ReportTable {
  id: string;
  title: string;
  description: string;
  headers: string[];
  rows: Cell[][];
  /** Shown under the table, e.g. what is assumed. */
  note?: string;
}

const time = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }) : "");
const day = (iso: string) => istDate(Date.parse(iso));

export function reportWindow(view: FleetView, p: ReportPeriod): Window {
  if (p === "day") return view.windows.yesterday;
  return { fromMs: view.today0 - (p === "week" ? 6 : 29) * DAY_MS, toMs: view.nowMs };
}

const istDate = (ms: number) => new Date(ms + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** `money`: rates for the profit table. Only the admin login passes them; without them there is no profit table. */
export function buildReports(view: FleetView, f: ReportFilter, money?: MilkRates): ReportTable[] {
  const w = reportWindow(view, f.period);
  const inW = (iso?: string) => !!iso && Date.parse(iso) >= w.fromMs && Date.parse(iso) <= w.toMs;
  const vehicles = view.vehicles.filter((v) => (f.category === "all" || v.category === f.category) && (f.clientId === "all" || v.clientId === f.clientId));
  const ids = new Set(vehicles.map((v) => v.id));
  const reg = (id: string) => view.vehicleById.get(id)?.registration ?? id;
  const client = (id: ClientId) => view.ds.clients.find((c) => c.id === id)?.shortName ?? id;
  const clientOfVehicle = (id: string) => client(view.vehicleById.get(id)!.clientId);
  const driver = (id: string) => view.ds.drivers.find((d) => d.id === id)?.name ?? id;
  const route = (id: string) => view.ds.routes.find((r) => r.id === id)!;
  const trips = view.trips.filter((t) => ids.has(t.vehicleId));
  const arrived = trips.filter((t) => inW(t.actualArrival)).sort((a, b) => b.actualArrival!.localeCompare(a.actualArrival!));
  const late = (t: (typeof trips)[number]) => t.delayMinutes >= view.settings.delayThresholdMin;
  const fuel = new Map(vehicles.map((v) => [v.id, vehicleFuelStats(v, view.ds.fuel, view.trips, w)]));
  const temps = view.tempIncidents.filter((i) => ids.has(i.vehicleId) && inW(i.start));
  const km = trips.reduce((s, t) => s + kmInWindow(t, w.fromMs, w.toMs), 0);
  const sumFuel = (k: "litres" | "cost") => [...fuel.values()].reduce((s, x) => s + x[k], 0);
  const from = istDate(w.fromMs);
  const to = istDate(w.toMs);
  const maint = view.ds.maintenance.filter((m) => ids.has(m.vehicleId) && m.on >= from && m.on <= to);
  // Attendance marks: index 29 is today.
  const firstDay = 29 - Math.round((view.today0 - w.fromMs) / DAY_MS);
  const lastDay = f.period === "day" ? 28 : 29;

  const out: ReportTable[] = [
    {
      id: "summary",
      title: "Summary",
      description: "Main numbers for the period",
      headers: ["Item", "Value"],
      rows: [
        ["Vehicles", vehicles.length],
        ["Vehicles that ran", new Set(trips.filter((t) => kmInWindow(t, w.fromMs, w.toMs) > 0).map((t) => t.vehicleId)).size],
        ["Trips arrived", arrived.length],
        ["Trips late", arrived.filter(late).length],
        ["On time (%)", arrived.length ? Math.round((arrived.filter((t) => !late(t)).length / arrived.length) * 100) : "-"],
        ["Distance (km)", Math.round(km)],
        ["Diesel (litres)", Math.round(sumFuel("litres"))],
        ["Diesel cost (₹)", Math.round(sumFuel("cost"))],
        ["Temperature incidents", temps.filter((i) => i.isIncident).length],
        ["Maintenance cost (₹)", maint.reduce((s, m) => s + m.cost, 0)],
      ],
    },
    {
      id: "delay",
      title: "Route and delay",
      description: "Every trip that arrived, planned against actual",
      headers: ["Date", "Trip", "Vehicle", "Company", "Driver", "Route", "Planned arrival", "Actual arrival", "Late by (min)", "Loading wait (min)", "Unloading wait (min)", "Unplanned halts", "Reason", "Reason proven"],
      rows: arrived.map((t) => [
        day(t.actualArrival!), t.id, reg(t.vehicleId), client(t.clientId), driver(t.driverId), route(t.routeId).name,
        time(t.plannedArrival), time(t.actualArrival), Math.max(0, t.delayMinutes), t.loadingWaitMinutes, t.unloadingWaitMinutes,
        t.stoppages.filter((s) => !s.explained).length,
        late(t) ? (t.delayReason ?? "Not known") : "",
        late(t) ? (t.delayReasonConfirmed ? "Yes" : "No, likely cause") : "",
      ]),
    },
    {
      id: "temperature",
      title: "Temperature",
      description: `Times a container went above ${view.settings.tempThresholdC} °C`,
      headers: ["Date", "Vehicle", "Company", "Start", "Minutes above limit", "Highest °C", "Load", "Reefer off", "Result"],
      rows: temps.map((i) => [day(i.start), reg(i.vehicleId), clientOfVehicle(i.vehicleId), time(i.start), i.minutesAbove, i.maxC, i.loaded ? "Loaded" : "Empty", i.compressorOffSamples > 0 ? "Yes" : "No", i.isIncident ? "Incident" : i.ongoing ? "Rising now" : "Short rise"]),
      note: "Temperature readings are simulated.",
    },
    {
      id: "mileage",
      title: "Diesel and mileage",
      description: "Diesel, distance and km per litre for each vehicle",
      headers: ["Vehicle", "Company", "Type", "Litres", "Diesel cost (₹)", "Loaded km", "Empty km", "km per litre", "Target", "Target reached (%)", "Diesel cost per km (₹)"],
      rows: vehicles.map((v) => {
        const s = fuel.get(v.id)!;
        return [v.registration, client(v.clientId), v.category === "tanker" ? "Tanker" : "A/C", Math.round(s.litres), s.cost, s.loadedKm, s.emptyKm, s.kmpl ?? "-", v.targetKmpl, s.achievementPct ?? "-", s.costPerKm ?? "-"];
      }),
      note: "Km per litre needs two full-tank fills inside the period, so short periods often show “-”.",
    },
    {
      id: "drivers",
      title: "Drivers",
      description: "Attendance and work of each driver. The score is for the last 30 days.",
      headers: ["Driver", "Vehicle", "Company", "Present", "Absent", "Leave", "Trips", "Late trips", "Score (30 days)"],
      rows: view.ds.drivers
        .filter((d) => ids.has(d.vehicleId))
        .map((d) => {
          const marks = attendanceMarks(d).slice(firstDay, lastDay + 1);
          const mine = arrived.filter((t) => t.driverId === d.id);
          const n = (m: string) => marks.filter((x) => x === m).length;
          return [d.name, reg(d.vehicleId), clientOfVehicle(d.vehicleId), n("P"), n("A"), n("L"), mine.length, mine.filter(late).length, view.driverScores.find((s) => s.driverId === d.id)?.score ?? "-"];
        }),
    },
  ];
  if (money) {
    const profit = vehicles.map((v) => ({ v, l: vehicleProfit(v, view.trips, view.ds.fuel, view.ds.maintenance, w, money) }));
    const all = sumLines("all", "All", profit.map((p) => p.l));
    out.push({
        id: "profit",
        title: "Profit and loss",
        description: "Income and cost for each vehicle",
        headers: ["Vehicle", "Company", "Trips", "Income (₹)", "Diesel (₹)", "Driver (₹)", "Toll (₹)", "Maintenance (₹)", "Total cost (₹)", "Profit (₹)", "Profit (%)"],
        rows: [
          ...profit.map(({ v, l }) => [v.registration, client(v.clientId), l.trips, l.revenue, l.fuelCost, l.driverCost, l.tollCost, l.maintenanceCost, l.totalCost, l.margin, l.marginPct]),
          ["Total", "", all.trips, all.revenue, all.fuelCost, all.driverCost, all.tollCost, all.maintenanceCost, all.totalCost, all.margin, all.marginPct],
        ],
        note: "Income is assumed from a rate per loaded km. Driver and toll cost are assumed.",
      });
  }
  if (vehicles.some((v) => v.category === "tanker")) {
    out.push({
      id: "tanker",
      title: "Tanker trips",
      description: "Loading points, milk and odometer for each finished tanker trip",
      headers: ["Date", "Trip", "Vehicle", "Driver", "Loading points", "Unloaded at", "Milk (litres)", "Loading wait (min)", "Unloading wait (min)", "Opening km", "Closing km", "Odometer km", "GPS km", "Difference (%)"],
      rows: trips
        .filter((t) => view.vehicleById.get(t.vehicleId)?.category === "tanker" && inW(t.actualReturn))
        .sort((a, b) => b.actualReturn!.localeCompare(a.actualReturn!))
        .map((t) => {
          const pts = tripPoints(t, route(t.routeId));
          const o = odometerCheck(t, view.settings.odoMismatchPct);
          return [
            day(t.actualReturn!), t.id, reg(t.vehicleId), driver(t.driverId),
            pts.filter((p) => p.role === "Loading").map((p) => p.name).join(", "), pts.at(-1)!.name,
            t.litresLoaded ?? "-", t.loadingWaitMinutes, t.unloadingWaitMinutes, t.odometerOpen ?? "-", t.odometerClose ?? "-", o.odoKm ?? "-", o.gpsKm, o.diffPct ?? "-",
          ];
        }),
      note: "GPS and milk quantities are simulated.",
    });
  }
  out.push({
    id: "maintenance",
    title: "Maintenance",
    description: "Service and repair records in the period",
    headers: ["Date", "Vehicle", "Company", "Work", "Workshop", "Odometer", "Cost (₹)", "Note"],
    rows: [...maint].sort((a, b) => b.on.localeCompare(a.on)).map((m) => [m.on, reg(m.vehicleId), clientOfVehicle(m.vehicleId), m.kind, m.workshop, m.odometerKm, m.cost, m.note]),
  });
  return out;
}
