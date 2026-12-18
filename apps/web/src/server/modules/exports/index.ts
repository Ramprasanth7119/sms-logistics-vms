// Module "exports": Excel files in the client's own sheet layouts (Today Booking, Indent sheet,
// AppSheet Advance book), filled from the system — so Excel becomes an export, not the record.
import "server-only";
import { ADVANCE_TYPE_LABELS, type AdvanceType, uuid, calendarDay } from "@vms/contracts";
import ExcelJS from "exceljs";
import "./lists";
import { z } from "zod";
import { decryptSecret } from "../../core/crypto";
import { env } from "../../core/env";
import { Errors } from "../../core/errors";
import { col } from "../../core/mongo";
import { HEAVY_THROTTLE } from "../../core/rate-limit";
import { route } from "../../core/router";
import { addDays, DEFAULT_TIME_ZONE, zonedMidnight } from "@vms/domain";

/** Money is added up in whole paise (integers), so long sums stay exact. */
const paise = (v: unknown) => Math.round(Number(v ?? 0) * 100);

const day = calendarDay;
const rangeQuery = z.object({ from: day, to: day, vendorId: uuid.optional() });
type Range = z.infer<typeof rangeQuery>;

const MAX_DAYS = 400;
const ist = (d: Date | null | undefined) =>
  d ? new Date(d.getTime() + 5.5 * 3_600_000) : null;
const ymd = (d: Date | null | undefined) =>
  ist(d)?.toISOString().slice(0, 10) ?? "";
/** "01.10.26", the date style of the Today Booking sheet. */
const dotted = (d: Date | null | undefined) => {
  const s = ymd(d);
  return s ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(2, 4)}` : "";
};
const fromNotes = (notes: string | null | undefined, label: string) =>
  notes?.match(new RegExp(`${label}:? ([^.]+)\\.`))?.[1]?.trim() ?? "";
const num = (v: unknown) =>
  v === null || v === undefined || v === "" ? null : Number(v);
const INR = '"₹"#,##0';

function bounds(q: Range) {
  if (q.to < q.from)
    throw Errors.validation([
      { path: "to", message: "The end date is before the start date" },
    ]);
  const start = zonedMidnight(q.from, DEFAULT_TIME_ZONE);
  const end = zonedMidnight(addDays(q.to, 1), DEFAULT_TIME_ZONE);
  if ((end.getTime() - start.getTime()) / 86_400_000 > MAX_DAYS)
    throw Errors.validation([
      { path: "from", message: `Export at most ${MAX_DAYS} days at a time` },
    ]);
  return { start, end };
}

function xlsxResponse(wb: ExcelJS.Workbook, name: string): Promise<Response> {
  return wb.xlsx.writeBuffer().then(
    (buf) =>
      new Response(new Uint8Array(buf as ArrayBuffer), {
        headers: {
          "content-type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "content-disposition": `attachment; filename="${name}"`,
        },
      }),
  );
}

function header(ws: ExcelJS.Worksheet) {
  const row = ws.getRow(1);
  row.font = { bold: true };
  row.alignment = { vertical: "middle", wrapText: true };
  row.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFFFF2CC" },
  };
  ws.views = [{ state: "frozen", ySplit: 1 }];
}

async function tripsInRange(q: Range, extra: Record<string, unknown> = {}) {
  const { start, end } = bounds(q);
  return col("trips")
    .find(
      {
        deletedAt: null,
        status: { $nin: ["draft", "cancelled"] },
        plannedDepartureAt: { $gte: start, $lt: end },
        ...(q.vendorId ? { vendorId: q.vendorId } : {}),
        ...extra,
      },
      { sort: { plannedDepartureAt: 1, code: 1 } },
    )
    .toArray();
}

async function lookups(trips: Record<string, unknown>[]) {
  const ids = trips.map((t) => t._id as string);
  const of = (k: string) =>
    [...new Set(trips.map((t) => t[k]).filter(Boolean))] as string[];
  const [stops, customers, vehicles, drivers, vendors] = await Promise.all([
    col("trip_stops")
      .find(
        { tripId: { $in: ids } },
        { projection: { tripId: 1, seq: 1, name: 1 }, sort: { seq: 1 } },
      )
      .toArray(),
    col("customers")
      .find({ _id: { $in: of("customerId") } }, { projection: { name: 1 } })
      .toArray(),
    col("vehicles")
      .find(
        { _id: { $in: of("vehicleId") } },
        {
          projection: {
            registrationNumber: 1,
            ownership: 1,
            notes: 1,
            vehicleType: 1,
          },
        },
      )
      .toArray(),
    col("drivers")
      .find(
        { _id: { $in: of("driverId") } },
        { projection: { name: 1, phone: 1 } },
      )
      .toArray(),
    col("vendors")
      .find({}, { projection: { name: 1, code: 1 } })
      .toArray(),
  ]);
  const lane = new Map<string, { origin: string; destination: string }>();
  for (const s of stops) {
    const l = lane.get(s.tripId as string) ?? { origin: "", destination: "" };
    if (!l.origin) l.origin = s.name as string;
    l.destination = s.name as string;
    lane.set(s.tripId as string, l);
  }
  return {
    lane,
    customer: new Map(customers.map((c) => [c._id, c.name as string])),
    vehicle: new Map(vehicles.map((v) => [v._id, v])),
    driver: new Map(drivers.map((d) => [d._id, d])),
    vendor: new Map(vendors.map((v) => [v._id, v])),
  };
}

// ── Today Booking ────────────────────────────────────────────────────────────────────────────

const BOOKING_COLUMNS = [
  "Date",
  "Reference No.",
  "Month",
  "Trip No",
  "LR NO",
  "Shipment ID",
  "Consignor",
  "Consignee",
  "Origin",
  "Destination",
  "Vehicle No.",
  "Opening Km",
  "Closing Km",
  "Total Km",
  "Mileage",
  "Own / Market Vehicle",
  "Vehicle Type",
  "Vertical",
  "Product",
  "Temp to Maintain",
  "Actual Weight",
  "Rate Type",
  "Trip Advance",
  "Toll Charges",
  "Diesel Liters",
  "Diesel Charges",
  "Start of duty",
  "End time of duty",
  "Delivery Date",
  "Working duty",
  "Wages paid",
  "RTO charges",
  "Penalty",
  "Other expanse",
  "Detension",
  "Document Charges",
  "Loading Charges",
  "Unloading Charges",
  "Commssion",
  "Freight Amount",
  "Mode of Customer",
  "Driver Name",
  "Mobile No.",
  "Vendor Name",
  "Vendor Freight",
  "Indent Type",
  "Adv Paid to Vendor",
  "Balance Amount",
  "Margin",
  "Margin %",
  "Status",
  "POD Status",
  "Rec Date",
  "Courier Name",
  "Courier Docket No.",
  "Courier Date",
  "Invoice No.",
  "Invoice Amount",
  "Invoice Date",
  "3PL (External Client)",
] as const;
const MONEY_COLUMNS = new Set([
  "Trip Advance",
  "Toll Charges",
  "Diesel Charges",
  "Wages paid",
  "RTO charges",
  "Penalty",
  "Other expanse",
  "Detension",
  "Document Charges",
  "Loading Charges",
  "Unloading Charges",
  "Commssion",
  "Freight Amount",
  "Vendor Freight",
  "Adv Paid to Vendor",
  "Balance Amount",
  "Margin",
]);
/** The sheet's TYPE value; trips made before the field existed are ACTUAL. */
const indentLabel = (v: unknown) => (v === "additional" ? "ADDITIONAL" : "ACTUAL");
const STATUS_LABEL: Record<string, string> = {
  scheduled: "Planned",
  assigned: "Placed",
  dispatched: "Dispatched",
  running: "In transit",
  arrived: "Reached",
  completed: "Delivered",
  aborted: "Aborted",
  on_hold: "On hold",
};

/** Which Today Booking column a trip expense belongs to (category code, then the description). */
function bookingColumn(
  code: string,
  description: string,
  source: string,
): (typeof BOOKING_COLUMNS)[number] | null {
  const d = description.toLowerCase();
  if (source === "advance") return null; // shown as Trip Advance from the advance book
  if (code === "toll") return "Toll Charges";
  if (code === "fuel") return "Diesel Charges";
  if (code === "permit_tax") return "RTO charges";
  if (code === "driver") return "Wages paid";
  if (d.includes("unloading")) return "Unloading Charges";
  if (d.includes("loading")) return "Loading Charges";
  if (d.includes("commission")) return "Commssion";
  if (d.includes("vendor freight") || d.includes("market vehicle hire"))
    return "Vendor Freight";
  if (d.includes("penalty")) return "Penalty";
  if (d.includes("detention") || d.includes("detension")) return "Detension";
  if (d.includes("document")) return "Document Charges";
  return "Other expanse";
}

route<unknown, Range>({
  method: "GET",
  path: "/exports/booking",
  access: { permissions: ["report.export"] },
  denySelf: true,
  throttle: HEAVY_THROTTLE,
  query: rangeQuery,
  handler: async ({ query }) => {
    // Booked loads only: placed / planned loads that have not left are in the Indent sheet.
    const trips = await tripsInRange(query, { status: { $nin: ["draft", "cancelled", "scheduled", "assigned"] } });
    const ids = trips.map((t) => t._id);
    const [l, entries, categories, advances, fuel] = await Promise.all([
      lookups(trips),
      col("finance_entries")
        .find(
          { tripId: { $in: ids }, status: "posted" },
          {
            projection: {
              tripId: 1,
              kind: 1,
              categoryId: 1,
              total: 1,
              description: 1,
              source: 1,
            },
          },
        )
        .toArray(),
      col("finance_categories")
        .find({}, { projection: { code: 1 } })
        .toArray(),
      col("driver_advances")
        .find(
          { tripId: { $in: ids }, status: "paid", deletedAt: null },
          { projection: { tripId: 1, type: 1, amount: 1 } },
        )
        .toArray(),
      col("fuel_transactions")
        .find(
          // rejected fills are not fuel the trip used
          { tripId: { $in: ids }, status: { $ne: "rejected" } },
          { projection: { tripId: 1, litres: 1 } },
        )
        .toArray(),
    ]);
    const code = new Map(categories.map((c) => [c._id, c.code as string]));
    const costs = new Map<string, Record<string, number>>();
    const expenseTotal = new Map<string, number>();
    for (const e of entries) {
      if (e.kind !== "expense") continue;
      const t = e.tripId as string;
      expenseTotal.set(t, (expenseTotal.get(t) ?? 0) + paise(e.total));
      const column = bookingColumn(
        code.get(e.categoryId as string) ?? "",
        String(e.description ?? ""),
        String(e.source ?? ""),
      );
      if (!column) continue;
      const m = costs.get(t) ?? {};
      m[column] = (m[column] ?? 0) + paise(e.total);
      costs.set(t, m);
    }
    const tripAdvance = new Map<string, number>();
    for (const a of advances)
      if (a.type === "trip")
        tripAdvance.set(
          a.tripId as string,
          (tripAdvance.get(a.tripId as string) ?? 0) + paise(a.amount),
        );
    // Added up in paise above (exact); the sheet shows rupees.
    for (const [k, v] of expenseTotal) expenseTotal.set(k, v / 100);
    for (const m of costs.values()) for (const k of Object.keys(m)) m[k] = m[k]! / 100;
    for (const [k, v] of tripAdvance) tripAdvance.set(k, v / 100);
    const litres = new Map<string, number>();
    for (const f of fuel)
      litres.set(
        f.tripId as string,
        (litres.get(f.tripId as string) ?? 0) + Number(f.litres),
      );

    const wb = new ExcelJS.Workbook();
    wb.creator = "SMS Logistics VMS";
    const ws = wb.addWorksheet(
      new Date(`${query.from}T00:00:00`).toLocaleDateString("en-IN", {
        month: "short",
      }),
    );
    ws.columns = BOOKING_COLUMNS.map((h) => ({
      header: h,
      key: h,
      width: Math.max(10, Math.min(24, h.length + 4)),
      ...(MONEY_COLUMNS.has(h) ? { style: { numFmt: INR } } : {}),
    }));
    ws.getColumn("Margin %").numFmt = "0.0%";
    ws.getColumn("Month").numFmt = "mmm-yy";
    const perMonth = new Map<string, number>();
    for (const t of trips) {
      const date = t.plannedDepartureAt as Date;
      const month = ymd(date).slice(0, 7);
      const importNo =
        String(t.notes ?? "").match(
          /\[import:booking:\d{4}-\d{2}-\d{2}:(\d+)\]/,
        )?.[1] ??
        ((t.importSource as { tripNo?: string | null } | undefined)?.tripNo ||
          undefined);
      perMonth.set(month, (perMonth.get(month) ?? 0) + 1);
      const v = t.vehicleId ? l.vehicle.get(t.vehicleId as string) : undefined;
      const d = t.driverId ? l.driver.get(t.driverId as string) : undefined;
      const vendor = l.vendor.get(t.vendorId as string);
      const market = v?.ownership === "market_hire";
      const c = costs.get(t._id) ?? {};
      const freight = num(t.incomeAmount);
      const margin =
        freight === null ? null : freight - (expenseTotal.get(t._id) ?? 0);
      const opening = num(t.startOdometerKm);
      const closing = num(t.endOdometerKm);
      const km =
        opening !== null && closing !== null
          ? closing - opening
          : num(t.actualDistanceKm);
      const lane = l.lane.get(t._id);
      const customer = t.customerId
        ? (l.customer.get(t.customerId as string) ?? "")
        : "";
      ws.addRow({
        Date: dotted(date),
        "Reference No.": "N/A",
        Month: new Date(`${month}-01T00:00:00Z`),
        "Trip No": importNo ? Number(importNo) : perMonth.get(month),
        "LR NO": t.lrNumber ?? "N/A",
        "Shipment ID": fromNotes(t.notes as string, "Shipment") || "N/A",
        Consignor: customer,
        Consignee: fromNotes(t.notes as string, "Consignee") || customer,
        Origin: lane?.origin ?? "",
        Destination: lane?.destination ?? "",
        "Vehicle No.": v?.registrationNumber ?? "",
        "Opening Km": opening,
        "Closing Km": closing,
        "Total Km": km,
        "Diesel Liters": litres.get(t._id) ?? null,
        Mileage:
          km && litres.get(t._id)
            ? Math.round((km / litres.get(t._id)!) * 100) / 100
            : null,
        "Own / Market Vehicle": v ? (market ? "MARKET" : "OWN") : "",
        "Vehicle Type": (
          String(v?.notes ?? "").match(/(\d+\s*ft\s*\w+)/i)?.[1] ?? ""
        ).toUpperCase(),
        Vertical: fromNotes(t.notes as string, "Vertical"),
        Product: t.cargoDescription ?? "",
        "Actual Weight": t.cargoWeightTonnes
          ? `${Number(t.cargoWeightTonnes)}MT`
          : "",
        "Rate Type": String(t.rateType ?? "").toUpperCase(),
        "Trip Advance": tripAdvance.get(t._id) ?? null,
        "Start of duty": ymd(t.startedAt as Date | null),
        "End time of duty": ymd(t.completedAt as Date | null),
        "Delivery Date": ymd((t.arrivedAt ?? t.completedAt) as Date | null),
        ...Object.fromEntries(Object.entries(c).map(([k, val]) => [k, val])),
        "Freight Amount": freight,
        "Mode of Customer": fromNotes(t.notes as string, "Plant / billing"),
        "Driver Name": (d?.name as string) ?? "",
        "Mobile No.": d ? String(d.phone).replace(/^\+91/, "") : "",
        "Vendor Name": market
          ? ((vendor?.name as string) ?? "")
          : "SMS LOGISTICS",
        Margin: margin,
        "Margin %": freight && margin !== null ? margin / freight : null,
        Status: STATUS_LABEL[t.status as string] ?? String(t.status),
        "Indent Type": indentLabel(t.indentType),
        "3PL (External Client)": t.thirdParty === true ? "YES" : "",
      });
    }
    header(ws);
    return xlsxResponse(wb, `Today Booking ${query.from} to ${query.to}.xlsx`);
  },
});

// ── Indent sheet ─────────────────────────────────────────────────────────────────────────────

route<unknown, Range>({
  method: "GET",
  path: "/exports/indent",
  access: { permissions: ["report.export"] },
  denySelf: true,
  throttle: HEAVY_THROTTLE,
  query: rangeQuery,
  handler: async ({ query }) => {
    const mrf = await col("customers").findOne(
      { name: /^MRF$/i, deletedAt: null },
      { projection: { _id: 1 } },
    );
    const trips = await tripsInRange(query, mrf ? { customerId: mrf._id } : {});
    const l = await lookups(trips);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Sheet1");
    ws.columns = [
      "INDENT DATE",
      "TYPE",
      "ORIGIN",
      "DESTINATION",
      "VEHICLE NO",
      "DRIVER NAME",
      "MOBILE NUMBER",
      "STATUS",
      "3PL",
    ].map((h) => ({ header: h, key: h, width: h.length + 6 }));
    ws.getColumn("INDENT DATE").numFmt = "dd-mm-yyyy";
    for (const t of trips) {
      const v = t.vehicleId ? l.vehicle.get(t.vehicleId as string) : undefined;
      const d = t.driverId ? l.driver.get(t.driverId as string) : undefined;
      const lane = l.lane.get(t._id);
      const row = ws.addRow({
        "INDENT DATE": new Date(
          `${ymd(t.plannedDepartureAt as Date)}T00:00:00Z`,
        ),
        TYPE: indentLabel(t.indentType),
        ORIGIN: lane?.origin ?? "",
        DESTINATION: lane?.destination ?? "",
        "VEHICLE NO": v?.registrationNumber ?? "",
        "DRIVER NAME": (d?.name as string) ?? "",
        "MOBILE NUMBER": d ? String(d.phone).replace(/^\+91/, "") : "",
        STATUS: v ? "PLACED" : "PENDING",
        "3PL": t.thirdParty === true ? "YES" : "",
      });
      // Same colours as their sheet: placed green, pending amber.
      row.getCell("STATUS").fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: v ? "FFC6EFCE" : "FFFFEB9C" },
      };
    }
    header(ws);
    return xlsxResponse(wb, `Indent sheet ${query.from} to ${query.to}.xlsx`);
  },
});

// ── Advance book (AppSheet "Advance") ─────────────────────────────────────────────────────────

route<unknown, Range>({
  method: "GET",
  path: "/exports/advances",
  access: { permissions: ["advance.read"] },
  denySelf: true,
  throttle: HEAVY_THROTTLE,
  query: rangeQuery,
  handler: async ({ auth, query }) => {
    bounds(query);
    const rows = await col("driver_advances")
      .find(
        {
          deletedAt: null,
          status: { $in: ["requested", "paid"] },
          requestDate: { $gte: query.from, $lte: query.to },
          ...(query.vendorId ? { vendorId: query.vendorId } : {}),
        },
        { sort: { requestDate: 1, code: 1 } },
      )
      .toArray();
    const of = (k: string) =>
      [...new Set(rows.map((r) => r[k]).filter(Boolean))] as string[];
    const [drivers, vehicles, users] = await Promise.all([
      col("drivers")
        .find(
          { _id: { $in: of("driverId") } },
          { projection: { name: 1, phone: 1, bankAccount: 1 } },
        )
        .toArray(),
      col("vehicles")
        .find(
          { _id: { $in: of("vehicleId") } },
          { projection: { registrationNumber: 1 } },
        )
        .toArray(),
      col("users")
        .find(
          { _id: { $in: of("requestedBy") } },
          { projection: { email: 1, name: 1 } },
        )
        .toArray()
        .catch(() => []),
    ]);
    const driver = new Map(drivers.map((d) => [d._id, d]));
    const reg = new Map(
      vehicles.map((v) => [v._id, v.registrationNumber as string]),
    );
    const user = new Map(
      users.map((u) => [u._id, (u.email ?? u.name) as string]),
    );
    const fullAccount = auth!.permissions.has("advance.pay" as never);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Advance");
    ws.columns = [
      { header: "Date", key: "date", width: 12 },
      { header: "Advance ID", key: "code", width: 17 },
      { header: "User", key: "user", width: 24 },
      { header: "Request Date", key: "request", width: 13 },
      { header: "Vehicle No", key: "vehicle", width: 13 },
      { header: "Driver Name", key: "driver", width: 24 },
      { header: "Mobile Number", key: "mobile", width: 14 },
      { header: "Status", key: "status", width: 10 },
      {
        header: "Advance Amount",
        key: "amount",
        width: 14,
        style: { numFmt: INR },
      },
      { header: "Advance Type", key: "type", width: 14 },
      {
        header: "Total Advance",
        key: "total",
        width: 14,
        style: { numFmt: INR },
      },
      { header: "Narration", key: "narration", width: 32 },
      { header: "UTR / Payment ID", key: "utr", width: 22 },
      { header: "Bank Name", key: "bank", width: 14 },
      { header: "Account Holder Name", key: "holder", width: 22 },
      { header: "Account Number", key: "account", width: 18 },
      { header: "IFSC Code", key: "ifsc", width: 13 },
    ];
    // Total Advance: the driver's paid advances so far in that month, as on their AppSheet.
    const running = new Map<string, number>();
    for (const a of rows) {
      const d = a.driverId ? driver.get(a.driverId as string) : undefined;
      const bank = d?.bankAccount as
        | {
            accountName: string;
            accountNumberEnc: string;
            last4: string;
            ifsc: string;
            bankName: string | null;
          }
        | undefined;
      const key = `${(a.driverId as string) ?? a.payeeName}|${String(a.requestDate).slice(0, 7)}`;
      if (a.status === "paid")
        running.set(key, (running.get(key) ?? 0) + paise(a.amount));
      let account = bank ? `XXXXXX${bank.last4}` : "";
      if (bank && fullAccount) {
        try {
          account = decryptSecret(
            bank.accountNumberEnc,
            env().DATA_ENCRYPTION_KEY,
          );
        } catch {
          // keep the masked form
        }
      }
      ws.addRow({
        date: a.paidOn ?? a.requestDate,
        code: a.code,
        user: a.requestedBy
          ? (user.get(a.requestedBy as string) ?? "")
          : "Import",
        request: a.requestDate,
        vehicle: a.vehicleId ? (reg.get(a.vehicleId as string) ?? "") : "OTHER",
        driver: (d?.name as string) ?? a.payeeName ?? "",
        mobile: d ? String(d.phone).replace(/^\+91/, "") : "",
        status: a.status === "paid" ? "Paid" : "Request",
        amount: Number(a.amount),
        type: ADVANCE_TYPE_LABELS[a.type as AdvanceType] ?? a.type,
        total: (running.get(key) ?? 0) / 100,
        narration: a.narration ?? "",
        utr: a.paymentReference ?? "",
        bank: bank?.bankName ?? "",
        holder: bank?.accountName ?? "",
        account,
        ifsc: bank?.ifsc ?? "",
      });
    }
    // Account numbers are text, so leading zeros survive (the AppSheet showed them as numbers).
    ws.getColumn("account").numFmt = "@";
    header(ws);
    return xlsxResponse(wb, `Advance ${query.from} to ${query.to}.xlsx`);
  },
});
