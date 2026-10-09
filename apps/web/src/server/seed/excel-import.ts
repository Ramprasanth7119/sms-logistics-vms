import argon2 from "argon2";
import ExcelJS from "exceljs";
import { uuidv7 } from "@vms/domain";
import type { ImportRowResult, ImportSheet } from "@vms/contracts";
import type { Document } from "mongodb";
import { DEFAULT_CATEGORIES } from "@/server/modules/finance/postings";
import { bestRate } from "@/server/modules/rates/lane-match";
import { doc, type Row, type SeedDb } from "./db";
import type { TableName } from "./tables";

/**
 * The client's spreadsheets → the database. Used by the CLI for the first load and by the
 * in-app upload (Settings → Import data) for the daily feed.
 *
 *   Truck list (MRF truck details)  → vehicles of the MRF fleet (vendor "MRF") and their regular driver.
 *                                     A different driver than the current assignment ends the old one.
 *   Today Booking                   → customers, trips with pickup/drop, freight, charges as finance
 *                                     entries, and the trip advance as a paid driver advance.
 *   Indent sheet                    → MRF loads: PLACED → trip assigned to the vehicle (waiting for
 *                                     loading), PENDING → scheduled trip without a vehicle.
 *
 * Organization model: the tenant is the transport company (SMS Logistics); vendors are its fleets —
 * "MRF" (the dedicated trucks), "SMS Logistics" (other own trucks) and each market-hire transporter.
 * Consignors (MRF, Britannia, …) are customers.
 *
 * Trip status from a sheet with no delivery dates (stated assumption, correctable on the board):
 *   a vehicle's latest booking is in transit when it is at most IN_TRANSIT_DAYS old and the vehicle
 *   has not been placed on a newer indent; every older booking is completed. A newer booking or
 *   placement completes the vehicle's earlier open trip.
 *
 * Re-running is safe: rows already imported are recognised by an import key and left alone (or
 * moved forward, e.g. a PENDING indent that is now PLACED).
 */

export type SheetSource = string | Buffer;
export interface SheetFiles {
  trucks?: SheetSource;
  bookings?: SheetSource;
  indents?: SheetSource;
}

export interface ExcelImportOptions {
  trucksFile?: string;
  bookingFile?: string;
  indentFile?: string;
  tenantName: string;
  tenantSlug: string;
  adminEmail: string;
  adminName: string;
  adminPassword: string;
  /** "Today" for the in-transit rule (default: today in India). Tests pin it to the sheets' dates. */
  referenceDate?: string;
}

export interface ExcelImportReport {
  tenantId: string;
  referenceDate: string;
  vendors: number;
  customers: number;
  vehicles: number;
  drivers: number;
  assignments: number;
  trips: Record<string, number>;
  advances: number;
  financeEntries: number;
  rows: ImportRowResult[];
  skipped: string[];
}

export const IN_TRANSIT_DAYS = 2;
export const MRF_VENDOR = { code: "MRF", name: "MRF", legalName: "MRF fleet (dedicated trucks)" };
const OWN_VENDOR = { code: "SMS", name: "SMS Logistics" };
const OWN_NAMES = new Set(["SMS LOGISTICS", "SMS LOGISTIC", "SMS"]);
/** Licence details are required by the platform but are not in the source sheets. */
const LICENCE_EXPIRY_PLACEHOLDER = "2099-12-31";
const LICENCE_NOTE = "Licence number and expiry were not in the imported sheets — update them before relying on compliance reminders.";
/** Division tags the sheets append to driver names ("Arunkumar Apollo", "Ragupathi New Dry"). */
const NAME_TAG = /\s+(new\s+dry|dry|mrf|apollo|egg|milk)$/i;

// ── helpers ──

type Cell = ExcelJS.CellValue;

function text(v: Cell): string {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    const o = v as { text?: string; result?: unknown; richText?: { text: string }[] };
    if (o.richText) return o.richText.map((r) => r.text).join("").trim();
    if (o.text !== undefined) return String(o.text).trim();
    if (o.result !== undefined) return text(o.result as Cell);
  }
  const s = String(v).trim();
  return /^n\/?a$/i.test(s) ? "" : s;
}

function num(v: Cell): number | null {
  const s = text(v).replace(/[,₹\s]/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** 01.10.26 / 01-10-2026 / Excel date → YYYY-MM-DD. */
function day(v: Cell): string | null {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = text(v);
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/);
  if (!m) return null;
  const y = m[3]!.length === 2 ? `20${m[3]}` : m[3];
  return `${y}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
}

const reg = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const isReg = (s: string) => /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{3,4}$/.test(s);
/** Indian mobile → E.164 (+91XXXXXXXXXX), the format the platform stores. */
function phone(v: Cell): string | null {
  const d = text(v).replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
  return /^[6-9]\d{9}$/.test(d) ? `+91${d}` : null;
}
const title = (s: string) => s.trim().replace(/\s+/g, " ");
/** "Arunkumar Apollo" → name "Arunkumar", tag "Apollo". */
function splitName(raw: string): { name: string; tag: string | null } {
  const t = title(raw);
  const m = t.match(NAME_TAG);
  return m && m.index! > 1 ? { name: t.slice(0, m.index).trim(), tag: title(m[1]!) } : { name: t, tag: null };
}
/** A sheet day at the given hour IST. */
const at = (d: string, hour = 8) => new Date(`${d}T${String(hour).padStart(2, "0")}:00:00+05:30`);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const money = (n: number) => n.toFixed(2);
/** Today in India (the sheets' reference day). */
export const todayIST = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

async function sheetRows(source: SheetSource, mustHave: string, label: string): Promise<Record<string, Cell>[]> {
  const wb = new ExcelJS.Workbook();
  if (typeof source === "string") await wb.xlsx.readFile(source);
  else await wb.xlsx.load(source as unknown as ArrayBuffer);
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const ws of wb.worksheets) {
    let header: string[] | null = null;
    const rows: Record<string, Cell>[] = [];
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const cells = (row.values as Cell[]).slice(1);
      if (!header) {
        if (cells.some((c) => key(text(c)) === key(mustHave))) header = cells.map((c) => key(text(c)));
        return;
      }
      if (!cells.some((c) => text(c))) return;
      const out: Record<string, Cell> = { __row: rowNumber };
      header.forEach((h, i) => h && !(h in out) && (out[h] = cells[i] ?? null));
      rows.push(out);
    });
    if (header) return rows;
  }
  throw new Error(`${label}: no sheet has a header row with "${mustHave}". Is this the right file?`);
}

/** Insert a document built like a SQL row, plus fields the MongoDB port adds (flags for exclusion rules). */
async function put(db: SeedDb, table: TableName, values: Row, extra: Document = {}): Promise<Document> {
  const d = { ...doc(table, values, db.now), ...extra };
  await db.collection(table).insertOne(d as never, db.session ? { session: db.session } : {});
  return d;
}

// ── first load (CLI) ──

/** Creates the organization and its first admin when missing, then imports the given files. */
export async function importExcel(db: SeedDb, o: ExcelImportOptions): Promise<ExcelImportReport> {
  const passwordHash = await argon2.hash(o.adminPassword, { type: argon2.argon2id });
  const tenantId = await db.transaction(async (tx) => {
    let tenant = await tx.findOne<{ _id: string }>("tenants", { slug: o.tenantSlug });
    if (!tenant) {
      const id = uuidv7();
      await put(tx, "tenants", { id, name: o.tenantName, slug: o.tenantSlug, countryCode: "IN", currency: "INR", timezone: "Asia/Kolkata" });
      tenant = { _id: id };
    }
    const roles = await tx.find<{ _id: string; key: string }>("roles", { tenantId: null });
    const adminRole = roles.find((r) => r.key === "tenant_admin");
    if (!adminRole) throw new Error("System roles missing — run the permission catalog sync first");
    let admin = await tx.findOne<{ _id: string }>("users", { email: o.adminEmail.toLowerCase() });
    if (!admin) {
      const id = uuidv7();
      await put(tx, "users", { id, name: o.adminName, email: o.adminEmail.toLowerCase(), passwordHash, passwordChangedAt: new Date() });
      admin = { _id: id };
    }
    if (!(await tx.findOne("memberships", { tenantId: tenant._id, userId: admin._id }))) {
      await put(tx, "memberships", { id: uuidv7(), tenantId: tenant._id, userId: admin._id, roleId: adminRole._id, scopeType: "tenant", status: "active" }, { vendorIds: [] });
    }
    return tenant._id;
  });
  return importSheets(db, tenantId, { trucks: o.trucksFile, bookings: o.bookingFile, indents: o.indentFile }, { referenceDate: o.referenceDate });
}

// ── the import ──

export interface ImportSheetsOptions {
  /** "Today" for the in-transit rule. Defaults to today in India. */
  referenceDate?: string;
  actorId?: string | null;
  /** Build the report only; nothing is written (preview). */
  dryRun?: boolean;
}

/**
 * Writes collected while the import works in memory, then sent as a few bulk operations in one
 * short transaction (a cloud database answers each round trip in ~65 ms, so row-by-row writes
 * would not fit a transaction). "early" updates (closing trips, ending assignments) run before the
 * inserts so the one-underway-trip / one-open-assignment unique indexes never see two at once.
 */
class Writes {
  private inserts = new Map<string, Document[]>();
  private updates = { early: new Map<string, Map<string, Document>>(), late: new Map<string, Map<string, Document>>() };

  insert(table: string, d: Document): void {
    const rows = this.inserts.get(table) ?? [];
    rows.push(d);
    this.inserts.set(table, rows);
  }

  /** Update a stored row, or amend a row inserted in this same import. */
  update(table: string, id: string, set: Document, phase: "early" | "late" = "late"): void {
    const pending = this.inserts.get(table)?.find((d) => d._id === id);
    if (pending) {
      Object.assign(pending, set);
      return;
    }
    const byId = this.updates[phase].get(table) ?? new Map<string, Document>();
    byId.set(id, { ...(byId.get(id) ?? {}), ...set });
    this.updates[phase].set(table, byId);
  }

  count(): number {
    let n = 0;
    for (const rows of this.inserts.values()) n += rows.length;
    for (const phase of [this.updates.early, this.updates.late]) for (const m of phase.values()) n += m.size;
    return n;
  }

  async flush(db: SeedDb): Promise<void> {
    const opts = db.session ? { session: db.session } : {};
    const now = new Date();
    const runUpdates = async (phase: Map<string, Map<string, Document>>) => {
      for (const [table, byId] of phase) {
        const ops = [...byId].map(([id, set]) => ({ updateOne: { filter: { _id: id }, update: { $set: { ...set, updatedAt: now }, $inc: { version: 1 } } } }));
        if (ops.length) await db.collection(table).bulkWrite(ops as never, { ...opts, ordered: true });
      }
    };
    for (const table of this.inserts.keys()) if (!INSERT_ORDER.includes(table)) throw new Error(`Writes: no insert order for ${table}`);
    await runUpdates(this.updates.early);
    for (const table of INSERT_ORDER) {
      const rows = this.inserts.get(table);
      if (rows?.length) await db.collection(table).insertMany(rows as never[], { ...opts, ordered: true });
    }
    await runUpdates(this.updates.late);
  }
}
const INSERT_ORDER = ["finance_categories", "vendors", "customers", "drivers", "vehicles", "vehicle_driver_assignments", "trips", "trip_stops", "finance_entries", "driver_advances"];

type TripState = {
  _id: string;
  status: string;
  vehicleId: string | null;
  driverId: string | null;
  plannedDepartureAt: Date;
  notes: string | null;
  incomeAmount: string | number | null;
  vendorId: string;
  customerId: string | null;
  lrNumber: string | null;
  underway: boolean;
};
const OPEN_STATUSES = ["assigned", "dispatched", "running", "arrived"];

export async function importSheets(db: SeedDb, tenantId: string, files: SheetFiles, opts: ImportSheetsOptions = {}): Promise<ExcelImportReport> {
  const trucks = files.trucks ? await sheetRows(files.trucks, "Vehicle Number", "Truck list") : [];
  const bookings = files.bookings ? await sheetRows(files.bookings, "Vehicle No.", "Today Booking") : [];
  const indents = files.indents ? await sheetRows(files.indents, "Indent Date", "Indent sheet") : [];
  const referenceDate = opts.referenceDate ?? todayIST();
  const actor = opts.actorId ?? null;
  const now = db.now;
  const w = new Writes();
  const build = (table: TableName, values: Row, extra: Document = {}): Document => {
    const d = { ...doc(table, values, now), ...extra };
    w.insert(table, d);
    return d;
  };

  const report: ExcelImportReport = {
    tenantId,
    referenceDate,
    vendors: 0,
    customers: 0,
    vehicles: 0,
    drivers: 0,
    assignments: 0,
    trips: {},
    advances: 0,
    financeEntries: 0,
    rows: [],
    skipped: [],
  };
  const note = (sheet: ImportSheet, row: Cell, outcome: ImportRowResult["outcome"], message: string) => {
    report.rows.push({ sheet, row: Number(row) || 0, outcome, message });
    if (outcome === "skipped") report.skipped.push(`${sheet} row ${row}: ${message}`);
  };

  // ── Load: everything the import compares against, in a few bulk reads ──
  const sheetDays = [...bookings.map((b) => day(b.date)), ...indents.map((r) => day(r.indentdate))].filter((d): d is string => !!d).sort();
  const firstDay = sheetDays[0] ?? referenceDate;
  const sinceWindow = new Date(at(firstDay, 0).getTime() - 86_400_000);
  const [catRows, vendorRows, customerRows, driverRows, vehicleRows, assignmentRows, tripRows, counterRows] = await Promise.all([
    db.find<{ _id: string; code: string }>("finance_categories", { tenantId }),
    db.find<{ _id: string; name: string; code: string }>("vendors", { tenantId }),
    db.find<{ _id: string; name: string }>("customers", { tenantId }),
    db.find<{ _id: string; vendorId: string; name: string; phone: string }>("drivers", { tenantId, deletedAt: null }, { projection: { vendorId: 1, name: 1, phone: 1 } }),
    db.find<{ _id: string; registrationNumber: string; vendorId: string; operationalStatus: string }>("vehicles", { tenantId, deletedAt: null }, { projection: { registrationNumber: 1, vendorId: 1, operationalStatus: 1 } }),
    db.find<{ _id: string; vehicleId: string; driverId: string }>("vehicle_driver_assignments", { tenantId, endsAt: null }),
    db.find<TripState>(
      "trips",
      { tenantId, deletedAt: null, $or: [{ status: { $in: OPEN_STATUSES } }, { plannedDepartureAt: { $gte: sinceWindow } }] },
      { projection: { status: 1, vehicleId: 1, driverId: 1, plannedDepartureAt: 1, notes: 1, incomeAmount: 1, vendorId: 1, customerId: 1, lrNumber: 1, underway: 1 } },
    ),
    db.find<{ key: string; value: number }>("tenant_counters", { tenantId }),
  ]);
  const sheetLrs = bookings.map((b) => text(b.lrno)).filter(Boolean);
  const [lrRows, incomeRows, advanceKeyRows, rateRows] = await Promise.all([
    sheetLrs.length ? db.find<{ lrNumber: string }>("trips", { tenantId, lrNumber: { $in: sheetLrs } }, { projection: { lrNumber: 1 } }) : Promise.resolve([]),
    tripRows.length
      ? db.find<{ sourceId: string }>("finance_entries", { tenantId, source: "trip", reversesId: null, sourceId: { $in: tripRows.map((t) => t._id) } }, { projection: { sourceId: 1 } })
      : Promise.resolve([]),
    db.find<{ importKey: string }>("driver_advances", { tenantId, importKey: { $type: "string" }, requestDate: { $gte: firstDay } }, { projection: { importKey: 1 } }),
    db.find<{ origin: string; destination: string; customerId: string | null; effectiveFrom: string; freight: string }>("lane_rates", { tenantId, deletedAt: null }),
  ]);

  const counters = new Map(counterRows.map((c) => [c.key, Number(c.value)]));
  const touchedCounters = new Set<string>();
  const nextCounter = (key: string) => {
    const n = (counters.get(key) ?? 0) + 1;
    counters.set(key, n);
    touchedCounters.add(key);
    return n;
  };
  const nextTripCode = (date: string) => `TRP-${date.slice(0, 4)}-${String(nextCounter(`trip:${date.slice(0, 4)}`)).padStart(6, "0")}`;
  const nextAdvanceCode = (date: string) => `ADV-${date.slice(0, 4)}-${String(nextCounter(`advance:${date.slice(0, 4)}`)).padStart(6, "0")}`;

  // Finance categories (same defaults the finance module creates on first use)
  const cats = new Map(catRows.map((c) => [c.code, c._id]));
  for (const [i, c] of DEFAULT_CATEGORIES.entries()) {
    if (cats.has(c.code)) continue;
    const id = uuidv7();
    build("finance_categories", { id, tenantId, kind: c.kind, code: c.code, name: c.name, gstRate: c.gstRate ?? null, allocate: c.allocate ?? false, system: true, sortOrder: (i + 1) * 10 });
    cats.set(c.code, id);
  }

  // Vendors (fleets): MRF, the other own trucks, one per market-hire transporter
  const vendorByKey = new Map<string, string>();
  for (const v of vendorRows) {
    vendorByKey.set(v.name.toUpperCase(), v._id);
    vendorByKey.set(`#${v.code}`, v._id);
  }
  let marketSeq = vendorRows.filter((v) => v.code.startsWith("MKT")).length;
  const ensureVendor = (code: string, name: string, legalName: string | null = null): string => {
    const found = vendorByKey.get(`#${code}`) ?? vendorByKey.get(name.toUpperCase());
    if (found) return found;
    const id = uuidv7();
    build("vendors", { id, tenantId, code, name, legalName, address: { country: "IN" } });
    vendorByKey.set(`#${code}`, id);
    vendorByKey.set(name.toUpperCase(), id);
    report.vendors++;
    return id;
  };
  const mrfVendor = ensureVendor(MRF_VENDOR.code, MRF_VENDOR.name, MRF_VENDOR.legalName);
  const ownVendor = () => ensureVendor(OWN_VENDOR.code, OWN_VENDOR.name);
  const marketVendor = (name: string) => vendorByKey.get(title(name).toUpperCase()) ?? ensureVendor(`MKT${String(++marketSeq).padStart(3, "0")}`, title(name));

  // Customers (consignors)
  const customerByName = new Map(customerRows.map((c) => [c.name.toUpperCase(), c._id]));
  let customerSeq = customerByName.size;
  const customerId = (name: string): string | null => {
    const key = title(name).toUpperCase();
    if (!key) return null;
    const found = customerByName.get(key);
    if (found) return found;
    const id = uuidv7();
    build("customers", { id, tenantId, code: `CUST${String(++customerSeq).padStart(3, "0")}`, name: title(name), billingAddress: { country: "IN" } });
    customerByName.set(key, id);
    report.customers++;
    return id;
  };

  // Drivers (deduplicated by mobile)
  type DriverRef = { _id: string; vendorId: string; name: string };
  const driverByPhone = new Map<string, DriverRef>(driverRows.map((d) => [d.phone, d]));
  let driverSeq = driverRows.length;
  const driverOf = (rawName: string, mobile: Cell, vendor: string): DriverRef | null => {
    const ph = phone(mobile);
    const { name, tag } = splitName(rawName);
    if (!ph || !name) return null;
    const found = driverByPhone.get(ph);
    if (found) return found;
    const id = uuidv7();
    const code = `DRV${String(++driverSeq).padStart(3, "0")}`;
    build("drivers", {
      id,
      tenantId,
      vendorId: vendor,
      code,
      name,
      phone: ph,
      licenseNumber: `PENDING-${code}`,
      licenseExpiry: LICENCE_EXPIRY_PLACEHOLDER,
      notes: [LICENCE_NOTE, tag && `Division tag in the sheets: ${tag}.`].filter(Boolean).join(" "),
    });
    const d = { _id: id, vendorId: vendor, name };
    driverByPhone.set(ph, d);
    report.drivers++;
    return d;
  };

  // Vehicles (deduplicated by registration)
  type VehicleRef = { _id: string; registrationNumber: string; vendorId: string; operationalStatus: string };
  const vehicleByReg = new Map<string, VehicleRef>(vehicleRows.map((v) => [v.registrationNumber, v]));
  const vehicleOf = (raw: string, vendor: () => string, market: boolean, source: string): VehicleRef | null => {
    const r = reg(raw);
    if (!isReg(r)) return null;
    const found = vehicleByReg.get(r);
    if (found) return found;
    const id = uuidv7();
    const vendorId = vendor();
    build("vehicles", {
      id,
      tenantId,
      vendorId,
      registrationNumber: r,
      vehicleType: "container",
      capacityTonnes: 15,
      ownership: market ? "market_hire" : "owned",
      notes: `32 ft MXL closed container. Imported from ${source}.`,
    });
    const v = { _id: id, registrationNumber: r, vendorId, operationalStatus: "available" };
    vehicleByReg.set(r, v);
    report.vehicles++;
    return v;
  };

  // Trips known to the database (open ones, and recent ones the sheets may refer to)
  const trips: TripState[] = tripRows.map((t) => ({ ...t, underway: !!t.underway }));
  const tripByKey = new Map<string, TripState>();
  for (const t of trips) for (const m of (t.notes ?? "").matchAll(/\[import:([^\]]+)\]/g)) tripByKey.set(m[1]!, t);
  const lrUsed = new Set(lrRows.map((t) => t.lrNumber));
  const incomePosted = new Set(incomeRows.map((r) => r.sourceId));
  const advanceKeys = new Set(advanceKeyRows.map((r) => r.importKey));
  const touchedVehicles = new Set<string>();
  const tripStatus = new Map<string, string>();
  const setTrip = (t: TripState, set: Document, phase: "early" | "late" = "late") => {
    Object.assign(t, set);
    w.update("trips", t._id, set, phase);
  };

  /** Freight income for a trip that is now complete (once per trip, like the trips service). */
  const postFreight = (t: TripState, on: string) => {
    const amount = Number(t.incomeAmount ?? 0);
    if (!(amount > 0) || incomePosted.has(t._id)) return;
    incomePosted.add(t._id);
    build("finance_entries", {
      id: uuidv7(),
      tenantId,
      vendorId: t.vendorId,
      vehicleId: t.vehicleId,
      tripId: t._id,
      driverId: t.driverId,
      customerId: t.customerId,
      categoryId: cats.get("freight")!,
      kind: "income",
      entryDate: on,
      amount,
      taxAmount: 0,
      total: amount,
      reference: t.lrNumber,
      description: "Freight (imported booking)",
      status: "posted",
      source: "trip",
      sourceId: t._id,
      postedAt: at(on, 20),
      approvedAt: at(on, 20),
    });
    report.financeEntries++;
  };

  /** A vehicle or driver has moved on: complete their trips under way that started before `onDay`. */
  const closeEarlierTrips = (field: "vehicleId" | "driverId", id: string, onDay: string, except?: string) => {
    for (const t of trips) {
      if (t[field] !== id || t._id === except || !["dispatched", "running", "arrived"].includes(t.status) || !(t.plannedDepartureAt < at(onDay, 0))) continue;
      setTrip(t, { status: "completed", completedAt: at(onDay, 6), underway: false, closeReason: "Completed by import: the vehicle has a newer load" }, "early");
      tripStatus.set(t._id, "completed");
      postFreight(t, onDay);
      if (t.vehicleId) touchedVehicles.add(t.vehicleId);
    }
  };

  const addStops = (tripId: string, vendorId: string, origin: string, destination: string, plannedAt: Date) => {
    build("trip_stops", { id: uuidv7(), tenantId, vendorId, tripId, seq: 1, kind: "pickup", name: title(origin) || "—", plannedAt });
    build("trip_stops", { id: uuidv7(), tenantId, vendorId, tripId, seq: 2, kind: "drop", name: title(destination) || "—", plannedAt });
  };

  // ── 1) Truck list: the MRF fleet and each truck's regular driver ──
  type Open = { _id: string; vehicleId: string; driverId: string };
  const openByVehicle = new Map<string, Open>(assignmentRows.map((a) => [a.vehicleId, a]));
  const openByDriver = new Map<string, Open>(assignmentRows.map((a) => [a.driverId, a]));
  for (const t of trucks) {
    const raw = text(t.vehiclenumber);
    const before = report.vehicles;
    const v = vehicleOf(raw, () => mrfVendor, false, "MRF truck details.xlsx");
    if (!v) {
      note("trucks", t.__row, "skipped", `"${raw}" is not a registration number`);
      continue;
    }
    const d = driverOf(text(t.drivername), t.mobilenumber, v.vendorId);
    if (!d) {
      note("trucks", t.__row, "skipped", `${v.registrationNumber}: driver name or a valid 10-digit mobile is missing`);
      continue;
    }
    const current = openByVehicle.get(v._id);
    if (current?.driverId === d._id) {
      note("trucks", t.__row, "unchanged", `${v.registrationNumber} · ${d.name}`);
      continue;
    }
    // End the vehicle's current assignment and the driver's assignment on another vehicle.
    for (const a of [current, openByDriver.get(d._id)]) {
      if (!a) continue;
      w.update("vehicle_driver_assignments", a._id, { endsAt: now, endedBy: actor }, "early");
      openByVehicle.delete(a.vehicleId);
      openByDriver.delete(a.driverId);
      touchedVehicles.add(a.vehicleId);
    }
    const assignment = { _id: uuidv7(), vehicleId: v._id, driverId: d._id };
    build("vehicle_driver_assignments", { id: assignment._id, tenantId, vendorId: v.vendorId, vehicleId: v._id, driverId: d._id, startsAt: now, assignedBy: actor, reason: "Truck list import" });
    openByVehicle.set(v._id, assignment);
    openByDriver.set(d._id, assignment);
    report.assignments++;
    touchedVehicles.add(v._id);
    note("trucks", t.__row, current ? "updated" : report.vehicles > before ? "created" : "updated", current ? `${v.registrationNumber}: driver changed to ${d.name}` : `${v.registrationNumber} · ${d.name}`);
  }

  /**
   * A truck without a regular driver (market and own trucks are not in the truck list) takes the
   * driver its booking or placed indent names, when that driver is not another truck's regular
   * driver. Runs for rows imported before too, so re-importing a sheet fills the gap.
   */
  const defaultIfMissing = (sheet: ImportSheet, row: Cell, v: { _id: string; vendorId: string; registrationNumber: string }, d: { _id: string; vendorId?: string; name: string } | null, reason: string) => {
    if (!d || openByVehicle.has(v._id) || openByDriver.has(d._id) || (d.vendorId && d.vendorId !== v.vendorId)) return;
    const assignment = { _id: uuidv7(), vehicleId: v._id, driverId: d._id };
    build("vehicle_driver_assignments", { id: assignment._id, tenantId, vendorId: v.vendorId, vehicleId: v._id, driverId: d._id, startsAt: now, assignedBy: actor, reason });
    openByVehicle.set(v._id, assignment);
    openByDriver.set(d._id, assignment);
    report.assignments++;
    touchedVehicles.add(v._id);
    note(sheet, row, "updated", `${v.registrationNumber}: regular driver set to ${d.name}`);
  };

  // Placed indents per vehicle (for the in-transit rule on bookings)
  const placedOn = new Map<string, string>();
  for (const r of indents) {
    const date = day(r.indentdate);
    const rg = reg(text(r.vehicleno));
    if (date && isReg(rg) && text(r.status).toUpperCase() === "PLACED" && date > (placedOn.get(rg) ?? "")) placedOn.set(rg, date);
  }

  // ── 2) Bookings → trips ──
  const parsed = bookings
    .map((b) => ({ b, date: day(b.date), reg: reg(text(b.vehicleno)), tripNo: Number(num(b.tripno) ?? 0) }))
    .filter((x) => {
      if (!x.date || !isReg(x.reg)) note("bookings", x.b.__row, "skipped", "needs a date and a vehicle number");
      return !!x.date && isReg(x.reg);
    })
    .sort((a, b) => (a.date! < b.date! ? -1 : a.date! > b.date! ? 1 : a.tripNo - b.tripNo));
  const latestByVehicle = new Map<string, (typeof parsed)[number]>();
  for (const x of parsed) latestByVehicle.set(x.reg, x);
  // Loads already booked: from this upload, and from bookings imported earlier (an Indent sheet
  // uploaded on its own must not repeat a load the Today Booking already brought in).
  const bookedKeys = new Set<string>();
  {
    const booked = tripRows.filter((t) => t.vehicleId && /\[import:booking:/.test(t.notes ?? ""));
    const lastStops = booked.length
      ? await db.find<{ tripId: string; seq: number; name: string }>("trip_stops", { tenantId, tripId: { $in: booked.map((t) => t._id) } }, { projection: { tripId: 1, seq: 1, name: 1 } })
      : [];
    const destOf = new Map<string, { seq: number; name: string }>();
    for (const s of lastStops) if (!destOf.has(s.tripId) || destOf.get(s.tripId)!.seq < s.seq) destOf.set(s.tripId, s);
    for (const t of booked) {
      const date = (t.notes ?? "").match(/\[import:booking:(\d{4}-\d{2}-\d{2}):/)?.[1];
      const dest = destOf.get(t._id)?.name;
      if (date && dest) bookedKeys.add(`${t.vehicleId}|${date}|${title(dest).toUpperCase()}`);
    }
  }

  for (const x of parsed) {
    const { b } = x;
    const date = x.date!;
    const importKey = `booking:${date}:${text(b.tripno) || b.__row}`;
    const market = text(b.ownmarketvehicle).toUpperCase() === "MARKET";
    const vendorName = text(b.vendorname);
    const v = vehicleOf(text(b.vehicleno), () => (market && vendorName && !OWN_NAMES.has(vendorName.toUpperCase()) ? marketVendor(vendorName) : ownVendor()), market, "Today Booking.xlsx")!;
    const destination = title(text(b.destination)).toUpperCase();
    bookedKeys.add(`${v._id}|${date}|${destination}`);
    if (tripByKey.has(importKey)) {
      note("bookings", b.__row, "unchanged", `trip ${text(b.tripno)} · ${v.registrationNumber} already imported`);
      continue;
    }
    const d = driverOf(text(b.drivername), b.mobileno, v.vendorId);
    defaultIfMissing("bookings", b.__row, v, d, "Booking import (driver on the booking)");
    const customer = customerId(text(b.consignor));
    const dayStart = at(date, 0);
    const dayEnd = at(date, 24);

    // In transit: the vehicle's latest booking, recent, not superseded by a newer placement or trip
    const newerTrip = trips.some((t) => t.vehicleId === v._id && t.plannedDepartureAt >= dayEnd && !["cancelled", "scheduled", "assigned"].includes(t.status));
    let running = latestByVehicle.get(x.reg) === x && daysBetween(date, referenceDate) <= IN_TRANSIT_DAYS && !((placedOn.get(x.reg) ?? "") > date) && !newerTrip;
    if (running && d && trips.some((t) => t.driverId === d._id && t.underway && t.plannedDepartureAt >= dayStart)) running = false;
    if (running) {
      closeEarlierTrips("vehicleId", v._id, date);
      if (d) closeEarlierTrips("driverId", d._id, date);
    }

    // Freight: the booking's figure; when blank, the agreed lane rate. A booking that differs from
    // the rate card is imported as written and flagged in the preview.
    let freight = num(b.freightamount);
    const rate = bestRate(rateRows, { origin: text(b.origin), destination: text(b.destination), customerId: customer, on: date });
    let freightNote = "";
    if (rate && (freight === null || freight === 0)) {
      freight = Number(rate.freight);
      freightNote = ` · freight from rate card ₹${freight.toLocaleString("en-IN")}`;
    } else if (rate && freight !== null && Math.abs(freight - Number(rate.freight)) >= 1) {
      freightNote = ` · freight ₹${Math.round(freight).toLocaleString("en-IN")} differs from rate card ₹${Number(rate.freight).toLocaleString("en-IN")}`;
    }
    let lr = text(b.lrno) || null;
    if (lr && lrUsed.has(lr)) lr = null;
    if (lr) lrUsed.add(lr);
    const departure = at(date);
    const weight = text(b.actualweight).match(/\d+(\.\d+)?/);
    const details = [
      text(b.shipmentid) && `Shipment ${text(b.shipmentid)}.`,
      text(b.modeofcustomer) && `Plant / billing: ${text(b.modeofcustomer)}.`,
      text(b.consignee) && text(b.consignee) !== text(b.consignor) && `Consignee: ${text(b.consignee)}.`,
      text(b.vertical) && `Vertical: ${text(b.vertical)}.`,
    ].filter(Boolean);
    const status = running ? "running" : "completed";

    // A placed indent for this vehicle that day becomes this trip instead of a second one.
    const indentTrip = trips.find(
      (t) => t.vehicleId === v._id && ["assigned", "scheduled", "dispatched"].includes(t.status) && (t.notes ?? "").startsWith("[import:indent:") && t.plannedDepartureAt >= dayStart && t.plannedDepartureAt < dayEnd,
    );
    let trip: TripState;
    if (indentTrip) {
      trip = indentTrip;
      setTrip(trip, {
        lrNumber: lr,
        customerId: customer,
        status,
        vehicleId: v._id,
        driverId: d?._id ?? null,
        dispatchedAt: departure,
        startedAt: departure,
        completedAt: running ? null : at(date, 20),
        cargoWeightTonnes: weight ? Number(weight[0]).toFixed(2) : null,
        rateType: "fixed",
        rateAmount: freight === null ? null : money(freight),
        incomeAmount: freight === null ? null : money(freight),
        underway: running,
        notes: `[import:${importKey}] ${trip.notes ?? ""} Booking: ${details.join(" ")}`.trim(),
      });
      note("bookings", b.__row, "updated", `trip ${text(b.tripno)} · ${v.registrationNumber}: placed indent ${running ? "now in transit" : "completed"}${freightNote}`);
    } else {
      const id = uuidv7();
      const notes = [`[import:${importKey}] Imported from Today Booking.xlsx.`, ...details].join(" ");
      build(
        "trips",
        {
          id,
          tenantId,
          vendorId: v.vendorId,
          code: nextTripCode(date),
          lrNumber: lr,
          customerId: customer,
          status,
          vehicleId: v._id,
          driverId: d?._id ?? null,
          plannedDepartureAt: departure,
          dispatchedAt: departure,
          startedAt: departure,
          completedAt: running ? null : at(date, 20),
          cargoDescription: text(b.product) || "TYRES",
          cargoWeightTonnes: weight ? Number(weight[0]) : null,
          rateType: "fixed",
          rateAmount: freight,
          incomeAmount: freight,
          notes,
        },
        { underway: running },
      );
      addStops(id, v.vendorId, text(b.origin), text(b.destination), departure);
      trip = { _id: id, status, vehicleId: v._id, driverId: d?._id ?? null, plannedDepartureAt: departure, notes, incomeAmount: freight, vendorId: v.vendorId, customerId: customer, lrNumber: lr, underway: running };
      trips.push(trip);
      tripByKey.set(importKey, trip);
      note("bookings", b.__row, "created", `trip ${text(b.tripno)} · ${v.registrationNumber} · ${title(text(b.origin))} → ${title(text(b.destination))} · ${running ? "in transit" : "completed"}${freightNote}`);
    }
    tripStatus.set(trip._id, status);
    touchedVehicles.add(v._id);
    if (!running) postFreight(trip, date);

    // Money recorded on the booking → posted expense entries linked to the trip
    const expense = (code: string, amount: number | null, description: string): string | null => {
      if (!amount || amount <= 0) return null;
      const id = uuidv7();
      build("finance_entries", {
        id,
        tenantId,
        vendorId: v.vendorId,
        vehicleId: v._id,
        tripId: trip._id,
        driverId: d?._id ?? null,
        categoryId: cats.get(code)!,
        kind: "expense",
        entryDate: date,
        amount,
        taxAmount: 0,
        total: amount,
        reference: lr,
        description,
        status: "posted",
        source: "manual",
        postedAt: at(date, 20),
        approvedAt: at(date, 20),
      });
      report.financeEntries++;
      return id;
    };
    expense("misc", num(b.loadingcharges), "Loading charges");
    expense("misc", num(b.unloadingcharges), "Unloading charges");
    expense("misc", num(b.commssion), "Commission");
    expense("misc", num(b.vendorfreight), "Market vehicle hire (vendor freight)");
    expense("toll", num(b.tollcharges), "Toll charges");
    expense("fuel", num(b.dieselcharges), "Diesel");

    // Trip advance → a paid driver advance with its driver expense
    const advance = num(b.tripadvance);
    const advanceKey = `${importKey}:trip-advance`;
    if (advance && advance > 0 && !advanceKeys.has(advanceKey)) {
      advanceKeys.add(advanceKey);
      const advanceId = uuidv7();
      const financeEntryId = expense("driver", advance, `Trip advance${d ? ` to ${d.name}` : ""}`);
      if (financeEntryId) w.update("finance_entries", financeEntryId, { source: "advance", sourceId: advanceId });
      w.insert("driver_advances", {
        _id: advanceId,
        tenantId,
        vendorId: v.vendorId,
        code: nextAdvanceCode(date),
        status: "paid",
        type: "trip",
        amount: money(advance),
        requestDate: date,
        driverId: d?._id ?? null,
        payeeName: d ? null : title(text(b.drivername)) || "Driver (not in the sheet)",
        vehicleId: v._id,
        tripId: trip._id,
        narration: "Trip advance recorded in Today Booking.xlsx",
        requestedBy: actor,
        requestedAt: departure,
        decidedBy: actor,
        decidedAt: departure,
        paymentReference: "As per Today Booking sheet",
        paymentMode: "bank_transfer",
        paidOn: date,
        rejectReason: null,
        financeEntryId,
        importKey: advanceKey,
        createdBy: actor,
        updatedBy: actor,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      });
      report.advances++;
    }
  }

  // ── 3) Indents → MRF loads ──
  const occurrence = new Map<string, number>();
  for (const r of indents) {
    const date = day(r.indentdate);
    const origin = title(text(r.origin)).toUpperCase();
    const destination = title(text(r.destination)).toUpperCase();
    if (!date || !origin || !destination) {
      note("indents", r.__row, "skipped", "needs an indent date, origin and destination");
      continue;
    }
    const base = `indent:${date}:${origin}:${destination}`;
    const n = (occurrence.get(base) ?? 0) + 1;
    occurrence.set(base, n);
    const importKey = `${base}:${n}`;
    const placed = text(r.status).toUpperCase() === "PLACED" && isReg(reg(text(r.vehicleno)));
    const v = placed ? vehicleOf(text(r.vehicleno), ownVendor, false, "Indent Sheet.xlsx") : null;
    const d = v ? driverOf(text(r.drivername), r.mobilenumber, v.vendorId) : null;
    if (v) defaultIfMissing("indents", r.__row, v, d, "Indent import (driver on the placed indent)");
    const existing = tripByKey.get(importKey);

    if (existing) {
      if (v && existing.status === "scheduled") {
        closeEarlierTrips("vehicleId", v._id, date, existing._id);
        setTrip(existing, { status: "assigned", vehicleId: v._id, driverId: d?._id ?? null, vendorId: v.vendorId });
        tripStatus.set(existing._id, "assigned");
        touchedVehicles.add(v._id);
        note("indents", r.__row, "updated", `${origin} → ${destination}: vehicle ${v.registrationNumber} placed`);
      } else note("indents", r.__row, "unchanged", `${origin} → ${destination} already imported`);
      continue;
    }
    if (v && bookedKeys.has(`${v._id}|${date}|${destination}`)) {
      note("indents", r.__row, "unchanged", `${origin} → ${destination} · ${v.registrationNumber}: already in the bookings`);
      continue;
    }
    if (v) closeEarlierTrips("vehicleId", v._id, date);
    const id = uuidv7();
    const vendor = v?.vendorId ?? mrfVendor;
    const status = v ? "assigned" : "scheduled";
    const notes = `[import:${importKey}] Imported from Indent Sheet.xlsx (${text(r.type) || "ACTUAL"} indent, ${v ? "vehicle placed" : "vehicle pending"}).`;
    const customer = customerId("MRF");
    build(
      "trips",
      {
        id,
        tenantId,
        vendorId: vendor,
        code: nextTripCode(date),
        customerId: customer,
        status,
        vehicleId: v?._id ?? null,
        driverId: d?._id ?? null,
        plannedDepartureAt: at(date),
        cargoDescription: "TYRES",
        notes,
      },
      { underway: false },
    );
    addStops(id, vendor, origin, destination, at(date));
    const trip: TripState = { _id: id, status, vehicleId: v?._id ?? null, driverId: d?._id ?? null, plannedDepartureAt: at(date), notes, incomeAmount: null, vendorId: vendor, customerId: customer, lrNumber: null, underway: false };
    trips.push(trip);
    tripByKey.set(importKey, trip);
    tripStatus.set(id, status);
    if (v) touchedVehicles.add(v._id);
    note("indents", r.__row, "created", `${origin} → ${destination}${v ? ` · ${v.registrationNumber} placed` : " · vehicle pending"}`);
  }

  // Vehicle operational status follows its trips (maintenance is left alone).
  const vehicleById = new Map([...vehicleByReg.values()].map((v) => [v._id, v]));
  for (const vehicleId of touchedVehicles) {
    const vehicle = vehicleById.get(vehicleId);
    if (!vehicle || vehicle.operationalStatus === "maintenance") continue;
    const mine = trips.filter((t) => t.vehicleId === vehicleId);
    const next = mine.some((t) => t.underway) ? "on_trip" : mine.some((t) => t.status === "assigned") ? "assigned" : "available";
    if (next !== vehicle.operationalStatus) w.update("vehicles", vehicleId, { operationalStatus: next });
  }

  for (const s of tripStatus.values()) report.trips[s] = (report.trips[s] ?? 0) + 1;
  if (opts.dryRun || w.count() === 0) return report;

  await db.transaction(async (tx) => {
    await w.flush(tx);
    for (const key of touchedCounters) await tx.setCounter(tenantId, key, counters.get(key)!);
  });
  return report;
}
