import { z } from "zod";
import { uuid } from "./common";

/**
 * Fleet intelligence dashboard. Every figure is aggregated on the server from posted finance
 * entries, trips, fuel fills, service plans and documents; a metric whose source data is missing
 * comes back null (the screen says what is needed) — never an estimate.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-10-08");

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
