import argon2 from "argon2";
import ExcelJS from "exceljs";
import { dayOf, DEFAULT_TIME_ZONE, todayIST, uuidv7 } from "@vms/domain";
import type { ImportRowResult, ImportSheet } from "@vms/contracts";
import type { Document } from "mongodb";
import { derivedFields } from "@/server/core/mongo";
import { DEFAULT_CATEGORIES } from "@/server/modules/finance/postings";
import { bestRate } from "@/server/modules/rates/lane-match";
import { doc, type Row, type SeedDb } from "./db";
import type { TableName } from "./tables";
import { assertSafeWorkbook } from "@/server/infra/zip-guard";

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
 * Re-running is safe: rows already imported are recognised and left alone (or moved forward, e.g.
 * a PENDING indent that is now PLACED). Identity of a booking: its LR number, else its Shipment ID,
 * else date + vehicle + destination (Trip No and row numbers are only used to recognise trips
 * imported before these keys existed). The keys are kept on the trip (`importKeys`) with the
 * values the file gave (`importSnapshot`), so a later file can be compared field by field:
 *   - a value VMS has not changed since the import, different in the file → "changed" (applied
 *     only with applyChanges);
 *   - a value VMS changed since, or freight already posted to finance → "conflict" (never
 *     applied from a file);
 *   - a vehicle, driver, customer or market vendor VMS does not have → "review" unless allowNew.
 * A truck list never replaces a regular driver that was changed in VMS. Rows missing from a later
 * file delete nothing. Every record created carries the import batch id (provenance and undo).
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
  /** Records named by the sheets that VMS does not have (created only with allowNew). */
  newRecords: { vehicles: string[]; drivers: string[]; customers: string[]; vendors: string[] };
  period: { from: string; to: string } | null;
}

export const IN_TRANSIT_DAYS = 2;
export const MRF_VENDOR = { code: "MRF", name: "MRF", legalName: "MRF fleet (dedicated trucks)" };
const OWN_VENDOR = { code: "SMS", name: "SMS Logistics" };
const OWN_NAMES = new Set(["SMS LOGISTICS", "SMS LOGISTIC", "SMS"]);
/** "SAM TPT", "Sam Transport", "SAM TRANSPORTS" → one transporter (confirmed by SMS Logistics, 2026-10-09). */
const vendorKey = (name: string) =>
  name
    .trim()
    .toUpperCase()
    .replace(/[.,]/g, " ")
    .replace(/\b(TRANSPORTS?|TPT|TRANSPORT CO)\b/g, "TPT")
    .replace(/\s+/g, " ")
    .trim();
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

async function sheetRows(source: SheetSource, mustHave: string, label: string): Promise<Record<string, Cell>[]> {
  const wb = new ExcelJS.Workbook();
  if (typeof source === "string") await wb.xlsx.readFile(source);
  else {
    assertSafeWorkbook(source as Buffer);
    await wb.xlsx.load(source as unknown as ArrayBuffer);
  }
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
  const opts = db.session ? { session: db.session } : {};
  await db.collection(table).insertOne(d as never, opts);
  const derived = derivedFields(table);
  if (derived) await db.collection(table).updateOne({ _id: d._id } as never, [{ $set: derived.set }], opts);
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
  /** Create vehicles, drivers, customers and market vendors the sheets name but VMS lacks (default true: first load). */
  allowNew?: boolean;
  /** Apply the differences a file shows for rows imported before (default false: reported as "changed"). */
  applyChanges?: boolean;
  /** A booking placed on an indent leaves the trip's amounts and finance postings as they are (Trip Desk imports carry no amounts). */
  keepAmounts?: boolean;
  /** Trip Desk imports: the only customers whose trips a booking may match, change or complete. A row that would touch another client's trip is refused. */
  onlyCustomers?: readonly string[];
  /** The import batch the records belong to (provenance; lets the batch be undone). */
  batch?: { id: string; fileName: string; sheet: string | null; fileHash: string };
}

/**
 * Writes collected while the import works in memory, then sent as a few bulk operations in one
 * short transaction (a cloud database answers each round trip in ~65 ms, so row-by-row writes
 * would not fit a transaction). "early" updates (closing trips, ending assignments) run before the
 * inserts so the one-underway-trip / one-open-assignment unique indexes never see two at once.
 */
class Writes {
  private inserts = new Map<string, Document[]>();
  /** Rows inserted in this import by "table:id", so amending one is a lookup, not a scan. */
  private pending = new Map<string, Document>();
  private updates = { early: new Map<string, Map<string, Document>>(), late: new Map<string, Map<string, Document>>() };
  /** The version of each stored row when the import read it ("table:id"). */
  private readVersions = new Map<string, number>();
  /** Rows changed in VMS between the read and the write: left as they are, reported as conflicts. */
  conflicts: { table: string; id: string }[] = [];

  /** Remember the versions the import read, so a row changed meanwhile is not overwritten. */
  read(table: string, rows: { _id: string; version?: number }[]): void {
    for (const r of rows) if (typeof r.version === "number") this.readVersions.set(`${table}:${r._id}`, r.version);
  }

  insert(table: string, d: Document): void {
    const rows = this.inserts.get(table) ?? [];
    rows.push(d);
    this.inserts.set(table, rows);
    if (d._id !== undefined) this.pending.set(`${table}:${d._id}`, d);
  }

  /** Update a stored row, or amend a row inserted in this same import. */
  update(table: string, id: string, set: Document, phase: "early" | "late" = "late"): void {
    const pending = this.pending.get(`${table}:${id}`);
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

  /**
   * Sends everything in the caller's transaction (which may retry it, so it keeps no state between
   * attempts). An update whose row changed since the import read it is skipped and reported.
   * `renumber` rewrites the codes of new rows when another user took numbers meanwhile.
   */
  async flush(db: SeedDb, renumber: (table: string, d: Document) => Document = (_t, d) => d): Promise<void> {
    const opts = db.session ? { session: db.session } : {};
    const now = new Date();
    this.conflicts = [];
    const runUpdates = async (phase: Map<string, Map<string, Document>>) => {
      for (const [table, byId] of phase) {
        const ids = [...byId.keys()];
        const current = new Map(
          (await db.collection(table).find({ _id: { $in: ids } } as never, { ...opts, projection: { version: 1 } }).toArray()).map((r) => [String(r._id), r.version as number | undefined]),
        );
        const ops = [];
        for (const [id, set] of byId) {
          const read = this.readVersions.get(`${table}:${id}`);
          if (read !== undefined && current.get(id) !== read) {
            this.conflicts.push({ table, id });
            continue;
          }
          ops.push({ updateOne: { filter: read !== undefined ? { _id: id, version: read } : { _id: id }, update: { $set: { ...set, updatedAt: now }, $inc: { version: 1 } } } });
        }
        if (ops.length) await db.collection(table).bulkWrite(ops as never, { ...opts, ordered: true });
      }
    };
    for (const table of this.inserts.keys()) if (!INSERT_ORDER.includes(table)) throw new Error(`Writes: no insert order for ${table}`);
    await runUpdates(this.updates.early);
    for (const table of INSERT_ORDER) {
      const rows = this.inserts.get(table);
      if (rows?.length) await db.collection(table).insertMany(rows.map((d) => renumber(table, { ...d })) as never[], { ...opts, ordered: true });
    }
    await runUpdates(this.updates.late);
    // These bulk writes go around ScopedCollection, so apply the stored (derived) fields here.
    const tables = new Set([...this.inserts.keys(), ...this.updates.early.keys(), ...this.updates.late.keys()]);
    for (const table of tables) {
      const d = derivedFields(table);
      if (!d) continue;
      const ids = [
        ...(this.inserts.get(table) ?? []).map((r) => r._id),
        ...[this.updates.early, this.updates.late].flatMap((phase) => [...(phase.get(table) ?? new Map<string, Document>())].filter(([, set]) => d.inputs.some((f) => f in set)).map(([id]) => id)),
      ];
      if (ids.length) await db.collection(table).updateMany({ _id: { $in: ids } } as never, [{ $set: d.set }], opts);
    }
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
  importKeys?: string[];
  /** What the file said when the trip was imported (to tell VMS edits from file changes). */
  importSnapshot?: { lr: string | null; freight: number | null; vehicleId: string | null; date: string } | null;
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
  const allowNew = opts.allowNew ?? true;
  const batchTag = opts.batch ? { importBatchId: opts.batch.id } : {};
  const build = (table: TableName, values: Row, extra: Document = {}): Document => {
    const d = { ...doc(table, values, now), ...(table === "finance_categories" ? {} : batchTag), ...extra };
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
    newRecords: { vehicles: [], drivers: [], customers: [], vendors: [] },
    period: null,
  };
  /** Records a row needs but may not create (allowNew off): the row goes to review. */
  let blocked: string[] = [];
  const block = (kind: keyof ExcelImportReport["newRecords"], label: string) => {
    if (!report.newRecords[kind].includes(label)) report.newRecords[kind].push(label);
    blocked.push(label);
  };
  const note = (sheet: ImportSheet, row: Cell, outcome: ImportRowResult["outcome"], message: string) => {
    report.rows.push({ sheet, row: Number(row) || 0, outcome, message });
    if (outcome === "skipped") report.skipped.push(`${sheet} row ${row}: ${message}`);
  };

  // ── Load: everything the import compares against, in a few bulk reads ──
  const sheetDays = [...bookings.map((b) => day(b.date)), ...indents.map((r) => day(r.indentdate))].filter((d): d is string => !!d).sort();
  const firstDay = sheetDays[0] ?? referenceDate;
  if (sheetDays.length) report.period = { from: sheetDays[0]!, to: sheetDays[sheetDays.length - 1]! };
  // Every key the sheets could match, so trips outside the recent window are found too.
  const candidateKeys = [
    ...bookings.flatMap((b) => {
      const d = day(b.date);
      return [text(b.lrno) && `booking:lr:${text(b.lrno)}`, text(b.shipmentid) && `booking:ship:${text(b.shipmentid)}`, d && `booking:${d}:${reg(text(b.vehicleno))}:${title(text(b.destination)).toUpperCase()}`];
    }),
    ...indents.map((r) => {
      const d = day(r.indentdate);
      return d && `indent:${d}:${title(text(r.origin)).toUpperCase()}:${title(text(r.destination)).toUpperCase()}:${reg(text(r.vehicleno))}`;
    }),
  ].filter((k): k is string => !!k);
  const candidateLrs = bookings.map((b) => text(b.lrno)).filter(Boolean);
  const sinceWindow = new Date(at(firstDay, 0).getTime() - 86_400_000);
  const [catRows, vendorRows, customerRows, driverRows, vehicleRows, assignmentRows, tripRows, counterRows] = await Promise.all([
    db.find<{ _id: string; code: string }>("finance_categories", { tenantId }),
    db.find<{ _id: string; name: string; code: string }>("vendors", { tenantId }),
    db.find<{ _id: string; name: string }>("customers", { tenantId }),
    db.find<{ _id: string; vendorId: string; name: string; phone: string }>("drivers", { tenantId, deletedAt: null }, { projection: { vendorId: 1, name: 1, phone: 1 } }),
    db.find<{ _id: string; registrationNumber: string; vendorId: string; operationalStatus: string; version?: number }>("vehicles", { tenantId, deletedAt: null }, { projection: { registrationNumber: 1, vendorId: 1, operationalStatus: 1, version: 1 } }),
    db.find<{ _id: string; vehicleId: string; driverId: string; reason?: string | null; startsAt?: Date; version?: number }>("vehicle_driver_assignments", { tenantId, endsAt: null }),
    db.find<TripState>(
      "trips",
      {
        tenantId,
        deletedAt: null,
        $or: [
          { status: { $in: OPEN_STATUSES } },
          { plannedDepartureAt: { $gte: sinceWindow } },
          ...(candidateKeys.length ? [{ importKeys: { $in: candidateKeys } }] : []),
          ...(candidateLrs.length ? [{ lrNumber: { $in: candidateLrs } }] : []),
        ],
      },
      { projection: { status: 1, vehicleId: 1, driverId: 1, plannedDepartureAt: 1, notes: 1, incomeAmount: 1, vendorId: 1, customerId: 1, lrNumber: 1, underway: 1, importKeys: 1, importSnapshot: 1, version: 1, code: 1 } },
    ),
    db.find<{ key: string; value: number }>("tenant_counters", { tenantId }),
  ]);
  const sheetLrs = bookings.map((b) => text(b.lrno)).filter(Boolean);
  const [lrRows, incomeRows, advanceKeyRows, rateRows] = await Promise.all([
    sheetLrs.length ? db.find<{ lrNumber: string }>("trips", { tenantId, deletedAt: null, lrNumber: { $in: sheetLrs } }, { projection: { lrNumber: 1 } }) : Promise.resolve([]),
    tripRows.length
      ? db.find<{ sourceId: string }>("finance_entries", { tenantId, source: "trip", reversesId: null, sourceId: { $in: tripRows.map((t) => t._id) } }, { projection: { sourceId: 1 } })
      : Promise.resolve([]),
    db.find<{ importKey: string }>("driver_advances", { tenantId, deletedAt: null, importKey: { $type: "string" }, requestDate: { $gte: firstDay } }, { projection: { importKey: 1 } }),
    db.find<{ origin: string; destination: string; customerId: string | null; vehicleType: string | null; effectiveFrom: string; freight: string }>("lane_rates", { tenantId, deletedAt: null }),
  ]);

  w.read("vehicles", vehicleRows);
  w.read("vehicle_driver_assignments", assignmentRows);
  w.read("trips", tripRows as unknown as { _id: string; version?: number }[]);
  const counters = new Map(counterRows.map((c) => [c.key, Number(c.value)]));
  const countersAtRead = new Map(counters);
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
    vendorByKey.set(vendorKey(v.name), v._id);
    vendorByKey.set(`#${v.code}`, v._id);
  }
  let marketSeq = vendorRows.filter((v) => v.code.startsWith("MKT")).length;
  const ensureVendor = (code: string, name: string, legalName: string | null = null): string => {
    const found = vendorByKey.get(`#${code}`) ?? vendorByKey.get(vendorKey(name));
    if (found) return found;
    const id = uuidv7();
    build("vendors", { id, tenantId, code, name, legalName, address: { country: "IN" } });
    vendorByKey.set(`#${code}`, id);
    vendorByKey.set(vendorKey(name), id);
    report.vendors++;
    return id;
  };
  const mrfVendor = ensureVendor(MRF_VENDOR.code, MRF_VENDOR.name, MRF_VENDOR.legalName);
  const ownVendor = () => ensureVendor(OWN_VENDOR.code, OWN_VENDOR.name);
  const marketVendor = (name: string): string | null => {
    const found = vendorByKey.get(vendorKey(name));
    if (found) return found;
    if (!allowNew) {
      block("vendors", title(name));
      return null;
    }
    return ensureVendor(`MKT${String(++marketSeq).padStart(3, "0")}`, title(name));
  };

  // Customers (consignors)
  const customerByName = new Map(customerRows.map((c) => [c.name.toUpperCase(), c._id]));
  let customerSeq = customerByName.size;
  const customerId = (name: string, always = false): string | null => {
    const key = title(name).toUpperCase();
    if (!key) return null;
    const found = customerByName.get(key);
    if (found) return found;
    if (!allowNew && !always) {
      block("customers", title(name));
      return null;
    }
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
    if (!allowNew) {
      block("drivers", `${name} (${ph})`);
      return null;
    }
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
  const vehicleOf = (raw: string, vendor: () => string | null, market: boolean, source: string): VehicleRef | null => {
    const r = reg(raw);
    if (!isReg(r)) return null;
    const found = vehicleByReg.get(r);
    if (found) return found;
    if (!allowNew) {
      block("vehicles", r);
      return null;
    }
    const vendorId = vendor();
    if (!vendorId) return null;
    const id = uuidv7();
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
  for (const t of trips) {
    for (const m of (t.notes ?? "").matchAll(/\[import:([^\]]+)\]/g)) tripByKey.set(m[1]!, t);
    for (const k of t.importKeys ?? []) tripByKey.set(k, t);
  }
  const tripByLr = new Map(trips.filter((t) => t.lrNumber).map((t) => [t.lrNumber!, t]));
  const lrUsed = new Set(lrRows.map((t) => t.lrNumber));
  const fromBooking = (t: TripState) => /\[import:booking:/.test(t.notes ?? "") || (t.importKeys ?? []).some((k) => k.startsWith("booking:"));
  const fromIndent = (t: TripState) => (t.notes ?? "").startsWith("[import:indent:") || (t.importKeys ?? []).some((k) => k.startsWith("indent:"));
  const istDay = (d: Date) => dayOf(d, DEFAULT_TIME_ZONE);
  /** Remember new keys on a known trip (moves trips imported before onto importKeys). */
  const addKeys = (t: TripState, keys: string[]) => {
    const next = [...new Set([...(t.importKeys ?? []), ...keys])];
    if (next.length !== (t.importKeys ?? []).length) setTrip(t, { importKeys: next });
    for (const k of keys) tripByKey.set(k, t);
  };
  const source = (sheet: string, row: Cell) =>
    opts.batch ? { batchId: opts.batch.id, fileName: opts.batch.fileName, sheet: opts.batch.sheet ?? sheet, row: Number(row) || null, fileHash: opts.batch.fileHash } : { sheet, row: Number(row) || null };
  const incomePosted = new Set(incomeRows.map((r) => r.sourceId));
  const advanceKeys = new Set(advanceKeyRows.map((r) => r.importKey));
  // Loading / unloading already paid as an advance on a trip: the booking's charge would count it twice.
  const paidCharges = new Set(
    (tripRows.length
      ? await db.find<{ tripId: string; type: string }>("driver_advances", { tenantId, deletedAt: null, status: "paid", type: { $in: ["loading", "unloading"] }, tripId: { $in: tripRows.map((t) => t._id) } }, { projection: { tripId: 1, type: 1 } })
      : []
    ).map((a) => `${a.tripId}:${a.type}`),
  );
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

  /** The stop names a trip is built with (also kept on the trip for the route filter, as `stopEnds` does). */
  const ends = (origin: string, destination: string) => ({ originName: title(origin) || "—", destinationName: title(destination) || "—" });
  const addStops = (tripId: string, vendorId: string, origin: string, destination: string, plannedAt: Date) => {
    const names = ends(origin, destination);
    build("trip_stops", { id: uuidv7(), tenantId, vendorId, tripId, seq: 1, kind: "pickup", name: names.originName, plannedAt });
    build("trip_stops", { id: uuidv7(), tenantId, vendorId, tripId, seq: 2, kind: "drop", name: names.destinationName, plannedAt });
  };

  // ── 1) Truck list: the MRF fleet and each truck's regular driver ──
  type Open = { _id: string; vehicleId: string; driverId: string; reason?: string | null; startsAt?: Date };
  const driverNameById = new Map(driverRows.map((d) => [d._id, d.name]));
  /** Assignments made by an import (as opposed to a change made in VMS). */
  const byImport = (a: Open) => !a.reason || /import/i.test(a.reason);
  const openByVehicle = new Map<string, Open>(assignmentRows.map((a) => [a.vehicleId, a]));
  const openByDriver = new Map<string, Open>(assignmentRows.map((a) => [a.driverId, a]));
  for (const t of trucks) {
    const raw = text(t.vehiclenumber);
    const before = report.vehicles;
    blocked = [];
    const v = vehicleOf(raw, () => mrfVendor, false, "MRF truck details.xlsx");
    if (!v) {
      if (blocked.length) note("trucks", t.__row, "review", `${reg(raw)} is not in VMS yet: allow new records to add it`);
      else note("trucks", t.__row, "skipped", `"${raw}" is not a registration number`);
      continue;
    }
    const d = driverOf(text(t.drivername), t.mobilenumber, v.vendorId);
    if (blocked.length) {
      note("trucks", t.__row, "review", `${v.registrationNumber}: new driver ${blocked.join(", ")}: allow new records to add them`);
      continue;
    }
    if (!d) {
      note("trucks", t.__row, "skipped", `${v.registrationNumber}: driver name or a valid 10-digit mobile is missing`);
      continue;
    }
    const current = openByVehicle.get(v._id);
    if (current?.driverId === d._id) {
      note("trucks", t.__row, "unchanged", `${v.registrationNumber} · ${d.name}`);
      continue;
    }
    // VMS is the source of truth for the regular driver: a change made in VMS is never undone by a file.
    if (current && !byImport(current)) {
      const since = current.startsAt ? ` on ${istDay(current.startsAt)}` : "";
      note(
        "trucks",
        t.__row,
        "conflict",
        `${v.registrationNumber}: VMS has ${driverNameById.get(current.driverId) ?? "another driver"} (changed in VMS${since}); the file says ${d.name}. Not changed — change the driver on the vehicle if the file is right.`,
      );
      continue;
    }
    const elsewhere = openByDriver.get(d._id);
    if (elsewhere && elsewhere.vehicleId !== v._id && !byImport(elsewhere)) {
      note("trucks", t.__row, "conflict", `${v.registrationNumber}: ${d.name} drives another vehicle since a change in VMS. Not changed.`);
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
    const booked = trips.filter((t) => t.vehicleId && fromBooking(t));
    const lastStops = booked.length
      ? await db.find<{ tripId: string; seq: number; name: string }>("trip_stops", { tenantId, tripId: { $in: booked.map((t) => t._id) } }, { projection: { tripId: 1, seq: 1, name: 1 } })
      : [];
    const destOf = new Map<string, { seq: number; name: string }>();
    for (const s of lastStops) if (!destOf.has(s.tripId) || destOf.get(s.tripId)!.seq < s.seq) destOf.set(s.tripId, s);
    for (const t of booked) {
      const date = istDay(t.plannedDepartureAt);
      const dest = destOf.get(t._id)?.name;
      if (date && dest) bookedKeys.add(`${t.vehicleId}|${date}|${title(dest).toUpperCase()}`);
    }
  }

  const notOwn = (t: TripState) => !!opts.onlyCustomers && !(t.customerId && opts.onlyCustomers.includes(t.customerId));
  for (const x of parsed) {
    const { b } = x;
    const date = x.date!;
    const destination = title(text(b.destination)).toUpperCase();
    const lrRaw = text(b.lrno);
    const shipRaw = text(b.shipmentid);
    const keys = [lrRaw && `booking:lr:${lrRaw}`, shipRaw && `booking:ship:${shipRaw}`, `booking:${date}:${x.reg}:${destination}`].filter((k): k is string => !!k);
    /** Key used before 2026-10-09 (Trip No / row): only recognises trips imported then. */
    const legacyKey = `booking:${date}:${text(b.tripno) || b.__row}`;
    const market = text(b.ownmarketvehicle).toUpperCase() === "MARKET";
    const vendorName = text(b.vendorname);
    const label = `${lrRaw ? `LR ${lrRaw}` : `trip ${text(b.tripno)}`}`;
    blocked = [];
    const v = vehicleOf(text(b.vehicleno), () => (market && vendorName && !OWN_NAMES.has(vendorName.toUpperCase()) ? marketVendor(vendorName) : ownVendor()), market, "Today Booking.xlsx");
    if (!v) {
      note("bookings", b.__row, "review", `${label}: ${blocked.join(", ")} not in VMS yet: allow new records to add it`);
      continue;
    }
    bookedKeys.add(`${v._id}|${date}|${destination}`);

    // Already imported? LR, then Shipment ID, then date + vehicle + destination, then the old key.
    const byKey = keys.map((k) => tripByKey.get(k)).find(Boolean) ?? (lrRaw ? tripByLr.get(lrRaw) : undefined);
    const legacy = tripByKey.get(legacyKey);
    const known = byKey ?? (legacy && legacy.vehicleId === v._id ? legacy : undefined);
    if (known && notOwn(known)) {
      note("bookings", b.__row, "skipped", `${label} · ${v.registrationNumber}: already used on another client's trip. Ask the office.`);
      continue;
    }
    if (known) {
      const conflicts: string[] = [];
      const changes: Document = {};
      const said: string[] = [];
      if (known.vehicleId !== v._id) conflicts.push(`vehicle in VMS is ${[...vehicleByReg.values()].find((y) => y._id === known.vehicleId)?.registrationNumber ?? "another"}, the file says ${v.registrationNumber}`);
      if (lrRaw && known.lrNumber !== lrRaw) {
        if (known.lrNumber) conflicts.push(`LR in VMS is ${known.lrNumber}, the file says ${lrRaw}`);
        else if (lrUsed.has(lrRaw) && tripByLr.get(lrRaw) !== known) conflicts.push(`LR ${lrRaw} is already on another trip`);
        else {
          changes.lrNumber = lrRaw;
          said.push(`LR ${lrRaw} added`);
        }
      }
      const fileFreight = num(b.freightamount);
      const current = known.incomeAmount == null ? null : Number(known.incomeAmount);
      if (fileFreight !== null && (current === null || Math.abs(fileFreight - current) >= 0.01)) {
        const snap = known.importSnapshot?.freight;
        const fmt = (n: number | null) => (n === null ? "none" : `₹${Math.round(n).toLocaleString("en-IN")}`);
        if (snap !== undefined && snap !== null && current !== null && Math.abs(current - snap) >= 0.01) conflicts.push(`freight was changed in VMS to ${fmt(current)} after the import; the file says ${fmt(fileFreight)}`);
        else if (incomePosted.has(known._id)) conflicts.push(`freight ${fmt(current)} is already posted to Expenses & income; the file says ${fmt(fileFreight)} — reverse and re-enter it there if the file is right`);
        else {
          changes.incomeAmount = money(fileFreight);
          changes.rateAmount = money(fileFreight);
          said.push(`freight ${fmt(current)} → ${fmt(fileFreight)}`);
        }
      }
      addKeys(known, keys);
      if (conflicts.length) note("bookings", b.__row, "conflict", `${label} · ${v.registrationNumber}: ${conflicts.join("; ")}. Not changed.`);
      else if (said.length && opts.applyChanges) {
        setTrip(known, { ...changes, importSnapshot: { ...(known.importSnapshot ?? { vehicleId: known.vehicleId, date }), lr: (changes.lrNumber as string | undefined) ?? known.lrNumber, freight: fileFreight ?? known.importSnapshot?.freight ?? null } });
        if (changes.lrNumber) {
          lrUsed.add(lrRaw);
          tripByLr.set(lrRaw, known);
        }
        note("bookings", b.__row, "updated", `${label} · ${v.registrationNumber}: ${said.join(", ")}`);
      } else if (said.length) note("bookings", b.__row, "changed", `${label} · ${v.registrationNumber}: ${said.join(", ")} (apply the changes to save them)`);
      else note("bookings", b.__row, "unchanged", `${label} · ${v.registrationNumber} already imported`);
      continue;
    }

    const d = driverOf(text(b.drivername), b.mobileno, v.vendorId);
    const customer = customerId(text(b.consignor));
    if (blocked.length) {
      note("bookings", b.__row, "review", `${label} · ${v.registrationNumber}: ${blocked.join(", ")} not in VMS yet: allow new records to add them`);
      continue;
    }
    const dayStart = at(date, 0);
    const dayEnd = at(date, 24);
    // Importing would complete or take over an open trip of this truck or driver: never another client's.
    const busy = trips.some(
      (t) =>
        notOwn(t) &&
        (t.vehicleId === v._id || (!!d && t.driverId === d._id)) &&
        t.plannedDepartureAt < dayEnd &&
        (["dispatched", "running", "arrived"].includes(t.status) || (["assigned", "scheduled"].includes(t.status) && t.plannedDepartureAt >= dayStart)),
    );
    if (busy) {
      note("bookings", b.__row, "skipped", `${label} · ${v.registrationNumber}: the truck or driver is on another client's trip. Ask the office.`);
      continue;
    }
    defaultIfMissing("bookings", b.__row, v, d, "Booking import (driver on the booking)");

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
    const lr = lrRaw || null;
    if (lr) {
      lrUsed.add(lr);
    }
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
      (t) => t.vehicleId === v._id && ["assigned", "scheduled", "dispatched"].includes(t.status) && fromIndent(t) && t.plannedDepartureAt >= dayStart && t.plannedDepartureAt < dayEnd,
    );
    const snapshot = { lr, freight: num(b.freightamount), vehicleId: v._id, date };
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
        ...(opts.keepAmounts ? {} : { rateType: "fixed", rateAmount: freight === null ? null : money(freight), incomeAmount: freight === null ? null : money(freight) }),
        underway: running,
        notes: `${trip.notes ?? ""} Booking: ${details.join(" ")}`.trim(),
        importSnapshot: snapshot,
        importSource: { ...source("bookings", b.__row), tripNo: text(b.tripno) || null },
      });
      addKeys(trip, keys);
      if (lr) tripByLr.set(lr, trip);
      note("bookings", b.__row, "updated", `${label} · ${v.registrationNumber}: placed indent ${running ? "now in transit" : "completed"}${freightNote}`);
    } else {
      const id = uuidv7();
      const notes = [`Imported from ${opts.batch?.fileName ?? "Today Booking.xlsx"}.`, ...details].join(" ");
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
        { underway: running, importKeys: keys, importSnapshot: snapshot, importSource: { ...source("bookings", b.__row), tripNo: text(b.tripno) || null }, ...ends(text(b.origin), text(b.destination)) },
      );
      addStops(id, v.vendorId, text(b.origin), text(b.destination), departure);
      trip = { _id: id, status, vehicleId: v._id, driverId: d?._id ?? null, plannedDepartureAt: departure, notes, incomeAmount: freight, vendorId: v.vendorId, customerId: customer, lrNumber: lr, underway: running, importKeys: keys, importSnapshot: snapshot };
      trips.push(trip);
      for (const k of keys) tripByKey.set(k, trip);
      if (lr) tripByLr.set(lr, trip);
      note("bookings", b.__row, "created", `${label} · ${v.registrationNumber} · ${title(text(b.origin))} → ${title(text(b.destination))} · ${running ? "in transit" : "completed"}${freightNote}`);
    }
    tripStatus.set(trip._id, status);
    touchedVehicles.add(v._id);
    if (!running && !(opts.keepAmounts && indentTrip)) postFreight(trip, date);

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
    if (!paidCharges.has(`${trip._id}:loading`)) expense("misc", num(b.loadingcharges), "Loading charges");
    if (!paidCharges.has(`${trip._id}:unloading`)) expense("misc", num(b.unloadingcharges), "Unloading charges");
    expense("misc", num(b.commssion), "Commission");
    expense("misc", num(b.vendorfreight), "Market vehicle hire (vendor freight)");
    expense("toll", num(b.tollcharges), "Toll charges");
    expense("fuel", num(b.dieselcharges), "Diesel");

    // Trip advance → a paid driver advance with its driver expense
    const advance = num(b.tripadvance);
    const advanceKey = `${keys[0]}:trip-advance`;
    if (advance && advance > 0 && !advanceKeys.has(advanceKey) && !advanceKeys.has(`${legacyKey}:trip-advance`)) {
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
        ...batchTag,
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
    /** A pending indent has no vehicle: the nth indent of that day and route is all that tells it apart. */
    const importKey = `${base}:${n}`;
    const placed = text(r.status).toUpperCase() === "PLACED" && isReg(reg(text(r.vehicleno)));
    blocked = [];
    const v = placed ? vehicleOf(text(r.vehicleno), ownVendor, false, "Indent Sheet.xlsx") : null;
    const d = v ? driverOf(text(r.drivername), r.mobilenumber, v.vendorId) : null;
    if (blocked.length) {
      note("indents", r.__row, "review", `${origin} → ${destination}: ${blocked.join(", ")} not in VMS yet: allow new records to add them`);
      continue;
    }
    if (v) defaultIfMissing("indents", r.__row, v, d, "Indent import (driver on the placed indent)");
    const vehicleKey = v ? `${base}:${v.registrationNumber}` : null;
    const keyed = vehicleKey ? tripByKey.get(vehicleKey) : undefined;
    const nth = tripByKey.get(importKey);
    // The nth-indent key only counts when it does not belong to a different vehicle.
    const existing = keyed ?? (nth && (!v || !nth.vehicleId || nth.vehicleId === v._id) ? nth : undefined);
    if (existing && vehicleKey) addKeys(existing, [vehicleKey]);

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
    const notes = `Imported from ${opts.batch?.fileName ?? "Indent Sheet.xlsx"} (${text(r.type) || "ACTUAL"} indent, ${v ? "vehicle placed" : "vehicle pending"}).`;
    const customer = customerId("MRF", true);
    const keysOf = [importKey, ...(vehicleKey ? [vehicleKey] : [])];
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
      // The sheet's TYPE column (ACTUAL / ADDITIONAL) is kept on the trip, not only in the notes.
      { underway: false, indentType: /^additional$/i.test(text(r.type).trim()) ? "additional" : "actual", importKeys: keysOf, importSource: source("indents", r.__row), ...ends(origin, destination) },
    );
    addStops(id, vendor, origin, destination, at(date));
    const trip: TripState = { _id: id, status, vehicleId: v?._id ?? null, driverId: d?._id ?? null, plannedDepartureAt: at(date), notes, incomeAmount: null, vendorId: vendor, customerId: customer, lrNumber: null, underway: false, importKeys: keysOf };
    trips.push(trip);
    for (const k of keysOf) tripByKey.set(k, trip);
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
    // Reserve the numbers this import used. If someone created a trip or advance meanwhile, the
    // counter moved on: the import's new codes shift past theirs instead of setting it back.
    const shift = new Map<string, { from: number; by: number }>();
    for (const key of touchedCounters) {
      const from = countersAtRead.get(key) ?? 0;
      const base = await tx.reserveCounter(tenantId, key, counters.get(key)! - from);
      if (base !== from) shift.set(key, { from, by: base - from });
    }
    const renumber = (table: string, d: Document): Document => {
      const prefix = table === "trips" ? "TRP" : table === "driver_advances" ? "ADV" : null;
      const m = prefix && typeof d.code === "string" ? new RegExp(`^${prefix}-(\\d{4})-(\\d+)$`).exec(d.code) : null;
      const s = m && shift.get(`${prefix === "TRP" ? "trip" : "advance"}:${m[1]}`);
      if (!m || !s || Number(m[2]) <= s.from) return d;
      return { ...d, code: `${prefix}-${m[1]}-${String(Number(m[2]) + s.by).padStart(6, "0")}` };
    };
    await w.flush(tx, renumber);
  });
  const sheetOf: Record<string, ImportSheet> = { trips: "bookings", vehicles: "trucks", vehicle_driver_assignments: "trucks" };
  const codeOf = new Map(tripRows.map((t) => [t._id, (t as unknown as { code?: string }).code]));
  for (const c of w.conflicts) {
    report.rows.push({
      sheet: sheetOf[c.table] ?? "bookings",
      row: 0,
      outcome: "conflict",
      message: `${c.table === "trips" ? `Trip ${codeOf.get(c.id) ?? c.id}` : "A truck record"} was changed in VMS while the file was being imported. Not changed; import the file again to compare.`,
    });
  }
  return report;
}
