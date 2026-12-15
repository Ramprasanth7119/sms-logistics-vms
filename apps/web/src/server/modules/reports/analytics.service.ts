import "server-only";
import type { AnalyticsResponse } from "@vms/contracts";
import { addAmounts, subtractAmounts, todayIn, cmpDec, decOut, fixed, isZero } from "@vms/domain";
import type { Document } from "mongodb";
import { Errors } from "@/server/core/errors";
import { col } from "@/server/core/mongo";
import { addDays, tenantSettings } from "@/server/core/tenant-settings";
import { financeService } from "@/server/modules/finance/finance.service";
import { driverScore } from "./reports.service";
import { busyDays, idsOf, notEndedBefore, notNull, num, routeEnds, tripEnd, zonedMidnight } from "./shared";

// Port of apps/api/src/modules/reports/analytics.service.ts.

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
const ON_TIME_MS = 15 * 60_000;

/** Monday (YYYY-MM-DD) of the week of a local date: date_trunc('week', ...). */
function weekOf(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(day, -((dow + 6) % 7));
}

/**
 * The analytics dashboard (specification 12, "dashboard graphs"). Money comes from the finance
 * P&L (posted entries), so every figure here reconciles with the P&L screens and reports.
 */
export class AnalyticsService {
  async compute(q: { from: string; to: string; vendorId?: string }): Promise<AnalyticsResponse> {
    if (q.to < q.from) throw Errors.validation([{ path: "to", message: "The end must be after the start" }]);
    const [byVendor, byVehicle] = [await financeService.pnl({ ...q, groupBy: "vendor" }), await financeService.pnl({ ...q, groupBy: "vehicle" })];
    const { timezone: tz } = await tenantSettings();
    const fromTs = zonedMidnight(q.from, tz);
    const toTs = zonedMidnight(addDays(q.to, 1), tz);
    const tsRange = { $gte: fromTs, $lt: toTs };
    const dateRange = { $gte: q.from, $lte: q.to };
    const vendor: Document = q.vendorId ? { vendorId: q.vendorId } : {};
    const month = (field: string) => ({ $dateToString: { format: "%Y-%m", date: `$${field}`, timezone: tz } });
    const onTimeExpr = { $and: [notNull("expectedArrivalAt"), notNull("arrivedAt"), { $lte: ["$arrivedAt", { $add: ["$expectedArrivalAt", ON_TIME_MS] }] }] };
    const timedExpr = { $and: [notNull("expectedArrivalAt"), notNull("arrivedAt")] };

    const tripMonths = await col("trips").aggregate([
      { $match: { status: "completed", deletedAt: null, completedAt: tsRange, ...vendor } },
      {
        $group: {
          _id: month("completedAt"),
          km: { $sum: { $toDecimal: "$actualDistanceKm" } },
          trips: { $sum: 1 },
          onTime: { $sum: { $cond: [onTimeExpr, 1, 0] } },
          timed: { $sum: { $cond: [timedExpr, 1, 0] } },
        },
      },
    ]);
    const fuelMonths = await col("fuel_transactions").aggregate([
      { $match: { status: { $ne: "rejected" }, filledAt: tsRange, ...vendor } },
      { $group: { _id: month("filledAt"), litres: { $sum: { $toDecimal: "$litres" } } } },
    ]);

    // Share of active vehicles on a trip per day (generate_series over the period).
    const fleet = await col("vehicles").countDocuments({ deletedAt: null, lifecycleStatus: "active", ...vendor });
    const now = new Date();
    const busyTrips = await col("trips")
      .find({ deletedAt: null, vehicleId: { $ne: null }, ...vendor, startedAt: { $lt: toTs }, ...notEndedBefore(fromTs) }, { projection: { vehicleId: 1, startedAt: 1, arrivedAt: 1, completedAt: 1 } })
      .toArray();
    const busy = busyDays(
      busyTrips.map((t) => ({ vehicleId: t.vehicleId, start: t.startedAt as Date, end: tripEnd(t, now) })),
      q.from,
      q.to,
      tz,
    );
    const utilizationRows = [...busy].map(([dt, set]) => ({ dt, busy: set.size }));

    // drivers join completed trips in the period, having at least 2 trips
    const driverTrips = await col("trips")
      .find({ status: "completed", deletedAt: null, completedAt: tsRange, driverId: { $ne: null } }, { projection: { driverId: 1, actualDistanceKm: 1, expectedArrivalAt: 1, arrivedAt: 1 } })
      .toArray();
    const driverDocs = await col("drivers").find({ _id: { $in: idsOf(driverTrips, "driverId") }, deletedAt: null, ...vendor }, { projection: { name: 1 } }).toArray();
    const counted = driverDocs.filter((d) => driverTrips.filter((t) => String(t.driverId) === String(d._id)).length >= 2);
    const events = new Map(
      (
        await col("alerts").aggregate([
          { $match: { driverId: { $in: counted.map((d) => String(d._id)) }, type: { $in: ["overspeed", "driver_event"] }, firstDetectedAt: tsRange } },
          { $group: { _id: "$driverId", n: { $sum: 1 } } },
        ])
      ).map((r) => [String(r._id), r.n as number]),
    );
    const drivers = counted.map((d) => {
      const list = driverTrips.filter((t) => String(t.driverId) === String(d._id));
      const timed = list.filter((t) => t.expectedArrivalAt && t.arrivedAt);
      return {
        id: String(d._id),
        name: d.name as string,
        trips: list.length,
        km: list.reduce((s, t) => s + num(t.actualDistanceKm), 0),
        onTime: timed.filter((t) => (t.arrivedAt as Date).getTime() <= (t.expectedArrivalAt as Date).getTime() + ON_TIME_MS).length,
        timed: timed.length,
        events: events.get(String(d._id)) ?? 0,
      };
    });

    // Profit by route (first → last stop), top 15 by trips.
    const routeTrips = await col("trips").find({ status: "completed", deletedAt: null, completedAt: tsRange, ...vendor }, { projection: { incomeAmount: 1, startedAt: 1 } }).toArray();
    const routeTripIds = routeTrips.map((t) => String(t._id));
    const [ends, tripCosts] = await Promise.all([
      routeEnds(routeTripIds),
      col("finance_entries").aggregate([
        { $match: { tripId: { $in: routeTripIds }, status: "posted", kind: "expense" } },
        { $group: { _id: "$tripId", amount: { $sum: { $toDecimal: "$amount" } } } },
      ]),
    ]);
    const costBy = new Map(tripCosts.map((r) => [String(r._id), decOut(r.amount)]));
    const routeMap = new Map<string, { o: string | null; d: string | null; oAt: { lat: number; lng: number } | null; dAt: { lat: number; lng: number } | null; trips: number; revenue: string; costs: string }>();
    for (const t of routeTrips) {
      const e = ends.get(String(t._id));
      const o = e?.origin ?? null;
      const d = e?.destination ?? null;
      const k = JSON.stringify([o, d]);
      const acc = routeMap.get(k) ?? { o, d, oAt: null, dAt: null, trips: 0, revenue: "0.00", costs: "0.00" };
      acc.oAt ??= e?.originAt ?? null;
      acc.dAt ??= e?.destinationAt ?? null;
      acc.trips += 1;
      if (t.incomeAmount !== null && t.incomeAmount !== undefined) acc.revenue = addAmounts(acc.revenue, fixed(String(t.incomeAmount)));
      acc.costs = addAmounts(acc.costs, costBy.get(String(t._id)) ?? "0.00");
      routeMap.set(k, acc);
    }
    const routes = [...routeMap.values()].sort((a, b) => b.trips - a.trips).slice(0, 15);

    // When completed trips set off: weekday (0 = Monday) and hour in the tenant's time zone.
    const clock = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", hour: "2-digit", hourCycle: "h23" });
    const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const departureMap = new Map<string, number>();
    for (const t of routeTrips) {
      if (!(t.startedAt instanceof Date)) continue;
      const parts = clock.formatToParts(t.startedAt);
      const dow = DOW.indexOf(parts.find((p) => p.type === "weekday")?.value ?? "");
      const hour = Number(parts.find((p) => p.type === "hour")?.value);
      if (dow < 0 || !Number.isInteger(hour)) continue;
      const k = `${dow}:${hour}`;
      departureMap.set(k, (departureMap.get(k) ?? 0) + 1);
    }
    const departures = [...departureMap].map(([k, trips]) => {
      const [dow, hour] = k.split(":").map(Number) as [number, number];
      return { dow, hour, trips };
    });

    // Fuel anomalies per week (date_trunc('week') in the tenant's time zone: weeks start on Monday).
    const anomalyRows = await col("fuel_events").find({ type: { $ne: "refill" }, detectedAt: tsRange, ...vendor }, { projection: { type: 1, detectedAt: 1 } }).toArray();
    const weeks = new Map<string, { drop: number; rwb: number; bwr: number }>();
    for (const e of anomalyRows) {
      const w = weekOf(todayIn(tz, e.detectedAt as Date));
      const acc = weeks.get(w) ?? { drop: 0, rwb: 0, bwr: 0 };
      if (e.type === "drop") acc.drop += 1;
      else if (e.type === "refill_without_bill") acc.rwb += 1;
      else if (e.type === "bill_without_refill") acc.bwr += 1;
      weeks.set(w, acc);
    }

    const maintenanceCats = (await col("finance_categories").find({ code: { $in: ["maintenance", "repair", "tyre"] } }, { projection: { _id: 1 } }).toArray()).map((c) => String(c._id));
    const maintenance = await col("finance_entries").aggregate([
      { $match: { status: "posted", categoryId: { $in: maintenanceCats }, entryDate: dateRange, ...vendor } },
      { $group: { _id: { $substrCP: ["$entryDate", 0, 7] }, amount: { $sum: { $toDecimal: "$amount" } } } },
      { $sort: { _id: 1 } },
    ]);
    const finMonths = new Map<string, { revenue: string; expenses: string }>();
    for (const r of await col("finance_entries").aggregate([
      { $match: { status: "posted", deletedAt: null, entryDate: dateRange, ...vendor } },
      { $group: { _id: { m: { $substrCP: ["$entryDate", 0, 7] }, kind: "$kind" }, amount: { $sum: { $toDecimal: "$amount" } } } },
    ])) {
      const acc = finMonths.get(r._id.m as string) ?? { revenue: "0.00", expenses: "0.00" };
      if (r._id.kind === "income") acc.revenue = decOut(r.amount);
      else if (r._id.kind === "expense") acc.expenses = decOut(r.amount);
      finMonths.set(r._id.m as string, acc);
    }

    const tripsByMonth = new Map(tripMonths.map((r) => [String(r._id), r]));
    const fuelByMonth = new Map(fuelMonths.map((r) => [String(r._id), r]));
    const months = [...new Set([...finMonths.keys(), ...tripsByMonth.keys()])].sort();
    const trend = months.map((m) => {
      const f = finMonths.get(m);
      const t = tripsByMonth.get(m);
      const fuel = fuelByMonth.get(m);
      const revenue = f?.revenue ?? "0.00";
      const expenses = f?.expenses ?? "0.00";
      const km = num(t?.km);
      return {
        month: m,
        revenue,
        expenses,
        profit: subtractAmounts(revenue, expenses),
        costPerKm: km ? Math.round((Number(expenses) / km) * 100) / 100 : null,
        kmPerLitre: fuel && num(fuel.litres) ? Math.round((km / num(fuel.litres)) * 100) / 100 : null,
        onTimePct: t ? pct(t.onTime as number, t.timed as number) : null,
      };
    });
    const vehicleRows = [...byVehicle.rows].sort((a, b) => cmpDec(b.profit, a.profit));
    const vehicle = (r: (typeof vehicleRows)[number]) => ({ id: r.id, name: r.name, vendorName: r.vendorName, profit: r.profit, marginPct: r.marginPct });
    const utilization = utilizationRows.map((r) => ({ date: r.dt, pct: fleet ? Math.round((r.busy / fleet) * 1000) / 10 : 0 }));
    const totalsTrips = tripMonths.reduce((s, r) => s + (r.trips as number), 0);
    const onTime = tripMonths.reduce((s, r) => s + (r.onTime as number), 0);
    const timed = tripMonths.reduce((s, r) => s + (r.timed as number), 0);
    const t = byVendor.totals;
    const expenseCats = byVendor.categories.filter((c) => c.kind === "expense");
    const waterfall: AnalyticsResponse["waterfall"] = [
      { label: "Revenue", amount: t.revenue, kind: "revenue" },
      ...expenseCats
        .map((c) => ({ label: c.name, amount: t.byCategory[c.code] ?? "0.00", kind: "expense" as const }))
        .filter((x) => !isZero(x.amount))
        .sort((a, b) => cmpDec(b.amount, a.amount)),
      { label: "Profit", amount: t.profit, kind: "profit" },
    ];
    return {
      from: q.from,
      to: q.to,
      trend,
      vendors: byVendor.rows.map((r) => ({ id: r.id, name: r.name, revenue: r.revenue, profit: r.profit, marginPct: r.marginPct })).sort((a, b) => cmpDec(b.profit, a.profit)),
      vehiclesTop: vehicleRows.slice(0, 10).map(vehicle),
      vehiclesBottom: vehicleRows.slice(-10).reverse().map(vehicle),
      utilization,
      drivers: drivers
        .map((r) => {
          const onTimePct = pct(r.onTime, r.timed);
          const per1000 = r.km > 0 ? Math.round((r.events / r.km) * 10000) / 10 : 0;
          return { id: r.id, name: r.name, trips: r.trips, onTimePct, eventsPer1000Km: per1000, score: driverScore(onTimePct, per1000) };
        })
        .sort((a, b) => b.score - a.score || b.trips - a.trips)
        .slice(0, 15),
      routes: routes.map((r) => {
        const profit = subtractAmounts(r.revenue, r.costs);
        return { from: r.o ?? "—", to: r.d ?? "—", fromAt: r.oAt, toAt: r.dAt, trips: r.trips, revenue: r.revenue, profit, marginPct: pct(Number(profit), Number(r.revenue)) };
      }),
      departures,
      fuelAnomalies: [...weeks.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([week, w]) => ({ week, drop: w.drop, refillWithoutBill: w.rwb, billWithoutRefill: w.bwr })),
      maintenance: maintenance.map((r) => ({ month: r._id as string, amount: decOut(r.amount) })),
      waterfall,
      totals: {
        revenue: t.revenue,
        expenses: addAmounts(t.expenses, t.allocated),
        profit: t.profit,
        marginPct: t.marginPct,
        trips: totalsTrips,
        distanceKm: Math.round(t.distanceKm),
        onTimePct: pct(onTime, timed),
        utilizationPct: utilization.length ? Math.round((utilization.reduce((s, u) => s + u.pct, 0) / utilization.length) * 10) / 10 : null,
      },
    };
  }
}

export const analyticsService = new AnalyticsService();
