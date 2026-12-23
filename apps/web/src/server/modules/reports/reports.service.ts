import "server-only";
import { DOCUMENT_TYPE_LABELS, type ReportColumn, type ReportKey, type ReportQuery, type ReportResult, REPORTS } from "@vms/contracts";
import { addAmounts, subtractAmounts, todayIn, cmpDec, decOut, fixed } from "@vms/domain";
import type { Permission } from "@vms/permissions";
import type { Document } from "mongodb";
import type { AuthContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";
import { col } from "@/server/core/mongo";
import { addDays, tenantSettings } from "@/server/core/tenant-settings";
import { financeService } from "@/server/modules/finance/finance.service";
import { idsOf, isNullFlag, lookup, notEndedBefore, num, routeEnds, tripEnd, zonedMidnight } from "./shared";
import ExcelJS from "exceljs";
import { buildCardReport } from "./card-reports";
import { reportCell, reportCsvValue } from "./cells";
import { buildFinanceReport } from "./finance-reports";
import { buildStoppageReport, STOPPAGE_MAX_DAYS } from "./stoppage-report";
import { estimateToll, roadKm, TOLL_CLASSES, type TollClass } from "./toll-estimate";

// Port of apps/api/src/modules/reports/reports.service.ts. The SQL joins become lookups by id
// through col() (scoped like RLS: an inner join drops rows whose joined row is not visible),
// subqueries become grouped aggregations, and money sums use $toDecimal / exact decimal strings.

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
  q: ReportQuery;
  from: string;
  to: string;
  /** Inclusive day range as timestamps in the organization's time zone: { $gte: fromTs, $lt: toTs }. */
  fromTs: Date;
  toTs: Date;
  tz: string;
  today: string;
  /** Repeated inside an `$or` only so each branch can use its tenant-prefixed index (the scope still filters). */
  tenantId: string | null;
}

/** Permission needed besides report.read, by report. */
const NEEDS: Partial<Record<ReportKey, Permission>> = {
  fuel_by_bunk: "fuel.read",
  toll: "trip.read",
  fleet_summary: "vehicle.read",
  vehicle_utilization: "trip.read",
  trip_history: "trip.read",
  indent_counts_weekly: "trip.read",
  indent_counts_monthly: "trip.read",
  trip_profitability: "finance.read",
  driver_performance: "trip.read",
  fuel_efficiency: "fuel.read",
  fuel_cost: "fuel.read",
  fuel_by_card: "fuel.read",
  toll_by_card: "finance.read",
  expense_summary: "finance.read",
  income_summary: "finance.read",
  vendor_pnl: "finance.read",
  vehicle_pnl: "finance.read",
  invoices: "finance.read",
  bills: "finance.read",
  payments: "finance.read",
  advances: "advance.read",
  advance_status: "advance.read",
  driver_payments: "advance.read",
  monthly_finance: "finance.read",
  stoppage: "tracking.read",
  gps_history: "tracking.read",
  geofence_events: "tracking.read",
  alert_history: "alert.read",
  compliance: "document.read",
  maintenance: "maintenance.read",
};

const column = (key: string, label: string, type: ReportColumn["type"] = "text"): ReportColumn => ({ key, label, type });
const n = (v: unknown) => (v === null || v === undefined ? null : Number(String(v)));
/** Money at 2 decimals, exact for decimal strings / Decimal128 (the old Number(v).toFixed(2)). */
const m2 = (v: unknown) => (v === null || v === undefined ? null : fixed(typeof v === "number" ? String(v) : String(v), 2));
/** Sum of a numeric column (counts, km, litres), rounded like the old sum(). */
const sumNum = (rows: Row[], key: string, digits = 0) => Number(rows.reduce((s, r) => s + Number(r[key] ?? 0), 0).toFixed(digits));
/** Exact sum of a money column. */
const sumMoney = (rows: Row[], key: string) => addAmounts(...rows.map((r) => (r[key] === null || r[key] === undefined ? null : String(r[key]))));
const iso = (v: unknown) => (v ? (v as Date).toISOString() : null);
const eqIf = (field: string, value: string | undefined): Document => (value ? { [field]: value } : {});
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

/**
 * Standard reports (specification 12). Every query goes through col(), so tenant and vendor scope
 * apply as with row-level security; P&L reports use the same calculation as the finance P&L so
 * the numbers reconcile.
 */
export class ReportsService {
  catalog(actor: AuthContext) {
    return REPORTS.filter((r) => !("hidden" in r && r.hidden) && this.allowed(actor, r.key)).map((r) => ({ ...r }));
  }

  allowed(actor: AuthContext, key: ReportKey): boolean {
    const need = NEEDS[key];
    return actor.permissions.has("report.read") && (!need || actor.permissions.has(need));
  }

  async run(actor: AuthContext, key: ReportKey, q: ReportQuery): Promise<ReportResult> {
    const def = REPORTS.find((r) => r.key === key);
    if (!def) throw Errors.notFound("Report");
    if (!this.allowed(actor, key)) throw Errors.forbidden();
    if ((key === "gps_history" || key === "stoppage") && !q.vehicleId) throw Errors.validation([{ path: "vehicleId", message: "Choose a vehicle" }]);
    const settings = await tenantSettings();
    const to = q.to ?? settings.today;
    const from = q.from ?? (key === "fuel_by_bunk" ? to : addDays(to, key === "gps_history" ? -1 : key === "stoppage" ? -6 : -30));
    if (from > to) throw Errors.validation([{ path: "to", message: "The end must be after the start" }]);
    if (key === "gps_history" && Date.parse(to) - Date.parse(from) > 7 * 86_400_000) throw Errors.validation([{ path: "from", message: "GPS history covers at most 7 days" }]);
    if (key === "stoppage" && (Date.parse(to) - Date.parse(from)) / 86_400_000 >= STOPPAGE_MAX_DAYS) throw Errors.validation([{ path: "from", message: `The stoppage report covers at most ${STOPPAGE_MAX_DAYS} days` }]);
    const ctx: Ctx = {
      q,
      from,
      to,
      tz: settings.timezone,
      today: settings.today,
      tenantId: actor.tenantId ?? null,
      fromTs: zonedMidnight(from, settings.timezone),
      toTs: zonedMidnight(addDays(to, 1), settings.timezone),
    };
    const built = await this.build(key, ctx);
    const truncated = built.rows.length > MAX_ROWS;
    const rows = built.rows.slice(0, MAX_ROWS);
    const usesPeriod = (def.filters as readonly string[]).includes("period");
    return {
      key,
      title: def.title,
      from: usesPeriod ? from : null,
      to: usesPeriod ? to : null,
      columns: built.columns,
      rows,
      // Totals add up the rows fetched; past the row limit they would cover only part of the period.
      totals: truncated ? null : (built.totals ?? null),
      links: (built.links ?? rows.map(() => null)).slice(0, MAX_ROWS),
      truncated,
      generatedAt: new Date().toISOString(),
    };
  }

  /** Report title, period and when it was made: the first lines of every download. */
  heading(r: ReportResult): string[] {
    const fmt = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
    return [
      `SMS Logistics · ${r.title}`,
      r.from && r.to ? `Period: ${fmt(r.from)} – ${fmt(r.to)}` : "Period: all",
      `Generated: ${new Date(r.generatedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}`,
    ];
  }

  /** Excel workbook: heading lines, a bold header row, typed cells (₹ amounts, dates) and a total row. */
  async toXlsx(r: ReportResult): Promise<Uint8Array> {
    const wb = new ExcelJS.Workbook();
    wb.creator = "SMS Logistics VMS";
    const ws = wb.addWorksheet(r.title.slice(0, 31).replace(/[\\/?*[\]:]/g, " "));
    const head = this.heading(r);
    head.forEach((h, i) => {
      const cell = ws.getCell(i + 1, 1);
      cell.value = h;
      cell.font = i === 0 ? { bold: true, size: 13 } : { color: { argb: "FF555555" } };
    });
    const top = head.length + 2;
    ws.getRow(top).values = r.columns.map((c) => c.label);
    ws.getRow(top).font = { bold: true };
    ws.getRow(top).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEFF3F8" } };
    r.rows.forEach((row, i) => {
      const xr = ws.getRow(top + 1 + i);
      xr.values = r.columns.map((c) => reportCell(c.type, row[c.key]));
      if (row._kind === "group") xr.font = { bold: true };
    });
    if (r.totals) {
      const tr = ws.getRow(top + 1 + r.rows.length);
      tr.values = r.columns.map((c, i) => (i === 0 ? "Total" : reportCell(c.type, r.totals![c.key])));
      tr.font = { bold: true };
      tr.border = { top: { style: "thin" } };
    }
    r.columns.forEach((c, i) => {
      const col = ws.getColumn(i + 1);
      col.width = Math.min(40, Math.max(12, c.label.length + 2));
      if (c.type === "money") col.numFmt = '"₹"#,##0.00';
      if (c.type === "date") col.numFmt = "dd-mmm-yyyy";
      if (c.type === "datetime") col.numFmt = "dd-mmm-yyyy hh:mm";
    });
    ws.views = [{ state: "frozen", ySplit: top }];
    return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
  }

  /** CSV with a UTF-8 byte-order mark so Excel opens Indian text and ₹ correctly. */
  toCsv(r: ReportResult): string {
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? "" : String(v);
      return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) && Number.isNaN(Number(s)) ? `'${s}` : s).replace(/"/g, '""')}"` : s;
    };
    const lines = [
      ...this.heading(r).map((h) => esc(h)),
      "",
      r.columns.map((c) => esc(c.label)).join(","),
      ...r.rows.map((row) => r.columns.map((c) => esc(reportCsvValue(c.type, row[c.key]))).join(",")),
    ];
    if (r.totals) lines.push(r.columns.map((c, i) => esc(i === 0 ? "Total" : (r.totals![c.key] ?? ""))).join(","));
    return `${BOM}${lines.join("\r\n")}\r\n`;
  }

  private async build(key: ReportKey, c: Ctx): Promise<Built> {
    const { q } = c;
    const tsRange = { $gte: c.fromTs, $lt: c.toTs };
    const dateRange = { $gte: c.from, $lte: c.to };
    switch (key) {
      case "advances":
      case "advance_status":
      case "driver_payments":
      case "monthly_finance":
        return buildFinanceReport(key, q, c.from, c.to);
      case "fuel_by_card":
        return buildCardReport("fuel", q, c.from, c.to, MAX_ROWS);
      case "toll_by_card":
        return buildCardReport("toll", q, c.from, c.to, MAX_ROWS);
      case "fuel_by_bunk": {
        // One block per bunk: a heading row with the bunk's totals, then its fills in time order.
        const found = await col("fuel_transactions")
          .find(
            { filledAt: tsRange, status: { $ne: "rejected" }, ...eqIf("vendorId", q.vendorId), ...eqIf("vehicleId", q.vehicleId), ...(q.station ? { stationName: q.station } : {}) },
            { sort: { filledAt: 1 }, limit: MAX_ROWS + 1 },
          )
          .toArray();
        const vehicles = await lookup("vehicles", idsOf(found, "vehicleId"), { registrationNumber: 1 });
        const fills = found.filter((f) => vehicles.has(String(f.vehicleId)));
        const drivers = await lookup("drivers", idsOf(fills, "driverId"), { name: 1 });
        const bunkOf = (f: Document) => (str(f.stationName)?.trim() || "Bunk not recorded");
        const bunks = [...new Set(fills.map(bunkOf))].sort((a, b) => (a === "Bunk not recorded" ? 1 : b === "Bunk not recorded" ? -1 : a.localeCompare(b)));
        const rows: Row[] = [];
        const links: (string | null)[] = [];
        for (const bunk of bunks) {
          const mine = fills.filter((f) => bunkOf(f) === bunk);
          const items = mine.map((r) => ({
            filledAt: (r.filledAt as Date).toISOString(),
            vehicle: vehicles.get(String(r.vehicleId))!.registrationNumber as string,
            driver: str(drivers.get(String(r.driverId))?.name),
            litres: n(r.litres),
            price: m2(r.pricePerLitre),
            cost: m2(r.totalCost),
            bill: str(r.billNumber),
          }));
          rows.push({ _kind: "group", filledAt: bunk, vehicle: `${items.length} fill${items.length === 1 ? "" : "s"}`, driver: null, litres: sumNum(items, "litres", 2), price: null, cost: sumMoney(items, "cost"), bill: null });
          links.push(null);
          for (const [i, it] of items.entries()) {
            rows.push(it);
            links.push(`/vehicles/view?id=${mine[i]!.vehicleId}&tab=fuel`);
          }
        }
        const fillRows = rows.filter((r) => r._kind !== "group");
        return {
          columns: [column("filledAt", "Time", "datetime"), column("vehicle", "Vehicle"), column("driver", "Driver"), column("litres", "Litres", "number"), column("price", "₹ / litre", "money"), column("cost", "Amount", "money"), column("bill", "Bill no.")],
          rows,
          totals: { litres: sumNum(fillRows, "litres", 2), cost: sumMoney(fillRows, "cost") },
          links,
        };
      }

      case "toll": {
        const cls: TollClass = q.category && q.category in TOLL_CLASSES ? (q.category as TollClass) : "mav";
        const trips = await col("trips")
          .find(
            {
              deletedAt: null,
              status: { $ne: "cancelled" },
              vehicleId: { $ne: null },
              ...eqIf("vendorId", q.vendorId),
              ...eqIf("vehicleId", q.vehicleId),
              $or: [{ startedAt: tsRange }, { completedAt: tsRange }, { startedAt: null, plannedDepartureAt: tsRange }],
            },
            { projection: { code: 1, lrNumber: 1, vehicleId: 1, plannedDepartureAt: 1, startedAt: 1, actualDistanceKm: 1, estimatedDistanceKm: 1 }, sort: { plannedDepartureAt: 1 }, limit: MAX_ROWS + 1 },
          )
          .toArray();
        const ids = trips.map((t) => String(t._id));
        const vehicles = await lookup("vehicles", idsOf(trips, "vehicleId"), { registrationNumber: 1 });
        const ends = await routeEnds(ids);
        const tollCat = await col("finance_categories").findOne({ code: "toll" }, { projection: { _id: 1 } });
        const recorded = new Map(
          tollCat && ids.length
            ? (
                await col("finance_entries").aggregate<{ _id: string; amount: unknown }>([
                  { $match: { status: "posted", deletedAt: null, categoryId: String(tollCat._id), tripId: { $in: ids } } },
                  { $group: { _id: "$tripId", amount: { $sum: { $toDecimal: "$amount" } } } },
                ])
              ).map((r) => [String(r._id), Number(String(r.amount))])
            : [],
        );
        const rows: Row[] = [];
        const links: (string | null)[] = [];
        for (const t of trips) {
          const v = vehicles.get(String(t.vehicleId));
          if (!v) continue;
          const e = ends.get(String(t._id));
          const km = n(t.actualDistanceKm) ?? n(t.estimatedDistanceKm) ?? roadKm(e?.origin ?? null, e?.destination ?? null);
          const est = km ? estimateToll(km, cls) : null;
          const paid = recorded.get(String(t._id));
          rows.push({
            date: todayIn(c.tz, (t.startedAt ?? t.plannedDepartureAt) as Date),
            trip: t.lrNumber ? `LR ${t.lrNumber}` : String(t.code),
            vehicle: v.registrationNumber as string,
            route: `${e?.origin ?? "—"} → ${e?.destination ?? "—"}`,
            km,
            plazas: est?.plazas ?? null,
            toll: paid !== undefined ? fixed(String(paid), 2) : est ? fixed(String(est.amount), 2) : null,
            basis: paid !== undefined ? "Recorded" : est ? "Estimated" : "Place not known",
          });
          links.push(`/trips/view?id=${t._id}`);
        }
        return {
          columns: [column("date", "Date", "date"), column("trip", "Trip"), column("vehicle", "Vehicle"), column("route", "Route"), column("km", "Road km", "km"), column("plazas", "Plazas", "number"), column("toll", "Toll", "money"), column("basis", "Basis")],
          rows,
          totals: { km: sumNum(rows, "km"), plazas: sumNum(rows, "plazas"), toll: sumMoney(rows, "toll") },
          links,
        };
      }

      case "fleet_summary": {
        const vendors = await col("vendors").find({ deletedAt: null, ...eqIf("_id", q.vendorId) }, { sort: { name: 1 } }).toArray();
        const vendorIds = vendors.map((v) => String(v._id));
        const active = await col("vehicles").find({ vendorId: { $in: vendorIds }, deletedAt: null, lifecycleStatus: "active" }, { projection: { vendorId: 1 } }).toArray();
        const vehicleVendor = new Map(active.map((v) => [String(v._id), String(v.vendorId)]));
        // vehicles join device_assignments (open) join devices (kind gps): one row per open GPS assignment
        const assignments = await col("device_assignments").find({ vehicleId: { $in: [...vehicleVendor.keys()] }, endsAt: null }, { projection: { vehicleId: 1, deviceId: 1 } }).toArray();
        const gps = await lookup("devices", idsOf(assignments, "deviceId"), { kind: 1 });
        const withGps = new Map<string, number>();
        for (const a of assignments) {
          if (gps.get(String(a.deviceId))?.kind !== "gps") continue;
          const v = vehicleVendor.get(String(a.vehicleId))!;
          withGps.set(v, (withGps.get(v) ?? 0) + 1);
        }
        const vehicles = new Map<string, number>();
        for (const v of vehicleVendor.values()) vehicles.set(v, (vehicles.get(v) ?? 0) + 1);
        const trips = new Map(
          (
            await col("trips").aggregate([
              { $match: { vendorId: { $in: vendorIds }, status: "completed", completedAt: tsRange, deletedAt: null } },
              { $group: { _id: "$vendorId", n: { $sum: 1 }, km: { $sum: { $toDecimal: "$actualDistanceKm" } } } },
            ])
          ).map((r) => [String(r._id), r]),
        );
        const money = new Map<string, string>();
        for (const r of await col("finance_entries").aggregate([
          { $match: { vendorId: { $in: vendorIds }, status: "posted", entryDate: dateRange } },
          { $group: { _id: { vendorId: "$vendorId", kind: "$kind" }, amount: { $sum: { $toDecimal: "$amount" } } } },
        ]))
          money.set(`${r._id.vendorId}:${r._id.kind}`, decOut(r.amount));
        const out = vendors.map((v) => {
          const id = String(v._id);
          const revenue = money.get(`${id}:income`) ?? "0.00";
          const expenses = money.get(`${id}:expense`) ?? "0.00";
          return { vendor: v.name as string, vehicles: vehicles.get(id) ?? 0, withGps: withGps.get(id) ?? 0, trips: (trips.get(id)?.n as number) ?? 0, km: Math.round(num(trips.get(id)?.km)), revenue, expenses, profit: subtractAmounts(revenue, expenses) };
        });
        return {
          columns: [column("vendor", "Vendor"), column("vehicles", "Active vehicles", "number"), column("withGps", "With GPS", "number"), column("trips", "Trips", "number"), column("km", "Distance (km)", "km"), column("revenue", "Revenue", "money"), column("expenses", "Expenses", "money"), column("profit", "Profit", "money")],
          rows: out,
          totals: { vehicles: sumNum(out, "vehicles"), withGps: sumNum(out, "withGps"), trips: sumNum(out, "trips"), km: sumNum(out, "km"), revenue: sumMoney(out, "revenue"), expenses: sumMoney(out, "expenses"), profit: sumMoney(out, "profit") },
          links: vendors.map((v) => `/vendors/view?id=${v._id}`),
        };
      }

      case "vehicle_utilization": {
        const days = Math.round((Date.parse(c.to) - Date.parse(c.from)) / 86_400_000) + 1;
        const all = await col("vehicles").find({ deletedAt: null, lifecycleStatus: "active", ...eqIf("vendorId", q.vendorId), ...eqIf("_id", q.vehicleId) }, { projection: { registrationNumber: 1, vendorId: 1 } }).toArray();
        const vendors = await lookup("vendors", idsOf(all, "vendorId"), { name: 1 });
        const vehicles = all.filter((v) => vendors.has(String(v.vendorId)));
        const now = new Date();
        const end = (t: Document) => tripEnd(t, now);
        // left join trips t on t.vehicle_id = v.id and t.deleted_at is null and t.started_at < toTs and coalesce(arrived, completed, now()) >= fromTs
        const trips = await col("trips")
          .find(
            { vehicleId: { $in: vehicles.map((v) => String(v._id)) }, deletedAt: null, startedAt: { $lt: c.toTs }, ...notEndedBefore(c.fromTs) },
            { projection: { vehicleId: 1, status: 1, actualDistanceKm: 1, startedAt: 1, arrivedAt: 1, completedAt: 1 } },
          )
          .toArray();
        const byVehicle = new Map<string, Document[]>();
        for (const t of trips) byVehicle.set(String(t.vehicleId), [...(byVehicle.get(String(t.vehicleId)) ?? []), t]);
        const rows = vehicles
          .map((v) => {
            const list = byVehicle.get(String(v._id)) ?? [];
            const done = list.filter((t) => t.status === "completed");
            const hours = list.reduce((s, t) => s + (Math.min(end(t).getTime(), c.toTs.getTime()) - Math.max((t.startedAt as Date).getTime(), c.fromTs.getTime())) / 3_600_000, 0);
            return {
              id: String(v._id),
              reg: v.registrationNumber as string,
              vendor: vendors.get(String(v.vendorId))!.name as string,
              trips: done.length,
              km: done.reduce((s, t) => s + num(t.actualDistanceKm), 0),
              hours,
              activeDays: new Set(list.map((t) => todayIn(c.tz, t.startedAt as Date))).size,
            };
          })
          .sort((a, b) => b.activeDays - a.activeDays || b.km - a.km);
        const out = rows.map((r) => ({ vehicle: r.reg, vendor: r.vendor, trips: r.trips, km: Math.round(r.km), hours: Math.round(r.hours), activeDays: r.activeDays, utilization: Math.round((r.activeDays / days) * 1000) / 10 }));
        const avg = out.length ? Math.round((out.reduce((s, r) => s + r.utilization, 0) / out.length) * 10) / 10 : null;
        return {
          columns: [column("vehicle", "Vehicle"), column("vendor", "Vendor"), column("trips", "Trips", "number"), column("km", "Distance (km)", "km"), column("hours", "Hours on trips", "number"), column("activeDays", `Days on a trip (of ${days})`, "number"), column("utilization", "Utilization", "percent")],
          rows: out,
          totals: { trips: sumNum(out, "trips"), km: sumNum(out, "km"), hours: sumNum(out, "hours"), utilization: avg },
          links: rows.map((r) => `/vehicles/view?id=${r.id}&tab=trips`),
        };
      }

      case "trip_history": {
        const found = await col("trips").aggregate([
          { $match: { deletedAt: null, ...eqIf("vendorId", q.vendorId), ...eqIf("vehicleId", q.vehicleId), ...eqIf("driverId", q.driverId), ...eqIf("customerId", q.customerId), ...eqIf("status", q.status) } },
          { $addFields: { _at: { $ifNull: ["$startedAt", { $ifNull: ["$plannedDepartureAt", "$createdAt"] }] }, _ord: { $ifNull: ["$startedAt", { $ifNull: ["$plannedDepartureAt", null] }] } } },
          { $match: { _at: tsRange } },
          // order by coalesce(started_at, planned_departure_at) desc: PostgreSQL puts nulls first
          { $addFields: { _ordNull: isNullFlag("_ord") } },
          { $sort: { _ordNull: -1, _ord: -1, _id: -1 } },
          { $limit: MAX_ROWS + 1 },
        ]);
        const vendors = await lookup("vendors", idsOf(found, "vendorId"), { name: 1 });
        const rows = found.filter((t) => vendors.has(String(t.vendorId)));
        const [vehicles, drivers, customers, ends] = await Promise.all([
          lookup("vehicles", idsOf(rows, "vehicleId"), { registrationNumber: 1 }),
          lookup("drivers", idsOf(rows, "driverId"), { name: 1 }),
          lookup("customers", idsOf(rows, "customerId"), { name: 1 }),
          routeEnds(rows.map((t) => String(t._id))),
        ]);
        const out = rows.map((r) => {
          const late = r.arrivedAt && r.expectedArrivalAt ? Math.round(((r.arrivedAt as Date).getTime() - (r.expectedArrivalAt as Date).getTime()) / 60_000) : null;
          const e = ends.get(String(r._id));
          return {
            trip: r.code as string,
            status: r.status as string,
            vehicle: str(vehicles.get(String(r.vehicleId))?.registrationNumber),
            driver: str(drivers.get(String(r.driverId))?.name),
            customer: str(customers.get(String(r.customerId))?.name),
            route: `${e?.origin ?? ""} → ${e?.destination ?? ""}`,
            departed: iso(r.startedAt),
            arrived: iso(r.arrivedAt),
            delayMin: late !== null ? Math.max(0, late) : null,
            km: n(r.actualDistanceKm ?? r.estimatedDistanceKm),
            income: m2(r.incomeAmount),
          };
        });
        return {
          columns: [column("trip", "Trip"), column("status", "Status"), column("vehicle", "Vehicle"), column("driver", "Driver"), column("customer", "Customer"), column("route", "Route"), column("departed", "Departed", "datetime"), column("arrived", "Arrived", "datetime"), column("delayMin", "Late (min)", "number"), column("km", "Distance (km)", "km"), column("income", "Income", "money")],
          rows: out,
          totals: { km: sumNum(out, "km", 1), income: sumMoney(out, "income") },
          links: rows.map((r) => `/trips/view?id=${r._id}`),
        };
      }

      case "indent_counts_weekly":
      case "indent_counts_monthly": {
        const weekly = key === "indent_counts_weekly";
        // Counted on the day the trip was planned to leave (or left), in the organization's time zone.
        const found = await col("trips").aggregate<{ _id: { period: string; customerId: string | null }; actual: number; additional: number }>([
          // _at is the started time when there is one, else sortAt (planned departure, else created), so this
          // $or holds every trip in range and each branch uses an index (trips_started_idx / trips_sort_idx).
          // The $type is what lets the planner use the partial trips_started_idx; the exact _at match follows.
          {
            $match: {
              deletedAt: null,
              status: { $ne: "cancelled" },
              ...eqIf("vendorId", q.vendorId),
              ...eqIf("customerId", q.customerId),
              $or: [
                { ...eqIf("tenantId", c.tenantId ?? undefined), startedAt: { $type: "date", ...tsRange } },
                { ...eqIf("tenantId", c.tenantId ?? undefined), startedAt: null, sortAt: tsRange },
              ],
            },
          },
          { $addFields: { _at: { $ifNull: ["$startedAt", { $ifNull: ["$plannedDepartureAt", "$createdAt"] }] } } },
          { $match: { _at: tsRange } },
          {
            $group: {
              _id: {
                period: weekly
                  ? { $dateToString: { format: "%Y-%m-%d", date: { $dateTrunc: { date: "$_at", unit: "week", startOfWeek: "monday", timezone: c.tz } }, timezone: c.tz } }
                  : { $dateToString: { format: "%Y-%m", date: "$_at", timezone: c.tz } },
                customerId: { $ifNull: ["$customerId", null] },
              },
              actual: { $sum: { $cond: [{ $eq: ["$indentType", "additional"] }, 0, 1] } },
              additional: { $sum: { $cond: [{ $eq: ["$indentType", "additional"] }, 1, 0] } },
            },
          },
          { $sort: { "_id.period": 1, "_id.customerId": 1 } },
        ]);
        const names = await lookup("customers", idsOf(found.map((f) => ({ customerId: f._id.customerId })), "customerId"), { name: 1 });
        const out: Row[] = found
          .map((f) => ({
            period: f._id.period,
            customer: f._id.customerId ? str(names.get(f._id.customerId)?.name) : "(No customer)",
            actual: f.actual,
            additional: f.additional,
            total: f.actual + f.additional,
          }))
          // A customer outside the caller's scope has no name: its trips are not counted for them either.
          .filter((r) => r.customer !== null);
        return {
          columns: [column("period", weekly ? "Week starting" : "Month"), column("customer", "Customer"), column("actual", "Actual", "number"), column("additional", "Additional", "number"), column("total", "Total", "number")],
          rows: out,
          totals: { actual: sumNum(out, "actual"), additional: sumNum(out, "additional"), total: sumNum(out, "total") },
        };
      }

      case "trip_profitability": {
        const rows = await col("trips")
          .find({ deletedAt: null, status: "completed", completedAt: tsRange, ...eqIf("vendorId", q.vendorId), ...eqIf("vehicleId", q.vehicleId), ...eqIf("customerId", q.customerId) }, { sort: { completedAt: -1 }, limit: MAX_ROWS + 1 })
          .toArray();
        const tripIds = rows.map((t) => String(t._id));
        const [vehicles, customers, ends, sums] = await Promise.all([
          lookup("vehicles", idsOf(rows, "vehicleId"), { registrationNumber: 1 }),
          lookup("customers", idsOf(rows, "customerId"), { name: 1 }),
          routeEnds(tripIds),
          col("finance_entries").aggregate([
            { $match: { tripId: { $in: tripIds }, status: "posted", kind: { $in: ["income", "expense"] } } },
            { $group: { _id: { tripId: "$tripId", kind: "$kind" }, amount: { $sum: { $toDecimal: "$amount" } } } },
          ]),
        ]);
        const amounts = new Map(sums.map((s) => [`${s._id.tripId}:${s._id.kind}`, decOut(s.amount)]));
        const out = rows.map((r) => {
          const id = String(r._id);
          const income = amounts.get(`${id}:income`) ?? "0.00";
          const costs = amounts.get(`${id}:expense`) ?? "0.00";
          const profit = subtractAmounts(income, costs);
          const km = r.actualDistanceKm;
          const e = ends.get(id);
          return {
            trip: r.code as string,
            vehicle: str(vehicles.get(String(r.vehicleId))?.registrationNumber),
            customer: str(customers.get(String(r.customerId))?.name),
            route: `${e?.origin ?? ""} → ${e?.destination ?? ""}`,
            km: n(km),
            income,
            costs,
            profit,
            margin: Number(income) ? Math.round((Number(profit) / Number(income)) * 1000) / 10 : null,
            perKm: km && Number(km) > 0 ? m2(Number(profit) / Number(km)) : null,
          };
        });
        const ti = sumMoney(out, "income");
        const tp = sumMoney(out, "profit");
        return {
          columns: [column("trip", "Trip"), column("vehicle", "Vehicle"), column("customer", "Customer"), column("route", "Route"), column("km", "Distance (km)", "km"), column("income", "Income", "money"), column("costs", "Trip costs", "money"), column("profit", "Profit", "money"), column("margin", "Margin", "percent"), column("perKm", "Profit / km", "money")],
          rows: out,
          totals: { km: sumNum(out, "km", 1), income: ti, costs: sumMoney(out, "costs"), profit: tp, margin: Number(ti) ? Math.round((Number(tp) / Number(ti)) * 1000) / 10 : null },
          links: rows.map((r) => `/trips/view?id=${r._id}`),
        };
      }

      case "driver_performance": {
        const all = await col("drivers").find({ deletedAt: null, ...eqIf("vendorId", q.vendorId), ...eqIf("_id", q.driverId) }, { projection: { name: 1, vendorId: 1 } }).toArray();
        const vendors = await lookup("vendors", idsOf(all, "vendorId"), { name: 1 });
        const drivers = all.filter((d) => vendors.has(String(d.vendorId)));
        const driverIds = drivers.map((d) => String(d._id));
        const [trips, events] = await Promise.all([
          col("trips").find({ driverId: { $in: driverIds }, deletedAt: null, completedAt: tsRange }, { projection: { driverId: 1, status: 1, expectedArrivalAt: 1, arrivedAt: 1, actualDistanceKm: 1 } }).toArray(),
          col("alerts").aggregate([
            { $match: { driverId: { $in: driverIds }, type: { $in: ["overspeed", "driver_event"] }, firstDetectedAt: tsRange } },
            { $group: { _id: "$driverId", n: { $sum: 1 } } },
          ]),
        ]);
        const eventsBy = new Map(events.map((e) => [String(e._id), e.n as number]));
        const rows = drivers
          .map((d) => {
            const done = trips.filter((t) => String(t.driverId) === String(d._id) && t.status === "completed");
            const timed = done.filter((t) => t.expectedArrivalAt && t.arrivedAt);
            return {
              id: String(d._id),
              name: d.name as string,
              vendor: vendors.get(String(d.vendorId))!.name as string,
              trips: done.length,
              onTime: timed.filter((t) => (t.arrivedAt as Date).getTime() <= (t.expectedArrivalAt as Date).getTime() + 15 * 60_000).length,
              timed: timed.length,
              km: done.reduce((s, t) => s + num(t.actualDistanceKm), 0),
              events: eventsBy.get(String(d._id)) ?? 0,
            };
          })
          .sort((a, b) => b.trips - a.trips);
        const out = rows.map((r) => {
          const onTime = r.timed ? Math.round((r.onTime / r.timed) * 1000) / 10 : null;
          const per1000 = r.km > 0 ? Math.round((r.events / r.km) * 1000 * 10) / 10 : 0;
          return { driver: r.name, vendor: r.vendor, trips: r.trips, km: Math.round(r.km), onTime, events: r.events, per1000, score: driverScore(onTime, per1000) };
        });
        return {
          columns: [column("driver", "Driver"), column("vendor", "Vendor"), column("trips", "Trips", "number"), column("km", "Distance (km)", "km"), column("onTime", "On time", "percent"), column("events", "Speeding / harsh events", "number"), column("per1000", "Events per 1,000 km", "number"), column("score", "Score", "number")],
          rows: out,
          totals: { trips: sumNum(out, "trips"), km: sumNum(out, "km"), events: sumNum(out, "events") },
          links: rows.map((r) => `/drivers/view?id=${r.id}`),
        };
      }

      case "fuel_efficiency": {
        const all = await col("vehicles").find({ deletedAt: null, ...eqIf("vendorId", q.vendorId), ...eqIf("_id", q.vehicleId) }, { sort: { registrationNumber: 1 }, projection: { registrationNumber: 1, vendorId: 1 } }).toArray();
        const vendors = await lookup("vendors", idsOf(all, "vendorId"), { name: 1 });
        const vehicles = all.filter((v) => vendors.has(String(v.vendorId)));
        const vehicleIds = vehicles.map((v) => String(v._id));
        const [fuel, trips] = await Promise.all([
          col("fuel_transactions").aggregate([
            { $match: { vehicleId: { $in: vehicleIds }, status: { $ne: "rejected" }, filledAt: tsRange } },
            { $group: { _id: "$vehicleId", litres: { $sum: { $toDecimal: "$litres" } }, cost: { $sum: { $toDecimal: "$totalCost" } } } },
          ]),
          col("trips").aggregate([
            { $match: { vehicleId: { $in: vehicleIds }, status: "completed", completedAt: tsRange, deletedAt: null } },
            { $group: { _id: "$vehicleId", km: { $sum: { $toDecimal: "$actualDistanceKm" } } } },
          ]),
        ]);
        const fuelBy = new Map(fuel.map((f) => [String(f._id), f]));
        const kmBy = new Map(trips.map((t) => [String(t._id), num(t.km)]));
        const out = vehicles
          .map((v) => {
            const id = String(v._id);
            const f = fuelBy.get(id);
            return { id, reg: v.registrationNumber as string, vendor: vendors.get(String(v.vendorId))!.name as string, litres: num(f?.litres), cost: f ? decOut(f.cost) : "0.00", km: kmBy.get(id) ?? 0 };
          })
          .filter((r) => r.litres > 0 || r.km > 0)
          .map((r) => ({
            vehicle: r.reg,
            vendor: r.vendor,
            km: Math.round(r.km),
            litres: Math.round(r.litres),
            kmPerLitre: r.litres > 0 ? Math.round((r.km / r.litres) * 100) / 100 : null,
            cost: r.cost,
            costPerKm: r.km > 0 ? m2(Number(r.cost) / r.km) : null,
            _id: r.id,
          }));
        const tk = sumNum(out, "km");
        const tl = sumNum(out, "litres");
        const tc = sumMoney(out, "cost");
        return {
          columns: [column("vehicle", "Vehicle"), column("vendor", "Vendor"), column("km", "Distance (km)", "km"), column("litres", "Litres", "number"), column("kmPerLitre", "km / l", "number"), column("cost", "Fuel cost", "money"), column("costPerKm", "Cost / km", "money")],
          rows: out.map(({ _id, ...r }) => r),
          totals: { km: tk, litres: tl, kmPerLitre: tl ? Math.round((tk / tl) * 100) / 100 : null, cost: tc, costPerKm: tk ? m2(Number(tc) / tk) : null },
          links: out.map((r) => `/vehicles/view?id=${r._id}&tab=fuel`),
        };
      }

      case "fuel_cost": {
        const found = await col("fuel_transactions")
          .find({ filledAt: tsRange, ...eqIf("vendorId", q.vendorId), ...eqIf("vehicleId", q.vehicleId), ...eqIf("driverId", q.driverId), ...eqIf("status", q.status) }, { sort: { filledAt: -1 }, limit: MAX_ROWS + 1 })
          .toArray();
        const vehicles = await lookup("vehicles", idsOf(found, "vehicleId"), { registrationNumber: 1 });
        const rows = found.filter((f) => vehicles.has(String(f.vehicleId)));
        const drivers = await lookup("drivers", idsOf(rows, "driverId"), { name: 1 });
        const out = rows.map((r) => ({
          filledAt: (r.filledAt as Date).toISOString(),
          vehicle: vehicles.get(String(r.vehicleId))!.registrationNumber as string,
          driver: str(drivers.get(String(r.driverId))?.name),
          station: str(r.stationName),
          litres: n(r.litres),
          price: m2(r.pricePerLitre),
          cost: m2(r.totalCost),
          bill: str(r.billNumber),
          status: r.status as string,
        }));
        return {
          columns: [column("filledAt", "Filled", "datetime"), column("vehicle", "Vehicle"), column("driver", "Driver"), column("station", "Station"), column("litres", "Litres", "number"), column("price", "₹ / litre", "money"), column("cost", "Cost", "money"), column("bill", "Bill no."), column("status", "Status")],
          rows: out,
          totals: { litres: sumNum(out, "litres", 2), cost: sumMoney(out, "cost") },
          links: rows.map((r) => `/vehicles/view?id=${r.vehicleId}&tab=fuel`),
        };
      }

      case "expense_summary":
      case "income_summary": {
        const kind = key === "expense_summary" ? "expense" : "income";
        const categoryFilter: Document = {};
        if (q.category) categoryFilter.categoryId = { $in: (await col("finance_categories").find({ code: q.category }, { projection: { _id: 1 } }).toArray()).map((x) => String(x._id)) };
        const groups = await col("finance_entries").aggregate([
          { $match: { status: "posted", kind, entryDate: dateRange, ...eqIf("vendorId", q.vendorId), ...eqIf("vehicleId", q.vehicleId), ...eqIf("customerId", q.customerId), ...categoryFilter } },
          {
            $group: {
              _id: { categoryId: "$categoryId", vendorId: "$vendorId", customerId: "$customerId" },
              entries: { $sum: 1 },
              amount: { $sum: { $toDecimal: "$amount" } },
              tax: { $sum: { $toDecimal: "$taxAmount" } },
              total: { $sum: { $toDecimal: "$total" } },
            },
          },
        ]);
        const keys = groups.map((g) => g._id as Document);
        const [categories, vendors, customers] = await Promise.all([
          lookup("finance_categories", idsOf(keys, "categoryId"), { name: 1 }),
          lookup("vendors", idsOf(keys, "vendorId"), { name: 1 }),
          lookup("customers", idsOf(keys, "customerId"), { name: 1 }),
        ]);
        // group by category name, party (as the old `group by 1, 2`)
        const merged = new Map<string, { category: string; party: string; entries: number; amount: string; tax: string; total: string }>();
        for (const g of groups) {
          const cat = categories.get(String(g._id.categoryId));
          const vendor = vendors.get(String(g._id.vendorId));
          if (!cat || !vendor) continue; // inner joins
          const party = kind === "income" ? ((customers.get(String(g._id.customerId))?.name as string | undefined) ?? "—") : (vendor.name as string);
          const k = JSON.stringify([cat.name, party]);
          const acc = merged.get(k) ?? { category: cat.name as string, party, entries: 0, amount: "0.00", tax: "0.00", total: "0.00" };
          acc.entries += g.entries as number;
          acc.amount = addAmounts(acc.amount, decOut(g.amount));
          acc.tax = addAmounts(acc.tax, decOut(g.tax));
          acc.total = addAmounts(acc.total, decOut(g.total));
          merged.set(k, acc);
        }
        const out = [...merged.values()].sort((a, b) => (a.category < b.category ? -1 : a.category > b.category ? 1 : cmpDec(b.amount, a.amount)));
        return {
          columns: [column("category", "Category"), column("party", kind === "income" ? "Customer" : "Vendor"), column("entries", "Entries", "number"), column("amount", "Amount (before GST)", "money"), column("tax", "GST", "money"), column("total", "Total", "money")],
          rows: out,
          totals: { entries: sumNum(out, "entries"), amount: sumMoney(out, "amount"), tax: sumMoney(out, "tax"), total: sumMoney(out, "total") },
        };
      }

      case "vendor_pnl":
      case "vehicle_pnl": {
        const groupBy = key === "vendor_pnl" ? "vendor" : "vehicle";
        const p = await financeService.pnl({ from: c.from, to: c.to, groupBy, vendorId: q.vendorId, vehicleId: q.vehicleId });
        const out = p.rows.map((r) => ({ name: r.name, vendor: r.vendorName, trips: r.trips, km: Math.round(r.distanceKm), revenue: r.revenue, expenses: r.expenses, allocated: r.allocated, profit: r.profit, margin: r.marginPct, costPerKm: r.costPerKm === null ? null : r.costPerKm.toFixed(2) }));
        const t = p.totals;
        return {
          columns: [
            column("name", groupBy === "vendor" ? "Vendor" : "Vehicle"),
            ...(groupBy === "vehicle" ? [column("vendor", "Vendor")] : []),
            column("trips", "Trips", "number"),
            column("km", "Distance (km)", "km"),
            column("revenue", "Revenue", "money"),
            column("expenses", "Expenses", "money"),
            ...(groupBy === "vehicle" ? [column("allocated", "Shared costs", "money")] : []),
            column("profit", "Profit", "money"),
            column("margin", "Margin", "percent"),
            column("costPerKm", "Cost / km", "money"),
          ],
          rows: out,
          totals: { trips: t.trips, km: Math.round(t.distanceKm), revenue: t.revenue, expenses: t.expenses, allocated: t.allocated, profit: t.profit, margin: t.marginPct, costPerKm: t.costPerKm === null ? null : t.costPerKm.toFixed(2) },
          links: p.rows.map((r) => (groupBy === "vehicle" ? `/vehicles/view?id=${r.id}&tab=finance` : `/reports?report=vehicle_pnl&vendorId=${r.id}`)),
        };
      }

      case "invoices": {
        const found = await col("invoices").aggregate([
          { $match: { invoiceDate: dateRange, ...eqIf("customerId", q.customerId), ...eqIf("status", q.status) } },
          // order by invoice_date desc, number desc: drafts (null number) first, as in PostgreSQL
          { $addFields: { _numberNull: isNullFlag("number") } },
          { $sort: { invoiceDate: -1, _numberNull: -1, number: -1, _id: -1 } },
          { $limit: MAX_ROWS + 1 },
        ]);
        const customers = await lookup("customers", idsOf(found, "customerId"), { name: 1, gstin: 1 });
        const rows = found.filter((i) => customers.has(String(i.customerId)));
        const out = rows.map((r) => {
          const cu = customers.get(String(r.customerId))!;
          return {
            number: (r.number as string | null) ?? "Draft",
            date: r.invoiceDate as string,
            due: r.dueDate as string,
            customer: cu.name as string,
            gstin: str(cu.gstin),
            taxable: m2(r.taxable),
            cgst: m2(r.cgst),
            sgst: m2(r.sgst),
            igst: m2(r.igst),
            total: m2(r.total),
            balance: subtractAmounts(m2(r.total) ?? "0", m2(r.paid) ?? "0"),
            status: r.status as string,
          };
        });
        return {
          columns: [column("number", "Invoice"), column("date", "Date", "date"), column("due", "Due", "date"), column("customer", "Customer"), column("gstin", "GSTIN"), column("taxable", "Taxable", "money"), column("cgst", "CGST", "money"), column("sgst", "SGST", "money"), column("igst", "IGST", "money"), column("total", "Total", "money"), column("balance", "Balance", "money"), column("status", "Status")],
          rows: out,
          totals: { taxable: sumMoney(out, "taxable"), cgst: sumMoney(out, "cgst"), sgst: sumMoney(out, "sgst"), igst: sumMoney(out, "igst"), total: sumMoney(out, "total"), balance: sumMoney(out, "balance") },
          links: rows.map((r) => `/billing/invoice?id=${r._id}`),
        };
      }

      case "bills": {
        const found = await col("bills")
          .find({ deletedAt: null, billDate: dateRange, ...eqIf("vendorId", q.vendorId), ...eqIf("status", q.status) }, { sort: { billDate: -1 }, limit: MAX_ROWS + 1 })
          .toArray();
        const [suppliers, vendors, vehicles] = await Promise.all([
          lookup("suppliers", idsOf(found, "supplierId"), { name: 1 }),
          lookup("vendors", idsOf(found, "vendorId"), { name: 1 }),
          lookup("vehicles", idsOf(found, "vehicleId"), { registrationNumber: 1 }),
        ]);
        const rows = found.filter((b) => suppliers.has(String(b.supplierId)) && vendors.has(String(b.vendorId)));
        const out = rows.map((r) => ({
          bill: r.billNumber as string,
          date: r.billDate as string,
          due: r.dueDate as string,
          supplier: suppliers.get(String(r.supplierId))!.name as string,
          vendor: vendors.get(String(r.vendorId))!.name as string,
          vehicle: str(vehicles.get(String(r.vehicleId))?.registrationNumber),
          amount: m2(r.amount),
          tax: m2(r.taxAmount),
          total: m2(r.total),
          balance: subtractAmounts(m2(r.total) ?? "0", m2(r.paid) ?? "0"),
          status: r.status as string,
        }));
        return {
          columns: [column("bill", "Bill"), column("date", "Date", "date"), column("due", "Due", "date"), column("supplier", "Supplier"), column("vendor", "Vendor"), column("vehicle", "Vehicle"), column("amount", "Amount", "money"), column("tax", "GST", "money"), column("total", "Total", "money"), column("balance", "Balance", "money"), column("status", "Status")],
          rows: out,
          totals: { amount: sumMoney(out, "amount"), tax: sumMoney(out, "tax"), total: sumMoney(out, "total"), balance: sumMoney(out, "balance") },
        };
      }

      case "payments": {
        const rows = await col("payments")
          .find({ paymentDate: dateRange, ...eqIf("customerId", q.customerId), ...eqIf("direction", q.status) }, { sort: { paymentDate: -1 }, limit: MAX_ROWS + 1 })
          .toArray();
        const [customers, suppliers] = await Promise.all([lookup("customers", idsOf(rows, "customerId"), { name: 1 }), lookup("suppliers", idsOf(rows, "supplierId"), { name: 1 })]);
        const out = rows.map((r) => ({
          date: r.paymentDate as string,
          direction: r.direction === "received" ? "Received" : "Paid",
          party: (customers.get(String(r.customerId))?.name ?? suppliers.get(String(r.supplierId))?.name ?? null) as string | null,
          mode: (r.mode as string).replace("_", " "),
          reference: str(r.reference),
          amount: m2(r.amount),
          advance: m2(r.unallocated),
        }));
        const inflow = sumMoney(out.filter((r) => r.direction === "Received"), "amount");
        const outflow = sumMoney(out.filter((r) => r.direction === "Paid"), "amount");
        return {
          columns: [column("date", "Date", "date"), column("direction", "Direction"), column("party", "Customer / supplier"), column("mode", "Mode"), column("reference", "Reference"), column("amount", "Amount", "money"), column("advance", "Unallocated", "money")],
          rows: out,
          totals: { party: `In ${inflow} · out ${outflow}`, amount: subtractAmounts(inflow, outflow), advance: sumMoney(out, "advance") },
        };
      }

      case "stoppage":
        return buildStoppageReport(q.vehicleId!, c.fromTs, c.toTs);

      case "gps_history": {
        const rows = await col("telemetry_points").find({ vehicleId: q.vehicleId, ts: tsRange }, { sort: { ts: 1 }, limit: MAX_ROWS + 1 }).toArray();
        const out = rows.map((r) => ({
          at: (r.ts as Date).toISOString(),
          latitude: Math.round(Number(r.latitude) * 1e6) / 1e6,
          longitude: Math.round(Number(r.longitude) * 1e6) / 1e6,
          speed: n(r.speedKph),
          ignition: r.ignition === null || r.ignition === undefined ? null : r.ignition ? "on" : "off",
          odometer: n(r.odometerKm),
          fuel: n(r.fuelLevelPct),
        }));
        return {
          columns: [column("at", "Time", "datetime"), column("latitude", "Latitude", "number"), column("longitude", "Longitude", "number"), column("speed", "Speed (km/h)", "number"), column("ignition", "Ignition"), column("odometer", "Odometer (km)", "km"), column("fuel", "Fuel (%)", "number")],
          rows: out,
          totals: null,
        };
      }

      case "geofence_events": {
        const found = await col("geofence_events").find({ at: tsRange, ...eqIf("vendorId", q.vendorId), ...eqIf("vehicleId", q.vehicleId) }, { sort: { at: -1 }, limit: MAX_ROWS + 1 }).toArray();
        const [geofences, vehicles, trips] = await Promise.all([
          lookup("geofences", idsOf(found, "geofenceId"), { name: 1 }),
          lookup("vehicles", idsOf(found, "vehicleId"), { registrationNumber: 1 }),
          lookup("trips", idsOf(found, "tripId"), { code: 1 }),
        ]);
        const rows = found.filter((e) => geofences.has(String(e.geofenceId)) && vehicles.has(String(e.vehicleId)));
        const labels: Record<string, string> = { enter: "Entered", exit: "Left", dwell: "Dwell", unauthorized_entry: "Unauthorized entry" };
        return {
          columns: [column("at", "Time", "datetime"), column("event", "Event"), column("geofence", "Geofence"), column("vehicle", "Vehicle"), column("trip", "Trip"), column("minutes", "Time inside (min)", "number")],
          rows: rows.map((r) => ({
            at: (r.at as Date).toISOString(),
            event: labels[r.type as string] ?? (r.type as string),
            geofence: geofences.get(String(r.geofenceId))!.name as string,
            vehicle: vehicles.get(String(r.vehicleId))!.registrationNumber as string,
            trip: str(trips.get(String(r.tripId))?.code),
            minutes: r.durationS === null || r.durationS === undefined ? null : Math.round(Number(r.durationS) / 60),
          })),
          totals: null,
          links: rows.map((r) => `/vehicles/view?id=${r.vehicleId}`),
        };
      }

      case "alert_history": {
        const rows = await col("alerts")
          .find({ firstDetectedAt: tsRange, ...eqIf("vendorId", q.vendorId), ...eqIf("vehicleId", q.vehicleId), ...eqIf("status", q.status), ...eqIf("type", q.category) }, { sort: { firstDetectedAt: -1 }, limit: MAX_ROWS + 1 })
          .toArray();
        const vendors = await lookup("vendors", idsOf(rows, "vendorId"), { name: 1 });
        const minutesSince = (at: unknown, start: unknown) => (at ? Math.round(((at as Date).getTime() - (start as Date).getTime()) / 60_000) : null);
        const out = rows.map((r) => ({
          at: (r.firstDetectedAt as Date).toISOString(),
          severity: r.severity as string,
          alert: r.title as string,
          vendor: str(vendors.get(String(r.vendorId))?.name),
          status: r.status as string,
          occurrences: n(r.occurrences),
          ackMin: minutesSince(r.acknowledgedAt, r.firstDetectedAt),
          resolveMin: minutesSince(r.resolvedAt, r.firstDetectedAt),
          resolution: str(r.resolution),
        }));
        const acked = out.filter((r) => r.ackMin !== null);
        return {
          columns: [column("at", "Detected", "datetime"), column("severity", "Severity"), column("alert", "Alert"), column("vendor", "Vendor"), column("status", "Status"), column("occurrences", "Times", "number"), column("ackMin", "To acknowledge (min)", "number"), column("resolveMin", "To resolve (min)", "number"), column("resolution", "Resolution")],
          rows: out,
          totals: { occurrences: sumNum(out, "occurrences"), ackMin: acked.length ? Math.round(acked.reduce((s, r) => s + (r.ackMin ?? 0), 0) / acked.length) : null },
          links: rows.map((r) => `/alerts/?id=${r._id}`),
        };
      }

      case "compliance": {
        const rows = await col("documents").aggregate([
          { $match: { isCurrent: 1, deletedAt: null, ...eqIf("vendorId", q.vendorId), ...eqIf("ownerId", q.vehicleId) } },
          // order by expires_on nulls last
          { $addFields: { _expiresNull: isNullFlag("expiresOn") } },
          { $sort: { _expiresNull: 1, expiresOn: 1, _id: 1 } },
          { $limit: MAX_ROWS + 1 },
        ]);
        const owners = (type: string) => idsOf(rows.filter((r) => r.ownerType === type), "ownerId");
        const [vehicles, drivers, vendors] = await Promise.all([
          lookup("vehicles", owners("vehicle"), { registrationNumber: 1 }),
          lookup("drivers", owners("driver"), { name: 1 }),
          lookup("vendors", owners("vendor"), { name: 1 }),
        ]);
        const out = rows
          .map((r) => {
            const id = String(r.ownerId);
            const owner = (r.ownerType === "vehicle" ? vehicles.get(id)?.registrationNumber : undefined) ?? (r.ownerType === "driver" ? drivers.get(id)?.name : undefined) ?? (r.ownerType === "vendor" ? vendors.get(id)?.name : undefined) ?? null;
            const left = r.expiresOn ? Math.round((Date.parse(r.expiresOn as string) - Date.parse(c.today)) / 86_400_000) : null;
            const status = left === null ? "no_expiry" : left < 0 ? "expired" : left <= 30 ? "expiring_soon" : "valid";
            return { owner: owner as string, ownerType: r.ownerType as string, document: DOCUMENT_TYPE_LABELS[r.docType as string] ?? (r.docType as string), number: str(r.number), issued: str(r.issuedOn), expires: str(r.expiresOn), daysLeft: left, status, _type: r.ownerType as string, _id: id };
          })
          .filter((r) => !q.status || r.status === q.status);
        return {
          columns: [column("owner", "Vehicle / driver / vendor"), column("ownerType", "Type"), column("document", "Document"), column("number", "Number"), column("issued", "Issued", "date"), column("expires", "Expires", "date"), column("daysLeft", "Days left", "number"), column("status", "Status")],
          rows: out.map(({ _type, _id, ...r }) => r),
          totals: null,
          links: out.map((r) => (r._type === "vehicle" ? `/vehicles/view?id=${r._id}&tab=documents` : r._type === "driver" ? `/drivers/view?id=${r._id}` : `/vendors/view?id=${r._id}`)),
        };
      }

      case "maintenance": {
        const found = await col("work_orders").aggregate([
          { $match: { deletedAt: null, ...eqIf("vendorId", q.vendorId), ...eqIf("vehicleId", q.vehicleId), ...eqIf("status", q.status) } },
          { $addFields: { _at: { $ifNull: ["$completedAt", "$createdAt"] } } },
          { $match: { _at: tsRange } },
          { $sort: { _at: -1, _id: -1 } },
          { $limit: MAX_ROWS + 1 },
        ]);
        const [vehicles, suppliers] = await Promise.all([lookup("vehicles", idsOf(found, "vehicleId"), { registrationNumber: 1 }), lookup("suppliers", idsOf(found, "supplierId"), { name: 1 })]);
        const rows = found.filter((w) => vehicles.has(String(w.vehicleId)));
        const out = rows.map((r) => ({
          number: r.number as string,
          date: (r._at as Date).toISOString(),
          vehicle: vehicles.get(String(r.vehicleId))!.registrationNumber as string,
          type: r.kind === "preventive" ? "Service" : "Repair",
          work: r.title as string,
          workshop: (suppliers.get(String(r.supplierId))?.name as string | undefined) ?? "In-house",
          status: (r.status as string).replace("_", " "),
          odometer: n(r.odometerKm),
          parts: m2(r.partsCost),
          labour: m2(r.labourCost),
          tax: m2(r.taxAmount),
          total: m2(r.total),
        }));
        return {
          columns: [column("number", "Work order"), column("date", "Date", "datetime"), column("vehicle", "Vehicle"), column("type", "Type"), column("work", "Work"), column("workshop", "Workshop"), column("status", "Status"), column("odometer", "Odometer", "km"), column("parts", "Parts", "money"), column("labour", "Labour", "money"), column("tax", "GST", "money"), column("total", "Total", "money")],
          rows: out,
          totals: { parts: sumMoney(out, "parts"), labour: sumMoney(out, "labour"), tax: sumMoney(out, "tax"), total: sumMoney(out, "total") },
          links: rows.map((r) => `/vehicles/view?id=${r.vehicleId}&tab=maintenance`),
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

export const reportsService = new ReportsService();
