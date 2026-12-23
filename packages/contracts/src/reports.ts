import { z } from "zod";
import { isoDateTime, uuid } from "./common";
import { isoDate } from "./master-data";

export const REPORT_FILTERS = ["period", "vendor", "vehicle", "driver", "customer", "status", "category", "station"] as const;
export type ReportFilter = (typeof REPORT_FILTERS)[number];

/**
 * The reports, grouped as on the reports page. The two daily ones come first; `hidden` reports stay
 * available by link (the dashboard opens some) but are not listed, to keep the list short.
 */
export const REPORTS = [
  { key: "fuel_by_bunk", group: "Daily", title: "Daily fuel by bunk", description: "Diesel filled at each petrol bunk on a day: vehicle, litres, rate, amount and bill, with a total per bunk to send to the bunk.", filters: ["period", "vendor", "vehicle", "station"] },
  { key: "toll", group: "Daily", title: "Toll report", description: "Toll plazas and toll per trip: the toll recorded for the trip, otherwise an estimate from the road distance at NHAI rates.", filters: ["period", "vendor", "vehicle", "category"] },
  { key: "fleet_summary", group: "Fleet", title: "Fleet summary", description: "Vehicles, trips, distance and profit per vendor.", filters: ["period", "vendor"] },
  { key: "vehicle_utilization", group: "Fleet", title: "Vehicle utilization", description: "Days on trips, distance and hours per vehicle.", filters: ["period", "vendor", "vehicle"], hidden: true },
  { key: "trip_history", group: "Trips", title: "Vehicle trip history", description: "Every trip with route, timing, distance and income.", filters: ["period", "vendor", "vehicle", "driver", "customer", "status"] },
  { key: "indent_counts_weekly", group: "Trips", title: "Actual vs additional trips, weekly", description: "Per week (Monday start) and customer: how many trips were Actual and how many Additional.", filters: ["period", "vendor", "customer"] },
  { key: "indent_counts_monthly", group: "Trips", title: "Actual vs additional trips, monthly", description: "Per month and customer: how many trips were Actual and how many Additional.", filters: ["period", "vendor", "customer"] },
  { key: "trip_profitability", group: "Trips", title: "Trip profitability", description: "Income against the trip's own costs for completed trips.", filters: ["period", "vendor", "vehicle", "customer"], hidden: true },
  { key: "driver_performance", group: "Trips", title: "Driver performance", description: "Trips, on-time arrivals, distance and safety events per driver.", filters: ["period", "vendor", "driver"] },
  { key: "fuel_efficiency", group: "Fuel", title: "Fuel efficiency", description: "Mileage and fuel cost per km per vehicle.", filters: ["period", "vendor", "vehicle"], hidden: true },
  { key: "fuel_cost", group: "Fuel", title: "Fuel cost", description: "Fuel fills with litres, price and cost.", filters: ["period", "vendor", "vehicle", "driver", "status"] },
  { key: "fuel_by_card", group: "Fuel", title: "Fuel by vehicle and card", description: "Fuel bought on fleet cards across every bunk: per vehicle and card, the lines with litres and amount, and the totals. Cards not tied to a vehicle are listed apart.", filters: ["period", "vendor", "vehicle"] },
  { key: "toll_by_card", group: "Fuel", title: "Toll by vehicle and card", description: "FASTag and toll spend across every plaza: per vehicle and card, the lines and the totals. Cards not tied to a vehicle are listed apart.", filters: ["period", "vendor", "vehicle"] },
  { key: "expense_summary", group: "Finance", title: "Expense summary", description: "Posted expenses by category and vendor.", filters: ["period", "vendor", "vehicle", "category"] },
  { key: "income_summary", group: "Finance", title: "Income summary", description: "Posted income by category and customer.", filters: ["period", "vendor", "customer", "category"] },
  { key: "vendor_pnl", group: "Finance", title: "Vendor P&L", description: "Revenue, expenses and profit per vendor.", filters: ["period", "vendor"], hidden: true },
  { key: "advances", group: "Finance", title: "Advances and settlements", description: "Every advance with driver or payee, vehicle, amount, payment status (pending / paid), UTR and settlement balance.", filters: ["period", "vendor", "vehicle", "driver", "status", "category"], hidden: true },
  { key: "advance_status", group: "Finance", title: "Pending vs paid", description: "Advances by payment status and type: how many and how much is pending, paid, rejected or cancelled.", filters: ["period", "vendor"], hidden: true },
  { key: "driver_payments", group: "Finance", title: "Driver / payee payments", description: "Per driver or payee: advances paid, pending and still to settle.", filters: ["period", "vendor", "driver"], hidden: true },
  { key: "monthly_finance", group: "Finance", title: "Monthly finance summary", description: "Per month: income, fuel, toll, driver advances, other expenses, net, and receipts collected.", filters: ["period", "vendor"], hidden: true },
  { key: "vehicle_pnl", group: "Finance", title: "Vehicle P&L", description: "Revenue, expenses, shared costs and profit per vehicle.", filters: ["period", "vendor", "vehicle"] },
  { key: "invoices", group: "Billing", title: "Invoices", description: "GST invoices with tax and balance.", filters: ["period", "customer", "status"], hidden: true },
  { key: "bills", group: "Billing", title: "Bills", description: "Supplier bills with tax and balance.", filters: ["period", "vendor", "status"], hidden: true },
  { key: "payments", group: "Billing", title: "Payments", description: "Receipts and supplier payments.", filters: ["period", "customer", "status"], hidden: true },
  { key: "stoppage", group: "Tracking", title: "Stoppage and distance", description: "Stops of 5 minutes or more with their location or zone, stopped, running and idle time and distance driven (choose a vehicle and up to 31 days).", filters: ["period", "vendor", "vehicle"] },
  { key: "gps_history", group: "Tracking", title: "GPS history", description: "Positions of one vehicle (choose a vehicle and up to 7 days).", filters: ["period", "vehicle"], hidden: true },
  { key: "geofence_events", group: "Tracking", title: "Geofence events", description: "Entries, exits and dwell at geofences.", filters: ["period", "vendor", "vehicle"], hidden: true },
  { key: "alert_history", group: "Tracking", title: "Alert history", description: "Alerts with how long they took to acknowledge and resolve.", filters: ["period", "vendor", "vehicle", "status", "category"], hidden: true },
  { key: "compliance", group: "Compliance", title: "Compliance", description: "Current documents with expiry status.", filters: ["vendor", "vehicle", "status"] },
  { key: "maintenance", group: "Compliance", title: "Maintenance", description: "Work orders with parts, labour and cost.", filters: ["period", "vendor", "vehicle", "status"], hidden: true },
] as const satisfies readonly { key: string; group: string; title: string; description: string; filters: readonly ReportFilter[]; hidden?: boolean }[];
export type ReportKey = (typeof REPORTS)[number]["key"];
export const REPORT_KEYS = REPORTS.map((r) => r.key) as [ReportKey, ...ReportKey[]];

export const reportQuery = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  vendorId: uuid.optional(),
  vehicleId: uuid.optional(),
  driverId: uuid.optional(),
  customerId: uuid.optional(),
  status: z.string().trim().max(30).optional(),
  category: z.string().trim().max(40).optional(),
  /** Petrol bunk (fuel station name) for the daily fuel report. */
  station: z.string().trim().max(120).optional(),
});
export type ReportQuery = z.infer<typeof reportQuery>;

/** Download format of a report: CSV (opens in Excel) or an Excel workbook. */
export const reportExportQuery = reportQuery.extend({ format: z.enum(["csv", "xlsx"]).default("csv") });
export type ReportExportQuery = z.infer<typeof reportExportQuery>;

export const COLUMN_TYPES = ["text", "number", "money", "percent", "date", "datetime", "km"] as const;
export const reportColumn = z.object({ key: z.string(), label: z.string(), type: z.enum(COLUMN_TYPES) });
export type ReportColumn = z.infer<typeof reportColumn>;

export const reportResult = z.object({
  key: z.enum(REPORT_KEYS),
  title: z.string(),
  from: isoDate.nullable(),
  to: isoDate.nullable(),
  columns: z.array(reportColumn),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
  totals: z.record(z.string(), z.union([z.string(), z.number(), z.null()])).nullable(),
  /** Links for drill-down: per row, the web path to open. */
  links: z.array(z.string().nullable()),
  truncated: z.boolean(),
  generatedAt: isoDateTime,
});
export type ReportResult = z.infer<typeof reportResult>;

// ── analytics dashboard ──

export const analyticsQuery = z.object({ from: isoDate, to: isoDate, vendorId: uuid.optional() });

const money = z.string();
const latLng = z.object({ lat: z.number(), lng: z.number() });
export const analyticsResponse = z.object({
  from: isoDate,
  to: isoDate,
  /** 1. Revenue, expenses and profit by month. */
  trend: z.array(z.object({ month: z.string(), revenue: money, expenses: money, profit: money, costPerKm: z.number().nullable(), kmPerLitre: z.number().nullable(), onTimePct: z.number().nullable() })),
  /** 2–3. Profit ranking of vendors and of vehicles (top and bottom). */
  vendors: z.array(z.object({ id: uuid, name: z.string(), revenue: money, profit: money, marginPct: z.number().nullable() })),
  vehiclesTop: z.array(z.object({ id: uuid, name: z.string(), vendorName: z.string().nullable(), profit: money, marginPct: z.number().nullable() })),
  vehiclesBottom: z.array(z.object({ id: uuid, name: z.string(), vendorName: z.string().nullable(), profit: money, marginPct: z.number().nullable() })),
  /** 6. Share of active vehicles on a trip, per day. */
  utilization: z.array(z.object({ date: isoDate, pct: z.number() })),
  /** 8. Drivers ranked by a score of on-time arrivals and safety events. */
  drivers: z.array(z.object({ id: uuid, name: z.string(), trips: z.number().int(), onTimePct: z.number().nullable(), eventsPer1000Km: z.number(), score: z.number() })),
  /** 9. Profit by route (first → last stop). */
  routes: z.array(z.object({ from: z.string(), to: z.string(), fromAt: latLng.nullable(), toAt: latLng.nullable(), trips: z.number().int(), revenue: money, profit: money, marginPct: z.number().nullable() })),
  /** When completed trips set off: weekday (0 = Monday … 6 = Sunday) and hour (0–23), tenant time; empty slots left out. */
  departures: z.array(z.object({ dow: z.number().int().min(0).max(6), hour: z.number().int().min(0).max(23), trips: z.number().int() })),
  /** 11. Fuel anomalies per week. */
  fuelAnomalies: z.array(z.object({ week: isoDate, drop: z.number().int(), refillWithoutBill: z.number().int(), billWithoutRefill: z.number().int() })),
  /** 12. Maintenance spend by month. */
  maintenance: z.array(z.object({ month: z.string(), amount: money })),
  /** 13. Revenue → expenses by category → profit. */
  waterfall: z.array(z.object({ label: z.string(), amount: money, kind: z.enum(["revenue", "expense", "profit"]) })),
  totals: z.object({ revenue: money, expenses: money, profit: money, marginPct: z.number().nullable(), trips: z.number().int(), distanceKm: z.number(), onTimePct: z.number().nullable(), utilizationPct: z.number().nullable() }),
});
export type AnalyticsResponse = z.infer<typeof analyticsResponse>;
