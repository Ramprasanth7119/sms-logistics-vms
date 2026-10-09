import "server-only";
import { createHash } from "node:crypto";
import {
  IMPORT_DATASET_DEFS,
  type ImportDataset,
  type ImportDatasetDef,
  type ImportInspectRequest,
  type ImportInspectResult,
  type ImportRunRequest,
  type ImportRunResult,
  type ImportRunRow,
  type ImportSheetPreview,
} from "@vms/contracts";
import { uuidv7 } from "@vms/domain";
import ExcelJS from "exceljs";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { AppError, Errors } from "../../core/errors";
import { col, dbNameFor, defineCollection, mongoClient, sys } from "../../core/mongo";
import { SeedDb } from "../../seed/db";
import { importSheets } from "../../seed/excel-import";
import { backfillSyncLog } from "../../seed/sync-backfill";
import { financeService } from "../finance/finance.service";
import { fuelService } from "../fuel/fuel.service";
import { ratesService } from "../rates/rates.service";
import { type Cell, cellText, DUP_KEY, day, norm, num, plain, readSheet, reg, type SheetData, stableId, suggest, time } from "./sheet-tools";

/**
 * The Excel import wizard. Every step receives the workbook again (it is never stored):
 *   inspect  → sheets, header row, columns, sample rows and a suggested data type + mapping
 *   validate → the reviewed mapping applied and every row checked by the real importer in
 *              preview mode (nothing written): new / update / already in VMS / invalid / duplicate
 *   commit   → only after confirmation; the selected rows are saved and the attempt is logged
 * Bookings, indents and trucks reuse the sheet importer (one transaction; rows seen before are
 * recognised). Fuel and expenses go row by row through the fuel and finance services, each row
 * keyed so a retry never saves it twice.
 *
 * Every upload is fingerprinted (SHA-256): the preview says when the very same file was imported
 * before. The column mapping is saved per sheet layout (header signature) and offered again next
 * time. A commit is one import batch: the records it creates carry its id (provenance, undo), and
 * the rows it could not apply (conflicts, unknown records) are kept on the batch for review.
 */

/** The confirmed column mapping per sheet layout, offered again when the same layout is uploaded. */
defineCollection("import_mappings", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({ version: 1 }),
});

defineCollection("import_keys", {
  policy: { kind: "tenant" },
  timestamps: true,
  defaults: () => ({ version: 1 }),
  indexes: [{ key: { tenantId: 1, dataset: 1 }, name: "import_keys_dataset" }],
});

const MAX_BYTES = 3 * 1024 * 1024;
const MAX_ROWS = 5000;

const defOf = (d: ImportDataset): ImportDatasetDef => IMPORT_DATASET_DEFS.find((x) => x.key === d)!;
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
/** The layout of a sheet: its header names, normalised (same columns in the same order → same signature). */
const headerSignature = (headers: string[]) => createHash("sha1").update(headers.map((h) => norm(h)).join("|")).digest("hex");
const iso = (d: Date) => d.toISOString();
/** When one row yields several notes, the one that most needs the reader's attention is shown. */
const OUTCOME_RANK: Partial<Record<string, number>> = { unchanged: 0, duplicate: 1, updated: 2, changed: 3, created: 4, invalid: 5, review: 6, conflict: 7 };

async function loadWorkbook(req: ImportInspectRequest): Promise<{ wb: ExcelJS.Workbook; size: number }> {
  const name = req.fileName.toLowerCase();
  if (!/\.(xlsx|xlsm|xls)$/.test(name)) throw Errors.validation([{ path: "fileName", message: "Choose an Excel file (.xlsx)." }]);
  const buffer = Buffer.from(req.contentBase64, "base64");
  if (!buffer.length) throw Errors.validation([{ path: "contentBase64", message: "The file is empty." }]);
  if (buffer.length > MAX_BYTES) throw Errors.validation([{ path: "contentBase64", message: "The file is larger than 3 MB. Split it or remove unused sheets." }]);
  // Old binary .xls (OLE compound file) cannot be read safely here: ask for .xlsx.
  if (buffer.subarray(0, 4).toString("hex") === "d0cf11e0")
    throw Errors.validation([{ path: "fileName", message: "This is an older .xls workbook. Open it in Excel, choose File → Save As → Excel Workbook (.xlsx) and upload that file." }]);
  if (buffer.subarray(0, 2).toString("latin1") !== "PK") throw Errors.validation([{ path: "fileName", message: "This does not look like an Excel workbook (.xlsx)." }]);
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw Errors.validation([{ path: "fileName", message: "The workbook could not be read. Open it in Excel, save it again as .xlsx and retry." }]);
  }
  return { wb, size: buffer.length };
}

export async function inspectWorkbook(actor: AuthContext, req: ImportInspectRequest): Promise<ImportInspectResult> {
  if (actor.scope !== "tenant" || !actor.tenantId) throw Errors.forbidden();
  const { wb, size } = await loadWorkbook(req);
  const sheets: ImportSheetPreview[] = [];
  const saved = new Map((await col("import_mappings").find({}).toArray()).map((m) => [m.signature as string, m]));
  for (const ws of wb.worksheets) {
    const data = readSheet(ws);
    if (!data) {
      sheets.push({ name: ws.name, rowCount: 0, headerRow: 0, columns: [], sample: [], suggestion: { dataset: null, score: 0, mapping: {} } });
      continue;
    }
    sheets.push({
      name: ws.name,
      rowCount: data.rows.length,
      headerRow: data.headerRow,
      columns: data.headers.map((header, index) => ({
        index,
        header: header || `Column ${index + 1}`,
        samples: data.rows
          .map((r) => cellText(r.cells[index] ?? null))
          .filter(Boolean)
          .slice(0, 3),
      })),
      sample: data.rows.slice(0, 8).map((r) => ({ row: r.row, cells: data.headers.map((_, i) => cellText(r.cells[i] ?? null)) })),
      suggestion: (() => {
        const m = saved.get(headerSignature(data.headers));
        return m ? { dataset: m.dataset as ImportDataset, score: 1, mapping: m.mapping as Record<string, number>, saved: true } : suggest(data.headers);
      })(),
    });
  }
  return { fileName: req.fileName, sizeBytes: size, sheets };
}

// ── run (validate / commit) ──

interface Row {
  row: number;
  cells: Cell[];
  /** Field key → value of the mapped column. */
  v: Record<string, Cell>;
  t: Record<string, string>;
}

function needs(actor: AuthContext, dataset: ImportDataset) {
  const has = (p: string) => actor.permissions.has(p as never);
  const missing =
    dataset === "rates" ? !has("rate.manage") : dataset === "fuel" ? !has("fuel.create") : dataset === "expenses" ? !has("finance.create") : false;
  if (missing) throw Errors.forbidden(`Your role cannot import ${defOf(dataset).label.toLowerCase()}.`);
}

/** The selected rows rewritten under the header names the sheet importer reads, at their original row numbers. */
async function remap(data: SheetData, def: ImportDatasetDef, mapping: Record<string, number>, rows: Row[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Import");
  const fields = def.fields.filter((x) => x.key in mapping);
  ws.getRow(data.headerRow).values = [null, ...fields.map((x) => x.key)];
  for (const r of rows) ws.getRow(r.row).values = [null, ...fields.map((x) => plain(r.cells[mapping[x.key]!] ?? null))];
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function runImport(actor: AuthContext, req: ImportRunRequest): Promise<ImportRunResult> {
  if (actor.scope !== "tenant" || !actor.tenantId) throw Errors.forbidden();
  needs(actor, req.dataset);
  if (req.mode === "commit" && req.confirm !== true) throw Errors.validation([{ path: "confirm", message: "Confirm the import first." }]);
  const def = defOf(req.dataset);
  const { wb } = await loadWorkbook(req);
  const ws = wb.getWorksheet(req.sheetName);
  if (!ws) throw Errors.validation([{ path: "sheetName", message: `The workbook has no sheet "${req.sheetName}".` }]);
  const fileHash = sha256(Buffer.from(req.contentBase64, "base64"));
  const before = await col("import_runs").findOne({ fileHash, dataset: req.dataset, sheetName: req.sheetName, status: { $in: ["success", "partial"] } }, { sort: { createdAt: -1 } });
  const beforeBy = before ? await sys("users").findOne({ _id: before.importedBy as string }, { projection: { name: 1 } }) : null;
  const batchId = uuidv7();
  const base: Omit<ImportRunResult, "counts" | "rows" | "status" | "message"> = {
    runId: null,
    dataset: req.dataset,
    sheetName: req.sheetName,
    fileName: req.fileName,
    mode: req.mode,
    missingRequired: [],
    ignoredColumns: [],
    fileHash,
    previousImport: before ? { runId: before._id, at: (before.createdAt as Date).toISOString(), by: (beforeBy?.name as string | undefined) ?? null } : null,
    period: null,
    newRecords: { vehicles: [], drivers: [], customers: [], vendors: [] },
  };

  // The rate card has its own layout (header found by its columns).
  if (!def.mappable) {
    const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const buffer = Buffer.from(req.contentBase64, "base64");
    const out = await ratesService.importSheet(actor, buffer, { dryRun: req.mode === "validate", customerId: req.customerId ?? null, effectiveFrom: req.effectiveFrom ?? `${today.slice(0, 8)}01` });
    const rows: ImportRunRow[] = out.map((r) => ({ row: r.row, outcome: r.outcome === "skipped" ? "invalid" : r.outcome, message: r.message }));
    return finish(actor, req, { ...base, rows }, null, batchId);
  }

  const data = readSheet(ws);
  if (!data) throw Errors.validation([{ path: "sheetName", message: "No header row found in this sheet." }]);
  const mapping = Object.fromEntries(Object.entries(req.mapping).filter(([k, i]) => def.fields.some((x) => x.key === k) && i < data.headers.length));
  const missingRequired = def.fields.filter((x) => x.required && !(x.key in mapping)).map((x) => x.label);
  const mappedCols = new Set(Object.values(mapping));
  const ignoredColumns = data.headers.map((h, i) => (!mappedCols.has(i) && h ? h : null)).filter((x): x is string => !!x);
  if (missingRequired.length) {
    if (req.mode === "commit") throw Errors.validation([{ path: "mapping", message: `Map a column to: ${missingRequired.join(", ")}` }]);
    return { ...base, missingRequired, ignoredColumns, status: "preview", counts: emptyCounts(), rows: [], message: `Map a column to: ${missingRequired.join(", ")}` };
  }
  const wanted = req.rows ? new Set(req.rows) : null;
  const picked = data.rows.filter((r) => !wanted || wanted.has(r.row));
  if (picked.length > MAX_ROWS) throw Errors.validation([{ path: "rows", message: `At most ${MAX_ROWS} rows per import. Select fewer rows or split the sheet.` }]);
  const rows: Row[] = picked.map((r) => {
    const v: Record<string, Cell> = {};
    const t: Record<string, string> = {};
    for (const [k, i] of Object.entries(mapping)) {
      v[k] = r.cells[i] ?? null;
      t[k] = k === "date" || k === "indentdate" ? (day(v[k]) ?? cellText(v[k])) : cellText(v[k]);
    }
    return { row: r.row, cells: r.cells, v, t };
  });

  // Rows with a required value missing, and repeats of a row earlier in the file.
  const results = new Map<number, ImportRunRow>();
  const seen = new Map<string, number>();
  const ready: Row[] = [];
  for (const r of rows) {
    const empty = def.fields.find((x) => x.required && !r.t[x.key]);
    if (empty) {
      results.set(r.row, { row: r.row, outcome: "invalid", message: `${empty.label} is empty` });
      continue;
    }
    if ((def.key === "bookings" && !day(r.v.date)) || (def.key === "indents" && !day(r.v.indentdate))) {
      results.set(r.row, { row: r.row, outcome: "invalid", message: "The date is not a date (use e.g. 01.10.26 or an Excel date)" });
      continue;
    }
    const key = DUP_KEY[def.key as Exclude<ImportDataset, "rates">](r.t);
    if (key && seen.has(key)) {
      results.set(r.row, { row: r.row, outcome: "duplicate", message: `Same as row ${seen.get(key)} in this file` });
      continue;
    }
    if (key) seen.set(key, r.row);
    ready.push(r);
  }

  const dryRun = req.mode === "validate";
  let message: string | null = null;
  let period: ImportRunResult["period"] = null;
  let newRecords = base.newRecords;
  try {
    if (def.key === "fuel") for (const x of await fuelRows(actor, ready, dryRun)) results.set(x.row, x);
    else if (def.key === "expenses") for (const x of await expenseRows(actor, ready, dryRun, req.vendorId)) results.set(x.row, x);
    else if (ready.length) {
      const buffer = await remap(data, def, mapping, ready);
      const client = await mongoClient();
      const db = new SeedDb(client, client.db(dbNameFor("live")));
      const report = await importSheets(
        db,
        actor.tenantId,
        { [def.key]: buffer },
        {
          actorId: actor.userId,
          dryRun,
          allowNew: req.allowNew ?? false,
          applyChanges: req.applyChanges ?? false,
          batch: { id: batchId, fileName: req.fileName, sheet: req.sheetName, fileHash },
        },
      );
      period = report.period;
      newRecords = report.newRecords;
      const mine = new Set(ready.map((r) => r.row));
      for (const r of report.rows) {
        if (r.sheet !== def.key || !mine.has(r.row)) continue;
        const prev = results.get(r.row);
        const outcome = r.outcome === "skipped" ? "invalid" : r.outcome;
        // One sheet row can produce several notes (driver set + trip created + advance); keep the most telling.
        if (prev && (OUTCOME_RANK[prev.outcome] ?? 0) >= (OUTCOME_RANK[outcome] ?? 0)) continue;
        results.set(r.row, { row: r.row, outcome, message: r.message });
      }
      for (const r of ready) if (!results.has(r.row)) results.set(r.row, { row: r.row, outcome: "unchanged", message: "Nothing to change" });
      if (report.skipped.length) message = report.skipped.slice(0, 3).join(" ");
      if (!dryRun && report.rows.some((r) => r.outcome === "created" || r.outcome === "updated")) await backfillSyncLog(db, actor.tenantId, db.now);
    }
  } catch (err) {
    if (dryRun) throw err;
    // The sheet importer writes in one transaction: a failure saves nothing.
    const reason = err instanceof AppError ? (err.errors?.[0]?.message ?? err.detail ?? err.message) : err instanceof Error ? err.message : String(err);
    for (const r of ready) if (!results.has(r.row) || ["created", "updated"].includes(results.get(r.row)!.outcome)) results.set(r.row, { row: r.row, outcome: "failed", message: reason });
    message = `Nothing was saved: ${reason}`;
  }
  const ordered = [...results.values()].sort((a, b) => a.row - b.row);
  if (req.mode === "commit" && !ordered.some((x) => x.outcome === "failed")) {
    // Offer this mapping the next time a sheet with the same columns is uploaded.
    const signature = headerSignature(data.headers);
    await col("import_mappings").updateOne(
      { _id: `${actor.tenantId}:${signature}` },
      { $set: { tenantId: actor.tenantId, signature, dataset: req.dataset, mapping, headers: data.headers, updatedBy: actor.userId }, $setOnInsert: { id: `${actor.tenantId}:${signature}` } },
      { upsert: true },
    );
  }
  return finish(actor, req, { ...base, missingRequired, ignoredColumns, rows: ordered, period, newRecords }, message, batchId);
}

function emptyCounts(): ImportRunResult["counts"] {
  return { total: 0, valid: 0, invalid: 0, duplicate: 0, created: 0, updated: 0, unchanged: 0, failed: 0, changed: 0, conflict: 0, review: 0 };
}

async function finish(actor: AuthContext, req: ImportRunRequest, r: Omit<ImportRunResult, "counts" | "status" | "message">, message: string | null, batchId: string): Promise<ImportRunResult> {
  const counts = emptyCounts();
  for (const x of r.rows) {
    counts.total++;
    if (x.outcome === "invalid") counts.invalid++;
    else if (x.outcome === "duplicate") counts.duplicate++;
    else if (x.outcome === "failed") counts.failed++;
    else counts[x.outcome]++;
  }
  counts.valid = counts.total - counts.invalid - counts.duplicate;
  if (req.mode === "validate") return { ...r, counts, status: "preview", message };
  const saved = counts.created + counts.updated;
  const status = counts.failed && !saved ? "failed" : counts.failed ? "partial" : "success";
  const id = batchId;
  await col("import_runs").insertOne({
    _id: id,
    id,
    tenantId: actor.tenantId,
    sheet: req.dataset,
    dataset: req.dataset,
    sheetName: req.sheetName,
    fileName: req.fileName,
    fileHash: r.fileHash,
    period: r.period,
    status,
    counts,
    message,
    // Rows not applied, kept for the review list (conflicts, unknown records, changes not applied).
    issues: r.rows.filter((x) => x.outcome === "conflict" || x.outcome === "review" || x.outcome === "changed").slice(0, 500),
    newRecords: r.newRecords,
    options: { allowNew: !!req.allowNew, applyChanges: !!req.applyChanges },
    importedBy: actor.userId,
  });
  await auditService.record({ action: status === "failed" ? "data.import_failed" : "data.imported", entityType: "import", entityId: id, after: { dataset: req.dataset, fileName: req.fileName, sheet: req.sheetName, status, counts } });
  return { ...r, runId: id, counts, status, message };
}

// ── fuel fills ──

async function fuelRows(actor: AuthContext, rows: Row[], dryRun: boolean): Promise<ImportRunRow[]> {
  const vehicles = await col("vehicles").find({ deletedAt: null }, { projection: { registrationNumber: 1 } }).toArray();
  const byReg = new Map(vehicles.map((v) => [reg(String(v.registrationNumber)), String(v._id)]));
  const out: ImportRunRow[] = [];
  for (const r of rows) {
    const vehicleId = byReg.get(reg(r.t.vehicle!));
    const d = day(r.v.date);
    const litres = num(r.t.litres!);
    const total = r.t.totalcost ? num(r.t.totalcost) : null;
    const price = r.t.price ? num(r.t.price) : null;
    const odo = r.t.odometer ? num(r.t.odometer) : null;
    const bad = (message: string) => out.push({ row: r.row, outcome: "invalid", message });
    if (!vehicleId) {
      bad(`Vehicle ${r.t.vehicle} is not in VMS. Import the truck list first.`);
      continue;
    }
    if (!d) {
      bad("The date is not a date");
      continue;
    }
    if (litres === null || litres <= 0 || litres > 2000) {
      bad("Litres must be a number between 0 and 2,000");
      continue;
    }
    if ((r.t.totalcost && (total === null || total < 0)) || (r.t.price && (price === null || price <= 0 || price > 500))) {
      bad("Amount or price per litre is not a valid number");
      continue;
    }
    if (r.t.odometer && (odo === null || odo <= 0)) {
      bad("Odometer must be a positive number");
      continue;
    }
    // Without a time: noon, or for today's fills a few minutes ago (never in the future).
    const nowIst = new Date(Date.now() + 5.5 * 3_600_000).toISOString();
    const hhmm = r.t.time ? time(r.v.time ?? null) : d === nowIst.slice(0, 10) && nowIst.slice(11, 16) < "12:00" ? new Date(Date.now() + 5.5 * 3_600_000 - 10 * 60_000).toISOString().slice(11, 16) : "12:00";
    const filledAt = new Date(`${d}T${hhmm}:00+05:30`);
    if (filledAt.getTime() > Date.now() + 5 * 60_000) {
      bad("The fill date is in the future");
      continue;
    }
    const id = stableId(`fuel|${actor.tenantId}|${vehicleId}|${iso(filledAt)}|${litres}|${r.t.billno ?? ""}`);
    const summary = `${litres} L · ${r.t.vehicle} · ${d}`;
    const existing =
      (await col("fuel_transactions").findOne({ _id: id }, { projection: { _id: 1 } })) ??
      (r.t.billno ? await col("fuel_transactions").findOne({ billNumber: r.t.billno, deletedAt: null }, { projection: { _id: 1 } }) : null) ??
      (await col("fuel_transactions").findOne(
        {
          vehicleId,
          deletedAt: null,
          status: { $ne: "rejected" },
          filledAt: { $gte: new Date(filledAt.getTime() - 3 * 3_600_000), $lte: new Date(filledAt.getTime() + 3 * 3_600_000) },
          // litres are stored as decimal text: compare as numbers
          $expr: { $lte: [{ $abs: { $subtract: [{ $toDouble: "$litres" }, litres] } }, 1] },
        },
        { projection: { _id: 1 } },
      ));
    if (existing) {
      out.push({ row: r.row, outcome: "unchanged", message: `Already in VMS: ${summary}` });
      continue;
    }
    if (dryRun) {
      out.push({ row: r.row, outcome: "created", message: `New fill: ${summary}` });
      continue;
    }
    try {
      await fuelService.create(actor, {
        id,
        vehicleId,
        filledAt: iso(filledAt),
        litres: litres.toFixed(2),
        pricePerLitre: price !== null ? price.toFixed(2) : total !== null ? (total / litres).toFixed(2) : null,
        totalCost: total !== null ? total.toFixed(2) : null,
        odometerKm: odo !== null ? odo.toFixed(1) : null,
        billNumber: r.t.billno || null,
        stationName: r.t.station || null,
      } as never);
      out.push({ row: r.row, outcome: "created", message: `Saved: ${summary}` });
    } catch (err) {
      const e = err instanceof AppError ? err : null;
      out.push({ row: r.row, outcome: e?.status === 409 ? "unchanged" : "failed", message: e ? (e.errors?.[0]?.message ?? e.detail ?? e.message) : String(err) });
    }
  }
  return out;
}

// ── expenses ──

const CATEGORY_WORDS: [RegExp, string][] = [
  [/toll|fastag/, "toll"],
  [/diesel|fuel|petrol/, "fuel"],
  [/tyre|tire/, "tyre"],
  [/repair|breakdown|mechanic/, "repair"],
  [/service|maintenance|oil change/, "maintenance"],
  [/parking/, "parking"],
  [/insurance/, "insurance"],
  [/permit|road ?tax|rto/, "permit_tax"],
  [/salary|batta|wage|driver allowance/, "driver"],
  [/misc|other|sundry/, "misc"],
];

async function expenseRows(actor: AuthContext, rows: Row[], dryRun: boolean, vendorId: string | undefined): Promise<ImportRunRow[]> {
  const cats = await col("finance_categories").find({ kind: "expense", status: { $ne: "inactive" } }, { projection: { code: 1, name: 1 } }).toArray();
  const byKey = new Map<string, { id: string; code: string; name: string }>();
  for (const c of cats) {
    const item = { id: String(c._id), code: String(c.code), name: String(c.name) };
    byKey.set(norm(item.code), item);
    byKey.set(norm(item.name), item);
  }
  const matchCategory = (raw: string) => {
    const k = norm(raw);
    if (byKey.has(k)) return byKey.get(k)!;
    const word = CATEGORY_WORDS.find(([re]) => re.test(raw.toLowerCase()))?.[1];
    return word ? (cats.find((c) => c.code === word) ? byKey.get(norm(word)) : undefined) : undefined;
  };
  const vehicles = await col("vehicles").find({ deletedAt: null }, { projection: { registrationNumber: 1, vendorId: 1 } }).toArray();
  const byReg = new Map(vehicles.map((v) => [reg(String(v.registrationNumber)), { id: String(v._id), vendorId: String(v.vendorId) }]));
  const canPost = actor.permissions.has("finance.post" as never) && actor.permissions.has("finance.approve" as never);
  const out: ImportRunRow[] = [];
  for (const r of rows) {
    const bad = (message: string) => out.push({ row: r.row, outcome: "invalid", message });
    const d = day(r.v.date);
    const amount = num(r.t.amount!);
    const cat = matchCategory(r.t.category!);
    const vehicle = r.t.vehicle ? byReg.get(reg(r.t.vehicle)) : undefined;
    if (!d) {
      bad("The date is not a date");
      continue;
    }
    if (amount === null || amount <= 0) {
      bad("Amount must be a number above 0");
      continue;
    }
    if (!cat) {
      bad(`Category "${r.t.category}" is not a VMS expense category. Use one of: ${cats.map((c) => c.name).join(", ")}`);
      continue;
    }
    if (r.t.vehicle && !vehicle) {
      bad(`Vehicle ${r.t.vehicle} is not in VMS`);
      continue;
    }
    const vendor = vehicle?.vendorId ?? vendorId;
    if (!vendor) {
      bad("No vehicle on this row: choose the fleet for rows without a vehicle");
      continue;
    }
    const key = createHash("sha256").update(["expense", d, vehicle?.id ?? "", cat.code, amount.toFixed(2), r.t.description ?? "", r.t.reference ?? ""].join("|")).digest("hex");
    const keyId = `${actor.tenantId}:expense:${key}`;
    const summary = `${cat.name} ₹${amount.toLocaleString("en-IN")}${r.t.vehicle ? ` · ${r.t.vehicle}` : ""} · ${d}`;
    if (await col("import_keys").findOne({ _id: keyId }, { projection: { _id: 1 } })) {
      out.push({ row: r.row, outcome: "unchanged", message: `Already imported: ${summary}` });
      continue;
    }
    if (dryRun) {
      out.push({ row: r.row, outcome: "created", message: `New expense: ${summary}` });
      continue;
    }
    try {
      const entry = await financeService.create(actor, {
        kind: "expense",
        categoryId: cat.id,
        vendorId: vendor,
        vehicleId: vehicle?.id ?? null,
        entryDate: d,
        amount: amount.toFixed(2),
        reference: r.t.reference || undefined,
        description: r.t.description || `Imported from Excel (${cat.name})`,
        submit: true,
      } as never);
      let posted = false;
      if (canPost) {
        await financeService.transition(actor, entry.id, "post", { version: entry.version });
        posted = true;
      }
      await col("import_keys").insertOne({ _id: keyId, id: keyId, tenantId: actor.tenantId, dataset: "expenses", entityId: entry.id });
      out.push({ row: r.row, outcome: "created", message: `${posted ? "Posted" : "Sent for approval"}: ${summary}` });
    } catch (err) {
      const e = err instanceof AppError ? err : null;
      out.push({ row: r.row, outcome: "failed", message: e ? (e.errors?.[0]?.message ?? e.detail ?? e.message) : String(err) });
    }
  }
  return out;
}

// ── validation report ──

/** Rows that will not be imported (invalid, duplicate, failed) with the reason, plus the original values. */
export async function validationReport(actor: AuthContext, req: ImportRunRequest): Promise<{ name: string; buffer: Buffer }> {
  const result = await runImport(actor, { ...req, mode: "validate" });
  const { wb } = await loadWorkbook(req);
  const ws = wb.getWorksheet(req.sheetName);
  const data = ws ? readSheet(ws) : null;
  const out = new ExcelJS.Workbook();
  const summary = out.addWorksheet("Summary");
  summary.addRows([
    ["File", req.fileName],
    ["Sheet", req.sheetName],
    ["Data type", defOf(req.dataset).label],
    ["Checked", new Date().toISOString().replace("T", " ").slice(0, 16) + " UTC"],
    [],
    ["Rows", result.counts.total],
    ["Valid", result.counts.valid],
    ["New", result.counts.created],
    ["Updates", result.counts.updated],
    ["Already in VMS", result.counts.unchanged],
    ["Invalid", result.counts.invalid],
    ["Duplicates in file", result.counts.duplicate],
    ...(result.missingRequired.length ? [[], ["Columns still to map", result.missingRequired.join(", ")]] : []),
  ]);
  summary.getColumn(1).width = 22;
  summary.getColumn(2).width = 50;
  const sheet = out.addWorksheet("Rows to fix");
  const headers = data?.headers ?? [];
  sheet.addRow(["Row", "Result", "Reason", ...headers]);
  sheet.getRow(1).font = { bold: true };
  const cellsOf = new Map((data?.rows ?? []).map((r) => [r.row, r.cells]));
  const label = { invalid: "Invalid", duplicate: "Duplicate", failed: "Failed" } as Record<string, string>;
  for (const r of result.rows.filter((x) => x.outcome in label)) sheet.addRow([r.row, label[r.outcome], r.message, ...headers.map((_, i) => cellText(cellsOf.get(r.row)?.[i] ?? null))]);
  sheet.getColumn(3).width = 60;
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  const base = req.fileName.replace(/\.(xlsx|xlsm|xls)$/i, "");
  return { name: `${base} - validation report.xlsx`, buffer: Buffer.from(await out.xlsx.writeBuffer()) };
}
