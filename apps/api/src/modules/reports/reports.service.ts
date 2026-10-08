import { Injectable } from "@nestjs/common";
import { DOCUMENT_TYPE_LABELS, type ReportColumn, type ReportKey, type ReportQuery, type ReportResult, REPORTS } from "@vms/contracts";
import type { Transaction } from "@vms/db";
import { type SQL, sql } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { addDays, tenantSettings } from "../../common/tenant-settings";
import { DatabaseService } from "../../infra/database/database.service";
import { FinanceService } from "../finance/finance.service";

const MAX_ROWS = 5000;
/** Byte-order mark: Excel then reads the CSV as UTF-8. */
const BOM = String.fromCharCode(0xfeff);

type Row = Record<string, string | number | null>;
interface Built {
  columns: ReportColumn[];
  rows: Row[];
  totals?: Row | null;
  links?: (string | null)[];
}
interface Ctx {
  tx: Transaction;
  q: ReportQuery;
  from: string;
  to: string;
  /** Inclusive day range as timestamps in the organization's time zone. */
  fromTs: SQL;
  toTs: SQL;
  tz: string;
}

/** Permission needed besides report.read, by report. */
const NEEDS: Partial<Record<ReportKey, string>> = {
  fleet_summary: "vehicle.read",
  vehicle_utilization: "trip.read",
  trip_history: "trip.read",
  trip_profitability: "finance.read",
  driver_performance: "trip.read",
  fuel_efficiency: "fuel.read",
  fuel_cost: "fuel.read",
  expense_summary: "finance.read",
  income_summary: "finance.read",
  vendor_pnl: "finance.read",
  vehicle_pnl: "finance.read",
  invoices: "finance.read",
  bills: "finance.read",
  payments: "finance.read",
  gps_history: "tracking.read",
  geofence_events: "tracking.read",
  alert_history: "alert.read",
  compliance: "document.read",
  maintenance: "maintenance.read",
};

const col = (key: string, label: string, type: ReportColumn["type"] = "text"): ReportColumn => ({ key, label, type });
const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const m2 = (v: unknown) => (v === null || v === undefined ? null : Number(v).toFixed(2));
const where = (parts: (SQL | false | "" | null | undefined)[]) => {
  const list = parts.filter((p): p is SQL => !!p);
  return list.length ? sql`where ${sql.join(list, sql` and `)}` : sql``;
};
const sum = (rows: Row[], key: string, digits = 2) => rows.reduce((s, r) => s + Number(r[key] ?? 0), 0).toFixed(digits);

/**
 * Standard reports (specification 12). Every query runs in the caller's transaction, so tenant
 * and vendor scope apply through row-level security; P&L reports use the same calculation as the
 * finance P&L so the numbers reconcile.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly finance: FinanceService,
  ) {}

  catalog(actor: AuthContext) {
    return REPORTS.filter((r) => this.allowed(actor, r.key)).map((r) => ({ ...r }));
  }

  allowed(actor: AuthContext, key: ReportKey): boolean {
    const need = NEEDS[key];
    return actor.permissions.has("report.read") && (!need || actor.permissions.has(need as never));
  }

  async run(actor: AuthContext, key: ReportKey, q: ReportQuery): Promise<ReportResult> {
    const def = REPORTS.find((r) => r.key === key);
    if (!def) throw Errors.notFound("Report");
    if (!this.allowed(actor, key)) throw Errors.forbidden();
    if (key === "gps_history" && !q.vehicleId) throw Errors.validation([{ path: "vehicleId", message: "Choose a vehicle" }]);
    const built = await this.db.tx(async (tx) => {
      const settings = await tenantSettings(tx);
      const to = q.to ?? settings.today;
      const from = q.from ?? addDays(to, key === "gps_history" ? -1 : -30);
      if (from > to) throw Errors.validation([{ path: "to", message: "The end must be after the start" }]);
      if (key === "gps_history" && Date.parse(to) - Date.parse(from) > 7 * 86_400_000) throw Errors.validation([{ path: "from", message: "GPS history covers at most 7 days" }]);
      const ctx: Ctx = {
        tx,
        q,
        from,
        to,
        tz: settings.timezone,
        fromTs: sql`(${from}::date::timestamp at time zone ${settings.timezone})`,
        toTs: sql`((${to}::date + 1)::timestamp at time zone ${settings.timezone})`,
      };
      return { ...(await this.build(key, ctx)), from, to };
    });
    const truncated = built.rows.length > MAX_ROWS;
    const rows = built.rows.slice(0, MAX_ROWS);
    const usesPeriod = (def.filters as readonly string[]).includes("period");
    return {
      key,
      title: def.title,
      from: usesPeriod ? built.from : null,
      to: usesPeriod ? built.to : null,
      columns: built.columns,
      rows,
      totals: built.totals ?? null,
      links: (built.links ?? rows.map(() => null)).slice(0, MAX_ROWS),
      truncated,
      generatedAt: new Date().toISOString(),
    };
  }

  /** CSV with a UTF-8 byte-order mark so Excel opens Indian text and ₹ correctly. */
  toCsv(r: ReportResult): string {
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? "" : String(v);
      return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) && Number.isNaN(Number(s)) ? `'${s}` : s).replace(/"/g, '""')}"` : s;
    };
    const lines = [r.columns.map((c) => esc(c.label)).join(","), ...r.rows.map((row) => r.columns.map((c) => esc(row[c.key])).join(","))];
    if (r.totals) lines.push(r.columns.map((c, i) => esc(i === 0 ? "Total" : (r.totals![c.key] ?? ""))).join(","));
    return `${BOM}${lines.join("\r\n")}\r\n`;
  }

  private async rows(tx: Transaction, query: SQL): Promise<Record<string, unknown>[]> {
    return (await tx.execute(query)).rows as Record<string, unknown>[];
  }

  private async build(key: ReportKey, c: Ctx): Promise<Built> {
    const { tx, q } = c;
    switch (key) {
      case "fleet_summary": {
        const rows = await this.rows(
          tx,
          sql`select v.id, v.name,
              (select count(*) from vehicles x where x.vendor_id = v.id and x.deleted_at is null and x.lifecycle_status = 'active')::int as vehicles,
              (select count(*) from vehicles x join device_assignments da on da.vehicle_id = x.id and da.ends_at is null join devices d on d.id = da.device_id and d.kind = 'gps' where x.vendor_id = v.id and x.deleted_at is null and x.lifecycle_status = 'active')::int as with_gps,
              (select count(*) from trips t where t.vendor_id = v.id and t.status = 'completed' and t.completed_at >= ${c.fromTs} and t.completed_at < ${c.toTs})::int as trips,
              (select coalesce(sum(t.actual_distance_km), 0) from trips t where t.vendor_id = v.id and t.status = 'completed' and t.completed_at >= ${c.fromTs} and t.completed_at < ${c.toTs}) as km,
              (select coalesce(sum(e.amount) filter (where e.kind = 'income'), 0) from finance_entries e where e.vendor_id = v.id and e.status = 'posted' and e.entry_date between ${c.from} and ${c.to}) as revenue,
              (select coalesce(sum(e.amount) filter (where e.kind = 'expense'), 0) from finance_entries e where e.vendor_id = v.id and e.status = 'posted' and e.entry_date between ${c.from} and ${c.to}) as expenses
            from vendors v ${where([sql`v.deleted_at is null`, q.vendorId && sql`v.id = ${q.vendorId}`])} order by v.name`,
        );
        const out = rows.map((r) => ({ vendor: r.name as string, vehicles: n(r.vehicles), withGps: n(r.with_gps), trips: n(r.trips), km: Math.round(Number(r.km)), revenue: m2(r.revenue), expenses: m2(r.expenses), profit: m2(Number(r.revenue) - Number(r.expenses)) }));
        return {
          columns: [col("vendor", "Vendor"), col("vehicles", "Active vehicles", "number"), col("withGps", "With GPS", "number"), col("trips", "Trips", "number"), col("km", "Distance (km)", "km"), col("revenue", "Revenue", "money"), col("expenses", "Expenses", "money"), col("profit", "Profit", "money")],
          rows: out,
          totals: { vehicles: Number(sum(out, "vehicles", 0)), withGps: Number(sum(out, "withGps", 0)), trips: Number(sum(out, "trips", 0)), km: Number(sum(out, "km", 0)), revenue: sum(out, "revenue"), expenses: sum(out, "expenses"), profit: sum(out, "profit") },
          links: rows.map((r) => `/vendors/view?id=${r.id}`),
        };
      }

      case "vehicle_utilization": {
        const days = Math.round((Date.parse(c.to) - Date.parse(c.from)) / 86_400_000) + 1;
        const rows = await this.rows(
          tx,
          sql`select v.id, v.registration_number reg, vn.name vendor,
              count(distinct t.id) filter (where t.status = 'completed')::int trips,
              coalesce(sum(t.actual_distance_km) filter (where t.status = 'completed'), 0) km,
              coalesce(sum(extract(epoch from (least(coalesce(t.arrived_at, t.completed_at, now()), ${c.toTs}) - greatest(t.started_at, ${c.fromTs}))) / 3600) filter (where t.started_at is not null), 0) hours,
              count(distinct (t.started_at at time zone ${c.tz})::date) filter (where t.started_at is not null)::int active_days
            from vehicles v join vendors vn on vn.id = v.vendor_id
            left join trips t on t.vehicle_id = v.id and t.deleted_at is null and t.started_at < ${c.toTs} and coalesce(t.arrived_at, t.completed_at, now()) >= ${c.fromTs}
            ${where([sql`v.deleted_at is null`, sql`v.lifecycle_status = 'active'`, q.vendorId && sql`v.vendor_id = ${q.vendorId}`, q.vehicleId && sql`v.id = ${q.vehicleId}`])}
            group by v.id, vn.name order by active_days desc, km desc`,
        );
        const out = rows.map((r) => ({ vehicle: r.reg as string, vendor: r.vendor as string, trips: n(r.trips), km: Math.round(Number(r.km)), hours: Math.round(Number(r.hours)), activeDays: n(r.active_days), utilization: Math.round((Number(r.active_days) / days) * 1000) / 10 }));
        const avg = out.length ? Math.round((out.reduce((s, r) => s + r.utilization, 0) / out.length) * 10) / 10 : null;
        return {
          columns: [col("vehicle", "Vehicle"), col("vendor", "Vendor"), col("trips", "Trips", "number"), col("km", "Distance (km)", "km"), col("hours", "Hours on trips", "number"), col("activeDays", `Days on a trip (of ${days})`, "number"), col("utilization", "Utilization", "percent")],
          rows: out,
          totals: { trips: Number(sum(out, "trips", 0)), km: Number(sum(out, "km", 0)), hours: Number(sum(out, "hours", 0)), utilization: avg },
          links: rows.map((r) => `/vehicles/view?id=${r.id}&tab=trips`),
        };
      }

      case "trip_history": {
        const rows = await this.rows(
          tx,
          sql`select t.id, t.code, t.status, t.lr_number, v.registration_number reg, d.name driver, c.name customer, vn.name vendor,
              (select s.name from trip_stops s where s.trip_id = t.id order by s.seq limit 1) origin,
              (select s.name from trip_stops s where s.trip_id = t.id order by s.seq desc limit 1) destination,
              t.planned_departure_at, t.started_at, t.arrived_at, t.expected_arrival_at,
              coalesce(t.actual_distance_km, t.estimated_distance_km) km, t.income_amount
            from trips t join vendors vn on vn.id = t.vendor_id
            left join vehicles v on v.id = t.vehicle_id left join drivers d on d.id = t.driver_id left join customers c on c.id = t.customer_id
            ${where([
              sql`t.deleted_at is null`,
              sql`coalesce(t.started_at, t.planned_departure_at, t.created_at) >= ${c.fromTs}`,
              sql`coalesce(t.started_at, t.planned_departure_at, t.created_at) < ${c.toTs}`,
              q.vendorId && sql`t.vendor_id = ${q.vendorId}`,
              q.vehicleId && sql`t.vehicle_id = ${q.vehicleId}`,
              q.driverId && sql`t.driver_id = ${q.driverId}`,
              q.customerId && sql`t.customer_id = ${q.customerId}`,
              q.status && sql`t.status = ${q.status}`,
            ])}
            order by coalesce(t.started_at, t.planned_departure_at) desc limit ${MAX_ROWS + 1}`,
        );
        const out = rows.map((r) => {
          const late = r.arrived_at && r.expected_arrival_at ? Math.round((new Date(r.arrived_at as string).getTime() - new Date(r.expected_arrival_at as string).getTime()) / 60_000) : null;
          return {
            trip: r.code as string,
            status: r.status as string,
            vehicle: (r.reg as string) ?? null,
            driver: (r.driver as string) ?? null,
            customer: (r.customer as string) ?? null,
            route: `${r.origin ?? ""} → ${r.destination ?? ""}`,
            departed: r.started_at ? new Date(r.started_at as string).toISOString() : null,
            arrived: r.arrived_at ? new Date(r.arrived_at as string).toISOString() : null,
            delayMin: late !== null ? Math.max(0, late) : null,
            km: n(r.km),
            income: m2(r.income_amount),
          };
        });
        return {
          columns: [col("trip", "Trip"), col("status", "Status"), col("vehicle", "Vehicle"), col("driver", "Driver"), col("customer", "Customer"), col("route", "Route"), col("departed", "Departed", "datetime"), col("arrived", "Arrived", "datetime"), col("delayMin", "Late (min)", "number"), col("km", "Distance (km)", "km"), col("income", "Income", "money")],
          rows: out,
          totals: { km: Number(sum(out, "km", 1)), income: sum(out, "income") },
          links: rows.map((r) => `/trips/view?id=${r.id}`),
        };
      }

      case "trip_profitability": {
        const rows = await this.rows(
          tx,
          sql`select t.id, t.code, v.registration_number reg, c.name customer,
              (select s.name from trip_stops s where s.trip_id = t.id order by s.seq limit 1) origin,
              (select s.name from trip_stops s where s.trip_id = t.id order by s.seq desc limit 1) destination,
              t.actual_distance_km km,
              coalesce((select sum(e.amount) from finance_entries e where e.trip_id = t.id and e.status = 'posted' and e.kind = 'income'), 0) income,
              coalesce((select sum(e.amount) from finance_entries e where e.trip_id = t.id and e.status = 'posted' and e.kind = 'expense'), 0) costs
            from trips t left join vehicles v on v.id = t.vehicle_id left join customers c on c.id = t.customer_id
            ${where([sql`t.deleted_at is null`, sql`t.status = 'completed'`, sql`t.completed_at >= ${c.fromTs}`, sql`t.completed_at < ${c.toTs}`, q.vendorId && sql`t.vendor_id = ${q.vendorId}`, q.vehicleId && sql`t.vehicle_id = ${q.vehicleId}`, q.customerId && sql`t.customer_id = ${q.customerId}`])}
            order by t.completed_at desc limit ${MAX_ROWS + 1}`,
        );
        const out = rows.map((r) => {
          const income = Number(r.income);
          const profit = income - Number(r.costs);
          return { trip: r.code as string, vehicle: (r.reg as string) ?? null, customer: (r.customer as string) ?? null, route: `${r.origin ?? ""} → ${r.destination ?? ""}`, km: n(r.km), income: m2(income), costs: m2(r.costs), profit: m2(profit), margin: income ? Math.round((profit / income) * 1000) / 10 : null, perKm: r.km && Number(r.km) > 0 ? m2(profit / Number(r.km)) : null };
        });
        const ti = Number(sum(out, "income"));
        const tp = Number(sum(out, "profit"));
        return {
          columns: [col("trip", "Trip"), col("vehicle", "Vehicle"), col("customer", "Customer"), col("route", "Route"), col("km", "Distance (km)", "km"), col("income", "Income", "money"), col("costs", "Trip costs", "money"), col("profit", "Profit", "money"), col("margin", "Margin", "percent"), col("perKm", "Profit / km", "money")],
          rows: out,
          totals: { km: Number(sum(out, "km", 1)), income: ti.toFixed(2), costs: sum(out, "costs"), profit: tp.toFixed(2), margin: ti ? Math.round((tp / ti) * 1000) / 10 : null },
          links: rows.map((r) => `/trips/view?id=${r.id}`),
        };
      }

      case "driver_performance": {
        const rows = await this.rows(
          tx,
          sql`select d.id, d.name, vn.name vendor,
              count(t.id) filter (where t.status = 'completed')::int trips,
              count(t.id) filter (where t.status = 'completed' and t.expected_arrival_at is not null and t.arrived_at is not null and t.arrived_at <= t.expected_arrival_at + interval '15 minutes')::int on_time,
              count(t.id) filter (where t.status = 'completed' and t.expected_arrival_at is not null and t.arrived_at is not null)::int timed,
              coalesce(sum(t.actual_distance_km) filter (where t.status = 'completed'), 0) km,
              (select count(*) from alerts a where a.driver_id = d.id and a.type in ('overspeed', 'driver_event') and a.first_detected_at >= ${c.fromTs} and a.first_detected_at < ${c.toTs})::int events
            from drivers d join vendors vn on vn.id = d.vendor_id
            left join trips t on t.driver_id = d.id and t.deleted_at is null and t.completed_at >= ${c.fromTs} and t.completed_at < ${c.toTs}
            ${where([sql`d.deleted_at is null`, q.vendorId && sql`d.vendor_id = ${q.vendorId}`, q.driverId && sql`d.id = ${q.driverId}`])}
            group by d.id, vn.name order by trips desc`,
        );
        const out = rows.map((r) => {
          const onTime = Number(r.timed) ? Math.round((Number(r.on_time) / Number(r.timed)) * 1000) / 10 : null;
          const per1000 = Number(r.km) > 0 ? Math.round((Number(r.events) / Number(r.km)) * 1000 * 10) / 10 : 0;
          return { driver: r.name as string, vendor: r.vendor as string, trips: n(r.trips), km: Math.round(Number(r.km)), onTime, events: n(r.events), per1000, score: driverScore(onTime, per1000) };
        });
        return {
          columns: [col("driver", "Driver"), col("vendor", "Vendor"), col("trips", "Trips", "number"), col("km", "Distance (km)", "km"), col("onTime", "On time", "percent"), col("events", "Speeding / harsh events", "number"), col("per1000", "Events per 1,000 km", "number"), col("score", "Score", "number")],
          rows: out,
          totals: { trips: Number(sum(out, "trips", 0)), km: Number(sum(out, "km", 0)), events: Number(sum(out, "events", 0)) },
          links: rows.map((r) => `/drivers/view?id=${r.id}`),
        };
      }

      case "fuel_efficiency": {
        const rows = await this.rows(
          tx,
          sql`select v.id, v.registration_number reg, vn.name vendor,
              coalesce((select sum(f.litres) from fuel_transactions f where f.vehicle_id = v.id and f.status <> 'rejected' and f.filled_at >= ${c.fromTs} and f.filled_at < ${c.toTs}), 0) litres,
              coalesce((select sum(f.total_cost) from fuel_transactions f where f.vehicle_id = v.id and f.status <> 'rejected' and f.filled_at >= ${c.fromTs} and f.filled_at < ${c.toTs}), 0) cost,
              coalesce((select sum(t.actual_distance_km) from trips t where t.vehicle_id = v.id and t.status = 'completed' and t.completed_at >= ${c.fromTs} and t.completed_at < ${c.toTs}), 0) km
            from vehicles v join vendors vn on vn.id = v.vendor_id
            ${where([sql`v.deleted_at is null`, q.vendorId && sql`v.vendor_id = ${q.vendorId}`, q.vehicleId && sql`v.id = ${q.vehicleId}`])}
            order by v.registration_number`,
        );
        const out = rows
          .filter((r) => Number(r.litres) > 0 || Number(r.km) > 0)
          .map((r) => ({ vehicle: r.reg as string, vendor: r.vendor as string, km: Math.round(Number(r.km)), litres: Math.round(Number(r.litres)), kmPerLitre: Number(r.litres) > 0 ? Math.round((Number(r.km) / Number(r.litres)) * 100) / 100 : null, cost: m2(r.cost), costPerKm: Number(r.km) > 0 ? m2(Number(r.cost) / Number(r.km)) : null, _id: r.id as string }));
        const tk = Number(sum(out, "km", 0));
        const tl = Number(sum(out, "litres", 0));
        const tc = Number(sum(out, "cost"));
        return {
          columns: [col("vehicle", "Vehicle"), col("vendor", "Vendor"), col("km", "Distance (km)", "km"), col("litres", "Litres", "number"), col("kmPerLitre", "km / l", "number"), col("cost", "Fuel cost", "money"), col("costPerKm", "Cost / km", "money")],
          rows: out.map(({ _id, ...r }) => r),
          totals: { km: tk, litres: tl, kmPerLitre: tl ? Math.round((tk / tl) * 100) / 100 : null, cost: tc.toFixed(2), costPerKm: tk ? (tc / tk).toFixed(2) : null },
          links: out.map((r) => `/vehicles/view?id=${r._id}&tab=fuel`),
        };
      }

      case "fuel_cost": {
        const rows = await this.rows(
          tx,
          sql`select f.filled_at, v.id vid, v.registration_number reg, d.name driver, f.station_name, f.litres, f.price_per_litre, f.total_cost, f.status, f.bill_number
            from fuel_transactions f join vehicles v on v.id = f.vehicle_id left join drivers d on d.id = f.driver_id
            ${where([sql`f.filled_at >= ${c.fromTs}`, sql`f.filled_at < ${c.toTs}`, q.vendorId && sql`f.vendor_id = ${q.vendorId}`, q.vehicleId && sql`f.vehicle_id = ${q.vehicleId}`, q.driverId && sql`f.driver_id = ${q.driverId}`, q.status && sql`f.status = ${q.status}`])}
            order by f.filled_at desc limit ${MAX_ROWS + 1}`,
        );
        const out = rows.map((r) => ({ filledAt: new Date(r.filled_at as string).toISOString(), vehicle: r.reg as string, driver: (r.driver as string) ?? null, station: (r.station_name as string) ?? null, litres: n(r.litres), price: m2(r.price_per_litre), cost: m2(r.total_cost), bill: (r.bill_number as string) ?? null, status: r.status as string }));
        return {
          columns: [col("filledAt", "Filled", "datetime"), col("vehicle", "Vehicle"), col("driver", "Driver"), col("station", "Station"), col("litres", "Litres", "number"), col("price", "₹ / litre", "money"), col("cost", "Cost", "money"), col("bill", "Bill no."), col("status", "Status")],
          rows: out,
          totals: { litres: Number(sum(out, "litres", 2)), cost: sum(out, "cost") },
          links: rows.map((r) => `/vehicles/view?id=${r.vid}&tab=fuel`),
        };
      }

      case "expense_summary":
      case "income_summary": {
        const kind = key === "expense_summary" ? "expense" : "income";
        const party = kind === "income" ? sql`coalesce(cu.name, '—')` : sql`vn.name`;
        const rows = await this.rows(
          tx,
          sql`select fc.name category, ${party} party, count(*)::int entries, sum(e.amount) amount, sum(e.tax_amount) tax, sum(e.total) total
            from finance_entries e join finance_categories fc on fc.id = e.category_id join vendors vn on vn.id = e.vendor_id left join customers cu on cu.id = e.customer_id
            ${where([sql`e.status = 'posted'`, sql`e.kind = ${kind}`, sql`e.entry_date between ${c.from} and ${c.to}`, q.vendorId && sql`e.vendor_id = ${q.vendorId}`, q.vehicleId && sql`e.vehicle_id = ${q.vehicleId}`, q.customerId && sql`e.customer_id = ${q.customerId}`, q.category && sql`fc.code = ${q.category}`])}
            group by 1, 2 order by 1, sum(e.amount) desc`,
        );
        const out = rows.map((r) => ({ category: r.category as string, party: r.party as string, entries: n(r.entries), amount: m2(r.amount), tax: m2(r.tax), total: m2(r.total) }));
        return {
          columns: [col("category", "Category"), col("party", kind === "income" ? "Customer" : "Vendor"), col("entries", "Entries", "number"), col("amount", "Amount (before GST)", "money"), col("tax", "GST", "money"), col("total", "Total", "money")],
          rows: out,
          totals: { entries: Number(sum(out, "entries", 0)), amount: sum(out, "amount"), tax: sum(out, "tax"), total: sum(out, "total") },
        };
      }

      case "vendor_pnl":
      case "vehicle_pnl": {
        const groupBy = key === "vendor_pnl" ? "vendor" : "vehicle";
        // Outside our transaction: the finance P&L opens its own, under the same scope.
        const p = await this.finance.pnl({ from: c.from, to: c.to, groupBy, vendorId: q.vendorId, vehicleId: q.vehicleId });
        const out = p.rows.map((r) => ({ name: r.name, vendor: r.vendorName, trips: r.trips, km: Math.round(r.distanceKm), revenue: r.revenue, expenses: r.expenses, allocated: r.allocated, profit: r.profit, margin: r.marginPct, costPerKm: r.costPerKm === null ? null : r.costPerKm.toFixed(2) }));
        const t = p.totals;
        return {
          columns: [
            col("name", groupBy === "vendor" ? "Vendor" : "Vehicle"),
            ...(groupBy === "vehicle" ? [col("vendor", "Vendor")] : []),
            col("trips", "Trips", "number"),
            col("km", "Distance (km)", "km"),
            col("revenue", "Revenue", "money"),
            col("expenses", "Expenses", "money"),
            ...(groupBy === "vehicle" ? [col("allocated", "Shared costs", "money")] : []),
            col("profit", "Profit", "money"),
            col("margin", "Margin", "percent"),
            col("costPerKm", "Cost / km", "money"),
          ],
          rows: out,
          totals: { trips: t.trips, km: Math.round(t.distanceKm), revenue: t.revenue, expenses: t.expenses, allocated: t.allocated, profit: t.profit, margin: t.marginPct, costPerKm: t.costPerKm === null ? null : t.costPerKm.toFixed(2) },
          links: p.rows.map((r) => (groupBy === "vehicle" ? `/vehicles/view?id=${r.id}&tab=finance` : `/reports?report=vehicle_pnl&vendorId=${r.id}`)),
        };
      }

      case "invoices": {
        const rows = await this.rows(
          tx,
          sql`select i.id, i.number, i.invoice_date, i.due_date, c.name customer, c.gstin, i.tax_type, i.taxable, i.cgst, i.sgst, i.igst, i.total, i.paid, i.status
            from invoices i join customers c on c.id = i.customer_id
            ${where([sql`i.invoice_date between ${c.from} and ${c.to}`, q.customerId && sql`i.customer_id = ${q.customerId}`, q.status && sql`i.status = ${q.status}`])}
            order by i.invoice_date desc, i.number desc limit ${MAX_ROWS + 1}`,
        );
        const out = rows.map((r) => ({ number: (r.number as string) ?? "Draft", date: r.invoice_date as string, due: r.due_date as string, customer: r.customer as string, gstin: (r.gstin as string) ?? null, taxable: m2(r.taxable), cgst: m2(r.cgst), sgst: m2(r.sgst), igst: m2(r.igst), total: m2(r.total), balance: m2(Number(r.total) - Number(r.paid)), status: r.status as string }));
        return {
          columns: [col("number", "Invoice"), col("date", "Date", "date"), col("due", "Due", "date"), col("customer", "Customer"), col("gstin", "GSTIN"), col("taxable", "Taxable", "money"), col("cgst", "CGST", "money"), col("sgst", "SGST", "money"), col("igst", "IGST", "money"), col("total", "Total", "money"), col("balance", "Balance", "money"), col("status", "Status")],
          rows: out,
          totals: { taxable: sum(out, "taxable"), cgst: sum(out, "cgst"), sgst: sum(out, "sgst"), igst: sum(out, "igst"), total: sum(out, "total"), balance: sum(out, "balance") },
          links: rows.map((r) => `/billing/invoice?id=${r.id}`),
        };
      }

      case "bills": {
        const rows = await this.rows(
          tx,
          sql`select b.bill_number, b.bill_date, b.due_date, s.name supplier, vn.name vendor, v.registration_number reg, b.amount, b.tax_amount, b.total, b.paid, b.status
            from bills b join suppliers s on s.id = b.supplier_id join vendors vn on vn.id = b.vendor_id left join vehicles v on v.id = b.vehicle_id
            ${where([sql`b.deleted_at is null`, sql`b.bill_date between ${c.from} and ${c.to}`, q.vendorId && sql`b.vendor_id = ${q.vendorId}`, q.status && sql`b.status = ${q.status}`])}
            order by b.bill_date desc limit ${MAX_ROWS + 1}`,
        );
        const out = rows.map((r) => ({ bill: r.bill_number as string, date: r.bill_date as string, due: r.due_date as string, supplier: r.supplier as string, vendor: r.vendor as string, vehicle: (r.reg as string) ?? null, amount: m2(r.amount), tax: m2(r.tax_amount), total: m2(r.total), balance: m2(Number(r.total) - Number(r.paid)), status: r.status as string }));
        return {
          columns: [col("bill", "Bill"), col("date", "Date", "date"), col("due", "Due", "date"), col("supplier", "Supplier"), col("vendor", "Vendor"), col("vehicle", "Vehicle"), col("amount", "Amount", "money"), col("tax", "GST", "money"), col("total", "Total", "money"), col("balance", "Balance", "money"), col("status", "Status")],
          rows: out,
          totals: { amount: sum(out, "amount"), tax: sum(out, "tax"), total: sum(out, "total"), balance: sum(out, "balance") },
        };
      }

      case "payments": {
        const rows = await this.rows(
          tx,
          sql`select p.payment_date, p.direction, coalesce(c.name, s.name) party, p.mode, p.reference, p.amount, p.unallocated
            from payments p left join customers c on c.id = p.customer_id left join suppliers s on s.id = p.supplier_id
            ${where([sql`p.payment_date between ${c.from} and ${c.to}`, q.customerId && sql`p.customer_id = ${q.customerId}`, q.status && sql`p.direction = ${q.status}`])}
            order by p.payment_date desc limit ${MAX_ROWS + 1}`,
        );
        const out = rows.map((r) => ({ date: r.payment_date as string, direction: r.direction === "received" ? "Received" : "Paid", party: r.party as string, mode: (r.mode as string).replace("_", " "), reference: (r.reference as string) ?? null, amount: m2(r.amount), advance: m2(r.unallocated) }));
        const inflow = out.filter((r) => r.direction === "Received").reduce((s, r) => s + Number(r.amount), 0);
        const outflow = out.filter((r) => r.direction === "Paid").reduce((s, r) => s + Number(r.amount), 0);
        return {
          columns: [col("date", "Date", "date"), col("direction", "Direction"), col("party", "Customer / supplier"), col("mode", "Mode"), col("reference", "Reference"), col("amount", "Amount", "money"), col("advance", "Unallocated", "money")],
          rows: out,
          totals: { party: `In ${inflow.toFixed(2)} · out ${outflow.toFixed(2)}`, amount: (inflow - outflow).toFixed(2), advance: sum(out, "advance") },
        };
      }

      case "gps_history": {
        const rows = await this.rows(
          tx,
          sql`select ts, latitude, longitude, speed_kph, ignition, odometer_km, fuel_level_pct from telemetry_points
            where vehicle_id = ${q.vehicleId} and ts >= ${c.fromTs} and ts < ${c.toTs} order by ts limit ${MAX_ROWS + 1}`,
        );
        const out = rows.map((r) => ({ at: new Date(r.ts as string).toISOString(), latitude: Math.round(Number(r.latitude) * 1e6) / 1e6, longitude: Math.round(Number(r.longitude) * 1e6) / 1e6, speed: n(r.speed_kph), ignition: r.ignition === null ? null : r.ignition ? "on" : "off", odometer: n(r.odometer_km), fuel: n(r.fuel_level_pct) }));
        return {
          columns: [col("at", "Time", "datetime"), col("latitude", "Latitude", "number"), col("longitude", "Longitude", "number"), col("speed", "Speed (km/h)", "number"), col("ignition", "Ignition"), col("odometer", "Odometer (km)", "km"), col("fuel", "Fuel (%)", "number")],
          rows: out,
          totals: null,
        };
      }

      case "geofence_events": {
        const rows = await this.rows(
          tx,
          sql`select e.at, e.type, g.name geofence, v.id vid, v.registration_number reg, t.code trip, e.duration_s
            from geofence_events e join geofences g on g.id = e.geofence_id join vehicles v on v.id = e.vehicle_id left join trips t on t.id = e.trip_id
            ${where([sql`e.at >= ${c.fromTs}`, sql`e.at < ${c.toTs}`, q.vendorId && sql`e.vendor_id = ${q.vendorId}`, q.vehicleId && sql`e.vehicle_id = ${q.vehicleId}`])}
            order by e.at desc limit ${MAX_ROWS + 1}`,
        );
        const labels: Record<string, string> = { enter: "Entered", exit: "Left", dwell: "Dwell", unauthorized_entry: "Unauthorized entry" };
        return {
          columns: [col("at", "Time", "datetime"), col("event", "Event"), col("geofence", "Geofence"), col("vehicle", "Vehicle"), col("trip", "Trip"), col("minutes", "Time inside (min)", "number")],
          rows: rows.map((r) => ({ at: new Date(r.at as string).toISOString(), event: labels[r.type as string] ?? (r.type as string), geofence: r.geofence as string, vehicle: r.reg as string, trip: (r.trip as string) ?? null, minutes: r.duration_s === null ? null : Math.round(Number(r.duration_s) / 60) })),
          totals: null,
          links: rows.map((r) => `/vehicles/view?id=${r.vid}`),
        };
      }

      case "alert_history": {
        const rows = await this.rows(
          tx,
          sql`select a.id, a.first_detected_at, a.type, a.severity, a.title, a.status, a.occurrences, v.registration_number reg, vn.name vendor,
              extract(epoch from (a.acknowledged_at - a.first_detected_at)) / 60 ack_min, extract(epoch from (a.resolved_at - a.first_detected_at)) / 60 res_min, a.resolution
            from alerts a left join vehicles v on v.id = a.vehicle_id left join vendors vn on vn.id = a.vendor_id
            ${where([sql`a.first_detected_at >= ${c.fromTs}`, sql`a.first_detected_at < ${c.toTs}`, q.vendorId && sql`a.vendor_id = ${q.vendorId}`, q.vehicleId && sql`a.vehicle_id = ${q.vehicleId}`, q.status && sql`a.status = ${q.status}`, q.category && sql`a.type = ${q.category}`])}
            order by a.first_detected_at desc limit ${MAX_ROWS + 1}`,
        );
        const out = rows.map((r) => ({ at: new Date(r.first_detected_at as string).toISOString(), severity: r.severity as string, alert: r.title as string, vendor: (r.vendor as string) ?? null, status: r.status as string, occurrences: n(r.occurrences), ackMin: r.ack_min === null ? null : Math.round(Number(r.ack_min)), resolveMin: r.res_min === null ? null : Math.round(Number(r.res_min)), resolution: (r.resolution as string) ?? null }));
        const acked = out.filter((r) => r.ackMin !== null);
        return {
          columns: [col("at", "Detected", "datetime"), col("severity", "Severity"), col("alert", "Alert"), col("vendor", "Vendor"), col("status", "Status"), col("occurrences", "Times", "number"), col("ackMin", "To acknowledge (min)", "number"), col("resolveMin", "To resolve (min)", "number"), col("resolution", "Resolution")],
          rows: out,
          totals: { occurrences: Number(sum(out, "occurrences", 0)), ackMin: acked.length ? Math.round(acked.reduce((s, r) => s + (r.ackMin ?? 0), 0) / acked.length) : null },
          links: rows.map((r) => `/alerts/?id=${r.id}`),
        };
      }

      case "compliance": {
        const settings = await tenantSettings(tx);
        const rows = await this.rows(
          tx,
          sql`select d.owner_type, d.owner_id, coalesce(v.registration_number, dr.name, vn.name) owner, d.doc_type, d.number, d.issued_on, d.expires_on
            from documents d left join vehicles v on d.owner_type = 'vehicle' and v.id = d.owner_id left join drivers dr on d.owner_type = 'driver' and dr.id = d.owner_id left join vendors vn on d.owner_type = 'vendor' and vn.id = d.owner_id
            ${where([sql`d.is_current = 1`, sql`d.deleted_at is null`, q.vendorId && sql`d.vendor_id = ${q.vendorId}`, q.vehicleId && sql`d.owner_id = ${q.vehicleId}`])}
            order by d.expires_on nulls last limit ${MAX_ROWS + 1}`,
        );
        const out = rows
          .map((r) => {
            const left = r.expires_on ? Math.round((Date.parse(r.expires_on as string) - Date.parse(settings.today)) / 86_400_000) : null;
            const status = left === null ? "no_expiry" : left < 0 ? "expired" : left <= 30 ? "expiring_soon" : "valid";
            return { owner: r.owner as string, ownerType: r.owner_type as string, document: DOCUMENT_TYPE_LABELS[r.doc_type as string] ?? (r.doc_type as string), number: (r.number as string) ?? null, issued: (r.issued_on as string) ?? null, expires: (r.expires_on as string) ?? null, daysLeft: left, status, _type: r.owner_type as string, _id: r.owner_id as string };
          })
          .filter((r) => !q.status || r.status === q.status);
        return {
          columns: [col("owner", "Vehicle / driver / vendor"), col("ownerType", "Type"), col("document", "Document"), col("number", "Number"), col("issued", "Issued", "date"), col("expires", "Expires", "date"), col("daysLeft", "Days left", "number"), col("status", "Status")],
          rows: out.map(({ _type, _id, ...r }) => r),
          totals: null,
          links: out.map((r) => (r._type === "vehicle" ? `/vehicles/view?id=${r._id}&tab=documents` : r._type === "driver" ? `/drivers/view?id=${r._id}` : `/vendors/view?id=${r._id}`)),
        };
      }

      case "maintenance": {
        const rows = await this.rows(
          tx,
          sql`select w.number, w.kind, w.status, w.title, v.id vid, v.registration_number reg, s.name workshop, coalesce(w.completed_at, w.created_at) at, w.odometer_km, w.parts_cost, w.labour_cost, w.tax_amount, w.total
            from work_orders w join vehicles v on v.id = w.vehicle_id left join suppliers s on s.id = w.supplier_id
            ${where([sql`w.deleted_at is null`, sql`coalesce(w.completed_at, w.created_at) >= ${c.fromTs}`, sql`coalesce(w.completed_at, w.created_at) < ${c.toTs}`, q.vendorId && sql`w.vendor_id = ${q.vendorId}`, q.vehicleId && sql`w.vehicle_id = ${q.vehicleId}`, q.status && sql`w.status = ${q.status}`])}
            order by at desc limit ${MAX_ROWS + 1}`,
        );
        const out = rows.map((r) => ({ number: r.number as string, date: new Date(r.at as string).toISOString(), vehicle: r.reg as string, type: r.kind === "preventive" ? "Service" : "Repair", work: r.title as string, workshop: (r.workshop as string) ?? "In-house", status: (r.status as string).replace("_", " "), odometer: n(r.odometer_km), parts: m2(r.parts_cost), labour: m2(r.labour_cost), tax: m2(r.tax_amount), total: m2(r.total) }));
        return {
          columns: [col("number", "Work order"), col("date", "Date", "datetime"), col("vehicle", "Vehicle"), col("type", "Type"), col("work", "Work"), col("workshop", "Workshop"), col("status", "Status"), col("odometer", "Odometer", "km"), col("parts", "Parts", "money"), col("labour", "Labour", "money"), col("tax", "GST", "money"), col("total", "Total", "money")],
          rows: out,
          totals: { parts: sum(out, "parts"), labour: sum(out, "labour"), tax: sum(out, "tax"), total: sum(out, "total") },
          links: rows.map((r) => `/vehicles/view?id=${r.vid}&tab=maintenance`),
        };
      }
    }
  }
}

/** On-time arrivals weigh 60 %, few speeding / harsh events per 1,000 km 40 %. */
export function driverScore(onTimePct: number | null, eventsPer1000Km: number): number {
  const punctuality = onTimePct ?? 75;
  const safety = Math.max(0, 100 - eventsPer1000Km * 10);
  return Math.round(punctuality * 0.6 + safety * 0.4);
}
