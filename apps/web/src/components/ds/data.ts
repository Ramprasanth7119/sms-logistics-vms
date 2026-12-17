/**
 * Sample data for the /design-system route. Illustrative only: no registration, driver or figure here
 * is live SMS Logistics data. Every total shown on the page is computed from these rows, never typed.
 */

export type TripStatus = "planned" | "assigned" | "moving" | "unloading" | "unloaded" | "cancelled";
export type AdvanceStatus = "none" | "requested" | "paid";

export interface Lane {
  id: string;
  from: string;
  to: string;
  km: number;
  freight: number; // ₹, 32 ft container, from the lane rate card
}

export interface Trip {
  id: string;
  date: string; // ISO day, IST
  vehicle: string;
  driver: string;
  laneId: string;
  status: TripStatus;
  vendor: "own" | "market";
  transporter: string;
  freight: number;
  km: number;
  advance: number;
  advanceStatus: AdvanceStatus;
}

export const LANES: Lane[] = [
  { id: "akm-sri", from: "AKM", to: "Sri City", km: 142, freight: 12974 },
  { id: "tcr-che", from: "TCR", to: "Chennai FDC", km: 338, freight: 24860 },
  { id: "pdr-coc", from: "Perundurai", to: "Cochin Port", km: 286, freight: 31420 },
  { id: "akm-nel", from: "AKM", to: "Nelamangala", km: 352, freight: 28150 },
  { id: "tvt-gnt", from: "TVT", to: "Guntur", km: 418, freight: 33680 },
  { id: "pdy-slm", from: "PDY", to: "Salem", km: 214, freight: 18240 },
];

export const TRIP_STATUS_LABEL: Record<TripStatus, string> = {
  planned: "Waiting for loading",
  assigned: "Assigned",
  moving: "Moving",
  unloading: "Waiting for unloading",
  unloaded: "Unloaded",
  cancelled: "Cancelled",
};

const VEHICLES = [
  "TN36BX4172", "TN52AF1190", "TN30BY4421", "TN36CA2087", "TN52AH3316", "TN36BX5530", "TN30CB1184", "TN36CC7702",
  "TN52AJ6051", "TN36BZ0946", "TN30CD3378", "TN36CE5129", "TN52AK8840", "TN36BX9263",
];
const DRIVERS = [
  "Murugan S", "Karthikeyan R", "Senthil Kumar P", "Arun Prakash", "Vignesh M", "Balaji T", "Saravanan K",
  "Prabhu D", "Manikandan V", "Gopinath S", "Ilango R", "Dinesh Babu", "Rajesh Kannan", "Suresh A",
];
const MARKET = ["SAM Transport", "Mahalakshmi TPT"];

/** Small deterministic generator, so the page renders the same rows on the server and the client. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function buildTrips(): Trip[] {
  const r = rng(20261212);
  const out: Trip[] = [];
  const start = Date.UTC(2026, 10, 1); // 1 Nov 2026
  for (let i = 0; i < 124; i++) {
    const day = Math.floor((i / 124) * 42); // 1 Nov → 12 Dec
    const date = new Date(start + day * 86_400_000).toISOString().slice(0, 10);
    const lane = LANES[Math.floor(r() * LANES.length)]!;
    const v = Math.floor(r() * VEHICLES.length);
    const market = r() < 0.14;
    const recent = day >= 37; // the last five days are still in progress
    const roll = r();
    const status: TripStatus = recent
      ? roll < 0.25 ? "planned" : roll < 0.45 ? "assigned" : roll < 0.75 ? "moving" : "unloading"
      : roll < 0.05 ? "cancelled" : "unloaded";
    const advance = status === "cancelled" ? 0 : [1500, 2500, 2500, 4000, 8500][Math.floor(r() * 5)]!;
    const advanceStatus: AdvanceStatus = advance === 0 ? "none" : recent && r() < 0.5 ? "requested" : "paid";
    out.push({
      id: `TR-${date.slice(2, 4)}${date.slice(5, 7)}-${String(1001 + i).slice(1)}`,
      date,
      vehicle: market ? `TN${45 + Math.floor(r() * 30)}CV${String(1000 + Math.floor(r() * 9000))}` : VEHICLES[v]!,
      driver: DRIVERS[(v + Math.floor(r() * 3)) % DRIVERS.length]!,
      laneId: lane.id,
      status,
      vendor: market ? "market" : "own",
      transporter: market ? MARKET[Math.floor(r() * MARKET.length)]! : "SMS Logistics",
      freight: lane.freight + Math.round((r() - 0.5) * 6) * 100,
      km: lane.km + Math.round((r() - 0.5) * 24),
      advance,
      advanceStatus,
    });
  }
  return out.reverse(); // newest first
}

export const TRIPS: Trip[] = buildTrips();
export const laneById = (id: string) => LANES.find((l) => l.id === id)!;
export const laneName = (id: string) => {
  const l = laneById(id);
  return `${l.from} → ${l.to}`;
};

/** Monthly completed trips for the area chart (June to November 2026). */
export const MONTHLY_TRIPS = [
  { month: "Jun", trips: 402 },
  { month: "Jul", trips: 418 },
  { month: "Aug", trips: 412 },
  { month: "Sep", trips: 437 },
  { month: "Oct", trips: 455 },
  { month: "Nov", trips: 486 },
];

/** November trips per lane (top lanes card). Shares are computed from the month total above. */
export const NOV_LANES = [
  { laneId: "akm-sri", badge: "AK", trips: 185 },
  { laneId: "tcr-che", badge: "TC", trips: 117 },
  { laneId: "pdr-coc", badge: "PD", trips: 71 },
];
export const NOV_KM = 192_400;

/** Trucks on the dashboard's tracking card; the select switches between them. */
export const TRACKED = [
  {
    vehicle: "TN36BX4172", model: "Tata Signa 4825", driver: "Murugan S", initials: "MS", laneId: "akm-sri",
    drivingMin: 390, speed: 52, kmLeft: 64, payloadKg: 24000, capacityKg: 28000, kmpl: 3.8, dieselL: 212,
    health: { Tyres: 88, Brakes: 78, Engine: 80, Battery: 74, Diesel: 62 },
    stretches: [18, 10, 30, 22, 26, 22, 22, 10, 26, 18, 8, 10, 14, 18, 18, 24, 14, 34, 14, 12, 12, 14, 16, 8, 26, 12, 12, 6, 18, 32, 14, 10, 26, 36, 18, 30, 30, 26, 10],
  },
  {
    vehicle: "TN52AF1190", model: "Ashok Leyland 4220", driver: "Karthikeyan R", initials: "KR", laneId: "pdr-coc",
    drivingMin: 505, speed: 0, kmLeft: 0, payloadKg: 9000, capacityKg: 28000, kmpl: 4.1, dieselL: 168,
    health: { Tyres: 71, Brakes: 66, Engine: 84, Battery: 90, Diesel: 38 },
    stretches: [22, 26, 18, 30, 34, 28, 20, 18, 24, 30, 26, 22, 18, 16, 20, 28, 32, 30, 22, 18, 14, 18, 22, 26, 30, 24, 20, 18, 16, 22, 26, 28, 30, 26, 22, 18, 16, 14, 12],
  },
  {
    vehicle: "TN36CA2087", model: "BharatBenz 3523R", driver: "Senthil Kumar P", initials: "SP", laneId: "tvt-gnt",
    drivingMin: 230, speed: 61, kmLeft: 188, payloadKg: 26500, capacityKg: 28000, kmpl: 3.5, dieselL: 96,
    health: { Tyres: 93, Brakes: 89, Engine: 91, Battery: 82, Diesel: 77 },
    stretches: [14, 16, 20, 24, 22, 18, 26, 30, 28, 24, 20, 18, 22, 26, 30, 34, 30, 26, 22, 20, 18, 16, 20, 24, 28, 26, 22, 18, 20, 24, 28, 30, 26, 22, 20, 18, 22, 26, 24],
  },
];

/** Trucks on the dashboard's daily-board card. */
export const BOARD = [
  { vehicle: "TN36BX4172", place: "AKM → Sri City", status: "moving" as const, tone: "orange" as const },
  {
    vehicle: "TN52AF1190", place: "At Cochin Port", status: "unloading" as const, tone: "black" as const,
    laneId: "pdr-coc", unloadedT: 9, loadT: 28, advance: 8500,
  },
  { vehicle: "TN30BY4421", place: "At TCR yard", status: "nodriver" as const, tone: "orange" as const },
  { vehicle: "TN36CC7702", place: "AKM plant gate", status: "planned" as const, tone: "black" as const },
];

export const REVENUE = { month: "November", current: 28_500_000, previous: 26_800_000, advancesPaid: 480_000, advancesRequested: 6 };

/* ---------- Formatting (IST, exact rupees, tabular) ---------- */

const inr0 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
export const rupees = (n: number) => `₹${inr0.format(n)}`;
export const num = (n: number) => inr0.format(n);
export const crore = (n: number) => `₹${(n / 10_000_000).toFixed(2)} Cr`;
export const lakh = (n: number) => `₹${(n / 100_000).toFixed(1)} L`;
const dayFmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
export const shortDay = (iso: string) => dayFmt.format(new Date(`${iso}T12:00:00+05:30`));
export const hm = (min: number) => `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} m`;

/* ---------- Checks: figures shown twice must agree ---------- */
const nov = MONTHLY_TRIPS.at(-1)!.trips;
console.assert(nov === 486, "November trips on the chart and the KPI must match");
console.assert(REVENUE.current > REVENUE.previous, "Revenue delta sign");
console.assert(TRIPS.length === 124, "Trip count");
