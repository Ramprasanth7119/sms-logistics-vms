import { Injectable } from "@nestjs/common";
import type { AnalyticsResponse } from "@vms/contracts";
import { type SQL, sql } from "drizzle-orm";
import { Errors } from "../../common/errors";
import { tenantSettings } from "../../common/tenant-settings";
import { DatabaseService } from "../../infra/database/database.service";
import { FinanceService } from "../finance/finance.service";
import { driverScore } from "./reports.service";

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);

/**
 * The analytics dashboard (specification 12, "dashboard graphs"). Money comes from the finance
 * P&L (posted entries), so every figure here reconciles with the P&L screens and reports.
 */
@Injectable()
export class AnalyticsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly finance: FinanceService,
  ) {}

  async compute(q: { from: string; to: string; vendorId?: string }): Promise<AnalyticsResponse> {
    if (q.to < q.from) throw Errors.validation([{ path: "to", message: "The end must be after the start" }]);
    const [byVendor, byVehicle] = [await this.finance.pnl({ ...q, groupBy: "vendor" }), await this.finance.pnl({ ...q, groupBy: "vehicle" })];
    const ops = await this.db.tx(async (tx) => {
      const { timezone: tz } = await tenantSettings(tx);
      const fromTs = sql`(${q.from}::date::timestamp at time zone ${tz})`;
      const toTs = sql`((${q.to}::date + 1)::timestamp at time zone ${tz})`;
      const vendor = (col: SQL) => (q.vendorId ? sql`and ${col} = ${q.vendorId}` : sql``);
      const rows = async (query: SQL) => (await tx.execute(query)).rows as Record<string, unknown>[];

      const tripMonths = await rows(sql`
        select to_char(t.completed_at at time zone ${tz}, 'YYYY-MM') m, coalesce(sum(t.actual_distance_km), 0) km, count(*)::int trips,
          count(*) filter (where t.expected_arrival_at is not null and t.arrived_at is not null and t.arrived_at <= t.expected_arrival_at + interval '15 minutes')::int on_time,
          count(*) filter (where t.expected_arrival_at is not null and t.arrived_at is not null)::int timed
        from trips t where t.status = 'completed' and t.deleted_at is null and t.completed_at >= ${fromTs} and t.completed_at < ${toTs} ${vendor(sql`t.vendor_id`)} group by 1`);
      const fuelMonths = await rows(sql`
        select to_char(f.filled_at at time zone ${tz}, 'YYYY-MM') m, sum(f.litres) litres from fuel_transactions f
        where f.status <> 'rejected' and f.filled_at >= ${fromTs} and f.filled_at < ${toTs} ${vendor(sql`f.vendor_id`)} group by 1`);
      const utilization = await rows(sql`
        with days as (select d::date as dt from generate_series(${q.from}::date, ${q.to}::date, interval '1 day') d),
        fleet as (select count(*)::numeric n from vehicles v where v.deleted_at is null and v.lifecycle_status = 'active' ${vendor(sql`v.vendor_id`)})
        select to_char(days.dt, 'YYYY-MM-DD') as dt,
          (select count(distinct t.vehicle_id) from trips t where t.deleted_at is null and t.vehicle_id is not null ${vendor(sql`t.vendor_id`)}
             and t.started_at < ((days.dt + 1)::timestamp at time zone ${tz}) and coalesce(t.arrived_at, t.completed_at, now()) >= (days.dt::timestamp at time zone ${tz}))::numeric busy,
          (select n from fleet) fleet
        from days order by days.dt`);
      const drivers = await rows(sql`
        select d.id, d.name, count(t.id)::int trips, coalesce(sum(t.actual_distance_km), 0) km,
          count(t.id) filter (where t.expected_arrival_at is not null and t.arrived_at is not null and t.arrived_at <= t.expected_arrival_at + interval '15 minutes')::int on_time,
          count(t.id) filter (where t.expected_arrival_at is not null and t.arrived_at is not null)::int timed,
          (select count(*) from alerts a where a.driver_id = d.id and a.type in ('overspeed', 'driver_event') and a.first_detected_at >= ${fromTs} and a.first_detected_at < ${toTs})::int events
        from drivers d join trips t on t.driver_id = d.id and t.status = 'completed' and t.deleted_at is null and t.completed_at >= ${fromTs} and t.completed_at < ${toTs}
        where d.deleted_at is null ${vendor(sql`d.vendor_id`)} group by d.id having count(t.id) >= 2`);
      const routes = await rows(sql`
        with r as (
          select t.id, t.income_amount,
            (select s.name from trip_stops s where s.trip_id = t.id order by s.seq limit 1) o,
            (select s.name from trip_stops s where s.trip_id = t.id order by s.seq desc limit 1) d,
            coalesce((select sum(e.amount) from finance_entries e where e.trip_id = t.id and e.status = 'posted' and e.kind = 'expense'), 0) costs
          from trips t where t.status = 'completed' and t.deleted_at is null and t.completed_at >= ${fromTs} and t.completed_at < ${toTs} ${vendor(sql`t.vendor_id`)})
        select o, d, count(*)::int trips, coalesce(sum(income_amount), 0) revenue, coalesce(sum(income_amount), 0) - sum(costs) profit
        from r group by o, d order by trips desc limit 15`);
      const anomalies = await rows(sql`
        select to_char(date_trunc('week', e.detected_at at time zone ${tz}), 'YYYY-MM-DD') w,
          count(*) filter (where e.type = 'drop')::int drop, count(*) filter (where e.type = 'refill_without_bill')::int rwb, count(*) filter (where e.type = 'bill_without_refill')::int bwr
        from fuel_events e where e.type <> 'refill' and e.detected_at >= ${fromTs} and e.detected_at < ${toTs} ${vendor(sql`e.vendor_id`)} group by 1 order by 1`);
      const maintenance = await rows(sql`
        select to_char(e.entry_date, 'YYYY-MM') m, sum(e.amount) amount from finance_entries e join finance_categories c on c.id = e.category_id
        where e.status = 'posted' and c.code in ('maintenance', 'repair', 'tyre') and e.entry_date between ${q.from} and ${q.to} ${vendor(sql`e.vendor_id`)} group by 1 order by 1`);
      const finMonths = await rows(sql`
        select to_char(e.entry_date, 'YYYY-MM') m, coalesce(sum(e.amount) filter (where e.kind = 'income'), 0) revenue, coalesce(sum(e.amount) filter (where e.kind = 'expense'), 0) expenses
        from finance_entries e where e.status = 'posted' and e.deleted_at is null and e.entry_date between ${q.from} and ${q.to} ${vendor(sql`e.vendor_id`)} group by 1 order by 1`);
      return { tripMonths, fuelMonths, utilization, drivers, routes, anomalies, maintenance, finMonths };
    });

    const months = [...new Set([...ops.finMonths.map((r) => r.m as string), ...ops.tripMonths.map((r) => r.m as string)])].sort();
    const trend = months.map((m) => {
      const f = ops.finMonths.find((r) => r.m === m);
      const t = ops.tripMonths.find((r) => r.m === m);
      const fuel = ops.fuelMonths.find((r) => r.m === m);
      const revenue = Number(f?.revenue ?? 0);
      const expenses = Number(f?.expenses ?? 0);
      const km = Number(t?.km ?? 0);
      return {
        month: m,
        revenue: revenue.toFixed(2),
        expenses: expenses.toFixed(2),
        profit: (revenue - expenses).toFixed(2),
        costPerKm: km ? Math.round((expenses / km) * 100) / 100 : null,
        kmPerLitre: fuel && Number(fuel.litres) ? Math.round((km / Number(fuel.litres)) * 100) / 100 : null,
        onTimePct: t ? pct(Number(t.on_time), Number(t.timed)) : null,
      };
    });
    const vehicleRows = [...byVehicle.rows].sort((a, b) => Number(b.profit) - Number(a.profit));
    const vehicle = (r: (typeof vehicleRows)[number]) => ({ id: r.id, name: r.name, vendorName: r.vendorName, profit: r.profit, marginPct: r.marginPct });
    const utilization = ops.utilization.map((r) => ({ date: r.dt as string, pct: Number(r.fleet) ? Math.round((Number(r.busy) / Number(r.fleet)) * 1000) / 10 : 0 }));
    const totalsTrips = ops.tripMonths.reduce((s, r) => s + Number(r.trips), 0);
    const onTime = ops.tripMonths.reduce((s, r) => s + Number(r.on_time), 0);
    const timed = ops.tripMonths.reduce((s, r) => s + Number(r.timed), 0);
    const t = byVendor.totals;
    const expenseCats = byVendor.categories.filter((c) => c.kind === "expense");
    const waterfall: AnalyticsResponse["waterfall"] = [
      { label: "Revenue", amount: t.revenue, kind: "revenue" },
      ...expenseCats
        .map((c) => ({ label: c.name, amount: t.byCategory[c.code] ?? "0.00", kind: "expense" as const }))
        .filter((x) => Number(x.amount) !== 0)
        .sort((a, b) => Number(b.amount) - Number(a.amount)),
      { label: "Profit", amount: t.profit, kind: "profit" },
    ];
    return {
      from: q.from,
      to: q.to,
      trend,
      vendors: byVendor.rows.map((r) => ({ id: r.id, name: r.name, revenue: r.revenue, profit: r.profit, marginPct: r.marginPct })).sort((a, b) => Number(b.profit) - Number(a.profit)),
      vehiclesTop: vehicleRows.slice(0, 10).map(vehicle),
      vehiclesBottom: vehicleRows.slice(-10).reverse().map(vehicle),
      utilization,
      drivers: ops.drivers
        .map((r) => {
          const onTimePct = pct(Number(r.on_time), Number(r.timed));
          const per1000 = Number(r.km) > 0 ? Math.round((Number(r.events) / Number(r.km)) * 10000) / 10 : 0;
          return { id: r.id as string, name: r.name as string, trips: Number(r.trips), onTimePct, eventsPer1000Km: per1000, score: driverScore(onTimePct, per1000) };
        })
        .sort((a, b) => b.score - a.score || b.trips - a.trips)
        .slice(0, 15),
      routes: ops.routes.map((r) => ({ from: (r.o as string) ?? "—", to: (r.d as string) ?? "—", trips: Number(r.trips), revenue: Number(r.revenue).toFixed(2), profit: Number(r.profit).toFixed(2), marginPct: pct(Number(r.profit), Number(r.revenue)) })),
      fuelAnomalies: ops.anomalies.map((r) => ({ week: r.w as string, drop: Number(r.drop), refillWithoutBill: Number(r.rwb), billWithoutRefill: Number(r.bwr) })),
      maintenance: ops.maintenance.map((r) => ({ month: r.m as string, amount: Number(r.amount).toFixed(2) })),
      waterfall,
      totals: {
        revenue: t.revenue,
        expenses: (Number(t.expenses) + Number(t.allocated)).toFixed(2),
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
