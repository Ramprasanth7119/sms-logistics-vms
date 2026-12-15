import "server-only";
import { ADVANCE_TYPE_LABELS, ADVANCE_TYPES, type AdvanceType, type DriverMonthRow, type DriverMonthStatement, type DriverMonthSummary } from "@vms/contracts";
import { dayOf, lastDayOfMonth, monthRange } from "@vms/domain";
import ExcelJS from "exceljs";
import type { AuthContext } from "../../core/context";
import { col } from "../../core/mongo";
import { found } from "../../core/query";
import { tenantSettings } from "../../core/tenant-settings";
import { advancesService } from "./advances.service";
import type { AdvanceRow } from "./collections";

/**
 * Driver month-end (the "driver club" / salary-advance statements the client keeps in Excel):
 * per driver, the trips they ran, the advances paid to them by type, and other costs booked to
 * them. Built from the same records as Trips, Advances and Finance, so totals always agree.
 */

/** Totals are added up in paise (integers), never in floating-point rupees. */
const paise = (v: string | number | null | undefined) => Math.round(Number(v ?? 0) * 100);
const money = (p: number) => (p / 100).toFixed(2);
/** The month in the tenant's time zone, 1st 00:00 to the next 1st 00:00 (31 October 23:00 is October). */
const bounds = async (month: string) => {
  const { timezone } = await tenantSettings();
  return { ...monthRange(month, timezone), timezone };
};

async function collect(month: string, filter: { vendorId?: string; driverId?: string }) {
  const { start, end, first, last } = await bounds(month);
  const driverFilter = { deletedAt: null, ...(filter.vendorId ? { vendorId: filter.vendorId } : {}), ...(filter.driverId ? { _id: filter.driverId } : {}) };
  const scope = filter.driverId ? { driverId: filter.driverId } : {};
  const [drivers, trips, advances, expenses, assignments, vendors] = await Promise.all([
    col("drivers").find(driverFilter, { projection: { name: 1, phone: 1, code: 1, vendorId: 1, status: 1, bankAccount: 1 } }).toArray(),
    col("trips")
      .find({ deletedAt: null, driverId: { $ne: null }, ...scope, status: { $nin: ["cancelled", "draft"] }, plannedDepartureAt: { $gte: start, $lt: end } }, { projection: { driverId: 1, incomeAmount: 1 } })
      .toArray(),
    // Money paid counts in the month it was paid.
    col<AdvanceRow>("driver_advances").find({ deletedAt: null, status: "paid", driverId: { $ne: null }, ...scope, paidOn: { $gte: first, $lte: last } }).toArray(),
    col("finance_entries")
      .find({ status: "posted", kind: "expense", driverId: { $ne: null }, ...scope, source: { $ne: "advance" }, entryDate: { $gte: first, $lte: last } }, { projection: { driverId: 1, total: 1, description: 1 } })
      .toArray(),
    col("vehicle_driver_assignments").find({ endsAt: null }, { projection: { vehicleId: 1, driverId: 1 } }).toArray(),
    col("vendors").find({}, { projection: { name: 1 } }).toArray(),
  ]);
  // Imported trip advances are posted as driver expenses with source "advance" in older imports
  // that used "manual": skip expenses that are the advance's own posting.
  const advanceEntryIds = new Set(advances.map((a) => a.financeEntryId).filter(Boolean));
  const vehicleIds = [...new Set(assignments.map((a) => a.vehicleId as string))];
  const vehicles = vehicleIds.length ? await col("vehicles").find({ _id: { $in: vehicleIds } }, { projection: { registrationNumber: 1 } }).toArray() : [];
  return { drivers, trips, advances, expenses: expenses.filter((e) => !advanceEntryIds.has(e._id)), assignments, vehicles, vendors };
}

function buildRows(data: Awaited<ReturnType<typeof collect>>, includeIdle: boolean): DriverMonthRow[] {
  const reg = new Map(data.vehicles.map((v) => [v._id, v.registrationNumber as string]));
  const vehicleOf = new Map(data.assignments.map((a) => [a.driverId as string, reg.get(a.vehicleId as string) ?? null]));
  const vendorName = new Map(data.vendors.map((v) => [v._id, v.name as string]));
  const rows = new Map<string, DriverMonthRow & { _f: number; _a: number; _e: number; _by: Record<string, number> }>();
  for (const d of data.drivers) {
    rows.set(d._id, {
      driver: { id: d._id, name: d.name as string, phone: d.phone as string, code: d.code as string },
      vehicle: vehicleOf.get(d._id) ?? null,
      vendorName: vendorName.get(d.vendorId as string) ?? null,
      trips: 0,
      freight: "0.00",
      advances: {},
      advanceTotal: "0.00",
      advanceCount: 0,
      otherExpenses: "0.00",
      lastAdvanceOn: null,
      bankOnFile: !!d.bankAccount,
      _f: 0,
      _a: 0,
      _e: 0,
      _by: {},
    });
  }
  for (const t of data.trips) {
    const r = rows.get(t.driverId as string);
    if (!r) continue;
    r.trips++;
    r._f += paise(t.incomeAmount as string | null);
  }
  for (const a of data.advances) {
    const r = rows.get(a.driverId!);
    if (!r) continue;
    r._a += paise(a.amount);
    r.advanceCount++;
    r._by[a.type] = (r._by[a.type] ?? 0) + paise(a.amount);
    const on = a.paidOn ?? a.requestDate;
    if (!r.lastAdvanceOn || on > r.lastAdvanceOn) r.lastAdvanceOn = on;
  }
  for (const e of data.expenses) {
    const r = rows.get(e.driverId as string);
    if (r) r._e += paise(e.total as string);
  }
  return [...rows.values()]
    .filter((r) => includeIdle || r.trips || r._a || r._e)
    .map(({ _f, _a, _e, _by, ...r }) => ({
      ...r,
      freight: money(_f),
      advanceTotal: money(_a),
      otherExpenses: money(_e),
      advances: Object.fromEntries(Object.entries(_by).map(([k, v]) => [k, money(v)])) as Partial<Record<AdvanceType, string>>,
    }))
    .sort((a, b) => Number(b.advanceTotal) - Number(a.advanceTotal) || b.trips - a.trips || a.driver.name.localeCompare(b.driver.name));
}

export async function driverMonthSummary(month: string, vendorId?: string): Promise<DriverMonthSummary> {
  const rows = buildRows(await collect(month, { vendorId }), false);
  const sum = (f: (r: DriverMonthRow) => number) => rows.reduce((t, r) => t + f(r), 0);
  const byType: Partial<Record<AdvanceType, string>> = {};
  for (const t of ADVANCE_TYPES) {
    const v = sum((r) => paise(r.advances[t]));
    if (v) byType[t] = money(v);
  }
  return {
    month,
    rows,
    totals: { trips: sum((r) => r.trips), freight: money(sum((r) => paise(r.freight))), advanceTotal: money(sum((r) => paise(r.advanceTotal))), advances: byType, otherExpenses: money(sum((r) => paise(r.otherExpenses))) },
  };
}

export async function driverMonthStatement(actor: AuthContext, driverId: string, month: string): Promise<DriverMonthStatement> {
  found(await col("drivers").findOne({ _id: driverId, deletedAt: null }, { projection: { _id: 1 } }), "Driver");
  const data = await collect(month, { driverId });
  const row = buildRows(data, true)[0]!;
  const { start, end, first, last, timezone } = await bounds(month);
  const [trips, advanceRows, expenseRows, categories, statement] = await Promise.all([
    col("trips")
      .find({ deletedAt: null, driverId, status: { $nin: ["cancelled", "draft"] }, plannedDepartureAt: { $gte: start, $lt: end } }, { sort: { plannedDepartureAt: -1 }, projection: { code: 1, lrNumber: 1, plannedDepartureAt: 1, vehicleId: 1, status: 1, incomeAmount: 1 } })
      .toArray(),
    // Paid in this month, or requested in this month and still waiting for payment.
    col<AdvanceRow>("driver_advances")
      .find({ deletedAt: null, driverId, $or: [{ status: "paid", paidOn: { $gte: first, $lte: last } }, { status: "requested", requestDate: { $gte: first, $lte: last } }] }, { sort: { requestDate: -1, _id: -1 } })
      .toArray(),
    col("finance_entries").find({ status: "posted", kind: "expense", driverId, source: { $ne: "advance" }, entryDate: { $gte: first, $lte: last } }, { sort: { entryDate: -1 } }).toArray(),
    col("finance_categories").find({}, { projection: { name: 1 } }).toArray(),
    advancesService.statement(actor, driverId, month),
  ]);
  const ids = trips.map((t) => t._id);
  const [stops, vehicles] = await Promise.all([
    col("trip_stops").find({ tripId: { $in: ids } }, { projection: { tripId: 1, seq: 1, name: 1 }, sort: { seq: 1 } }).toArray(),
    col("vehicles").find({ _id: { $in: [...new Set(trips.map((t) => t.vehicleId).filter(Boolean))] } }, { projection: { registrationNumber: 1 } }).toArray(),
  ]);
  const lane = new Map<string, { origin: string | null; destination: string | null }>();
  for (const s of stops) {
    const l = lane.get(s.tripId as string) ?? { origin: null, destination: null };
    l.origin ??= s.name as string;
    l.destination = s.name as string;
    lane.set(s.tripId as string, l);
  }
  const reg = new Map(vehicles.map((v) => [v._id, v.registrationNumber as string]));
  const catName = new Map(categories.map((c) => [c._id, c.name as string]));
  const advanceEntryIds = new Set(advanceRows.map((a) => a.financeEntryId).filter(Boolean));
  return {
    month,
    row,
    trips: trips.map((t) => ({
      id: t._id,
      code: t.code as string,
      lrNumber: (t.lrNumber as string | null) ?? null,
      date: dayOf(t.plannedDepartureAt as Date, timezone),
      origin: lane.get(t._id)?.origin ?? null,
      destination: lane.get(t._id)?.destination ?? null,
      vehicle: t.vehicleId ? (reg.get(t.vehicleId as string) ?? null) : null,
      status: t.status as string,
      freight: t.incomeAmount === null || t.incomeAmount === undefined ? null : String(t.incomeAmount),
    })),
    advances: await advancesService.list(actor, { driverId, from: first, to: last, limit: 200 }, { byPaidDate: true }).then((p) => p.items.filter((a) => a.status === "paid" || a.status === "requested")),
    expenses: expenseRows
      .filter((e) => !advanceEntryIds.has(e._id))
      .map((e) => ({ id: e._id, date: e.entryDate as string, category: catName.get(e.categoryId as string) ?? "Other", amount: String(e.total), description: (e.description as string | null) ?? null })),
    history: statement.months,
  };
}

/** Month-end workbook: "Driver totals" (one row per driver, a column per advance type) and "Advances" (every paid advance). */
export async function driverMonthWorkbook(actor: AuthContext, month: string, vendorId?: string): Promise<{ name: string; buffer: Buffer }> {
  const summary = await driverMonthSummary(month, vendorId);
  const last = lastDayOfMonth(month);
  const advances = await advancesService.list(actor, { status: "paid", from: `${month}-01`, to: last, limit: 200, ...(vendorId ? { vendorId } : {}) }, { byPaidDate: true });
  let all = advances.items;
  let cursor = advances.nextCursor;
  while (cursor) {
    const next = await advancesService.list(actor, { status: "paid", from: `${month}-01`, to: last, limit: 200, cursor, ...(vendorId ? { vendorId } : {}) }, { byPaidDate: true });
    all = all.concat(next.items);
    cursor = next.nextCursor;
  }

  const wb = new ExcelJS.Workbook();
  wb.creator = "SMS Logistics VMS";
  const types = ADVANCE_TYPES.filter((t) => summary.totals.advances[t]);
  const inr = '"₹"#,##0';
  const style = (ws: ExcelJS.Worksheet) => {
    ws.getRow(1).font = { bold: true };
    ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8EEF8" } };
    ws.views = [{ state: "frozen", ySplit: 1 }];
  };

  const totals = wb.addWorksheet("Driver totals");
  totals.columns = [
    { header: "Driver", key: "name", width: 26 },
    { header: "Code", key: "code", width: 9 },
    { header: "Mobile", key: "phone", width: 15 },
    { header: "Vehicle", key: "vehicle", width: 13 },
    { header: "Fleet", key: "fleet", width: 16 },
    { header: "Trips", key: "trips", width: 7 },
    { header: "Freight", key: "freight", width: 12, style: { numFmt: inr } },
    ...types.map((t) => ({ header: `${ADVANCE_TYPE_LABELS[t]} advance`, key: t, width: 13, style: { numFmt: inr } })),
    { header: "Total advances", key: "advanceTotal", width: 15, style: { numFmt: inr } },
    { header: "Other costs", key: "otherExpenses", width: 12, style: { numFmt: inr } },
    { header: "Last advance", key: "last", width: 13 },
    { header: "Bank details", key: "bank", width: 12 },
  ];
  for (const r of summary.rows) {
    totals.addRow({
      name: r.driver.name,
      code: r.driver.code,
      phone: r.driver.phone.replace(/^\+91/, ""),
      vehicle: r.vehicle ?? "",
      fleet: r.vendorName ?? "",
      trips: r.trips,
      freight: Number(r.freight),
      ...Object.fromEntries(types.map((t) => [t, Number(r.advances[t] ?? 0)])),
      advanceTotal: Number(r.advanceTotal),
      otherExpenses: Number(r.otherExpenses),
      last: r.lastAdvanceOn ?? "",
      bank: r.bankOnFile ? "On file" : "Missing",
    });
  }
  const t = summary.totals;
  const totalRow = totals.addRow({ name: "Total", trips: t.trips, freight: Number(t.freight), ...Object.fromEntries(types.map((k) => [k, Number(t.advances[k] ?? 0)])), advanceTotal: Number(t.advanceTotal), otherExpenses: Number(t.otherExpenses) });
  totalRow.font = { bold: true };
  style(totals);

  const adv = wb.addWorksheet("Advances");
  adv.columns = [
    { header: "Date", key: "date", width: 12 },
    { header: "Advance no.", key: "code", width: 17 },
    { header: "Driver / payee", key: "payee", width: 26 },
    { header: "Mobile", key: "phone", width: 14 },
    { header: "Vehicle", key: "vehicle", width: 13 },
    { header: "Type", key: "type", width: 13 },
    { header: "Amount", key: "amount", width: 12, style: { numFmt: inr } },
    { header: "UTR / reference", key: "utr", width: 24 },
    { header: "Paid on", key: "paidOn", width: 12 },
    { header: "Note", key: "note", width: 36 },
  ];
  for (const a of all) {
    adv.addRow({
      date: a.requestDate,
      code: a.code,
      payee: a.driver?.name ?? a.payeeName ?? "",
      phone: a.driver?.phone.replace(/^\+91/, "") ?? "",
      vehicle: a.vehicle?.registrationNumber ?? "",
      type: ADVANCE_TYPE_LABELS[a.type],
      amount: Number(a.amount),
      utr: a.paymentReference ?? "",
      paidOn: a.paidOn ?? "",
      note: a.narration ?? "",
    });
  }
  style(adv);

  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  return { name: `Driver month-end ${month}.xlsx`, buffer };
}
