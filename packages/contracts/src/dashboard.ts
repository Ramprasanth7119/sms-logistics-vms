import { z } from "zod";
import { calendarDay, uuid } from "./common";

/**
 * Fleet intelligence dashboard. Every figure is aggregated on the server from posted finance
 * entries, trips, fuel fills, service plans and documents; a metric whose source data is missing
 * comes back null (the screen says what is needed) — never an estimate.
 */

const day = calendarDay;

export const dashboardQuery = z.object({
  from: day,
  to: day,
  vendorId: uuid.optional(),
  vehicleId: uuid.optional(),
  driverId: uuid.optional(),
  /** "ORIGIN → DESTINATION" as listed in `routes`. */
  route: z.string().trim().max(200).optional(),
  /** Expense category code; narrows the expense figures only. */
  category: z.string().trim().max(40).optional(),
});
export type DashboardQuery = z.infer<typeof dashboardQuery>;

export interface DashboardMoneyTotals {
  revenue: number;
  expenses: number;
  profit: number;
  marginPct: number | null;
  /** Trips completed in the period. */
  trips: number;
  /** From trip km or odometer readings; null when none were recorded. */
  distanceKm: number | null;
  costPerKm: number | null;
}

export interface DashboardVehiclePerformance {
  id: string;
  registrationNumber: string;
  trips: number;
  revenue: number;
  expenses: number;
  profit: number;
  distanceKm: number | null;
  costPerKm: number | null;
  /** From fuel fills with odometer readings. */
  kmPerLitre: number | null;
  fuelLitres: number;
  /** Days on a trip ÷ days in the period (up to today). */
  utilizationPct: number | null;
}

export interface DashboardMoney {
  from: string;
  to: string;
  previous: { from: string; to: string };
  totals: DashboardMoneyTotals;
  /** Null when nothing was recorded in the previous period, so no trend is shown. */
  previousTotals: DashboardMoneyTotals | null;
  daily: { date: string; revenue: number; expenses: number; profit: number }[];
  /** Expenses by category; "Miscellaneous" is split by its description (loading, unloading, commission…). */
  expenses: { key: string; label: string; categoryCode: string; amount: number }[];
  vehicles: DashboardVehiclePerformance[];
  /** Null when no toll was recorded in the period. */
  toll: { total: number; entries: number; perTrip: number | null; byVehicle: { id: string; registrationNumber: string; amount: number }[] } | null;
  /** Routes in the period, for the route filter. */
  routes: string[];
  /** Expense categories that have entries, for the category filter. */
  categories: { code: string; name: string }[];
}

export type DashboardTripBucket = "completed" | "in_transit" | "waiting_loading" | "waiting_unloading" | "needs_vehicle" | "cancelled";

export interface DashboardFleet {
  from: string;
  to: string;
  vehicles: number;
  utilization: { avgPct: number | null; previousAvgPct: number | null; daily: { date: string; pct: number; busy: number }[] };
  trips: {
    buckets: Record<DashboardTripBucket, number>;
    total: number;
    /** Under way past their expected arrival; null when no trip has an expected arrival time. */
    delayed: number | null;
    active: { id: string; code: string; vehicleId: string | null; vehicle: string | null; route: string; status: string; since: string | null }[];
  };
  /** Null without fuel access. */
  fuel: {
    litres: number;
    cost: number;
    fills: number;
    kmPerLitre: number | null;
    previousKmPerLitre: number | null;
    daily: { date: string; litres: number; cost: number }[];
    flagged: { id: string; vehicleId: string; registrationNumber: string; reason: string }[];
  } | null;
  /** Null without maintenance access. */
  maintenance: { plans: number; healthy: number; dueSoon: number; overdue: number; noPlan: number; cost: number; previousCost: number } | null;
  /** Null without document access. */
  documents: { valid: number; expiring: number; expired: number; missing: number } | null;
  activity: { at: string; kind: "trip" | "advance" | "fuel" | "expense"; title: string; detail: string | null; href: string | null }[];
}

// ── Fleet overview (the home dashboard) ──────────────────────────────────────────────────────

export const dashboardOverviewQuery = z.object({ vendorId: uuid.optional() });
export type DashboardOverviewQuery = z.infer<typeof dashboardOverviewQuery>;

export interface DashboardOverviewLiveTruck {
  vehicleId: string;
  registrationNumber: string;
  /** Make and model, when recorded. */
  model: string | null;
  driver: { id: string; name: string } | null;
  trip: { id: string; code: string; status: string; origin: string | null; destination: string | null; startedAt: string | null; reachedAt: string | null };
  /** The trip's stops, for the route drawing; null when the stops have no coordinates. */
  route: { from: { lat: number; lng: number }; to: { lat: number; lng: number } } | null;
  /** Last GPS position; null without a tracker. `live` is true when it arrived in the last 10 minutes. */
  position: { lat: number; lng: number; at: string; speedKph: number | null; moving: boolean; live: boolean } | null;
  /** Estimated km by road from the last position to the destination (running trips with GPS). */
  kmLeft: number | null;
  /** Time spent moving today (India time), from the GPS track; null without positions today. */
  drivingMinutesToday: number | null;
  payload: { tonnes: number; capacityTonnes: number } | null;
  /** km per litre between consecutive full-tank fills, oldest first (at most 8); empty without fills. */
  mileage: number[];
  /** Average of `mileage`; null without two full-tank fills. */
  kmPerLitre: number | null;
  /** Diesel filled this month (litres); null without fuel access. */
  litresThisMonth: number | null;
  /** Papers and service: days left of each, as a share of its validity. Null without document access. */
  papers: { key: string; label: string; daysLeft: number | null; pct: number | null }[] | null;
}

export interface DashboardOverview {
  generatedAt: string;
  today: string;
  /** Completed trips per month, oldest first: six complete months, then the current one (partial). */
  months: { month: string; trips: number; km: number | null }[];
  thisMonth: { month: string; trips: number; km: number | null; elapsedDays: number; daysInMonth: number };
  /** Average month-on-month change of the complete months shown; null with fewer than two. */
  averageChangePct: number | null;
  /** This month's completed trips by lane, busiest first (top 3). */
  lanes: { route: string; origin: string; destination: string; trips: number; sharePct: number }[];
  board: {
    counts: Record<"waiting_loading" | "in_transit" | "waiting_unloading" | "available" | "no_driver" | "maintenance", number>;
    total: number;
    /** The trucks that need watching, most urgent first (at most 5). */
    rows: {
      vehicleId: string;
      registrationNumber: string;
      status: "waiting_loading" | "in_transit" | "waiting_unloading" | "available" | "no_driver" | "maintenance";
      place: string | null;
      since: string | null;
      trip: { id: string; code: string; origin: string | null; destination: string | null; tonnes: number | null; capacityTonnes: number | null } | null;
      /** The oldest advance requested for this truck's driver and not paid yet. */
      advance: { id: string; code: string; amount: string; driverName: string | null } | null;
    }[];
  };
  /** Trucks on a trip (running first), for the live tracking card. */
  live: DashboardOverviewLiveTruck[];
  /** Null without finance access. Revenue = posted income entries. */
  finance: {
    month: string;
    monthToDate: string;
    /** The same days of the previous month (1st to today's date). */
    previousSameDays: string;
    previousMonth: string;
    previousMonthTotal: string;
    /** Month to date scaled to the whole month at the pace so far. */
    projected: string;
    changePct: number | null;
    /** Running income total per day: this month from the 1st to today, last month for all its days. */
    pace: { current: string[]; previous: string[] };
    /** Posted expenses from the 1st to today: the four biggest categories and the rest as one line. */
    spent: { total: string; kept: string; categories: { label: string; amount: string }[] };
    advances: { paidThisMonth: string; paidCount: number; requestedCount: number; requestedAmount: string } | null;
  } | null;
}
